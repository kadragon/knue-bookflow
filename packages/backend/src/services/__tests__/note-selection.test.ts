/**
 * Note selection service tests
 */

import { describe, expect, it, vi } from 'vitest';
import {
  createMigratedDatabase,
  createSqliteD1,
} from '../../__tests__/helpers/sqlite-d1';
import type { BookRecord, Env, NoteRecord } from '../../types';
import {
  drawPracticeNote,
  type NoteCandidate,
  type NoteSelectionDeps,
  type NoteSelectionRepository,
  selectNoteCandidate,
} from '../note-selection';

const USER_ID = 7;

function kstDayStart(dateStr: string): Date {
  return new Date(`${dateStr}T00:00:00+09:00`);
}

function createCandidate(
  overrides: Partial<{
    note: Partial<NoteRecord>;
    book: Partial<BookRecord>;
    sendCount: number;
    lastSentAt: string | null;
  }> = {},
): NoteCandidate {
  const book: BookRecord = {
    id: 1,
    charge_id: 'c1',
    isbn: '9780000000001',
    title: '테스트 북',
    author: '홍길동',
    publisher: '테스트 출판사',
    cover_url: null,
    description: null,
    charge_date: '2025-01-01',
    due_date: '2025-01-10',
    renew_count: 0,
    is_read: 0,
    ...overrides.book,
  } as BookRecord;

  const note: NoteRecord = {
    id: 1,
    book_id: book.id ?? 1,
    page_number: 12,
    content: '메모 내용',
    ...overrides.note,
  } as NoteRecord;

  return {
    book,
    note,
    sendCount: overrides.sendCount ?? 0,
    lastSentAt: overrides.lastSentAt ?? null,
  };
}

function makeFakeRepo(
  candidates: NoteCandidate[],
): NoteSelectionRepository & { incrementCallCount: number } {
  let incrementCallCount = 0;
  return {
    getNoteCandidates: vi.fn().mockResolvedValue(candidates),
    incrementSendCount: vi.fn(async () => {
      incrementCallCount++;
      return true;
    }),
    get incrementCallCount() {
      return incrementCallCount;
    },
  };
}

// ── selectNoteCandidate (same logic as before, tests ported from note-broadcast.test.ts) ──

