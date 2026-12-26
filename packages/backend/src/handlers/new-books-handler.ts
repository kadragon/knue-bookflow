/**
 * New Books API Handler
 * Handles requests for fetching new books from KNUE and Sejong
 *
 * Trace: spec_id: SPEC-new-books-001
 *        task_id: TASK-new-books
 */

import { createLibraryClient } from '../services';
import { fetchSejongCatalog } from '../services/sejong-catalog';
import type { NewBook } from '../types';
import {
  DAY_MS,
  formatDate,
  getTodayString,
  jsonResponse,
  normalizeBranchVolumes,
  parsePublication,
} from '../utils';
import { newBooksQuery } from './catalog-query';

/**
 * Transform NewBook to simplified frontend format
 */
function transformNewBook(book: NewBook) {
  const { publisher, year } = parsePublication(book.publication);

  return {
    library: 'knue',
    id: book.id,
    title: book.titleStatement,
    author: book.author || '저자 미상',
    publisher,
    year,
    coverUrl: book.thumbnailUrl,
    isbn: book.isbn,
    materialType: book.biblioType?.name || null,
    publication: book.publication,
    branchVolumes: normalizeBranchVolumes(book.branchVolumes),
  };
}

async function fetchKnueNewBooks(
  fromDate: string,
  toDate: string,
  max: number,
  offset: number,
) {
  const { data } = await createLibraryClient().getNewBooks(
    fromDate,
    toDate,
    max,
    offset,
  );
  return {
    items: data.list.map(transformNewBook),
    totalCount: data.totalCount,
  };
}

export async function handleNewBooksApi(request: Request): Promise<Response> {
  const parsed = newBooksQuery.safeParse(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0].message },
      { status: 400 },
    );
  }
  const {
    library,
    days,
    offset,
    max = library === 'sejong' ? 10 : 50,
  } = parsed.data;

  try {
    const toDate = getTodayString();
    const fromDate = formatDate(new Date(Date.parse(toDate) - days * DAY_MS));
    const { items, totalCount } =
      library === 'sejong'
        ? await fetchSejongCatalog({ days, offset })
        : await fetchKnueNewBooks(fromDate, toDate, max, offset);

    return jsonResponse(
      {
        items,
        meta: {
          count: items.length,
          totalCount,
          offset,
          max,
          hasMore: offset + items.length < totalCount,
          days,
          fromDate,
          toDate,
        },
      },
      { headers: { 'Cache-Control': 'public, max-age=3600' } },
    );
  } catch {
    console.error('[NewBooksHandler] Failed to fetch new books', { library });
    return jsonResponse(
      { error: 'Failed to fetch new books' },
      { status: library === 'sejong' ? 502 : 500 },
    );
  }
}
