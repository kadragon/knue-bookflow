/// <reference types="node" />

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { URL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../index';
import { createBookRecord } from '../services/book-repository';
import { foldContentLine } from '../services/due-date-calendar';
import type { Charge, Env } from '../types';
import {
  applyMigrations,
  createSqliteD1,
  listMigrations,
} from './helpers/sqlite-d1';

const token = `bf_${'a'.repeat(64)}`;
const url = 'https://bookflow.test/api/calendar.ics';
const ctx = {} as ExecutionContext;
const readMigration = (name: string) =>
  readFileSync(new URL(`../../migrations/${name}`, import.meta.url), 'utf8');
const renewalEligibilityMigration = readMigration(
  '0015_add_loan_renewal_eligibility.sql',
);
const bookSourceMigration = readMigration('0021_add_books_source.sql');
const calendarFeedsMigration = readMigration('0028_calendar_feeds.sql');

describe('loan due date calendar feed', () => {
  let db: DatabaseSync;
  let env: Env;
  let prepare: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    db.exec(
      'CREATE TABLE books (user_id INTEGER NOT NULL DEFAULT 1, title TEXT NOT NULL, due_date DATE, discharge_date DATE, renew_count INTEGER DEFAULT 0)',
    );
    db.exec(renewalEligibilityMigration);
    db.exec(bookSourceMigration);
    db.exec(
      "ALTER TABLE books ADD COLUMN library TEXT NOT NULL DEFAULT 'knue'",
    );
    db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY)');
    db.exec(calendarFeedsMigration);
    db.exec('INSERT INTO users (id) VALUES (1), (2)');
    db.prepare(
      'INSERT INTO calendar_feeds (user_id, token_digest) VALUES (1, ?)',
    ).run(createHash('sha256').update(token).digest('base64'));
    db.exec(readMigration('0027_library_accounts.sql'));
    db.exec(readMigration('0030_library_sync_reason.sql'));
    db.exec(`INSERT OR REPLACE INTO library_accounts
      (user_id, library, state, ciphertext, iv, key_version, last_sync_result)
      VALUES (1, 'knue', 'connected', 'private-data', 'iv', 1, 'success'),
             (1, 'sejong', 'connected', 'private-data', 'iv', 1, 'success'),
             (2, 'sejong', 'connected', 'private-data', 'iv', 1, 'success')`);
    prepare = vi.fn(createSqliteD1(db).prepare);
    env = { DB: { prepare } } as unknown as Env;
  });

  afterEach(() => {
    db.close();
    vi.restoreAllMocks();
  });

  function addLoan(
    title: string,
    due: string | null,
    renewCount: number | null = 1,
    returned: string | null = null,
    isRenewable: 0 | 1 | null = null,
    userId = 1,
    source: 'library' | 'manual' = 'library',
  ) {
    db.prepare(
      'INSERT INTO books (user_id, title, due_date, discharge_date, renew_count, is_renewable, source) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(userId, title, due, returned, renewCount, isRenewable, source);
  }

  function fetchFeed(query = `?token=${token}`) {
    return worker.fetch(new Request(url + query), env, ctx);
  }

  it('groups loans that cannot be renewed by KST date and lists their titles', async () => {
    addLoan('First title', '2026-11-30');
    addLoan('First title', '2026-11-30 00:00:00', 2);
    const synced = createBookRecord({
      id: 3,
      biblio: { titleStatement: 'Synced title', isbn: '' },
      chargeDate: '2026-11-16',
      dueDate: '2026-11-29T15:00:00Z',
      renewCnt: 1,
    } as Charge);
    addLoan(synced.title, synced.due_date, synced.renew_count);
    addLoan('Legacy title', '2026-11-29T15:00:00Z');
    addLoan('Later title', '2026-12-01');
    addLoan('Blocked title', '2026-11-30', 0, null, 0);
    addLoan('Renewable title', '2026-11-30', 0, null, 1);
    addLoan('Unknown count', '2026-11-30', null);
    addLoan('Returned title', '2026-11-30', 0, '2026-11-23', 0);
    addLoan('Manual title', '2026-11-30', 1, null, 0, 1, 'manual');
    addLoan('Invalid date', '2026-02-30');
    addLoan('Numeric date', '20261130');
    addLoan('Invalid suffix', '2026-11-30garbage');
    addLoan('Invalid time', '2026-11-30 25:00:00');
    addLoan('Missing date', null);
    addLoan('Empty date', '');

    const response = await fetchFeed();
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe(
      'text/calendar; charset=utf-8',
    );
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');

    const ics = await response.text();
    expect(ics).toMatch(/^BEGIN:VCALENDAR\r\n/);
    expect(ics).toMatch(/END:VCALENDAR\r\n$/);
    expect(ics.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/);
    expect(ics).toContain('X-WR-CALNAME:');
    expect(ics).toContain('X-WR-TIMEZONE:Asia/Seoul\r\n');
    expect(ics).toContain('REFRESH-INTERVAL;VALUE=DURATION:PT1H\r\n');
    expect(ics).toContain('X-PUBLISHED-TTL:PT1H\r\n');
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(2);
    expect(ics).toMatch(
      /UID:due-20261130@knue-bookflow\r\nDTSTAMP:\d{8}T\d{6}Z\r\nDTSTART;VALUE=DATE:20261130\r\nDTEND;VALUE=DATE:20261201\r\nSUMMARY:5권 반납\r\n/,
    );
    expect(ics.replaceAll('\r\n ', '')).toContain(
      'DESCRIPTION:Blocked title\\nFirst title\\nFirst title\\nLegacy title\\nSynced title\r\n',
    );
    expect(ics).toContain('SUMMARY:1권 반납\r\nDESCRIPTION:Later title\r\n');
    expect(ics).not.toMatch(
      /Renewable title|Unknown count|Returned title|Manual title|ATTENDEE:|ORGANIZER:/,
    );
    expect(
      ics.split('\r\n').every((line) => Buffer.byteLength(line) <= 75),
    ).toBe(true);
  });

  it.each([
    ['disconnected', null, '연결 해제'],
    ['suspended', 'success', '로그인 확인 필요'],
    ['connected', 'failure', '최근 동기화 실패'],
  ])(
    'marks only the subscriber’s affected loan (%s)',
    async (state, result, reason) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        addLoan('A', '2026-11-30');
        addLoan('B', '2026-11-30');
        addLoan('C', '2026-12-01');
        db.exec("UPDATE books SET library = 'sejong' WHERE title = 'B'");
        const before = await (await fetchFeed()).text();
        expect(before).toContain('DESCRIPTION:A\\nB\r\n');
        if (state === 'disconnected') {
          db.exec(
            "UPDATE library_accounts SET state = 'disconnected', ciphertext = NULL, iv = NULL, key_version = NULL WHERE user_id = 1 AND library = 'sejong'",
          );
        }
        db.prepare(`UPDATE library_accounts SET state = ?, last_sync_result = ?,
        last_sync_reason = 'private-error'
        WHERE user_id = 1 AND library = 'sejong'`).run(state, result);
        const after = await (await fetchFeed()).text();
        expect(after).toBe(
          before.replace(
            'DESCRIPTION:A\\nB',
            foldContentLine(`DESCRIPTION:A\\nB [국립세종도서관 · ${reason}]`),
          ),
        );
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('keeps the stored event when account lookup fails', async () => {
    addLoan('Stored', '2026-11-30');
    db.exec('DROP TABLE library_accounts');
    const response = await fetchFeed();
    expect(response.status).toBe(200);
    const ics = (await response.text()).replaceAll('\r\n ', '');
    expect(ics).toContain('UID:due-20261130@knue-bookflow');
    expect(ics).toContain(
      'DESCRIPTION:Stored [한국교원대학교 도서관 · 연결 상태 확인 불가]\r\n',
    );
  });

  it('adds a loan to its new due date after using its renewal allowance', async () => {
    addLoan('Renewed', '2026-11-30', 0);
    addLoan('Already due later', '2026-12-07');
    const before = await (await fetchFeed()).text();
    expect(before).not.toContain('UID:due-20261130@knue-bookflow');
    expect(before).toContain('UID:due-20261207@knue-bookflow');

    db.exec(
      "UPDATE books SET due_date = '2026-12-07', renew_count = 1 WHERE title = 'Renewed'",
    );
    const after = await (await fetchFeed()).text();
    expect(after.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    expect(after).toContain('UID:due-20261207@knue-bookflow');
    expect(after).toContain('SUMMARY:2권 반납');
    expect(after).toContain('DESCRIPTION:Already due later\\nRenewed\r\n');
    expect(after).not.toContain('UID:due-20261130@knue-bookflow');
  });

  it('serves an empty calendar when all active loans are renewable', async () => {
    addLoan('Returned', '2026-11-30', 1, '2026-11-23');
    addLoan('Renewable', '2026-11-30', 0, null, 1);
    addLoan('Legacy renewable', '2026-12-01', 0);
    const response = await fetchFeed();
    expect(response.status).toBe(200);
    const ics = await response.text();
    expect(ics).toContain('BEGIN:VTIMEZONE\r\nTZID:Asia/Seoul\r\n');
    expect(ics).not.toContain('BEGIN:VEVENT');
  });

  it('escapes and folds book titles in the calendar description', async () => {
    const longTitle = '한'.repeat(46);
    const controlCharacters = String.fromCharCode(0x01, 0x0b, 0x1f, 0x7f);
    addLoan(
      `${longTitle}📚: 쉼표, 세미콜론; 역슬래시\\\r\n둘째\r셋째\n넷째\t끝${controlCharacters}`,
      '2026-11-30',
    );

    const ics = await (await fetchFeed()).text();
    expect(ics).toContain('\r\n ');
    expect(ics.replaceAll('\r\n ', '')).toContain(
      `DESCRIPTION:${longTitle}📚: 쉼표\\, 세미콜론\\; 역슬래시\\\\\\n둘째\\n셋째\\n넷째\t끝\r\nEND:VEVENT`,
    );
    expect(
      ics.split('\r\n').every((line) => Buffer.byteLength(line) <= 75),
    ).toBe(true);
  });

  it('folds long lines on UTF-8 character boundaries', () => {
    const content = `SUMMARY:${'반'.repeat(46)}📚`;
    const folded = foldContentLine(content);
    const lines = folded.split('\r\n ');
    expect(lines).toHaveLength(3);
    expect(lines.join('')).toBe(content);
    expect(lines.slice(1).every((line) => Buffer.byteLength(line) <= 74)).toBe(
      true,
    );
    expect(Buffer.byteLength(lines[0])).toBe(74);
  });

  it("serves only the subscriber's loans", async () => {
    addLoan('Subscriber title', '2026-11-30');
    addLoan('Other title', '2026-11-30', 1, null, null, 2);

    const ics = await (await fetchFeed()).text();
    expect(ics).toContain('DESCRIPTION:Subscriber title\r\n');
    expect(ics).not.toContain('Other title');
  });

  it('returns calendar headers without a body on an authenticated HEAD', async () => {
    const response = await worker.fetch(
      new Request(`${url}?token=${token}`, { method: 'HEAD' }),
      env,
      ctx,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe(
      'text/calendar; charset=utf-8',
    );
    expect(await response.text()).toBe('');
  });

  it.each([
    ['old URL', '?token=test-calendar-token'],
    ['malformed token', `?token=${token}a`],
    ['empty token', '?token='],
    ['missing token', ''],
    ['repeated token', `?token=${token}&token=${token}`],
  ])('returns 404 before hashing or reading D1 for %s', async (_, query) => {
    const digest = vi.spyOn(crypto.subtle, 'digest');
    expect((await fetchFeed(query)).status).toBe(404);
    expect(digest).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  });
});

it('adds empty feeds without changing existing loans, notes or manual books', () => {
  const db = new DatabaseSync(':memory:');
  const migrations = listMigrations();
  const index = migrations.findIndex((name) =>
    name.endsWith('_calendar_feeds.sql'),
  );
  expect(index).toBeGreaterThan(0);
  applyMigrations(db, migrations.slice(0, index));
  db.exec(`INSERT INTO books (id, charge_id, title, charge_date, due_date, source)
    VALUES (1, 'c1', 'Loan', '2026-01-01', '2026-01-10', 'library'),
           (2, 'm1', 'Manual', '2026-01-01', '2026-01-01', 'manual');
    INSERT INTO notes (book_id, content) VALUES (1, 'note');`);
  const shelf = () =>
    db
      .prepare(
        'SELECT * FROM books LEFT JOIN notes ON notes.book_id = books.id ORDER BY books.id',
      )
      .all();
  const before = shelf();
  applyMigrations(db, [migrations[index]]);
  expect(shelf()).toEqual(before);
  expect(db.prepare('SELECT * FROM calendar_feeds').all()).toEqual([]);
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  db.close();
});
