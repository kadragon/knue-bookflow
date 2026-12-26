import { beforeEach, describe, expect, it, vi } from 'vitest';
import { syncBooksCore } from '../handlers/sync-handler';
import worker from '../index';
import { DAILY_CRON } from '../services';
import type { Env } from '../types';

// Trace: spec_id: SPEC-scheduler-001, task_id: TASK-070

vi.mock('../handlers/sync-handler', async () => {
  const actual = await vi.importActual<
    typeof import('../handlers/sync-handler')
  >('../handlers/sync-handler');
  return {
    ...actual,
    syncBooksCore: vi.fn(),
  };
});

describe('scheduled handler', () => {
  let mockEnv: Env;
  let mockCtx: ExecutionContext;
  let waitUntilSpy: ReturnType<typeof vi.fn>;
  let consoleWarnSpy: ReturnType<typeof vi.spyOn>;
  let consoleLogSpy: ReturnType<typeof vi.spyOn>;

  const collectWaitUntilPromises = (): Promise<unknown>[] => {
    const pending: Promise<unknown>[] = [];
    const calls = waitUntilSpy.mock.calls as Array<[Promise<unknown>]>;
    for (const call of calls) {
      pending.push(call[0]);
    }
    return pending;
  };

  const makeDbStub = (): D1Database =>
    ({
      prepare: vi.fn().mockReturnValue({
        bind: vi.fn().mockReturnThis(),
        run: vi.fn().mockResolvedValue({ success: true }),
        all: vi.fn().mockResolvedValue({ results: [] }),
        first: vi.fn().mockResolvedValue(null),
      }),
    }) as unknown as D1Database;

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
    // Create mock environment
    mockEnv = {
      DB: makeDbStub(),
      KAKAO_REST_API_KEY: 'test-key',
      LIBRARY_USER_ID: 'test-user',
      LIBRARY_PASSWORD: 'test-password',
      TELEGRAM_BOT_TOKEN: 'test-token',
      TELEGRAM_CHAT_ID: 'test-chat-id',
      ENVIRONMENT: 'test',
      ASSETS: {} as Fetcher,
    };

    // Create mock execution context
    waitUntilSpy = vi.fn();
    mockCtx = {
      waitUntil: waitUntilSpy as ExecutionContext['waitUntil'],
      passThroughOnException: vi.fn(),
    } as unknown as ExecutionContext;

    // Spy on console.warn
    consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    vi.mocked(syncBooksCore).mockResolvedValue({
      total_charges: 0,
      added: 0,
      updated: 0,
      unchanged: 0,
      returned: 0,
    });
  });

  it('should handle note broadcast cron and trigger broadcast and sync', async () => {
    const mockEvent = {
      cron: DAILY_CRON,
      scheduledTime: Date.now(),
    } as ScheduledEvent;

    await worker.scheduled(mockEvent, mockEnv, mockCtx);

    // Should call waitUntil once: renewal-then-notify (note broadcast removed)
    expect(waitUntilSpy).toHaveBeenCalledTimes(1);

    const pending = collectWaitUntilPromises();
    await Promise.allSettled(pending);
  });

  it('should log scheduled sync start when cron triggers', async () => {
    const mockEvent = {
      cron: DAILY_CRON,
      scheduledTime: Date.now(),
    } as ScheduledEvent;

    await worker.scheduled(mockEvent, mockEnv, mockCtx);

    const pending = collectWaitUntilPromises();
    await Promise.allSettled(pending);

    expect(consoleLogSpy).toHaveBeenCalledWith(
      expect.stringContaining('[ScheduledSync] Starting scheduled sync'),
    );
  });

  it('should send a Telegram alert when scheduled sync fails', async () => {
    const error = new Error('boom');
    vi.mocked(syncBooksCore).mockRejectedValueOnce(error);

    const mockFetch = vi
      .fn()
      .mockResolvedValue(new Response('ok', { status: 200 }));
    globalThis.fetch = mockFetch as typeof fetch;

    const mockEvent = {
      cron: DAILY_CRON,
      scheduledTime: Date.now(),
    } as ScheduledEvent;

    await worker.scheduled(mockEvent, mockEnv, mockCtx);

    const pending = collectWaitUntilPromises();
    await Promise.allSettled(pending);

    expect(mockFetch).toHaveBeenCalled();
    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringContaining('sendMessage'),
      expect.objectContaining({
        body: expect.stringContaining('Library sync failed'),
      }),
    );
  });

  it('should log a scheduled sync summary when completed', async () => {
    consoleLogSpy.mockClear();
    const mockEvent = {
      cron: DAILY_CRON,
      scheduledTime: Date.now(),
    } as ScheduledEvent;

    await worker.scheduled(mockEvent, mockEnv, mockCtx);

    const pending = collectWaitUntilPromises();
    await Promise.allSettled(pending);

    expect(consoleLogSpy).toHaveBeenCalledWith(
      expect.stringMatching(
        /\[ScheduledSync\] Summary total=\d+ added=\d+ updated=\d+ unchanged=\d+ returned=\d+/,
      ),
    );
  });

  it('should log warning for unknown cron and skip renewal workflow', async () => {
    const unknownCron = '0 5 * * *';
    const mockEvent = {
      cron: unknownCron,
      scheduledTime: Date.now(),
    } as ScheduledEvent;

    await worker.scheduled(mockEvent, mockEnv, mockCtx);

    expect(consoleWarnSpy).toHaveBeenCalledWith(
      `[BookFlow] Unknown cron '${unknownCron}', skipping renewal workflow`,
    );
    expect(mockCtx.waitUntil).not.toHaveBeenCalled();
  });

  it('should not trigger renewal workflow for unknown cron', async () => {
    const oldRenewalCron = '0 10 * * *'; // Old removed renewal cron
    const mockEvent = {
      cron: oldRenewalCron,
      scheduledTime: Date.now(),
    } as ScheduledEvent;

    await worker.scheduled(mockEvent, mockEnv, mockCtx);

    expect(consoleWarnSpy).toHaveBeenCalledWith(
      `[BookFlow] Unknown cron '${oldRenewalCron}', skipping renewal workflow`,
    );
    expect(mockCtx.waitUntil).not.toHaveBeenCalled();
  });

  describe('due-soon broadcast outcome', () => {
    const dueBook = {
      title: 'Due book',
      due_date: '2099-01-01',
      renew_count: 0,
    };

    // Runs the cron and returns the [status, detail] recorded for the phase.
    const runDueSoon = async (
      books: unknown[],
      telegram: () => Response,
      env: Partial<Env> = {},
    ) => {
      const recorded: unknown[][] = [];
      const DB = {
        prepare: (sql: string) => {
          const statement = {
            bind: (...args: unknown[]) => {
              if (sql.includes('INSERT INTO cron_runs')) recorded.push(args);
              return statement;
            },
            run: async () => ({ success: true }),
            all: async () => ({
              results: sql.includes('due_date') ? books : [],
            }),
            first: async () => null,
          };
          return statement;
        },
      } as unknown as D1Database;
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async (input) =>
          String(input).startsWith('https://api.telegram.org/')
            ? telegram()
            : new Response('{}', { status: 500 }),
        );

      try {
        await worker.scheduled(
          { cron: DAILY_CRON, scheduledTime: Date.now() } as ScheduledEvent,
          { ...mockEnv, DB, ...env },
          mockCtx,
        );
        await Promise.all(collectWaitUntilPromises());
      } finally {
        fetchSpy.mockRestore();
      }

      const row = recorded.find(([phase]) => phase === 'due_soon_broadcast');
      return [row?.[1], row?.[5]];
    };

    const accepted = () => Response.json({ result: { message_id: 1 } });

    it.each([
      [
        'a rejected message',
        () =>
          Response.json(
            { ok: false, description: 'Bad Request: chat not found' },
            { status: 400 },
          ),
        /400.*chat not found/,
      ],
      [
        'a response without a message id',
        () => Response.json({ ok: true }),
        /missing result\.message_id/,
      ],
      [
        'a response that is not JSON',
        () => new Response('<html>'),
        /missing result\.message_id/,
      ],
    ])('records %s as a failure', async (_name, telegram, detail) => {
      expect(await runDueSoon([dueBook], telegram)).toEqual([
        'failure',
        expect.stringMatching(detail),
      ]);
    });

    it('records a sent message as a success', async () => {
      expect(await runDueSoon([dueBook], accepted)).toEqual([
        'success',
        'sent due-soon message',
      ]);
    });

    it('records no due books and missing credentials as different skips', async () => {
      expect(await runDueSoon([], accepted)).toEqual([
        'skipped',
        'no due-soon books',
      ]);
      waitUntilSpy.mockClear();
      expect(
        await runDueSoon([dueBook], accepted, { TELEGRAM_BOT_TOKEN: '' }),
      ).toEqual(['skipped', 'Telegram credentials missing']);
    });
  });
});
