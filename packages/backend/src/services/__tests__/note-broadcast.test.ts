/**
 * Due-soon broadcast tests
 * (Note broadcast tests moved to note-selection.test.ts)
 */

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';
import {
  createMigratedDatabase,
  createSqliteD1,
} from '../../__tests__/helpers/sqlite-d1';
import type { BookRecord, Env } from '../../types';
import { OWNER_USER_ID } from '../../utils/constants';
import { createCronRunRepository } from '../cron-run-repository';
import { broadcastDueSoonBooks, formatDueSoonMessage } from '../note-broadcast';

describe('formatDueSoonMessage', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-01-15T14:30:00Z')); // 23:30 KST = 2025-01-15 KST
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns empty string for empty array', () => {
    expect(formatDueSoonMessage([])).toBe('');
  });

  it('formats header and book items with MarkdownV2 escaping', () => {
    const books: BookRecord[] = [
      {
        id: 1,
        charge_id: 'c1',
        isbn: '9780000000001',
        title: 'Clean Code',
        author: 'Robert C. Martin',
        publisher: null,
        cover_url: null,
        description: null,
        charge_date: '2025-01-01',
        due_date: '2025-01-17', // 2 days from today
        renew_count: 0,
        is_read: 0,
        isbn13: null,
        pub_date: null,
      },
    ];

    const msg = formatDueSoonMessage(books);

    expect(msg).toContain('📅 반납 예정 도서');
    expect(msg).toContain('─────────────');
    expect(msg).toContain('Clean Code');
    expect(msg).toContain('2025\\-01\\-17'); // hyphens escaped
    expect(msg).toContain('\\(2일 남음\\)'); // parentheses escaped
    expect(msg).toContain('연장 가능 1회');

    const sejong = formatDueSoonMessage([{ ...books[0], library: 'sejong' }]);
    expect(sejong).toContain('국립세종도서관');
    expect(sejong).toContain('Clean Code');
    expect(sejong).not.toContain('연장 가능');
  });

  it('shows 오늘 for due_date equal to today', () => {
    const books: BookRecord[] = [
      {
        id: 1,
        charge_id: 'c1',
        isbn: '9780000000001',
        title: '책',
        author: '저자',
        publisher: null,
        cover_url: null,
        description: null,
        charge_date: '2025-01-01',
        due_date: '2025-01-15', // today
        renew_count: 0,
        is_read: 0,
        isbn13: null,
        pub_date: null,
      },
    ];

    const msg = formatDueSoonMessage(books);

    expect(msg).toContain('오늘');
  });

  it('escapes special characters in book titles', () => {
    const books: BookRecord[] = [
      {
        id: 1,
        charge_id: 'c1',
        isbn: '9780000000001',
        title: 'A_B (C)',
        author: '저자',
        publisher: null,
        cover_url: null,
        description: null,
        charge_date: '2025-01-01',
        due_date: '2025-01-16',
        renew_count: 0,
        is_read: 0,
        isbn13: null,
        pub_date: null,
      },
    ];

    const msg = formatDueSoonMessage(books);

    expect(msg).toContain('A\\_B \\(C\\)');
  });

  it.each([
    { renewCount: 1, renewable: null, remaining: 0 },
    { renewCount: 0, renewable: 0, remaining: 0 },
    { renewCount: 0, renewable: 1, remaining: 1 },
    { renewCount: 0, renewable: null, remaining: 1 },
  ] as const)(
    'shows $remaining renewals for count $renewCount and eligibility $renewable',
    ({ renewCount, renewable, remaining }) => {
      const books: BookRecord[] = [
        {
          id: 1,
          charge_id: 'c1',
          isbn: '9780000000001',
          title: 'Synthetic book',
          author: '저자',
          publisher: null,
          cover_url: null,
          description: null,
          charge_date: '2025-01-01',
          due_date: '2025-01-16',
          renew_count: renewCount,
          is_renewable: renewable,
          is_read: 0,
          isbn13: null,
          pub_date: null,
        },
      ];

      const msg = formatDueSoonMessage(books);

      expect(msg).toContain(`연장 가능 ${remaining}회`);
    },
  );

  it('clamps remaining renewals at zero when stored renew count exceeds the limit', () => {
    const books: BookRecord[] = [
      {
        id: 1,
        charge_id: 'c1',
        isbn: '9780000000001',
        title: '예외 케이스',
        author: '저자',
        publisher: null,
        cover_url: null,
        description: null,
        charge_date: '2025-01-01',
        due_date: '2025-01-16',
        renew_count: 3,
        is_read: 0,
        isbn13: null,
        pub_date: null,
      },
    ];

    const msg = formatDueSoonMessage(books);

    expect(msg).toContain('연장 가능 0회');
  });

  it('includes all books in order', () => {
    const books: BookRecord[] = [
      {
        id: 1,
        charge_id: 'c1',
        isbn: '9780000000001',
        title: 'First',
        author: '저자',
        publisher: null,
        cover_url: null,
        description: null,
        charge_date: '2025-01-01',
        due_date: '2025-01-16',
        renew_count: 0,
        is_read: 0,
        isbn13: null,
        pub_date: null,
      },
      {
        id: 2,
        charge_id: 'c2',
        isbn: '9780000000002',
        title: 'Second',
        author: '저자',
        publisher: null,
        cover_url: null,
        description: null,
        charge_date: '2025-01-01',
        due_date: '2025-01-20',
        renew_count: 0,
        is_read: 0,
        isbn13: null,
        pub_date: null,
      },
    ];

    const msg = formatDueSoonMessage(books);

    const firstIdx = msg.indexOf('First');
    const secondIdx = msg.indexOf('Second');
    expect(firstIdx).toBeLessThan(secondIdx);
  });

  it('names each library and shows renewals only for KNUE', () => {
    const book: BookRecord = {
      charge_id: 'c1',
      isbn: '9780000000001',
      title: 'KNUE loan',
      author: '저자',
      publisher: null,
      cover_url: null,
      description: null,
      charge_date: '2025-01-01',
      due_date: '2025-01-16',
      renew_count: 0,
      isbn13: null,
      pub_date: null,
      library: 'knue',
    };

    const lines = formatDueSoonMessage([
      book,
      { ...book, title: 'Sejong loan', library: 'sejong' },
    ]).split('\n');

    expect(lines.slice(2)).toEqual([
      '• KNUE loan — 한국교원대학교 도서관 — 2025\\-01\\-16 \\(1일 남음\\) / 연장 가능 1회',
      '• Sejong loan — 국립세종도서관 — 2025\\-01\\-16 \\(1일 남음\\)',
    ]);
  });
});

