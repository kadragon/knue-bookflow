/**
 * Kakao (Daum) Book Search API Client
 * Fetches book metadata from https://dapi.kakao.com/v3/search/book
 *
 * Trace: spec_id: SPEC-bookinfo-001, SPEC-backend-refactor-001, task_id: TASK-005, TASK-032, TASK-072, TASK-079
 */

import type {
  BookInfo,
  Charge,
  ChargeWithBookInfo,
  KakaoBookDocument,
  KakaoBookSearchResponse,
} from '../types';
import {
  isToday,
  KAKAO_CACHE_TTL_MS,
  KAKAO_LOOKUP_CONCURRENCY,
  KAKAO_LOOKUP_TIMEOUT_MS,
  KAKAO_SEARCH_CACHE_TTL_MS,
  KAKAO_SEARCH_TIMEOUT_MS,
} from '../utils';

const BASE_URL = 'https://dapi.kakao.com/v3/search/book';

// Module-level cache shared across all KakaoClient instances in the same isolate.
// Deduplicates repeat lookups within a cron run and across HTTP requests.
// Only definitive results (successful lookup, not-found) are cached for the full TTL.
// Failures (HTTP errors, API error bodies, timeouts, network errors) are never
// cached so the next request retries immediately.
const isbnCache = new Map<
  string,
  { value: BookInfo | null; expiresAt: number }
>();

/** Clear the module-level ISBN cache. Call this in test beforeEach to isolate tests. */
export function __clearKakaoIsbnCache(): void {
  isbnCache.clear();
}

// Separate module-level cache for keyword search results. Keyword results drift
// over time (new releases), so a shorter TTL than the ISBN cache is used.
export interface KakaoKeywordSearchResult {
  items: KakaoBookDocument[];
  totalResults: number;
}

const keywordCache = new Map<
  string,
  { value: KakaoKeywordSearchResult; expiresAt: number }
>();

/** Clear the module-level keyword cache. Call this in test beforeEach to isolate tests. */
export function __clearKakaoKeywordCache(): void {
  keywordCache.clear();
}

/**
 * Split Kakao's space-joined "isbn10 isbn13" field. isbn10 may be empty (leaving
 * a leading space) and either part may be missing entirely.
 */
export function parseKakaoIsbn(raw: string | undefined | null): {
  isbn: string;
  isbn13: string;
} {
  const parts = (raw ?? '').split(/\s+/).filter(Boolean);
  const isbn = parts.find((p) => p.length === 10) ?? '';
  // Older titles may only carry an ISBN-10; derive the ISBN-13 so they stay
  // recordable.
  const isbn13 =
    parts.find((p) => p.length === 13) ??
    (isbn ? (isbnVariants(isbn)[1] ?? '') : '');
  return { isbn, isbn13 };
}

/**
 * Kakao datetime (2014-05-19T00:00:00.000+09:00) → YYYY-MM-DD, the pubDate
 * format the rest of the app already stores. The offset is KST, so the date
 * part is taken as written instead of being converted through UTC.
 */
export function formatKakaoPubDate(
  datetime: string | undefined | null,
): string {
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(datetime ?? '');
  return match ? match[1] : '';
}

function isbn13CheckDigit(first12: string): string {
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
  }
  return String((10 - (sum % 10)) % 10);
}

function isbn10CheckDigit(first9: string): string {
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    sum += Number(first9[i]) * (10 - i);
  }
  const check = (11 - (sum % 11)) % 11;
  return check === 10 ? 'X' : String(check);
}

/** The ISBN itself plus its ISBN-10/ISBN-13 counterpart (978 prefix only). */
function isbnVariants(isbn: string): string[] {
  const upper = isbn.toUpperCase();
  if (/^\d{9}[\dX]$/.test(upper)) {
    const first12 = `978${upper.slice(0, 9)}`;
    return [upper, first12 + isbn13CheckDigit(first12)];
  }
  if (/^978\d{10}$/.test(upper)) {
    const first9 = upper.slice(3, 12);
    return [upper, first9 + isbn10CheckDigit(first9)];
  }
  return [upper];
}

