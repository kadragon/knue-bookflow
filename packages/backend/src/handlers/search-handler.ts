/**
 * Library Search API Handler
 * Handles requests for searching books in KNUE and Sejong
 *
 * Trace: spec_id: SPEC-search-001, SPEC-backend-refactor-001
 *        task_id: TASK-search, TASK-079
 */

import { createLibraryClient } from '../services';
import { lookupAvailability } from '../services/availability';
import { fetchSejongCatalog } from '../services/sejong-catalog';
import type { PlannedLoanAvailability, SearchBook } from '../types';
import {
  jsonResponse,
  normalizeBranchVolumes,
  parsePublication,
} from '../utils';
import { searchQuery } from './catalog-query';

/**
 * Transform SearchBook to simplified frontend format
 */
function transformSearchBook(
  book: SearchBook,
  availability: PlannedLoanAvailability | null = null,
) {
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
    availability,
  };
}

async function searchKnue(query: string, max: number, offset: number) {
  const { data } = await createLibraryClient().searchBooks(query, max, offset);
  const items = await Promise.all(
    data.list.map(async (book) =>
      transformSearchBook(book, await lookupAvailability(book.id)),
    ),
  );
  return { items, totalCount: data.totalCount, isFuzzy: data.isFuzzy };
}

export async function handleSearchBooksApi(
  request: Request,
): Promise<Response> {
  const parsed = searchQuery.safeParse(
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
    query,
    offset,
    max = library === 'sejong' ? 10 : 20,
  } = parsed.data;

  try {
    const { items, totalCount, isFuzzy } =
      library === 'sejong'
        ? { ...(await fetchSejongCatalog({ query, offset })), isFuzzy: false }
        : await searchKnue(query, max, offset);
    return jsonResponse(
      {
        items,
        meta: { count: items.length, totalCount, offset, max, query, isFuzzy },
      },
      { headers: { 'Cache-Control': 'public, max-age=300' } },
    );
  } catch {
    console.error('[SearchHandler] Failed to search books', { library });
    return jsonResponse(
      { error: 'Failed to search books' },
      { status: library === 'sejong' ? 502 : 500 },
    );
  }
}
