/// <reference types="node" />
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import worker from '../index';
import { decryptCredentials } from '../services/library-credentials';
import type { Env } from '../types';
import { createMigratedDatabase, createSqliteD1 } from './helpers/sqlite-d1';

const old = { loginId: 'syntheticA', password: 'old-pass' };
const next = { loginId: 'syntheticB', password: 'new-pass' };
const change = { error: 'CONFIRM_LOGIN_CHANGE' };
const unknown = { error: 'CONFIRM_SAME_LOGIN' };
let db: DatabaseSync;
let env: Env;
let duringLogin: () => void;
let rejected: boolean;
const requests: string[] = [];

const empty = (active: boolean) =>
  `<form id="searchVO" name="listForm">총 게시물 수 : 0 현재 페이지 : 1 / 1
  <table class="board_table"><tr>${[
    '번호',
    '제목',
    '편/권차',
    '저자',
    '청구기호',
    '대출일',
    active ? '반납예정일' : '반납완료일',
    active ? '대출연장' : '',
  ]
    .map((heading) => `<th>${heading}</th>`)
    .join('')}</tr></table></form>`;

async function call(path: string, method: string, body?: object) {
  const pending: Promise<unknown>[] = [];
  const response = await worker.fetch(
    new Request(`http://localhost${path}`, {
      method,
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
    env,
    {
      waitUntil: (promise: Promise<unknown>) => pending.push(promise),
    } as unknown as ExecutionContext,
  );
  await Promise.all(pending);
  return response;
}
const save = (body: object, library = 'sejong') =>
  call(`/api/library-accounts/${library}`, 'PUT', body);

function borrow(
  library = 'sejong',
  userId = 1,
  returned: string | null = null,
) {
  db.prepare(`INSERT INTO books
    (user_id,library,source,charge_id,isbn,title,author,charge_date,due_date,discharge_date)
    VALUES (?,?,'library','loan-a','','title','author','2026-12-01','2026-12-28',?)`).run(
    userId,
    library,
    returned,
  );
}

function row() {
  return db
    .prepare(
      "SELECT * FROM library_accounts WHERE user_id=1 AND library='sejong'",
    )
    .get() as Record<string, string | number | null>;
}

function stored() {
  const { ciphertext, iv, key_version } = row();
  return decryptCredentials(env, 1, 'sejong', {
    ciphertext: String(ciphertext),
    iv: String(iv),
    keyVersion: Number(key_version),
  });
}

beforeEach(async () => {
  db = createMigratedDatabase();
  db.exec("INSERT INTO users (id,email) VALUES (2,'member@example.com')");
  env = {
    DB: createSqliteD1(db),
    SELF: {
      fetch: (request: Request) =>
        worker.fetch(request, env, {} as ExecutionContext),
    } as unknown as Fetcher,
    ENVIRONMENT: 'development',
    ADMIN_EMAIL: 'owner@example.com',
    DEV_AUTH_EMAIL: 'owner@example.com',
    LIBRARY_CREDENTIAL_KEY_V1: '61'.repeat(32),
    KAKAO_REST_API_KEY: '',
    ASSETS: {} as Fetcher,
    TELEGRAM_BOT_TOKEN: '',
    TELEGRAM_CHAT_ID: '',
  };
  duringLogin = () => {};
  rejected = false;
  vi.stubGlobal('fetch', async (url: string) => {
    requests.push(url);
    if (url.endsWith('/api/login'))
      return Response.json({ success: true, data: { accessToken: 'token' } });
    if (url.endsWith('/c701.jsp'))
      return new Response('<form></form>', {
        headers: { 'Set-Cookie': 'JSESSIONID=initial; Path=/' },
      });
    if (url.endsWith('/actionLogin2.do')) {
      duringLogin();
      if (rejected) return new Response('', { status: 401 });
      return new Response('', { headers: { 'Set-Cookie': 'sid=x; Path=/' } });
    }
    if (url.includes('/c801.jsp')) return new Response(empty(true));
    if (url.includes('/c803.jsp')) return new Response(empty(false));
    throw new Error('unexpected request');
  });
  expect((await save(old)).status).toBe(200);
  requests.length = 0;
});
afterEach(() => {
  db.close();
  vi.unstubAllGlobals();
});

it('refuses an unconfirmed login change while a loan is open, without revealing the stored ID', async () => {
  borrow();
  const before = row();
  const response = await save(next);
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual(change);
  expect(row()).toEqual(before);
  expect(requests).toEqual([]);
});

it('replaces the login once confirmed and never infers a return for the old loan', async () => {
  borrow();
  expect((await save({ ...next, confirmed: true })).status).toBe(200);
  expect(await stored()).toEqual(next);
  await call('/trigger', 'POST');
  expect(row()).toMatchObject({
    state: 'connected',
    last_sync_result: 'failure',
    last_sync_reason: 'LOAN_MISSING',
  });
  expect(
    db.prepare('SELECT charge_id,discharge_date FROM books').all(),
  ).toEqual([{ charge_id: 'loan-a', discharge_date: null }]);
});

it('changes only the password of the same login without a confirmation', async () => {
  borrow();
  const edited = { ...old, password: 'changed-pass' };
  expect((await save(edited)).status).toBe(200);
  expect(await stored()).toEqual(edited);
});

it('ignores returned, KNUE and other readers’ loans', async () => {
  borrow('sejong', 1, '2026-12-20');
  borrow('knue');
  borrow('sejong', 2);
  expect((await save(next)).status).toBe(200);
  expect(await stored()).toEqual(next);
});

it('asks for the same login when connecting after a disconnect with an open loan', async () => {
  borrow();
  await call('/api/library-accounts/sejong', 'DELETE');
  const response = await save(old);
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual(unknown);
  expect(row()).toMatchObject({ state: 'disconnected', ciphertext: null });
  expect(requests).toEqual([]);
  expect((await save({ ...old, confirmed: true })).status).toBe(200);
  expect(await stored()).toEqual(old);
});

it('connects after a disconnect without a confirmation when no loan is open', async () => {
  await call('/api/library-accounts/sejong', 'DELETE');
  expect((await save(next)).status).toBe(200);
});

it('asks for a confirmation when the stored credentials no longer decrypt', async () => {
  borrow();
  db.exec(
    "UPDATE library_accounts SET ciphertext='AAAA' WHERE library='sejong'",
  );
  const response = await save(old);
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual(unknown);
});

it('refuses an unconfirmed change when a loan is stored during the login check', async () => {
  duringLogin = () => borrow();
  const response = await save(next);
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: 'ACCOUNT_CHANGED' });
  expect(await stored()).toEqual(old);
});

