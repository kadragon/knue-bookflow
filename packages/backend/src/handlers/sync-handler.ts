/**
 * Library-DB Sync Handler
 * Synchronizes all currently borrowed books from library with D1 database
 *
 * Trace: spec_id: SPEC-sync-001, SPEC-return-001, SPEC-backend-refactor-001, task_id: TASK-021, TASK-034, TASK-073, TASK-074, TASK-081
 */

import {
  createBookRecord,
  createBookRepository,
  createKakaoClient,
  createPlannedLoanDismissalRepository,
  createPlannedLoanRepository,
} from '../services';
import {
  type BookRepository,
  DuplicateLibraryLoanError,
} from '../services/book-repository';
import type { KakaoClient } from '../services/kakao-client';
import type { LibraryClient } from '../services/library-client';
import { LibraryApiError } from '../services/library-client';
import { createLibraryJob, InactiveLibraryJob } from '../services/library-job';
import type { PlannedLoanDismissalRepository } from '../services/planned-loan-dismissal-repository';
import {
  DuplicatePlannedLoanError,
  type PlannedLoanRepository,
} from '../services/planned-loan-repository';
import { syncSejong } from '../services/sejong-sync';
import type {
  AcqRequest,
  BookInfo,
  BranchAvailability,
  Charge,
  ChargeHistory,
  Env,
  SyncResponse,
  SyncSummary,
} from '../types';
import { KAKAO_LOOKUP_CONCURRENCY, parsePublication } from '../utils';
import { normalizeDateString, normalizeKstDate } from '../utils/date';

type SyncStatus = 'added' | 'updated' | 'unchanged';
type SyncErrorCode =
  | 'AUTH_FAILED'
  | 'LIBRARY_UNAVAILABLE'
  | 'LIBRARY_ERROR'
  | 'EXTERNAL_TIMEOUT'
  | 'UNKNOWN';

type PlannedLoanCreateRepo = Pick<
  PlannedLoanRepository,
  'findAllCatalogIds' | 'createFromSync'
>;
type PlannedLoanDismissalReadRepo = Pick<
  PlannedLoanDismissalRepository,
  'findAllCatalogIds'
>;

function classifySyncError(error: unknown): {
  code: SyncErrorCode;
  statusCode: number;
  message: string;
} {
  if (error instanceof LibraryApiError) {
    if (error.statusCode === 409)
      return {
        code: 'LIBRARY_ERROR',
        statusCode: 409,
        message: 'Account unavailable',
      };
    if (error.statusCode === 401) {
      return { code: 'AUTH_FAILED', statusCode: 401, message: 'Unauthorized' };
    }
    if (error.statusCode >= 500) {
      return {
        code: 'LIBRARY_UNAVAILABLE',
        statusCode: 503,
        message: 'Service down',
      };
    }
    return { code: 'LIBRARY_ERROR', statusCode: 502, message: 'Bad request' };
  }

  if (error instanceof DOMException && error.name === 'AbortError') {
    return {
      code: 'EXTERNAL_TIMEOUT',
      statusCode: 504,
      message: 'External request timed out',
    };
  }

  const message = 'Library sync failed';
  return { code: 'UNKNOWN', statusCode: 500, message };
}

/**
 * Core sync logic - can be called from HTTP handler or cron.
 */
export async function syncBooksCore(
  env: Env,
  job: ReturnType<typeof createLibraryJob>,
  runSejong = syncSejong,
): Promise<SyncSummary> {
  // A failed KNUE phase must not prevent a separate Sejong session.
  let knue: SyncSummary | undefined;
  let failure: unknown;
  try {
    knue = await syncKnue(env, job);
  } catch (error) {
    failure = error;
  }
  const sejong = await runSejong(env, job.userId).catch((error: unknown) => {
    if (error instanceof InactiveLibraryJob) return null;
    throw error;
  });
  if (!knue) {
    if (sejong && failure instanceof InactiveLibraryJob) return sejong;
    throw failure;
  }
  if (!sejong) return knue;
  return {
    total_charges: knue.total_charges + sejong.total_charges,
    added: knue.added + sejong.added,
    updated: knue.updated + sejong.updated,
    unchanged: knue.unchanged + sejong.unchanged,
    returned: knue.returned + sejong.returned,
  };
}

async function syncKnue(env: Env, job: ReturnType<typeof createLibraryJob>) {
  const client = await job.client();
  let success = false;
  try {
    const summary = await syncAccountBooks(env, client, job);
    success = true;
    return summary;
  } finally {
    await job.finish(success);
  }
}

