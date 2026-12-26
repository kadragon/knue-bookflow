// Trace: spec_id: SPEC-frontend-001, task_id: TASK-026, TASK-029, TASK-065
import type { ReadStatus } from '@knue-bookflow/shared';
import { type Loan, loanPresentation } from './loanStatusPresentation';

export type LoanState = 'on_loan' | 'returned';
export type StatFilter = 'none' | 'on_loan' | 'incomplete' | 'completed';

export interface BookListItem {
  id: string;
  isbn13: string | null;
  title: string;
  author: string;
  loanState: LoanState;
  readStatus: ReadStatus;
}

export interface Filters {
  search: string;
  loanState: 'all' | LoanState;
  stat: StatFilter;
}

export const defaultFilters: Filters = {
  search: '',
  loanState: 'all',
  stat: 'on_loan',
};

export function filterBooks<T extends BookListItem>(
  items: T[],
  filters: Filters,
): T[] {
  const searchLower = filters.search.toLowerCase();

  return items.filter((book) => {
    if (
      searchLower &&
      !book.title.toLowerCase().includes(searchLower) &&
      !book.author.toLowerCase().includes(searchLower) &&
      !book.isbn13?.includes(searchLower) &&
      !book.id.toLowerCase().includes(searchLower)
    ) {
      return false;
    }

    // Stat filter for on_loan takes precedence over loanState dropdown
    if (filters.stat === 'on_loan') {
      if (book.loanState !== 'on_loan') {
        return false;
      }
    } else if (
      filters.loanState !== 'all' &&
      book.loanState !== filters.loanState
    ) {
      return false;
    }

    if (filters.stat === 'incomplete' && book.readStatus !== 'unread') {
      return false;
    }

    if (filters.stat === 'completed' && book.readStatus === 'unread') {
      return false;
    }

    return true;
  });
}

export function borrowedShelf<T extends Loan>(items: T[]) {
  const loans = items
    .filter((book) => book.source === 'library' && book.loanState === 'on_loan')
    .sort((a, b) => a.daysLeft - b.daysLeft);
  // Overdue loans always require manual return and sort before upcoming loans.
  const featured =
    loans.find((book) => loanPresentation(book)?.manualReturn) ?? loans[0];
  return { loans, featured };
}
