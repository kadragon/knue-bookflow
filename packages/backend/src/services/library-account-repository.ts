import type { Library, LibraryAccount } from '@knue-bookflow/shared';
import { OWNER_USER_ID } from '../utils';
import type { EncryptedCredentials } from './library-credentials';

type Account = Pick<
  LibraryAccount,
  'state' | 'lastSyncAt' | 'lastSyncResult'
> & { revision: number; lastSyncReason: string | null };

const leaseSeconds = 60;
const currentJob =
  'library = ? AND job_id = ? AND job_expires_at > unixepoch()';

// The loans Sejong sync expects to find again in the upstream lists.
const openSejongLoan = `EXISTS (SELECT 1 FROM books WHERE books.user_id = ?
  AND books.source = 'library' AND books.library = 'sejong'
  AND books.discharge_date IS NULL)`;

export type LibraryJobLease = { userId: number; id: string };

// Include the lease in the write itself so an edit cannot race a prior check.
export function jobGuard(job?: LibraryJobLease, library: Library = 'knue') {
  return job
    ? {
        sql: `EXISTS (SELECT 1 FROM library_accounts WHERE user_id = ? AND ${currentJob})`,
        values: [job.userId, library, job.id],
      }
    : { sql: '1', values: [] };
}

export function createLibraryAccountRepository(db: D1Database) {
  return {
    async listDailyUserIds(): Promise<number[]> {
      const { results } = await db
        .prepare(`SELECT user_id FROM library_accounts
          WHERE state = 'connected' AND user_id <> ? GROUP BY user_id
          ORDER BY user_id`)
        .bind(OWNER_USER_ID)
        .all<{ user_id: number }>();
      // Keep legacy reminders and account diagnostics even if the owner disconnected.
      return [OWNER_USER_ID, ...results.map((row) => row.user_id)];
    },
    get(userId: number, library: Library = 'knue') {
      return db
        .prepare(`SELECT CASE WHEN state = 'legacy' THEN 'disconnected' ELSE state END AS state,
         revision, last_sync_at AS lastSyncAt, last_sync_result AS lastSyncResult, last_sync_reason AS lastSyncReason
         FROM library_accounts WHERE user_id = ? AND library = ?`)
        .bind(userId, library)
        .first<Account>();
    },
    getCredentials(userId: number, library: Library) {
      return db
        .prepare(`SELECT ciphertext, iv, key_version AS keyVersion
          FROM library_accounts
          WHERE user_id = ? AND library = ? AND ciphertext IS NOT NULL`)
        .bind(userId, library)
        .first<EncryptedCredentials>();
    },
    async hasOpenSejongLoans(userId: number) {
      const row = await db
        .prepare(`SELECT ${openSejongLoan} AS open`)
        .bind(userId)
        .first<{ open: number }>();
      return row?.open === 1;
    },
    async save(
      userId: number,
      library: Library,
      revision: number,
      value: EncryptedCredentials,
      // A running sync can store a loan after the caller's own check.
      refuseOpenSejongLoans = false,
    ) {
      // A first registration can race a second registration or a disconnect.
      const result = await db
        .prepare(`INSERT INTO library_accounts
        (user_id, library, state, ciphertext, iv, key_version)
        VALUES (?, ?, 'connected', ?, ?, ?)
        ON CONFLICT(user_id, library) DO UPDATE SET
          state = 'connected', revision = revision + 1, ciphertext = excluded.ciphertext,
          iv = excluded.iv, key_version = excluded.key_version, job_id = NULL, job_expires_at = NULL,
          last_sync_at = NULL, last_sync_result = NULL, last_sync_reason = NULL
        WHERE revision = ? AND NOT (? AND ${openSejongLoan})`)
        .bind(
          userId,
          library,
          value.ciphertext,
          value.iv,
          value.keyVersion,
          revision,
          Number(refuseOpenSejongLoans),
          userId,
        )
        .run();
      return result.meta.changes === 1;
    },
    async suspendSejong(userId: number, revision: number) {
      const result = await db
        .prepare(`UPDATE library_accounts SET state = 'suspended', revision = revision + 1,
          job_id = NULL, job_expires_at = NULL
          WHERE user_id = ? AND library = 'sejong' AND revision = ?
          AND state IN ('connected','suspended')`)
        .bind(userId, revision)
        .run();
      return result.meta.changes === 1;
    },
    async disconnect(userId: number, library: Library) {
      await db
        .prepare(`INSERT INTO library_accounts (user_id, library, state)
        VALUES (?, ?, 'disconnected')
        ON CONFLICT(user_id, library) DO UPDATE SET
          state = 'disconnected', revision = revision + 1, ciphertext = NULL, iv = NULL,
          key_version = NULL, job_id = NULL, job_expires_at = NULL,
          last_sync_at = NULL, last_sync_result = NULL, last_sync_reason = NULL`)
        .bind(userId, library)
        .run();
    },
    // A cancelled HTTP request may never release its lease. Active jobs
    // extend it before library requests and bounded metadata batches.
    claim(userId: number, jobId: string, library: Library = 'knue') {
      return db
        .prepare(`UPDATE library_accounts SET job_id = ?, job_expires_at = unixepoch() + ${leaseSeconds}
         WHERE user_id = ? AND library = ?
           AND state = 'connected'
           AND (job_id IS NULL OR job_expires_at <= unixepoch())
         RETURNING ciphertext, iv, key_version AS keyVersion, revision`)
        .bind(jobId, userId, library)
        .first<EncryptedCredentials & { revision: number }>();
    },
    acceptSejong(userId: number, ticket: string, jobId: string) {
      return db
        .prepare(`UPDATE library_accounts SET job_id = ?, job_expires_at = unixepoch() + ${leaseSeconds}
          WHERE user_id = ? AND ${currentJob} AND state = 'connected'
          RETURNING ciphertext, iv, key_version AS keyVersion`)
        .bind(jobId, userId, 'sejong', `pending:${ticket}`)
        .first<EncryptedCredentials>();
    },
    async extend(userId: number, jobId: string, library: Library = 'knue') {
      return !!(await db
        .prepare(
          `UPDATE library_accounts SET job_expires_at = unixepoch() + ${leaseSeconds} WHERE user_id = ? AND ${currentJob} RETURNING 1`,
        )
        .bind(userId, library, jobId)
        .first());
    },
    async finish(
      userId: number,
      jobId: string,
      result: 'success' | 'failure',
      rejected = false,
      library: Library = 'knue',
      reason: string | null = null,
    ) {
      const update = await db
        .prepare(`UPDATE library_accounts SET job_id = NULL, job_expires_at = NULL,
        state = CASE WHEN ? THEN 'suspended' ELSE state END,
        last_sync_at = ?, last_sync_result = ?, last_sync_reason = ?
        WHERE user_id = ? AND ${currentJob}`)
        .bind(
          Number(rejected),
          new Date().toISOString(),
          result,
          reason,
          userId,
          library,
          jobId,
        )
        .run();
      return update.meta.changes === 1;
    },
  };
}
