import type { BookRecord, NoteRecord } from '../types';
import { DAY_MS } from '../utils';

export interface NoteCandidate {
  book: BookRecord;
  note: NoteRecord;
  sendCount: number;
  lastSentAt: string | null;
}

export interface NoteSelectionRepository {
  getNoteCandidates(userId: number): Promise<NoteCandidate[]>;
  incrementSendCount(
    userId: number,
    noteId: number,
    now?: Date,
    dayStartMs?: number,
  ): Promise<boolean>;
}

interface NoteCandidateRow {
  note_id: number;
  book_id: number;
  page_number: number | null;
  content: string;
  note_created_at?: string | null;
  note_updated_at?: string | null;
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
  renew_count: number;
  is_read?: number | null;
  book_created_at?: string | null;
  book_updated_at?: string | null;
  send_count: number | null;
  last_sent_at: string | null;
}

export class D1NoteSelectionRepository implements NoteSelectionRepository {
  constructor(private readonly db: D1Database) {}

  async getNoteCandidates(userId: number): Promise<NoteCandidate[]> {
    const result = await this.db
      .prepare(`
        SELECT
          n.id AS note_id,
          n.book_id,
          n.page_number,
          n.content,
          n.created_at AS note_created_at,
          n.updated_at AS note_updated_at,
          b.charge_id,
          b.isbn,
          b.isbn13,
          b.title,
          b.author,
          b.publisher,
          b.cover_url,
          b.description,
          b.pub_date,
          b.charge_date,
          b.due_date,
          b.renew_count,
          b.is_read,
          b.created_at AS book_created_at,
          b.updated_at AS book_updated_at,
          COALESCE(s.send_count, 0) AS send_count,
          s.last_sent_at
        FROM notes n
        JOIN books b ON b.id = n.book_id
        LEFT JOIN note_send_stats s ON s.note_id = n.id
        WHERE b.user_id = ?
      `)
      .bind(userId)
      .all<NoteCandidateRow>();

    return result.results.map((row) => ({
      note: {
        id: row.note_id,
        book_id: row.book_id,
        page_number: row.page_number,
        content: row.content,
        created_at: row.note_created_at ?? undefined,
        updated_at: row.note_updated_at ?? undefined,
      },
      book: {
        id: row.book_id,
        charge_id: row.charge_id,
        isbn: row.isbn,
        isbn13: row.isbn13,
        title: row.title,
        author: row.author,
        publisher: row.publisher,
        cover_url: row.cover_url,
        description: row.description,
        pub_date: row.pub_date,
        charge_date: row.charge_date,
        due_date: row.due_date,
        renew_count: row.renew_count,
        is_read: row.is_read ?? 0,
        created_at: row.book_created_at ?? undefined,
        updated_at: row.book_updated_at ?? undefined,
      },
      sendCount: row.send_count ?? 0,
      lastSentAt: row.last_sent_at ?? null,
    }));
  }

  async incrementSendCount(
    userId: number,
    noteId: number,
    now = new Date(),
    dayStartMs?: number,
  ): Promise<boolean> {
    // A forced redraw omits the window. Otherwise, check the user's whole
    // collection in the same statement as the write, even for different picks.
    const result = await this.db
      .prepare(`
        INSERT INTO note_send_stats (note_id, send_count, last_sent_at)
        SELECT ?, 1, ?
        WHERE EXISTS (
          SELECT 1 FROM notes n
          JOIN books b ON b.id = n.book_id
          WHERE n.id = ? AND b.user_id = ?
        )
        AND NOT EXISTS (
          SELECT 1 FROM note_send_stats s
          JOIN notes n ON n.id = s.note_id
          JOIN books b ON b.id = n.book_id
          WHERE b.user_id = ?
            AND s.last_sent_at >= ? AND s.last_sent_at < ?
        )
        ON CONFLICT(note_id)
        DO UPDATE SET
          send_count = send_count + 1,
          last_sent_at = excluded.last_sent_at
      `)
      .bind(
        noteId,
        now.toISOString(),
        noteId,
        userId,
        userId,
        dayStartMs === undefined ? null : new Date(dayStartMs).toISOString(),
        dayStartMs === undefined
          ? null
          : new Date(dayStartMs + DAY_MS).toISOString(),
      )
      .run();
    return result.meta.changes > 0;
  }
}

export function createNoteSelectionRepository(
  db: D1Database,
): NoteSelectionRepository {
  return new D1NoteSelectionRepository(db);
}