function toBookInfo(doc: KakaoBookDocument): BookInfo {
  const { isbn, isbn13 } = parseKakaoIsbn(doc.isbn);
  return {
    isbn,
    isbn13,
    title: doc.title,
    author: (doc.authors ?? []).join(', '),
    publisher: doc.publisher ?? '',
    pubDate: formatKakaoPubDate(doc.datetime),
    description: doc.contents ?? '',
    coverUrl: doc.thumbnail ?? '',
    // Kakao does not provide a table of contents.
  };
}

export class KakaoClient {
  constructor(
    private apiKey: string,
    private cacheTtlMs = KAKAO_CACHE_TTL_MS,
    private searchCacheTtlMs = KAKAO_SEARCH_CACHE_TTL_MS,
  ) {}

  /**
   * GET the Kakao book search endpoint. Throws on non-2xx, on an error body
   * (Kakao's errorType/message), on timeout, and on network failure — callers
   * must never see an API error as "no results".
   */
  private async request(
    params: URLSearchParams,
    timeoutMs: number,
    label: string,
  ): Promise<KakaoBookSearchResponse> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(`${BASE_URL}?${params}`, {
        headers: { Authorization: `KakaoAK ${this.apiKey}` },
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`Kakao ${label} error: ${response.status}`);
      }

      const data: KakaoBookSearchResponse = await response.json();

      if (data.errorType) {
        throw new Error(
          `Kakao ${label} error: ${data.message ?? 'unknown'} (type: ${data.errorType})`,
        );
      }

      return data;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw new Error(`Kakao ${label} timeout after ${timeoutMs}ms`);
      }
      throw error;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * Look up book information by ISBN
   * @param isbn - Book ISBN (10 or 13 digits)
   * @param timeoutMs - Abort timeout in milliseconds
   * @returns Book information, or null when Kakao has no match for the ISBN
   * @throws On upstream failure (HTTP error, API error body, timeout, network)
   */
  async lookupByIsbn(
    isbn: string,
    timeoutMs = KAKAO_LOOKUP_TIMEOUT_MS,
  ): Promise<BookInfo | null> {
    if (!isbn) {
      console.log('[KakaoClient] No ISBN provided, skipping lookup');
      return null;
    }

    // Clean ISBN (remove hyphens and whitespace)
    const cleanIsbn = isbn.replace(/[\s-]/g, '');
    if (!cleanIsbn) {
      return null;
    }

    const cached = isbnCache.get(cleanIsbn);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }

    const params = new URLSearchParams({
      target: 'isbn',
      query: cleanIsbn,
    });

    try {
      const data = await this.request(params, timeoutMs, 'ISBN lookup');
      const documents = data.documents ?? [];
      const now = Date.now();

      if (documents.length === 0) {
        console.log(`[KakaoClient] No results found for ISBN: ${cleanIsbn}`);
        isbnCache.set(cleanIsbn, {
          value: null,
          expiresAt: now + this.cacheTtlMs,
        });
        return null;
      }

      // Only accept a document for the requested ISBN (or its ISBN-10/13
      // counterpart): a different edition would be stored under this ISBN.
      const variants = isbnVariants(cleanIsbn);
      const doc = documents.find((d) =>
        (d.isbn ?? '')
          .toUpperCase()
          .split(/\s+/)
          .some((part) => variants.includes(part)),
      );
      if (!doc) {
        console.log(`[KakaoClient] No matching edition for ISBN: ${cleanIsbn}`);
        isbnCache.set(cleanIsbn, {
          value: null,
          expiresAt: now + this.cacheTtlMs,
        });
        return null;
      }
      const bookInfo = toBookInfo(doc);

      isbnCache.set(cleanIsbn, {
        value: bookInfo,
        expiresAt: now + this.cacheTtlMs,
      });

      console.log(`[KakaoClient] Found book: ${bookInfo.title}`);
      return bookInfo;
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : 'Unknown error';
      console.error(
        `[KakaoClient] Lookup failed for ISBN ${cleanIsbn}: ${errorMessage}`,
      );
      throw error;
    }
  }

  /**
   * Keyword search. Like lookupByIsbn, this THROWS on upstream failure so the
   * caller can surface a 502 instead of an empty result.
   * @param query - Keyword query (title/author/etc.)
   * @param max - Page size (1-50)
   * @param offset - Item offset; mapped to Kakao's 1-based `page`
   * @param timeoutMs - Abort timeout in milliseconds
   * @returns Kakao documents plus the number of results reachable by paging
   */
  async searchByKeyword(
    query: string,
    max = 10,
    offset = 0,
    timeoutMs = KAKAO_SEARCH_TIMEOUT_MS,
  ): Promise<KakaoKeywordSearchResult> {
    const trimmed = query.trim();
    if (!trimmed) {
      return { items: [], totalResults: 0 };
    }

    // Kakao paginates by 1-based page number, not byte offset.
    const page = Math.floor(offset / max) + 1;
    // Key includes apiKey: the cache is module-level and shared across all
    // KakaoClient instances in the isolate, so results must not bleed across keys.
    const cacheKey = `${this.apiKey}|${trimmed}|${max}|${page}`;

    const cached = keywordCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }

    const params = new URLSearchParams({
      query: trimmed,
      size: String(max),
      page: String(page),
    });

    const data = await this.request(params, timeoutMs, 'keyword search');

    const items = data.documents ?? [];
    const result: KakaoKeywordSearchResult = {
      items,
      totalResults:
        data.meta?.pageable_count ?? data.meta?.total_count ?? items.length,
    };

    keywordCache.set(cacheKey, {
      value: result,
      expiresAt: Date.now() + this.searchCacheTtlMs,
    });

    console.log(
      `[KakaoClient] Keyword "${trimmed}" returned ${items.length} items`,
    );
    return result;
  }
}

