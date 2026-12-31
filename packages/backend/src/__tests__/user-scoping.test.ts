/// <reference types="node" />

/**
 * Per-user data separation, end to end: real Access JWT verification, the
 * Worker router, handlers and repositories over the migrated schema.
 */

import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import worker from '../index';
import {
  BookRepository,
  BookRequestRepository,
  clearAccessSigningKeyCache,
  createNoteSelectionRepository,
  NoteRepository,
  PlannedLoanDismissalRepository,
  PlannedLoanRepository,
  UserRepository,
} from '../services';
import { DAILY_CRON } from '../services/note-broadcast';
import { createTelegramLinkRepository } from '../services/telegram-link-repository';
import type { Env } from '../types';
import {
  certsFetch,
  generateSigningKey,
  type SigningKey,
  signToken,
} from './helpers/access-jwt';
import { saveOwnerAccount } from './helpers/owner-account';
import { createMigratedDatabase, createSqliteD1 } from './helpers/sqlite-d1';

const TEAM_ORIGIN = 'https://bookflow-test.cloudflareaccess.com';
const AUD = 'bookflow-aud';
const ADMIN = 'admin@example.com';
const MEMBER = 'member@example.com';
const OWNER_ID = 1;
const MEMBER_ID = 2;
const ctx = {
  waitUntil: vi.fn(),
  passThroughOnException: vi.fn(),
} as unknown as ExecutionContext;

let signingKey: SigningKey;
let db: DatabaseSync;
let env: Env;

beforeAll(async () => {
  signingKey = await generateSigningKey('kid-1');
});

function seed(database: DatabaseSync): void {
  database.exec(`
    INSERT INTO users (id, email, access_sub) VALUES (2, '${MEMBER}', 'sub-2');

    INSERT INTO books (id, user_id, charge_id, isbn, title, author, charge_date, due_date, renew_count, is_renewable)
    VALUES
      (1, 1, 'c-1', '111', 'Owner Book', 'A', '2026-11-01', '2026-11-30', 1, 0),
      (2, 2, 'c-1', '222', 'Member Book', 'B', '2026-11-02', '2026-11-30', 1, 0);

    INSERT INTO notes (id, book_id, page_number, content)
    VALUES (1, 1, 10, 'owner note'), (2, 2, 20, 'member note');

    INSERT INTO planned_loans (id, user_id, library_biblio_id, source, title, author)
    VALUES (1, 1, 100, 'request_book', 'Owner Plan', 'A'),
           (2, 2, 100, 'search', 'Member Plan', 'B');

    INSERT INTO planned_loan_dismissals (user_id, library_biblio_id) VALUES (1, 300);

    INSERT INTO book_requests (id, user_id, isbn13, title)
    VALUES (1, 1, '9780000000001', 'Owner Request'),
           (2, 2, '9780000000001', 'Member Request');
  `);
}

beforeEach(() => {
  clearAccessSigningKeyCache();
  vi.stubGlobal('fetch', certsFetch(TEAM_ORIGIN, signingKey));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMigratedDatabase();
  seed(db);
  env = {
    DB: createSqliteD1(db),
    ASSETS: {
      fetch: async () => new Response('Not Found', { status: 404 }),
    } as unknown as Fetcher,
    KAKAO_REST_API_KEY: 'kakao',
    TELEGRAM_BOT_TOKEN: 'bot',
    TELEGRAM_CHAT_ID: 'chat',
    ENVIRONMENT: 'production',
    ACCESS_TEAM_DOMAIN: 'bookflow-test.cloudflareaccess.com',
    ACCESS_AUD: AUD,
    ADMIN_EMAIL: ADMIN,
  };
});

