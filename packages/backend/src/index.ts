/**
 * KNUE BookFlow - Cloudflare Worker Entry Point
 * Automatic book renewal system for Korea National University of Education library
 *
 * Trace: spec_id: SPEC-backend-refactor-001, task_id: TASK-001, TASK-007, TASK-012, TASK-016, TASK-023, TASK-079, TASK-081
 */

import { handleGetBookByIsbn } from './handlers/book-info-handler';
import {
  handleCreateBookRequest,
  handleDeleteBookRequest,
  handleGetBookRequests,
} from './handlers/book-request-handler';
import {
  handleBooksApi,
  handleCreateManualBook,
  handleGetBook,
  handleUpdateReadingDates,
  handleUpdateReadStatus,
} from './handlers/books-handler';
import {
  handleCalendarSettings,
  handleGetCalendarFeed,
} from './handlers/calendar-feed-handler';
import {
  handleGetCronRuns,
  handleGetLatestCronRuns,
} from './handlers/cron-runs-handler';
import { handleExternalSearch } from './handlers/external-search-handler';
import { handleLibraryAccounts } from './handlers/library-accounts-handler';
import { handleNewBooksApi } from './handlers/new-books-handler';
import {
  handleCreateNote,
  handleDeleteNote,
  handleGetNotes,
  handleUpdateNote,
} from './handlers/notes-handler';
import {
  handleCreatePlannedLoan,
  handleDeletePlannedLoan,
  handleGetPlannedLoans,
} from './handlers/planned-loans-handler';
import { handlePracticeDraw } from './handlers/practice-handler';
import {
  dispatchSejong,
  handleScheduledSejong,
  scheduledSejongPath,
} from './handlers/scheduled-sejong';
import { handleSearchBooksApi } from './handlers/search-handler';
import { handleSyncBooks, syncBooksCore } from './handlers/sync-handler';
import {
  handleTelegramLink,
  handleTelegramWebhook,
} from './handlers/telegram-link-handler';
import {
  type AuthenticatedUser,
  authenticateRequest,
  broadcastDueSoonBooks,
  checkAndRenewBooks,
  createBookRepository,
  createCronRunRepository,
  DAILY_CRON,
  type DueSoonBroadcastOutcome,
  type ICronRunRepository,
  LibraryApiError,
  logRenewalResults,
  type RenewalConfig,
} from './services';
import { createLibraryJob, InactiveLibraryJob } from './services/library-job';
import {
  measurePhase,
  type PhaseResult,
  recordPhases,
  runDailyReaders,
} from './services/library-schedule';
import type { Env } from './types';
import {
  DEFAULT_RENEWAL_DAYS_BEFORE_DUE,
  DEFAULT_RENEWAL_MAX_COUNT,
  jsonResponse,
  OWNER_USER_ID,
} from './utils';

const ADMIN_ONLY_PATHS = new Set([
  '/api/books/sync',
  '/api/cron-runs',
  '/api/cron-runs/latest',
]);

function requiresAccessAuth(pathname: string): boolean {
  return pathname === '/trigger' || pathname.startsWith('/api/');
}

export default {
  /**
   * Cron Trigger Handler - Notes broadcast and sync
   */
  async scheduled(
    event: ScheduledEvent,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    // Trace: spec_id: SPEC-scheduler-001, task_id: TASK-070
    if (event.cron === DAILY_CRON) {
      const repo = createCronRunRepository(env.DB as D1Database);
      ctx.waitUntil(handleRenewalThenNotify(repo, event.cron, env));
    } else {
      console.warn(
        `[BookFlow] Unknown cron '${event.cron}', skipping renewal workflow`,
      );
    }
  },

  /**
   * HTTP Request Handler
   * /api/* (except the calendar feed and Telegram webhook POST) and /trigger require
   * a verified Cloudflare Access identity; data is scoped to that user.
   */
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === scheduledSejongPath)
      return handleScheduledSejong(request, env);

    // Access-bypassed; the handler checks the feed token itself
    if (url.pathname === '/api/calendar.ics') {
      return handleGetCalendarFeed(request.method, url.searchParams, env);
    }

    if (request.method === 'POST' && url.pathname === '/api/telegram/webhook') {
      return handleTelegramWebhook(request, env);
    }

    // Health check endpoint
    if (url.pathname === '/health') {
      return new Response(
        JSON.stringify({ status: 'ok', timestamp: new Date().toISOString() }),
        {
          headers: { 'Content-Type': 'application/json' },
        },
      );
    }

    if (requiresAccessAuth(url.pathname)) {
      const auth = await authenticateRequest(request, env);
      if (!auth.ok) {
        return jsonResponse(
          { error: auth.error },
          { status: auth.status, headers: { 'Cache-Control': 'no-store' } },
        );
      }
      if (ADMIN_ONLY_PATHS.has(url.pathname) && !auth.user.isAdmin) {
        return jsonResponse(
          { error: 'Forbidden' },
          { status: 403, headers: { 'Cache-Control': 'no-store' } },
        );
      }

      const response = await routeAuthenticatedRequest(
        request,
        env,
        ctx,
        url,
        auth.user,
      );
      if (response) {
        return response;
      }
    }

    // Serve static assets (SPA) via Cloudflare Assets binding
    if (!env.ASSETS) {
      console.error('[BookFlow] ASSETS binding not configured');
      return new Response('Service configuration error', { status: 500 });
    }
    const assetResponse = await env.ASSETS.fetch(request);
    if (assetResponse.status !== 404) {
      return assetResponse;
    }

    // SPA fallback to index.html when navigating client-side routes
    const acceptHeader = request.headers.get('accept') || '';
    if (acceptHeader.includes('text/html')) {
      const indexResponse = await env.ASSETS.fetch(
        new Request(new URL('/index.html', request.url).toString(), request),
      );
      if (indexResponse.status !== 404) {
        return indexResponse;
      }
    }

    return new Response('Not Found', { status: 404 });
  },
};

