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
import {
  createOwnerLibraryJob,
  InactiveLibraryJob,
} from './services/owner-library-job';
import type { CronPhase, Env } from './types';
import {
  DEFAULT_RENEWAL_DAYS_BEFORE_DUE,
  DEFAULT_RENEWAL_MAX_COUNT,
  jsonResponse,
} from './utils';

const ADMIN_ONLY_PATHS = new Set([
  '/trigger',
  '/api/books/sync',
  '/api/cron-runs',
  '/api/cron-runs/latest',
]);

function requiresAccessAuth(pathname: string): boolean {
  return pathname === '/trigger' || pathname.startsWith('/api/');
}

type PhaseResult = {
  status: 'success' | 'failure' | 'skipped';
  detail: string | null;
};

async function runPhase(
  repo: ICronRunRepository,
  phase: CronPhase,
  cronExpr: string,
  fn: () => Promise<PhaseResult>,
): Promise<PhaseResult> {
  const startedAt = new Date().toISOString();
  const startTs = Date.now();
  let result: PhaseResult;
  try {
    result = await fn();
  } catch {
    result = {
      status: 'failure',
      detail: 'Phase failed',
    };
  }
  const finishedAt = new Date().toISOString();
  try {
    await repo.record({
      phase,
      status: result.status,
      started_at: startedAt,
      finished_at: finishedAt,
      duration_ms: Date.now() - startTs,
      detail: result.detail,
      cron_expr: cronExpr,
    });
  } catch (err) {
    console.error(`[CronObs] record failed phase=${phase}:`, err);
  }
  return result;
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

  // Library-DB sync endpoint
  if (url.pathname === '/api/books/sync' && request.method === 'POST') {
    return handleSyncBooks(env);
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

  // Manual trigger endpoint
  // POST only - triggering task has side effects, violates REST if GET allowed
  if (url.pathname === '/trigger' && request.method === 'POST') {
    const repo = createCronRunRepository(env.DB as D1Database);
    ctx.waitUntil(runLibraryPhases(repo, 'manual', env));
    return new Response(JSON.stringify({ message: 'Task triggered' }), {
      headers: { 'Content-Type': 'application/json' },
    });
  }

  return null;
}

/**
 * Sequential handler: renewal → sync → due-soon notification
 * Ensures renewed due dates are reflected before sending due-soon alerts.
 */
async function handleRenewalThenNotify(
  repo: ICronRunRepository,
  cronExpr: string,
  env: Env,
): Promise<void> {
  await runLibraryPhases(repo, cronExpr, env);
  await runPhase(repo, 'due_soon_broadcast', cronExpr, () =>
    handleDueSoonBroadcast(env),
  );
}

type OwnerJob = ReturnType<typeof createOwnerLibraryJob>;

async function runLibraryPhases(
  repo: ICronRunRepository,
  cronExpr: string,
  env: Env,
) {
  const job = createOwnerLibraryJob(env);
  await runPhase(repo, 'renewal', cronExpr, () =>
    handleScheduledRenewal(env, job),
  );
  await runPhase(repo, 'sync', cronExpr, () => handleScheduledSync(env, job));
}

const DUE_SOON_PHASE_RESULTS: Record<DueSoonBroadcastOutcome, PhaseResult> = {
  sent: { status: 'success', detail: 'sent due-soon message' },
  no_due_books: { status: 'skipped', detail: 'no due-soon books' },
  missing_credentials: {
    status: 'skipped',
    detail: 'Telegram credentials missing',
  },
};

/**
 * Due-soon books broadcast handler (Telegram)
 */
async function handleDueSoonBroadcast(env: Env): Promise<PhaseResult> {
  console.log(
    `[DueSoonBroadcast] Starting due-soon broadcast at ${new Date().toISOString()}`,
  );

  try {
    const outcome = await broadcastDueSoonBooks(env);
    const result = DUE_SOON_PHASE_RESULTS[outcome];
    console.log(`[DueSoonBroadcast] ${result.status}: ${result.detail}`);
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error(`[DueSoonBroadcast] Broadcast failed: ${message}`);
    return { status: 'failure', detail: message };
  }
}

/**
 * Scheduled sync handler - syncs books from library to DB
 */
async function handleScheduledSync(
  env: Env,
  job: OwnerJob,
): Promise<PhaseResult> {
  console.log(
    `[ScheduledSync] Starting scheduled sync at ${new Date().toISOString()}`,
  );

  try {
    const summary = await syncBooksCore(env, job);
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
    await sendScheduledSyncAlert(env);
    return { status: 'failure', detail: message };
  }
}

/**
 * Scheduled renewal handler - checks for overdue/due-soon books and renews them
 */
async function handleScheduledRenewal(
  env: Env,
  job: OwnerJob,
): Promise<PhaseResult> {
  console.log(
    `[ScheduledRenewal] Starting scheduled renewal at ${new Date().toISOString()}`,
  );

  try {
    const libraryClient = await job.client();
    const charges = await libraryClient.getCharges();
    const bookRepository = createBookRepository(env.DB, job.id);

    const config: RenewalConfig = {
      maxRenewCount: DEFAULT_RENEWAL_MAX_COUNT,
      daysBeforeDue: DEFAULT_RENEWAL_DAYS_BEFORE_DUE,
      minDaysRemaining: -1,
    };

    const results = await checkAndRenewBooks(libraryClient, charges, config);
    await logRenewalResults(bookRepository, results);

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