afterEach(() => {
  db.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function call(
  path: string,
  options: {
    as?: string;
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {},
): Promise<Response> {
  const headers: Record<string, string> = { ...options.headers };
  if (options.as) {
    headers['Cf-Access-Jwt-Assertion'] = await signToken(signingKey, {
      aud: [AUD],
      iss: TEAM_ORIGIN,
      exp: Math.floor(Date.now() / 1000) + 600,
      email: options.as,
      sub: `sub-${options.as}`,
    });
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  return worker.fetch(
    new Request(`https://book.example.com${path}`, {
      method: options.method ?? 'GET',
      headers,
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    env,
    ctx,
  );
}

function scalar(sql: string): unknown {
  const row = db.prepare(sql).get() as Record<string, unknown> | undefined;
  return row ? Object.values(row)[0] : undefined;
}

describe('personal due reminders', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-24T15:00:00Z')); // Nov 25 KST
    db.exec(`
      UPDATE library_accounts SET job_id = 'busy', job_expires_at = unixepoch() + 60;
      INSERT INTO users (id, email, access_sub) VALUES (3, 'third@example.com', 'sub-3');
      INSERT INTO telegram_links (user_id, chat_id) VALUES (2, 202);
      INSERT INTO books (user_id, library, charge_id, title, charge_date, due_date, discharge_date)
      VALUES
        (2, 'sejong', 'c-1', 'Sejong loan', '2026-11-10', '2026-11-25', NULL),
        (2, 'sejong', 'c-2', 'Returned', '2026-11-10', '2026-11-26', '2026-11-24'),
        (2, 'knue', 'c-3', 'Later', '2026-11-10', '2026-12-01', NULL),
        (3, 'knue', 'c-1', 'Unlinked', '2026-11-10', '2026-11-26', NULL);
    `);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function daily(failFirst = false, expectedCount = 2) {
    const sent: { chat_id: string | number; text: string }[] = [];
    const waitUntil = vi.mocked(ctx.waitUntil).mockClear();
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      if (failFirst && sent.length === 1) throw new Error('private failure');
      return Response.json({ ok: true, result: { message_id: 10 } });
    });
    await worker.scheduled(
      { cron: DAILY_CRON, scheduledTime: Date.now() } as ScheduledEvent,
      env,
      ctx,
    );
    await Promise.all(waitUntil.mock.calls.map(([work]) => work));
    expect(sent).toHaveLength(expectedCount);
    return Object.fromEntries(sent.map(({ chat_id, text }) => [chat_id, text]));
  }

  it('keeps one owner destination through Start and isolates both libraries', async () => {
    const links = createTelegramLinkRepository(env.DB);
    await links.issue(OWNER_ID, 'pending');
    db.exec('SAVEPOINT before_delivery');
    const pending = await daily();
    expect(pending).toEqual({
      chat: expect.stringContaining('Owner Book'),
      '202': expect.stringContaining('Member Book'),
    });
    expect(pending.chat).not.toMatch(/Member Book|Sejong loan|Unlinked/);
    expect(pending['202']).not.toMatch(/Owner Book|Returned|Later|Unlinked/);
    expect(pending['202']).toContain('한국교원대학교 도서관');
    expect(pending['202']).toContain('국립세종도서관');
    expect(pending['202']).toContain('Sejong loan');
    expect(pending['202'].match(/연장 가능/g)).toHaveLength(1);

    await links.consume('pending', 101);
    expect(await daily(false, 0)).toEqual({});
    expect(
      scalar(
        "SELECT detail FROM cron_runs WHERE phase = 'due_soon_broadcast' ORDER BY id DESC LIMIT 1",
      ),
    ).toBe('due-soon message already sent today');

    // Compare each destination against the same loans before any delivery.
    db.exec('ROLLBACK TO before_delivery');
    await links.consume('pending', 101);
    db.exec('SAVEPOINT linked');
    const linked = { '101': pending.chat, '202': pending['202'] };
    expect(await daily()).toEqual(linked);
    db.exec('ROLLBACK TO linked');
    env.TELEGRAM_CHAT_ID = '';
    expect(await daily()).toEqual(linked);
  });

  it('continues after a failed send without retrying on the legacy chat', async () => {
    db.exec('INSERT INTO telegram_links (user_id, chat_id) VALUES (1, 101)');
    expect(await daily(true)).toEqual({
      '101': expect.stringContaining('Owner Book'),
      '202': expect.stringContaining('Member Book'),
    });
    expect(
      scalar("SELECT detail FROM cron_runs WHERE phase = 'due_soon_broadcast'"),
    ).toBe('Telegram delivery failed');
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(
      'private failure',
    );
  });

  it('does not send a second reminder on manual refresh by a linked reader', async () => {
    const waitUntil = vi.mocked(ctx.waitUntil).mockClear();
    expect(
      (await call('/trigger', { as: MEMBER, method: 'POST' })).status,
    ).toBe(200);
    await waitUntil.mock.calls[0][0];
    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url))).toEqual([
      `${TEAM_ORIGIN}/cdn-cgi/access/certs`,
    ]);
  });
});

