/**
 * D1 Database model type definitions
 * Trace: spec_id: SPEC-storage-001, task_id: TASK-008
 */

import type { BookSource } from '@knue-bookflow/shared';

export interface UserRecord {
  id: number;
  email: string | null;
  access_sub: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface BookRecord {
  id?: number;
  user_id?: number;
  charge_id: string;
  isbn: string;
  isbn13: string | null;
  title: string;
  author: string;
  publisher: string | null;
  cover_url: string | null;
  description: string | null;
  pub_date: string | null;
  charge_date: string;
  due_date: string;
  discharge_date?: string | null;
  reading_started_on?: string | null;
  reading_ended_on?: string | null;
  renew_count: number;
  is_renewable?: 0 | 1 | null;
  is_read?: number;
  source?: BookSource;
  created_at?: string;
  updated_at?: string;
}

export interface RenewalLog {
  id?: number;
  charge_id: string;
  action:
    | 'renewal_attempt'
    | 'renewal_success'
    | 'renewal_failure'
    | 'workflow_error';
  status: 'success' | 'failure';
  message: string;
  created_at?: string;
}

/**
 * Note record for book annotations
 * Trace: spec_id: SPEC-notes-002, task_id: TASK-023
 */
export interface NoteRecord {
  id?: number;
  book_id: number;
  page_number: number | null;
  content: string;
  created_at?: string;
  updated_at?: string;
}

/**
 * Note send statistics for Telegram broadcasts
 * Trace: spec_id: SPEC-notes-telegram-001, task_id: TASK-028
 */
export interface NoteSendStat {
  note_id: number;
  send_count: number;
  last_sent_at?: string | null;
}

/**
 * Planned loan record for future borrowing list
 * Trace: spec_id: SPEC-loan-plan-001, task_id: TASK-043
 */
export interface PlannedLoanRecord {
  id?: number;
  user_id?: number;
  library_biblio_id: number;
  source: 'new_books' | 'search' | 'request_book';
  title: string;
  author: string;
  publisher: string | null;
  year: string | null;
  isbn: string | null;
  cover_url: string | null;
  material_type: string | null;
  branch_volumes: string; // JSON string of branch availability
  created_at?: string;
  updated_at?: string;
}

/**
 * Book request record (희망도서 신청 목록).
 * Books the KNUE library does not hold, recorded locally from external search.
 * `aladin_link` is a legacy column name (migrations are append-only); it now
 * stores the Daum book page URL and surfaces in the API as `infoLink`.
 */
export interface BookRequestRecord {
  id?: number;
  user_id?: number;
  isbn13: string;
  isbn: string | null;
  title: string;
  author: string | null;
  publisher: string | null;
  pub_date: string | null;
  cover_url: string | null;
  aladin_link: string | null;
  created_at?: string;
  updated_at?: string;
}

export type CronPhase = 'renewal' | 'sync' | 'due_soon_broadcast';

export interface CronRunRecord {
  id?: number;
  phase: CronPhase;
  status: 'success' | 'failure' | 'skipped';
  started_at: string;
  finished_at: string;
  duration_ms: number;
  detail: string | null;
  cron_expr: string;
}