describe('broadcastDueSoonBooks', () => {
  const linksDb = (
    results: { userId: number; chatId: number }[],
    account = (_userId: number, _library: string): unknown => ({
      state: 'connected',
      lastSyncResult: 'success',
    }),
  ) => {
    const prepare = vi.fn((sql: string) => {
      if (sql.includes('cron_runs')) {
        return {
          bind: () => ({
            all: async () => ({ results: [] }),
            run: async () => ({ success: true }),
          }),
        };
      }
      return {
        bind: (userId: number, library: string) => ({
          first: async () => account(userId, library),
        }),
        all: async () => ({ results: [...results] }),
      };
    });
    return { prepare } as unknown as D1Database;
  };

  const baseEnv = {
    TELEGRAM_BOT_TOKEN: 'token',
    TELEGRAM_CHAT_ID: 'chat',
    DB: linksDb([]),
    ASSETS: {} as Fetcher,
    KAKAO_REST_API_KEY: '',
    ENVIRONMENT: 'test',
  } as Env;

  it('sends a Telegram message for due-soon books', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({ ok: true, result: { message_id: 100 } }),
    });

    const dueSoonBook: BookRecord = {
      id: 99,
      charge_id: 'cx',
      isbn: '9780000000099',
      title: '반납 예정',
      author: '저자',
      publisher: null,
      cover_url: null,
      description: null,
      charge_date: '2025-01-01',
      due_date: '2025-01-18',
      renew_count: 0,
      is_read: 0,
      isbn13: null,
      pub_date: null,
    };
    const bookRepository = {
      findDueSoonBooks: vi.fn().mockResolvedValue([dueSoonBook]),
    };

    const outcome = await broadcastDueSoonBooks(baseEnv, {
      fetchFn: mockFetch,
      bookRepository,
    });

    expect(outcome).toBe('sent');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const callBody = JSON.parse(mockFetch.mock.calls[0][1].body as string);
    expect(callBody.text).toContain('반납 예정');
  });

  it('queries due-soon books using a five-day inclusive window', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-01-15T00:00:00Z'));

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({ ok: true, result: { message_id: 100 } }),
    });

    const bookRepository = {
      findDueSoonBooks: vi.fn().mockResolvedValue([]),
    };

    await broadcastDueSoonBooks(baseEnv, {
      fetchFn: mockFetch,
      bookRepository,
    });

    expect(bookRepository.findDueSoonBooks).toHaveBeenCalledWith(
      OWNER_USER_ID,
      '2025-01-15',
      '2025-01-20',
    );

    vi.useRealTimers();
  });

  it('reports when no books are due soon', async () => {
    const mockFetch = vi.fn();
    const bookRepository = {
      findDueSoonBooks: vi.fn().mockResolvedValue([]),
    };

    const outcome = await broadcastDueSoonBooks(baseEnv, {
      fetchFn: mockFetch,
      bookRepository,
    });

    expect(outcome).toBe('no_due_books');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('reports missing Telegram credentials', async () => {
    const envNoCreds = {
      ...baseEnv,
      TELEGRAM_BOT_TOKEN: '',
      TELEGRAM_CHAT_ID: '',
    };

    const outcome = await broadcastDueSoonBooks(envNoCreds);

    expect(outcome).toBe('missing_credentials');
  });

  it('throws when Telegram rejects the message', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      statusText: 'Internal Server Error',
      text: vi.fn().mockResolvedValue('Internal Server Error'),
      json: async () => ({}),
    });

    const dueSoonBook: BookRecord = {
      id: 99,
      charge_id: 'cx',
      isbn: '9780000000099',
      title: '반납 예정',
      author: '저자',
      publisher: null,
      cover_url: null,
      description: null,
      charge_date: '2025-01-01',
      due_date: '2025-01-18',
      renew_count: 0,
      is_read: 0,
      isbn13: null,
      pub_date: null,
    };
    const bookRepository = {
      findDueSoonBooks: vi.fn().mockResolvedValue([dueSoonBook]),
    };

    await expect(
      broadcastDueSoonBooks(baseEnv, { fetchFn: mockFetch, bookRepository }),
    ).rejects.toThrow(/^Telegram send failed: 500$/);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('throws on failure', async () => {
    const bookRepository = {
      findDueSoonBooks: vi.fn().mockRejectedValue(new Error('DB error')),
    };

    await expect(
      broadcastDueSoonBooks(baseEnv, { bookRepository }),
    ).rejects.toThrow('DB error');
  });

  describe('recipients', () => {
    const accepted = async (_url?: unknown, _init?: RequestInit) =>
      Response.json({ ok: true, result: { message_id: 1 } });

    // Each reader has one loan titled after their user id.
    const findDueSoonBooks = async (userId: number): Promise<BookRecord[]> => [
      {
        charge_id: `c${userId}`,
        isbn: '9780000000001',
        title: `loan${userId}`,
        author: '저자',
        publisher: null,
        cover_url: null,
        description: null,
        charge_date: '2025-01-01',
        due_date: '2025-01-18',
        renew_count: 0,
        isbn13: null,
        pub_date: null,
      },
    ];

    // Returns [chat_id, loan title] for every attempted message.
    const deliveries = (fetchFn: ReturnType<typeof vi.fn>) =>
      fetchFn.mock.calls.map(([, init]) => {
        const body = JSON.parse(init.body as string);
        return [body.chat_id, body.text.match(/loan\d+/)[0]];
      });

    it('does not retry or record a receipt when Telegram rejects a message with an ID', async () => {
      const db = createMigratedDatabase();
      onTestFinished(() => db.close());
      const fetchFn = vi
        .fn(accepted)
        .mockResolvedValueOnce(
          Response.json({ ok: false, result: { message_id: 1 } }),
        );

      await expect(
        broadcastDueSoonBooks(
          { ...baseEnv, DB: createSqliteD1(db) },
          { fetchFn, bookRepository: { findDueSoonBooks } },
        ),
      ).rejects.toThrow();
      expect(fetchFn).toHaveBeenCalledTimes(1);
      expect(db.prepare('SELECT * FROM cron_runs').all()).toEqual([]);
    });

    it('still attempts every reader when D1 only allows reads', async () => {
      const db = createMigratedDatabase();
      onTestFinished(() => db.close());
      db.exec(`
        INSERT INTO users (id, email) VALUES (2, 'two@example.com');
        INSERT INTO telegram_links (user_id, chat_id) VALUES (2, 20);
        PRAGMA query_only = ON;
      `);
      const fetchFn = vi.fn(accepted);
      await expect(
        broadcastDueSoonBooks(
          { ...baseEnv, DB: createSqliteD1(db) },
          { fetchFn, bookRepository: { findDueSoonBooks } },
        ),
      ).rejects.toThrow(/readonly/);
      expect(deliveries(fetchFn)).toEqual([
        ['chat', 'loan1'],
        [20, 'loan2'],
      ]);
    });

    it('does not risk duplicates when delivery history cannot be read', async () => {
      const DB = linksDb([]);
      const prepare = DB.prepare;
      DB.prepare = (sql) => {
        if (sql.includes('SELECT') && sql.includes('cron_runs'))
          throw new Error('history unavailable');
        return prepare(sql);
      };
      const fetchFn = vi.fn(accepted);
      await expect(
        broadcastDueSoonBooks(
          { ...baseEnv, DB },
          { fetchFn, bookRepository: { findDueSoonBooks } },
        ),
      ).rejects.toThrow('history unavailable');
      expect(fetchFn).not.toHaveBeenCalled();
    });

    it('retries only failed readers until the next KST day without exposing delivery history', async () => {
      const db = createMigratedDatabase();
      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date('2025-01-15T14:59:59Z'));
        db.exec(`
          INSERT INTO users (id, email) VALUES (2, 'two@example.com'), (3, 'three@example.com');
          INSERT INTO telegram_links (user_id, chat_id) VALUES (2, 20), (3, 30);
        `);
        const DB = createSqliteD1(db);
        const fetchFn = vi
          .fn(accepted)
          .mockImplementationOnce(accepted)
          .mockResolvedValueOnce(new Response(null, { status: 503 }));
        const run = () =>
          broadcastDueSoonBooks(
            { ...baseEnv, DB },
            { fetchFn, bookRepository: { findDueSoonBooks } },
          );
        const everyone = [
          ['chat', 'loan1'],
          [20, 'loan2'],
          [30, 'loan3'],
        ];

        await expect(run()).rejects.toThrow('Telegram send failed: 503');
        expect(deliveries(fetchFn)).toEqual(everyone);
        fetchFn.mockClear();
        expect(await run()).toBe('sent');
        expect(deliveries(fetchFn)).toEqual([[20, 'loan2']]);
        fetchFn.mockClear();
        expect(await run()).toBe('already_sent');
        expect(fetchFn).not.toHaveBeenCalled();

        const cron = createCronRunRepository(DB);
        expect(await cron.findRecent(10)).toEqual([]);
        expect(await cron.findLatestPerPhase()).toEqual([]);

        vi.setSystemTime(new Date('2025-01-15T15:00:00Z'));
        await run();
        expect(deliveries(fetchFn)).toEqual(everyone);
      } finally {
        vi.useRealTimers();
        db.close();
      }
    });

    it.each([
      ['disconnected', null, '연결 해제'],
      ['suspended', 'failure', '로그인 확인 필요'],
      ['connected', 'failure', '최근 동기화 실패'],
      ['connected', null, '동기화 기록 없음'],
      [
        'connected',
        'success',
        '이번 동기화 미확인 · 마지막 확인 2025\\-01\\-16',
      ],
      ['suspended', 'success', '로그인 확인 필요 · 마지막 확인 2025\\-01\\-16'],
    ])(
      'marks only the stale library for one reader (%s, %s)',
      async (state, lastSyncResult, reason) => {
        const DB = linksDb([{ userId: 2, chatId: 20 }], (id, library) =>
          id === OWNER_USER_ID && library === 'sejong'
            ? {
                state,
                lastSyncResult,
                lastSyncAt: lastSyncResult ? '2025-01-15T16:00:00Z' : null,
              }
            : {
                state: 'connected',
                lastSyncResult: 'success',
                lastSyncAt: '2025-01-16T03:00:01Z',
              },
        );
        const fetchFn = vi.fn(accepted);
        const booksFor = async (id: number): Promise<BookRecord[]> => {
          const [book] = await findDueSoonBooks(id);
          return [book, { ...book, library: 'sejong', title: 'A_B' }];
        };
        await broadcastDueSoonBooks(
          { ...baseEnv, DB },
          {
            fetchFn,
            syncStartedAt: Date.parse('2025-01-16T03:00:00Z'),
            bookRepository: { findDueSoonBooks: booksFor },
          },
        );
        const messages = fetchFn.mock.calls.map((call) =>
          JSON.parse(call[1]?.body as string),
        );
        expect(messages.map((m) => m.chat_id)).toEqual(['chat', 20]);
        expect(messages[0].parse_mode).toBe('MarkdownV2');
        expect(messages[0].text).toBe(
          formatDueSoonMessage(await booksFor(1)) +
            `\n\n⚠️ 국립세종도서관 · ${reason}\n대출 정보가 달라졌을 수 있어요\\. 도서관에서 확인해 주세요\\.`,
        );
        expect(messages[1].text).toBe(formatDueSoonMessage(await booksFor(2)));
      },
    );

    it('fits a single oversized title without dropping the due date or warning', async () => {
      const [book] = await findDueSoonBooks(1);
      const loan = { ...book, title: 'A_'.repeat(2500) };
      const fetchFn = vi.fn(accepted);
      await broadcastDueSoonBooks(
        { ...baseEnv, DB: linksDb([], () => null) },
        { fetchFn, bookRepository: { findDueSoonBooks: async () => [loan] } },
      );

      expect(fetchFn).toHaveBeenCalledTimes(1);
      const { text } = JSON.parse(String(fetchFn.mock.calls[0][1]?.body));
      const plain = text.replace(/\\(.)/g, '$1');
      expect(Array.from(plain).length).toBeLessThanOrEqual(4096);
      expect(plain).toContain('A_A_');
      expect(plain).toContain(book.due_date);
      expect(plain).toContain('연결 해제');
    });

    it.each([
      { rejectFirst: false, mixed: false },
      { rejectFirst: true, mixed: false },
      { rejectFirst: false, mixed: true },
    ])(
      'attempts each digest part in order with its warnings (first part rejected: $rejectFirst, mixed libraries: $mixed)',
      async ({ rejectFirst, mixed }) => {
        const [book] = await findDueSoonBooks(1);
        const loans = Array.from(
          { length: 30 },
          (_, index): BookRecord => ({
            ...book,
            library: mixed && index % 2 === 1 ? 'sejong' : 'knue',
            charge_id: String(index),
            title: `Volume ${index + 1}: A comparative study of teaching and learning in elementary and secondary schools across the Asia-Pacific region`,
          }),
        );
        const db = createMigratedDatabase();
        onTestFinished(() => db.close());
        const DB = createSqliteD1(db);
        const parts: string[] = [];
        const fetchFn = vi.fn(async (_url: unknown, init?: RequestInit) => {
          const { text } = JSON.parse(String(init?.body));
          if (text.replace(/\\(.)/g, '$1').length > 4096)
            return new Response(null, { status: 400 });
          parts.push(text);
          if (rejectFirst && parts.length === 1)
            return new Response(null, { status: 503 });
          return accepted();
        });

        const run = () =>
          broadcastDueSoonBooks(
            { ...baseEnv, DB },
            {
              fetchFn,
              bookRepository: { findDueSoonBooks: async () => loans },
            },
          );
        if (rejectFirst)
          await expect(run()).rejects.toThrow('Telegram send failed: 503');
        else expect(await run()).toBe('sent');
        expect(parts.length).toBeGreaterThan(1);
        for (const text of parts) {
          expect(text.startsWith('📅 반납 예정 도서')).toBe(true);
          expect(text).toContain('한국교원대학교 도서관 · 연결 해제');
          if (mixed) expect(text).toContain('국립세종도서관 · 연결 해제');
        }
        expect(
          parts.flatMap((text) =>
            text.split('\n').filter((line) => line.startsWith('• ')),
          ),
        ).toEqual(formatDueSoonMessage(loans).split('\n').slice(2));
        if (rejectFirst) {
          const rejected = parts[0];
          const attempts = parts.length;
          expect(await run()).toBe('sent');
          expect(parts.slice(attempts)).toContain(rejected);
        }
      },
    );

    it('sends stored loans before reporting an account lookup failure', async () => {
      const DB = linksDb([], () => {
        throw new Error('status unavailable');
      });
      const fetchFn = vi.fn(accepted);
      await expect(
        broadcastDueSoonBooks(
          { ...baseEnv, DB },
          { fetchFn, bookRepository: { findDueSoonBooks } },
        ),
      ).rejects.toThrow('status unavailable');
      expect(deliveries(fetchFn)).toEqual([['chat', 'loan1']]);
      expect(
        JSON.parse(fetchFn.mock.calls[0][1]?.body as string).text,
      ).toContain('⚠️ 한국교원대학교 도서관 · 연결 상태 확인 불가');
    });

    it.each(['', '20'])(
      'keeps a member chat private when the legacy value is "%s"',
      async (legacy) => {
        const DB = linksDb([{ userId: 2, chatId: 20 }]);
        const fetchFn = vi.fn(accepted);
        const outcome = await broadcastDueSoonBooks(
          { ...baseEnv, DB, TELEGRAM_CHAT_ID: legacy },
          { fetchFn, bookRepository: { findDueSoonBooks } },
        );
        expect(outcome).toBe('sent');
        expect(deliveries(fetchFn)).toEqual([[20, 'loan2']]);
        const reads = vi
          .mocked(DB.prepare)
          .mock.calls.map(([sql]) => sql)
          .filter((sql) => !sql.includes('cron_runs'));
        expect(reads).toEqual([
          expect.stringContaining('FROM telegram_links'),
          expect.stringContaining('FROM library_accounts'),
        ]);
      },
    );

    it('skips when nobody is linked and the legacy chat is unset', async () => {
      const fetchFn = vi.fn(accepted);

      const outcome = await broadcastDueSoonBooks(
        { ...baseEnv, TELEGRAM_CHAT_ID: '' },
        { fetchFn, bookRepository: { findDueSoonBooks } },
      );

      expect(outcome).toBe('missing_credentials');
      expect(fetchFn).not.toHaveBeenCalled();
    });

    it('aborts a stalled send and gives the next reader a fresh timeout', async () => {
      const timeout = vi.spyOn(AbortSignal, 'timeout');
      const first = new AbortController();
      timeout.mockReturnValueOnce(first.signal);
      const fetchFn = vi.fn(
        async (
          _url: unknown,
          init?: { signal?: { aborted: boolean } | null },
        ) => {
          if (init?.signal !== first.signal) return accepted();
          return new Promise<Response>((_resolve, reject) => {
            first.signal.addEventListener('abort', () =>
              reject(new Error('timed out')),
            );
            first.abort();
          });
        },
      );

      try {
        await expect(
          broadcastDueSoonBooks(
            { ...baseEnv, DB: linksDb([{ userId: 2, chatId: 20 }]) },
            { fetchFn, bookRepository: { findDueSoonBooks } },
          ),
        ).rejects.toThrow('timed out');
        expect(timeout).toHaveBeenCalledWith(5000);
        expect(deliveries(fetchFn)).toEqual([
          ['chat', 'loan1'],
          [20, 'loan2'],
        ]);
        expect(fetchFn.mock.calls[1][1]?.signal?.aborted).toBe(false);
      } finally {
        timeout.mockRestore();
      }
    });

    it('tries every reader and throws the first failure', async () => {
      const fetchFn = vi
        .fn(accepted)
        .mockResolvedValueOnce(new Response(null, { status: 403 }));
      const bookRepository = {
        findDueSoonBooks: async (userId: number) => {
          if (userId === OWNER_USER_ID) throw new Error('lookup failed');
          return findDueSoonBooks(userId);
        },
      };

      await expect(
        broadcastDueSoonBooks(
          {
            ...baseEnv,
            DB: linksDb([
              { userId: OWNER_USER_ID, chatId: 11 },
              { userId: 2, chatId: 20 },
              { userId: 3, chatId: 30 },
            ]),
          },
          { fetchFn, bookRepository },
        ),
      ).rejects.toThrow('lookup failed');
      expect(deliveries(fetchFn)).toEqual([
        [20, 'loan2'],
        [30, 'loan3'],
      ]);
    });

    it('does not fall back to the legacy chat when the link lookup fails', async () => {
      const fetchFn = vi.fn(accepted);
      const DB = {
        prepare: () => ({
          all: async () => {
            throw new Error('links failed');
          },
        }),
      } as unknown as D1Database;

      await expect(
        broadcastDueSoonBooks(
          { ...baseEnv, DB },
          { fetchFn, bookRepository: { findDueSoonBooks } },
        ),
      ).rejects.toThrow('links failed');
      expect(fetchFn).not.toHaveBeenCalled();
    });
  });
});
