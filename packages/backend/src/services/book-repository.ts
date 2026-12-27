import type { Library, ReadingDates } from '@knue-bookflow/shared';
import { jobGuard, type LibraryJobLease } from './library-account-repository';
/**
 * Book Repository
 * Data access layer for D1 database operations. Every books query is scoped
 * by user_id; renewal_logs has no user_id and holds the owner's rows only.
 *
 * Trace: spec_id: SPEC-storage-001, SPEC-return-001, task_id: TASK-006, TASK-034, TASK-082
 */

import type {
  BookInfo,
  BookRecord,
  Charge,
  ChargeHistory,
  ReadStatus,
  RenewalLog,
} from '../types';
import {
  getTodayString,
  normalizeDateString,
  normalizeKstDate,
} from '../utils/date';
import { fromReadStatus } from '../utils/read-status';

/** Thrown when a write would leave two on-loan manual books with one ISBN */
export class DuplicateManualBookError extends Error {
  readonly code = 'DUPLICATE_MANUAL_BOOK';

  constructor() {
    super('An on-loan manual book with this ISBN already exists');
    this.name = 'DuplicateManualBookError';
  }
}

export class DuplicateLibraryLoanError extends Error {}

const LIBRARY_LOAN_CONFLICT =
  /UNIQUE constraint failed: books\.user_id, books\.charge_id(?=:|$)/;
const ON_LOAN_MANUAL_ISBN_CONFLICT =
  /UNIQUE constraint failed: books\.user_id, books\.isbn/;

async function rejectManualIsbnConflict<T>(write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (error) {
    if (
      error instanceof Error &&
      ON_LOAN_MANUAL_ISBN_CONFLICT.test(error.message)
    ) {
      throw new DuplicateManualBookError();
    }
    throw error;
  }
}

export type LoanIdentity = Pick<
  BookRecord,
  | 'id'
  | 'charge_id'
  | 'charge_date'
  | 'library'
  | 'source'
  | 'isbn'
  | 'title'
  | 'author'
>;

export class BookRepository {
  private readonly guard: ReturnType<typeof jobGuard>;
  constructor(
    private db: D1Database,
    job?: LibraryJobLease,
  ) {
    this.guard = jobGuard(job);
  }

  /**
   * Save or update a book record
   * @param record - Book record to save
   * @param existingRecord - Pre-fetched row to avoid a duplicate DB read.
   *   - `undefined` (omitted): performs a `findByChargeId` lookup internally
   *   - `null`: caller confirms the row does not exist → INSERT path
   *   - `BookRecord`: caller supplies the existing row → UPDATE path
   */
  async saveBook(
    userId: number,
    record: BookRecord,
    existingRecord?: BookRecord | null,
  ): Promise<void> {
    const now = new Date().toISOString();

    const source = record.source ?? 'library';
    const library = source === 'manual' ? null : (record.library ?? 'knue');

    // Reuse pre-fetched record when available to avoid duplicate read.
    const existing =
      existingRecord === undefined
        ? await this.findByChargeId(userId, library, record.charge_id)
        : existingRecord;

    if (existing) {
      // Keep a renewal committed after the read, but allow a later sync
      // that read the higher count to apply a library correction.
      const knownRenewals = Math.max(
        existing.renew_count ?? 0,
        record.renew_count,
      );
      await this.db
        .prepare(
          `UPDATE books SET
            due_date = CASE WHEN renew_count > ? THEN due_date ELSE ? END,
            discharge_date = COALESCE(?, discharge_date),
            renew_count = CASE WHEN renew_count > ? THEN renew_count ELSE ? END,
            is_renewable = CASE WHEN renew_count > ? THEN is_renewable ELSE ? END,
            is_read = COALESCE(?, is_read),
            cover_url = COALESCE(?, cover_url),
            description = COALESCE(?, description),
            author = COALESCE(NULLIF(author, ''), ?, author),
            isbn13 = COALESCE(NULLIF(isbn13, ''), ?, isbn13),
            publisher = COALESCE(NULLIF(publisher, ''), ?, publisher),
            pub_date = COALESCE(NULLIF(pub_date, ''), ?, pub_date),
            updated_at = ?
          WHERE user_id = ? AND source = ? AND library = ? AND charge_id = ? AND ${this.guard.sql}`,
        )
        .bind(
          knownRenewals,
          record.due_date,
          record.discharge_date ?? null,
          knownRenewals,
          record.renew_count,
          knownRenewals,
          record.is_renewable ?? null,
          record.is_read ?? null,
          record.cover_url ?? null,
          record.description ?? null,
          record.author || null,
          record.isbn13 || null,
          record.publisher || null,
          record.pub_date || null,
          now,
          userId,
          source,
          library ?? 'knue',
          record.charge_id,
          ...this.guard.values,
        )
        .run();
    } else {
      // Insert new record
      const insert = this.db
        .prepare(
          `INSERT INTO books (
            user_id, library, charge_id, isbn, isbn13, title, author, publisher,
            cover_url, description, pub_date, charge_date, due_date,
            discharge_date, renew_count, is_renewable, is_read, source,
            created_at, updated_at
          ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${this.guard.sql}`,
        )
        .bind(
          userId,
          library ?? 'knue',
          record.charge_id,
          record.isbn,
          record.isbn13,
          record.title,
          record.author,
          record.publisher,
          record.cover_url,
          record.description,
          record.pub_date,
          record.charge_date,
          record.due_date,
          record.discharge_date ?? null,
          record.renew_count,
          record.is_renewable ?? null,
          record.is_read ?? 0,
          source,
          now,
          now,
          ...this.guard.values,
        )
        .run();
      if (source === 'manual') {
        await rejectManualIsbnConflict(insert);
      } else {
        await insert.catch((error: unknown) => {
          if (
            error instanceof Error &&
            LIBRARY_LOAN_CONFLICT.test(error.message)
          ) {
            throw new DuplicateLibraryLoanError(error.message);
          }
          throw error;
        });
      }
    }
  }

