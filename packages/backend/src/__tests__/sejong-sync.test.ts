/// <reference types="node" />
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { dispatchSejong } from '../handlers/scheduled-sejong';
import { syncBooksCore } from '../handlers/sync-handler';
import worker from '../index';
import { DAILY_CRON } from '../services';
import { createLibraryAccountRepository } from '../services/library-account-repository';
import { encryptCredentials } from '../services/library-credentials';
import { createLibraryJob, InactiveLibraryJob } from '../services/library-job';
import type { Env } from '../types';
import {
  applyMigrations,
  createMigratedDatabase,
  createSqliteD1,
  listMigrations,
} from './helpers/sqlite-d1';

let db: DatabaseSync;
let env: Env;
const accountPath = '/api/library-accounts';
const requests: string[] = [];
let current: string;
let history: string;
const login = vi.fn<() => Response>();

function list(active: boolean, dates: string[], key = 'KMO202612345') {
  const headings = [
    '번호',
    '제목',
    '편/권차',
    '저자',
    '청구기호',
    '대출일',
    active ? '반납예정일' : '반납완료일',
    active ? '대출연장' : '',
  ];
  return `<form id="searchVO" name="listForm">총 게시물 수 : ${dates.length} 현재 페이지 : 1 / 1
  <table class="board_table"><tr>${headings.map((h) => `<th>${h}</th>`).join('')}</tr>
  ${dates
    .map(
      (date, i) => `<tr><td>${i + 1}</td>
  <td><a href="/search/searchDetail.do?rec_key=SH1_${key}&upperMenuId=O810&menuId=${active ? 'O811' : 'O813'}&part=foo&page=myPage">private-title</a></td>
  <td>1</td><td>private-author</td><td>X</td><td>${date}</td><td>${date.slice(0, 8)}28</td><td>${active ? '연장완료' : ''}</td></tr>`,
    )
    .join('')}
  </table></form>`;
}

async function connect(
  userId: number,
  library: 'knue' | 'sejong' = 'sejong',
  revision = 0,
) {
  const credentials = await encryptCredentials(env, userId, library, {
    loginId: 'synthetic',
    password: 'test-value',
  });
  return createLibraryAccountRepository(env.DB).save(
    userId,
    library,
    revision,
    credentials,
  );
}

beforeEach(async () => {
  db = createMigratedDatabase();
  db.exec(`INSERT INTO users (id,email) VALUES (2,'member@example.com')`);
  env = {
    DB: createSqliteD1(db),
    SELF: {
      fetch: vi.fn((request: Request) =>
        worker.fetch(request, env, {} as ExecutionContext),
      ),
    } as unknown as Fetcher,
    ENVIRONMENT: 'development',
    ADMIN_EMAIL: 'owner@example.com',
    DEV_AUTH_EMAIL: 'member@example.com',
    LIBRARY_CREDENTIAL_KEY_V1: '61'.repeat(32),
    KAKAO_REST_API_KEY: 'test',
    ASSETS: {} as Fetcher,
    TELEGRAM_BOT_TOKEN: '',
    TELEGRAM_CHAT_ID: '',
  };
  await connect(2);
  current = list(true, ['2026-12-01']);
  history = list(false, ['2026-10-01', '2026-11-01']);
  requests.length = 0;
  login.mockReset().mockImplementation(
    () =>
      new Response('', {
        headers: { 'Set-Cookie': 'sid=private-cookie; Path=/' },
      }),
  );
  vi.stubGlobal('fetch', async (url: string) => {
    requests.push(url);
    if (url.endsWith('/c701.jsp'))
      return new Response('<form></form>', {
        headers: { 'Set-Cookie': 'JSESSIONID=initial; Path=/' },
      });
    if (url.endsWith('/actionLogin2.do')) return login();
    if (url.includes('/c801.jsp')) return new Response(current);
    if (url.includes('/c803.jsp')) return new Response(history);
    if (url.includes('/searchDetail.do')) return new Response('<p>no ISBN</p>');
    throw new Error('unexpected request');
  });
});
afterEach(() => {
  db.close();
  vi.unstubAllGlobals();
});

