import type { Env, SyncSummary } from '../types';
import { DAY_MS } from '../utils/constants';
import { createLibraryAccountRepository } from './library-account-repository';
import { LibraryApiError } from './library-client';
import { decryptCredentials } from './library-credentials';
import { InactiveLibraryJob } from './library-job';
import {
  createSejongLoanRepository,
  type StoredLoan,
} from './sejong-loan-repository';
import {
  fetchSejongLoans,
  type SejongLoan,
  type SejongLoanError,
} from './sejong-loans';
import { lookupSejongMetadata } from './sejong-metadata';

// A catalog record and date are only a candidate. Preserve the copy evidence
// in the opaque loan ID to detect conflicts across separate snapshots.
function chargeId(loan: SejongLoan) {
  return `${loan.recordKey}:${loan.chargeDate}:${JSON.stringify([loan.volume, loan.callNumber])}`;
}

function matchLoans(loans: SejongLoan[], saved: StoredLoan[]) {
  const matches = new Map<SejongLoan, StoredLoan>();
  for (const loan of loans) {
    const id = chargeId(loan);
    for (const row of saved) {
      if (row.charge_date !== loan.chargeDate) continue;
      if (!row.charge_id.startsWith(`${loan.recordKey}:`)) {
        // The same copy cannot safely acquire a different key on return.
        if (
          row.title === loan.title &&
          row.author === loan.author &&
          row.charge_id.endsWith(
            `:${JSON.stringify([loan.volume, loan.callNumber])}`,
          )
        )
          return null;
        continue;
      }
      if (
        row.charge_id !== id ||
        row.title !== loan.title ||
        row.author !== loan.author ||
        (row.discharge_date && row.discharge_date !== loan.returnedDate) ||
        matches.has(loan)
      )
        return null;
      matches.set(loan, row);
    }
  }
  return matches;
}

export async function syncSejong(
  env: Env,
  userId: number,
  ticket?: string,
): Promise<SyncSummary | null> {
  const accounts = createLibraryAccountRepository(env.DB);
  const id = crypto.randomUUID();
  const account =
    ticket === undefined
      ? await accounts.claim(userId, id, 'sejong')
      : await accounts.acceptSejong(userId, ticket, id);
  if (!account) return null;
  async function check() {
    if (!(await accounts.extend(userId, id, 'sejong')))
      throw new InactiveLibraryJob();
  }
  let reason:
    | SejongLoanError
    | 'LOAN_MISSING'
    | 'CREDENTIAL_UNAVAILABLE'
    | 'SYNC_FAILED' = 'CREDENTIAL_UNAVAILABLE';
  let summary: SyncSummary;
  try {
    const input = await decryptCredentials(env, userId, 'sejong', account);
    reason = 'SYNC_FAILED';
    const result = await fetchSejongLoans(input, check);
    if (!result.ok) {
      // The account can change while the last request is in flight.
      await check();
      reason = result.error;
      throw new LibraryApiError(
        'Sejong sync failed',
        reason === 'LOGIN_REJECTED' ? 401 : 502,
      );
    }
    const { loans } = result;
    const repo = createSejongLoanRepository(env.DB, { userId, id });
    const saved = await repo.findOpenOrByDates(
      loans.map((loan) => loan.chargeDate),
    );
    const matches = matchLoans(loans, saved);
    if (!matches) {
      reason = 'AMBIGUOUS_LOAN';
      throw new LibraryApiError('Conflicting loan records', 502);
    }
    // A loan in neither list is no proof of a return. Keep the snapshot.
    const matched = new Set(matches.values());
    if (saved.some((row) => !row.discharge_date && !matched.has(row))) {
      reason = 'LOAN_MISSING';
      throw new LibraryApiError('Open loan missing from both lists', 502);
    }
    // Rotate retries daily so a few titles without ISBNs cannot starve the rest.
    const fresh = loans.filter((loan) => !matches.has(loan));
    const retry = loans.filter(
      (loan) => matches.has(loan) && !matches.get(loan)?.cover_url,
    );
    const offset = retry.length
      ? Math.floor(Date.now() / DAY_MS) % retry.length
      : 0;
    const metadata = await lookupSejongMetadata(
      [...fresh, ...retry.slice(offset), ...retry.slice(0, offset)],
      env.KAKAO_REST_API_KEY,
      check,
    );
    const current = loans.filter((loan) => !loan.returnedDate);
    summary = {
      total_charges: current.length,
      added: 0,
      updated: 0,
      returned: 0,
      unchanged: 0,
    };
    const changes: StoredLoan[] = [];
    for (const loan of loans) {
      const old = matches.get(loan);
      const detail = metadata.get(loan.recordKey);
      const info =
        old?.isbn13 && old.isbn13 !== detail?.isbn13 ? undefined : detail;
      // History has no due date. Returned rows require a non-null date
      // but do not participate in due displays, reminders or calendars.
      const due = loan.dueDate ?? old?.due_date ?? loan.returnedDate;
      if (!due) throw new Error('Missing loan date');
      const row: StoredLoan = {
        charge_id: chargeId(loan),
        title: loan.title,
        author: loan.author,
        charge_date: loan.chargeDate,
        due_date: due,
        discharge_date: loan.returnedDate,
        isbn: old?.isbn || info?.isbn || '',
        isbn13: old?.isbn13 ?? info?.isbn13 ?? null,
        cover_url: old?.cover_url ?? info?.coverUrl ?? null,
      };
      if (
        old &&
        old.due_date === due &&
        old.discharge_date === loan.returnedDate &&
        old.isbn13 === row.isbn13 &&
        old.cover_url === row.cover_url
      ) {
        summary.unchanged++;
        continue;
      }
      if (!old) summary.added++;
      else if (!old.discharge_date && loan.returnedDate) summary.returned++;
      else summary.updated++;
      changes.push(row);
    }
    await check();
    await repo.apply(
      changes,
      current.map((loan) => loan.recordKey.split('_')[1]),
    );
  } catch (error) {
    await accounts.finish(
      userId,
      id,
      'failure',
      reason === 'LOGIN_REJECTED',
      'sejong',
      reason,
    );
    throw error;
  }
  if (!(await accounts.finish(userId, id, 'success', false, 'sejong')))
    throw new InactiveLibraryJob();
  return summary;
}
