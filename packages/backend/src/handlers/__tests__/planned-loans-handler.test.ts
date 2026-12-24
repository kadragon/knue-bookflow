/**
 * Planned Loans Handler Tests
 *
 * Trace: spec_id: SPEC-loan-plan-001, SPEC-loan-plan-002
 *        task_id: TASK-043, TASK-047, TASK-061
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createMigratedDatabase,
  createSqliteD1,
} from '../../__tests__/helpers/sqlite-d1';
import type { Env, PlannedLoanRecord } from '../../types';
import {
  handleCreatePlannedLoan,
  handleDeletePlannedLoan,
  handleGetPlannedLoans,
} from '../planned-loans-handler';

const USER_ID = 7;
const OTHER_USER_ID = 8;

// Scopes rows by user_id like the D1 repository does.
class FakePlannedRepo {
  items: PlannedLoanRecord[] = [];

  async findAll(userId: number): Promise<PlannedLoanRecord[]> {
    return this.items.filter((i) => i.user_id === userId);
  }

  async findByLibraryBiblioId(
    userId: number,
    libraryBiblioId: number,
  ): Promise<PlannedLoanRecord | null> {
    return (
      this.items.find(
        (i) => i.user_id === userId && i.library_biblio_id === libraryBiblioId,
      ) || null
    );
  }

  async create(
    userId: number,
    record: Omit<
      PlannedLoanRecord,
      'id' | 'user_id' | 'created_at' | 'updated_at'
    >,
  ): Promise<PlannedLoanRecord> {
    const now = new Date().toISOString();
    const created: PlannedLoanRecord = {
      ...record,
      user_id: userId,
      id: this.items.length + 1,
      created_at: now,
      updated_at: now,
    };
    this.items.push(created);
    return created;
  }

  async findById(
    userId: number,
    id: number,
  ): Promise<PlannedLoanRecord | null> {
    return this.items.find((i) => i.id === id && i.user_id === userId) || null;
  }

  async deleteById(userId: number, id: number): Promise<boolean> {
    const before = this.items.length;
    this.items = this.items.filter(
      (i) => !(i.id === id && i.user_id === userId),
    );
    return this.items.length !== before;
  }
}

function makeEnv(): Env {
  return {
    DB: null as unknown as D1Database,
    ASSETS: { fetch: async () => new Response('') } as unknown as Fetcher,
    LIBRARY_USER_ID: '',
    LIBRARY_PASSWORD: '',
    KAKAO_REST_API_KEY: '',
    TELEGRAM_BOT_TOKEN: '',
    TELEGRAM_CHAT_ID: '',
    ENVIRONMENT: 'test',
  };
}

// Availability is covered in src/__tests__/catalog-availability.test.ts
vi.mock('../../services/availability', () => ({
  lookupAvailability: async () => null,
}));

afterEach(() => {
  vi.restoreAllMocks();
});

describe('handleCreatePlannedLoan', () => {
  it('stores a planned loan and returns view model (TEST-loan-plan-001)', async () => {
    const repo = new FakePlannedRepo();
    const payload = {
      libraryId: 123,
      source: 'search',
      title: '테스트 책',
      author: '저자 A',
      publisher: '출판사',
      year: '2024',
      isbn: '9781234567890',
      coverUrl: 'https://example.com/cover.jpg',
      materialType: '단행본',
      branchVolumes: [
        { branchId: 1, branchName: '본관', volumes: 2 },
        { branchId: 2, branchName: '분관', volumes: 1 },
      ],
    };

    const request = new Request('http://localhost/api/planned-loans', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const response = await handleCreatePlannedLoan(
      makeEnv(),
      USER_ID,
      request,
      repo,
    );

    expect(response.status).toBe(201);
    const body = (await response.json()) as { item: Record<string, unknown> };

    expect(body.item).toMatchObject({
      libraryId: 123,
      source: 'search',
      title: '테스트 책',
      branchVolumes: payload.branchVolumes,
    });
    expect(repo.items).toHaveLength(1);
    expect(repo.items[0].library_biblio_id).toBe(123);
  });

  it('rejects duplicate libraryId with 409 (TEST-loan-plan-001)', async () => {
    const repo = new FakePlannedRepo();
    await repo.create(USER_ID, {
      library_biblio_id: 123,
      source: 'new_books',
      title: 'Already',
      author: 'Author',
      publisher: null,
      year: null,
      isbn: null,
      cover_url: null,
      material_type: null,
      branch_volumes: '[]',
    });

    const request = new Request('http://localhost/api/planned-loans', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        libraryId: 123,
        source: 'search',
        title: 'Dup',
        author: 'A',
      }),
    });

    const response = await handleCreatePlannedLoan(
      makeEnv(),
      USER_ID,
      request,
      repo,
    );
    expect(response.status).toBe(409);
    const body = (await response.json()) as { code: string; message: string };
    expect(body.code).toBe('DUPLICATE_PLANNED_LOAN');
    expect(body.message).toMatch(/already exists/i);
  });

  it('returns 409 to the loser when two adds of one book race', async () => {
    const env = { ...makeEnv(), DB: createSqliteD1(createMigratedDatabase()) };
    const add = () =>
      handleCreatePlannedLoan(
        env,
        1,
        new Request('http://localhost/api/planned-loans', {
          method: 'POST',
          body: JSON.stringify({
            libraryId: 123,
            source: 'search',
            title: '경합 도서',
            author: '저자',
          }),
        }),
      );

    // Both duplicate checks run before either insert.
    const responses = await Promise.all([add(), add()]);

    expect(responses.map((response) => response.status).sort()).toEqual([
      201, 409,
    ]);
    const loser = responses.find((response) => response.status === 409);
    expect(await loser?.json()).toMatchObject({
      code: 'DUPLICATE_PLANNED_LOAN',
    });
  });

  it('validates required fields (TEST-loan-plan-001)', async () => {
    const repo = new FakePlannedRepo();
    const request = new Request('http://localhost/api/planned-loans', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'search' }),
    });

    const response = await handleCreatePlannedLoan(
      makeEnv(),
      USER_ID,
      request,
      repo,
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string; message: string };
    expect(body.code).toBe('INVALID_REQUEST');
    expect(body.message).toMatch(/libraryId/);
  });

  it('accepts branch volumes that use id/name/volume shape (TEST-loan-plan-007)', async () => {
    const repo = new FakePlannedRepo();
    const request = new Request('http://localhost/api/planned-loans', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        libraryId: 321,
        source: 'new_books',
        title: '식탐 해방',
        author: 'Brewer, Judson',
        branchVolumes: [
          {
            id: 1,
            name: '한국교원대학교도서관',
            volume: '616.8526 B847ㅅㄱ',
            cState: '대출가능',
            cStateCode: 'READY',
            hasItem: true,
          },
        ],
      }),
    });

    const response = await handleCreatePlannedLoan(
      makeEnv(),
      USER_ID,
      request,
      repo,
    );

    expect(response.status).toBe(201);
    const body = (await response.json()) as { item: Record<string, unknown> };
    expect(body.item.branchVolumes).toEqual([
      {
        branchId: 1,
        branchName: '한국교원대학교도서관',
        volumes: 1,
        callNumber: '616.8526 B847ㅅㄱ',
      },
    ]);
    expect(JSON.parse(repo.items[0].branch_volumes)).toEqual([
      {
        branchId: 1,
        branchName: '한국교원대학교도서관',
        volumes: 1,
        callNumber: '616.8526 B847ㅅㄱ',
      },
    ]);
  });
});

describe('handleGetPlannedLoans', () => {
  it('returns sorted planned loans with parsed branches (TEST-loan-plan-002)', async () => {
    const repo = new FakePlannedRepo();
    repo.items = [
      {
        id: 1,
        user_id: USER_ID,
        library_biblio_id: 100,
        source: 'search',
        title: 'Old',
        author: 'A',
        publisher: null,
        year: '2023',
        isbn: null,
        cover_url: null,
        material_type: null,
        branch_volumes: '[{"branchId":1,"branchName":"본관","volumes":1}]',
        created_at: '2025-01-01T00:00:00.000Z',
        updated_at: '2025-01-01T00:00:00.000Z',
      },
      {
        id: 2,
        user_id: USER_ID,
        library_biblio_id: 200,
        source: 'new_books',
        title: 'New',
        author: 'B',
        publisher: 'Pub',
        year: '2024',
        isbn: '978...',
        cover_url: 'http://example.com',
        material_type: '단행본',
        branch_volumes:
          '[{"branchId":2,"branchName":"분관","volumes":3},{"branchId":1,"branchName":"본관","volumes":1}]',
        created_at: '2025-02-01T00:00:00.000Z',
        updated_at: '2025-02-01T00:00:00.000Z',
      },
    ];

    const response = await handleGetPlannedLoans(makeEnv(), USER_ID, repo);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = (await response.json()) as {
      items: Record<string, unknown>[];
    };
    expect(body.items).toHaveLength(2);
    expect(body.items[0]).toMatchObject({ title: 'New', libraryId: 200 });
    expect(body.items[0].branchVolumes).toEqual([
      { branchId: 2, branchName: '분관', volumes: 3 },
      { branchId: 1, branchName: '본관', volumes: 1 },
    ]);
  });
});

describe('handleDeletePlannedLoan', () => {
  it('deletes and returns success flag (TEST-loan-plan-003)', async () => {
    const repo = new FakePlannedRepo();
    const dismissalRepo = { markDismissed: vi.fn() };
    await repo.create(USER_ID, {
      library_biblio_id: 10,
      source: 'search',
      title: 'Delete me',
      author: 'A',
      publisher: null,
      year: null,
      isbn: null,
      cover_url: null,
      material_type: null,
      branch_volumes: '[]',
    });

    const response = await handleDeletePlannedLoan(
      makeEnv(),
      USER_ID,
      1,
      repo,
      dismissalRepo,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { success: boolean };
    expect(body.success).toBe(true);
    expect(repo.items).toHaveLength(0);
    expect(dismissalRepo.markDismissed).not.toHaveBeenCalled();

    const second = await handleDeletePlannedLoan(
      makeEnv(),
      USER_ID,
      99,
      repo,
      dismissalRepo,
    );
    const secondBody = (await second.json()) as { success: boolean };
    expect(secondBody.success).toBe(false);
    expect(dismissalRepo.markDismissed).not.toHaveBeenCalled();
  });

  it('records dismissal when deleting request_book source', async () => {
    const repo = new FakePlannedRepo();
    const dismissalRepo = { markDismissed: vi.fn() };

    await repo.create(USER_ID, {
      library_biblio_id: 55,
      source: 'request_book',
      title: '희망도서',
      author: '저자',
      publisher: null,
      year: null,
      isbn: null,
      cover_url: null,
      material_type: null,
      branch_volumes: '[]',
    });

    const response = await handleDeletePlannedLoan(
      makeEnv(),
      USER_ID,
      1,
      repo,
      dismissalRepo,
    );
    const body = (await response.json()) as { success: boolean };

    expect(body.success).toBe(true);
    expect(dismissalRepo.markDismissed).toHaveBeenCalledWith(USER_ID, 55);
  });

  it('does not delete or dismiss another user planned loan', async () => {
    const repo = new FakePlannedRepo();
    const dismissalRepo = { markDismissed: vi.fn() };
    await repo.create(USER_ID, {
      library_biblio_id: 55,
      source: 'request_book',
      title: '희망도서',
      author: '저자',
      publisher: null,
      year: null,
      isbn: null,
      cover_url: null,
      material_type: null,
      branch_volumes: '[]',
    });

    const response = await handleDeletePlannedLoan(
      makeEnv(),
      OTHER_USER_ID,
      1,
      repo,
      dismissalRepo,
    );
    const body = (await response.json()) as { success: boolean };

    expect(body.success).toBe(false);
    expect(repo.items).toHaveLength(1);
    expect(dismissalRepo.markDismissed).not.toHaveBeenCalled();
  });
});

describe('planned loans are scoped per user', () => {
  it('lists only the caller own planned loans', async () => {
    const repo = new FakePlannedRepo();
    await repo.create(USER_ID, {
      library_biblio_id: 10,
      source: 'search',
      title: 'Mine',
      author: 'A',
      publisher: null,
      year: null,
      isbn: null,
      cover_url: null,
      material_type: null,
      branch_volumes: '[]',
    });

    const response = await handleGetPlannedLoans(
      makeEnv(),
      OTHER_USER_ID,
      repo,
    );
    const body = (await response.json()) as { items: unknown[] };

    expect(body.items).toHaveLength(0);
  });
});
