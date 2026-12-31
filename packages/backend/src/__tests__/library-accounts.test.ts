/// <reference types="node" />

import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../index';
import { DAILY_CRON } from '../services';
import type { Env, LoginRequest } from '../types';
import { DAY_MS } from '../utils/constants';
import { getTodayString } from '../utils/date';
import { createMigratedDatabase, createSqliteD1 } from './helpers/sqlite-d1';

const owner = { loginId: 'private-admin', password: 'private-owner' };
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
      return Response.json({ ok: true, result: { message_id: 1 } });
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
  it('requires a verified connection for owner jobs and stops on key loss or disconnect', async () => {
    login.mockResolvedValueOnce(rejected());
    expect((await call(accountPath, 'PUT', saved)).status).toBe(422);
    login.mockClear();
    expect((await call('/api/books/sync')).ok).toBe(false);
    await call('/trigger');
    expect(login).not.toHaveBeenCalled();
    expect(account()?.last_sync_result).toBeNull();
    await register();
    const key = env.LIBRARY_CREDENTIAL_KEY_V1;
    delete env.LIBRARY_CREDENTIAL_KEY_V1;
    login.mockClear();
    charges.mockClear();
    expect((await call('/api/books/sync')).ok).toBe(false);
    expect(login).not.toHaveBeenCalled();
    env.LIBRARY_CREDENTIAL_KEY_V1 = key;
    expect((await call('/trigger')).status).toBe(200);
    expect(login).toHaveBeenCalledExactlyOnceWith(saved);
    expect(charges).toHaveBeenCalledTimes(2);
    expect(account()).toMatchObject({
      state: 'connected',
      last_sync_result: 'success',
      last_sync_at: expect.any(String),
    });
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
      await register();
      login.mockClear().mockImplementationOnce(fail);
      await call('/trigger');
      expect(login).toHaveBeenCalledExactlyOnceWith(saved);
      expect(account()).toMatchObject({
        state: 'connected',
        last_sync_result: 'failure',
      });
      expect(charges).not.toHaveBeenCalled();
      await call('/trigger');
      expect(login).toHaveBeenCalledTimes(2);
      expect(account()).toMatchObject({
        state: 'connected',
        last_sync_result: 'success',
      });
    },
  );

  it('recovers an interrupted job quickly and extends the lease during work', async () => {
    let release!: (response: Response) => void;
    await register();
    login.mockClear().mockImplementationOnce(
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

  it.each(['unregistered', 'missing', 'suspended', 'disconnected'])(
    'reports %s credentials without a scheduled login',
    async (state) => {
      if (state === 'missing') db.exec('DELETE FROM library_accounts');
      else if (state !== 'unregistered') {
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
      const skipped = state !== 'suspended';
      expect(notifications).toHaveLength(skipped ? 0 : 1);
      expect(
        db.prepare("SELECT status FROM cron_runs WHERE phase='sync'").get()
          ?.status,
      ).toBe(skipped ? 'skipped' : 'failure');
    },
  );

  it.each(['login', 'renewal', 'sync'])(
    'skips a late %s failure after the owner disconnects',
    async (phase) => {
      await register();
      async function disconnect() {
        await call(accountPath, 'DELETE');
        return new Response(null, { status: 401 });
      }
      if (phase === 'login') login.mockImplementationOnce(disconnect);
      else {
        if (phase === 'sync') charges.mockResolvedValueOnce(page());
        charges.mockImplementationOnce(disconnect);
      }

      const pending: Promise<unknown>[] = [];
      await worker.scheduled({ cron: DAILY_CRON } as ScheduledEvent, env, {
        waitUntil: (p: Promise<unknown>) => pending.push(p),
      } as unknown as ExecutionContext);
      await Promise.all(pending);

      expect(account()).toMatchObject({
        state: 'disconnected',
        last_sync_result: null,
      });
      expect(
        db
          .prepare(
            "SELECT phase, status FROM cron_runs WHERE phase IN ('renewal','sync') ORDER BY phase",
          )
          .all(),
      ).toEqual([
        { phase: 'renewal', status: 'skipped' },
        { phase: 'sync', status: 'skipped' },
      ]);
      expect(notifications).toEqual([]);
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

describe('personal KNUE jobs', () => {
  async function daily() {
    const pending: Promise<unknown>[] = [];
    await worker.scheduled({ cron: DAILY_CRON } as ScheduledEvent, env, {
      waitUntil: (p: Promise<unknown>) => pending.push(p),
    } as unknown as ExecutionContext);
    expect(pending).toHaveLength(1);
    await Promise.all(pending);
  }

  beforeEach(async () => {
    await register(owner);
    env.DEV_AUTH_EMAIL = 'member@example.com';
    await register();
    login.mockClear();
  });

  it('refreshes only the signed-in account and keeps direct sync on the admin', async () => {
    charges.mockResolvedValueOnce(page()).mockResolvedValueOnce(page([charge]));
    expect((await call('/trigger')).status).toBe(200);
    expect(login).toHaveBeenCalledExactlyOnceWith(saved);
    expect(charges).toHaveBeenCalledTimes(2);
    expect(account()?.last_sync_result).toBeNull();
    expect((await call('/api/books/sync')).status).toBe(403);
    expect(notifications).toEqual([]);
    env.DEV_AUTH_EMAIL = env.ADMIN_EMAIL;
    charges.mockResolvedValueOnce(
      page([
        { ...charge, biblio: { ...charge.biblio, titleStatement: 'owner' } },
      ]),
    );
    expect((await call('/api/books/sync')).status).toBe(200);
    expect(login).toHaveBeenLastCalledWith(owner);
    expect(
      db
        .prepare(
          'SELECT user_id, title FROM books WHERE charge_id=42 ORDER BY user_id',
        )
        .all(),
    ).toEqual([
      { user_id: 1, title: 'owner' },
      { user_id: 2, title: 'private-title' },
    ]);
  });

  it('uses the stored owner snapshot when the manual refresh still holds the lease', async () => {
    env.DEV_AUTH_EMAIL = env.ADMIN_EMAIL;
    db.prepare(`INSERT INTO books (user_id,charge_id,isbn,title,author,charge_date,due_date,renew_count)
      VALUES(1,'42','111','old loan','A','2026-11-01',?,0)`).run(
      getTodayString(),
    );
    let release!: (value: Response) => void;
    charges.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const pending = call('/trigger');
    await vi.waitFor(() => expect(charges).toHaveBeenCalledOnce());
    await daily();
    release(page([charge]));
    await pending;
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toContain('old loan');
    expect(
      db
        .prepare(
          "SELECT status FROM cron_runs WHERE phase='due_soon_broadcast'",
        )
        .get()?.status,
    ).toBe('success');
  });

  it('records a reader selection failure and still processes the owner', async () => {
    const prepare = env.DB.prepare.bind(env.DB);
    vi.spyOn(env.DB, 'prepare').mockImplementation((sql) => {
      if (sql.includes('SELECT user_id FROM library_accounts'))
        throw new Error('private-list');
      return prepare(sql);
    });
    await daily();
    expect(login).toHaveBeenCalledExactlyOnceWith(owner);
    expect(account()?.last_sync_result).toBe('success');
    expect(
      db
        .prepare(
          "SELECT phase,status,detail FROM cron_runs WHERE phase <> 'due_soon_broadcast' ORDER BY id",
        )
        .all(),
    ).toEqual(
      ['renewal', 'sync'].map((phase) => ({
        phase,
        status: 'failure',
        detail: 'Reader selection failed',
      })),
    );
    expect(notifications).toEqual([]);
  });

  it('keeps a daily failure visible after successful member and owner refreshes', async () => {
    login.mockImplementation(async ({ loginId }) =>
      loginId === saved.loginId
        ? rejected()
        : Response.json({ success: true, data: { accessToken: 'token' } }),
    );
    await daily();
    login.mockImplementation(async () =>
      Response.json({ success: true, data: { accessToken: 'token' } }),
    );
    await register();
    await call('/trigger');
    expect(
      db.prepare('SELECT COUNT(*) AS total FROM cron_runs').get()?.total,
    ).toBe(3);
    env.DEV_AUTH_EMAIL = env.ADMIN_EMAIL;
    await call('/trigger');
    expect(
      db.prepare('SELECT COUNT(*) AS total FROM cron_runs').get()?.total,
    ).toBe(5);
    const latest = await call('/api/cron-runs/latest', 'GET');
    expect(await latest.json()).toMatchObject({
      runs: expect.arrayContaining([
        expect.objectContaining({
          phase: 'sync',
          status: 'failure',
          cron_expr: DAILY_CRON,
          detail: 'success=1 failure=1 skipped=0',
        }),
      ]),
    });
    expect(notifications).toEqual([]);
  });

  it('excludes a competing daily run and cancels sync on member disconnect during renewal', async () => {
    let release!: (value: Response) => void;
    charges.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const pending = call('/trigger');
    await vi.waitFor(() => expect(charges).toHaveBeenCalledOnce());
    await daily();
    expect(login.mock.calls).toEqual([[saved], [owner]]);
    expect(account()?.last_sync_result).toBe('success');
    expect((await call(accountPath, 'DELETE')).status).toBe(200);
    release(page([charge]));
    await pending;
    await call('/trigger');
    expect(charges).toHaveBeenCalledTimes(3);
    expect(login).toHaveBeenCalledTimes(2);
    expect(
      db
        .prepare(
          'SELECT state,last_sync_result FROM library_accounts WHERE user_id=2',
        )
        .get(),
    ).toEqual({ state: 'disconnected', last_sync_result: null });
    expect(db.prepare('SELECT * FROM books').all()).toEqual([]);
    expect(notifications).toEqual([]);
  });

  it('bounds daily jobs, isolates sessions, and suspends a rejected reader without interrupting the next reader', async () => {
    env.DEV_AUTH_EMAIL = 'third@example.com';
    const third = { ...saved, loginId: 'private-third' };
    await register(third);
    db.exec(`INSERT INTO library_accounts (user_id,library,state,ciphertext,iv,key_version)
      SELECT user_id,'sejong',state,ciphertext,iv,key_version FROM library_accounts WHERE user_id=3`);
    const events: string[] = [];
    env.SELF = {
      fetch: async (request: Request) => {
        events.push('sejong');
        return worker.fetch(request, env, {} as ExecutionContext);
      },
    } as unknown as Fetcher;
    const cookies: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (url.endsWith('/api/login')) {
        const { loginId } = JSON.parse(String(init.body)) as LoginRequest;
        events.push(`login ${loginId}`);
        await gate;
        if (loginId === saved.loginId) return rejected();
        return Response.json(
          { success: true, data: { accessToken: loginId } },
          { headers: { 'Set-Cookie': `sid=${loginId}` } },
        );
      }
      if (url.endsWith('/sendMessage')) {
        notifications.push(String(init.body));
        events.push('reminder');
        return Response.json({ ok: true, result: { message_id: 1 } });
      }
      const headers = new Headers(init.headers);
      const token = headers.get('pyxis-auth-token');
      cookies.push(`${token} ${headers.get('Cookie')}`);
      if (url.includes('/api/renew-charges/42')) {
        events.push(`renew ${token}`);
        return Response.json({
          success: true,
          data: { renewCnt: 1, dueDate: getTodayString() },
        });
      }
      if (url.includes('/api/charges?')) {
        const renewed = events.includes(`renew ${token}`);
        events.push(`${renewed ? 'sync' : 'check'} ${token}`);
        return page([
          {
            ...charge,
            dueDate: getTodayString(),
            renewCnt: renewed ? 1 : 0,
            biblio: {
              ...charge.biblio,
              titleStatement: token === owner.loginId ? 'owner' : 'member',
            },
          },
        ]);
      }
      return page();
    });
    const pending = daily();
    await vi.waitFor(() => expect(events).toHaveLength(2));
    expect(events.sort()).toEqual([
      `login ${owner.loginId}`,
      `login ${saved.loginId}`,
    ]);
    expect(
      db
        .prepare(
          'SELECT user_id FROM library_accounts WHERE job_id IS NOT NULL ORDER BY user_id',
        )
        .all(),
    ).toEqual([{ user_id: 1 }, { user_id: 2 }]);
    release();
    await pending;
    for (const id of [owner.loginId, third.loginId]) {
      expect(events.filter((e) => e.endsWith(id))).toEqual(
        ['login', 'check', 'renew', 'sync'].map((op) => `${op} ${id}`),
      );
      expect(cookies.filter((c) => c.startsWith(id))).toEqual(
        Array(4).fill(`${id} sid=${id}`),
      );
    }
    expect(events.indexOf('reminder')).toBeGreaterThan(
      events.indexOf(`sync ${owner.loginId}`),
    );
    expect(events.indexOf('reminder')).toBeGreaterThan(
      events.indexOf('sejong'),
    );
    expect(events.indexOf('sejong')).toBeGreaterThan(
      events.indexOf(`sync ${third.loginId}`),
    );
    expect(
      db
        .prepare("SELECT status,detail FROM cron_runs WHERE phase='sync'")
        .all(),
    ).toEqual([{ status: 'failure', detail: 'success=1 failure=2 skipped=0' }]);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toContain('owner');
    expect(notifications[0]).not.toContain('member');
    expect(
      db
        .prepare(
          "SELECT user_id,state,last_sync_result FROM library_accounts WHERE library='knue' ORDER BY user_id",
        )
        .all(),
    ).toEqual([
      { user_id: 1, state: 'connected', last_sync_result: 'success' },
      { user_id: 2, state: 'suspended', last_sync_result: 'failure' },
      { user_id: 3, state: 'connected', last_sync_result: 'success' },
    ]);
    expect(
      db
        .prepare(
          "SELECT last_sync_result,last_sync_reason FROM library_accounts WHERE library='sejong'",
        )
        .get(),
    ).toEqual({
      last_sync_result: 'failure',
      last_sync_reason: 'CREDENTIAL_UNAVAILABLE',
    });
    expect(
      db
        .prepare('SELECT user_id,title,renew_count FROM books ORDER BY user_id')
        .all(),
    ).toEqual([
      { user_id: 1, title: 'owner', renew_count: 1 },
      { user_id: 3, title: 'member', renew_count: 1 },
    ]);
    expect(db.prepare('SELECT charge_id FROM renewal_logs').all()).toEqual([
      { charge_id: '42' },
    ]);
    env.DEV_AUTH_EMAIL = 'member@example.com';
    await call('/trigger');
    // The next daily job may notify the owner again after KST midnight.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + DAY_MS });
    try {
      await daily();
    } finally {
      vi.useRealTimers();
    }
    expect(events.filter((e) => e.includes(saved.loginId))).toEqual([
      `login ${saved.loginId}`,
    ]);
    expect(notifications).toHaveLength(2);
    expect(
      JSON.stringify([
        db.prepare('SELECT * FROM cron_runs').all(),
        notifications,
        ...[console.error, console.log, console.warn].map(
          (fn) => vi.mocked(fn).mock.calls,
        ),
      ]),
    ).not.toContain('private-');
  });
});