async function routeAuthenticatedRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL,
  user: AuthenticatedUser,
): Promise<Response | null> {
  const userId = user.id;

  if (url.pathname === '/api/telegram/link') {
    return handleTelegramLink(request, env, userId);
  }

  if (url.pathname === '/api/calendar-feed') {
    return handleCalendarSettings(request, env, userId);
  }

  const accounts = url.pathname.match(
    /^\/api\/library-accounts(?:\/([^/]+))?$/,
  );
  if (accounts) return handleLibraryAccounts(request, env, userId, accounts[1]);

  if (url.pathname === '/api/me' && request.method === 'GET') {
    return jsonResponse(
      { isAdmin: user.isAdmin },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  }

  if (url.pathname === '/api/books' && request.method === 'GET') {
    return handleBooksApi(env, userId);
  }

  if (url.pathname === '/api/books/manual' && request.method === 'POST') {
    return handleCreateManualBook(env, userId, request);
  }

  if (url.pathname === '/api/cron-runs/latest' && request.method === 'GET') {
    return handleGetLatestCronRuns(env);
  }

  if (url.pathname === '/api/cron-runs' && request.method === 'GET') {
    return handleGetCronRuns(env, request);
  }

  // New books API endpoint (신착 도서)
  if (url.pathname === '/api/new-books' && request.method === 'GET') {
    return handleNewBooksApi(request);
  }

  // Library search API endpoint
  if (url.pathname === '/api/search' && request.method === 'GET') {
    return handleSearchBooksApi(request);
  }

  // External (Kakao) keyword search — books the library does not hold
  if (url.pathname === '/api/external-search' && request.method === 'GET') {
    return handleExternalSearch(env, request);
  }

  // Book metadata lookup by ISBN (Kakao)
  const isbnMatch = url.pathname.match(/^\/api\/isbn\/(.+)$/);
  if (isbnMatch && request.method === 'GET') {
    const isbn = decodeURIComponent(isbnMatch[1]);
    return handleGetBookByIsbn(env, isbn, url.origin);
  }

  // Planned loans API endpoints
  if (url.pathname === '/api/planned-loans') {
    if (request.method === 'GET') {
      return handleGetPlannedLoans(env, userId);
    }
    if (request.method === 'POST') {
      return handleCreatePlannedLoan(env, userId, request);
    }
  }

  const plannedLoanMatch = url.pathname.match(/^\/api\/planned-loans\/(\d+)$/);
  if (plannedLoanMatch && request.method === 'DELETE') {
    const plannedId = parseInt(plannedLoanMatch[1], 10);
    return handleDeletePlannedLoan(env, userId, plannedId);
  }

  // Book requests API endpoints (희망도서 신청 목록)
  if (url.pathname === '/api/book-requests') {
    if (request.method === 'GET') {
      return handleGetBookRequests(env, userId);
    }
    if (request.method === 'POST') {
      return handleCreateBookRequest(env, userId, request);
    }
  }

  const bookRequestMatch = url.pathname.match(/^\/api\/book-requests\/(\d+)$/);
  if (bookRequestMatch && request.method === 'DELETE') {
    const requestId = parseInt(bookRequestMatch[1], 10);
    return handleDeleteBookRequest(env, userId, requestId);
  }

  // Neither job accepts a target. Access has already verified the caller.
  if (
    request.method === 'POST' &&
    (url.pathname === '/api/books/sync' || url.pathname === '/trigger')
  ) {
    // workerd supplies a stream even for Content-Length: 0. Check for data
    // without buffering an arbitrary request body.
    if (
      url.search ||
      (request.body && !(await request.body.getReader().read()).done)
    ) {
      return jsonResponse(
        { error: 'This operation takes no arguments' },
        { status: 400 },
      );
    }
    if (url.pathname === '/api/books/sync') return handleSyncBooks(env, userId);
    ctx.waitUntil(runManualRefresh(env, userId));
    return jsonResponse({ message: 'Task triggered' });
  }

  // Get single book endpoint
  // Trace: spec_id: SPEC-book-detail-001, task_id: TASK-030
  const singleBookMatch = url.pathname.match(/^\/api\/books\/(\d+)$/);
  if (singleBookMatch && request.method === 'GET') {
    const bookId = parseInt(singleBookMatch[1], 10);
    return handleGetBook(env, userId, bookId);
  }

  // Update read status endpoint
  const readStatusMatch = url.pathname.match(
    /^\/api\/books\/(\d+)\/read-status$/,
  );
  if (readStatusMatch && request.method === 'PATCH') {
    const bookId = parseInt(readStatusMatch[1], 10);
    return handleUpdateReadStatus(env, userId, bookId, request);
  }

  const readingDatesMatch = url.pathname.match(
    /^\/api\/books\/(\d+)\/reading-dates$/,
  );
  if (readingDatesMatch && request.method === 'PUT') {
    return handleUpdateReadingDates(
      env,
      userId,
      Number(readingDatesMatch[1]),
      request,
    );
  }

  // Notes API endpoints
  // GET /api/books/:id/notes - Get notes for a book
  // POST /api/books/:id/notes - Create a note
  const bookNotesMatch = url.pathname.match(/^\/api\/books\/(\d+)\/notes$/);
  if (bookNotesMatch) {
    const bookId = parseInt(bookNotesMatch[1], 10);

    if (request.method === 'GET') {
      return handleGetNotes(env, userId, bookId);
    }

    if (request.method === 'POST') {
      const body = await request.json().catch(() => null);
      return handleCreateNote(env, userId, bookId, body, ctx);
    }
  }

  // PUT /api/notes/:id - Update a note
  // DELETE /api/notes/:id - Delete a note
  const noteMatch = url.pathname.match(/^\/api\/notes\/(\d+)$/);
  if (noteMatch) {
    const noteId = parseInt(noteMatch[1], 10);

    if (request.method === 'PUT') {
      const body = await request.json().catch(() => null);
      return handleUpdateNote(env, userId, noteId, body, ctx);
    }

    if (request.method === 'DELETE') {
      return handleDeleteNote(env, userId, noteId);
    }
  }

  // Practice sheet endpoint
  if (url.pathname === '/api/practice/today' && request.method === 'GET') {
    return handlePracticeDraw(env, userId, request);
  }

  return null;
}

type LibraryJob = ReturnType<typeof createLibraryJob>;

async function runLibraryPhases(env: Env, userId: number, cronExpr: string) {
  const job = createLibraryJob(env, userId);
  const renewal = await measurePhase('renewal', cronExpr, () =>
    handleScheduledRenewal(env, job),
  );
  const sync = await measurePhase('sync', cronExpr, () =>
    handleScheduledSync(env, job, cronExpr === DAILY_CRON),
  );
  return { renewal, sync };
}

async function runManualRefresh(env: Env, userId: number) {
  const { renewal, sync } = await runLibraryPhases(env, userId, 'manual');
  if (userId === OWNER_USER_ID)
    await recordPhases(createCronRunRepository(env.DB), renewal, sync);
}

async function handleRenewalThenNotify(
  repo: ICronRunRepository,
  cronExpr: string,
  env: Env,
): Promise<void> {
  const syncStartedAt = Date.now();
  const ownerSyncFailed = await runDailyReaders(env, repo, (userId) =>
    runLibraryPhases(env, userId, cronExpr),
  );
  // Send reminders from each reader's latest snapshot after all syncs,
  // even when an overlapping job held a reader's lease.
  if (ownerSyncFailed) await sendScheduledSyncAlert(env);
  await recordPhases(
    repo,
    await measurePhase('due_soon_broadcast', cronExpr, () =>
      handleDueSoonBroadcast(env, syncStartedAt),
    ),
  );
}

const DUE_SOON_PHASE_RESULTS: Record<DueSoonBroadcastOutcome, PhaseResult> = {
  sent: { status: 'success', detail: 'sent due-soon message' },
  already_sent: {
    status: 'skipped',
    detail: 'due-soon message already sent today',
  },
  no_due_books: { status: 'skipped', detail: 'no due-soon books' },
  missing_credentials: {
    status: 'skipped',
    detail: 'Telegram credentials missing',
  },
};

/**
 * Due-soon books broadcast handler (Telegram)
 */
async function handleDueSoonBroadcast(
  env: Env,
  syncStartedAt: number,
): Promise<PhaseResult> {
  console.log(
    `[DueSoonBroadcast] Starting due-soon broadcast at ${new Date().toISOString()}`,
  );

  try {
    const outcome = await broadcastDueSoonBooks(env, { syncStartedAt });
    const result = DUE_SOON_PHASE_RESULTS[outcome];
    console.log(`[DueSoonBroadcast] ${result.status}: ${result.detail}`);
    return result;
  } catch {
    const message = 'Telegram delivery failed';
    console.error(`[DueSoonBroadcast] Broadcast failed: ${message}`);
    return { status: 'failure', detail: message };
  }
}

/**
 * Scheduled sync handler - syncs books from library to DB
 */
async function handleScheduledSync(
  env: Env,
  job: LibraryJob,
  scheduled: boolean,
): Promise<PhaseResult> {
  console.log(
    `[ScheduledSync] Starting scheduled sync at ${new Date().toISOString()}`,
  );

  try {
    const summary = scheduled
      ? await syncBooksCore(env, job, dispatchSejong)
      : await syncBooksCore(env, job);
    const detail = `added=${summary.added} updated=${summary.updated} unchanged=${summary.unchanged} returned=${summary.returned}`;
    console.log(
      `[ScheduledSync] Summary total=${summary.total_charges} ${detail}`,
    );
    return { status: 'success', detail };
  } catch (error) {
    if (error instanceof InactiveLibraryJob)
      return { status: 'skipped', detail: 'Account unavailable' };
    const message = 'Library sync failed';
    console.error('[ScheduledSync]', message);
    return { status: 'failure', detail: message };
  }
}

/**
 * Scheduled renewal handler - checks for overdue/due-soon books and renews them
 */
async function handleScheduledRenewal(
  env: Env,
  job: LibraryJob,
): Promise<PhaseResult> {
  console.log(
    `[ScheduledRenewal] Starting scheduled renewal at ${new Date().toISOString()}`,
  );

  try {
    const libraryClient = await job.client();

    const config: RenewalConfig = {
      maxRenewCount: DEFAULT_RENEWAL_MAX_COUNT,
      daysBeforeDue: DEFAULT_RENEWAL_DAYS_BEFORE_DUE,
      minDaysRemaining: -1,
    };

    // A disconnect or edit can cancel the job during the final request.
    const results = await libraryClient
      .getCharges()
      .then((charges) => checkAndRenewBooks(libraryClient, charges, config))
      .finally(job.check);
    // The legacy renewal_logs table has no user column.
    if (job.userId === OWNER_USER_ID) {
      await logRenewalResults(createBookRepository(env.DB, job), results);
    }

    const successCount = results.filter((r) => r.success).length;
    const failCount = results.filter((r) => !r.success).length;
    const detail = `renewed=${successCount} failed=${failCount}`;
    console.log(`[ScheduledRenewal] Completed: ${detail}`);
    const status =
      results.length === 0 ? 'skipped' : failCount > 0 ? 'failure' : 'success';
    return { status, detail };
  } catch (error) {
    if (error instanceof InactiveLibraryJob)
      return { status: 'skipped', detail: 'Account unavailable' };
    const message =
      error instanceof LibraryApiError &&
      error.message === 'Incomplete current charge list'
        ? error.message
        : 'Library renewal failed';
    console.error(`[ScheduledRenewal] Failed: ${message}`);
    return { status: 'failure', detail: message };
  }
}

async function sendScheduledSyncAlert(env: Env): Promise<void> {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
    console.warn(
      '[ScheduledSync] Telegram credentials missing; skipping alert',
    );
    return;
  }

  const url = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`;

  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(5000),
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: env.TELEGRAM_CHAT_ID,
        text: '[ScheduledSync] Library sync failed',
        disable_web_page_preview: true,
      }),
    });

    if (!response.ok) {
      console.error(
        `[ScheduledSync] Telegram alert failed: ${response.status}`,
      );
    }
  } catch {
    console.error('[ScheduledSync] Telegram alert failed');
  }
}
