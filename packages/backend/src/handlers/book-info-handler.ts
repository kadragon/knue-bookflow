/**
 * Book Info Handler
 * Provides book information lookup via the Kakao book search API
 * Trace: spec_id: SPEC-bookinfo-001
 */

import { createKakaoClient } from '../services';
import type { Env } from '../types';
import { jsonResponse } from '../utils';

/**
 * Handle GET /api/isbn/:isbn
 * Fetches book details from the Kakao book search API
 */
export async function handleGetBookByIsbn(
  env: Env,
  isbn: string,
): Promise<Response> {
  try {
    const kakaoClient = createKakaoClient(env.KAKAO_REST_API_KEY);
    const bookInfo = await kakaoClient.lookupByIsbn(isbn);

    if (!bookInfo) {
      return jsonResponse({ error: 'Book not found' }, { status: 404 });
    }

    return jsonResponse({ book: bookInfo }, { status: 200 });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error(`[BookInfoHandler] Failed to fetch book: ${message}`);

    // Upstream failure (not "not found"): surface as 502 so it is not mistaken
    // for a missing book.
    return jsonResponse(
      { error: 'Failed to fetch book information' },
      { status: 502 },
    );
  }
}