async function syncAccountBooks(
  env: Env,
  libraryClient: LibraryClient,
  job: ReturnType<typeof createLibraryJob>,
): Promise<SyncSummary> {
  const { userId } = job;

  const kakaoClient = createKakaoClient(env.KAKAO_REST_API_KEY);
  const bookRepository = createBookRepository(env.DB, job);
  const plannedLoanRepository = createPlannedLoanRepository(env.DB, job);
  const plannedLoanDismissalRepository = createPlannedLoanDismissalRepository(
    env.DB,
  );

  const summary: SyncSummary = {
    total_charges: 0,
    added: 0,
    updated: 0,
    unchanged: 0,
    returned: 0,
  };

  // Step 2: Fetch all current charges
  console.log('[SyncHandler] Fetching all charges...');
  const charges = await libraryClient.getCharges();
  summary.total_charges = charges.length;

  try {
    const added = await syncRequestBooksToPlannedLoans(
      userId,
      libraryClient,
      plannedLoanRepository,
      plannedLoanDismissalRepository,
      kakaoClient,
    );
    if (added > 0) {
      console.log(
        `[SyncHandler] Added ${added} request books to planned loans`,
      );
    }
  } catch {
    console.warn('[SyncHandler] Request book import failed');
  }

  // Step 3: Compare with DB and sync each charge in parallel
  console.log(`[SyncHandler] Syncing ${charges.length} charges with DB...`);

  const results = await processChargesWithPlanningCleanup(
    userId,
    charges,
    bookRepository,
    kakaoClient,
    plannedLoanRepository,
    { checkAccount: job.check },
  );

  // Aggregate results
  for (const status of results) {
    summary[status]++;
  }

  // Step 4: Fetch charge histories to mark returned books
  console.log('[SyncHandler] Fetching charge histories...');
  summary.returned = await fetchAndProcessReturns(
    userId,
    libraryClient,
    bookRepository,
    charges,
  );
  if (summary.returned > 0) {
    console.log(`[SyncHandler] Marked ${summary.returned} books as returned`);
  }

  return summary;
}

function toBranchVolumes(acqRequest: AcqRequest): BranchAvailability[] {
  if (!acqRequest.branch) {
    return [];
  }

  // acq-requests payload has no volume count or call number;
  // 1 volume is a safe default since the request was approved and shelved.
  return [
    {
      branchId: acqRequest.branch.id,
      branchName: acqRequest.branch.name,
      volumes: 1,
      callNumber: null,
    },
  ];
}

export async function syncRequestBooksToPlannedLoans(
  userId: number,
  libraryClient: Pick<LibraryClient, 'getAllAcqRequests'>,
  plannedLoanRepository: PlannedLoanCreateRepo,
  dismissalRepository: PlannedLoanDismissalReadRepo,
  kakaoClient: KakaoClient,
): Promise<number> {
  const acqRequests = await libraryClient.getAllAcqRequests();
  const onShelfRequests = acqRequests.filter(
    (item) => item.itemState?.code === 'ON_SHELF',
  );

  if (onShelfRequests.length === 0) {
    return 0;
  }

  const [existingPlannedCatalogIds, dismissedCatalogIds] = await Promise.all([
    plannedLoanRepository.findAllCatalogIds(userId, 'knue'),
    dismissalRepository.findAllCatalogIds(userId, 'knue'),
  ]);
  const existingCatalogIds = new Set(existingPlannedCatalogIds);
  const dismissedSet = new Set(dismissedCatalogIds);

  const requestsToAdd: AcqRequest[] = [];
  for (const request of onShelfRequests) {
    const catalogId = String(request.biblio.id);
    if (existingCatalogIds.has(catalogId)) {
      continue;
    }
    if (dismissedSet.has(catalogId)) {
      continue;
    }
    existingCatalogIds.add(catalogId);
    requestsToAdd.push(request);
  }

  if (requestsToAdd.length === 0) {
    return 0;
  }

  const bookInfos = await Promise.all(
    requestsToAdd.map((request) =>
      fetchBookInfo(request.biblio.isbn, kakaoClient, 'request book'),
    ),
  );

  let added = 0;
  for (let i = 0; i < requestsToAdd.length; i++) {
    const request = requestsToAdd[i];
    const bookInfo = bookInfos[i];
    const { publisher, year } = parsePublication(request.biblio.publication);
    try {
      const created = await plannedLoanRepository.createFromSync(userId, {
        library: 'knue',
        catalog_id: String(request.biblio.id),
        source: 'request_book',
        title: request.biblio.titleStatement,
        author: request.biblio.author?.trim() || '저자 미상',
        publisher,
        year,
        isbn: request.biblio.isbn,
        cover_url: bookInfo?.coverUrl ?? null,
        material_type: request.materialType?.name ?? null,
        branch_volumes: JSON.stringify(toBranchVolumes(request)),
      });
      if (created) added++;
    } catch (error) {
      // A concurrent add may have claimed this book during metadata lookup.
      if (!(error instanceof DuplicatePlannedLoanError)) throw error;
    }
  }

  return added;
}