async function run(path = '/trigger') {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => pending.push(promise),
  } as unknown as ExecutionContext;
  const response =
    path === 'daily'
      ? await worker.scheduled({ cron: DAILY_CRON } as ScheduledEvent, env, ctx)
      : await worker.fetch(
          new Request(`http://localhost${path}`, {
            method: path === accountPath ? 'GET' : 'POST',
          }),
          env,
          ctx,
        );
  await Promise.all(pending);
  return response;
}
function books() {
  return db
    .prepare(
      "SELECT id,user_id,charge_date,due_date,discharge_date,is_read FROM books WHERE library='sejong' ORDER BY charge_date",
    )
    .all();
}

it('keeps the full record prefix in stored loan identities', async () => {
  current = current.replace('SH1_', 'SH2_');
  expect((await run())?.status).toBe(200);
  expect(
    db
      .prepare(
        "SELECT charge_id FROM books WHERE library='sejong' ORDER BY charge_date",
      )
      .all(),
  ).toMatchObject([
    { charge_id: expect.stringMatching(/^SH1_KMO202612345:/) },
    { charge_id: expect.stringMatching(/^SH1_KMO202612345:/) },
    { charge_id: expect.stringMatching(/^SH2_KMO202612345:/) },
  ]);
});

it('imports repeated loans once, reconciles explicit returns and scopes plan cleanup to the reader and current catalog', async () => {
  db.exec(`INSERT INTO planned_loans(user_id,library,catalog_id,source,title,author) VALUES
 (1,'sejong','KMO202612345','search','a','b'),(2,'sejong','KMO202612345','search','a','b'),
 (2,'knue','KMO202612345','search','a','b'),(2,'sejong','KMO202600000','search','a','b')`);
  expect((await run())?.status).toBe(200);
  const imported = books();
  expect(imported).toMatchObject([
    { user_id: 2, discharge_date: '2026-10-28' },
    { user_id: 2, discharge_date: '2026-11-28' },
    { user_id: 2, due_date: '2026-12-28', discharge_date: null },
  ]);
  expect(db.prepare('SELECT id FROM planned_loans ORDER BY id').all()).toEqual([
    { id: 1 },
    { id: 3 },
    { id: 4 },
  ]);
  expect(env.SELF?.fetch).not.toHaveBeenCalled();
  await run('daily');
  expect(env.SELF?.fetch).toHaveBeenCalledOnce();
  expect(books()).toEqual(imported);
  expect(login).toHaveBeenCalledTimes(2);
  expect(
    requests.every(
      (url) =>
        url.startsWith('https://sejong.nl.go.kr/') && !url.includes('Postpone'),
    ),
  ).toBe(true);
  db.exec('UPDATE books SET is_read=1 WHERE discharge_date IS NULL');
  current = list(true, ['2027-01-01']);
  await run();
  expect(books()[2].discharge_date).toBeNull();
  history = list(false, ['2026-12-01']).replace('2026-12-28', '2026-12-14');
  await run();
  expect(books()).toHaveLength(4);
  expect(books()[2]).toMatchObject({
    ...imported[2],
    is_read: 1,
    discharge_date: '2026-12-14',
  });
});

it('keeps a plan to borrow a previously returned book again', async () => {
  current = list(true, ['2026-12-01'], 'KMO202699999');
  db.exec(`INSERT INTO planned_loans(user_id,library,catalog_id,source,title,author)
    VALUES (2,'sejong','KMO202612345','search','a','b')`);

  expect((await run())?.status).toBe(200);
  expect(db.prepare('SELECT catalog_id FROM planned_loans').all()).toEqual([
    { catalog_id: 'KMO202612345' },
  ]);
});

it('keeps the snapshot and returns only a safe account reason until a successful sync', async () => {
  await run();
  const before = books();
  current = list(true, ['2027-01-01']);
  for (const [html, reason] of [
    [list(false, []), 'LOAN_MISSING'],
    [list(false, ['2026-10-01', '2026-11-01']), 'LOAN_MISSING'],
    [history.replace('1 / 1', '1 / 2'), 'HISTORY_PAGINATION'],
    [list(false, ['2027-01-01']), 'AMBIGUOUS_LOAN'],
    [
      list(false, ['2026-12-01']).replace('private-title', 'other'),
      'AMBIGUOUS_LOAN',
    ],
  ]) {
    history = html;
    await run();
    expect(books()).toEqual(before);
    const status = await (await run(accountPath))?.json();
    expect(status).toMatchObject({
      accounts: [
        {},
        {
          state: 'connected',
          lastSyncResult: 'failure',
          lastSyncReason: reason,
        },
      ],
    });
    expect(JSON.stringify(status)).not.toContain('private-');
  }
  history = list(false, ['2026-12-01']);
  await run();
  const status = await (await run(accountPath))?.json();
  expect(status).toMatchObject({
    accounts: [{}, { lastSyncResult: 'success' }],
  });
  expect(JSON.stringify(status)).not.toContain('AMBIGUOUS_LOAN');
});

