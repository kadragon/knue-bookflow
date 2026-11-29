/**
 * Book repository tests
 * Trace: spec_id: SPEC-storage-001, task_id: TASK-009, TASK-082
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookInfo, BookRecord, Charge, RenewalLog } from '../../types';
import { OWNER_USER_ID } from '../../utils/constants';
import {
  BookRepository,
  createBookRecord,
  createBookRepository,
} from '../book-repository';

const USER_ID = 7;

// Mock D1 database
function createMockD1(): D1Database {
  const mockPrepare = vi.fn();
  const mockBind = vi.fn();
  const mockRun = vi.fn();
  const mockFirst = vi.fn();
  const mockAll = vi.fn();

  mockPrepare.mockReturnValue({
    bind: mockBind,
  });

  mockBind.mockReturnValue({
    run: mockRun,
    first: mockFirst,
    all: mockAll,
  });

  return {
    prepare: mockPrepare,
    dump: vi.fn(),
    batch: vi.fn(),
    exec: vi.fn(),
  } as unknown as D1Database;
}

// Test data factories
function createMockCharge(
  overrides: Partial<{
    id: number;
    renewCnt: number;
    chargeDate: string;
    dueDate: string;
    title: string;
    author: string;
    isbn: string;
  }> = {},
): Charge {
  return {
    id: overrides.id ?? 1,
    barcode: '123456',
    biblio: {
      id: 1,
      titleStatement: overrides.title ?? 'Test Book',
      isbn: overrides.isbn ?? '9781234567890',
      thumbnail: null,
    },
    branch: {
      id: 1,
      name: 'Test Library',
      alias: 'Test',
      libraryCode: '123456',
      sortOrder: 1,
    },
    callNo: '000.00',
    chargeDate: overrides.chargeDate ?? '2025-01-01',
    dueDate: overrides.dueDate ?? '2025-01-15',
    overdueDays: 0,
    renewCnt: overrides.renewCnt ?? 0,
    holdCnt: 0,
    isMediaCharge: false,
    supplementNote: null,
    isRenewed: false,
    isRenewable: true,
  };
}

function createMockBookInfo(overrides: Partial<BookInfo> = {}): BookInfo {
  return {
    isbn: overrides.isbn ?? '1234567890',
    isbn13: overrides.isbn13 ?? '9781234567890',
    title: overrides.title ?? 'Clean Code',
    author: overrides.author ?? 'Robert C. Martin',
    publisher: overrides.publisher ?? 'Prentice Hall',
    pubDate: overrides.pubDate ?? '2008-08-01',
    description:
      overrides.description ?? 'A handbook of agile software craftsmanship',
    coverUrl: overrides.coverUrl ?? 'https://example.com/cover.jpg',
  };
}

function createMockBookRecord(overrides: Partial<BookRecord> = {}): BookRecord {
  return {
    id: overrides.id ?? 1,
    charge_id: overrides.charge_id ?? '1',
    isbn: overrides.isbn ?? '9781234567890',
    isbn13: overrides.isbn13 ?? null,
    title: overrides.title ?? 'Test Book',
    author: overrides.author ?? 'Test Author',
    publisher: overrides.publisher ?? 'Test Publisher',
    cover_url: overrides.cover_url ?? 'https://example.com/cover.jpg',
    description: overrides.description ?? 'A test book description',
    pub_date: overrides.pub_date ?? null,
    charge_date: overrides.charge_date ?? '2025-01-01',
    due_date: overrides.due_date ?? '2025-01-15',
    discharge_date: overrides.discharge_date ?? null,
    renew_count: overrides.renew_count ?? 0,
    is_renewable: overrides.is_renewable ?? null,
    is_read: overrides.is_read ?? 0,
    created_at: overrides.created_at ?? '2025-01-01T00:00:00Z',
    updated_at: overrides.updated_at ?? '2025-01-01T00:00:00Z',
  };
}

describe('BookRepository', () => {
  let mockDb: D1Database;
  let repository: BookRepository;

  beforeEach(() => {
    mockDb = createMockD1();
    repository = new BookRepository(mockDb);
  });

  describe('saveBook', () => {
    it('should insert new book when not exists', async () => {
      const record = createMockBookRecord({ charge_id: '123' });

      // Mock findByChargeId returning null (not found)
      const mockBind = vi.fn().mockReturnValue({
        first: vi.fn().mockResolvedValue(null),
        run: vi.fn().mockResolvedValue({ success: true }),
      });
      (mockDb.prepare as ReturnType<typeof vi.fn>).mockReturnValue({
        bind: mockBind,
      });

      await repository.saveBook(USER_ID, record);

      // Should call prepare twice: once for SELECT, once for INSERT
      expect(mockDb.prepare).toHaveBeenCalledTimes(2);
      expect(mockDb.prepare).toHaveBeenCalledWith(
        'SELECT * FROM books WHERE user_id = ? AND charge_id = ?',
      );
      expect(mockDb.prepare).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO books'),
      );
    });

    it('should update existing book when found', async () => {
      const existingRecord = createMockBookRecord({ charge_id: '123' });
      const updatedRecord = createMockBookRecord({
        charge_id: '123',
        due_date: '2025-01-22',
        renew_count: 1,
      });

      // Mock findByChargeId returning existing record
      const mockBind = vi.fn().mockReturnValue({
        first: vi.fn().mockResolvedValue(existingRecord),
        run: vi.fn().mockResolvedValue({ success: true }),
      });
      (mockDb.prepare as ReturnType<typeof vi.fn>).mockReturnValue({
        bind: mockBind,
      });

      await repository.saveBook(USER_ID, updatedRecord);

      // Should call prepare twice: once for SELECT, once for UPDATE
      expect(mockDb.prepare).toHaveBeenCalledTimes(2);
      expect(mockDb.prepare).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE books SET'),
      );
    });

    it('should update cover_url when provided', async () => {
      const existingRecord = createMockBookRecord({
        charge_id: '123',
        cover_url: null,
        description: null,
      });

      const updatedRecord = createMockBookRecord({
        charge_id: '123',
        due_date: '2025-01-15',
        renew_count: 0,
        cover_url: 'https://search1.kakaocdn.net/thumb/1234567890.jpg',
        description: 'Updated description',
      });

      const mockBindSelect = vi.fn().mockReturnValue({
        first: vi.fn().mockResolvedValue(existingRecord),
      });

      const mockRun = vi.fn().mockResolvedValue({ success: true });
      const mockBindUpdate = vi.fn().mockReturnValue({ run: mockRun });

      (mockDb.prepare as ReturnType<typeof vi.fn>)
        .mockReturnValueOnce({ bind: mockBindSelect })
        .mockReturnValueOnce({ bind: mockBindUpdate });

      await repository.saveBook(USER_ID, updatedRecord);

      expect(mockDb.prepare).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE books SET'),
      );

      expect(mockBindUpdate).toHaveBeenCalledWith(
        updatedRecord.due_date,
        updatedRecord.discharge_date ?? null,
        updatedRecord.renew_count,
        updatedRecord.is_renewable,
        updatedRecord.is_read ?? null,
        updatedRecord.cover_url ?? null,
        updatedRecord.description ?? null,
        expect.any(String),
        USER_ID,
        updatedRecord.charge_id,
      );
    });

    it('should set discharge_date when book is returned', async () => {
      const existingRecord = createMockBookRecord({
        charge_id: '321',
        discharge_date: null,
      });

      const returnedRecord = createMockBookRecord({
        charge_id: '321',
        discharge_date: '2025-09-16 00:00:00',
      });

      const mockBindSelect = vi.fn().mockReturnValue({
        first: vi.fn().mockResolvedValue(existingRecord),
      });

      const mockRun = vi.fn().mockResolvedValue({ success: true });
      const mockBindUpdate = vi.fn().mockReturnValue({ run: mockRun });

      (mockDb.prepare as ReturnType<typeof vi.fn>)
        .mockReturnValueOnce({ bind: mockBindSelect })
        .mockReturnValueOnce({ bind: mockBindUpdate });

      await repository.saveBook(USER_ID, returnedRecord);

      expect(mockBindUpdate).toHaveBeenCalledWith(
        returnedRecord.due_date,
        returnedRecord.discharge_date,
        returnedRecord.renew_count,
        returnedRecord.is_renewable,
        returnedRecord.is_read ?? null,
        returnedRecord.cover_url ?? null,
        returnedRecord.description ?? null,
        expect.any(String),
        USER_ID,
        returnedRecord.charge_id,
      );
    });

    it('should skip lookup and update when existing record is provided', async () => {
      const existingRecord = createMockBookRecord({ charge_id: '123' });
      const updatedRecord = createMockBookRecord({
        charge_id: '123',
        due_date: '2025-01-22',
        is_renewable: 0,
      });

      const mockRun = vi.fn().mockResolvedValue({ success: true });
      const mockBindUpdate = vi.fn().mockReturnValue({ run: mockRun });
      (mockDb.prepare as ReturnType<typeof vi.fn>).mockReturnValue({
        bind: mockBindUpdate,
      });

      await repository.saveBook(USER_ID, updatedRecord, existingRecord);

      expect(mockDb.prepare).toHaveBeenCalledTimes(1);
      expect(mockDb.prepare).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE books SET'),
      );
      expect(mockBindUpdate).toHaveBeenCalledWith(
        updatedRecord.due_date,
        updatedRecord.discharge_date ?? null,
        updatedRecord.renew_count,
        updatedRecord.is_renewable,
        updatedRecord.is_read ?? null,
        updatedRecord.cover_url ?? null,
        updatedRecord.description ?? null,
        expect.any(String),
        USER_ID,
        updatedRecord.charge_id,
      );
    });

    it('should skip lookup and insert when existing record is explicitly null', async () => {
      const record = createMockBookRecord({
        charge_id: '123',
        is_renewable: 0,
      });
      const mockRun = vi.fn().mockResolvedValue({ success: true });
      const mockBindInsert = vi.fn().mockReturnValue({ run: mockRun });
      (mockDb.prepare as ReturnType<typeof vi.fn>).mockReturnValue({
        bind: mockBindInsert,
      });

      await repository.saveBook(USER_ID, record, null);

      expect(mockDb.prepare).toHaveBeenCalledTimes(1);
      expect(mockDb.prepare).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO books'),
      );
      expect(mockBindInsert).toHaveBeenCalledWith(
        USER_ID,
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
        record.discharge_date,
        record.renew_count,
        record.is_renewable,
        record.is_read,
        'library',
        expect.any(String),
        expect.any(String),
      );
    });
  });

  describe('findByChargeId', () => {
    it('should return book record when found', async () => {
      const mockRecord = createMockBookRecord({ charge_id: '123' });

      const mockBind = vi.fn().mockReturnValue({
        first: vi.fn().mockResolvedValue(mockRecord),
      });
      (mockDb.prepare as ReturnType<typeof vi.fn>).mockReturnValue({
        bind: mockBind,
      });

      const result = await repository.findByChargeId(USER_ID, '123');

      expect(result).toEqual(mockRecord);
      expect(mockDb.prepare).toHaveBeenCalledWith(
        'SELECT * FROM books WHERE user_id = ? AND charge_id = ?',
      );
      expect(mockBind).toHaveBeenCalledWith(USER_ID, '123');
    });

    it('should return null when not found', async () => {
      const mockBind = vi.fn().mockReturnValue({
        first: vi.fn().mockResolvedValue(null),
      });
      (mockDb.prepare as ReturnType<typeof vi.fn>).mockReturnValue({
        bind: mockBind,
      });

      const result = await repository.findByChargeId(USER_ID, 'nonexistent');

      expect(result).toBeNull();
    });
  });

  describe('findByIsbn', () => {
    it('should return array of book records', async () => {
      const mockRecords = [
        createMockBookRecord({ charge_id: '1', isbn: '9781234567890' }),
        createMockBookRecord({ charge_id: '2', isbn: '9781234567890' }),
      ];

      const mockBind = vi.fn().mockReturnValue({
        all: vi.fn().mockResolvedValue({ results: mockRecords }),
      });
      (mockDb.prepare as ReturnType<typeof vi.fn>).mockReturnValue({
        bind: mockBind,
      });

      const result = await repository.findByIsbn(USER_ID, '9781234567890');

      expect(result).toHaveLength(2);
      expect(mockDb.prepare).toHaveBeenCalledWith(
        'SELECT * FROM books WHERE user_id = ? AND isbn = ? ORDER BY charge_date DESC LIMIT ?',
      );
      expect(mockBind).toHaveBeenCalledWith(USER_ID, '9781234567890', 10);
    });

    it('should return empty array when no records found', async () => {
      const mockBind = vi.fn().mockReturnValue({
        all: vi.fn().mockResolvedValue({ results: [] }),
      });
      (mockDb.prepare as ReturnType<typeof vi.fn>).mockReturnValue({
        bind: mockBind,
      });

      const result = await repository.findByIsbn(USER_ID, 'nonexistent');

      expect(result).toHaveLength(0);
      expect(mockBind).toHaveBeenCalledWith(USER_ID, 'nonexistent', 10);
    });
  });

  describe('findByIsbnAndChargeDate', () => {
    it('should return book record when found', async () => {
      const mockRecord = createMockBookRecord({
        isbn: '9781234567890',
        charge_date: '2025-01-01',
      });

      const mockBind = vi.fn().mockReturnValue({
        all: vi.fn().mockResolvedValue({ results: [mockRecord] }),
      });
      (mockDb.prepare as ReturnType<typeof vi.fn>).mockReturnValue({
        bind: mockBind,
      });

      const result = await repository.findByIsbnAndChargeDate(
        USER_ID,
        '9781234567890',
        '2025-01-01 08:00:00',
      );

      expect(result).toEqual(mockRecord);
      expect(mockDb.prepare).toHaveBeenCalledWith(
        "SELECT * FROM books WHERE user_id = ? AND source = 'library' AND isbn = ? AND charge_date IN (?, ?) LIMIT 2",
      );
      expect(mockBind).toHaveBeenCalledWith(
        USER_ID,
        '9781234567890',
        '2025-01-01 08:00:00',
        '2025-01-01',
      );
    });

    it('should return null when not found', async () => {
      const mockBind = vi.fn().mockReturnValue({
        all: vi.fn().mockResolvedValue({ results: [] }),
      });
      (mockDb.prepare as ReturnType<typeof vi.fn>).mockReturnValue({
        bind: mockBind,
      });

      const result = await repository.findByIsbnAndChargeDate(
        USER_ID,
        '9781234567890',
        '2025-01-01',
      );

      expect(result).toBeNull();
    });
  });

  describe('findAll', () => {
    it('should return all book records sorted by charge date', async () => {
      const mockRecords = [
        createMockBookRecord({ charge_id: '1', charge_date: '2025-01-02' }),
        createMockBookRecord({ charge_id: '2', charge_date: '2025-01-01' }),
      ];

      const mockBind = vi.fn().mockReturnValue({
        all: vi.fn().mockResolvedValue({ results: mockRecords }),
      });
      (mockDb.prepare as ReturnType<typeof vi.fn>).mockReturnValue({
        bind: mockBind,
      });

      const result = await repository.findAll(USER_ID);

      expect(result).toHaveLength(2);
      expect(mockDb.prepare).toHaveBeenCalledWith(
        'SELECT * FROM books WHERE user_id = ? ORDER BY charge_date DESC',
      );
      expect(mockBind).toHaveBeenCalledWith(USER_ID);
    });

    it('should return empty array when no records', async () => {
      (mockDb.prepare as ReturnType<typeof vi.fn>).mockReturnValue({
        bind: vi.fn().mockReturnValue({
          all: vi.fn().mockResolvedValue({ results: [] }),
        }),
      });

      const result = await repository.findAll(USER_ID);

      expect(result).toHaveLength(0);
    });
  });

  describe('logRenewal', () => {
    it('should insert renewal log entry', async () => {
      const log: RenewalLog = {
        charge_id: '123',
        action: 'renewal_success',
        status: 'success',
        message: 'Renewed until 2025-01-22',
      };

      const mockBind = vi.fn().mockReturnValue({
        run: vi.fn().mockResolvedValue({ success: true }),
      });
      (mockDb.prepare as ReturnType<typeof vi.fn>).mockReturnValue({
        bind: mockBind,
      });

      await repository.logRenewal(log);

      expect(mockDb.prepare).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO renewal_logs'),
      );
      expect(mockBind).toHaveBeenCalledWith(
        '123',
        'renewal_success',
        'success',
        'Renewed until 2025-01-22',
        expect.any(String), // created_at timestamp
      );
    });

    it('should log failure status', async () => {
      const log: RenewalLog = {
        charge_id: '456',
        action: 'renewal_failure',
        status: 'failure',
        message: 'Book is reserved',
      };

      const mockBind = vi.fn().mockReturnValue({
        run: vi.fn().mockResolvedValue({ success: true }),
      });
      (mockDb.prepare as ReturnType<typeof vi.fn>).mockReturnValue({
        bind: mockBind,
      });

      await repository.logRenewal(log);

      expect(mockBind).toHaveBeenCalledWith(
        '456',
        'renewal_failure',
        'failure',
        'Book is reserved',
        expect.any(String),
      );
    });
  });

  describe('getRenewalLogs', () => {
    it('should return renewal logs for charge', async () => {
      const mockLogs: RenewalLog[] = [
        {
          id: 1,
          charge_id: '123',
          action: 'renewal_success',
          status: 'success',
          message: 'Renewed',
          created_at: '2025-01-15T10:00:00Z',
        },
        {
          id: 2,
          charge_id: '123',
          action: 'renewal_attempt',
          status: 'success',
          message: 'Attempting renewal',
          created_at: '2025-01-14T10:00:00Z',
        },
      ];

      const mockBind = vi.fn().mockReturnValue({
        all: vi.fn().mockResolvedValue({ results: mockLogs }),
      });
      (mockDb.prepare as ReturnType<typeof vi.fn>).mockReturnValue({
        bind: mockBind,
      });

      const result = await repository.getRenewalLogs(OWNER_USER_ID, '123');

      expect(result).toHaveLength(2);
      expect(mockDb.prepare).toHaveBeenCalledWith(
        expect.stringMatching(
          /FROM renewal_logs r\s+WHERE r\.charge_id = \?.*b\.user_id = \? AND b\.charge_id = r\.charge_id/s,
        ),
      );
      expect(mockBind).toHaveBeenCalledWith('123', OWNER_USER_ID);
    });

    it('should return empty array when no logs', async () => {
      const mockBind = vi.fn().mockReturnValue({
        all: vi.fn().mockResolvedValue({ results: [] }),
      });
      (mockDb.prepare as ReturnType<typeof vi.fn>).mockReturnValue({
        bind: mockBind,
      });

      const result = await repository.getRenewalLogs(
        OWNER_USER_ID,
        'nonexistent',
      );

      expect(result).toHaveLength(0);
    });
  });
});

describe('createBookRecord', () => {
  it('should create record from charge without book info', () => {
    const charge = createMockCharge({
      id: 123,
      title: 'Library Book',
      isbn: '9780123456789',
      chargeDate: '2025-01-01',
      dueDate: '2025-01-15',
      renewCnt: 0,
    });

    const record = createBookRecord(charge);

    expect(record).toEqual({
      charge_id: '123',
      isbn: '9780123456789',
      isbn13: null,
      title: 'Library Book',
      author: '', // API doesn't provide author
      publisher: null,
      cover_url: null,
      description: null,
      pub_date: null,
      charge_date: '2025-01-01',
      due_date: '2025-01-15',
      discharge_date: null,
      renew_count: 0,
      is_renewable: 1,
    });
  });

  it('should create record with enriched book info from Kakao', () => {
    const charge = createMockCharge({
      id: 456,
      title: 'Library Title',
      author: 'Library Author',
      isbn: '9780123456789',
    });

    const bookInfo = createMockBookInfo({
      title: 'Enriched Title',
      author: 'Enriched Author',
      publisher: 'Great Publisher',
      coverUrl: 'https://cover.example.com/book.jpg',
      description: 'A great book description',
    });

    const record = createBookRecord(charge, bookInfo);

    expect(record.title).toBe('Enriched Title');
    expect(record.author).toBe('Enriched Author');
    expect(record.publisher).toBe('Great Publisher');
    expect(record.cover_url).toBe('https://cover.example.com/book.jpg');
    expect(record.description).toBe('A great book description');
  });

  it('should fallback to charge data when book info is null', () => {
    const charge = createMockCharge({
      id: 789,
      title: 'Fallback Title',
    });

    const record = createBookRecord(charge, null);

    expect(record.title).toBe('Fallback Title');
    expect(record.author).toBe(''); // API doesn't provide author
    expect(record.publisher).toBeNull();
  });

  it('should use book info ISBN when charge ISBN is empty', () => {
    const charge = createMockCharge({
      id: 101,
      isbn: '',
    });

    const bookInfo = createMockBookInfo({
      isbn: '9999999999',
    });

    const record = createBookRecord(charge, bookInfo);

    expect(record.isbn).toBe('9999999999');
  });

  it('should normalize charge and due dates to YYYY-MM-DD', () => {
    const charge = createMockCharge({
      id: 202,
      chargeDate: '2025-12-01 00:00:00',
      dueDate: '2025-12-31 00:00:00',
    });

    const record = createBookRecord(charge);

    expect(record.charge_date).toBe('2025-12-01');
    expect(record.due_date).toBe('2025-12-31');
  });

  it.each([
    ['2026-11-29T15:00:00Z', '2026-11-30'],
    ['2026-11-30T00:00:00+09:00', '2026-11-30'],
    ['2026-11-30garbage', ''],
  ])('stores the valid KST due date for %s', (dueDate, expected) => {
    const record = createBookRecord(createMockCharge({ dueDate }));
    expect(record.due_date).toBe(expected);
  });
});

describe('createBookRepository', () => {
  it('should create repository instance', () => {
    const mockDb = createMockD1();
    const repository = createBookRepository(mockDb);

    expect(repository).toBeInstanceOf(BookRepository);
  });
});

describe('findDueSoonBooks', () => {
  let mockDb: D1Database;
  let repository: BookRepository;

  beforeEach(() => {
    mockDb = createMockD1();
    repository = new BookRepository(mockDb);
  });

  it('queries books with discharge_date IS NULL and due_date in range, ordered by due_date ASC', async () => {
    const mockResults = [
      createMockBookRecord({ charge_id: '1', due_date: '2025-01-15' }),
      createMockBookRecord({ charge_id: '2', due_date: '2025-01-18' }),
    ];

    const mockAll = vi.fn().mockResolvedValue({ results: mockResults });
    const mockBind = vi.fn().mockReturnValue({ all: mockAll });
    (mockDb.prepare as ReturnType<typeof vi.fn>).mockReturnValue({
      bind: mockBind,
    });

    const books = await repository.findDueSoonBooks(
      USER_ID,
      '2025-01-15',
      '2025-01-22',
    );

    expect(mockDb.prepare).toHaveBeenCalledWith(
      expect.stringMatching(
        /user_id = \?.*discharge_date IS NULL.*due_date >= \?.*due_date <= \?/s,
      ),
    );
    expect(mockBind).toHaveBeenCalledWith(USER_ID, '2025-01-15', '2025-01-22');
    expect(books).toEqual(mockResults);
  });

  it('returns empty array when no books are due soon', async () => {
    const mockAll = vi.fn().mockResolvedValue({ results: [] });
    const mockBind = vi.fn().mockReturnValue({ all: mockAll });
    (mockDb.prepare as ReturnType<typeof vi.fn>).mockReturnValue({
      bind: mockBind,
    });

    const books = await repository.findDueSoonBooks(
      USER_ID,
      '2025-01-15',
      '2025-01-22',
    );

    expect(books).toEqual([]);
  });
});
