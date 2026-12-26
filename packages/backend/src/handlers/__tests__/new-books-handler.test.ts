import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NewBooksResponse } from '../../types';
import { parsePublication } from '../../utils';
import { handleNewBooksApi } from '../new-books-handler';

const mockSejong = vi.hoisted(() => vi.fn());
vi.mock('../../services/sejong-catalog', () => ({
  fetchSejongCatalog: mockSejong,
}));

// Mock services
const mockGetNewBooks = vi.fn();

vi.mock('../../services', () => ({
  createLibraryClient: () => ({
    getNewBooks: mockGetNewBooks,
  }),
}));

describe('New Books Handler', () => {
  describe('parsePublication', () => {
    it('should extract publisher and year from standard format', () => {
      const result = parsePublication('서울 :진선아이,2024');
      expect(result).toEqual({ publisher: '진선아이', year: '2024' });
    });

    it('should handle spaces around separators', () => {
      const result = parsePublication('서울 : 진선아이 , 2024 ');
      expect(result).toEqual({ publisher: '진선아이', year: '2024' });
    });

    it('should handle publisher with commas', () => {
      const result = parsePublication('서울 :A, B출판사,2024');
      expect(result).toEqual({ publisher: 'A, B출판사', year: '2024' });
    });

    it('should handle missing year', () => {
      const result = parsePublication('서울 :진선아이');
      expect(result).toEqual({ publisher: '진선아이', year: null });
    });

    it('should return nulls for empty string', () => {
      const result = parsePublication('');
      expect(result).toEqual({ publisher: null, year: null });
    });

    it('should return nulls for invalid format', () => {
      const result = parsePublication('Just a string');
      expect(result).toEqual({ publisher: null, year: null });
    });
  });

  describe('handleNewBooksApi', () => {
    beforeEach(() => {
      vi.clearAllMocks();
    });

    it.each([30, 60, 90])(
      'pages Sejong for %i days and passes through opaque IDs',
      async (days) => {
        const items = [
          { library: 'sejong', id: 'KMO000000001', availability: null },
        ];
        mockSejong.mockResolvedValueOnce({ items, totalCount: 11 });
        const response = await handleNewBooksApi(
          new Request(
            `http://localhost/api/new-books?library=sejong&days=${days}&max=10&offset=10`,
          ),
        );
        expect(mockSejong).toHaveBeenCalledWith({ days, offset: 10 });
        expect(mockGetNewBooks).not.toHaveBeenCalled();
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          items,
          meta: {
            count: 1,
            totalCount: 11,
            offset: 10,
            max: 10,
            days,
            hasMore: false,
          },
        });
      },
    );

    it('keeps a verified empty Sejong page distinct from upstream failure', async () => {
      const request = new Request(
        'http://localhost/api/new-books?library=sejong',
      );
      mockSejong
        .mockResolvedValueOnce({ items: [], totalCount: 0 })
        .mockRejectedValueOnce(new Error('raw upstream details'));
      const empty = await handleNewBooksApi(request);
      expect(empty.status).toBe(200);
      expect(await empty.json()).toMatchObject({
        items: [],
        meta: { totalCount: 0, hasMore: false },
      });
      const failed = await handleNewBooksApi(request);
      expect(failed.status).toBe(502);
      expect(await failed.json()).toEqual({
        error: 'Failed to fetch new books',
      });
      expect(mockGetNewBooks).not.toHaveBeenCalled();
    });

    it.each([
      'library=unknown',
      'library=sejong&days=180',
      'library=sejong&max=50',
      'library=sejong&offset=5',
      'library=sejong&offset=10abc',
    ])(
      'rejects invalid catalog parameters (%s) before fetching',
      async (params) => {
        const response = await handleNewBooksApi(
          new Request(`http://localhost/api/new-books?${params}`),
        );
        expect(response.status).toBe(400);
        expect(mockSejong).not.toHaveBeenCalled();
        expect(mockGetNewBooks).not.toHaveBeenCalled();
      },
    );

    it('uses one KST date range for the query and metadata at midnight', async () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date('2025-12-31T15:00:00Z'));
        mockGetNewBooks.mockResolvedValueOnce({
          data: { totalCount: 0, list: [] },
        });
        const request = new Request('http://localhost/api/new-books?days=1');
        const response = await handleNewBooksApi(request);

        expect(mockGetNewBooks).toHaveBeenLastCalledWith(
          '2025-12-31',
          '2026-01-01',
          50,
          0,
        );
        expect(await response.json()).toMatchObject({
          meta: { fromDate: '2025-12-31', toDate: '2026-01-01', days: 1 },
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it('should return new books with default parameters (TEST-new-books-002, TEST-new-books-003)', async () => {
      const request = new Request('http://localhost/api/new-books');
      mockGetNewBooks.mockResolvedValue({
        success: true,
        code: 'OK',
        message: '',
        data: {
          isFuzzy: false,
          totalCount: 1,
          offset: 0,
          max: 50,
          list: [
            {
              id: 1,
              titleStatement: 'Book Title',
              author: 'Author',
              publication: 'Seoul : Publisher, 2024',
              isbn: '1234567890',
              thumbnailUrl: 'http://example.com/cover.jpg',
              biblioType: { name: 'Book' },
              branchVolumes: [],
            },
          ],
        },
      });

      const response = await handleNewBooksApi(request);
      expect(response.status).toBe(200);

      const body = (await response.json()) as NewBooksResponse & {
        error?: string;
      };
      expect(body.items).toHaveLength(1);
      expect(body.items[0]).toEqual({
        library: 'knue',
        id: 1,
        title: 'Book Title',
        author: 'Author',
        publisher: 'Publisher',
        year: '2024',
        coverUrl: 'http://example.com/cover.jpg',
        isbn: '1234567890',
        materialType: 'Book',
        publication: 'Seoul : Publisher, 2024',
        branchVolumes: [],
      });
      expect(body.meta.days).toBe(30); // Default changed from 90 to 30
      expect(body.meta.max).toBe(50); // Default
      expect(body.meta.offset).toBe(0); // Default
      expect(body.meta.totalCount).toBe(1);
      expect(body.meta.hasMore).toBe(false);
    });

    it('normalizes branch volumes with id/name/volume shape (TEST-loan-plan-007)', async () => {
      const request = new Request('http://localhost/api/new-books');
      mockGetNewBooks.mockResolvedValue({
        success: true,
        code: 'OK',
        message: '',
        data: {
          isFuzzy: false,
          totalCount: 1,
          offset: 0,
          max: 50,
          list: [
            {
              id: 2,
              titleStatement: 'Another Book',
              author: 'Author',
              publication: 'Seoul : Publisher, 2024',
              isbn: '1234567890',
              thumbnailUrl: 'http://example.com/cover.jpg',
              biblioType: { name: 'Book' },
              branchVolumes: [
                {
                  id: 10,
                  name: '본관',
                  volume: '616.85 B123',
                  cState: '대출가능',
                  cStateCode: 'READY',
                  hasItem: true,
                },
              ],
            },
          ],
        },
      });

      const response = await handleNewBooksApi(request);
      const body = (await response.json()) as NewBooksResponse & {
        error?: string;
      };

      expect(body.items[0].branchVolumes).toEqual([
        {
          branchId: 10,
          branchName: '본관',
          volumes: 1,
          callNumber: '616.85 B123',
        },
      ]);
    });

    it('should respect days and max parameters', async () => {
      const request = new Request(
        'http://localhost/api/new-books?library=knue&days=60&max=10',
      );
      mockGetNewBooks.mockResolvedValue({
        success: true,
        code: 'OK',
        message: '',
        data: {
          isFuzzy: false,
          totalCount: 0,
          offset: 0,
          max: 10,
          list: [],
        },
      });

      const response = await handleNewBooksApi(request);
      expect(response.status).toBe(200);

      const body = (await response.json()) as NewBooksResponse & {
        error?: string;
      };
      expect(body.meta.days).toBe(60);

      expect(mockGetNewBooks).toHaveBeenCalledWith(
        expect.any(String), // fromDate
        expect.any(String), // toDate
        10, // max
        0, // offset (default)
      );
    });

    it('should validate days parameter', async () => {
      const request = new Request('http://localhost/api/new-books?days=400');
      const response = await handleNewBooksApi(request);
      expect(response.status).toBe(400);
      const body = (await response.json()) as NewBooksResponse & {
        error?: string;
      };
      expect(body.error).toContain('Invalid days parameter');
    });

    it('should validate max parameter', async () => {
      const request = new Request('http://localhost/api/new-books?max=200');
      const response = await handleNewBooksApi(request);
      expect(response.status).toBe(400);
      const body = (await response.json()) as NewBooksResponse & {
        error?: string;
      };
      expect(body.error).toContain('Invalid max parameter');
    });

    it('should handle library client errors', async () => {
      const request = new Request('http://localhost/api/new-books');
      mockGetNewBooks.mockRejectedValue(new Error('Library API failed'));

      const response = await handleNewBooksApi(request);
      expect(response.status).toBe(500);
      const body = (await response.json()) as NewBooksResponse & {
        error?: string;
      };
      expect(body.error).toBe('Failed to fetch new books');
    });

    it('should correctly map inconsistent branchVolumes', async () => {
      const request = new Request('http://localhost/api/new-books');
      mockGetNewBooks.mockResolvedValue({
        success: true,
        code: 'OK',
        message: '',
        data: {
          isFuzzy: false,
          totalCount: 1,
          offset: 0,
          max: 50,
          list: [
            {
              id: 1,
              titleStatement: 'Book',
              author: 'Author',
              publication: 'Pub, 2024',
              biblioType: { name: 'Book' },
              branchVolumes: [
                { id: 10, name: 'Main Lib', volume: 5 }, // Inconsistent keys
                { branchId: 20, branchName: 'Branch Lib', volumes: 3 }, // Standard keys
              ],
            },
          ],
        },
      });

      const response = await handleNewBooksApi(request);
      const body = (await response.json()) as NewBooksResponse & {
        error?: string;
      };

      expect(body.items[0].branchVolumes).toEqual([
        { branchId: 10, branchName: 'Main Lib', volumes: 5, callNumber: null },
        {
          branchId: 20,
          branchName: 'Branch Lib',
          volumes: 3,
          callNumber: null,
        },
      ]);
    });

    it('should preserve callNumber when provided explicitly', async () => {
      const request = new Request('http://localhost/api/new-books');
      mockGetNewBooks.mockResolvedValue({
        success: true,
        code: 'OK',
        message: '',
        data: {
          isFuzzy: false,
          totalCount: 1,
          offset: 0,
          max: 50,
          list: [
            {
              id: 3,
              titleStatement: 'CallNumber Book',
              author: 'Author',
              publication: 'Pub, 2024',
              isbn: '1234567890',
              thumbnailUrl: null,
              biblioType: { name: 'Book' },
              branchVolumes: [
                {
                  branchId: 30,
                  branchName: '법학도서관',
                  volumes: 2,
                  callNumber: '345.01 C123c',
                },
              ],
            },
          ],
        },
      });

      const response = await handleNewBooksApi(request);
      const body = (await response.json()) as NewBooksResponse & {
        error?: string;
      };

      expect(body.items[0].branchVolumes).toEqual([
        {
          branchId: 30,
          branchName: '법학도서관',
          volumes: 2,
          callNumber: '345.01 C123c',
        },
      ]);
    });

    it('should validate offset parameter (TEST-new-books-006)', async () => {
      const request = new Request('http://localhost/api/new-books?offset=-1');
      const response = await handleNewBooksApi(request);
      expect(response.status).toBe(400);
      const body = (await response.json()) as NewBooksResponse & {
        error?: string;
      };
      expect(body.error).toContain('Invalid offset parameter');
    });

    it('should return hasMore=true when more results available (TEST-new-books-008)', async () => {
      const request = new Request('http://localhost/api/new-books?max=10');
      mockGetNewBooks.mockResolvedValue({
        success: true,
        code: 'OK',
        message: '',
        data: {
          isFuzzy: false,
          totalCount: 100,
          offset: 0,
          max: 10,
          list: Array.from({ length: 10 }, (_, i) => ({
            id: i + 1,
            titleStatement: `Book ${i + 1}`,
            author: 'Author',
            publication: 'Pub, 2024',
            biblioType: { name: 'Book' },
            branchVolumes: [],
          })),
        },
      });

      const response = await handleNewBooksApi(request);
      const body = (await response.json()) as NewBooksResponse & {
        error?: string;
      };

      expect(body.meta.hasMore).toBe(true);
      expect(body.meta.totalCount).toBe(100);
      expect(body.meta.offset).toBe(0);
      expect(body.items).toHaveLength(10);
    });

    it('should return hasMore=false when no more results (TEST-new-books-009)', async () => {
      const request = new Request(
        'http://localhost/api/new-books?offset=90&max=50',
      );
      mockGetNewBooks.mockResolvedValue({
        success: true,
        code: 'OK',
        message: '',
        data: {
          isFuzzy: false,
          totalCount: 100,
          offset: 90,
          max: 50,
          list: Array.from({ length: 10 }, (_, i) => ({
            id: i + 91,
            titleStatement: `Book ${i + 91}`,
            author: 'Author',
            publication: 'Pub, 2024',
            biblioType: { name: 'Book' },
            branchVolumes: [],
          })),
        },
      });

      const response = await handleNewBooksApi(request);
      const body = (await response.json()) as NewBooksResponse & {
        error?: string;
      };

      expect(body.meta.hasMore).toBe(false);
      expect(body.meta.totalCount).toBe(100);
      expect(body.meta.offset).toBe(90);
      expect(body.items).toHaveLength(10);
    });

    it('should handle offset parameter correctly', async () => {
      const request = new Request(
        'http://localhost/api/new-books?offset=50&max=20',
      );
      mockGetNewBooks.mockResolvedValue({
        success: true,
        code: 'OK',
        message: '',
        data: {
          isFuzzy: false,
          totalCount: 150,
          offset: 50,
          max: 20,
          list: [],
        },
      });

      const response = await handleNewBooksApi(request);
      expect(response.status).toBe(200);

      expect(mockGetNewBooks).toHaveBeenCalledWith(
        expect.any(String), // fromDate
        expect.any(String), // toDate
        20, // max
        50, // offset
      );
    });
  });
});
