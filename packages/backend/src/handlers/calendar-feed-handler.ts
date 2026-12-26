import { z } from 'zod';
import { createBookRepository } from '../services/book-repository';
import { createCalendarFeedRepository } from '../services/calendar-feed-repository';
import { createDueDateCalendar } from '../services/due-date-calendar';
import { createLibraryAccountRepository } from '../services/library-account-repository';
import { libraryNames, staleReason } from '../services/loan-freshness';
import type { Env } from '../types';
import { MAX_RENEWALS_PER_LOAN } from '../utils/constants';
import { jsonResponse } from '../utils/response';

const tokenParams = z.tuple([z.string().regex(/^bf_[a-f0-9]{64}$/)]);
const issueRequest = z.strictObject({ replace: z.boolean() });
const cacheHeaders = { 'Cache-Control': 'private, no-store' };

function error(status: number, message: string) {
  return jsonResponse({ error: message }, { status, headers: cacheHeaders });
}

function hash(token: string) {
  return crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
}

function encodeDigest(hash: ArrayBuffer) {
  return btoa(String.fromCharCode(...new Uint8Array(hash)));
}

async function resolveReader(token: string, env: Env) {
  const digest = encodeDigest(await hash(token));
  return createCalendarFeedRepository(env.DB).findUserId(digest);
}

export async function handleCalendarSettings(
  request: Request,
  env: Env,
  userId: number,
) {
  const repo = createCalendarFeedRepository(env.DB);
  try {
    if (request.method === 'GET') {
      return jsonResponse(
        { active: await repo.isActive(userId) },
        { headers: cacheHeaders },
      );
    }
    if (request.method === 'DELETE') {
      await repo.revoke(userId);
      return jsonResponse({ active: false }, { headers: cacheHeaders });
    }
    if (request.method !== 'PUT') return error(405, 'METHOD_NOT_ALLOWED');
    const input = issueRequest.safeParse(
      await request.json().catch(() => null),
    );
    if (!input.success) return error(400, 'INVALID_REQUEST');

    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const token =
      'bf_' +
      Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    const digest = encodeDigest(await hash(token));
    if (!(await repo.save(userId, digest, input.data.replace))) {
      return error(409, 'FEED_CHANGED');
    }
    const url = new URL('/api/calendar.ics', request.url);
    url.searchParams.set('token', token);
    return jsonResponse({ url: url.href }, { headers: cacheHeaders });
  } catch {
    return error(500, 'Calendar settings unavailable');
  }
}

export async function handleGetCalendarFeed(
  method: string,
  params: URLSearchParams,
  env: Env,
): Promise<Response> {
  try {
    const token = tokenParams.safeParse(params.getAll('token'));
    const userId =
      (method === 'GET' || method === 'HEAD') && token.success
        ? await resolveReader(token.data[0], env)
        : undefined;
    if (userId === undefined) {
      return new Response('Not Found', { status: 404, headers: cacheHeaders });
    }
    const loans = await createBookRepository(env.DB).findLoansDueForReturn(
      userId,
      MAX_RENEWALS_PER_LOAN,
    );
    if (method === 'GET') {
      const accounts = createLibraryAccountRepository(env.DB);
      for (const library of new Set(loans.map((loan) => loan.library))) {
        let reason: string | undefined;
        try {
          reason = staleReason(await accounts.get(userId, library));
        } catch {
          console.warn('[CalendarFeed] Failed to load library status');
          reason = '연결 상태 확인 불가';
        }
        if (!reason) continue;
        // One event can include books from multiple libraries on the same day.
        for (const loan of loans) {
          if (loan.library === library) {
            loan.title += ` [${libraryNames[library]} · ${reason}]`;
          }
        }
      }
    }
    return new Response(
      method === 'HEAD' ? null : createDueDateCalendar(loans),
      {
        headers: {
          ...cacheHeaders,
          'Content-Type': 'text/calendar; charset=utf-8',
        },
      },
    );
  } catch {
    console.error('[CalendarFeed] Failed to load loan due dates');
    return error(500, 'Calendar feed unavailable');
  }
}