it('records the return of the last loan when no current loans remain', async () => {
  await run();
  const before = books();
  current = list(true, []);
  history = list(false, ['2026-10-01', '2026-11-01', '2026-12-01']);

  await run('daily');
  expect(books()).toEqual([
    ...before.slice(0, 2),
    { ...before[2], discharge_date: '2026-12-28' },
  ]);
  const account = async () =>
    createLibraryAccountRepository(env.DB).get(2, 'sejong');
  expect(await account()).toMatchObject({
    lastSyncResult: 'success',
    lastSyncReason: null,
  });

  // With nothing on loan, a shorter history cannot undo or block anything.
  history = list(false, []);
  const returned = books();
  await run('daily');
  expect(books()).toEqual(returned);
  expect((await account())?.lastSyncResult).toBe('success');
});

it('fails without changes when an open loan is in neither list, scoped to the reader and library', async () => {
  // Another reader's loan and a KNUE loan must not block this sync.
  db.exec(`INSERT INTO books(user_id,library,source,charge_id,title,author,isbn,charge_date,due_date) VALUES
    (1,'sejong','library','other-reader','a','b','','2026-12-01','2026-12-28'),
    (2,'knue','library','other-library','a','b','','2026-12-01','2026-12-28')`);
  expect((await run())?.status).toBe(200);
  const before = books();
  current = list(true, []);

  await run();
  expect(books()).toEqual(before);
  expect(await (await run(accountPath))?.json()).toMatchObject({
    accounts: [
      {},
      {
        state: 'connected',
        lastSyncResult: 'failure',
        lastSyncReason: 'LOAN_MISSING',
      },
    ],
  });
});

it('suspends definitive rejections and never automatically retries them', async () => {
  login.mockReturnValueOnce(new Response('', { status: 401 }));
  await run();
  await run();
  expect(login).toHaveBeenCalledOnce();
  expect(await (await run(accountPath))?.json()).toMatchObject({
    accounts: [{}, { state: 'suspended', lastSyncReason: 'LOGIN_REJECTED' }],
  });
});

it('invalidates a pending snapshot on disconnect', async () => {
  const upstream = fetch;
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.includes('/c803.jsp'))
      await createLibraryAccountRepository(env.DB).disconnect(2, 'sejong');
    return upstream(url);
  });
  await run();
  expect(login).toHaveBeenCalledOnce();
  expect(books()).toEqual([]);
  expect(await (await run(accountPath))?.json()).toMatchObject({
    accounts: [{}, { state: 'disconnected', lastSyncResult: null }],
  });
});

it.each([503, 200])(
  'preserves KNUE %i when Sejong disconnects mid-fetch',
  async (status) => {
    const accounts = createLibraryAccountRepository(env.DB);
    await connect(2, 'knue');
    const upstream = fetch;
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/api/login'))
        return Response.json(
          {
            success: true,
            data: { accessToken: 'token', id: '2', name: 'User' },
          },
          { status },
        );
      if (url.startsWith('https://lib.knue.ac.kr/'))
        return Response.json({
          success: true,
          data: { list: [], totalCount: 0 },
        });
      if (url.includes('/c803.jsp')) await accounts.disconnect(2, 'sejong');
      return upstream(url);
    });
    const result = syncBooksCore(env, createLibraryJob(env, 2), dispatchSejong);
    if (status === 503)
      await expect(result).rejects.toMatchObject({ statusCode: 503 });
    else await expect(result).resolves.toMatchObject({ total_charges: 0 });
    expect(login).toHaveBeenCalledOnce();
    expect((await accounts.get(2))?.lastSyncResult).toBe(
      status === 503 ? 'failure' : 'success',
    );
    expect((await accounts.get(2, 'sejong'))?.lastSyncResult).toBeNull();
    expect(books()).toEqual([]);
  },
);

