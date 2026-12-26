/**
 * Planned Loan Repository
 * Data access for planned (borrow-later) items. Every query is scoped by
 * user_id, with catalog IDs scoped to each library.
 *
 * Trace: spec_id: SPEC-loan-plan-001, task_id: TASK-043
 */

import type { Library, PlannedLoanRecord } from '../types';
import { jobGuard, type LibraryJobLease } from './library-account-repository';

type NewPlannedLoan = Omit<
  PlannedLoanRecord,
  'id' | 'user_id' | 'created_at' | 'updated_at'
>;

/** Thrown when the user already has a planned loan for the library book */
export class DuplicatePlannedLoanError extends Error {
  constructor() {
    super('Planned loan already exists for this book');
    this.name = 'DuplicatePlannedLoanError';
  }
}

const PLANNED_LOAN_CONFLICT =
  /UNIQUE constraint failed: planned_loans\.user_id, planned_loans\.library, planned_loans\.catalog_id/;

export class PlannedLoanRepository {
  private readonly guard: ReturnType<typeof jobGuard>;
  constructor(
    private db: D1Database,
    job?: LibraryJobLease,
  ) {
    this.guard = jobGuard(job);
  }

  async findAll(userId: number): Promise<PlannedLoanRecord[]> {
    const result = await this.db
      .prepare(
        'SELECT * FROM planned_loans WHERE user_id = ? ORDER BY created_at DESC, id DESC',
      )
      .bind(userId)
      .all<PlannedLoanRecord>();

    return result.results;
  }

  async findByCatalogId(
    userId: number,
    library: Library,
    catalogId: string,
  ): Promise<PlannedLoanRecord | null> {
    const result = await this.db
      .prepare(
        'SELECT * FROM planned_loans WHERE user_id = ? AND library = ? AND catalog_id = ?',
      )
      .bind(userId, library, catalogId)
      .first<PlannedLoanRecord>();

    return result || null;
  }

  async findById(
    userId: number,
    id: number,
  ): Promise<PlannedLoanRecord | null> {
    const result = await this.db
      .prepare('SELECT * FROM planned_loans WHERE id = ? AND user_id = ?')
      .bind(id, userId)
      .first<PlannedLoanRecord>();

    return result || null;
  }

  async findAllCatalogIds(userId: number, library: Library): Promise<string[]> {
    const result = await this.db
      .prepare(
        'SELECT catalog_id FROM planned_loans WHERE user_id = ? AND library = ?',
      )
      .bind(userId, library)
      .all<{ catalog_id: string }>();

    return result.results.map((row) => row.catalog_id);
  }

  async create(
    userId: number,
    record: NewPlannedLoan,
  ): Promise<PlannedLoanRecord> {
    const created = await this.insert(userId, record, 'explicit');
    if (!created) throw new Error('Failed to create planned loan');
    return created;
  }

  createFromSync(
    userId: number,
    record: NewPlannedLoan,
  ): Promise<PlannedLoanRecord | null> {
    return this.insert(userId, record, 'sync');
  }

  private async insert(
    userId: number,
    record: NewPlannedLoan,
    mode: 'explicit' | 'sync',
  ): Promise<PlannedLoanRecord | null> {
    const now = new Date().toISOString();
    // A dismissal can arrive during metadata lookup. Recheck it in the write.
    const condition =
      mode === 'sync'
        ? `WHERE NOT EXISTS (
           SELECT 1 FROM planned_loan_dismissals WHERE user_id = ? AND library = ? AND catalog_id = ?
         ) AND ${this.guard.sql}`
        : '';
    return this.db
      .prepare(
        `INSERT INTO planned_loans (
          user_id, library, catalog_id, source, title, author, publisher, year, isbn,
          cover_url, material_type, branch_volumes, created_at, updated_at
        ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? ${condition} RETURNING *`,
      )
      .bind(
        userId,
        record.library,
        record.catalog_id,
        record.source,
        record.title,
        record.author,
        record.publisher,
        record.year,
        record.isbn,
        record.cover_url,
        record.material_type,
        record.branch_volumes,
        now,
        now,
        ...(mode === 'sync'
          ? [userId, record.library, record.catalog_id, ...this.guard.values]
          : []),
      )
      .first<PlannedLoanRecord>()
      .catch((error: unknown) => {
        if (
          error instanceof Error &&
          PLANNED_LOAN_CONFLICT.test(error.message)
        ) {
          throw new DuplicatePlannedLoanError();
        }
        throw error;
      });
  }

  async deleteById(userId: number, id: number): Promise<boolean> {
    const [, result] = await this.db.batch([
      this.db
        .prepare(`INSERT OR IGNORE INTO planned_loan_dismissals (user_id, library, catalog_id)
        SELECT user_id, library, catalog_id FROM planned_loans
        WHERE id = ? AND user_id = ? AND source = 'request_book'`)
        .bind(id, userId),
      this.db
        .prepare('DELETE FROM planned_loans WHERE id = ? AND user_id = ?')
        .bind(id, userId),
    ]);

    return result.meta.changes > 0;
  }

  /**
   * Delete the user's planned loans matching any of the given catalog IDs.
   * Chunks the IDs so each statement stays under D1's bound-parameter limit,
   * executing all batches in a single db.batch() call.
   * @param userId - Owner of the planned loans
   * @param library - Lending library
   * @param catalogIds - IDs to delete; returns 0 immediately if empty
   * @returns Total number of rows deleted
   */
  async deleteByCatalogIds(
    userId: number,
    library: Library,
    catalogIds: string[],
  ): Promise<number> {
    if (catalogIds.length === 0) {
      return 0;
    }

    const BATCH_SIZE = 98 - this.guard.values.length; // Reserve two of the 100 D1 parameters for user and library.
    const statements: D1PreparedStatement[] = [];

    for (let i = 0; i < catalogIds.length; i += BATCH_SIZE) {
      const chunk = catalogIds.slice(i, i + BATCH_SIZE);
      const placeholders = chunk.map(() => '?').join(', ');
      statements.push(
        this.db
          .prepare(
            `DELETE FROM planned_loans WHERE user_id = ? AND library = ? AND catalog_id IN (${placeholders})${this.guard.values.length ? ` AND ${this.guard.sql}` : ''}`,
          )
          .bind(userId, library, ...chunk, ...this.guard.values),
      );
    }

    const results = await this.db.batch(statements);
    return results.reduce((sum, r) => sum + (r.meta.changes ?? 0), 0);
  }
}

export function createPlannedLoanRepository(
  db: D1Database,
  job?: LibraryJobLease,
): PlannedLoanRepository {
  return new PlannedLoanRepository(db, job);
}