it('accepts only a literal confirmation and leaves KNUE accounts unchanged', async () => {
  borrow();
  expect((await save({ ...next, confirmed: false })).status).toBe(400);
  borrow('knue');
  expect((await save(old, 'knue')).status).toBe(200);
  expect((await save(next, 'knue')).status).toBe(200);
  expect((await save({ ...next, confirmed: true }, 'knue')).status).toBe(400);
});

it.each([
  ['connected', next],
  ['connected', { ...next, confirmed: true }],
  ['suspended', next],
])(
  'keeps the stored %s account when the library rejects a different login (%#)',
  async (state, body) => {
    if ('confirmed' in body) borrow();
    db.prepare(`UPDATE library_accounts SET state=?, job_id='running',
      job_expires_at=unixepoch()+60, last_sync_at='2026-12-28T03:00:00.000Z',
      last_sync_result='success' WHERE library='sejong'`).run(state);
    const before = row();
    rejected = true;
    const response = await save(body);
    expect(response.status).toBe(422);
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({ error: 'LOGIN_REJECTED' });
    expect(text).not.toContain(old.loginId);
    expect(row()).toEqual(before);
  },
);

it.each([{}, { confirmed: true }])(
  'suspends the account when the library rejects the stored login (%#)',
  async (extra) => {
    rejected = true;
    const response = await save({ ...old, password: 'wrong-pass', ...extra });
    expect(response.status).toBe(422);
    expect(row()).toMatchObject({ state: 'suspended', revision: 2 });
    expect(await stored()).toEqual(old);
  },
);

it('suspends the account on a rejection when the stored credentials no longer decrypt', async () => {
  db.exec(
    "UPDATE library_accounts SET ciphertext='AAAA' WHERE library='sejong'",
  );
  rejected = true;
  expect((await save(next)).status).toBe(422);
  expect(row()).toMatchObject({ state: 'suspended', ciphertext: 'AAAA' });
});

it.each([old, next])(
  'reports an account changed during a rejected login and leaves it alone (%#)',
  async (body) => {
    duringLogin = () =>
      db.exec(
        "UPDATE library_accounts SET revision=revision+1 WHERE library='sejong'",
      );
    rejected = true;
    const before = row();
    const response = await save(body);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'ACCOUNT_CHANGED' });
    expect(row()).toEqual({ ...before, revision: Number(before.revision) + 1 });
  },
);
