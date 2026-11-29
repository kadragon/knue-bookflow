/**
 * External-search payload builders.
 * Convert an external-search result into a book-request or a manual
 * book registration payload.
 */

import type {
  CreateBookRequestPayload,
  CreateManualBookPayload,
  ExternalSearchResultItem,
} from './api';

export function buildFromExternalItem(
  item: ExternalSearchResultItem,
): CreateBookRequestPayload {
  return {
    isbn13: item.isbn13,
    isbn: item.isbn ?? undefined,
    title: item.title,
    author: item.author ?? undefined,
    publisher: item.publisher ?? undefined,
    pubDate: item.pubDate ?? undefined,
    coverUrl: item.coverUrl ?? undefined,
    infoLink: item.infoLink ?? undefined,
  };
}

export function buildManualBookFromExternalItem(
  item: ExternalSearchResultItem,
): CreateManualBookPayload {
  return {
    isbn13: item.isbn13 || null,
    isbn: item.isbn,
    title: item.title,
    author: item.author,
    publisher: item.publisher,
    pubDate: item.pubDate,
    coverUrl: item.coverUrl,
    description: item.description,
  };
}
