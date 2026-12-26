/// <reference types="node" />

import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../index';
import { DAILY_CRON } from '../services';
import type { Env, LoginRequest } from '../types';
import { createMigratedDatabase, createSqliteD1 } from './helpers/sqlite-d1';

const legacy = { loginId: 'private-legacy', password: 'private-old' };
const saved = { loginId: 'private-login', password: 'private-password' };
const charge = {
  id: 42,
  biblio: { id: 42, isbn: '', titleStatement: 'private-title' },
  chargeDate: '2026-12-01',
  dueDate: '2099-12-30',
  renewCnt: 1,
};
const accountPath = '/api/library-accounts/knue';
const login = vi.fn<(input: LoginRequest) => Promise<Response>>();
const charges = vi.fn<() => Promise<Response>>();
const notifications: string[] = [];
let db: DatabaseSync;
let env: Env;

function page(list: unknown[] = []) {
  return Response.json({
    success: true,
    data: { list, totalCount: list.length },
  });
}

function rejected() {
  return Response.json({
    success: false,
    code: 'INVALID_CREDENTIALS',
    message: 'private-rejection',
  });
}

beforeEach(() => {
  db = createMigratedDatabase();
  env = {
    DB: createSqliteD1(db),
    ASSETS: {} as Fetcher,
    ENVIRONMENT: 'development',
    ADMIN_EMAIL: 'owner@example.com',
    DEV_AUTH_EMAIL: 'owner@example.com',
    LIBRARY_USER_ID: legacy.loginId,
    LIBRARY_PASSWORD: legacy.password,
    LIBRARY_CREDENTIAL_KEY_V1: '45'.repeat(32),
    KAKAO_REST_API_KEY: '',
    TELEGRAM_BOT_TOKEN: 'test',
    TELEGRAM_CHAT_ID: 'test',
  };
  notifications.length = 0;
  for (const method of ['log', 'warn', 'error'] as const)
    vi.spyOn(console, method).mockImplementation(() => {});
  login.mockReset().mockImplementation(async () =>
    Response.json(
      {
        success: true,
        data: {
          accessToken: 'private-token',
          name: 'private-name',
          id: 'private-id',
        },
      },
      { headers: { 'Set-Cookie': 'sid=private-cookie' } },
    ),
  );
  charges.mockReset().mockImplementation(async () => page());
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/api/login')) return login(JSON.parse(String(init.body)));
    if (url.includes('/api/charges?')) return charges();
    if (
      url.includes('/api/acq-requests?') ||
      url.includes('/api/charge-histories?')
    )
      return page();
    if (url.endsWith('/sendMessage')) {
      notifications.push(String(init.body));
      return Response.json({ ok: true });
    }
    throw new Error('Unexpected request');
  });
});