  // An overlapping sync inserted this loan before our metadata lookup finished.
  async applyNewerRenewal(
    userId: number,
    record: BookRecord,
  ): Promise<boolean> {
    const result = await this.db
      .prepare(
        `UPDATE books
         SET due_date = ?, renew_count = ?, is_renewable = ?, updated_at = ?
         WHERE user_id = ? AND source = 'library' AND library = ? AND charge_id = ?
           AND discharge_date IS NULL AND COALESCE(renew_count, 0) < ? AND ${this.guard.sql}`,
      )
      .bind(
        record.due_date,
        record.renew_count,
        record.is_renewable ?? null,
        new Date().toISOString(),
        userId,
        record.library ?? 'knue',
        record.charge_id,
        record.renew_count,
        ...this.guard.values,
      )
      .run();

    return result.meta.changes > 0;
  }

  /**
   * Update the read status of a book. A manual book has no library return, so
   * finishing or abandoning it discharges it (keeping an earlier discharge
   * date) and marking it unread puts it back on loan. Library books keep the
   * discharge_date the library sync wrote.
   * @param userId - Owner of the book
   * @param id - Database ID of the book
   * @param readStatus - New read status
   * @param manualDischargeDate - Discharge date (YYYY-MM-DD) for a manual book
   * @returns false when the user has no book with this id
   */
  async updateReadStatus(
    userId: number,
    id: number,
    readStatus: ReadStatus,
    manualDischargeDate: string = getTodayString(),
  ): Promise<boolean> {
    const now = new Date().toISOString();
    const value = fromReadStatus(readStatus);
    const update = this.db
      .prepare(
        `UPDATE books SET
          is_read = ?,
          discharge_date = CASE
            WHEN source <> 'manual' THEN discharge_date
            WHEN ? = 0 THEN NULL
            ELSE COALESCE(discharge_date, ?)
          END,
          updated_at = ?
        WHERE id = ? AND user_id = ?`,
      )
      .bind(value, value, manualDischargeDate, now, id, userId)
      .run();
    const result = await rejectManualIsbnConflict(update);

    const updated = result.meta.changes > 0;
    if (updated) {
      console.log(
        `[BookRepository] Updated read status for book ${id}: ${readStatus}`,
      );
    }
    return updated;
  }

  async updateReadingDates(
    userId: number,
    id: number,
    dates: ReadingDates,
  ): Promise<boolean> {
    const result = await this.db
      .prepare(
        `UPDATE books SET reading_started_on = ?, reading_ended_on = ?, updated_at = ?
       WHERE id = ? AND user_id = ? AND source = 'manual'`,
      )
      .bind(
        dates.readingStartedOn,
        dates.readingEndedOn,
        new Date().toISOString(),
        id,
        userId,
      )
      .run();
    return result.meta.changes > 0;
  }

