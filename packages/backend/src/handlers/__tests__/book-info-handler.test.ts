import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookInfo, Env } from '../../types';
import { handleGetBookByIsbn } from '../book-info-handler';

// Mock Kakao client
const mockKakaoClient = {
  lookupByIsbn: vi.fn(),
};

vi.mock('../../services', () => ({
  createKakaoClient: () => mockKakaoClient,
}));

describe('Book Info Handler', () => {
  const env = {
    KAKAO_REST_API_KEY: 'test-api-key',
  } as unknown as Env;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('handleGetBookByIsbn', () => {
    afterEach(() => vi.unstubAllGlobals());
    it.each([200, 404])(
      'shares only definitive %i responses across visits',
      async (status) => {
        const entries = new Map<string, Response>();
        const cache = {
          match: async (key: string) => entries.get(key)?.clone(),
          put: async (key: string, res: Response) => entries.set(key, res),
        };
        vi.stubGlobal('caches', { open: async () => cache });
        mockKakaoClient.lookupByIsbn
          .mockRejectedValueOnce(new Error('timeout'))
          .mockResolvedValueOnce(
            status === 200
              ? { coverUrl: 'https://example.com/book.jpg' }
              : null,
          );
        const lookup = (isbn: string) =>
          handleGetBookByIsbn(env, isbn, 'https://books.example');
        expect((await lookup('9781234567890')).status).toBe(502);
        expect(entries.size).toBe(0);
        const first = await lookup('978-1234567890');
        expect(first.status).toBe(status);
        const second = await lookup('9781234567890');
        expect(second.status).toBe(status);
        expect(await second.json()).toEqual(await first.json());
        expect(mockKakaoClient.lookupByIsbn).toHaveBeenCalledTimes(2);
      },
    );

    it('should return book information when found', async () => {
      const mockBookInfo: BookInfo = {
        isbn: '1234567890',
        title: 'Test Book',
        author: 'Test Author',
        publisher: 'Test Publisher',
        pubDate: '2023-01-01',
        isbn13: '9781234567890',
        coverUrl: 'https://example.com/cover.jpg',
        description: 'Test description',
      };

      mockKakaoClient.lookupByIsbn.mockResolvedValue(mockBookInfo);

      const response = await handleGetBookByIsbn(
        env,
        '9781234567890',
        'https://books.example',
      );
      expect(response.status).toBe(200);

      const body = (await response.json()) as {
        book?: BookInfo;
        error?: string;
      };
      expect(body.book).toEqual(mockBookInfo);
      expect(mockKakaoClient.lookupByIsbn).toHaveBeenCalledWith(
        '9781234567890',
      );
    });

    it('should return 404 when book not found', async () => {
      mockKakaoClient.lookupByIsbn.mockResolvedValue(null);

      const response = await handleGetBookByIsbn(
        env,
        '9999999999999',
        'https://books.example',
      );
      expect(response.status).toBe(404);

      const body = (await response.json()) as {
        book?: BookInfo;
        error?: string;
      };
      expect(body.error).toBe('Book not found');
      expect(body.book).toBeUndefined();
    });

    it('should return 502 when the Kakao API throws an error', async () => {
      const errorMessage = 'API connection failed';
      mockKakaoClient.lookupByIsbn.mockRejectedValue(new Error(errorMessage));

      const response = await handleGetBookByIsbn(
        env,
        '9781234567890',
        'https://books.example',
      );
      expect(response.status).toBe(502);

      const body = (await response.json()) as {
        book?: BookInfo;
        error?: string;
      };
      expect(body.error).toBe('Failed to fetch book information');
      expect(body.book).toBeUndefined();
    });

    it('should handle non-Error exceptions', async () => {
      mockKakaoClient.lookupByIsbn.mockRejectedValue('Unknown error type');

      const response = await handleGetBookByIsbn(
        env,
        '9781234567890',
        'https://books.example',
      );
      expect(response.status).toBe(502);

      const body = (await response.json()) as {
        book?: BookInfo;
        error?: string;
      };
      expect(body.error).toBe('Failed to fetch book information');
    });

    it('should have proper Content-Type header', async () => {
      const mockBookInfo: BookInfo = {
        isbn: '1234567890',
        title: 'Test Book',
        author: 'Test Author',
        publisher: 'Test Publisher',
        pubDate: '2023-01-01',
        isbn13: '9781234567890',
        description: 'Test description',
        coverUrl: 'https://example.com/cover.jpg',
      };

      mockKakaoClient.lookupByIsbn.mockResolvedValue(mockBookInfo);

      const response = await handleGetBookByIsbn(
        env,
        '9781234567890',
        'https://books.example',
      );
      expect(response.headers.get('Content-Type')).toBe('application/json');
    });
  });
});
