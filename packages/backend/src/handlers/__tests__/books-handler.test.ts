import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createMigratedDatabase,
  createSqliteD1,
} from '../../__tests__/helpers/sqlite-d1';
import {
  buildBookShelfView,
  deriveBookViewModel,
  sortBooks,
} from '../../services/book-shelf';
import type { BookRecord, Env } from '../../types';
import {
  handleBooksApi,
  handleGetBook,
  handleUpdateReadStatus,
} from '../books-handler';

// Trace: spec_id: SPEC-frontend-001, task_id: TASK-019

describe('deriveBookViewModel', () => {
  const base: BookRecord = {
    id: 1,
    charge_id: '1',
    isbn: '9781234567890',
    isbn13: null,
    title: 'Sample Book',
    author: 'Author A',
    publisher: null,
    cover_url: null,
    description: null,
    pub_date: null,
    charge_date: '2025-11-20',
    due_date: '2025-11-25',
    renew_count: 1,
    is_read: 0,
  };

  it.each([
    [0, false],
    [1, true],
    [null, null],
  ] as const)('maps stored renewal availability %s', (stored, expected) => {
    expect(
      deriveBookViewModel({ ...base, is_renewable: stored }).isRenewable,
    ).toBe(expected);
  });

  it.each([
    { discharge: '2025-11-22', daysLeft: 0, status: 'ok' },
    { discharge: null, daysLeft: 1, status: 'due_soon' },
  ])(
    'uses the KST due day with discharge date $discharge',
    ({ discharge, daysLeft, status }) => {
      const view = deriveBookViewModel(
        {
          ...base,
          due_date: '2025-11-24T15:00:00Z',
          discharge_date: discharge,
        },
        0,
        new Date('2025-11-23T15:00:00Z'),
      );

      expect(view.dueDate).toBe('2025-11-25');
      expect(view.daysLeft).toBe(daysLeft);
      expect(view.dueStatus).toBe(status);
    },
  );

  it.each(['9781234567890', ''])(
    'keeps the latest loan and count per library for a shared charge ID and ISBN "%s"',
    async (isbn) => {
      const record = { ...base, isbn };
      const items = await buildBookShelfView(
        1,
        [
          {
            ...record,
            id: 1,
            library: 'knue',
            charge_id: 'old',
            charge_date: '2025-11-01',
          },
          { ...record, id: 2, library: 'knue' },
          { ...record, id: 3, library: 'sejong' },
        ],
        { countNotesForBookIds: async () => new Map([[3, 1]]) },
      );
      expect(items).toMatchObject([
        { dbId: 2, library: 'knue', loanOrdinal: 2, noteCount: 0 },
        { dbId: 3, library: 'sejong', loanOrdinal: 1, noteCount: 1 },
      ]);
    },
  );

  describe('Sejong copy grouping', () => {
    const sejongLoan = (
      id: number,
      chargeDate: string,
      volume: string,
      callNumber: string,
      overrides: Partial<BookRecord> = {},
    ): BookRecord => ({
      ...base,
      id,
      library: 'sejong',
      isbn: '',
      charge_id: `SH1_KMO100000001:${chargeDate}:${JSON.stringify([volume, callNumber])}`,
      charge_date: chargeDate,
      ...overrides,
    });
    const shelf = (records: BookRecord[]) =>
      buildBookShelfView(1, records, {
        countNotesForBookIds: async () => new Map(),
      });

    it.each([
      { difference: 'volume', second: ['2', 'F1'], isbn: '' },
      { difference: 'volume', second: ['2', 'F1'], isbn: base.isbn },
      { difference: 'call number', second: ['1', 'F1=2'], isbn: '' },
      { difference: 'call number', second: ['1', 'F1=2'], isbn: base.isbn },
    ])(
      'shows both loans and their dates when the $difference differs with ISBN "$isbn"',
      async ({ second: [volume, callNumber], isbn }) => {
        const items = await shelf([
          sejongLoan(1, '2025-11-01', '1', 'F1', {
            isbn,
            due_date: '2025-11-10',
          }),
          sejongLoan(2, '2025-11-05', volume, callNumber, {
            isbn,
            due_date: '2025-11-12',
          }),
        ]);
        expect(items).toHaveLength(2);
        expect(items).toMatchObject([
          {
            dbId: 2,
            chargeDate: '2025-11-05',
            dueDate: '2025-11-12',
            loanOrdinal: 1,
          },
          {
            dbId: 1,
            chargeDate: '2025-11-01',
            dueDate: '2025-11-10',
            loanOrdinal: 1,
          },
        ]);
      },
    );

    it.each(['', base.isbn])(
      'counts repeat loans of one copy when the later ISBN is "%s"',
      async (isbn) => {
        const items = await shelf([
          sejongLoan(1, '2025-11-01', '1', 'F1'),
          sejongLoan(2, '2025-11-15', '1', 'F1', { isbn }),
        ]);
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({
          dbId: 2,
          chargeDate: '2025-11-15',
          loanOrdinal: 2,
        });
      },
    );

    it('keeps grouping KNUE loans by ISBN whatever the charge ID holds', async () => {
      const items = await shelf([
        sejongLoan(1, '2025-11-01', '1', 'F1', {
          library: 'knue',
          isbn: base.isbn,
        }),
        sejongLoan(2, '2025-11-15', '2', 'F2', {
          library: 'knue',
          isbn: base.isbn,
        }),
      ]);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ dbId: 2, loanOrdinal: 2 });
    });
  });

  it.each([
    ['2025-11-24 14:59:59', '2025-11-25', false],
    ['2025-11-24 15:00:00', '2025-11-25', true],
    ['2025-11-26 00:00:00', '2025-11-25', true],
    ['2025-11-24 15:00:00', '2025-11-26', false],
  ] as const)(
    'checks KST import time %s and due date %s for a Sejong return',
    (created_at, due_date, expected) => {
      const record = {
        ...base,
        created_at,
        due_date,
        discharge_date: '2025-11-25',
      };
      expect(
        deriveBookViewModel({ ...record, library: 'sejong' }).showReturnDate ??
          false,
      ).toBe(expected);
      expect(deriveBookViewModel(record).showReturnDate).toBeUndefined();
    },
  );

  it('flags overdue when due date is in the past (KST aware)', () => {
    const view = deriveBookViewModel(base, 0, new Date('2025-11-27T00:00:00Z'));
    expect(view.dueStatus).toBe('overdue');
    expect(view.daysLeft).toBeLessThan(0);
  });

  it('flags due_soon when due date is within 3 days', () => {
    const view = deriveBookViewModel(base, 0, new Date('2025-11-23T00:00:00Z'));
    expect(view.dueStatus).toBe('due_soon');
    expect(view.daysLeft).toBe(2);
  });

  it('flags ok when due date is beyond 3 days', () => {
    const view = deriveBookViewModel(base, 0, new Date('2025-11-21T00:00:00Z'));
    expect(view.dueStatus).toBe('ok');
    expect(view.daysLeft).toBeGreaterThan(3);
  });

  it('sets noteState to in_progress when noteCount > 0', () => {
    const view = deriveBookViewModel(base, 5, new Date('2025-11-21T00:00:00Z'));
    expect(view.noteCount).toBe(5);
    expect(view.noteState).toBe('in_progress');
  });

  it('maps abandoned when is_read is 2', () => {
    const view = deriveBookViewModel({ ...base, is_read: 2 }, 0);
    expect(view.readStatus).toBe('abandoned');
  });

  it('includes dbId from record', () => {
    const view = deriveBookViewModel(base, 0);
    expect(view.dbId).toBe(1);
  });

  it('marks loanState as returned and daysLeft zero when discharge_date exists', () => {
    const returned: BookRecord = {
      ...base,
      discharge_date: '2025-11-22 00:00:00',
      due_date: '2025-11-25 00:00:00',
    };

    const view = deriveBookViewModel(
      returned,
      0,
      new Date('2025-11-24T00:00:00Z'),
    );

    expect(view.loanState).toBe('returned');
    expect(view.daysLeft).toBe(0);
    expect(view.dueStatus).toBe('ok');
    expect(view.dischargeDate).toBe('2025-11-22 00:00:00');
  });
});