describe('selectNoteCandidate', () => {
  const NOW = new Date('2026-05-26T03:00:00Z');

  it('returns null when there are no candidates', () => {
    expect(selectNoteCandidate([])).toBeNull();
  });

  it('cooldown filter excludes notes sent within 7 days', () => {
    const recentAt = new Date(
      NOW.getTime() - 2 * 24 * 60 * 60 * 1000,
    ).toISOString();
    const candidates: NoteCandidate[] = [
      createCandidate({ note: { id: 1 }, sendCount: 1, lastSentAt: recentAt }),
      createCandidate({ note: { id: 2 }, sendCount: 0, lastSentAt: null }),
      createCandidate({ note: { id: 3 }, sendCount: 0, lastSentAt: null }),
    ];

    const results = new Set<number>();
    for (let i = 0; i <= 100; i++) {
      const pick = selectNoteCandidate(candidates, () => i / 100, { now: NOW });
      if (pick?.note.id) results.add(pick.note.id);
    }

    expect(results.has(1)).toBe(false);
    expect(results.has(2)).toBe(true);
    expect(results.has(3)).toBe(true);
  });

  it.each([
    ['2026-05-19T03:00:00.001Z', 2],
    ['2026-05-19T03:00:00.000Z', 2],
    ['2026-05-19T02:59:59.999Z', 1],
  ] as const)(
    'requires more than seven days since %s',
    (lastSentAt, expectedId) => {
      const candidates = [
        createCandidate({ note: { id: 1 }, sendCount: 1, lastSentAt }),
        createCandidate({ note: { id: 2 } }),
      ];
      expect(
        selectNoteCandidate(candidates, () => 0, { now: NOW })?.note.id,
      ).toBe(expectedId);
    },
  );

  it('falls back to all candidates when all are within cooldown window', () => {
    const recentAt = new Date(
      NOW.getTime() - 1 * 24 * 60 * 60 * 1000,
    ).toISOString();
    const candidates: NoteCandidate[] = [
      createCandidate({ note: { id: 1 }, sendCount: 2, lastSentAt: recentAt }),
      createCandidate({ note: { id: 2 }, sendCount: 3, lastSentAt: recentAt }),
    ];

    const pick = selectNoteCandidate(candidates, () => 0, { now: NOW });

    expect(pick).not.toBeNull();
    expect([1, 2]).toContain(pick?.note.id);
  });

  it('weighted random favors lower sendCount', () => {
    const candidates: NoteCandidate[] = [
      createCandidate({ note: { id: 1 }, sendCount: 0, lastSentAt: null }),
      createCandidate({ note: { id: 2 }, sendCount: 4, lastSentAt: null }),
    ];

    const pickLow = selectNoteCandidate(candidates, () => 0.5, { now: NOW });
    const pickHigh = selectNoteCandidate(candidates, () => 0.95, { now: NOW });

    expect(pickLow?.note.id).toBe(1);
    expect(pickHigh?.note.id).toBe(2);
  });

  it('boundary: randomFn()=0 always picks first pool entry', () => {
    const candidates: NoteCandidate[] = [
      createCandidate({ note: { id: 1 }, sendCount: 0, lastSentAt: null }),
      createCandidate({ note: { id: 2 }, sendCount: 0, lastSentAt: null }),
    ];
    expect(
      selectNoteCandidate(candidates, () => 0, { now: NOW })?.note.id,
    ).toBe(1);
  });

  it('boundary: randomFn()=1 exercises pool fallback', () => {
    const candidates: NoteCandidate[] = [
      createCandidate({ note: { id: 7 }, sendCount: 0, lastSentAt: null }),
    ];
    expect(
      selectNoteCandidate(candidates, () => 1, { now: NOW })?.note.id,
    ).toBe(7);
  });

  it('invalid lastSentAt (NaN) excluded from eligible; cooldown fallback returns it', () => {
    const candidates: NoteCandidate[] = [
      createCandidate({
        note: { id: 1 },
        sendCount: 0,
        lastSentAt: 'not-a-date',
      }),
    ];
    expect(
      selectNoteCandidate(candidates, () => 0, { now: NOW })?.note.id,
    ).toBe(1);
  });
});

// ── drawPracticeNote ──

