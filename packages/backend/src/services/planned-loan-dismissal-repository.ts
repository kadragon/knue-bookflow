/**
 * Planned Loan Dismissal Repository
 * Stores request_book planned loans explicitly removed by a user
 */

import type { Library } from '../types';

export class PlannedLoanDismissalRepository {
  constructor(private db: D1Database) {}

  async markDismissed(
    userId: number,
    library: Library,
    catalogId: string,
  ): Promise<void> {
    await this.db
      .prepare(
        `INSERT OR IGNORE INTO planned_loan_dismissals (
          user_id, library, catalog_id
        ) VALUES (?, ?, ?)`,
      )
      .bind(userId, library, catalogId)
      .run();
  }

  async findAllCatalogIds(userId: number, library: Library): Promise<string[]> {
    const result = await this.db
      .prepare(
        'SELECT catalog_id FROM planned_loan_dismissals WHERE user_id = ? AND library = ?',
      )
      .bind(userId, library)
      .all<{ catalog_id: string }>();

    return result.results.map((row) => row.catalog_id);
  }
}

export function createPlannedLoanDismissalRepository(
  db: D1Database,
): PlannedLoanDismissalRepository {
  return new PlannedLoanDismissalRepository(db);
}