describe('personal calendar subscriptions', () => {
  const settings = '/api/calendar-feed';
  const feed = '/api/calendar.ics';
  const read = (token: string) => call(`${feed}?token=${token}`);
  const issue = async (as: string, replace = false) => {
    const response = await call(settings, {
      as,
      method: 'PUT',
      body: { replace },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    const { url } = (await response.json()) as { url: string };
    expect(url).toMatch(
      /^https:\/\/book\.example\.com\/api\/calendar\.ics\?token=[\w-]+$/,
    );
    return new URL(url).searchParams.get('token') as string;
  };

  it('uses verified identity for writes and never returns a stored URL', async () => {
    for (const method of ['GET', 'PUT', 'DELETE']) {
      expect((await call(settings, { method })).status).toBe(401);
    }
    const status = async (as: string) => (await call(settings, { as })).json();
    expect(await status(MEMBER)).toEqual({ active: false });
    expect(
      (
        await call(settings, {
          as: MEMBER,
          method: 'PUT',
          body: { replace: false, userId: OWNER_ID },
        })
      ).status,
    ).toBe(400);
    const token = await issue(MEMBER);
    expect(await status(MEMBER)).toEqual({ active: true });
    expect(await status(ADMIN)).toEqual({ active: false });
    const digest = createHash('sha256').update(token).digest('base64');
    expect(db.prepare('SELECT * FROM calendar_feeds').all()).toEqual([
      { user_id: MEMBER_ID, token_digest: digest },
    ]);
    expect(() =>
      db
        .prepare(
          'INSERT INTO calendar_feeds (user_id, token_digest) VALUES (1, ?)',
        )
        .run(digest),
    ).toThrow(/UNIQUE/);
    expect(
      (
        await call(settings, {
          as: MEMBER,
          method: 'PUT',
          body: { replace: false },
        })
      ).status,
    ).toBe(409);
    expect((await read(token)).status).toBe(200);
    await call(`${settings}?userId=2`, { as: ADMIN, method: 'DELETE' });
    expect((await read(token)).status).toBe(200);
  });

  it('isolates both libraries and immediately invalidates replaced and revoked URLs', async () => {
    db.exec(`INSERT INTO books (user_id, library, charge_id, title, charge_date, due_date, discharge_date, renew_count, is_renewable)
      VALUES (1, 'sejong', 'c-1', 'Owner Sejong', '2026-11-01', '2026-11-30', NULL, 0, NULL),
             (2, 'sejong', 'c-1', 'Member Sejong', '2026-11-01', '2026-11-30', NULL, 0, 1),
             (2, 'sejong', 'c-2', 'Returned', '2026-11-01', '2026-11-30', '2026-11-02', 0, NULL),
             (2, 'knue', 'c-2', 'Renewable', '2026-11-01', '2026-11-30', NULL, 0, 1)`);
    db.exec(`INSERT INTO library_accounts
      (user_id, library, state, ciphertext, iv, key_version, last_sync_result)
      VALUES (2, 'sejong', 'connected', 'private', 'iv', 1, 'success')`);
    const owner = await issue(ADMIN);
    const member = await issue(MEMBER);
    for (const token of [owner, member]) {
      const reader = token === member ? 'Member' : 'Owner';
      const response = await read(token);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      const ics = await response.text();
      const warning = token === member ? '' : ' [국립세종도서관 · 연결 해제]';
      expect(ics.replaceAll('\r\n ', '')).toContain(
        `SUMMARY:2권 반납\r\nDESCRIPTION:${reader} Book [한국교원대학교 도서관 · 연결 해제]\\n${reader} Sejong${warning}\r\n`,
      );
      expect(ics).not.toMatch(/Returned|Renewable/);
      expect(
        (await call(`${feed}?token=${token}&token=${member}`)).status,
      ).toBe(404);
    }
    const next = await issue(MEMBER, true);
    expect(next).not.toBe(member);
    const old = await read(member);
    expect(old.status).toBe(404);
    expect(old.headers.get('Cache-Control')).toBe('private, no-store');
    expect((await read(next)).status).toBe(200);
    expect(
      await (await call(settings, { as: MEMBER, method: 'DELETE' })).json(),
    ).toEqual({ active: false });
    expect((await read(next)).status).toBe(404);
    expect((await read(owner)).status).toBe(200);
    await call(settings, { as: ADMIN, method: 'DELETE' });
    expect((await read(owner)).status).toBe(404);
    const newOwner = await issue(ADMIN);
    expect((await read('synthetic-legacy')).status).toBe(404);
    expect((await read(newOwner)).status).toBe(200);
  });

  it('keeps private URLs out of logs and error responses even on lookup failure', async () => {
    const token = await issue(MEMBER);
    const url = `${feed}?token=${token}`;
    vi.spyOn(env.DB, 'prepare').mockImplementation(() => {
      throw new Error(url);
    });
    const response = await read(token);
    expect(response.status).toBe(500);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.text()).not.toContain(token);
    for (const log of [console.log, console.warn, console.error]) {
      expect(vi.mocked(log).mock.calls.flat().map(String).join()).not.toContain(
        token,
      );
    }
  });
});

describe('Access authentication at the Worker boundary', () => {
  it.each([
    ['GET', '/api/books'],
    ['GET', '/api/me'],
    ['PUT', '/api/notes/1'],
    ['GET', '/api/search?query=x'],
    ['GET', '/api/new-books'],
    ['GET', '/api/isbn/9780000000001'],
    ['GET', '/api/external-search?query=x'],
    ['POST', '/trigger'],
    ['GET', '/api/unknown'],
  ])('rejects %s %s without an Access JWT', async (method, path) => {
    const response = await call(path, { method });
    expect(response.status).toBe(401);
  });

  it.each(['/api/books', '/api/me'])(
    'ignores the unsigned Cf-Access-Authenticated-User-Email header on %s',
    async (path) => {
      const response = await call(path, {
        headers: { 'Cf-Access-Authenticated-User-Email': ADMIN },
      });
      expect(response.status).toBe(401);
    },
  );

  it.each([
    [ADMIN, true],
    [MEMBER, false],
  ])('returns the verified admin status for %s', async (email, isAdmin) => {
    const response = await call('/api/me', { as: email });

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ isAdmin });
  });

  it('serves the calendar feed without an Access JWT', async () => {
    const response = await call('/api/calendar.ics?token=nope');
    expect(response.status).toBe(404);
    expect(response.headers.get('Content-Type')).not.toContain('json');
  });

  it('creates a user on first sign-in', async () => {
    const response = await call('/api/books', { as: 'New@Example.com' });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ items: [] });
    expect(
      db
        .prepare("SELECT id, email FROM users WHERE email = 'new@example.com'")
        .all(),
    ).toEqual([{ id: 3, email: 'new@example.com' }]);
  });
});

