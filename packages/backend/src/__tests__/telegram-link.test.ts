/// <reference types="node" />

import { createHash, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import worker from '../index';
import { clearAccessSigningKeyCache } from '../services';
import type { Env } from '../types';
import {
  certsFetch,
  generateSigningKey,
  type SigningKey,
  signToken,
} from './helpers/access-jwt';
import {
  applyMigrations,
  createMigratedDatabase,
  createSqliteD1,
  listMigrations,
} from './helpers/sqlite-d1';

import { stalledResponse } from './helpers/stalled-response';

const link = '/api/telegram/link';
const webhook = '/api/telegram/webhook';
const header = 'X-Telegram-Bot-Api-Secret-Token';
const secret = '7c'.repeat(32);
const team = 'https://test.cloudflareaccess.com';
const owner = 'owner@example.com';
const member = 'member@example.com';
const ctx = {} as ExecutionContext;
const getMe = vi.fn<(init?: RequestInit) => Promise<Response>>();
let key: SigningKey;
let db: DatabaseSync;
let env: Env;

beforeAll(async () => {
  key = await generateSigningKey('test');
});

beforeEach(() => {
  db = createMigratedDatabase();
  env = {
    DB: createSqliteD1(db),
    ASSETS: {
      fetch: async () => new Response(null, { status: 404 }),
    } as unknown as Fetcher,
    ENVIRONMENT: 'production',
    ACCESS_TEAM_DOMAIN: 'test.cloudflareaccess.com',
    ACCESS_AUD: 'test-aud',
    ADMIN_EMAIL: owner,
    KAKAO_REST_API_KEY: '',
    TELEGRAM_BOT_TOKEN: 'synthetic-bot-token',
    TELEGRAM_CHAT_ID: 'legacy',
    TELEGRAM_WEBHOOK_SECRET: secret,
  };
  clearAccessSigningKeyCache();
  const certs = certsFetch(team, key);
  getMe.mockReset().mockImplementation(async () =>
    Response.json({
      ok: true,
      result: { is_bot: true, username: 'DemoBookBot' },
    }),
  );
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
    String(input) ===
    `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getMe`
      ? getMe(init)
      : certs(input),
  );
  const { subtle } = crypto;
  vi.stubGlobal('crypto', {
    getRandomValues: crypto.getRandomValues.bind(crypto),
    subtle: {
      digest: subtle.digest.bind(subtle),
      importKey: subtle.importKey.bind(subtle),
      sign: subtle.sign.bind(subtle),
      verify: subtle.verify.bind(subtle),
      timingSafeEqual: (a: ArrayBuffer, b: ArrayBuffer) =>
        timingSafeEqual(new Uint8Array(a), new Uint8Array(b)),
    },
  });
  for (const method of ['log', 'warn', 'error'] as const)
    vi.spyOn(console, method).mockImplementation(() => {});
});

