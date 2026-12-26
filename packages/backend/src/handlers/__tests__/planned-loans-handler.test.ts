/**
 * Planned Loans Handler Tests
 *
 * Trace: spec_id: SPEC-loan-plan-001, SPEC-loan-plan-002
 *        task_id: TASK-043, TASK-047, TASK-061
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createMigratedDatabase,
  createSqliteD1,
} from '../../__tests__/helpers/sqlite-d1';
import { PlannedLoanRepository } from '../../services/planned-loan-repository';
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

  async findByCatalogId(
    userId: number,
    library: PlannedLoanRecord['library'],
    catalogId: string,
  ): Promise<PlannedLoanRecord | null> {
    return (
      this.items.find(
        (i) =>
          i.user_id === userId &&
          i.library === library &&
          i.catalog_id === catalogId,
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
      library: 'knue',
      catalogId: '123',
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
      library: 'knue',
      catalogId: '123',
      source: 'search',
      title: '테스트 책',
      branchVolumes: payload.branchVolumes,
    });
    expect(repo.items).toHaveLength(1);
    expect(repo.items[0].catalog_id).toBe('123');
  });

  it('rejects duplicate catalogId in a library with 409 (TEST-loan-plan-001)', async () => {
    const repo = new FakePlannedRepo();
    await repo.create(USER_ID, {
      library: 'knue',
      catalog_id: '123',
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
        library: 'knue',
        catalogId: '123',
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
            library: 'knue',
            catalogId: '123',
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

  it('accepts cached KNUE clients without misclassifying mixed identities', async () => {
    const repo = new FakePlannedRepo();
    const add = (identity: object) =>
      handleCreatePlannedLoan(
        makeEnv(),
        USER_ID,
        new Request('http://localhost/api/planned-loans', {
          method: 'POST',
          body: JSON.stringify({
            ...identity,
            source: 'search',
            title: 'Book',
            author: 'A',
          }),
        }),
        repo,
      );

    expect((await add({ libraryId: 123 })).status).toBe(201);
    expect(repo.items[0]).toMatchObject({ library: 'knue', catalog_id: '123' });
    for (const identity of [
      { library: 'sejong', libraryId: 123 },
      { library: 'sejong', catalogId: '123', libraryId: 123 },
      { library: 'invalid', catalogId: '123' },
      { library: 'knue', catalogId: 123 },
      { library: 'sejong', catalogId: '  ' },
      { catalogId: '123' },
    ]) {
      expect((await add(identity)).status).toBe(400);
    }
    expect(repo.items).toHaveLength(1);
  });

  it('stores opaque IDs and cleans up only the matching user and library', async () => {
    const db = createMigratedDatabase();
    try {
      db.exec(
        "INSERT INTO users (id, email, access_sub) VALUES (2, 'member@example.com', 'member')",
      );
      const env = { ...makeEnv(), DB: createSqliteD1(db) };
      const repo = new PlannedLoanRepository(env.DB);
      const add = async (
        userId: number,
        library: string,
        catalogId: string,
      ) => {
        const response = await handleCreatePlannedLoan(
          env,
          userId,
          new Request('http://localhost/api/planned-loans', {
            method: 'POST',
            body: JSON.stringify({
              library,
              catalogId,
              source: 'search',
              title: 'Book',
              author: 'A',
            }),
          }),
        );
        expect(response.status).toBe(201);
        expect(await response.json()).toMatchObject({
          item: { library, catalogId },
        });
      };
      await add(1, 'knue', '123');
      await add(1, 'sejong', '123');
      await add(1, 'sejong', '00123');
      await add(1, 'sejong', 'KMO202618999');
      await add(2, 'knue', '123');
      expect(await repo.deleteByCatalogIds(1, 'knue', ['123'])).toBe(1);
      expect(await repo.findAllCatalogIds(1, 'knue')).toEqual([]);
      expect((await repo.findAllCatalogIds(1, 'sejong')).sort()).toEqual([
        '00123',
        '123',
        'KMO202618999',
      ]);
      expect(await repo.findAllCatalogIds(2, 'knue')).toEqual(['123']);
    } finally {
      db.close();
    }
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
    expect(body.message).toMatch(/library/);
  });

  it('accepts branch volumes that use id/name/volume shape (TEST-loan-plan-007)', async () => {
    const repo = new FakePlannedRepo();
    const request = new Request('http://localhost/api/planned-loans', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        library: 'knue',
        catalogId: '321',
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
        library: 'knue',
        catalog_id: '100',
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
        library: 'knue',
        catalog_id: '200',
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
    expect(body.items[0]).toMatchObject({
      title: 'New',
      library: 'knue',
      catalogId: '200',
    });
    expect(body.items[0].branchVolumes).toEqual([
      { branchId: 2, branchName: '분관', volumes: 3 },
      { branchId: 1, branchName: '본관', volumes: 1 },
    ]);
  });
});

describe('handleDeletePlannedLoan', () => {
  let db: ReturnType<typeof createMigratedDatabase>;
  let env: Env;

  beforeEach(() => {
    db = createMigratedDatabase();
    env = { ...makeEnv(), DB: createSqliteD1(db) };
    db.exec(`INSERT INTO planned_loans (id, user_id, library, catalog_id, source, title, author)
      VALUES (1, 1, 'knue', '10', 'search', 'Delete me', 'A'),
             (2, 1, 'knue', '55', 'request_book', 'Requested', 'B')`);
  });

  afterEach(() => db.close());

  function dismissals() {
    return db
      .prepare(
        'SELECT user_id, library, catalog_id FROM planned_loan_dismissals',
      )
      .all();
  }

  it('deletes and returns success flag (TEST-loan-plan-003)', async () => {
    const response = await handleDeletePlannedLoan(env, 1, 1);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(
      db.prepare('SELECT id FROM planned_loans WHERE id = 1').get(),
    ).toBeUndefined();
    expect(dismissals()).toEqual([]);

    const second = await handleDeletePlannedLoan(env, 1, 99);
    expect(await second.json()).toEqual({ success: false });
    expect(dismissals()).toEqual([]);
  });

  it('records dismissal when deleting request_book source', async () => {
    const response = await handleDeletePlannedLoan(env, 1, 2);
    expect(await response.json()).toEqual({ success: true });
    expect(dismissals()).toEqual([
      { user_id: 1, library: 'knue', catalog_id: '55' },
    ]);

    const add = await handleCreatePlannedLoan(
      env,
      1,
      new Request('http://localhost/api/planned-loans', {
        method: 'POST',
        body: JSON.stringify({
          library: 'knue',
          catalogId: '55',
          source: 'request_book',
          title: 'Requested',
          author: 'B',
        }),
      }),
    );
    expect(add.status).toBe(201);
  });

  it('does not delete or dismiss another user planned loan', async () => {
    const response = await handleDeletePlannedLoan(env, OTHER_USER_ID, 2);
    expect(await response.json()).toEqual({ success: false });
    expect(
      db.prepare('SELECT id FROM planned_loans WHERE id = 2').get(),
    ).toEqual({ id: 2 });
    expect(dismissals()).toEqual([]);
  });
});

describe('planned loans are scoped per user', () => {
  it('lists only the caller own planned loans', async () => {
    const repo = new FakePlannedRepo();
    await repo.create(USER_ID, {
      library: 'knue',
      catalog_id: '10',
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
