/**
 * Book Info Handler
 * Provides book information lookup via the Kakao book search API
 * Trace: spec_id: SPEC-bookinfo-001
 */

import { z } from 'zod';
import { createKakaoClient } from '../services';
import type { Env } from '../types';
import { jsonResponse } from '../utils';

const isbnSchema = z.string().regex(/^(?:\d{9}[\dX]|\d{13})$/);

/**
 * Handle GET /api/isbn/:isbn
 * Fetches book details from the Kakao book search API
 */
export async function handleGetBookByIsbn(
  env: Env,
  rawIsbn: string,
  origin: string,
): Promise<Response> {
  const isbn = rawIsbn.replace(/[\s-]/g, '').toUpperCase();
  if (!isbnSchema.safeParse(isbn).success) {
    return jsonResponse({ error: 'Invalid ISBN' }, { status: 400 });
  }

  // Only public Kakao metadata enters this cache, never Access headers or shelf data.
  const key = new URL(`/api/isbn/${isbn}`, origin).href;
  let cache: Cache | undefined;
  try {
    cache = await caches.open('kakao-isbn-v1');
    const hit = await cache.match(key);
    if (hit) return hit;
  } catch {
    console.warn('[BookInfoHandler] Cache read unavailable');
  }

  try {
    const book = await createKakaoClient(env.KAKAO_REST_API_KEY).lookupByIsbn(
      isbn,
    );
    const response = jsonResponse(
      book ? { book } : { error: 'Book not found' },
      {
        status: book ? 200 : 404,
        headers: {
          'Cache-Control': book?.coverUrl ? 'max-age=86400' : 'max-age=3600',
        },
      },
    );
    if (cache) {
      try {
        await cache.put(key, response.clone());
      } catch {
        console.warn('[BookInfoHandler] Cache write unavailable');
      }
    }
    return response;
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
