/**
 * Kakao (Daum) book search API type definitions
 * https://developers.kakao.com/docs/latest/ko/daum-search/dev-guide#search-book
 */

import type { Charge } from './library';

/** A single document returned by GET https://dapi.kakao.com/v3/search/book. */
export interface KakaoBookDocument {
  title: string;
  /** Truncated (~250 chars) summary, not the full description. */
  contents: string;
  /** Daum book search page for this title. */
  url: string;
  /** "<isbn10> <isbn13>"; isbn10 may be empty, leaving a leading space. */
  isbn: string;
  /** ISO 8601 with offset, e.g. 2014-05-19T00:00:00.000+09:00. */
  datetime: string;
  authors: string[];
  translators?: string[];
  publisher: string;
  price?: number;
  sale_price?: number;
  thumbnail: string;
  status?: string;
}

export interface KakaoBookSearchResponse {
  meta?: {
    total_count: number;
    /** Number of results reachable by paging (capped by Kakao). */
    pageable_count: number;
    is_end: boolean;
  };
  documents?: KakaoBookDocument[];
  // Kakao reports failures with a non-2xx status and these fields; they are
  // also checked on 2xx bodies so an error is never mistaken for "no results".
  errorType?: string;
  message?: string;
}

export interface BookInfo {
  isbn: string;
  isbn13: string;
  title: string;
  author: string;
  publisher: string;
  pubDate: string;
  description: string;
  coverUrl: string;
  tableOfContents?: string;
}

/**
 * Combined charge and book info for enrichment results
 */
export interface ChargeWithBookInfo {
  charge: Charge;
  bookInfo: BookInfo | null;
}