/**
 * Identify newly borrowed books (charged today)
 * @param charges - List of current charges
 * @returns Books that were borrowed today
 */
export function identifyNewBooks(
  charges: Charge[],
  offsetMinutes?: number,
): Charge[] {
  const newBooks = charges.filter((charge) =>
    isToday(charge.chargeDate, offsetMinutes),
  );

  console.log(`[KakaoClient] Found ${newBooks.length} newly borrowed books`);
  return newBooks;
}

/**
 * Fetch book information for new charges
 * @param client - Kakao API client
 * @param charges - New book charges
 * @returns Array of book info with charge data
 */
export async function fetchNewBooksInfo(
  client: KakaoClient,
  charges: Charge[],
  concurrency = KAKAO_LOOKUP_CONCURRENCY,
): Promise<ChargeWithBookInfo[]> {
  const results: ChargeWithBookInfo[] = [];

  for (let i = 0; i < charges.length; i += concurrency) {
    const batch = charges.slice(i, i + concurrency);
    const batchResults = await Promise.all(
      batch.map(async (charge) => {
        try {
          const isbn = charge.biblio.isbn;
          const bookInfo = await client.lookupByIsbn(isbn);
          return { charge, bookInfo };
        } catch (error) {
          console.error(
            `[KakaoClient] Lookup failed for charge ${charge.id}:`,
            error,
          );
          return { charge, bookInfo: null };
        }
      }),
    );

    results.push(...batchResults);
  }

  const foundCount = results.filter((r) => r.bookInfo !== null).length;
  console.log(
    `[KakaoClient] Retrieved info for ${foundCount}/${charges.length} books`,
  );

  return results;
}

/**
 * Create a Kakao client instance
 * @param apiKey - Kakao REST API key
 */
export function createKakaoClient(apiKey: string): KakaoClient {
  return new KakaoClient(apiKey);
}
