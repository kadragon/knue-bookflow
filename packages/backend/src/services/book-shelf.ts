import type { BookRecord, BookViewModel, DueStatus, NoteState } from '../types';
import { DUE_SOON_DAYS, KST_OFFSET_MINUTES, normalizeKstDate } from '../utils';
import { toReadStatus } from '../utils/read-status';
import type { LoanIdentity } from './book-repository';
import type { createNoteRepository } from './note-repository';

type NoteRepo = Pick<
  ReturnType<typeof createNoteRepository>,
  'countNotesForBookIds'
>;

function zoneDayNumber(ms: number, offsetMinutes: number): number {
  return Math.floor((ms + offsetMinutes * 60 * 1000) / (24 * 60 * 60 * 1000));
}

function computeDaysLeft(
  dueDate: string,
  now: Date,
  offsetMinutes: number,
): number {
  const dueDateOnly = dueDate.split(' ')[0];
  const dueDay = zoneDayNumber(
    Date.parse(`${dueDateOnly}T00:00:00Z`),
    offsetMinutes,
  );
  const today = zoneDayNumber(now.getTime(), offsetMinutes);
  return dueDay - today;
}

function normalizeIsbn(value: string | null | undefined): string {
  return (value ?? '').replace(/[\s-]/g, '').toLowerCase();
}

function normalizeText(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function bookGroupingKey(record: LoanIdentity): string {
  if (record.source === 'manual') {
    return `manual:${record.charge_id}`;
  }
  const library = record.library ?? 'knue';
  if (library === 'sejong') {
    // The charge ID is recordKey:date:[volume,callNumber]. Drop the date so
    // repeats of one copy match even when only some rows have an ISBN.
    const copy = /^([^:]+):\d{4}-\d{2}-\d{2}:(\[.*\])$/.exec(record.charge_id);
    if (copy) {
      return `sejong:copy:${copy[1]}:${copy[2]}`;
    }
  }
  const isbn = normalizeIsbn(record.isbn);
  if (isbn) {
    return `${library}:isbn:${isbn}`;
  }
  return `${library}:fallback:${normalizeText(record.title)}|${normalizeText(record.author)}`;
}

function compareBookRecency(a: LoanIdentity, b: LoanIdentity): number {
  const dateDiff = a.charge_date.localeCompare(b.charge_date);
  if (dateDiff !== 0) {
    return dateDiff;
  }
  const idA = a.id ?? 0;
  const idB = b.id ?? 0;
  if (idA !== idB) {
    return idA - idB;
  }
  return a.charge_id.localeCompare(b.charge_id);
}

export function getLoanOrdinal(
  record: BookRecord,
  history: LoanIdentity[],
): number {
  const key = bookGroupingKey(record);
  let ordinal = 1;
  for (const loan of history) {
    if (compareBookRecency(loan, record) < 0 && bookGroupingKey(loan) === key) {
      ordinal++;
    }
  }
  return ordinal;
}

interface GroupedBook {
  representative: BookRecord;
  loanOrdinal: number;
}

function groupBooks(records: BookRecord[]): GroupedBook[] {
  const grouped = new Map<string, GroupedBook>();
  for (const record of records) {
    const key = bookGroupingKey(record);
    const existing = grouped.get(key);
    if (!existing) {
      grouped.set(key, { representative: record, loanOrdinal: 1 });
      continue;
    }
    existing.loanOrdinal += 1;
    if (compareBookRecency(record, existing.representative) > 0) {
      existing.representative = record;
    }
  }
  return Array.from(grouped.values());
}

export function sortBooks(records: BookRecord[]): BookRecord[] {
  return [...records].sort((a, b) => {
    const readA = a.is_read ?? 0;
    const readB = b.is_read ?? 0;
    if (readA !== readB) {
      return readA - readB;
    }
    return b.charge_date.localeCompare(a.charge_date);
  });
}

export function deriveBookViewModel(
  record: BookRecord,
  noteCount = 0,
  now = new Date(),
  offsetMinutes = KST_OFFSET_MINUTES,
): BookViewModel {
  const source = record.source ?? 'library';
  const isReturned = Boolean(record.discharge_date);
  const hasDueDate = !isReturned && source === 'library';
  const dueDate =
    source === 'library'
      ? (normalizeKstDate(record.due_date) ?? record.due_date)
      : record.due_date;
  // Sejong history uses the return day as its required due date. A row
  // created before that KST day was already on loan, even for an exact
  // on-time return. Same-day imports can only confirm the return date.
  const showReturnDate =
    record.library === 'sejong' &&
    record.discharge_date === dueDate &&
    (!record.created_at ||
      (normalizeKstDate(`${record.created_at}Z`) ?? dueDate) >= dueDate);
  const daysLeft = hasDueDate
    ? computeDaysLeft(dueDate, now, offsetMinutes)
    : 0;

  let dueStatus: DueStatus = 'ok';
  if (hasDueDate) {
    if (daysLeft < 0) {
      dueStatus = 'overdue';
    } else if (daysLeft <= DUE_SOON_DAYS) {
      dueStatus = 'due_soon';
    }
  }

  let noteState: NoteState = 'not_started';
  if (noteCount > 0) {
    noteState = 'in_progress';
  }

  return {
    id: record.charge_id,
    dbId: record.id || 0,
    title: record.title,
    author: record.author,
    publisher: record.publisher,
    coverUrl: record.cover_url,
    description: record.description,
    isbn13: record.isbn13,
    pubDate: record.pub_date,
    chargeDate: record.charge_date,
    dueDate,
    ...(showReturnDate && { showReturnDate }),
    dischargeDate: record.discharge_date ?? null,
    renewCount: record.renew_count,
    isRenewable: record.is_renewable == null ? null : record.is_renewable === 1,
    daysLeft,
    dueStatus,
    loanState: isReturned ? 'returned' : 'on_loan',
    noteCount,
    noteState,
    readStatus: toReadStatus(record.is_read ?? 0),
    source,
    library: source === 'manual' ? null : (record.library ?? 'knue'),
    loanOrdinal: 1,
  };
}

export async function buildBookShelfView(
  userId: number,
  records: BookRecord[],
  noteRepo: NoteRepo,
  now = new Date(),
  offsetMinutes = KST_OFFSET_MINUTES,
): Promise<BookViewModel[]> {
  const grouped = groupBooks(records);
  const sorted = sortBooks(grouped.map((item) => item.representative));
  const loanOrdinalByRecord = new Map(
    grouped.map((item) => [item.representative, item.loanOrdinal]),
  );

  const bookIds = sorted
    .map((r) => r.id)
    .filter((id): id is number => id !== undefined);
  const noteCounts = await noteRepo.countNotesForBookIds(userId, bookIds);

  return sorted.map((record) => {
    const noteCount = record.id ? noteCounts.get(record.id) || 0 : 0;
    return {
      ...deriveBookViewModel(record, noteCount, now, offsetMinutes),
      loanOrdinal: loanOrdinalByRecord.get(record) ?? 1,
    };
  });
}
