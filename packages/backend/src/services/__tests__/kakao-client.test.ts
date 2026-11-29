/**
 * Kakao client tests
 * Trace: spec_id: SPEC-bookinfo-001, SPEC-backend-refactor-001, task_id: TASK-009, TASK-032, TASK-072
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Charge } from '../../types';
import {
  __clearKakaoIsbnCache,
  __clearKakaoKeywordCache,
  fetchNewBooksInfo,
  formatKakaoPubDate,
  identifyNewBooks,
  KakaoClient,
  parseKakaoIsbn,
} from '../kakao-client';

// Mock fetch globally
const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

// Helper to create mock charge
function createMockCharge(chargeDate: string, id = 1): Charge {
  return {
    id,
    barcode: '123',
    biblio: {
      id: 1,
      titleStatement: 'Test Book',
      isbn: '9781234567890',
      thumbnail: null,
    },
    branch: {
      id: 1,
      name: 'Test Library',
      alias: 'Test',
      libraryCode: '123456',
      sortOrder: 1,
    },
    callNo: '000',
    chargeDate,
    dueDate: '2025-01-15',
    overdueDays: 0,
    renewCnt: 0,
    holdCnt: 0,
    isMediaCharge: false,
    supplementNote: null,
    isRenewed: false,
    isRenewable: true,
  };
}

const sampleDoc = {
  title: 'Clean Code',
  contents: 'A handbook of agile software craftsmanship',
  url: 'https://search.daum.net/search?w=bookpage&bookId=1',
  isbn: '0132350882 9780132350884',
  datetime: '2008-08-01T00:00:00.000+09:00',
  authors: ['Robert C. Martin', 'Another Author'],
  publisher: 'Prentice Hall',
  thumbnail: 'https://example.com/cover.jpg',
};

function mockDocsOnce(documents: unknown[], pageable = documents.length) {
  mockFetch.mockResolvedValueOnce({
    ok: true,
    json: async () => ({
      meta: {
        total_count: pageable,
        pageable_count: pageable,
        is_end: true,
      },
      documents,
    }),
  });
}

describe('parseKakaoIsbn', () => {
  it('splits "isbn10 isbn13"', () => {
    expect(parseKakaoIsbn('0132350882 9780132350884')).toEqual({
      isbn: '0132350882',
      isbn13: '9780132350884',
    });
  });

  it('derives the ISBN-13 when only an ISBN-10 is present', () => {
    expect(parseKakaoIsbn('8966262473')).toEqual({
      isbn: '8966262473',
      isbn13: '9788966262472',
    });
  });

  it('handles an empty isbn10 (leading space)', () => {
    expect(parseKakaoIsbn(' 9788966262472')).toEqual({
      isbn: '',
      isbn13: '9788966262472',
    });
  });

  it('handles a lone isbn10 and empty input', () => {
    expect(parseKakaoIsbn('')).toEqual({ isbn: '', isbn13: '' });
  });
});

describe('formatKakaoPubDate', () => {
  it('keeps the KST calendar date from the ISO datetime', () => {
    expect(formatKakaoPubDate('2014-05-19T00:00:00.000+09:00')).toBe(
      '2014-05-19',
    );
  });

  it('returns an empty string for missing or malformed input', () => {
    expect(formatKakaoPubDate('')).toBe('');
    expect(formatKakaoPubDate(undefined)).toBe('');
    expect(formatKakaoPubDate('not-a-date')).toBe('');
  });
});

describe('KakaoClient', () => {
  let client: KakaoClient;

  beforeEach(() => {
    __clearKakaoIsbnCache();
    client = new KakaoClient('test-api-key');
    mockFetch.mockReset();
  });

  describe('lookupByIsbn', () => {
    it('maps a Kakao document to BookInfo', async () => {
      mockDocsOnce([sampleDoc]);

      const bookInfo = await client.lookupByIsbn('9780132350884');

      expect(bookInfo).toEqual({
        isbn: '0132350882',
        isbn13: '9780132350884',
        title: 'Clean Code',
        author: 'Robert C. Martin, Another Author',
        publisher: 'Prentice Hall',
        pubDate: '2008-08-01',
        description: 'A handbook of agile software craftsmanship',
        coverUrl: 'https://example.com/cover.jpg',
      });
      expect(bookInfo?.tableOfContents).toBeUndefined();
    });

    it('sends target=isbn with the KakaoAK authorization header', async () => {
      mockDocsOnce([sampleDoc]);

      await client.lookupByIsbn('9780132350884');

      const [url, init] = mockFetch.mock.calls[0];
      expect(url).toContain('https://dapi.kakao.com/v3/search/book?');
      expect(url).toContain('target=isbn');
      expect(url).toContain('query=9780132350884');
      expect(init.headers).toEqual({ Authorization: 'KakaoAK test-api-key' });
      expect(init.signal).toBeInstanceOf(AbortSignal);
    });

    it('prefers the document whose ISBN matches the query', async () => {
      mockDocsOnce([
        { ...sampleDoc, title: 'Other', isbn: '1111111111 1111111111111' },
        sampleDoc,
      ]);

      const bookInfo = await client.lookupByIsbn('9780132350884');

      expect(bookInfo?.title).toBe('Clean Code');
    });

    it('matches the ISBN-10 counterpart of an ISBN-13 query', async () => {
      mockDocsOnce([sampleDoc]);

      const bookInfo = await client.lookupByIsbn('0132350882');

      expect(bookInfo?.title).toBe('Clean Code');
    });

    it('does not accept a different edition as the requested ISBN', async () => {
      mockDocsOnce([
        { ...sampleDoc, title: 'Other', isbn: '1111111111 9781111111111' },
      ]);

      const bookInfo = await client.lookupByIsbn('9780132350884');

      expect(bookInfo).toBeNull();
    });

    it('ignores whitespace around the ISBN', async () => {
      mockDocsOnce([sampleDoc]);

      const bookInfo = await client.lookupByIsbn('9780132350884 ');

      expect(bookInfo?.title).toBe('Clean Code');
      expect(mockFetch.mock.calls[0][0]).toContain('query=9780132350884');
    });

    it('returns null for empty ISBN without fetching', async () => {
      const bookInfo = await client.lookupByIsbn('');

      expect(bookInfo).toBeNull();
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('returns null and caches the result when the book is not found', async () => {
      mockDocsOnce([]);

      const first = await client.lookupByIsbn('0000000000');
      const second = await client.lookupByIsbn('0000000000');

      expect(first).toBeNull();
      expect(second).toBeNull();
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('throws on a non-ok response and does not cache the failure', async () => {
      mockFetch.mockResolvedValueOnce({ ok: false, status: 500 });
      mockDocsOnce([sampleDoc]);

      await expect(client.lookupByIsbn('9780132350884')).rejects.toThrow(
        /ISBN lookup error: 500/,
      );
      const retry = await client.lookupByIsbn('9780132350884');

      expect(retry?.title).toBe('Clean Code');
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('throws on an error body instead of treating it as not found', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          errorType: 'AccessDeniedError',
          message: 'wrong appKey',
        }),
      });

      await expect(client.lookupByIsbn('9780132350884')).rejects.toThrow(
        /AccessDeniedError/,
      );

      // Not cached: the next call hits the API again.
      mockDocsOnce([sampleDoc]);
      await expect(
        client.lookupByIsbn('9780132350884'),
      ).resolves.not.toBeNull();
    });

    it('cleans hyphens from the ISBN', async () => {
      mockDocsOnce([sampleDoc]);

      await client.lookupByIsbn('978-0-13-235088-4');

      expect(mockFetch.mock.calls[0][0]).toContain('query=9780132350884');
    });

    it('throws a timeout error and does not cache it', async () => {
      vi.useFakeTimers();

      mockFetch.mockImplementationOnce((_url: string, init?: RequestInit) => {
        return new Promise((_resolve, reject) => {
          const signal = init?.signal as AbortSignal | undefined;
          if (signal) {
            signal.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'));
            });
          }
        });
      });

      const promise = client.lookupByIsbn('9780132350884', 50);
      const assertion = expect(promise).rejects.toThrow(/timeout after 50ms/);
      await vi.advanceTimersByTimeAsync(50);
      await assertion;

      vi.useRealTimers();

      mockDocsOnce([sampleDoc]);
      await expect(
        client.lookupByIsbn('9780132350884'),
      ).resolves.not.toBeNull();
    });

    it('caches successful lookups within TTL', async () => {
      mockDocsOnce([sampleDoc]);

      const cachedClient = new KakaoClient('test-api-key', 1000);
      const first = await cachedClient.lookupByIsbn('9780132350884');
      const second = await cachedClient.lookupByIsbn('9780132350884');

      expect(first).not.toBeNull();
      expect(second).toEqual(first);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('refetches after cache TTL expires', async () => {
      vi.useFakeTimers();

      mockDocsOnce([{ ...sampleDoc, title: 'First' }]);
      mockDocsOnce([{ ...sampleDoc, title: 'Second' }]);

      const cachedClient = new KakaoClient('test-api-key', 10);
      const first = await cachedClient.lookupByIsbn('9780132350884');

      await vi.advanceTimersByTimeAsync(11);

      const second = await cachedClient.lookupByIsbn('9780132350884');

      expect(first?.title).toBe('First');
      expect(second?.title).toBe('Second');
      expect(mockFetch).toHaveBeenCalledTimes(2);

      vi.useRealTimers();
    });

    it('shares the cache across KakaoClient instances', async () => {
      mockDocsOnce([sampleDoc]);

      const first = await new KakaoClient('test-api-key').lookupByIsbn(
        '9780132350884',
      );
      const second = await new KakaoClient('test-api-key').lookupByIsbn(
        '9780132350884',
      );

      expect(first?.title).toBe('Clean Code');
      expect(second?.title).toBe('Clean Code');
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });
});

describe('fetchNewBooksInfo', () => {
  it('should limit concurrency and keep result order', async () => {
    vi.useFakeTimers();

    let inFlight = 0;
    let maxInFlight = 0;
    const lookupByIsbn = vi.fn(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight -= 1;
      return {
        isbn: '9780132350884',
        isbn13: '9780132350884',
        title: 'Test',
        author: 'Author',
        publisher: 'Publisher',
        pubDate: '2025-01-01',
        description: 'Desc',
        coverUrl: 'https://example.com/cover.jpg',
        tableOfContents: undefined,
      };
    });

    const mockClient = { lookupByIsbn } as unknown as KakaoClient;
    const charges = Array.from({ length: 25 }, (_value, index) =>
      createMockCharge('2025-01-15', index + 1),
    );

    const promise = fetchNewBooksInfo(mockClient, charges, 10);
    await vi.runAllTimersAsync();

    const results = await promise;

    expect(results).toHaveLength(25);
    expect(results[0]?.charge.id).toBe(1);
    expect(results[24]?.charge.id).toBe(25);
    expect(maxInFlight).toBeLessThanOrEqual(10);

    vi.useRealTimers();
  });

  it('should return null bookInfo for failed lookups', async () => {
    const lookupByIsbn = vi
      .fn()
      .mockResolvedValueOnce({
        isbn: '1',
        isbn13: '1',
        title: 'Ok',
        author: 'Author',
        publisher: 'Publisher',
        pubDate: '2025-01-01',
        description: 'Desc',
        coverUrl: 'https://example.com/cover.jpg',
        tableOfContents: undefined,
      })
      .mockRejectedValueOnce(new Error('boom'));

    const mockClient = { lookupByIsbn } as unknown as KakaoClient;
    const charges = [
      createMockCharge('2025-01-15', 1),
      createMockCharge('2025-01-15', 2),
    ];

    const results = await fetchNewBooksInfo(mockClient, charges, 10);

    expect(results).toHaveLength(2);
    expect(results[0]?.bookInfo).not.toBeNull();
    expect(results[1]?.bookInfo).toBeNull();
  });
});

describe('identifyNewBooks', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-01-15'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should identify books charged today', () => {
    const charges = [
      createMockCharge('2025-01-15', 1), // today
      createMockCharge('2025-01-14', 2), // yesterday
      createMockCharge('2025-01-15', 3), // today
    ];

    const newBooks = identifyNewBooks(charges);

    expect(newBooks).toHaveLength(2);
    expect(newBooks.map((b) => b.id)).toEqual([1, 3]);
  });

  it('should return empty array when no new books', () => {
    const charges = [
      createMockCharge('2025-01-14', 1),
      createMockCharge('2025-01-10', 2),
    ];

    const newBooks = identifyNewBooks(charges);

    expect(newBooks).toHaveLength(0);
  });
});

describe('KakaoClient.searchByKeyword', () => {
  let client: KakaoClient;

  beforeEach(() => {
    __clearKakaoKeywordCache();
    client = new KakaoClient('test-api-key');
    mockFetch.mockReset();
  });

  it('builds the search request and returns documents + pageable count', async () => {
    mockDocsOnce([sampleDoc, { ...sampleDoc, isbn: ' 9788960777330' }], 42);

    const { items, totalResults } = await client.searchByKeyword(
      '클린 코드',
      10,
      0,
    );

    expect(items).toHaveLength(2);
    expect(items[0].isbn).toBe('0132350882 9780132350884');
    expect(totalResults).toBe(42);

    const [calledUrl, init] = mockFetch.mock.calls[0];
    expect(calledUrl).toContain('https://dapi.kakao.com/v3/search/book?');
    expect(calledUrl).not.toContain('target=');
    expect(calledUrl).toContain('size=10');
    expect(calledUrl).toContain('page=1');
    expect(init.headers).toEqual({ Authorization: 'KakaoAK test-api-key' });
  });

  it('caches results and skips a second fetch for the same query', async () => {
    mockDocsOnce([], 0);

    await client.searchByKeyword('foo', 10, 0);
    await client.searchByKeyword('foo', 10, 0);

    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('maps offset to a 1-based page', async () => {
    mockDocsOnce([], 0);

    await client.searchByKeyword('bar', 10, 20);

    expect(mockFetch.mock.calls[0][0]).toContain('page=3'); // floor(20/10) + 1
  });

  it('returns an empty result for a blank query without fetching', async () => {
    const result = await client.searchByKeyword('   ', 10, 0);

    expect(result).toEqual({ items: [], totalResults: 0 });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('throws on a non-ok upstream response', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({}),
    });

    await expect(client.searchByKeyword('boom', 10, 0)).rejects.toThrow(
      /keyword search error: 500/,
    );
  });

  it('throws on an error body and does not cache it', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        errorType: 'InvalidArgument',
        message: 'query parameter required',
      }),
    });

    await expect(client.searchByKeyword('boom', 10, 0)).rejects.toThrow(
      /Kakao keyword search error.*InvalidArgument/,
    );

    mockDocsOnce([sampleDoc], 1);
    const result = await client.searchByKeyword('boom', 10, 0);
    expect(result.items).toHaveLength(1);
  });
});