afterEach(() => {
  db.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function call(path: string, init: RequestInit) {
  return worker.fetch(
    new Request(`https://book.example.com${path}`, init),
    env,
    ctx,
  );
}

async function settings(
  email: string,
  method = 'GET',
  origin = 'https://book.example.com',
) {
  const token = await signToken(key, {
    aud: [env.ACCESS_AUD],
    iss: team,
    exp: Math.floor(Date.now() / 1000) + 600,
    email,
    sub: email,
  });
  return call(link, {
    method,
    headers: { 'Cf-Access-Jwt-Assertion': token, Origin: origin },
  });
}

async function issue(email: string) {
  const response = await settings(email, 'POST');
  expect(response.ok).toBe(true);
  expect(response.headers.get('Cache-Control')).toContain('no-store');
  const { url } = await response.json<{ url: string }>();
  expect(url).toMatch(/^https:\/\/t\.me\/DemoBookBot\?start=[a-f0-9]{64}$/);
  return url.split('=')[1];
}

function start(token: string, id = 123) {
  return {
    chat: { type: 'private', id },
    from: { id, is_bot: false },
    text: `/start ${token}`,
  };
}

async function update(message: unknown, updateId: number | null = 42) {
  const response = await call(webhook, {
    method: 'POST',
    headers: { [header]: secret, 'Content-Type': 'application/json' },
    body: JSON.stringify({ update_id: updateId, message }),
  });
  expect(response.status).toBe(200);
  expect(await response.text()).not.toMatch(/[a-f0-9]{64}/);
}

function links() {
  return db
    .prepare('SELECT user_id, chat_id FROM telegram_links ORDER BY user_id')
    .all();
}

it('upgrades a populated database without changing legacy records or auto-linking the owner', () => {
  const files = listMigrations();
  const index = files.findIndex((name) => name.endsWith('_telegram_links.sql'));
  expect(index).toBeGreaterThan(0);
  const legacy = new DatabaseSync(':memory:');
  try {
    applyMigrations(legacy, files.slice(0, index));
    legacy.exec(
      "INSERT INTO books (user_id,charge_id,title,charge_date,due_date) VALUES (1,'old','Book','2026-01-01','2026-01-10')",
    );
    applyMigrations(legacy, files.slice(index, index + 1));
    expect(legacy.prepare('SELECT user_id,charge_id FROM books').all()).toEqual(
      [{ user_id: 1, charge_id: 'old' }],
    );
    expect(legacy.prepare('SELECT * FROM telegram_links').all()).toEqual([]);
  } finally {
    legacy.close();
  }
});

it('requires Access everywhere except the exact webhook POST, even with the secret', async () => {
  for (const [method, path] of [
    ['GET', link],
    ['POST', link],
    ['GET', webhook],
    ['POST', `${webhook}/`],
    ['POST', `${webhook}/child`],
    ['POST', `${webhook}s`],
  ]) {
    expect(
      (await call(path, { method, headers: { [header]: secret } })).status,
    ).toBe(401);
  }
  expect(getMe).not.toHaveBeenCalled();
});

it('refuses cross-origin issuance and unavailable webhook secrets before contacting Telegram', async () => {
  expect(
    (await settings(member, 'POST', 'https://other.example.com')).status,
  ).toBe(403);
  delete env.TELEGRAM_WEBHOOK_SECRET;
  expect((await settings(member, 'POST')).status).toBe(503);
  env.TELEGRAM_WEBHOOK_SECRET = 'retired-secret';
  expect((await settings(member, 'POST')).status).toBe(503);
  expect(getMe).not.toHaveBeenCalled();
  expect(links()).toEqual([]);
});

it('authenticates before reading JSON and fails closed without a binding', async () => {
  for (const value of ['', 'ff'.repeat(32), secret]) {
    if (value === secret) delete env.TELEGRAM_WEBHOOK_SECRET;
    const request = new Request(`https://book.example.com${webhook}`, {
      method: 'POST',
      headers: value ? { [header]: value } : {},
      body: '{',
    });
    expect((await worker.fetch(request, env, ctx)).status).toBe(401);
    expect(request.bodyUsed).toBe(false);
  }
  env.TELEGRAM_WEBHOOK_SECRET = secret;
  expect(
    (
      await call(webhook, {
        method: 'POST',
        headers: { [header]: secret },
        body: '{',
      })
    ).status,
  ).toBe(400);
});

it('stores only a five-minute digest and consumes it once for a private Start by the sender', async () => {
  const now = Math.floor(Date.now() / 1000);
  const token = await issue(member);
  expect(getMe).toHaveBeenCalledWith({
    redirect: 'manual',
    signal: expect.any(AbortSignal),
  });
  const pending = db
    .prepare(
      'SELECT token_digest,expires_at FROM telegram_links WHERE user_id=2',
    )
    .get();
  expect(pending?.token_digest).toBe(
    createHash('sha256').update(token).digest('hex'),
  );
  expect(pending?.expires_at).toBeGreaterThanOrEqual(now + 300);
  expect(pending?.expires_at).toBeLessThanOrEqual(
    Math.floor(Date.now() / 1000) + 300,
  );
  const message = start(token);
  await update(message, null);
  for (const invalid of [
    undefined,
    start(token, -123),
    { ...message, text: '/start' },
    { ...message, text: token },
    { ...message, chat: { type: 'group', id: 123 } },
    { ...message, from: { id: 124, is_bot: false } },
    { ...message, from: { id: 123, is_bot: true } },
    { ...message, forward_origin: { type: 'user' } },
  ]) {
    await update(invalid);
  }
  expect(await (await settings(member)).json()).toEqual({ linked: false });
  await update(message);
  await update(start(token, 456));
  expect(links()).toEqual([{ user_id: 2, chat_id: 123 }]);
  expect(
    db.prepare('SELECT token_digest,expires_at FROM telegram_links').get(),
  ).toEqual({ token_digest: null, expires_at: null });
  expect(await (await settings(member)).json()).toEqual({ linked: true });
  expect(await (await settings(owner)).json()).toEqual({ linked: false });
  expect((await settings(member, 'POST')).status).toBe(409);
  expect(links()).toEqual([{ user_id: 2, chat_id: 123 }]);
  for (const method of ['log', 'warn', 'error'] as const)
    expect(JSON.stringify(vi.mocked(console[method]).mock.calls)).not.toContain(
      token,
    );
});

it('rejects replaced and expired links', async () => {
  const previous = await issue(owner);
  const current = await issue(owner);
  expect(current).not.toBe(previous);
  await update(start(previous));
  db.exec('UPDATE telegram_links SET expires_at=unixepoch()-1');
  await update(start(current));
  expect(links()).toEqual([{ user_id: 1, chat_id: null }]);
});

it('never gives two users the same chat or reassigns it', async () => {
  const a = await issue(owner);
  const b = await issue(member);
  await update(start(a));
  await update(start(b));
  expect(links()).toEqual([
    { user_id: 1, chat_id: 123 },
    { user_id: 2, chat_id: null },
  ]);
  await Promise.all([update(start(b, 456)), update(start(b, 789))]);
  expect(links()).toEqual([
    { user_id: 1, chat_id: 123 },
    { user_id: 2, chat_id: expect.toBeOneOf([456, 789]) },
  ]);
});

it('returns a retryable error without issuing a link when the bot identity body stalls', async () => {
  // Warm the Access key cache so the stalled request is Telegram's getMe.
  await settings(owner);
  const timeout = vi
    .spyOn(AbortSignal, 'timeout')
    .mockReturnValueOnce(AbortSignal.timeout(0));
  getMe.mockImplementationOnce(async (init) => stalledResponse(init));

  expect((await settings(owner, 'POST')).status).toBe(502);
  expect(timeout).toHaveBeenCalledWith(5000);
  expect(links()).toEqual([]);
  await issue(owner);
});

it('rejects unusable bot identities and redacts upstream errors', async () => {
  for (const result of [
    { is_bot: false, username: 'DemoBookBot' },
    { is_bot: true, username: 'bot?start=bad' },
  ]) {
    getMe.mockResolvedValueOnce(Response.json({ ok: true, result }));
    expect((await settings(owner, 'POST')).status).toBe(502);
  }
  getMe.mockResolvedValueOnce(Response.redirect('https://other.invalid/'));
  expect((await settings(owner, 'POST')).status).toBe(502);
  getMe.mockRejectedValueOnce(new Error(env.TELEGRAM_BOT_TOKEN));
  const result = await settings(owner, 'POST');
  expect(result.status).toBe(502);
  const output = [
    await result.text(),
    ...(['log', 'warn', 'error'] as const).map(
      (method) => vi.mocked(console[method]).mock.calls,
    ),
  ];
  expect(JSON.stringify(output)).not.toContain(env.TELEGRAM_BOT_TOKEN);
  expect(JSON.stringify(output)).not.toContain(secret);
  expect(links()).toEqual([]);
});
