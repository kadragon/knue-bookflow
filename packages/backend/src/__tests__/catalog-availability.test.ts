/**
 * Availability shown by GET /api/search and GET /api/planned-loans.
 * Only the library HTTP API is faked. The cache outlives a test, so each test
 * uses its own biblio ids.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetPlannedLoans } from '../handlers/planned-loans-handler';
import { handleSearchBooksApi } from '../handlers/search-handler';
import type { Env, LibraryItem, PlannedLoanRecord } from '../types';
import { AVAILABILITY_TTL_MS, MAX_AVAILABILITY_CACHE_SIZE } from '../utils';

const USER_ID = 7;

const onShelf: LibraryItem = {
  id: 1,
  circulationState: { code: 'READY', isCharged: false },
  dueDate: null,
};

function onLoan(dueDate: string, code = 'CHARGE'): LibraryItem {
  return { id: 2, circulationState: { code, isCharged: true }, dueDate };
}

const AVAILABLE = {
  status: 'available',
  totalItems: 1,
  availableItems: 1,
  earliestDueDate: null,
};

describe('catalog availability', () => {
  /** Library holdings by biblio id; an id without an entry answers 404. */
  let holdings: Map<number, LibraryItem[]>;
  let lookups: number[];
  let searchHits: number[];

  beforeEach(() => {
    holdings = new Map();
    lookups = [];
    searchHits = [];
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', async (url: string) => {
      const biblioId = Number(url.match(/\/biblios\/(\d+)\/items$/)?.[1]);
      if (!biblioId) {
        return Response.json({
          success: true,
          data: {
            list: searchHits.map((id) => ({
              id,
              titleStatement: `Book ${id}`,
              branchVolumes: [],
            })),
            totalCount: searchHits.length,
            isFuzzy: false,
          },
        });
      }
      lookups.push(biblioId);
      const items = holdings.get(biblioId);
      return items
        ? Response.json({ success: true, data: { '1': items } })
        : new Response('missing', { status: 404 });
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function availabilities(response: Response): Promise<unknown[]> {
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      items: { availability: unknown }[];
    };
    return body.items.map((item) => item.availability);
  }

  async function search(...ids: number[]): Promise<unknown[]> {
    searchHits = ids;
    return availabilities(
      await handleSearchBooksApi(
        new Request('https://example.com/api/search?query=book'),
      ),
    );
  }

  async function plannedLoans(...ids: number[]): Promise<unknown[]> {
    const records = ids.map((id) => ({
      id,
      library: 'knue',
      catalog_id: String(id),
      branch_volumes: '[]',
      created_at: '2025-01-01T00:00:00.000Z',
    })) as PlannedLoanRecord[];
    const repo = { findAll: async () => records } as unknown as Parameters<
      typeof handleGetPlannedLoans
    >[2];
    return availabilities(
      await handleGetPlannedLoans({} as Env, USER_ID, repo),
    );
  }

  it('never sends Sejong IDs to KNUE or returns cached KNUE availability for them', async () => {
    holdings.set(4001, [onShelf]);
    expect(await plannedLoans(4001)).toEqual([AVAILABLE]);
    const records = [
      { library: 'sejong', catalog_id: '4001' },
      { library: 'sejong', catalog_id: '4002' },
      { library: 'sejong', catalog_id: 'KMO202618999' },
      { library: 'knue', catalog_id: '004001' },
      { library: 'knue', catalog_id: '9007199254740993' },
    ] as PlannedLoanRecord[];
    const repo = { findAll: async () => records } as unknown as Parameters<
      typeof handleGetPlannedLoans
    >[2];
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    expect(
      await availabilities(
        await handleGetPlannedLoans({} as Env, USER_ID, repo),
      ),
    ).toEqual(records.map(() => null));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  describe.each([
    ['GET /api/search', search, 1000],
    ['GET /api/planned-loans', plannedLoans, 2000],
  ])('%s', (_route, request, base) => {
    it('reports the earliest Korean day across time zones', async () => {
      holdings.set(base + 5, [
        onLoan('2026-11-29T15:00:00Z'),
        onLoan('2026-12-01 00:00:00'),
      ]);

      expect(await request(base + 5)).toMatchObject([
        { earliestDueDate: '2026-11-30' },
      ]);
    });

    it('counts a copy on the shelf as available and hides due dates', async () => {
      holdings.set(base + 1, [
        // isCharged decides even when the code is not a known shelf code
        { ...onShelf, circulationState: { code: 'NEW', isCharged: false } },
        onLoan('2025-12-24 00:00:00'),
      ]);

      expect(await request(base + 1)).toEqual([
        {
          status: 'available',
          totalItems: 2,
          availableItems: 1,
          earliestDueDate: null,
        },
      ]);
    });

    it('reports the earliest due date when every copy is on loan', async () => {
      holdings.set(base + 2, [
        onLoan('2025-12-24 00:00:00'),
        onLoan('2025-12-20 00:00:00', 'LOAN'),
        onLoan('2025-12-22 00:00:00'),
      ]);

      expect(await request(base + 2)).toEqual([
        {
          status: 'loaned_out',
          totalItems: 3,
          availableItems: 0,
          earliestDueDate: '2025-12-20',
        },
      ]);
    });

    it('answers null for a failed lookup only, and retries it next time', async () => {
      holdings.set(base + 3, [onShelf]);

      expect(await request(base + 3, base + 4)).toEqual([AVAILABLE, null]);

      holdings.set(base + 4, [onShelf]);
      expect(await request(base + 3, base + 4)).toEqual([AVAILABLE, AVAILABLE]);
      expect(lookups).toEqual([base + 3, base + 4, base + 4]);
    });
  });

  it('shares one cache between both routes until the entry expires', async () => {
    vi.useFakeTimers();
    holdings.set(3001, [onShelf]);

    expect(await search(3001)).toEqual([AVAILABLE]);
    holdings.set(3001, [onLoan('2025-12-31')]);
    vi.advanceTimersByTime(AVAILABILITY_TTL_MS - 1);
    expect(await plannedLoans(3001)).toEqual([AVAILABLE]);
    expect(lookups).toEqual([3001]);

    vi.advanceTimersByTime(1);
    expect(await plannedLoans(3001)).toEqual([
      {
        status: 'loaned_out',
        totalItems: 1,
        availableItems: 0,
        earliestDueDate: '2025-12-31',
      },
    ]);
    expect(lookups).toEqual([3001, 3001]);
  });

  it('evicts the least recently used entry when the cache is full', async () => {
    const ids = Array.from(
      { length: MAX_AVAILABILITY_CACHE_SIZE },
      (_, i) => 10_000 + i,
    );
    for (const id of [...ids, 20_000]) holdings.set(id, [onShelf]);

    await plannedLoans(...ids);
    await plannedLoans(ids[0]); // now the most recently used
    await plannedLoans(20_000); // evicts ids[1]
    lookups = [];

    await plannedLoans(ids[0]);
    expect(lookups).toEqual([]);
    await plannedLoans(ids[1]);
    expect(lookups).toEqual([ids[1]]);
  });
});
