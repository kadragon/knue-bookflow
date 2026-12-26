import { describe, expect, it } from 'vitest';
import {
  borrowedShelf,
  defaultFilters,
  type Filters,
  filterBooks,
} from './filterBooks';

// Trace: spec_id: SPEC-frontend-001, task_id: TASK-026, TASK-029, TASK-065

describe('filterBooks', () => {
  const items = [
    {
      id: 'A1',
      isbn13: '9780000000002',
      title: 'Clean Code',
      author: 'Robert Martin',
      loanState: 'on_loan' as const,
      readStatus: 'unread' as const,
    },
    {
      id: 'B2',
      isbn13: null,
      title: 'Refactoring',
      author: 'Martin Fowler',
      loanState: 'returned' as const,
      readStatus: 'finished' as const,
    },
  ];

  it('filters by search across title, author, and id', () => {
    const filters: Filters = {
      search: 'martin',
      loanState: 'all',
      stat: 'none',
    };
    const result = filterBooks(items, filters);
    expect(result).toHaveLength(2);
  });

  it('finds a book by ISBN-13 independently of its charge ID', () => {
    const filters = { ...defaultFilters, stat: 'none' as const };
    expect(filterBooks(items, { ...filters, search: '9780000000002' })).toEqual(
      [items[0]],
    );
    expect(filterBooks(items, { ...filters, search: 'b2' })).toEqual([
      items[1],
    ]);
  });

  it('applies loan state filter when specified', () => {
    const filters: Filters = { search: '', loanState: 'on_loan', stat: 'none' };
    const result = filterBooks(items, filters);
    expect(result).toEqual([items[0]]);
  });

  it('filters by stat for incomplete books', () => {
    const filters: Filters = {
      search: '',
      loanState: 'all',
      stat: 'incomplete',
    };
    const result = filterBooks(items, filters);
    expect(result).toEqual([items[0]]);
  });

  it('filters by stat for completed books', () => {
    const filters: Filters = {
      search: '',
      loanState: 'all',
      stat: 'completed',
    };
    const result = filterBooks(items, filters);
    expect(result).toEqual([items[1]]);
  });

  it('includes abandoned books in completed stat', () => {
    const withAbandoned = [
      ...items,
      {
        id: 'C3',
        isbn13: null,
        title: 'Retry',
        author: 'Jean Author',
        loanState: 'returned' as const,
        readStatus: 'abandoned' as const,
      },
    ];
    const filters: Filters = {
      search: '',
      loanState: 'all',
      stat: 'completed',
    };
    const result = filterBooks(withAbandoned, filters);
    expect(result.map((item) => item.id)).toEqual(['B2', 'C3']);
  });

  it('returns all items when filters are neutral', () => {
    const filters: Filters = { search: '', loanState: 'all', stat: 'none' };
    expect(filterBooks(items, filters)).toEqual(items);
  });

  it("exposes default filters with stat set to 'on_loan'", () => {
    expect(defaultFilters.stat).toBe('on_loan');
    expect(defaultFilters.loanState).toBe('all');
  });

  it('applies combined search and stat filters', () => {
    const filters: Filters = {
      search: 'Clean',
      loanState: 'all',
      stat: 'incomplete',
    };
    const result = filterBooks(items, filters);
    expect(result).toEqual([items[0]]);
  });

  it('returns empty when combined filters exclude all items', () => {
    const filters: Filters = {
      search: 'Clean',
      loanState: 'all',
      stat: 'completed',
    };
    const result = filterBooks(items, filters);
    expect(result).toEqual([]);
  });

  it('filters by stat on_loan for on-loan books', () => {
    const filters: Filters = {
      search: '',
      loanState: 'all',
      stat: 'on_loan',
    };
    const result = filterBooks(items, filters);
    expect(result).toEqual([items[0]]);
  });

  it('applies all three filters together', () => {
    const extendedItems = [
      ...items,
      {
        id: 'C3',
        isbn13: null,
        title: 'Clean Architecture',
        author: 'Robert Martin',
        loanState: 'on_loan' as const,
        readStatus: 'finished' as const,
      },
    ];
    const filters: Filters = {
      search: 'Clean',
      loanState: 'on_loan',
      stat: 'incomplete',
    };
    const result = filterBooks(extendedItems, filters);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('A1');
  });

  it('stat on_loan takes precedence over loanState filter', () => {
    // Even if loanState is 'returned', stat: 'on_loan' should show only on_loan books
    const filters: Filters = {
      search: '',
      loanState: 'returned',
      stat: 'on_loan',
    };
    const result = filterBooks(items, filters);
    expect(result).toEqual([items[0]]);
  });

  it('loanState filter applies when stat is not on_loan', () => {
    const filters: Filters = {
      search: '',
      loanState: 'returned',
      stat: 'completed',
    };
    const result = filterBooks(items, filters);
    expect(result).toEqual([items[1]]);
  });
});

describe('borrowed shelf', () => {
  const loan = (daysLeft: number, isRenewable: boolean | null = true) =>
    ({
      daysLeft,
      isRenewable,
      source: 'library',
      loanState: 'on_loan',
      library: 'knue',
      renewCount: 0,
      dueDate: '2026-12-31',
    }) as const;
  it('orders loans by deadline and features the earliest overdue book', () => {
    const books = [loan(2, false), loan(-1), loan(-5), loan(1)];
    const { loans, featured } = borrowedShelf(books);
    expect(loans.map((book) => book.daysLeft)).toEqual([-5, -1, 1, 2]);
    expect(featured).toBe(books[2]);
  });
  it('prioritizes a known manual return over earlier unknown or renewable loans', () => {
    const books = [loan(1, null), loan(2), loan(7, false), loan(4, false)];
    expect(borrowedShelf(books).featured).toBe(books[3]);
    expect(borrowedShelf(books.slice(0, 2)).featured).toBe(books[0]);
  });
  it('excludes manual and returned books', () => {
    expect(
      borrowedShelf([
        { ...loan(0), source: 'manual' },
        { ...loan(0), loanState: 'returned' },
      ]).loans,
    ).toEqual([]);
  });
});