describe('sortBooks', () => {
  const records: BookRecord[] = [
    {
      charge_id: '1',
      isbn: 'a',
      isbn13: null,
      title: 'Older',
      author: 'A',
      publisher: null,
      cover_url: null,
      description: null,
      pub_date: null,
      charge_date: '2025-10-01',
      due_date: '2025-10-10',
      renew_count: 0,
      is_read: 0,
    },
    {
      charge_id: '2',
      isbn: 'b',
      isbn13: null,
      title: 'Newer',
      author: 'B',
      publisher: null,
      cover_url: null,
      description: null,
      pub_date: null,
      charge_date: '2025-11-01',
      due_date: '2025-11-10',
      renew_count: 1,
      is_read: 0,
    },
  ];

  it('sorts by charge_date descending', () => {
    const sorted = sortBooks(records);
    expect(sorted[0].charge_date).toBe('2025-11-01');
    expect(sorted[1].charge_date).toBe('2025-10-01');
  });
});

const USER_ID = 7;

describe('handleBooksApi', () => {
  const createEnv = (): Env => ({
    DB: null as unknown as D1Database,
    ASSETS: { fetch: async () => new Response('') } as unknown as Fetcher,
    KAKAO_REST_API_KEY: '',
    TELEGRAM_BOT_TOKEN: '',
    TELEGRAM_CHAT_ID: '',
    ENVIRONMENT: 'test',
  });

  let env: Env;

  beforeEach(() => {
    env = createEnv();
  });

  it('returns sorted items with derived fields', async () => {
    const fakeBookRepo = {
      findAll: async () =>
        [
          {
            id: 2,
            charge_id: '2',
            isbn: 'b',
            isbn13: null,
            title: 'Newer',
            author: 'B',
            publisher: null,
            cover_url: null,
            description: null,
            pub_date: null,
            charge_date: '2025-11-02',
            due_date: '2025-11-12',
            renew_count: 0,
            is_read: 0,
          },
          {
            id: 1,
            charge_id: '1',
            isbn: 'a',
            isbn13: null,
            title: 'Older',
            author: 'A',
            publisher: null,
            cover_url: null,
            description: null,
            pub_date: null,
            charge_date: '2025-10-01',
            due_date: '2025-10-10',
            renew_count: 1,
            is_read: 0,
          },
        ] satisfies BookRecord[],
      updateReadStatus: async () => true,
    } as const;

    const fakeNoteRepo = {
      countNotesForBookIds: async () => new Map<number, number>(),
    } as const;

    const response = await handleBooksApi(
      env,
      USER_ID,
      fakeBookRepo,
      fakeNoteRepo,
    );
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = (await response.json()) as {
      items: Record<string, unknown>[];
    };
    const first = body.items[0];

    expect(first.id).toBe('2');
    expect(first.dbId).toBe(2);
    expect(first).toHaveProperty('dueStatus');
    expect(first).toHaveProperty('daysLeft');
    expect(first).toHaveProperty('noteCount', 0);
    expect(first).toHaveProperty('noteState', 'not_started');
  });

  it('returns noteCount from note repository', async () => {
    const fakeBookRepo = {
      findAll: async () =>
        [
          {
            id: 1,
            charge_id: '1',
            isbn: 'a',
            isbn13: null,
            title: 'Book',
            author: 'A',
            publisher: null,
            cover_url: null,
            description: null,
            pub_date: null,
            charge_date: '2025-11-02',
            due_date: '2025-11-12',
            renew_count: 0,
            is_read: 0,
          },
        ] satisfies BookRecord[],
      updateReadStatus: async () => true,
    } as const;

    const fakeNoteRepo = {
      countNotesForBookIds: async () => new Map<number, number>([[1, 3]]),
    } as const;

    const response = await handleBooksApi(
      env,
      USER_ID,
      fakeBookRepo,
      fakeNoteRepo,
    );
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = (await response.json()) as {
      items: Record<string, unknown>[];
    };
    const first = body.items[0];

    expect(first.noteCount).toBe(3);
    expect(first.noteState).toBe('in_progress');
  });

  it('counts only previous loans in the same shelf group on direct detail links', async () => {
    const db = createMigratedDatabase();
    try {
      db.exec(`
        INSERT INTO users (id, email) VALUES (7, 'reader@example.com');
        INSERT INTO books (id, user_id, source, library, charge_id, title, isbn, charge_date, due_date, is_renewable)
        VALUES
          (1, 1, 'library', 'knue', '1', 'Book', '123', '2025-10-01', '2025-10-12', NULL),
          (2, 7, 'manual', 'knue', '2', 'Book', '123', '2025-10-01', '2025-10-12', NULL),
          (3, 7, 'library', 'sejong', '3', 'Book', '123', '2025-10-01', '2025-10-12', NULL),
          (4, 7, 'library', 'knue', '4', 'Book', '456', '2025-10-01', '2025-10-12', NULL),
          (5, 7, 'library', 'knue', '5', 'Book', '1-23', '2025-10-01', '2025-10-12', NULL),
          (6, 7, 'library', 'knue', '6', 'Book', '123', '2025-11-01', '2025-11-12', 0),
          (7, 7, 'library', 'knue', '7', 'Book', '123', '2025-11-01', '2025-11-12', 1);
      `);
      const testEnv = { ...env, DB: createSqliteD1(db) };
      const previous = await handleGetBook(testEnv, USER_ID, 6);
      expect(await previous.json()).toMatchObject({
        book: { loanOrdinal: 2, isRenewable: false },
      });
      const latest = await handleGetBook(testEnv, USER_ID, 7);
      expect(await latest.json()).toMatchObject({
        book: { loanOrdinal: 3, isRenewable: true },
      });
    } finally {
      db.close();
    }
  });

  it('returns cache headers for single book endpoint', async () => {
    const fakeBookRepo = {
      findById: async () =>
        ({
          id: 1,
          charge_id: '1',
          isbn: 'a',
          isbn13: null,
          title: 'Book',
          author: 'A',
          publisher: null,
          cover_url: null,
          description: null,
          pub_date: null,
          charge_date: '2025-11-02',
          due_date: '2025-11-12',
          renew_count: 0,
          is_read: 0,
        }) satisfies BookRecord,
      findLoanHistory: async () => [],
    } as const;

    const fakeNoteRepo = {
      findByBookId: async () => [],
    } as const;

    const response = await handleGetBook(
      env,
      USER_ID,
      1,
      fakeBookRepo,
      fakeNoteRepo,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });

  it('deduplicates repeated loans by ISBN and returns loanOrdinal', async () => {
    const fakeBookRepo = {
      findAll: async () =>
        [
          {
            id: 100,
            charge_id: 'charge-100',
            isbn: '978-1-4028-9462-6',
            isbn13: null,
            title: 'Clean Code',
            author: 'Robert C. Martin',
            publisher: null,
            cover_url: null,
            description: null,
            pub_date: null,
            charge_date: '2025-01-02',
            due_date: '2025-01-12',
            renew_count: 0,
            is_read: 0,
          },
          {
            id: 200,
            charge_id: 'charge-200',
            isbn: '9781402894626',
            isbn13: null,
            title: 'Clean Code',
            author: 'Robert C. Martin',
            publisher: null,
            cover_url: null,
            description: null,
            pub_date: null,
            charge_date: '2025-02-02',
            due_date: '2025-02-12',
            renew_count: 0,
            is_read: 0,
          },
          {
            id: 300,
            charge_id: 'charge-300',
            isbn: '9780321146533',
            isbn13: null,
            title: 'Refactoring',
            author: 'Martin Fowler',
            publisher: null,
            cover_url: null,
            description: null,
            pub_date: null,
            charge_date: '2025-03-02',
            due_date: '2025-03-12',
            renew_count: 0,
            is_read: 0,
          },
        ] satisfies BookRecord[],
      updateReadStatus: async () => true,
    } as const;

    const countNotesForBookIds = vi.fn(async () => new Map<number, number>());
    const fakeNoteRepo = {
      countNotesForBookIds,
    } as const;

    const response = await handleBooksApi(
      env,
      USER_ID,
      fakeBookRepo,
      fakeNoteRepo,
    );
    const body = (await response.json()) as {
      items: Array<{ title: string; dbId: number; loanOrdinal: number }>;
    };

    expect(body.items).toHaveLength(2);
    expect(countNotesForBookIds).toHaveBeenCalledWith(USER_ID, [300, 200]);

    const cleanCode = body.items.find((item) => item.title === 'Clean Code');
    expect(cleanCode).toEqual(
      expect.objectContaining({
        dbId: 200,
        loanOrdinal: 2,
      }),
    );
  });

  it('deduplicates by normalized title and author when ISBN is missing', async () => {
    const fakeBookRepo = {
      findAll: async () =>
        [
          {
            id: 11,
            charge_id: 'charge-11',
            isbn: '',
            isbn13: null,
            title: '  Deep   Work  ',
            author: 'Cal   Newport',
            publisher: null,
            cover_url: null,
            description: null,
            pub_date: null,
            charge_date: '2025-01-01',
            due_date: '2025-01-10',
            renew_count: 0,
            is_read: 0,
          },
          {
            id: 12,
            charge_id: 'charge-12',
            isbn: '',
            isbn13: null,
            title: 'deep work',
            author: '  cal newport ',
            publisher: null,
            cover_url: null,
            description: null,
            pub_date: null,
            charge_date: '2025-01-05',
            due_date: '2025-01-14',
            renew_count: 0,
            is_read: 0,
          },
        ] satisfies BookRecord[],
      updateReadStatus: async () => true,
    } as const;

    const fakeNoteRepo = {
      countNotesForBookIds: async () => new Map<number, number>(),
    } as const;

    const response = await handleBooksApi(
      env,
      USER_ID,
      fakeBookRepo,
      fakeNoteRepo,
    );
    const body = (await response.json()) as {
      items: Array<{ dbId: number; loanOrdinal: number }>;
    };

    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toEqual(
      expect.objectContaining({
        dbId: 12,
        loanOrdinal: 2,
      }),
    );
  });

  it('does not deduplicate when ISBN differs even if title and author are same', async () => {
    const fakeBookRepo = {
      findAll: async () =>
        [
          {
            id: 21,
            charge_id: 'charge-21',
            isbn: '9780000000001',
            isbn13: null,
            title: 'Same Title',
            author: 'Same Author',
            publisher: null,
            cover_url: null,
            description: null,
            pub_date: null,
            charge_date: '2025-01-01',
            due_date: '2025-01-10',
            renew_count: 0,
            is_read: 0,
          },
          {
            id: 22,
            charge_id: 'charge-22',
            isbn: '9780000000002',
            isbn13: null,
            title: 'Same Title',
            author: 'Same Author',
            publisher: null,
            cover_url: null,
            description: null,
            pub_date: null,
            charge_date: '2025-01-05',
            due_date: '2025-01-14',
            renew_count: 0,
            is_read: 0,
          },
        ] satisfies BookRecord[],
      updateReadStatus: async () => true,
    } as const;

    const fakeNoteRepo = {
      countNotesForBookIds: async () => new Map<number, number>(),
    } as const;

    const response = await handleBooksApi(
      env,
      USER_ID,
      fakeBookRepo,
      fakeNoteRepo,
    );
    const body = (await response.json()) as {
      items: Array<{ isbn13: string | null; loanOrdinal: number }>;
    };

    expect(body.items).toHaveLength(2);
    expect(body.items.every((item) => item.loanOrdinal === 1)).toBe(true);
  });

  it('selects stable representative by id when charge_date ties', async () => {
    const fakeBookRepo = {
      findAll: async () =>
        [
          {
            id: 31,
            charge_id: 'charge-31',
            isbn: '9781234567890',
            isbn13: null,
            title: 'Stable Book',
            author: 'Author',
            publisher: null,
            cover_url: null,
            description: null,
            pub_date: null,
            charge_date: '2025-02-01',
            due_date: '2025-02-10',
            renew_count: 0,
            is_read: 0,
          },
          {
            id: 32,
            charge_id: 'charge-32',
            isbn: '9781234567890',
            isbn13: null,
            title: 'Stable Book',
            author: 'Author',
            publisher: null,
            cover_url: null,
            description: null,
            pub_date: null,
            charge_date: '2025-02-01',
            due_date: '2025-02-11',
            renew_count: 0,
            is_read: 0,
          },
        ] satisfies BookRecord[],
      updateReadStatus: async () => true,
    } as const;

    const fakeNoteRepo = {
      countNotesForBookIds: async () => new Map<number, number>(),
    } as const;

    const response = await handleBooksApi(
      env,
      USER_ID,
      fakeBookRepo,
      fakeNoteRepo,
    );
    const body = (await response.json()) as {
      items: Array<{ dbId: number; loanOrdinal: number }>;
    };

    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toEqual(
      expect.objectContaining({
        dbId: 32,
        loanOrdinal: 2,
      }),
    );
  });
});

describe('book routes are scoped per user', () => {
  const env = {
    DB: null as unknown as D1Database,
    ASSETS: {} as Fetcher,
    KAKAO_REST_API_KEY: '',
    TELEGRAM_BOT_TOKEN: '',
    TELEGRAM_CHAT_ID: '',
    ENVIRONMENT: 'test',
  } as Env;

  it('lists and counts notes for the caller only', async () => {
    const findAll = vi.fn(async () => [] as BookRecord[]);
    const countNotesForBookIds = vi.fn(async () => new Map<number, number>());

    await handleBooksApi(
      env,
      USER_ID,
      { findAll, updateReadStatus: async () => true },
      { countNotesForBookIds },
    );

    expect(findAll).toHaveBeenCalledWith(USER_ID);
    expect(countNotesForBookIds).toHaveBeenCalledWith(USER_ID, []);
  });

  it('returns 404 for a book the caller does not own', async () => {
    const findById = vi.fn(async () => null);
    const findByBookId = vi.fn(async () => []);

    const response = await handleGetBook(
      env,
      USER_ID,
      42,
      { findById, findLoanHistory: async () => [] },
      { findByBookId },
    );

    expect(response.status).toBe(404);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(findById).toHaveBeenCalledWith(USER_ID, 42);
    expect(findByBookId).not.toHaveBeenCalled();
  });

  it.each(['{', 'null', '{}', '{"readStatus":"unknown"}'])(
    'rejects invalid read status body %s before writing',
    async (body) => {
      const updateReadStatus = vi.fn(async () => true);
      const request = new Request('http://localhost/api/books/42/read-status', {
        method: 'PATCH',
        body,
      });

      const response = await handleUpdateReadStatus(env, USER_ID, 42, request, {
        findAll: async () => [],
        updateReadStatus,
      });

      expect(response.status).toBe(400);
      expect(await response.text()).toBe('Invalid request body');
      expect(updateReadStatus).not.toHaveBeenCalled();
    },
  );

  it('keeps read status write failures separate from input errors', async () => {
    const request = new Request('http://localhost/api/books/42/read-status', {
      method: 'PATCH',
      body: JSON.stringify({ readStatus: 'finished' }),
    });

    const response = await handleUpdateReadStatus(env, USER_ID, 42, request, {
      findAll: async () => [],
      updateReadStatus: async () => {
        throw new Error('Write failed');
      },
    });

    expect(response.status).toBe(500);
  });

  it('returns 404 when updating the read status of a book the caller does not own', async () => {
    const updateReadStatus = vi.fn(async () => false);
    const request = new Request('http://localhost/api/books/42/read-status', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ readStatus: 'finished' }),
    });

    const response = await handleUpdateReadStatus(env, USER_ID, 42, request, {
      findAll: async () => [],
      updateReadStatus,
    });

    expect(response.status).toBe(404);
    expect(updateReadStatus).toHaveBeenCalledWith(USER_ID, 42, 'finished');
  });
});
