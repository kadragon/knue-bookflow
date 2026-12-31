/**
 * Sync handler tests
 * Trace: spec_id: SPEC-bookinfo-001, SPEC-backend-refactor-001, task_id: TASK-032, TASK-073, TASK-074, TASK-081
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { saveOwnerAccount } from '../../__tests__/helpers/owner-account';
import {
  createMigratedDatabase,
  createSqliteD1,
} from '../../__tests__/helpers/sqlite-d1';
import { createBookRepository } from '../../services';
import {
  BookRepository,
  createBookRecord,
} from '../../services/book-repository';
import type { KakaoClient } from '../../services/kakao-client';
import { LibraryApiError, LibraryClient } from '../../services/library-client';
import { createLibraryJob } from '../../services/library-job';
import {
  DuplicatePlannedLoanError,
  PlannedLoanRepository,
} from '../../services/planned-loan-repository';
import type { Charge, ChargeHistory, Env } from '../../types';
import { OWNER_USER_ID, parsePublication } from '../../utils';
import {
  handleSyncBooks,
  processCharge,
  processChargesWithPlanningCleanup,
  syncBooksCore,
  syncRequestBooksToPlannedLoans,
} from '../sync-handler';

const mockLibraryClient = {
  login: vi.fn(),
  getCharges: vi.fn(),
  getChargeHistories: vi.fn(),
  getAllAcqRequests: vi.fn(),
};
const mockKakaoClient = {
  lookupByIsbn: vi.fn(),
};
const mockBookRepository = {
  findByChargeId: vi.fn(),
  findByIsbnAndChargeDate: vi.fn(),
  findOutstandingLibraryLoans: vi.fn(),
  markLibraryLoanReturned: vi.fn(),
  saveBook: vi.fn(),
};
const mockPlannedLoanRepository = {
  findAllCatalogIds: vi.fn(),
  createFromSync: vi.fn(),
  deleteByCatalogIds: vi.fn(),
};
const mockPlannedLoanDismissalRepository = {
  findAllCatalogIds: vi.fn(),
};

vi.mock('../../services', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services')>();
  return {
    ...actual,
    createLibraryClient: () => mockLibraryClient,
    createKakaoClient: () => mockKakaoClient,
    createBookRepository: vi.fn(() => mockBookRepository),
    createPlannedLoanRepository: () => mockPlannedLoanRepository,
    createPlannedLoanDismissalRepository: () =>
      mockPlannedLoanDismissalRepository,
  };
});

const baseEnv: Env = {
  KAKAO_REST_API_KEY: 'key' as never,
  DB: createSqliteD1(createMigratedDatabase()),
  ASSETS: {} as Fetcher,
  TELEGRAM_BOT_TOKEN: 'token',
  TELEGRAM_CHAT_ID: 'chatid',
  ENVIRONMENT: 'test',
};

function syncOwnerBooks(env: Env) {
  return syncBooksCore(env, createLibraryJob(env, OWNER_USER_ID));
}

beforeEach(async () => {
  baseEnv.DB = createSqliteD1(createMigratedDatabase());
  await saveOwnerAccount(baseEnv);
  vi.clearAllMocks();
  mockLibraryClient.getChargeHistories.mockResolvedValue({
    list: [],
    totalCount: 0,
  });
  mockBookRepository.findByChargeId.mockResolvedValue(null);
  mockBookRepository.findOutstandingLibraryLoans.mockResolvedValue([]);
  mockPlannedLoanRepository.findAllCatalogIds.mockResolvedValue([]);
  mockPlannedLoanRepository.createFromSync.mockResolvedValue({});
  mockPlannedLoanDismissalRepository.findAllCatalogIds.mockResolvedValue([]);
  mockLibraryClient.getAllAcqRequests.mockResolvedValue([]);
});

describe('handleSyncBooks error classification', () => {
  it('skips a reader with no connection without using owner credentials', async () => {
    const response = await handleSyncBooks(baseEnv, 2);
    expect(response.status).toBe(409);
    expect(mockLibraryClient.login).not.toHaveBeenCalled();
  });

  it('returns AUTH_FAILED when library auth fails', async () => {
    mockLibraryClient.login.mockRejectedValueOnce(
      new LibraryApiError('Unauthorized', 401),
    );

    const response = await handleSyncBooks(baseEnv, OWNER_USER_ID);
    const body = (await response.json()) as { error: string; message: string };

    expect(response.status).toBe(401);
    expect(body.error).toBe('AUTH_FAILED');
    expect(body.message).toBe('Unauthorized');
  });

  it('returns LIBRARY_UNAVAILABLE when upstream is down', async () => {
    mockLibraryClient.login.mockRejectedValueOnce(
      new LibraryApiError('Service down', 503),
    );

    const response = await handleSyncBooks(baseEnv, OWNER_USER_ID);
    const body = (await response.json()) as { error: string; message: string };

    expect(response.status).toBe(503);
    expect(body.error).toBe('LIBRARY_UNAVAILABLE');
    expect(body.message).toBe('Service down');
  });

  it('returns LIBRARY_ERROR when library responds with 4xx', async () => {
    mockLibraryClient.login.mockRejectedValueOnce(
      new LibraryApiError('Bad request', 400),
    );

    const response = await handleSyncBooks(baseEnv, OWNER_USER_ID);
    const body = (await response.json()) as { error: string; message: string };

    expect(response.status).toBe(502);
    expect(body.error).toBe('LIBRARY_ERROR');
    expect(body.message).toBe('Bad request');
  });

  it('returns EXTERNAL_TIMEOUT for abort errors', async () => {
    mockLibraryClient.login.mockRejectedValueOnce(
      new DOMException('Aborted', 'AbortError'),
    );

    const response = await handleSyncBooks(baseEnv, OWNER_USER_ID);
    const body = (await response.json()) as { error: string; message: string };

    expect(response.status).toBe(504);
    expect(body.error).toBe('EXTERNAL_TIMEOUT');
    expect(body.message).toBe('External request timed out');
  });

  it('returns UNKNOWN for unexpected errors', async () => {
    mockLibraryClient.login.mockRejectedValueOnce(new Error('boom'));

    const response = await handleSyncBooks(baseEnv, OWNER_USER_ID);
    const body = (await response.json()) as { error: string; message: string };

    expect(response.status).toBe(500);
    expect(body.error).toBe('UNKNOWN');
    expect(body.message).toBe('Library sync failed');
  });
});

function createMockCharge(overrides: Partial<Charge> = {}): Charge {
  const defaultBiblio = {
    id: 1,
    titleStatement: 'Test Book',
    isbn: '9781234567890',
    thumbnail: null,
  };

  return {
    id: overrides.id ?? 1,
    barcode: '123456',
    biblio: overrides.biblio
      ? { ...defaultBiblio, ...overrides.biblio }
      : defaultBiblio,
    branch: {
      id: 1,
      name: 'Test Branch',
      alias: 'TB',
      libraryCode: '123',
      sortOrder: 1,
    },
    callNo: '000',
    chargeDate: overrides.chargeDate ?? '2025-01-01',
    dueDate: overrides.dueDate ?? '2025-01-15',
    overdueDays: 0,
    renewCnt: overrides.renewCnt ?? 0,
    holdCnt: 0,
    isMediaCharge: false,
    supplementNote: null,
    isRenewed: false,
    isRenewable: overrides.isRenewable ?? true,
  };
}

function createMockChargeHistory(
  overrides: Partial<ChargeHistory> = {},
): ChargeHistory {
  return {
    id: overrides.id ?? 1,
    barcode: overrides.barcode ?? '123456',
    renewCnt: overrides.renewCnt,
    biblio: overrides.biblio ?? {
      id: 1,
      titleStatement: 'Test Book',
      isbn: '9781234567890',
      thumbnail: null,
    },
    chargeDate: overrides.chargeDate ?? '2025-01-01',
    dueDate: overrides.dueDate ?? '2025-01-15',
    dischargeDate: overrides.dischargeDate ?? '2025-01-20',
    chargeType:
      overrides.chargeType ??
      ({
        id: 1,
        name: '일반대출',
      } as ChargeHistory['chargeType']),
    dischargeType:
      overrides.dischargeType ??
      ({
        id: 1,
        name: '정상반납',
        code: 'RETURN',
      } as ChargeHistory['dischargeType']),
    supplementNote: overrides.supplementNote ?? null,
  };
}

function createMockBookRepository(existing: unknown) {
  return {
    findByChargeId: vi.fn().mockResolvedValue(existing),
    saveBook: vi.fn(),
  } as unknown as BookRepository;
}

function createMockKakaoClient(result: unknown) {
  return {
    lookupByIsbn: vi.fn().mockResolvedValue(result),
  } as unknown as KakaoClient;
}

const mockKakaoResponse = {
  isbn: '9781234567890',
  isbn13: '9781234567890',
  title: 'Test Book',
  author: 'Author',
  publisher: 'Publisher',
  pubDate: '2025-01-01',
  description: 'Desc',
  coverUrl: 'https://search1.kakaocdn.net/thumb/9781234567890.jpg',
};

describe('processCharge', () => {
  it.each([
    ['newer', 0, 1, null, 'updated'],
    ['older', 1, 0, null, 'unchanged'],
    ['equal', 1, 1, null, 'unchanged'],
    ['after return', 0, 1, '2025-01-12', 'unchanged'],
  ] as const)(
    'handles a concurrent insert with a renewal snapshot (%s)',
    async (_, stored, incoming, returned, expected) => {
      const db = createMigratedDatabase();
      try {
        const repository = new BookRepository(createSqliteD1(db));
        const original = createMockCharge({ renewCnt: stored });
        const charge = createMockCharge({
          renewCnt: incoming,
          dueDate: '2025-01-22',
          isRenewable: false,
        });
        db.exec(
          "INSERT INTO users (id, email) VALUES (2, 'member@example.com')",
        );
        const otherLoan = createBookRecord(createMockCharge());
        await repository.saveBook(2, otherLoan);
        const sejong = {
          ...otherLoan,
          library: 'sejong' as const,
          title: 'Sejong Book',
        };
        await repository.saveBook(OWNER_USER_ID, sejong);
        const client = createMockKakaoClient(null);
        vi.mocked(client.lookupByIsbn).mockImplementationOnce(async () => {
          await repository.saveBook(OWNER_USER_ID, {
            ...createBookRecord(original, mockKakaoResponse),
            is_read: 1,
            discharge_date: returned,
          });
          return null;
        });

        const status = await processCharge(
          OWNER_USER_ID,
          charge,
          repository,
          client,
        );
        expect(status).toBe(expected);
        const latest = expected === 'updated' ? charge : original;
        expect(
          await repository.findByChargeId(OWNER_USER_ID, 'knue', '1'),
        ).toMatchObject({
          renew_count: latest.renewCnt,
          due_date: latest.dueDate,
          is_renewable: latest.isRenewable ? 1 : 0,
          discharge_date: returned,
          is_read: 1,
          cover_url: mockKakaoResponse.coverUrl,
        });
        expect(
          await repository.findByChargeId(OWNER_USER_ID, 'sejong', '1'),
        ).toMatchObject(sejong);
        expect(await repository.findByChargeId(2, 'knue', '1')).toMatchObject(
          otherLoan,
        );
        expect(
          await repository.findLoansDueForReturn(OWNER_USER_ID, 1),
        ).toEqual([
          { library: 'sejong', title: sejong.title, dueDate: sejong.due_date },
          ...(returned
            ? []
            : [
                {
                  library: 'knue',
                  title: mockKakaoResponse.title,
                  dueDate: latest.dueDate,
                },
              ]),
        ]);
      } finally {
        db.close();
      }
    },
  );

  it('keeps a renewal saved during cover recovery', async () => {
    const db = createMigratedDatabase();
    try {
      const repository = new BookRepository(createSqliteD1(db));
      const charge = createMockCharge();
      const renewed = createMockCharge({
        renewCnt: 1,
        dueDate: '2025-01-22',
        isRenewable: false,
      });
      await repository.saveBook(OWNER_USER_ID, createBookRecord(charge));
      const client = createMockKakaoClient(null);
      vi.mocked(client.lookupByIsbn).mockImplementationOnce(async () => {
        await processCharge(OWNER_USER_ID, renewed, repository, client);
        return mockKakaoResponse;
      });

      await processCharge(OWNER_USER_ID, charge, repository, client);
      const readLoan = () =>
        repository.findByChargeId(OWNER_USER_ID, 'knue', String(charge.id));
      expect(await readLoan()).toMatchObject({
        renew_count: 1,
        due_date: renewed.dueDate,
        is_renewable: 0,
        cover_url: mockKakaoResponse.coverUrl,
      });
      expect(await repository.findLoansDueForReturn(OWNER_USER_ID, 1)).toEqual([
        {
          library: 'knue',
          title: charge.biblio.titleStatement,
          dueDate: renewed.dueDate,
        },
      ]);

      // A later sync that has seen the renewal can still apply a correction.
      await processCharge(OWNER_USER_ID, charge, repository, client);
      expect(await readLoan()).toMatchObject({
        renew_count: 0,
        due_date: charge.dueDate,
        is_renewable: 1,
      });
    } finally {
      db.close();
    }
  });

  it.each([
    { action: 'fills missing', initial: null },
    {
      action: 'preserves existing',
      initial: {
        ...mockKakaoResponse,
        author: 'Original author',
        isbn13: '9780000000002',
        publisher: 'Original publisher',
        pubDate: '2020-01-01',
        coverUrl: '',
      },
    },
  ])('$action metadata when recovering a cover', async ({ initial }) => {
    const db = createMigratedDatabase();
    try {
      const repository = new BookRepository(createSqliteD1(db));
      const charge = createMockCharge();
      const client = createMockKakaoClient(mockKakaoResponse);
      vi.mocked(client.lookupByIsbn).mockResolvedValueOnce(initial);
      const sync = () =>
        processCharge(OWNER_USER_ID, charge, repository, client);

      expect(await sync()).toBe('added');
      expect(await sync()).toBe('updated');
      expect(await sync()).toBe('unchanged');
      expect(client.lookupByIsbn).toHaveBeenCalledTimes(2);

      const saved = await repository.findByChargeId(
        OWNER_USER_ID,
        'knue',
        String(charge.id),
      );
      const expected = initial ?? mockKakaoResponse;
      expect(saved).toMatchObject({
        author: expected.author,
        isbn13: expected.isbn13,
        publisher: expected.publisher,
        pub_date: expected.pubDate,
        cover_url: mockKakaoResponse.coverUrl,
      });
    } finally {
      db.close();
    }
  });

  it('fills missing metadata once when the lookup still has no cover', async () => {
    const db = createMigratedDatabase();
    try {
      const repository = new BookRepository(createSqliteD1(db));
      const charge = createMockCharge();
      const withoutCover = { ...mockKakaoResponse, coverUrl: '' };
      const client = createMockKakaoClient(withoutCover);
      vi.mocked(client.lookupByIsbn).mockResolvedValueOnce({
        ...withoutCover,
        author: '',
        isbn13: '',
        description: 'Original description',
      });
      const sync = () =>
        processCharge(OWNER_USER_ID, charge, repository, client);

      expect(await sync()).toBe('added');
      expect(await sync()).toBe('updated');
      expect(await sync()).toBe('unchanged');
      expect(client.lookupByIsbn).toHaveBeenCalledTimes(3);
      expect(
        await repository.findByChargeId(
          OWNER_USER_ID,
          'knue',
          String(charge.id),
        ),
      ).toMatchObject({
        author: withoutCover.author,
        isbn13: withoutCover.isbn13,
        description: 'Original description',
        cover_url: null,
      });
    } finally {
      db.close();
    }
  });

  it('recovers metadata when existing record has no cover_url', async () => {
    const charge = createMockCharge();

    const mockBookRepository = createMockBookRepository({
      id: 10,
      charge_id: String(charge.id),
      isbn: charge.biblio.isbn,
      title: charge.biblio.titleStatement,
      author: 'Author',
      publisher: 'Publisher',
      cover_url: null,
      description: null,
      charge_date: charge.chargeDate,
      due_date: charge.dueDate,
      renew_count: charge.renewCnt,
      is_read: 0,
    });

    const mockKakaoClient = createMockKakaoClient(mockKakaoResponse);

    const status = await processCharge(
      OWNER_USER_ID,
      charge,
      mockBookRepository,
      mockKakaoClient,
    );

    expect(status).toBe('updated');
    expect(mockKakaoClient.lookupByIsbn).toHaveBeenCalledWith(
      charge.biblio.isbn,
    );
    expect(mockBookRepository.saveBook).toHaveBeenCalledWith(
      OWNER_USER_ID,
      expect.objectContaining({
        cover_url: 'https://search1.kakaocdn.net/thumb/9781234567890.jpg',
      }),
      expect.anything(),
    );
  });

  it('skips Kakao lookup when cover already exists', async () => {
    const charge = createMockCharge();

    const mockBookRepository = createMockBookRepository({
      id: 10,
      charge_id: String(charge.id),
      isbn: charge.biblio.isbn,
      title: charge.biblio.titleStatement,
      author: 'Author',
      publisher: 'Publisher',
      cover_url: 'https://existing-cover.jpg',
      description: 'Existing desc',
      charge_date: charge.chargeDate,
      due_date: charge.dueDate,
      renew_count: charge.renewCnt,
      is_renewable: 1,
      is_read: 0,
    });

    const mockKakaoClient = createMockKakaoClient(mockKakaoResponse);

    const status = await processCharge(
      OWNER_USER_ID,
      charge,
      mockBookRepository,
      mockKakaoClient,
    );

    expect(status).toBe('unchanged');
    expect(mockKakaoClient.lookupByIsbn).not.toHaveBeenCalled();
    expect(mockBookRepository.saveBook).not.toHaveBeenCalled();
  });

  it('saves a corrected due date when nothing else changes', async () => {
    const db = createMigratedDatabase();
    try {
      const repository = new BookRepository(createSqliteD1(db));
      const charge = createMockCharge({ dueDate: '2025-01-15' });
      const stored = createBookRecord(charge, mockKakaoResponse);
      await repository.saveBook(OWNER_USER_ID, stored);

      const dueDate = '2025-01-22';
      await processCharge(
        OWNER_USER_ID,
        { ...charge, dueDate },
        repository,
        createMockKakaoClient(null),
      );

      expect(
        await repository.findByChargeId(
          OWNER_USER_ID,
          'knue',
          stored.charge_id,
        ),
      ).toMatchObject({ ...stored, due_date: dueDate });
    } finally {
      db.close();
    }
  });

  it('updates when due_date changes', async () => {
    const charge = createMockCharge({ dueDate: '2025-01-22' });

    const mockBookRepository = createMockBookRepository({
      id: 10,
      charge_id: String(charge.id),
      isbn: charge.biblio.isbn,
      title: charge.biblio.titleStatement,
      author: 'Author',
      publisher: 'Publisher',
      cover_url: 'https://existing-cover.jpg',
      description: 'Existing desc',
      charge_date: charge.chargeDate,
      due_date: '2025-01-15',
      renew_count: charge.renewCnt,
      is_read: 0,
    });

    const mockKakaoClient = createMockKakaoClient(mockKakaoResponse);

    const status = await processCharge(
      OWNER_USER_ID,
      charge,
      mockBookRepository,
      mockKakaoClient,
    );

    expect(status).toBe('updated');
    expect(mockKakaoClient.lookupByIsbn).not.toHaveBeenCalled();
    expect(mockBookRepository.saveBook).toHaveBeenCalled();
  });

  it.each([
    [1, false, 0],
    [0, true, 1],
    [null, false, 0],
    [0, undefined, null],
  ])(
    'updates stored renewal eligibility from %s when the library reports %s',
    async (storedEligibility, isRenewable, expectedEligibility) => {
      const charge = { ...createMockCharge(), isRenewable } as Charge;
      const existing = {
        charge_id: String(charge.id),
        cover_url: 'https://existing-cover.jpg',
        due_date: charge.dueDate,
        renew_count: charge.renewCnt,
        is_renewable: storedEligibility,
      };
      const mockBookRepository = createMockBookRepository(existing);

      const status = await processCharge(
        OWNER_USER_ID,
        charge,
        mockBookRepository,
        createMockKakaoClient(null),
      );

      expect(status).toBe('updated');
      expect(mockBookRepository.saveBook).toHaveBeenCalledWith(
        OWNER_USER_ID,
        expect.objectContaining({ is_renewable: expectedEligibility }),
        existing,
      );
    },
  );

  it('does not delete planned loans within processCharge (handled in batch cleanup)', async () => {
    const charge = createMockCharge({ id: 777 });

    const mockBookRepository = createMockBookRepository(null);
    const mockKakaoClient = createMockKakaoClient(null);

    await processCharge(
      OWNER_USER_ID,
      charge,
      mockBookRepository,
      mockKakaoClient,
    );

    expect(mockBookRepository.saveBook).toHaveBeenCalled();
  });

  it('returns unchanged when Kakao returns null for metadata recovery', async () => {
    const charge = createMockCharge();

    const mockBookRepository = createMockBookRepository({
      id: 10,
      charge_id: String(charge.id),
      isbn: charge.biblio.isbn,
      title: charge.biblio.titleStatement,
      author: 'Author',
      publisher: 'Publisher',
      cover_url: null,
      description: null,
      charge_date: charge.chargeDate,
      due_date: charge.dueDate,
      renew_count: charge.renewCnt,
      is_renewable: 1,
      is_read: 0,
    });

    const mockKakaoClient = createMockKakaoClient(null);

    const status = await processCharge(
      OWNER_USER_ID,
      charge,
      mockBookRepository,
      mockKakaoClient,
    );

    expect(status).toBe('unchanged');
    expect(mockKakaoClient.lookupByIsbn).toHaveBeenCalled();
    expect(mockBookRepository.saveBook).not.toHaveBeenCalled();
  });

  it('skips Kakao lookup when book has no ISBN', async () => {
    const charge = createMockCharge({
      biblio: {
        id: 1,
        titleStatement: 'No ISBN Book',
        isbn: '',
        thumbnail: null,
      },
    });

    const mockBookRepository = createMockBookRepository({
      id: 10,
      charge_id: String(charge.id),
      isbn: '',
      title: charge.biblio.titleStatement,
      author: 'Author',
      publisher: 'Publisher',
      cover_url: null,
      description: null,
      charge_date: charge.chargeDate,
      due_date: charge.dueDate,
      renew_count: charge.renewCnt,
      is_renewable: 1,
      is_read: 0,
    });

    const mockKakaoClient = createMockKakaoClient(mockKakaoResponse);

    const status = await processCharge(
      OWNER_USER_ID,
      charge,
      mockBookRepository,
      mockKakaoClient,
    );

    expect(status).toBe('unchanged');
    expect(mockKakaoClient.lookupByIsbn).not.toHaveBeenCalled();
  });

  it('adds new book with Kakao metadata', async () => {
    const charge = createMockCharge();
    const mockBookRepository = createMockBookRepository(null);
    const mockKakaoClient = createMockKakaoClient(mockKakaoResponse);

    const status = await processCharge(
      OWNER_USER_ID,
      charge,
      mockBookRepository,
      mockKakaoClient,
    );

    expect(status).toBe('added');
    expect(mockKakaoClient.lookupByIsbn).toHaveBeenCalledWith(
      charge.biblio.isbn,
    );
    expect(mockBookRepository.saveBook).toHaveBeenCalledWith(
      OWNER_USER_ID,
      expect.objectContaining({
        cover_url: mockKakaoResponse.coverUrl,
        description: mockKakaoResponse.description,
      }),
      null,
    );
  });
});

describe('parsePublication', () => {
  it('extracts publisher and year from standard Korean format', () => {
    expect(parsePublication('서울 : 테스트출판, 2025')).toEqual({
      publisher: '테스트출판',
      year: '2025',
    });
  });

  it('extracts publisher only when year is absent', () => {
    expect(parsePublication('서울 : 출판사')).toEqual({
      publisher: '출판사',
      year: null,
    });
  });

  it('returns nulls for null input', () => {
    expect(parsePublication(null)).toEqual({ publisher: null, year: null });
  });

  it('returns nulls when format does not match', () => {
    expect(parsePublication('출판사명만')).toEqual({
      publisher: null,
      year: null,
    });
  });
});

describe('syncRequestBooksToPlannedLoans', () => {
  function syncTwoRequests(
    planned: PlannedLoanRepository | typeof mockPlannedLoanRepository,
  ) {
    mockLibraryClient.getAllAcqRequests.mockResolvedValueOnce(
      [10, 20].map((id) => ({
        biblio: {
          id,
          titleStatement: `Book ${id}`,
          publication: '',
          isbn: null,
        },
        itemState: { code: 'ON_SHELF' },
      })),
    );
    return syncRequestBooksToPlannedLoans(
      OWNER_USER_ID,
      mockLibraryClient,
      planned,
      mockPlannedLoanDismissalRepository,
      createMockKakaoClient(null),
    );
  }

  it('skips a book dismissed after the initial lookup and counts only the next insert', async () => {
    const db = createMigratedDatabase();
    try {
      const planned = new PlannedLoanRepository(createSqliteD1(db));
      // The sync read no dismissals before the owner dismissed book 10.
      db.exec(`INSERT INTO users (id, email, access_sub) VALUES (2, 'member@example.com', 'member');
        INSERT INTO planned_loan_dismissals (user_id, library, catalog_id) VALUES (1, 'knue', '10'), (2, 'knue', '20'), (1, 'sejong', '20');
        INSERT INTO planned_loans (user_id, library, catalog_id, source, title, author)
          VALUES (1, 'sejong', '20', 'search', 'Other library', 'A')`);

      const added = await syncTwoRequests(planned);
      expect(added).toBe(1);
      expect(await planned.findAllCatalogIds(OWNER_USER_ID, 'knue')).toEqual([
        '20',
      ]);
    } finally {
      db.close();
    }
  });

  function syncWithFirstInsertFailure(error: Error) {
    mockPlannedLoanRepository.createFromSync.mockRejectedValueOnce(error);
    return syncTwoRequests(mockPlannedLoanRepository);
  }

  it('skips a concurrent duplicate and counts only the next insert', async () => {
    const added = await syncWithFirstInsertFailure(
      new DuplicatePlannedLoanError(),
    );

    expect(added).toBe(1);
    expect(mockPlannedLoanRepository.createFromSync).toHaveBeenNthCalledWith(
      2,
      OWNER_USER_ID,
      expect.objectContaining({ library: 'knue', catalog_id: '20' }),
    );
  });

  it('propagates other insert failures', async () => {
    const error = new Error('database unavailable');
    await expect(syncWithFirstInsertFailure(error)).rejects.toBe(error);
  });

  it('adds only ON_SHELF request books and skips existing/dismissed biblios', async () => {
    const client = {
      getAllAcqRequests: vi.fn().mockResolvedValue([
        {
          id: 1,
          biblio: {
            id: 100,
            titleStatement: '배가완료 도서',
            author: '저자',
            publication: '서울 : 테스트출판, 2025',
            isbn: '9780000000001',
          },
          branch: {
            id: 1,
            name: '한국교원대학교도서관',
            alias: '한국',
            libraryCode: '243012',
            sortOrder: 1,
          },
          acqState: { id: 5, code: 'REGISTRATION', name: '등록' },
          itemState: { id: 5, code: 'ON_SHELF', name: '배가완료' },
          dateCreated: '2025-12-29 22:38:47',
          materialType: { id: 1, code: 'BK', name: '단행본', myParent: null },
        },
        {
          id: 2,
          biblio: {
            id: 101,
            titleStatement: '제외된 도서',
            author: '저자',
            publication: '서울 : 테스트출판, 2025',
            isbn: '9780000000002',
          },
          branch: null,
          acqState: null,
          itemState: { id: 6, code: 'LOAN', name: '대출중' },
          dateCreated: '2025-12-29 22:38:48',
          materialType: null,
        },
        {
          id: 3,
          biblio: {
            id: 200,
            titleStatement: '기존 planned',
            author: '저자',
            publication: '서울 : 테스트출판, 2025',
            isbn: '9780000000003',
          },
          branch: null,
          acqState: null,
          itemState: { id: 5, code: 'ON_SHELF', name: '배가완료' },
          dateCreated: '2025-12-29 22:38:49',
          materialType: null,
        },
        {
          id: 4,
          biblio: {
            id: 300,
            titleStatement: 'dismissed',
            author: '저자',
            publication: '서울 : 테스트출판, 2025',
            isbn: '9780000000004',
          },
          branch: null,
          acqState: null,
          itemState: { id: 5, code: 'ON_SHELF', name: '배가완료' },
          dateCreated: '2025-12-29 22:38:50',
          materialType: null,
        },
      ]),
    };
    const plannedRepo = {
      findAllCatalogIds: vi.fn().mockResolvedValue(['200']),
      createFromSync: vi.fn().mockResolvedValue({}),
    };
    const dismissalRepo = {
      findAllCatalogIds: vi.fn().mockResolvedValue(['300']),
    };

    const added = await syncRequestBooksToPlannedLoans(
      OWNER_USER_ID,
      client as never,
      plannedRepo as never,
      dismissalRepo as never,
      createMockKakaoClient(null),
    );

    expect(added).toBe(1);
    expect(plannedRepo.findAllCatalogIds).toHaveBeenCalledWith(
      OWNER_USER_ID,
      'knue',
    );
    expect(dismissalRepo.findAllCatalogIds).toHaveBeenCalledWith(
      OWNER_USER_ID,
      'knue',
    );
    expect(plannedRepo.createFromSync).toHaveBeenCalledTimes(1);
    expect(plannedRepo.createFromSync).toHaveBeenCalledWith(
      OWNER_USER_ID,
      expect.objectContaining({
        author: '저자',
        library: 'knue',
        catalog_id: '100',
        source: 'request_book',
      }),
    );
  });

  it('trims request book author before saving', async () => {
    const client = {
      getAllAcqRequests: vi.fn().mockResolvedValue([
        {
          id: 1,
          biblio: {
            id: 500,
            titleStatement: '공백 저자',
            author: '  저자 공백  ',
            publication: '서울 : 테스트출판, 2025',
            isbn: '9780000000500',
          },
          branch: null,
          acqState: null,
          itemState: { id: 5, code: 'ON_SHELF', name: '배가완료' },
          dateCreated: '2025-12-29 22:38:47',
          materialType: null,
        },
      ]),
    };
    const plannedRepo = {
      findAllCatalogIds: vi.fn().mockResolvedValue([]),
      createFromSync: vi.fn().mockResolvedValue({}),
    };
    const dismissalRepo = {
      findAllCatalogIds: vi.fn().mockResolvedValue([]),
    };

    await syncRequestBooksToPlannedLoans(
      OWNER_USER_ID,
      client as never,
      plannedRepo as never,
      dismissalRepo as never,
      createMockKakaoClient(null),
    );

    expect(plannedRepo.createFromSync).toHaveBeenCalledWith(
      OWNER_USER_ID,
      expect.objectContaining({
        author: '저자 공백',
        library: 'knue',
        catalog_id: '500',
      }),
    );
  });

  it('fetches cover_url from Kakao when ISBN is present', async () => {
    const client = {
      getAllAcqRequests: vi.fn().mockResolvedValue([
        {
          id: 1,
          biblio: {
            id: 100,
            titleStatement: '표지 테스트',
            author: '저자',
            publication: '서울 : 테스트출판, 2025',
            isbn: '9781234567890',
          },
          branch: null,
          acqState: null,
          itemState: { id: 5, code: 'ON_SHELF', name: '배가완료' },
          dateCreated: '2025-12-29 22:38:47',
          materialType: null,
        },
      ]),
    };
    const plannedRepo = {
      findAllCatalogIds: vi.fn().mockResolvedValue([]),
      createFromSync: vi.fn().mockResolvedValue({}),
    };
    const dismissalRepo = {
      findAllCatalogIds: vi.fn().mockResolvedValue([]),
    };
    const kakaoMock = createMockKakaoClient({
      coverUrl: 'https://search1.kakaocdn.net/thumb/test.jpg',
    });

    await syncRequestBooksToPlannedLoans(
      OWNER_USER_ID,
      client as never,
      plannedRepo as never,
      dismissalRepo as never,
      kakaoMock,
    );

    expect(kakaoMock.lookupByIsbn).toHaveBeenCalledWith('9781234567890');
    expect(plannedRepo.createFromSync).toHaveBeenCalledWith(
      OWNER_USER_ID,
      expect.objectContaining({
        cover_url: 'https://search1.kakaocdn.net/thumb/test.jpg',
      }),
    );
  });

  it('skips Kakao lookup and sets cover_url null when ISBN is null', async () => {
    const client = {
      getAllAcqRequests: vi.fn().mockResolvedValue([
        {
          id: 1,
          biblio: {
            id: 100,
            titleStatement: 'ISBN 없는 도서',
            author: '저자',
            publication: '서울 : 테스트출판, 2025',
            isbn: null,
          },
          branch: null,
          acqState: null,
          itemState: { id: 5, code: 'ON_SHELF', name: '배가완료' },
          dateCreated: '2025-12-29 22:38:47',
          materialType: null,
        },
      ]),
    };
    const plannedRepo = {
      findAllCatalogIds: vi.fn().mockResolvedValue([]),
      createFromSync: vi.fn().mockResolvedValue({}),
    };
    const dismissalRepo = {
      findAllCatalogIds: vi.fn().mockResolvedValue([]),
    };
    const kakaoMock = createMockKakaoClient(null);

    await syncRequestBooksToPlannedLoans(
      OWNER_USER_ID,
      client as never,
      plannedRepo as never,
      dismissalRepo as never,
      kakaoMock,
    );

    expect(kakaoMock.lookupByIsbn).not.toHaveBeenCalled();
    expect(plannedRepo.createFromSync).toHaveBeenCalledWith(
      OWNER_USER_ID,
      expect.objectContaining({
        cover_url: null,
      }),
    );
  });

  it('sets cover_url null when Kakao lookup fails', async () => {
    const client = {
      getAllAcqRequests: vi.fn().mockResolvedValue([
        {
          id: 1,
          biblio: {
            id: 100,
            titleStatement: 'Kakao 실패 도서',
            author: '저자',
            publication: '서울 : 테스트출판, 2025',
            isbn: '9781234567890',
          },
          branch: null,
          acqState: null,
          itemState: { id: 5, code: 'ON_SHELF', name: '배가완료' },
          dateCreated: '2025-12-29 22:38:47',
          materialType: null,
        },
      ]),
    };
    const plannedRepo = {
      findAllCatalogIds: vi.fn().mockResolvedValue([]),
      createFromSync: vi.fn().mockResolvedValue({}),
    };
    const dismissalRepo = {
      findAllCatalogIds: vi.fn().mockResolvedValue([]),
    };
    const kakaoMock = {
      lookupByIsbn: vi.fn().mockRejectedValue(new Error('Kakao API error')),
    } as unknown as KakaoClient;

    const added = await syncRequestBooksToPlannedLoans(
      OWNER_USER_ID,
      client as never,
      plannedRepo as never,
      dismissalRepo as never,
      kakaoMock,
    );

    expect(added).toBe(1);
    expect(kakaoMock.lookupByIsbn).toHaveBeenCalledWith('9781234567890');
    expect(plannedRepo.createFromSync).toHaveBeenCalledWith(
      OWNER_USER_ID,
      expect.objectContaining({
        cover_url: null,
      }),
    );
  });
});

describe('processChargesWithPlanningCleanup', () => {
  it('counts a concurrent insert once and continues both syncs', async () => {
    const db = createMigratedDatabase();
    try {
      const repository = new BookRepository(createSqliteD1(db));
      const sync = (nextId: number) =>
        processChargesWithPlanningCleanup(
          OWNER_USER_ID,
          [createMockCharge(), createMockCharge({ id: nextId })],
          repository,
          createMockKakaoClient(null),
          undefined,
          { concurrency: 1 },
        );

      const results = await Promise.all([sync(2), sync(3)]);
      expect(results).toEqual(
        expect.arrayContaining([
          ['added', 'added'],
          ['unchanged', 'added'],
        ]),
      );
      const books = await repository.findAll(OWNER_USER_ID);
      expect(books.map((book) => book.charge_id).sort()).toEqual([
        '1',
        '2',
        '3',
      ]);
    } finally {
      db.close();
    }
  });

  it('propagates other insert failures', async () => {
    const repository = createMockBookRepository(null);
    const error = new Error('D1 unavailable');
    vi.mocked(repository.saveBook).mockRejectedValueOnce(error);
    await expect(
      processCharge(
        OWNER_USER_ID,
        createMockCharge(),
        repository,
        createMockKakaoClient(null),
      ),
    ).rejects.toBe(error);
  });

  it('deduplicates planned loan deletions by biblio id', async () => {
    const charges = [
      createMockCharge({
        id: 1,
        biblio: {
          id: 99,
          isbn: '9781',
          titleStatement: 'Book 1',
          thumbnail: null,
        },
      }),
      createMockCharge({
        id: 2,
        biblio: {
          id: 99,
          isbn: '9781',
          titleStatement: 'Book 1',
          thumbnail: null,
        },
      }),
      createMockCharge({
        id: 3,
        biblio: {
          id: 100,
          isbn: '9782',
          titleStatement: 'Book 2',
          thumbnail: null,
        },
      }),
    ];

    const mockBookRepository = createMockBookRepository(null);
    const mockKakaoClient = createMockKakaoClient(null);
    const plannedRepo = {
      deleteByCatalogIds: vi.fn().mockResolvedValue(2),
    } as unknown as PlannedLoanRepository;

    await processChargesWithPlanningCleanup(
      OWNER_USER_ID,
      charges,
      mockBookRepository,
      mockKakaoClient,
      plannedRepo,
    );

    expect(plannedRepo.deleteByCatalogIds).toHaveBeenCalledTimes(1);
    expect(plannedRepo.deleteByCatalogIds).toHaveBeenCalledWith(
      OWNER_USER_ID,
      'knue',
      ['99', '100'],
    );
  });
});

describe('syncBooksCore return reconciliation', () => {
  it('reconciles an older return with its recorded date', async () => {
    const db = createMigratedDatabase();
    try {
      const env = { ...baseEnv, DB: createSqliteD1(db) };
      await saveOwnerAccount(env);
      const repository = new BookRepository(env.DB);
      const returned = createMockCharge({ id: 99, isRenewable: false });
      await repository.saveBook(OWNER_USER_ID, createBookRecord(returned));
      const active = createMockCharge({
        id: 98,
        isRenewable: false,
        chargeDate: '2025-01-02',
      });
      await repository.saveBook(OWNER_USER_ID, createBookRecord(active));
      await repository.saveBook(OWNER_USER_ID, {
        ...createBookRecord(createMockCharge({ id: 97, isRenewable: false })),
        source: 'manual',
      });
      db.exec(
        "INSERT INTO users (id, email, access_sub) VALUES (2, 'member@example.com', 'member')",
      );
      await repository.saveBook(
        2,
        createBookRecord(createMockCharge({ id: 96 })),
      );
      const sameId = createBookRecord(createMockCharge({ id: 99 }));
      await repository.saveBook(2, sameId);
      await repository.saveBook(OWNER_USER_ID, {
        ...sameId,
        library: 'sejong',
        title: 'Sejong Book',
      });
      const sejongEvent = {
        library: 'sejong',
        title: 'Sejong Book',
        dueDate: sameId.due_date,
      };
      const activeEvent = {
        library: 'knue',
        title: active.biblio.titleStatement,
        dueDate: active.dueDate,
      };
      expect(await repository.findLoansDueForReturn(OWNER_USER_ID, 1)).toEqual([
        sejongEvent,
        activeEvent,
        {
          library: 'knue',
          title: returned.biblio.titleStatement,
          dueDate: returned.dueDate,
        },
      ]);
      vi.mocked(createBookRepository).mockReturnValueOnce(repository);
      mockLibraryClient.login.mockResolvedValue(undefined);
      mockLibraryClient.getCharges.mockResolvedValue([active]);
      mockLibraryClient.getChargeHistories
        .mockResolvedValueOnce({
          list: [
            // The same ISBN and charge date can belong to different copies.
            createMockChargeHistory({ id: 95 }),
            ...Array.from({ length: 19 }, (_, index) =>
              createMockChargeHistory({
                id: index + 1,
                chargeDate: '2026-01-01',
              }),
            ),
          ],
          totalCount: 60,
        })
        .mockResolvedValueOnce({
          list: [
            ...[98, 97, 96, 94].map((id) => createMockChargeHistory({ id })),
            createMockChargeHistory({
              id: 99,
              dischargeDate: '2025-01-23 15:00:00',
            }),
          ],
          totalCount: 60,
        });

      expect((await syncOwnerBooks(env)).returned).toBe(1);
      expect(
        await repository.findByChargeId(OWNER_USER_ID, 'knue', '99'),
      ).toMatchObject({
        discharge_date: '2025-01-23 15:00:00',
      });
      expect(await repository.findLoansDueForReturn(OWNER_USER_ID, 1)).toEqual([
        sejongEvent,
        activeEvent,
      ]);
      expect(
        await repository.findByChargeId(OWNER_USER_ID, 'knue', '98'),
      ).toMatchObject({ discharge_date: null });
      expect(
        await repository.findByChargeId(OWNER_USER_ID, null, '97'),
      ).toMatchObject({ discharge_date: null });
      expect(
        await repository.findByChargeId(OWNER_USER_ID, 'sejong', '99'),
      ).toMatchObject({ discharge_date: null });
      expect(await repository.findByChargeId(2, 'knue', '99')).toMatchObject(
        sameId,
      );
      expect(await repository.findByChargeId(2, 'knue', '96')).toMatchObject({
        discharge_date: null,
      });
      expect(mockLibraryClient.getChargeHistories.mock.calls).toEqual([
        [0],
        [20],
      ]);

      vi.mocked(createBookRepository).mockReturnValueOnce(repository);
      expect((await syncOwnerBooks(env)).returned).toBe(0);
      expect(mockLibraryClient.getChargeHistories).toHaveBeenCalledTimes(2);
    } finally {
      db.close();
    }
  });

  it('records the last return when there are no current charges', async () => {
    const history = createMockChargeHistory({
      id: 999,
      dischargeDate: '2026-11-23 00:00:00',
    });
    mockLibraryClient.login.mockResolvedValue(undefined);
    mockLibraryClient.getCharges.mockResolvedValue([]);
    mockLibraryClient.getChargeHistories.mockResolvedValue({
      list: [history],
      totalCount: 1,
    });
    mockBookRepository.findOutstandingLibraryLoans.mockResolvedValue([
      {
        charge_id: String(history.id),
      },
    ]);
    mockBookRepository.markLibraryLoanReturned.mockResolvedValue(true);

    const summary = await syncOwnerBooks(baseEnv);

    expect(summary.total_charges).toBe(0);
    expect(summary.returned).toBe(1);
    expect(mockBookRepository.markLibraryLoanReturned).toHaveBeenCalledWith(
      OWNER_USER_ID,
      'knue',
      String(history.id),
      history,
    );
  });

  it.each([
    ['overlapping pages', 20, 21],
    ['a changed total', 22, 22],
  ] as const)(
    'rejects incomplete history before applying an ISBN fallback with %s',
    async (_, lastId, initialTotal) => {
      const loan = { charge_id: '21', isbn: '9781234567890' };
      mockLibraryClient.login.mockResolvedValue(undefined);
      mockLibraryClient.getCharges.mockResolvedValue([]);
      mockBookRepository.findOutstandingLibraryLoans.mockResolvedValue([loan]);
      mockBookRepository.findByIsbnAndChargeDate.mockResolvedValue(loan);
      mockLibraryClient.getChargeHistories
        .mockResolvedValueOnce({
          list: Array.from({ length: 20 }, (_, index) =>
            createMockChargeHistory({ id: index + 1 }),
          ),
          totalCount: initialTotal,
        })
        .mockResolvedValueOnce({
          list: [createMockChargeHistory({ id: lastId })],
          totalCount: 21,
        });

      await expect(syncOwnerBooks(baseEnv)).rejects.toThrow(
        'Incomplete charge history',
      );
      expect(mockBookRepository.markLibraryLoanReturned).not.toHaveBeenCalled();
    },
  );

  it('keeps an absent loan when return history does not confirm a match', async () => {
    mockLibraryClient.login.mockResolvedValue(undefined);
    mockLibraryClient.getCharges.mockResolvedValue([]);
    mockBookRepository.findOutstandingLibraryLoans.mockResolvedValue([
      { charge_id: '99', isbn: '123', charge_date: '2025-01-01' },
    ]);
    mockLibraryClient.getChargeHistories.mockResolvedValue({
      list: [createMockChargeHistory({ id: 99, dischargeDate: '' })],
      totalCount: 1,
    });

    expect((await syncOwnerBooks(baseEnv)).returned).toBe(0);
    expect(mockBookRepository.markLibraryLoanReturned).not.toHaveBeenCalled();
  });
});

describe('syncBooksCore request book sync behavior', () => {
  it('runs request-book sync even when there are no charges', async () => {
    mockLibraryClient.login.mockResolvedValue(undefined);
    mockLibraryClient.getCharges.mockResolvedValue([]);
    mockLibraryClient.getAllAcqRequests.mockResolvedValue([
      {
        id: 1,
        biblio: {
          id: 700,
          titleStatement: '희망도서',
          author: null,
          publication: null,
          isbn: null,
        },
        branch: null,
        acqState: null,
        itemState: { id: 5, code: 'ON_SHELF', name: '배가완료' },
        dateCreated: '2025-12-29 22:38:47',
        materialType: null,
      },
    ]);

    const summary = await syncOwnerBooks(baseEnv);

    expect(summary.total_charges).toBe(0);
    expect(mockPlannedLoanRepository.createFromSync).toHaveBeenCalledWith(
      OWNER_USER_ID,
      expect.objectContaining({
        library: 'knue',
        catalog_id: '700',
        source: 'request_book',
      }),
    );
  });

  it('continues main sync when request-book sync fails', async () => {
    mockLibraryClient.login.mockResolvedValue(undefined);
    mockLibraryClient.getCharges.mockResolvedValue([
      createMockCharge({ id: 10 }),
    ]);
    mockLibraryClient.getAllAcqRequests.mockRejectedValue(
      new Error('acq failed'),
    );
    mockBookRepository.findByChargeId.mockResolvedValue(null);
    mockBookRepository.saveBook.mockResolvedValue(undefined);
    mockKakaoClient.lookupByIsbn.mockResolvedValue(null);

    const summary = await syncOwnerBooks(baseEnv);

    expect(summary.total_charges).toBe(1);
    expect(summary.added).toBe(1);
    expect(mockBookRepository.saveBook).toHaveBeenCalled();
  });

  it('adds nothing from an incomplete request list and still syncs loans and returns', async () => {
    const client = new LibraryClient();
    vi.spyOn(client, 'getAcqRequests')
      .mockResolvedValueOnce({
        list: [
          {
            id: 1,
            biblio: {
              id: 700,
              titleStatement: '희망도서',
              author: null,
              publication: null,
              isbn: null,
            },
            branch: null,
            acqState: null,
            itemState: { id: 5, code: 'ON_SHELF', name: '배가완료' },
            dateCreated: '2025-12-29 22:38:47',
            materialType: null,
          },
        ],
        totalCount: 2,
      } as never)
      .mockResolvedValueOnce({ list: [], totalCount: 2 } as never);
    mockLibraryClient.getAllAcqRequests.mockImplementation(() =>
      client.getAllAcqRequests(),
    );
    mockLibraryClient.getCharges.mockResolvedValue([
      createMockCharge({ id: 10 }),
    ]);
    mockLibraryClient.getChargeHistories.mockResolvedValue({
      list: [createMockChargeHistory({ id: 11 })],
      totalCount: 1,
    });
    mockBookRepository.findOutstandingLibraryLoans.mockResolvedValue([
      { charge_id: '11', isbn: null },
    ]);
    mockBookRepository.markLibraryLoanReturned.mockResolvedValue(true);

    const summary = await syncOwnerBooks(baseEnv);

    expect(mockPlannedLoanRepository.createFromSync).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ total_charges: 1, added: 1, returned: 1 });
  });
});

describe('syncBooksCore return history ISBN fallback', () => {
  it.each([false, true])(
    'distinguishes two stored checkout times on the same day (both returned: %s)',
    async (both) => {
      const repository = new BookRepository(baseEnv.DB);
      for (const [id, time] of [
        [1, '08:00:00'],
        [2, '10:00:00'],
      ] as const) {
        await repository.saveBook(OWNER_USER_ID, {
          ...createBookRecord(createMockCharge({ id })),
          charge_date: `2025-01-01 ${time}`,
        });
      }
      vi.mocked(createBookRepository).mockReturnValueOnce(repository);
      mockLibraryClient.login.mockResolvedValue(undefined);
      mockLibraryClient.getCharges.mockResolvedValue([]);
      mockLibraryClient.getChargeHistories.mockResolvedValue({
        list: [
          createMockChargeHistory({
            id: 999,
            chargeDate: '2025-01-01 08:00:00',
          }),
          ...(both
            ? [
                createMockChargeHistory({
                  id: 998,
                  chargeDate: '2025-01-01T01:00:00Z',
                  dischargeDate: '2025-01-21',
                }),
              ]
            : []),
        ],
        totalCount: both ? 2 : 1,
      });

      expect((await syncOwnerBooks(baseEnv)).returned).toBe(both ? 2 : 1);
      expect(
        await repository.findByChargeId(OWNER_USER_ID, 'knue', '1'),
      ).toMatchObject({ discharge_date: '2025-01-20' });
      expect(
        await repository.findByChargeId(OWNER_USER_ID, 'knue', '2'),
      ).toMatchObject({ discharge_date: both ? '2025-01-21' : null });
    },
  );

  it.each([
    ['2024-12-31', '2024-12-31T15:00:00Z', '2025-01-01'],
    ['2025-01-01 08:00:00', '2025-01-01 08:00:00', '2025-01-01T15:00:00Z'],
  ])(
    'ignores a conflicting history date that cannot match the stored checkout %s',
    async (stored, matching, other) => {
      const repository = new BookRepository(baseEnv.DB);
      await repository.saveBook(OWNER_USER_ID, {
        ...createBookRecord(createMockCharge()),
        charge_date: stored,
      });
      vi.mocked(createBookRepository).mockReturnValueOnce(repository);
      mockLibraryClient.login.mockResolvedValue(undefined);
      mockLibraryClient.getCharges.mockResolvedValue([]);
      mockLibraryClient.getChargeHistories.mockResolvedValue({
        list: [
          createMockChargeHistory({ id: 2, chargeDate: matching }),
          createMockChargeHistory({
            id: 3,
            chargeDate: other,
            dischargeDate: '2025-01-03',
          }),
        ],
        totalCount: 2,
      });

      expect((await syncOwnerBooks(baseEnv)).returned).toBe(1);
      expect(
        await repository.findByChargeId(OWNER_USER_ID, 'knue', '1'),
      ).toMatchObject({ discharge_date: '2025-01-20' });
    },
  );

  it('rejects more distinct returns than reported before a Korean-day fallback', async () => {
    const repository = new BookRepository(baseEnv.DB);
    await repository.saveBook(
      OWNER_USER_ID,
      createBookRecord(createMockCharge()),
    );
    vi.mocked(createBookRepository).mockReturnValueOnce(repository);
    mockLibraryClient.login.mockResolvedValue(undefined);
    mockLibraryClient.getCharges.mockResolvedValue([]);
    mockLibraryClient.getChargeHistories.mockResolvedValue({
      list: [
        createMockChargeHistory({ id: 2, chargeDate: '2024-12-31T15:00:00Z' }),
        createMockChargeHistory({ id: 3, chargeDate: '2024-12-15' }),
      ],
      totalCount: 1,
    });

    await expect(syncOwnerBooks(baseEnv)).rejects.toThrow(
      'Incomplete charge history',
    );
    expect(
      await repository.findByChargeId(OWNER_USER_ID, 'knue', '1'),
    ).toMatchObject({ discharge_date: null });
  });

  it.each([false, true])(
    'matches a stored local timestamp to UTC history only when unique (second copy: %s)',
    async (secondCopy) => {
      const repository = new BookRepository(baseEnv.DB);
      await repository.saveBook(OWNER_USER_ID, {
        ...createBookRecord(createMockCharge()),
        charge_date: '2025-01-01 08:00:00',
      });
      if (secondCopy)
        await repository.saveBook(
          OWNER_USER_ID,
          createBookRecord(createMockCharge({ id: 2 })),
        );
      vi.mocked(createBookRepository).mockReturnValueOnce(repository);
      mockLibraryClient.login.mockResolvedValue(undefined);
      mockLibraryClient.getCharges.mockResolvedValue([]);
      mockLibraryClient.getChargeHistories.mockResolvedValue({
        list: [
          createMockChargeHistory({
            id: 999,
            chargeDate: '2024-12-31T23:00:00Z',
          }),
        ],
        totalCount: 1,
      });

      expect((await syncOwnerBooks(baseEnv)).returned).toBe(secondCopy ? 0 : 1);
      expect(
        await repository.findByChargeId(OWNER_USER_ID, 'knue', '1'),
      ).toMatchObject({ discharge_date: secondCopy ? null : '2025-01-20' });
      if (secondCopy)
        expect(
          await repository.findByChargeId(OWNER_USER_ID, 'knue', '2'),
        ).toMatchObject({ discharge_date: null });
    },
  );

  it.each([
    ['legacy date only', false, 1],
    ['both dates stored', true, 0],
  ] as const)(
    'matches a timestamp against legacy and Korean dates: %s',
    async (_, both, expected) => {
      const repository = new BookRepository(baseEnv.DB);
      const legacy = createBookRecord(
        createMockCharge({ chargeDate: '2024-12-31' }),
      );
      await repository.saveBook(OWNER_USER_ID, legacy);
      if (both)
        await repository.saveBook(
          OWNER_USER_ID,
          createBookRecord(createMockCharge({ id: 2 })),
        );
      vi.mocked(createBookRepository).mockReturnValueOnce(repository);
      mockLibraryClient.login.mockResolvedValue(undefined);
      mockLibraryClient.getCharges.mockResolvedValue([]);
      mockLibraryClient.getChargeHistories.mockResolvedValue({
        list: [
          createMockChargeHistory({
            id: 999,
            chargeDate: '2024-12-31T15:00:00Z',
          }),
        ],
        totalCount: 1,
      });

      expect((await syncOwnerBooks(baseEnv)).returned).toBe(expected);
      expect(
        await repository.findByChargeId(OWNER_USER_ID, 'knue', '1'),
      ).toMatchObject({ discharge_date: both ? null : '2025-01-20' });
      if (both)
        expect(
          await repository.findByChargeId(OWNER_USER_ID, 'knue', '2'),
        ).toMatchObject({ discharge_date: null });
    },
  );

  it.each([
    ['2024-12-31T15:00:00Z', '2025-01-01'],
    ['2025-01-01', '2024-12-31T15:00:00+0000'],
  ])(
    'matches checkout %s to return history %s in Korea',
    async (checkout, history) => {
      const repository = new BookRepository(baseEnv.DB);
      const charge = createMockCharge({ chargeDate: checkout });
      await repository.saveBook(OWNER_USER_ID, createBookRecord(charge));
      vi.mocked(createBookRepository).mockReturnValueOnce(repository);
      mockLibraryClient.login.mockResolvedValue(undefined);
      mockLibraryClient.getCharges.mockResolvedValue([]);
      mockLibraryClient.getChargeHistories.mockResolvedValue({
        list: [createMockChargeHistory({ id: 999, chargeDate: history })],
        totalCount: 1,
      });

      expect((await syncOwnerBooks(baseEnv)).returned).toBe(1);
      expect(
        await repository.findByChargeId(OWNER_USER_ID, 'knue', '1'),
      ).toMatchObject({
        charge_date: '2025-01-01',
        discharge_date: '2025-01-20',
      });
    },
  );

  it.each(['2025-01-01 10:00:00', '2025-01-01T15:00:00Z'])(
    'leaves a loan open when another copy at %s matches its stored day',
    async (otherDate) => {
      const repository = new BookRepository(baseEnv.DB);
      await repository.saveBook(
        OWNER_USER_ID,
        createBookRecord(createMockCharge()),
      );
      vi.mocked(createBookRepository).mockReturnValueOnce(repository);
      mockLibraryClient.login.mockResolvedValue(undefined);
      mockLibraryClient.getCharges.mockResolvedValue([]);
      mockLibraryClient.getChargeHistories
        .mockResolvedValueOnce({
          list: [
            createMockChargeHistory({ id: 20, dischargeDate: '2025-01-20' }),
            ...Array.from({ length: 19 }, (_, i) =>
              createMockChargeHistory({ id: 21 + i, chargeDate: '2024-12-01' }),
            ),
          ],
          totalCount: 21,
        })
        .mockResolvedValueOnce({
          list: [
            createMockChargeHistory({
              id: 40,
              barcode: 'another-copy',
              chargeDate: otherDate,
              dischargeDate: '2025-01-03',
            }),
          ],
          totalCount: 21,
        });

      expect((await syncOwnerBooks(baseEnv)).returned).toBe(0);
      expect(
        await repository.findByChargeId(OWNER_USER_ID, 'knue', '1'),
      ).toMatchObject({ discharge_date: null });
    },
  );

  it.each([
    ['date-only', '2025-01-01'],
    ['timestamp', '2025-01-01 08:00:00'],
  ])(
    'requires a unique ISBN fallback for a %s loan date',
    async (_, storedChargeDate) => {
      const db = createMigratedDatabase();
      try {
        const env = { ...baseEnv, DB: createSqliteD1(db) };
        await saveOwnerAccount(env);
        const repository = new BookRepository(env.DB);
        const first = createMockCharge({ id: 100 });
        const second = createMockCharge({ id: 101, chargeDate: '2025-01-02' });
        await repository.saveBook(OWNER_USER_ID, {
          ...createBookRecord(first),
          charge_date: storedChargeDate,
        });
        await repository.saveBook(OWNER_USER_ID, {
          ...createBookRecord({ ...second, id: 102, renewCnt: 1 }),
          charge_date: '2025-01-02 08:00:00',
        });
        await repository.saveBook(OWNER_USER_ID, createBookRecord(second));
        const sejong = {
          ...createBookRecord(first),
          library: 'sejong' as const,
        };
        await repository.saveBook(OWNER_USER_ID, sejong);

        const fallback = createMockChargeHistory({
          id: 999,
          renewCnt: 1,
          chargeDate: '2025-01-01 08:00:00',
          dischargeDate: '2025-01-11 15:00:00',
        });
        const ambiguous = createMockChargeHistory({
          id: 998,
          chargeDate: '2025-01-02 08:00:00',
        });
        const exact = createMockChargeHistory({
          id: 102,
          chargeDate: second.chargeDate,
        });

        vi.mocked(createBookRepository).mockReturnValueOnce(repository);
        mockLibraryClient.login.mockResolvedValue(undefined);
        mockLibraryClient.getCharges.mockResolvedValue([]);
        mockLibraryClient.getChargeHistories.mockResolvedValue({
          list: [fallback, ambiguous, exact, exact],
          totalCount: 4,
        });

        expect((await syncOwnerBooks(env)).returned).toBe(2);
        expect(
          await repository.findByChargeId(OWNER_USER_ID, 'sejong', '100'),
        ).toMatchObject(sejong);
        expect(
          await repository.findByChargeId(OWNER_USER_ID, 'knue', '100'),
        ).toMatchObject({
          discharge_date: fallback.dischargeDate,
          renew_count: 1,
        });
        expect(
          await repository.findByChargeId(OWNER_USER_ID, 'knue', '102'),
        ).toMatchObject({
          discharge_date: exact.dischargeDate,
          renew_count: 1,
        });
        expect(
          await repository.findByChargeId(OWNER_USER_ID, 'knue', '101'),
        ).toMatchObject({
          discharge_date: null,
        });
        expect(
          await repository.markLibraryLoanReturned(
            OWNER_USER_ID,
            'knue',
            '102',
            exact,
          ),
        ).toBe(false);

        vi.mocked(createBookRepository).mockReturnValueOnce(repository);
        expect((await syncOwnerBooks(env)).returned).toBe(0);
        expect(
          await repository.findByChargeId(OWNER_USER_ID, 'knue', '101'),
        ).toMatchObject({
          discharge_date: null,
        });
      } finally {
        db.close();
      }
    },
  );
});