it.each(['disconnect', 'edit'])(
  'cancels a pending handoff on %s without retrying',
  async (action) => {
    const accounts = createLibraryAccountRepository(env.DB);
    const dispatch = vi.fn(async (request: Request) => {
      if (action === 'disconnect') await accounts.disconnect(2, 'sejong');
      else {
        const account = await accounts.get(2, 'sejong');
        if (!account) throw new Error('Missing test account');
        await connect(2, 'sejong', account.revision);
      }
      return worker.fetch(request, env, {} as ExecutionContext);
    });
    env.SELF = { fetch: dispatch } as unknown as Fetcher;
    await expect(
      syncBooksCore(env, createLibraryJob(env, 2), dispatchSejong),
    ).rejects.toBeInstanceOf(InactiveLibraryJob);
    expect(dispatch).toHaveBeenCalledOnce();
    expect(login).not.toHaveBeenCalled();
    expect((await accounts.get(2, 'sejong'))?.lastSyncResult).toBeNull();
  },
);

it('reports a denied handoff for an unchanged account without retrying', async () => {
  const dispatch = vi.fn(async () => new Response(null, { status: 404 }));
  env.SELF = { fetch: dispatch } as unknown as Fetcher;
  await expect(dispatchSejong(env, 2)).rejects.toThrow(
    'Scheduled Sejong sync failed',
  );
  expect(dispatch).toHaveBeenCalledOnce();
  expect(login).not.toHaveBeenCalled();
  expect(
    (await createLibraryAccountRepository(env.DB).get(2, 'sejong'))
      ?.lastSyncResult,
  ).toBe('failure');
});

it('supports Sejong-only admin sync', async () => {
  env.DEV_AUTH_EMAIL = env.ADMIN_EMAIL;
  const accounts = createLibraryAccountRepository(env.DB);
  const previous = await accounts.get(1);
  const credentials = await encryptCredentials(env, 1, 'knue', {
    loginId: 'synthetic',
    password: 'test-value',
  });
  await accounts.save(1, 'knue', previous?.revision ?? 0, credentials);
  await accounts.disconnect(1, 'knue');
  await connect(1);
  expect((await run('/api/books/sync'))?.status).toBe(200);
  expect(books().map((row) => row.user_id)).toEqual([1, 1, 1]);
});

it('keeps existing account records and deployed Worker writes compatible', () => {
  const old = new DatabaseSync(':memory:');
  const migrations = listMigrations();
  const index = migrations.findIndex((file) =>
    file.endsWith('_library_sync_reason.sql'),
  );
  expect(index).toBeGreaterThan(0);
  applyMigrations(old, migrations.slice(0, index));
  old.exec(
    "INSERT INTO library_accounts(user_id,library,state,ciphertext,iv,key_version) VALUES (1,'sejong','connected','test','test',1)",
  );
  applyMigrations(old, [migrations[index]]);
  old.exec(
    "UPDATE library_accounts SET last_sync_result='success' WHERE library='sejong'",
  );
  expect(
    old
      .prepare(
        "SELECT ciphertext,last_sync_result,last_sync_reason FROM library_accounts WHERE library='sejong'",
      )
      .get(),
  ).toEqual({
    ciphertext: 'test',
    last_sync_result: 'success',
    last_sync_reason: null,
  });
  old.close();
});

it('rotates bounded detail retries and saves the verified cover on repeated loans', async () => {
  const upstream = fetch;
  const keys = new Set<string>();
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.includes('/searchDetail.do')) {
      const key = new URL(url).searchParams.get('rec_key') ?? '';
      keys.add(key);
      if (key === 'SH1_KMO202612345')
        return new Response(
          `<input type="hidden" id="rec_key" value="${key}"><input type="hidden" id="ISBN" value="9780132350884 9780132350884">`,
        );
    }
    if (url.startsWith('https://dapi.kakao.com/'))
      return Response.json({
        documents: [
          {
            title: 'test',
            isbn: '9780132350884',
            thumbnail: 'https://example.org/cover.jpg',
          },
        ],
      });
    return upstream(url);
  });
  history = list(
    false,
    Array.from({ length: 7 }, (_, i) => `2026-11-0${i + 1}`),
  );
  let count = 0;
  history = history.replaceAll('KMO202612345', () => `KMO20261234${count++}`);
  const clock = vi.spyOn(Date, 'now');
  try {
    for (let day = 1; day <= 5; day++) {
      clock.mockReturnValue(Date.UTC(2026, 11, day));
      await run();
      if (day === 1) expect(keys.size).toBe(5);
    }
    expect(keys.size).toBe(7);
    expect(
      db
        .prepare(
          "SELECT count(*) AS n FROM books WHERE isbn13='9780132350884' AND cover_url='https://example.org/cover.jpg'",
        )
        .get()?.n,
    ).toBe(2);
  } finally {
    clock.mockRestore();
  }
});

