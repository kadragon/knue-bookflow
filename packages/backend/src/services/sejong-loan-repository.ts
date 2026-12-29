import type { BookRecord } from '../types';
import { jobGuard, type LibraryJobLease } from './library-account-repository';

export type StoredLoan = Pick<
  BookRecord,
  | 'charge_id'
  | 'title'
  | 'author'
  | 'charge_date'
  | 'due_date'
  | 'discharge_date'
  | 'isbn'
  | 'isbn13'
  | 'cover_url'
>;

export function createSejongLoanRepository(
  db: D1Database,
  job: LibraryJobLease,
) {
  const guard = jobGuard(job, 'sejong');
  return {
    /** Loans charged on the given dates, plus every loan still open. */
    async findOpenOrByDates(dates: string[]) {
      const { results } = await db
        .prepare(`SELECT charge_id,title,author,charge_date,due_date,discharge_date,isbn,isbn13,cover_url
       FROM books WHERE user_id=? AND source='library' AND library='sejong'
       AND (discharge_date IS NULL OR charge_date IN (SELECT value FROM json_each(?)))`)
        .bind(job.userId, JSON.stringify(dates))
        .all<StoredLoan>();
      return results;
    },
    async apply(rows: StoredLoan[], currentCatalogIds: string[]) {
      // Batch the validated snapshot and plan cleanup in one D1 transaction.
      // Only update lending fields and fill metadata gaps, never overwrite reader edits.
      const statements = rows.map((row) =>
        db
          .prepare(`INSERT INTO books
       (user_id,library,source,charge_id,title,author,charge_date,due_date,discharge_date,isbn,isbn13,cover_url)
       SELECT ?, 'sejong', 'library', ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard.sql}
       ON CONFLICT(user_id,charge_id) WHERE source='library' AND library='sejong'
       DO UPDATE SET due_date=excluded.due_date, discharge_date=excluded.discharge_date,
         isbn=excluded.isbn,isbn13=excluded.isbn13,cover_url=excluded.cover_url,updated_at=CURRENT_TIMESTAMP`)
          .bind(
            job.userId,
            row.charge_id,
            row.title,
            row.author,
            row.charge_date,
            row.due_date,
            row.discharge_date ?? null,
            row.isbn,
            row.isbn13,
            row.cover_url,
            ...guard.values,
          ),
      );
      statements.push(
        db
          .prepare(`DELETE FROM planned_loans WHERE user_id=? AND library='sejong'
       AND catalog_id IN (SELECT value FROM json_each(?)) AND ${guard.sql}`)
          .bind(job.userId, JSON.stringify(currentCatalogIds), ...guard.values),
      );
      await db.batch(statements);
    },
  };
}
