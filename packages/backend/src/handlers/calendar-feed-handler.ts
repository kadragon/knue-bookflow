import { z } from 'zod';
import { createBookRepository } from '../services/book-repository';
import { createCalendarFeedRepository } from '../services/calendar-feed-repository';
import { createDueDateCalendar } from '../services/due-date-calendar';
import type { Env } from '../types';
import { MAX_RENEWALS_PER_LOAN, OWNER_USER_ID } from '../utils/constants';
import { jsonResponse } from '../utils/response';

const tokenParams = z.tuple([z.string().min(1)]);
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
  const digest = await hash(token);
  if (
    env.CALENDAR_FEED_TOKEN &&
    crypto.subtle.timingSafeEqual(digest, await hash(env.CALENDAR_FEED_TOKEN))
  ) {
    return OWNER_USER_ID;
  }
  if (!/^bf_[a-f0-9]{64}$/.test(token)) return undefined;
  return createCalendarFeedRepository(env.DB).findUserId(encodeDigest(digest));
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