it('accepts only a single bound handoff per reader on the private origin', async () => {
  const attempts: number[] = [];
  const invoke = async (request: Request) => {
    const response = await worker.fetch(request, env, {} as ExecutionContext);
    attempts.push(response.status);
    return response;
  };
  const dispatch = vi.fn(async (request: Request) => {
    const data = (await request.clone().json()) as {
      userId: number;
      ticket: string;
    };
    expect(Object.keys(data).sort()).toEqual(['ticket', 'userId']);
    const url = new URL(request.url);
    expect(url.hostname).toBe('sejong.internal.invalid');
    expect(request.redirect).toBe('manual');
    const post = (body: unknown) => ({
      method: 'POST',
      headers: { Host: url.host, 'X-Cron': DAILY_CRON },
      body: JSON.stringify(body),
    });
    // Even the real ticket and a spoofed Host cannot authorize a public request.
    await invoke(
      new Request(`https://book.kadragon.work${url.pathname}`, post(data)),
    );
    await invoke(new Request(request.url, post({ ...data, userId: 1 })));
    await invoke(
      new Request(request.url, post({ ...data, ticket: crypto.randomUUID() })),
    );
    await invoke(new Request(request.url));
    await invoke(new Request(request.url, post({ userId: data.userId })));
    const copy = request.clone();
    const result = await invoke(request);
    await invoke(copy);
    return result;
  });
  env.SELF = { fetch: dispatch } as unknown as Fetcher;
  await run('daily');
  expect(dispatch).toHaveBeenCalledOnce();
  expect(attempts).toEqual([404, 404, 404, 404, 404, 200, 404]);
  expect(login).toHaveBeenCalledOnce();
  expect(books().map((row) => row.user_id)).toEqual([2, 2, 2]);
});

it('isolates a failed binding call and never falls back to an unplaced login', async () => {
  await connect(1);
  const dispatch = vi.fn(async (request: Request) => {
    const { userId } = (await request.clone().json()) as { userId: number };
    if (userId === 1) throw new Error('binding unavailable');
    return worker.fetch(request, env, {} as ExecutionContext);
  });
  env.SELF = { fetch: dispatch } as unknown as Fetcher;
  await run('daily');
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(login).toHaveBeenCalledOnce();
  expect(books().map((row) => row.user_id)).toEqual([2, 2, 2]);
  expect(
    db
      .prepare(
        "SELECT job_id, last_sync_result FROM library_accounts WHERE library='sejong' ORDER BY user_id",
      )
      .all(),
  ).toEqual([
    { job_id: null, last_sync_result: 'failure' },
    { job_id: null, last_sync_result: 'success' },
  ]);
});

it.each(['/trigger', '/api/books/sync', '/api/library-accounts'])(
  'keeps Access checks on %s with forged internal headers',
  async (path) => {
    env.ENVIRONMENT = 'production';
    env.ACCESS_TEAM_DOMAIN = 'test.cloudflareaccess.com';
    env.ACCESS_AUD = 'test';
    const response = await worker.fetch(
      new Request(`https://book.kadragon.work${path}`, {
        method: 'POST',
        headers: { Host: 'sejong.internal.invalid', 'X-Cron': DAILY_CRON },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(response.status).toBe(401);
    expect(login).not.toHaveBeenCalled();
    expect(env.SELF?.fetch).not.toHaveBeenCalled();
  },
);

it('treats a failed history response after disconnect as cancellation', async () => {
  const accounts = createLibraryAccountRepository(env.DB);
  const upstream = fetch;
  vi.stubGlobal('fetch', async (url: string) => {
    if (!url.includes('/c803.jsp')) return upstream(url);
    await accounts.disconnect(2, 'sejong');
    return new Response(null, { status: 503 });
  });

  await expect(
    syncBooksCore(env, createLibraryJob(env, 2), dispatchSejong),
  ).rejects.toBeInstanceOf(InactiveLibraryJob);
  expect(login).toHaveBeenCalledOnce();
  expect((await accounts.get(2, 'sejong'))?.lastSyncResult).toBeNull();
  expect(books()).toEqual([]);
});