/**
 * Handle library-DB synchronization (HTTP endpoint)
 */
export async function handleSyncBooks(
  env: Env,
  userId: number,
): Promise<Response> {
  try {
    const summary = await syncBooksCore(env, createLibraryJob(env, userId));

    console.log('[SyncHandler] Sync completed with summary:', summary);

    const response: SyncResponse = {
      message:
        summary.total_charges === 0
          ? 'Sync completed - no books to sync'
          : 'Sync completed successfully',
      summary,
    };

    return new Response(JSON.stringify(response), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    const { code, statusCode, message } = classifySyncError(error);
    console.error(`[SyncHandler] Sync failed (${code})`);

    return new Response(JSON.stringify({ error: code, message }), {
      status: statusCode,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

/**
 * Fetch book metadata from Kakao with error handling
 */
async function fetchBookInfo(
  isbn: string | null,
  kakaoClient: KakaoClient,
  context: string,
): Promise<BookInfo | null> {
  if (!isbn) {
    return null;
  }

  try {
    return await kakaoClient.lookupByIsbn(isbn);
  } catch {
    console.error(`[SyncHandler] Kakao lookup failed (${context})`);
    return null;
  }
}

/**
 * Process a single charge and return sync status
 */
export async function processCharge(
  userId: number,
  charge: Charge,
  bookRepository: BookRepository,
  kakaoClient: KakaoClient,
): Promise<SyncStatus> {
  const chargeId = String(charge.id);
  const existing = await bookRepository.findByChargeId(
    userId,
    'knue',
    chargeId,
  );
  const isbn = charge.biblio.isbn;

  if (!existing) {
    // Book not in DB - add with Kakao metadata

    const bookInfo = await fetchBookInfo(isbn, kakaoClient, 'new book');
    const record = createBookRecord(charge, bookInfo);
    try {
      await bookRepository.saveBook(userId, record, null);
    } catch (error) {
      if (!(error instanceof DuplicateLibraryLoanError)) throw error;
      const renewed = await bookRepository.applyNewerRenewal(userId, record);
      return renewed ? 'updated' : 'unchanged';
    }

    return 'added';
  }

  // Check if metadata recovery is needed (cover_url is null)
  const needsMetadataRecovery = !existing.cover_url;
  let bookInfo: BookInfo | null = null;

  if (needsMetadataRecovery) {
    bookInfo = await fetchBookInfo(isbn, kakaoClient, 'metadata recovery');
  }

  const record = createBookRecord(charge, bookInfo);
  const metadataRecovered =
    bookInfo &&
    (record.cover_url ||
      (!existing.author && record.author) ||
      (!existing.isbn13 && record.isbn13) ||
      (!existing.publisher && record.publisher) ||
      (!existing.pub_date && record.pub_date) ||
      (!existing.description && record.description));

  // Book exists - check if update needed
  const needsUpdate =
    metadataRecovered ||
    existing.due_date !== record.due_date ||
    existing.renew_count !== charge.renewCnt ||
    (existing.is_renewable ?? null) !== record.is_renewable;

  if (needsUpdate) {
    // Preserve existing metadata when Kakao lookup was not attempted or failed
    if (!bookInfo) {
      record.publisher = existing.publisher;
      record.cover_url = existing.cover_url;
      record.description = existing.description;
      record.isbn13 = existing.isbn13;
      record.pub_date = existing.pub_date;
    } else if (!record.cover_url && existing.description) {
      // A partial recovery only fills gaps. Keep the stored description.
      record.description = null;
    }

    await bookRepository.saveBook(userId, record, existing);

    return 'updated';
  }

  return 'unchanged';
}

/**
 * Process charges and deduplicate planned loan deletions per biblio id
 */
export async function processChargesWithPlanningCleanup(
  userId: number,
  charges: Charge[],
  bookRepository: BookRepository,
  kakaoClient: KakaoClient,
  plannedLoanRepository?: PlannedLoanRepository,
  options?: { concurrency?: number; checkAccount?: () => Promise<void> },
): Promise<SyncStatus[]> {
  const batchSize = Math.max(
    1,
    options?.concurrency ?? KAKAO_LOOKUP_CONCURRENCY,
  );
  const results: SyncStatus[] = [];

  for (let i = 0; i < charges.length; i += batchSize) {
    await options?.checkAccount?.();
    const batch = charges.slice(i, i + batchSize);
    const batchResults = await Promise.all(
      batch.map((charge) =>
        processCharge(userId, charge, bookRepository, kakaoClient),
      ),
    );
    results.push(...batchResults);
  }

  if (plannedLoanRepository) {
    const catalogIds = new Set<string>();
    for (const charge of charges) {
      catalogIds.add(String(charge.biblio.id));
    }
    await plannedLoanRepository.deleteByCatalogIds(
      userId,
      'knue',
      Array.from(catalogIds),
    );
  }

  return results;
}

function fallbackKey(
  isbn: string,
  day: string,
  precision: 'date' | 'timestamp',
) {
  return JSON.stringify([isbn, day, precision]);
}

// Date-only rows may contain a legacy prefix or a Korean day. A full
// timestamp still identifies its Korean day without that ambiguity.
function fallbackKeys(history: ChargeHistory): string[] {
  const isbn = history.biblio.isbn;
  const day = normalizeKstDate(history.chargeDate);
  if (!isbn || !day) return [];
  const keys = [
    fallbackKey(isbn, day, 'timestamp'),
    fallbackKey(isbn, day, 'date'),
  ];
  const prefix = normalizeDateString(history.chargeDate);
  if (prefix !== day) keys.push(fallbackKey(isbn, prefix, 'date'));
  return keys;
}

async function fetchAndProcessReturns(
  userId: number,
  libraryClient: LibraryClient,
  bookRepository: BookRepository,
  charges: Charge[],
): Promise<number> {
  const currentIds = new Set(charges.map((charge) => String(charge.id)));
  const pendingLoans = new Map(
    (await bookRepository.findOutstandingLibraryLoans(userId, 'knue'))
      .filter((loan) => !currentIds.has(loan.charge_id))
      .map((loan) => [loan.charge_id, loan]),
  );
  const recentFallbacks: ChargeHistory[] = [];
  const fallbackIds = new Map<string, number | null>();
  const historyIds = new Set<number>();
  let expectedTotal: number | undefined;
  let returned = 0;
  let offset = 0;

  while (pendingLoans.size > 0) {
    const { list, totalCount } = await libraryClient.getChargeHistories(offset);
    expectedTotal ??= totalCount;
    for (const history of list) {
      historyIds.add(history.id);
      const chargeId = String(history.id);
      if (
        currentIds.has(chargeId) ||
        !normalizeKstDate(history.dischargeDate)
      ) {
        continue;
      }

      if (!pendingLoans.has(chargeId)) {
        // A second copy can appear on a later page. Only the first page
        // supplies candidates, but every page can rule one out.
        const keys = fallbackKeys(history);
        if (offset === 0 && keys.length) recentFallbacks.push(history);
        for (const key of keys) {
          const prior = fallbackIds.get(key);
          if (prior === undefined && offset === 0)
            fallbackIds.set(key, history.id);
          else if (prior !== undefined && prior !== history.id)
            fallbackIds.set(key, null);
        }
        continue;
      }

      if (
        await bookRepository.markLibraryLoanReturned(
          userId,
          'knue',
          chargeId,
          history,
        )
      ) {
        returned++;
      }
      pendingLoans.delete(chargeId);
    }

    // A shifting page boundary can hide an exact match behind a repeated row.
    // Only trust the recent fallback after a complete scan across pages.
    if (
      pendingLoans.size > 0 &&
      (historyIds.size > totalCount ||
        totalCount !== expectedTotal ||
        (offset > 0 &&
          offset + list.length >= totalCount &&
          historyIds.size < totalCount))
    ) {
      throw new LibraryApiError('Incomplete charge history', 502);
    }
    offset += list.length;
    if (list.length === 0 || offset >= totalCount) {
      break;
    }
  }

  // Keep the recent-history fallback after exact matches, including older pages.
  for (const history of recentFallbacks) {
    const isbn = history.biblio.isbn;
    const chargeDate = history.chargeDate;
    const possibleMatch = Array.from(pendingLoans.values()).some(
      (loan) => loan.isbn === isbn,
    );
    if (
      !possibleMatch ||
      (await bookRepository.findByChargeId(userId, 'knue', String(history.id)))
    ) {
      continue;
    }
    const match = await bookRepository.findByIsbnAndChargeDate(
      userId,
      'knue',
      isbn,
      chargeDate,
    );
    if (match && pendingLoans.has(match.charge_id)) {
      const day = normalizeKstDate(match.charge_date);
      if (!day) continue;
      const key = fallbackKey(
        isbn,
        day,
        match.charge_date === day ? 'date' : 'timestamp',
      );
      if (fallbackIds.get(key) !== history.id) continue;
      if (
        await bookRepository.markLibraryLoanReturned(
          userId,
          'knue',
          match.charge_id,
          history,
        )
      ) {
        returned++;
      }
      pendingLoans.delete(match.charge_id);
    }
  }

  return returned;
}