describe('data is scoped to the signed-in user', () => {
  it('keeps matching loans and their notes separate on each reader shelf', async () => {
    db.exec(`INSERT INTO books (user_id, library, charge_id, isbn, title, author, charge_date, due_date)
      SELECT user_id, 'sejong', charge_id, isbn, title, author, charge_date, due_date FROM books`);
    for (const [as, title] of [
      [MEMBER, 'Member Book'],
      [ADMIN, 'Owner Book'],
    ]) {
      const response = await call('/api/books', { as });
      const { items } = (await response.json()) as { items: unknown[] };
      expect(items).toHaveLength(2);
      expect(items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            library: 'knue',
            title,
            noteCount: 1,
            loanOrdinal: 1,
          }),
          expect.objectContaining({
            library: 'sejong',
            title,
            noteCount: 0,
            loanOrdinal: 1,
          }),
        ]),
      );
    }
  });

  it('lists each user own books', async () => {
    const member = (await (
      await call('/api/books', { as: MEMBER })
    ).json()) as {
      items: { dbId: number }[];
    };
    const admin = (await (await call('/api/books', { as: ADMIN })).json()) as {
      items: { dbId: number }[];
    };

    expect(member.items.map((b) => b.dbId)).toEqual([2]);
    expect(admin.items.map((b) => b.dbId)).toEqual([1]);
  });

  it("returns 404 for another user's book and leaves it untouched", async () => {
    expect((await call('/api/books/1', { as: MEMBER })).status).toBe(404);
    expect((await call('/api/books/1/notes', { as: MEMBER })).status).toBe(404);

    const patch = await call('/api/books/1/read-status', {
      as: MEMBER,
      method: 'PATCH',
      body: { readStatus: 'finished' },
    });
    expect(patch.status).toBe(404);
    expect(scalar('SELECT is_read FROM books WHERE id = 1')).toBe(0);

    const create = await call('/api/books/1/notes', {
      as: MEMBER,
      method: 'POST',
      body: { page_number: 1, content: 'sneaky' },
    });
    expect(create.status).toBe(404);
    expect(scalar('SELECT COUNT(*) FROM notes WHERE book_id = 1')).toBe(1);

    expect((await call('/api/books/1', { as: ADMIN })).status).toBe(200);
  });

  it("returns 404 for another user's note and leaves it untouched", async () => {
    const update = await call('/api/notes/1', {
      as: MEMBER,
      method: 'PUT',
      body: { content: 'overwritten' },
    });
    expect(update.status).toBe(404);

    const remove = await call('/api/notes/1', { as: MEMBER, method: 'DELETE' });
    expect(remove.status).toBe(404);

    expect(scalar('SELECT content FROM notes WHERE id = 1')).toBe('owner note');

    const own = await call('/api/notes/2', {
      as: MEMBER,
      method: 'PUT',
      body: { content: 'edited' },
    });
    expect(own.status).toBe(200);
  });

  it('keeps the planned loan if recording its dismissal fails', async () => {
    db.exec(`CREATE TRIGGER fail_dismissal BEFORE INSERT ON planned_loan_dismissals
      BEGIN SELECT RAISE(ABORT, 'dismissal failed'); END`);
    const response = await call('/api/planned-loans/1', {
      as: ADMIN,
      method: 'DELETE',
    });
    expect(response.status).toBe(500);
    expect(scalar('SELECT COUNT(*) FROM planned_loans WHERE id = 1')).toBe(1);
  });

  it("does not delete another user's planned loan or book request", async () => {
    const planned = await call('/api/planned-loans/1', {
      as: MEMBER,
      method: 'DELETE',
    });
    expect(await planned.json()).toEqual({ success: false });
    expect(scalar('SELECT COUNT(*) FROM planned_loans WHERE id = 1')).toBe(1);

    const request = await call('/api/book-requests/1', {
      as: MEMBER,
      method: 'DELETE',
    });
    expect(await request.json()).toEqual({ success: false });
    expect(scalar('SELECT COUNT(*) FROM book_requests WHERE id = 1')).toBe(1);
  });

  it('lists each user own planned loans and book requests', async () => {
    const planned = (await (
      await call('/api/planned-loans', { as: MEMBER })
    ).json()) as { items: { title: string }[] };
    expect(planned.items.map((i) => i.title)).toEqual(['Member Plan']);

    const requests = (await (
      await call('/api/book-requests', { as: MEMBER })
    ).json()) as { items: { title: string }[] };
    expect(requests.items.map((i) => i.title)).toEqual(['Member Request']);
  });

  it('lets each user keep the same library book or isbn13 once', async () => {
    const duplicate = await call('/api/book-requests', {
      as: MEMBER,
      method: 'POST',
      body: { isbn13: '9780000000001', title: 'Again' },
    });
    expect(duplicate.status).toBe(409);

    const fresh = await call('/api/book-requests', {
      as: 'third@example.com',
      method: 'POST',
      body: { isbn13: '9780000000001', title: 'Third' },
    });
    expect(fresh.status).toBe(201);
  });

  it('draws practice notes from the user own notes only', async () => {
    const response = await call('/api/practice/today', { as: MEMBER });
    const body = (await response.json()) as { note: { id: number } };

    expect(body.note.id).toBe(2);
    expect(scalar('SELECT note_id FROM note_send_stats ORDER BY note_id')).toBe(
      2,
    );
  });
});