describe('drawPracticeNote', () => {
  // KST today: 2026-06-09, use UTC noon to be safely within that KST day
  const KST_TODAY_UTC = new Date('2026-06-09T03:00:00Z'); // 12:00 KST

  it('retries a forced redraw when the selected note disappears and today’s draw remains', async () => {
    const current = createCandidate({
      note: { id: 1 },
      lastSentAt: '2026-06-09T00:00:00Z',
    });
    const deleted = createCandidate({ note: { id: 2 } });
    const survivor = createCandidate({ note: { id: 3 } });
    const repo = makeFakeRepo([current, survivor]);
    vi.mocked(repo.getNoteCandidates).mockResolvedValueOnce([
      current,
      deleted,
      survivor,
    ]);
    vi.mocked(repo.incrementSendCount).mockResolvedValueOnce(false);

    const result = await drawPracticeNote(baseEnv as never, USER_ID, {
      repository: repo,
      now: KST_TODAY_UTC,
      randomFn: () => 0,
      force: true,
    });

    expect(result?.note.id).toBe(3);
    expect(
      vi.mocked(repo.incrementSendCount).mock.calls.map(([, id]) => id),
    ).toEqual([2, 3]);
  });

  const baseEnv = {
    DB: {} as D1Database,
    ASSETS: {} as Fetcher,
    KAKAO_REST_API_KEY: '',
    TELEGRAM_BOT_TOKEN: '',
    TELEGRAM_CHAT_ID: '',
    ENVIRONMENT: 'test',
  };

  it('records one note for concurrent first loads per user and KST day', async () => {
    const db = createMigratedDatabase();
    try {
      db.exec(`
        INSERT INTO users (id, email, access_sub) VALUES (2, 'second@example.com', 'second');
        INSERT INTO books (id, user_id, charge_id, isbn, title, author, charge_date, due_date, renew_count)
        VALUES (1, 1, 'a', '111', 'One', 'A', '2026-06-01', '2026-06-30', 0),
               (2, 2, 'b', '222', 'Two', 'B', '2026-06-01', '2026-06-30', 0);
        INSERT INTO notes (id, book_id, content)
        VALUES (1, 1, 'First'), (2, 1, 'Second'), (3, 2, 'Third');
      `);
      const env = { DB: createSqliteD1(db) } as Env;
      const now = kstDayStart('2026-06-09');
      const [first, second] = await Promise.all(
        [0, 0.99].map((value) =>
          drawPracticeNote(env, 1, { now, randomFn: () => value }),
        ),
      );
      expect(first).not.toBeNull();
      expect(second?.note.id).toBe(first?.note.id);
      expect(
        db.prepare('SELECT note_id, send_count FROM note_send_stats').all(),
      ).toEqual([{ note_id: first?.note.id, send_count: 1 }]);
      expect((await drawPracticeNote(env, 2, { now }))?.note.id).toBe(3);

      const redraw = await drawPracticeNote(env, 1, {
        now: new Date(now.getTime() + 1000),
        force: true,
      });
      expect(redraw).not.toBeNull();
      expect(redraw?.note.id).not.toBe(first?.note.id);
      await drawPracticeNote(env, 1, { now: kstDayStart('2026-06-10') });
      expect(
        db
          .prepare('SELECT SUM(send_count) AS total FROM note_send_stats')
          .get(),
      ).toEqual({ total: 4 });
    } finally {
      db.close();
    }
  });

  it.each([true, false])(
    'handles deletion before recording (survivor: %s)',
    async (hasSurvivor) => {
      const remaining = hasSurvivor
        ? [createCandidate({ note: { id: 2 } })]
        : [];
      const repo = makeFakeRepo(remaining);
      vi.mocked(repo.getNoteCandidates).mockResolvedValueOnce([
        createCandidate({ note: { id: 1 } }),
        ...remaining,
      ]);
      vi.mocked(repo.incrementSendCount).mockResolvedValueOnce(false);

      const result = await drawPracticeNote(baseEnv as never, USER_ID, {
        repository: repo,
        now: KST_TODAY_UTC,
        randomFn: () => 0,
      });

      expect(result).toBe(remaining[0] ?? null);
      expect(repo.incrementSendCount).toHaveBeenCalledTimes(
        hasSurvivor ? 2 : 1,
      );
      if (hasSurvivor) {
        expect(repo.incrementSendCount).toHaveBeenLastCalledWith(
          USER_ID,
          2,
          KST_TODAY_UTC,
          kstDayStart('2026-06-09').getTime(),
        );
      }
    },
  );

  it('returns null when no candidates exist', async () => {
    const repo = makeFakeRepo([]);
    const deps: NoteSelectionDeps = { repository: repo, now: KST_TODAY_UTC };
    const result = await drawPracticeNote(baseEnv as never, USER_ID, deps);
    expect(result).toBeNull();
  });

  it('draws and records when no note was selected today', async () => {
    const yesterday = new Date(
      KST_TODAY_UTC.getTime() - 24 * 60 * 60 * 1000,
    ).toISOString();
    const candidates = [
      createCandidate({ note: { id: 1 }, sendCount: 0, lastSentAt: null }),
      createCandidate({ note: { id: 2 }, sendCount: 1, lastSentAt: yesterday }),
    ];
    const repo = makeFakeRepo(candidates);
    const deps: NoteSelectionDeps = {
      repository: repo,
      randomFn: () => 0,
      now: KST_TODAY_UTC,
    };

    const result = await drawPracticeNote(baseEnv as never, USER_ID, deps);

    expect(result).not.toBeNull();
    expect(repo.incrementSendCount).toHaveBeenCalledTimes(1);
    expect(repo.getNoteCandidates).toHaveBeenCalledWith(USER_ID);
    expect(repo.incrementSendCount).toHaveBeenCalledWith(
      USER_ID,
      result!.note.id,
      KST_TODAY_UTC,
      kstDayStart('2026-06-09').getTime(),
    );
  });

  it('returns the already-drawn note without re-recording when called again today', async () => {
    const clearlyTodayKST = '2026-06-09T00:00:00+09:00'; // midnight KST = 2026-06-08T15:00:00Z
    const alreadyDrawn = createCandidate({
      note: { id: 5 },
      sendCount: 3,
      lastSentAt: new Date(clearlyTodayKST).toISOString(),
    });
    const other = createCandidate({
      note: { id: 9 },
      sendCount: 0,
      lastSentAt: null,
    });
    const repo = makeFakeRepo([alreadyDrawn, other]);
    const deps: NoteSelectionDeps = {
      repository: repo,
      now: KST_TODAY_UTC,
    };

    const result = await drawPracticeNote(baseEnv as never, USER_ID, deps);

    expect(result?.note.id).toBe(5);
    expect(repo.incrementSendCount).not.toHaveBeenCalled();
  });

  it('returns the note drawn last today, so a redraw is kept', async () => {
    const drawnAt = (id: number, time: string) =>
      createCandidate({
        note: { id },
        sendCount: 1,
        lastSentAt: new Date(`2026-06-09T${time}+09:00`).toISOString(),
      });
    const repo = makeFakeRepo([
      drawnAt(5, '08:00:00'),
      drawnAt(9, '10:00:00'),
      drawnAt(3, '09:00:00'),
    ]);

    const result = await drawPracticeNote(baseEnv as never, USER_ID, {
      repository: repo,
      now: KST_TODAY_UTC,
    });

    expect(result?.note.id).toBe(9);
    expect(repo.incrementSendCount).not.toHaveBeenCalled();
  });

  it('force=true always draws a new note and records even when today note exists', async () => {
    const clearlyTodayKST = '2026-06-09T00:00:00+09:00';
    const alreadyDrawn = createCandidate({
      note: { id: 5 },
      sendCount: 3,
      lastSentAt: new Date(clearlyTodayKST).toISOString(),
    });
    const other = createCandidate({
      note: { id: 9 },
      sendCount: 0,
      lastSentAt: null,
    });
    const repo = makeFakeRepo([alreadyDrawn, other]);
    const deps: NoteSelectionDeps = {
      repository: repo,
      randomFn: () => 0,
      now: KST_TODAY_UTC,
      force: true,
    };

    const result = await drawPracticeNote(baseEnv as never, USER_ID, deps);

    expect(result).not.toBeNull();
    expect(repo.incrementSendCount).toHaveBeenCalledTimes(1);
  });

  it('yesterday note is NOT treated as today — draws fresh', async () => {
    // lastSentAt is yesterday KST: 2026-06-08T23:59:59+09:00 = 2026-06-08T14:59:59Z
    const yesterdayKSTEnd = new Date('2026-06-08T14:59:59Z').toISOString();
    const candidate = createCandidate({
      note: { id: 3 },
      sendCount: 1,
      lastSentAt: yesterdayKSTEnd,
    });
    const repo = makeFakeRepo([candidate]);
    const deps: NoteSelectionDeps = {
      repository: repo,
      randomFn: () => 0,
      now: KST_TODAY_UTC,
    };

    await drawPracticeNote(baseEnv as never, USER_ID, deps);

    // Must record because yesterday ≠ today
    expect(repo.incrementSendCount).toHaveBeenCalledTimes(1);
  });
});