afterEach(() => {
  db.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function call(path: string, method = 'POST', body?: LoginRequest) {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => pending.push(promise),
  } as unknown as ExecutionContext;
  const response = await worker.fetch(
    new Request(`http://localhost${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    env,
    ctx,
  );
  await Promise.all(pending);
  return response;
}

async function register(credentials = saved) {
  const result = await call(accountPath, 'PUT', credentials);
  expect(result.status).toBe(200);
}

function account() {
  return db
    .prepare(
      "SELECT * FROM library_accounts WHERE user_id=1 AND library='knue'",
    )
    .get();
}

describe('owner KNUE jobs', () => {
  it('uses legacy credentials only until the first verified registration, even across key loss and disconnect', async () => {
    login.mockResolvedValueOnce(rejected());
    expect((await call(accountPath, 'PUT', saved)).status).toBe(422);
    expect((await call('/api/books/sync')).status).toBe(200);
    expect(login).toHaveBeenLastCalledWith(legacy);
    await register();
    const key = env.LIBRARY_CREDENTIAL_KEY_V1;
    delete env.LIBRARY_CREDENTIAL_KEY_V1;
    login.mockClear();
    charges.mockClear();
    expect((await call('/api/books/sync')).ok).toBe(false);
    expect(login).not.toHaveBeenCalled();
    env.LIBRARY_CREDENTIAL_KEY_V1 = key;
    delete env.LIBRARY_USER_ID;
    delete env.LIBRARY_PASSWORD;
    expect((await call('/trigger')).status).toBe(200);
    expect(login).toHaveBeenCalledExactlyOnceWith(saved);
    expect(charges).toHaveBeenCalledTimes(2);
    expect(account()).toMatchObject({
      state: 'connected',
      last_sync_result: 'success',
      last_sync_at: expect.any(String),
    });
    env.LIBRARY_USER_ID = legacy.loginId;
    env.LIBRARY_PASSWORD = legacy.password;
    await call(accountPath, 'DELETE');
    await call('/trigger');
    expect((await call('/api/books/sync')).ok).toBe(false);
    expect(login).toHaveBeenCalledTimes(1);
  });

  it.each([
    rejected,
    () => new Response(null, { status: 401 }),
    () =>
      Response.json({
        success: false,
        code: 'other.login.rejection',
        message: 'private-denial',
      }),
  ])(
    'suspends on a definitive rejection until successful re-entry',
    async (reject) => {
      await register();
      login.mockClear().mockResolvedValueOnce(reject());
      await call('/trigger');
      expect(account()).toMatchObject({
        state: 'suspended',
        last_sync_result: 'failure',
      });
      await call('/trigger');
      expect((await call('/api/books/sync')).ok).toBe(false);
      expect(login).toHaveBeenCalledExactlyOnceWith(saved);
      expect(charges).not.toHaveBeenCalled();
      login.mockResolvedValueOnce(rejected());
      expect((await call(accountPath, 'PUT', saved)).status).toBe(422);
      await call('/trigger');
      expect(login).toHaveBeenCalledTimes(2);
      const replacement = { ...saved, password: 'private-new' };
      await register(replacement);
      expect((await call('/api/books/sync')).status).toBe(200);
      expect(login).toHaveBeenCalledTimes(4);
      expect(login).toHaveBeenLastCalledWith(replacement);
    },
  );

  it.each([
    async () =>
      Response.json({ success: true, data: { name: 'private-name' } }),
    async () =>
      Response.json({
        success: false,
        code: 'MAINTENANCE',
        message: 'private-maintenance',
      }),
    async () => new Response(null, { status: 503 }),
    async () => {
      throw new Error('private-network');
    },
  ])(
    'never retries an inconclusive login in the same run or suspends it',
    async (fail) => {
      login.mockImplementationOnce(fail);
      await call('/trigger');
      expect(login).toHaveBeenCalledExactlyOnceWith(legacy);
      expect(account()).toMatchObject({
        state: 'legacy',
        last_sync_result: 'failure',
      });
      expect(charges).not.toHaveBeenCalled();
      await call('/trigger');
      expect(login).toHaveBeenCalledTimes(2);
      expect(account()).toMatchObject({
        state: 'legacy',
        last_sync_result: 'success',
      });
    },
  );

  it('recovers an interrupted job quickly and extends the lease during work', async () => {
    let release!: (response: Response) => void;
    login.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const pending = call('/api/books/sync');
    await vi.waitFor(() => expect(login).toHaveBeenCalledOnce());
    const seconds = () =>
      db
        .prepare(
          'SELECT job_expires_at-unixepoch() AS remaining FROM library_accounts',
        )
        .get()?.remaining;
    expect(Number(seconds())).toBeLessThanOrEqual(60);
    db.exec('UPDATE library_accounts SET job_expires_at=unixepoch()+10');
    let finish!: (response: Response) => void;
    charges.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    release(Response.json({ success: true, data: { accessToken: 'token' } }));
    await vi.waitFor(() => expect(charges).toHaveBeenCalledOnce());
    expect(Number(seconds())).toBeGreaterThan(50);
    db.exec('UPDATE library_accounts SET job_expires_at=unixepoch()-1');
    expect((await call('/api/books/sync')).status).toBe(200);
    finish(page([charge]));
    expect((await pending).ok).toBe(false);
    expect(db.prepare('SELECT charge_id FROM books').all()).toEqual([]);
    expect(account()).toMatchObject({ last_sync_result: 'success' });
  });

  it.each(['missing', 'suspended', 'disconnected'])(
    'reports %s credentials without a scheduled login',
    async (state) => {
      if (state === 'missing') delete env.LIBRARY_USER_ID;
      else {
        await register();
        if (state === 'suspended') {
          login.mockResolvedValueOnce(rejected());
          expect((await call('/api/books/sync')).ok).toBe(false);
        } else await call(accountPath, 'DELETE');
      }
      login.mockClear();
      const pending: Promise<unknown>[] = [];
      await worker.scheduled({ cron: DAILY_CRON } as ScheduledEvent, env, {
        waitUntil: (p: Promise<unknown>) => pending.push(p),
      } as unknown as ExecutionContext);
      await Promise.all(pending);
      expect(login).not.toHaveBeenCalled();
      const skipped = state === 'disconnected';
      expect(notifications).toHaveLength(skipped ? 0 : 1);
      expect(
        db.prepare("SELECT status FROM cron_runs WHERE phase='sync'").get()
          ?.status,
      ).toBe(skipped ? 'skipped' : 'failure');
    },
  );

  it('excludes an overlapping job and ignores a late rejection after a verified edit', async () => {
    await register();
    let release!: (response: Response) => void;
    login.mockClear().mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const pending = call('/trigger');
    await vi.waitFor(() => expect(login).toHaveBeenCalledOnce());
    expect((await call('/api/books/sync')).ok).toBe(false);
    expect(login).toHaveBeenCalledOnce();
    const replacement = { ...saved, password: 'private-new' };
    await register(replacement);
    release(rejected());
    await pending;
    expect(account()).toMatchObject({
      state: 'connected',
      last_sync_result: null,
    });
    expect((await call('/api/books/sync')).status).toBe(200);
    expect(login).toHaveBeenLastCalledWith(replacement);
  });

  it('clears credentials before pending sync completes and preserves existing history and notes', async () => {
    await register();
    db.exec(`INSERT INTO books (id,user_id,charge_id,isbn,title,author,charge_date,due_date,discharge_date,renew_count)
      VALUES(1,1,'past','111','private-title','A','2026-11-01','2026-11-30','2026-11-25',1);
      INSERT INTO notes(book_id,page_number,content) VALUES (1,10,'private-note');`);
    let release!: (response: Response) => void;
    charges.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const pending = call('/api/books/sync');
    await vi.waitFor(() => expect(charges).toHaveBeenCalledOnce());
    expect((await call(accountPath, 'DELETE')).status).toBe(200);
    expect(account()).toMatchObject({
      state: 'disconnected',
      ciphertext: null,
      iv: null,
      key_version: null,
      job_id: null,
    });
    release(page([charge]));
    expect((await pending).ok).toBe(false);
    expect(account()).toMatchObject({
      state: 'disconnected',
      last_sync_result: null,
    });
    expect(db.prepare('SELECT charge_id FROM books').all()).toEqual([
      { charge_id: 'past' },
    ]);
    expect(db.prepare('SELECT content FROM notes').all()).toEqual([
      { content: 'private-note' },
    ]);
  });

  it('redacts login details and upstream failures from responses, logs, diagnostics and alerts', async () => {
    await register();
    const ciphertext = String(account()?.ciphertext);
    charges.mockResolvedValueOnce(page([charge]));
    const success = await call('/api/books/sync');
    expect(success.status).toBe(200);
    expect(db.prepare('SELECT charge_id, user_id FROM books').all()).toEqual([
      { charge_id: '42', user_id: 1 },
    ]);
    login.mockRejectedValueOnce(new Error('private-network'));
    const response = await call('/api/books/sync');
    expect(response.ok).toBe(false);
    login.mockResolvedValueOnce(rejected());
    const pending: Promise<unknown>[] = [];
    await worker.scheduled({ cron: DAILY_CRON } as ScheduledEvent, env, {
      waitUntil: (p: Promise<unknown>) => pending.push(p),
    } as unknown as ExecutionContext);
    await Promise.all(pending);
    expect(notifications).toHaveLength(1);
    expect(account()).toMatchObject({ state: 'suspended' });
    expect(login).toHaveBeenCalledTimes(4);
    const output = JSON.stringify([
      await success.text(),
      await response.text(),
      notifications,
      db.prepare('SELECT detail FROM cron_runs').all(),
      ...[console.log, console.warn, console.error].flatMap((fn) =>
        vi
          .mocked(fn)
          .mock.calls.flat()
          .map((value) => (value instanceof Error ? value.message : value)),
      ),
    ]);
    expect(output).not.toContain('private-');
    expect(output).not.toContain(ciphertext);
  });
});