describe('personal and admin-only routes', () => {
  it.each([
    ['POST', '/api/books/sync'],
    ['GET', '/api/cron-runs'],
    ['GET', '/api/cron-runs/latest'],
  ])('returns 403 for a member on %s %s', async (method, path) => {
    const response = await call(path, { as: MEMBER, method });
    expect(response.status).toBe(403);
  });

  it.each([
    ['/trigger?userId=1', MEMBER, undefined],
    ['/trigger', MEMBER, { userId: OWNER_ID }],
    ['/trigger?userId=2', ADMIN, undefined],
    ['/api/books/sync', ADMIN, { userId: MEMBER_ID }],
  ] as const)(
    'rejects a caller-selected target on %s as %s',
    async (path, as, body) => {
      vi.mocked(ctx.waitUntil).mockClear();
      expect((await call(path, { method: 'POST', as, body })).status).toBe(400);
      expect(ctx.waitUntil).not.toHaveBeenCalled();
      expect(scalar('SELECT COUNT(*) FROM cron_runs')).toBe(0);
    },
  );

  it('accepts a signed-in reader with no account without using owner credentials', async () => {
    await saveOwnerAccount(env);
    vi.mocked(ctx.waitUntil).mockClear();
    const response = await call('/trigger', { as: MEMBER, method: 'POST' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ message: 'Task triggered' });
    await vi.mocked(ctx.waitUntil).mock.calls[0][0];
    expect(scalar('SELECT COUNT(*) FROM cron_runs')).toBe(0);
    expect(
      scalar('SELECT last_sync_at FROM library_accounts WHERE user_id=1'),
    ).toBeNull();
  });

  it('serves cron runs to the admin', async () => {
    const response = await call('/api/cron-runs', { as: ADMIN });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ runs: [] });
  });
});

