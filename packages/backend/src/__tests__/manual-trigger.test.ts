/**
 * Manual trigger workflow tests (POST /trigger)
 * Verifies that renewal and sync phases run sequentially and are observable.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryClient } from '../services/library-client';
import type { Env } from '../types';
import { ownerLogin, saveOwnerAccount } from './helpers/owner-account';
import { createMigratedDatabase, createSqliteD1 } from './helpers/sqlite-d1';

const mockLibraryClient = {
  login: vi.fn(),
  getCharges: vi.fn(),
};
const mockCheckAndRenewBooks = vi.fn();
const mockLogRenewalResults = vi.fn();
const mockSyncBooksCore = vi.fn();
const mockAuthenticateRequest = vi.fn();
const mockCronRunRepo = {
  record: vi.fn().mockResolvedValue(undefined),
  findRecent: vi.fn().mockResolvedValue([]),
  findLatestPerPhase: vi.fn().mockResolvedValue([]),
};

vi.mock('../services', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services')>();
  return {
    ...actual,
    createLibraryClient: () => mockLibraryClient,
    createBookRepository: () => ({}),
    createCronRunRepository: () => mockCronRunRepo,
    authenticateRequest: mockAuthenticateRequest,
    checkAndRenewBooks: mockCheckAndRenewBooks,
    logRenewalResults: mockLogRenewalResults,
  };
});

vi.mock('../handlers/sync-handler', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../handlers/sync-handler')>();
  return {
    ...actual,
    syncBooksCore: mockSyncBooksCore,
  };
});

const baseEnv: Env = {
  DB: createSqliteD1(createMigratedDatabase()),
  ASSETS: {} as Fetcher,
  KAKAO_REST_API_KEY: 'test-key',
  TELEGRAM_BOT_TOKEN: 'test-token',
  TELEGRAM_CHAT_ID: 'test-chat',
  ENVIRONMENT: 'test',
};

afterEach(() => {
  vi.unstubAllGlobals();
});

beforeEach(async () => {
  baseEnv.DB = createSqliteD1(createMigratedDatabase());
  await saveOwnerAccount(baseEnv);
  vi.clearAllMocks();
  mockAuthenticateRequest.mockResolvedValue({
    ok: true,
    user: { id: 1, email: 'admin@example.com', isAdmin: true },
  });
});

describe('POST /trigger', () => {
  it('accepts a zero-byte POST stream and runs both phases after responding 200', async () => {
    mockLibraryClient.login.mockResolvedValue(undefined);
    mockLibraryClient.getCharges.mockResolvedValue([]);
    mockCheckAndRenewBooks.mockResolvedValue([]);
    mockSyncBooksCore.mockResolvedValue({
      total_charges: 0,
      added: 0,
      updated: 0,
      unchanged: 0,
      returned: 0,
    });

    const worker = (await import('../index')).default;
    const request = new Request('https://example.com/trigger', {
      method: 'POST',
      headers: { 'Content-Length': '0' },
      body: new Uint8Array(0),
    });

    let waitUntilPromise: Promise<unknown> | undefined;
    const ctx = {
      waitUntil: vi.fn((p: Promise<unknown>) => {
        waitUntilPromise = p;
      }),
      passThroughOnException: vi.fn(),
    } as unknown as ExecutionContext;

    const response = await worker.fetch(request, baseEnv, ctx);

    expect(response.status).toBe(200);
    expect(ctx.waitUntil).toHaveBeenCalledOnce();

    await expect(waitUntilPromise).resolves.toBeUndefined();

    expect(mockLibraryClient.login).toHaveBeenCalledExactlyOnceWith(ownerLogin);
    expect(mockCronRunRepo.record).toHaveBeenCalledTimes(2);
    expect(mockCronRunRepo.record).toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'renewal', cron_expr: 'manual' }),
    );
    expect(mockCronRunRepo.record).toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'sync', cron_expr: 'manual' }),
    );
  });

  it('records sync phase as failure when syncBooksCore throws', async () => {
    mockLibraryClient.login.mockResolvedValue(undefined);
    mockLibraryClient.getCharges.mockResolvedValue([]);
    mockCheckAndRenewBooks.mockResolvedValue([]);
    vi.stubGlobal('fetch', vi.fn());
    mockSyncBooksCore.mockRejectedValue(new Error('sync boom'));

    const worker = (await import('../index')).default;
    const request = new Request('https://example.com/trigger', {
      method: 'POST',
    });

    let waitUntilPromise: Promise<unknown> | undefined;
    const ctx = {
      waitUntil: vi.fn((p: Promise<unknown>) => {
        waitUntilPromise = p;
      }),
      passThroughOnException: vi.fn(),
    } as unknown as ExecutionContext;

    await worker.fetch(request, baseEnv, ctx);
    await expect(waitUntilPromise).resolves.toBeUndefined();

    const syncCall = mockCronRunRepo.record.mock.calls.find(
      (c) => c[0].phase === 'sync',
    );
    expect(syncCall?.[0].status).toBe('failure');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('fails the renewal phase when the library returns an incomplete loan list', async () => {
    const loans = Array.from({ length: 20 }, (_, index) => ({ id: index + 1 }));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.endsWith('/api/login')) {
          return Response.json({
            success: true,
            data: { accessToken: 'token', id: '1', name: 'User' },
          });
        }
        const list = url.includes('offset=0') ? loans : [];
        return Response.json({ success: true, data: { list, totalCount: 21 } });
      }),
    );
    const libraryClient = new LibraryClient();
    mockLibraryClient.login.mockImplementation((credentials) =>
      libraryClient.login(credentials),
    );
    mockLibraryClient.getCharges.mockImplementation(() =>
      libraryClient.getCharges(),
    );
    mockCheckAndRenewBooks.mockResolvedValue([]);
    mockSyncBooksCore.mockResolvedValue({});

    const worker = (await import('../index')).default;
    const waitUntil = vi.fn();
    await worker.fetch(
      new Request('https://example.com/trigger', { method: 'POST' }),
      baseEnv,
      {
        waitUntil,
        passThroughOnException: vi.fn(),
      } as unknown as ExecutionContext,
    );
    await waitUntil.mock.calls[0][0];

    expect(mockCheckAndRenewBooks).not.toHaveBeenCalled();
    expect(mockCronRunRepo.record).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: 'renewal',
        status: 'failure',
        detail: 'Incomplete current charge list',
      }),
    );
  });

  it('uses the member identity without logging into the owner account or notifying Telegram', async () => {
    vi.stubGlobal('fetch', vi.fn());
    mockSyncBooksCore.mockRejectedValueOnce(new Error('private-failure'));
    mockAuthenticateRequest.mockResolvedValue({
      ok: true,
      user: { id: 2, email: 'member@example.com', isAdmin: false },
    });

    const worker = (await import('../index')).default;
    const ctx = {
      waitUntil: vi.fn(),
      passThroughOnException: vi.fn(),
    } as unknown as ExecutionContext;

    const response = await worker.fetch(
      new Request('https://example.com/trigger', { method: 'POST' }),
      baseEnv,
      ctx,
    );

    expect(response.status).toBe(200);
    expect(ctx.waitUntil).toHaveBeenCalledOnce();
    await vi.mocked(ctx.waitUntil).mock.calls[0][0];
    expect(mockLibraryClient.login).not.toHaveBeenCalled();
    expect(mockSyncBooksCore).toHaveBeenCalledWith(
      baseEnv,
      expect.objectContaining({ userId: 2 }),
    );
    expect(mockCronRunRepo.record).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
});