  /**
   * Find a book record by charge ID within a library (null for manual books).
   * @param chargeId - Charge ID to search for
   */
  async findByChargeId(
    userId: number,
    library: Library | null,
    chargeId: string,
  ): Promise<BookRecord | null> {
    const result = await this.db
      .prepare(
        'SELECT * FROM books WHERE user_id = ? AND source = ? AND library = ? AND charge_id = ?',
      )
      .bind(
        userId,
        library === null ? 'manual' : 'library',
        library ?? 'knue',
        chargeId,
      )
      .first<BookRecord>();

    return result ?? null;
  }

  /**
   * Find an on-loan manual book by ISBN, to refuse a duplicate registration
   * @param isbn - ISBN the manual book was registered with
   */
  async findOnLoanManualBookByIsbn(
    userId: number,
    isbn: string,
  ): Promise<BookRecord | null> {
    const result = await this.db
      .prepare(
        "SELECT * FROM books WHERE user_id = ? AND source = 'manual' AND discharge_date IS NULL AND isbn = ? LIMIT 1",
      )
      .bind(userId, isbn)
      .first<BookRecord>();

    return result ?? null;
  }

  /**
   * Find a unique library book record by ISBN and charge date.
   * @param isbn - ISBN to search for
   * @param chargeDate - Charge date to match
   */
  async findByIsbnAndChargeDate(
    userId: number,
    library: Library,
    isbn: string,
    chargeDate: string,
  ): Promise<BookRecord | null> {
    const day = normalizeKstDate(chargeDate);
    const prefix = normalizeDateString(chargeDate);
    const result = await this.db
      .prepare(
        "SELECT * FROM books WHERE user_id = ? AND source = 'library' AND library = ? AND isbn = ?",
      )
      .bind(userId, library, isbn)
      .all<BookRecord>();

    // Older rows kept either a full timestamp or just its date prefix.
    // Check every copy before deciding that a return is unambiguous.
    const matches = result.results.filter(
      (book) =>
        book.charge_date === prefix ||
        normalizeKstDate(book.charge_date) === day,
    );
    return matches.length === 1 ? matches[0] : null;
  }

  async findOutstandingLibraryLoans(
    userId: number,
    library: Library,
  ): Promise<Pick<BookRecord, 'charge_id' | 'isbn'>[]> {
    const result = await this.db
      .prepare(
        `SELECT charge_id, isbn FROM books
         WHERE user_id = ? AND source = 'library' AND library = ? AND discharge_date IS NULL`,
      )
      .bind(userId, library)
      .all<Pick<BookRecord, 'charge_id' | 'isbn'>>();

    return result.results;
  }

  async markLibraryLoanReturned(
    userId: number,
    library: Library,
    chargeId: string,
    history: ChargeHistory,
  ): Promise<boolean> {
    const result = await this.db
      .prepare(
        `UPDATE books
         SET discharge_date = ?, due_date = ?,
             renew_count = MAX(COALESCE(renew_count, 0), ?), updated_at = ?
         WHERE user_id = ? AND source = 'library' AND library = ? AND charge_id = ?
           AND discharge_date IS NULL AND ${this.guard.sql}`,
      )
      .bind(
        history.dischargeDate,
        history.dueDate,
        history.renewCnt ?? 0,
        new Date().toISOString(),
        userId,
        library,
        chargeId,
        ...this.guard.values,
      )
      .run();

    return result.meta.changes > 0;
  }

  /**
   * Find library books currently on loan that are due within the given date
   * range (inclusive). Manual books have no library due date.
   * @param fromDate - Start date in YYYY-MM-DD format (usually today)
   * @param toDate - End date in YYYY-MM-DD format
   */
  async findDueSoonBooks(
    userId: number,
    fromDate: string,
    toDate: string,
  ): Promise<BookRecord[]> {
    const result = await this.db
      .prepare(
        "SELECT * FROM books WHERE user_id = ? AND source = 'library' AND discharge_date IS NULL AND ((due_date >= ? AND due_date <= ?) OR length(due_date) > 10)",
      )
      .bind(userId, fromDate, toDate)
      .all<BookRecord>();

    // Older timestamps can cross either end of the window in Korea.
    return result.results
      .flatMap((book) => {
        const day = normalizeKstDate(book.due_date);
        if (day && day === book.due_date) return [book]; // Already filtered by SQL.
        return day && day >= fromDate && day <= toDate
          ? [{ ...book, due_date: day }]
          : [];
      })
      .sort((a, b) => a.due_date.localeCompare(b.due_date));
  }