describe('repositories scope every query by user', () => {
  let d1: D1Database;

  beforeEach(() => {
    d1 = createSqliteD1(db);
  });

  it('books', async () => {
    const repo = new BookRepository(d1);

    expect((await repo.findByChargeId(MEMBER_ID, 'knue', 'c-1'))?.id).toBe(2);
    expect((await repo.findByChargeId(OWNER_ID, 'knue', 'c-1'))?.id).toBe(1);
    expect(await repo.findById(MEMBER_ID, 1)).toBeNull();
    expect(await repo.updateReadStatus(MEMBER_ID, 1, 'finished')).toBe(false);
    expect(await repo.updateReadStatus(OWNER_ID, 1, 'finished')).toBe(true);
    expect(
      (await repo.findByIsbnAndChargeDate(
        MEMBER_ID,
        'knue',
        '111',
        '2026-11-01',
      )) ?? null,
    ).toBeNull();
    expect(
      (await repo.findDueSoonBooks(MEMBER_ID, '2026-11-01', '2026-12-31')).map(
        (b) => b.id,
      ),
    ).toEqual([2]);
    expect(await repo.findLoansDueForReturn(OWNER_ID, 1)).toEqual([
      { dueDate: '2026-11-30', title: 'Owner Book', library: 'knue' },
    ]);
  });

  it('saveBook updates only the user own row for a shared charge id', async () => {
    const repo = new BookRepository(d1);
    const memberBook = await repo.findByChargeId(MEMBER_ID, 'knue', 'c-1');
    if (!memberBook) throw new Error('seed missing');

    await repo.saveBook(MEMBER_ID, { ...memberBook, due_date: '2026-12-31' });

    expect(scalar('SELECT due_date FROM books WHERE id = 2')).toBe(
      '2026-12-31',
    );
    expect(scalar('SELECT due_date FROM books WHERE id = 1')).toBe(
      '2026-11-30',
    );
  });

  it('notes and note send stats', async () => {
    const notes = new NoteRepository(d1);

    expect(await notes.findById(MEMBER_ID, 1)).toBeNull();
    expect(await notes.findByBookId(MEMBER_ID, 1)).toEqual([]);
    expect(
      await notes.create(MEMBER_ID, {
        book_id: 1,
        page_number: 1,
        content: 'x',
      }),
    ).toBeNull();
    expect(await notes.update(MEMBER_ID, 1, { content: 'x' })).toBeNull();
    expect(await notes.delete(MEMBER_ID, 1)).toBe(false);
    expect(
      Object.fromEntries(await notes.countNotesForBookIds(MEMBER_ID, [1, 2])),
    ).toEqual({ 2: 1 });

    const selection = createNoteSelectionRepository(d1);
    expect(
      (await selection.getNoteCandidates(MEMBER_ID)).map((c) => c.note.id),
    ).toEqual([2]);
    await selection.incrementSendCount(MEMBER_ID, 1);
    expect(scalar('SELECT COUNT(*) FROM note_send_stats')).toBe(0);
    await selection.incrementSendCount(OWNER_ID, 1);
    expect(
      scalar('SELECT send_count FROM note_send_stats WHERE note_id = 1'),
    ).toBe(1);
  });

  it('planned loans and dismissals', async () => {
    const planned = new PlannedLoanRepository(d1);
    const dismissals = new PlannedLoanDismissalRepository(d1);

    expect(await planned.findById(MEMBER_ID, 1)).toBeNull();
    expect((await planned.findByCatalogId(MEMBER_ID, 'knue', '100'))?.id).toBe(
      2,
    );
    expect(await planned.findAllCatalogIds(MEMBER_ID, 'knue')).toEqual(['100']);
    expect(await planned.deleteById(MEMBER_ID, 1)).toBe(false);
    expect(await planned.deleteByCatalogIds(MEMBER_ID, 'knue', ['100'])).toBe(
      1,
    );
    expect(scalar('SELECT COUNT(*) FROM planned_loans WHERE user_id = 1')).toBe(
      1,
    );

    expect(await dismissals.findAllCatalogIds(MEMBER_ID, 'knue')).toEqual([]);
    await dismissals.markDismissed(MEMBER_ID, 'knue', '300');
    await dismissals.markDismissed(MEMBER_ID, 'knue', '300');
    expect(await dismissals.findAllCatalogIds(MEMBER_ID, 'knue')).toEqual([
      '300',
    ]);
    expect(await planned.deleteByCatalogIds(OWNER_ID, 'knue', ['100'])).toBe(1);
    expect(await dismissals.findAllCatalogIds(OWNER_ID, 'knue')).toEqual([
      '300',
    ]);
  });

  it('book requests', async () => {
    const requests = new BookRequestRepository(d1);

    expect((await requests.findByIsbn13(MEMBER_ID, '9780000000001'))?.id).toBe(
      2,
    );
    expect(await requests.deleteById(MEMBER_ID, 1)).toBe(false);
    await expect(
      requests.create(MEMBER_ID, {
        isbn13: '9780000000001',
        isbn: null,
        title: 'dup',
        author: null,
        publisher: null,
        pub_date: null,
        cover_url: null,
        aladin_link: null,
      }),
    ).rejects.toMatchObject({ code: 'DUPLICATE_BOOK_REQUEST' });
  });

  it('users', async () => {
    const users = new UserRepository(d1);

    expect(await users.findOrCreateByEmail(MEMBER, 'sub-2')).toBe(MEMBER_ID);
    expect(await users.findOrCreateByEmail(MEMBER, 'sub-rotated')).toBe(
      MEMBER_ID,
    );
    expect(scalar('SELECT access_sub FROM users WHERE id = 2')).toBe(
      'sub-rotated',
    );

    const created = await users.findOrCreateByEmail('new@example.com', null);
    expect(created).toBe(3);
    expect(await users.findOrCreateByEmail('new@example.com', null)).toBe(3);
  });
});

describe('library account settings', () => {
  const path = '/api/library-accounts';
  const credentials = {
    loginId: 'sensitive-login',
    password: 'sensitive-password',
  };
  const put = { method: 'PUT', as: MEMBER, body: credentials };
  const verified = () =>
    Response.json({
      success: true,
      data: { accessToken: 'sensitive-token', name: 'sensitive-name' },
    });
  const login = vi.fn<() => Promise<Response>>();
  beforeEach(() => {
    env.LIBRARY_CREDENTIAL_KEY_V1 = '2a'.repeat(32);
    const certs = certsFetch(TEAM_ORIGIN, signingKey);
    login.mockReset().mockImplementation(async () => verified());
    vi.stubGlobal('fetch', (url: string) =>
      url.endsWith('/api/login') ? login() : certs(url),
    );
  });

  it('requires Access and rejects unsupported libraries and spoofed identities before login', async () => {
    expect((await call(path)).status).toBe(401);
    expect((await call(`${path}/unsupported`, put)).status).toBe(400);
    for (const body of [
      { ...credentials, userId: OWNER_ID },
      { ...credentials, password: '' },
      { ...credentials, loginId: ' ' },
    ]) {
      expect((await call(`${path}/knue`, { ...put, body })).status).toBe(400);
    }
    expect(login).not.toHaveBeenCalled();
  });

  it('keeps accounts separate and fails closed on rejected or inconclusive edits', async () => {
    const response = await call(`${path}/knue`, put);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({
      accounts: [
        {
          library: 'knue',
          state: 'connected',
          lastSyncAt: null,
          lastSyncResult: null,
        },
        {
          library: 'sejong',
          state: 'disconnected',
          lastSyncAt: null,
          lastSyncResult: null,
        },
      ],
    });
    expect(await (await call(path, { as: ADMIN })).json()).toMatchObject({
      accounts: [{ state: 'disconnected' }, { state: 'disconnected' }],
    });
    const read = () =>
      db
        .prepare(
          "SELECT * FROM library_accounts WHERE user_id=2 AND library='knue'",
        )
        .get();
    const before = read();
    expect(before).toMatchObject({
      key_version: 1,
      iv: expect.any(String),
      ciphertext: expect.any(String),
    });
    expect(JSON.stringify(before)).not.toContain('sensitive-');
    login
      .mockResolvedValueOnce(
        Response.json({
          success: false,
          code: 'INVALID_CREDENTIALS',
          message: 'sensitive-rejection',
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ success: true, data: { accessToken: '' } }),
      )
      .mockResolvedValueOnce(new Response('sensitive-html'));
    for (const status of [422, 502, 502]) {
      const edit = await call(`${path}/knue`, {
        ...put,
        body: { ...credentials, password: 'replacement' },
      });
      expect(edit.status).toBe(status);
      expect(await edit.text()).not.toContain('sensitive-');
      expect(read()).toEqual(before);
    }
    expect(login).toHaveBeenCalledTimes(4);
    expect(
      JSON.stringify(
        [console.log, console.warn, console.error].map(
          (fn) => vi.mocked(fn).mock.calls,
        ),
      ),
    ).not.toContain('sensitive-');
  });

  it('does not restore credentials when verification completes after disconnect', async () => {
    expect((await call(`${path}/knue`, put)).status).toBe(200);
    let release!: (result: Response) => void;
    login.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const edit = call(`${path}/knue`, put);
    await vi.waitFor(() => expect(login).toHaveBeenCalledTimes(2));
    expect(
      (await call(`${path}/knue`, { as: MEMBER, method: 'DELETE' })).ok,
    ).toBe(true);
    release(verified());
    expect((await edit).status).toBe(409);
    expect(
      db
        .prepare(
          'SELECT state,ciphertext FROM library_accounts WHERE user_id=2',
        )
        .get(),
    ).toEqual({ state: 'disconnected', ciphertext: null });
  });

  describe('Sejong registration', () => {
    const sejongPath = `${path}/sejong`;
    const update = {
      ...put,
      body: { loginId: ' Reader317 ', password: 'sensitive-password' },
    };
    const request = vi.fn<typeof fetch>();
    const connected = () => {
      request
        .mockResolvedValueOnce(new Response('login page'))
        .mockResolvedValueOnce(
          new Response('sensitive-body', {
            headers: { 'Set-Cookie': 'sid=sensitive-cookie; Path=/' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(`<form id="searchVO" name="listForm"><table class="board_table">
          <tr><th>대출일</th><th>반납예정일</th><th>대출연장</th></tr></table></form>`),
        );
    };
    const read = () =>
      db
        .prepare(
          "SELECT * FROM library_accounts WHERE user_id=2 AND library='sejong'",
        )
        .get();
    beforeEach(() => {
      const upstream = fetch;
      request.mockReset();
      vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
        url.startsWith('https://sejong.nl.go.kr/')
          ? request(url, init)
          : upstream(url, init),
      );
    });

    it('rejects invalid form fields and user overrides before contacting Sejong', async () => {
      for (const body of [
        { ...update.body, userId: 1 },
        { ...update.body, loginId: 'ab' },
        { ...update.body, loginId: '한글abc' },
        { ...update.body, password: '   ' },
      ]) {
        expect((await call(sejongPath, { ...update, body })).status).toBe(400);
      }
      expect(request).not.toHaveBeenCalled();
    });

    it('requires a private session, scopes saved accounts and never reports a Sejong sync', async () => {
      expect((await call(`${path}/knue`, put)).ok).toBe(true);
      connected();
      const result = await call(sejongPath, update);
      expect(result.status).toBe(200);
      const accounts = await result.json();
      expect(accounts).toEqual({
        accounts: ['knue', 'sejong'].map((library) => ({
          library,
          state: 'connected',
          lastSyncAt: null,
          lastSyncResult: null,
        })),
      });
      const row = read();
      expect(row).toMatchObject({
        key_version: 1,
        state: 'connected',
        ciphertext: expect.any(String),
        iv: expect.any(String),
      });
      expect(JSON.stringify(row)).not.toContain('sensitive-');
      expect(await (await call(path, { as: ADMIN })).json()).toMatchObject({
        accounts: [{ state: 'disconnected' }, { state: 'disconnected' }],
      });
      await call(sejongPath, { method: 'DELETE', as: ADMIN });
      expect(read()).toEqual(row);
      request
        .mockResolvedValueOnce(new Response('login page'))
        .mockResolvedValueOnce(
          new Response('<script>alert("sensitive-detail")</script>', {
            headers: { 'Set-Cookie': 'sid=sensitive-cookie; Path=/' },
          }),
        )
        .mockResolvedValueOnce(new Response('로그인 후 이용 가능 합니다.'));
      const expired = await call(sejongPath, update);
      expect(expired.status).toBe(502);
      expect(await expired.json()).toEqual({
        error: 'SESSION_EXPIRED',
        responseKind: 'text',
        step: 'loans-page',
      });
      expect(read()).toEqual(row);
      const output = JSON.stringify([
        accounts,
        ...[console.log, console.warn, console.error].map(
          (fn) => vi.mocked(fn).mock.calls,
        ),
      ]);
      expect(output).not.toContain('sensitive-');
      expect(output).not.toContain(row?.ciphertext);
      expect(request).toHaveBeenCalledTimes(6);
      expect(
        await (await call(sejongPath, { method: 'DELETE', as: MEMBER })).json(),
      ).toMatchObject({
        accounts: [{ state: 'connected' }, { state: 'disconnected' }],
      });
      expect(read()).toMatchObject({
        ciphertext: null,
        iv: null,
        key_version: null,
      });
    });

    it('does not save uncertain results or replace a suspended credential before verified re-entry', async () => {
      request
        .mockResolvedValueOnce(new Response('login page'))
        .mockResolvedValueOnce(
          new Response('ambiguous', {
            headers: { 'Set-Cookie': 'sid=sensitive-cookie; Path=/' },
          }),
        )
        .mockResolvedValueOnce(Response.json({ message: 'sensitive-error' }));
      const unknown = await call(sejongPath, update);
      expect(unknown.status).toBe(502);
      expect(await unknown.json()).toEqual({
        error: 'LOGIN_UNCONFIRMED',
        responseKind: 'json',
        step: 'loans-page',
      });
      expect(read()).toBeUndefined();
      connected();
      await call(sejongPath, update);
      const original = read();
      request
        .mockResolvedValueOnce(new Response('login page'))
        .mockResolvedValueOnce(
          new Response(
            '<script>alert("아이디 또는 비밀번호가 일치하지 않습니다.")</script>',
          ),
        );
      const rejection = await call(sejongPath, update);
      expect(rejection.status).toBe(422);
      expect(await rejection.json()).toMatchObject({
        error: 'LOGIN_REJECTED',
        step: 'login-response',
      });
      expect(read()).toMatchObject({
        state: 'suspended',
        ciphertext: original?.ciphertext,
        last_sync_result: null,
      });
      request.mockRejectedValueOnce(new Error('sensitive-network'));
      expect((await call(sejongPath, update)).status).toBe(502);
      expect(await (await call(path, { as: MEMBER })).json()).toMatchObject({
        accounts: [{ state: 'disconnected' }, { state: 'suspended' }],
      });
      expect(request).toHaveBeenCalledTimes(9);
      connected();
      expect(
        (
          await call(sejongPath, {
            ...update,
            body: { ...update.body, password: 'new-pass' },
          })
        ).ok,
      ).toBe(true);
      expect(read()?.state).toBe('connected');
      expect(read()?.ciphertext).not.toBe(original?.ciphertext);
      expect(request).toHaveBeenCalledTimes(12);
    });

    it('ignores a stale rejection after a verified edit', async () => {
      connected();
      await call(sejongPath, update);
      let release!: (response: Response) => void;
      request
        .mockResolvedValueOnce(new Response('login page'))
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              release = resolve;
            }),
        );
      const pending = call(sejongPath, update);
      await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(5));
      connected();
      await call(sejongPath, update);
      const replacement = read();
      release(new Response(null, { status: 401 }));
      expect((await pending).status).toBe(409);
      expect(read()).toEqual(replacement);
      expect(read()?.state).toBe('connected');
    });
  });
});