  async findLoansDueForReturn(
    userId: number,
    renewalLimit: number,
  ): Promise<{ dueDate: string; title: string; library: Library }[]> {
    const result = await this.db
      .prepare(
        `SELECT due_date, title, library
         FROM books
         WHERE user_id = ?
           AND source = 'library'
           AND discharge_date IS NULL
           AND typeof(due_date) = 'text'
           AND (library = 'sejong'
                OR (library = 'knue' AND (is_renewable = 0 OR renew_count >= ?)))
         ORDER BY title`,
      )
      .bind(userId, renewalLimit)
      .all<{ due_date: string; title: string; library: Library }>();

    return result.results.map(({ due_date, title, library }) => ({
      dueDate: due_date,
      title,
      library,
    }));
  }

  /**
   * Get all book records
   */
  async findAll(userId: number): Promise<BookRecord[]> {
    const result = await this.db
      .prepare(
        'SELECT * FROM books WHERE user_id = ? ORDER BY charge_date DESC',
      )
      .bind(userId)
      .all<BookRecord>();

    return result.results;
  }

  async findLoanHistory(
    userId: number,
    library: Library,
    through: string,
  ): Promise<LoanIdentity[]> {
    const result = await this.db
      .prepare(
        `SELECT id, charge_id, charge_date, library, source, isbn, title, author
         FROM books
         WHERE user_id = ? AND source = 'library' AND library = ? AND charge_date <= ?`,
      )
      .bind(userId, library, through)
      .all<LoanIdentity>();
    return result.results;
  }

  /**
   * Find a book record by database ID
   * @param id - Database ID to search for
   */
  async findById(userId: number, id: number): Promise<BookRecord | null> {
    const result = await this.db
      .prepare('SELECT * FROM books WHERE id = ? AND user_id = ?')
      .bind(id, userId)
      .first<BookRecord>();

    return result ?? null;
  }

  /**
   * Log a renewal action. renewal_logs carries no user_id: its rows come from
   * the owner's library account only.
   * @param log - Renewal log entry
   */
  async logRenewal(log: RenewalLog): Promise<void> {
    const now = new Date().toISOString();

    await this.db
      .prepare(
        `INSERT INTO renewal_logs (
          charge_id, action, status, message, created_at
        ) SELECT ?, ?, ?, ?, ? WHERE ${this.guard.sql}`,
      )
      .bind(
        log.charge_id,
        log.action,
        log.status,
        log.message,
        now,
        ...this.guard.values,
      )
      .run();

    console.log(
      `[BookRepository] Logged renewal: ${log.action} - ${log.status}`,
    );
  }
}

/**
 * Convert charge and book info to a book record
 * @param charge - Library charge data
 * @param bookInfo - Optional Kakao book info
 */
export function createBookRecord(
  charge: Charge | ChargeHistory,
  bookInfo?: BookInfo | null,
): BookRecord {
  const normalizedChargeDate = normalizeKstDate(charge.chargeDate) ?? '';
  const normalizedDueDate = normalizeKstDate(charge.dueDate) ?? '';
  const isRenewable = 'isRenewable' in charge ? charge.isRenewable : undefined;
  return {
    library: 'knue',
    charge_id: String(charge.id),
    isbn: charge.biblio.isbn || bookInfo?.isbn || '',
    isbn13: bookInfo?.isbn13 || null,
    title: bookInfo?.title || charge.biblio.titleStatement,
    author: bookInfo?.author || '',
    publisher: bookInfo?.publisher || null,
    cover_url: bookInfo?.coverUrl || null,
    description: bookInfo?.description || null,
    pub_date: bookInfo?.pubDate || null,
    charge_date: normalizedChargeDate,
    due_date: normalizedDueDate,
    discharge_date:
      'dischargeDate' in charge ? (charge.dischargeDate ?? null) : null,
    renew_count: charge.renewCnt ?? 0,
    is_renewable: isRenewable === true ? 1 : isRenewable === false ? 0 : null,
  };
}

/**
 * Create a book repository instance
 * @param db - D1 database binding
 */
export function createBookRepository(
  db: D1Database,
  job?: LibraryJobLease,
): BookRepository {
  return new BookRepository(db, job);
}
