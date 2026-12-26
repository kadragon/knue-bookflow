/// <reference types="node" />

import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { applyMigrations, listMigrations } from './helpers/sqlite-d1';

it('upgrades populated shelves and supports the deployed KNUE Worker between migrations and deployment', () => {
  const db = new DatabaseSync(':memory:');
  const migrations = listMigrations();
  const books = migrations.findIndex((name) =>
    name.endsWith('_scope_books_to_libraries.sql'),
  );
  const plans = migrations.findIndex((name) =>
    name.endsWith('_scope_plans_to_libraries.sql'),
  );
  expect(books).toBeGreaterThan(0);
  expect(plans).toBeGreaterThan(books);
  applyMigrations(db, migrations.slice(0, books));
  db.exec(`
    INSERT INTO books (id, charge_id, title, isbn, charge_date, due_date, is_read, source,
      reading_started_on, reading_ended_on)
    VALUES (7, '42', 'Book', '123', '2026-01-01', '2026-01-10', 2, 'library', '2026-01-02', '2026-01-08'),
           (8, 'manual:1', 'Manual', '123', '2026-01-01', '2026-01-01', 0, 'manual', NULL, NULL);
    INSERT INTO notes (id, book_id, content) VALUES (12, 7, 'library note'), (13, 8, 'manual note');
    UPDATE notes SET proof_version = 'version-1', proof_result = '[]' WHERE id = 12;
    INSERT INTO note_proof_dismissals (note_id,content_hash) VALUES (12,'first'), (13,'second');
    INSERT INTO note_send_stats (note_id, send_count) VALUES (12, 4);
    INSERT INTO planned_loans (id, library_biblio_id, source, title, author)
    VALUES (5, 123, 'request_book', 'Planned', 'A');
    INSERT INTO planned_loan_dismissals (id, library_biblio_id) VALUES (6, 456);
    UPDATE sqlite_sequence SET seq = 99 WHERE name IN ('books','notes','planned_loans','planned_loan_dismissals');
  `);
  const rows = (table: string) =>
    db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
  const oldBooks = rows('books');
  const notes = rows('notes');
  const proofDismissals = rows('note_proof_dismissals');
  const stats = rows('note_send_stats');
  const oldPlans = rows('planned_loans');
  const oldDismissals = rows('planned_loan_dismissals');

  applyMigrations(db, migrations.slice(books, plans));
  expect(rows('books')).toEqual(
    oldBooks.map((row) => ({ ...row, library: 'knue' })),
  );
  expect(rows('notes')).toEqual(notes);
  expect(rows('note_proof_dismissals')).toEqual(proofDismissals);
  expect(rows('note_send_stats')).toEqual(stats);
  const insertBook =
    db.prepare(`INSERT INTO books (user_id, charge_id, source, title, isbn, charge_date, due_date)
     VALUES (1, ?, ?, 'Title', '123', '2026-02-01', '2026-02-15')`);
  expect(insertBook.run('43', 'library').lastInsertRowid).toBe(100);
  expect(() => insertBook.run('43', 'library')).toThrow(
    'books.user_id, books.charge_id',
  );
  expect(() => insertBook.run('manual:2', 'manual')).toThrow(
    'books.user_id, books.isbn',
  );
  expect(
    db
      .prepare(
        'UPDATE books SET renew_count = 1 WHERE user_id = ? AND charge_id = ?',
      )
      .run(1, '43').changes,
  ).toBe(1);
  expect(
    db.prepare('SELECT library, renew_count FROM books WHERE id = 100').get(),
  ).toEqual({ library: 'knue', renew_count: 1 });
  expect(
    db
      .prepare("INSERT INTO notes (book_id, content) VALUES (100, 'next')")
      .run().lastInsertRowid,
  ).toBe(100);

  applyMigrations(db, [migrations[plans]]);
  expect(rows('planned_loans')).toEqual([
    { ...oldPlans[0], library: 'knue', catalog_id: '123' },
  ]);
  expect(rows('planned_loan_dismissals')).toEqual([
    { ...oldDismissals[0], library: 'knue', catalog_id: '456' },
  ]);

  // Replay the old request import, numeric reads, dismissal and cleanup.
  const legacyInsert =
    db.prepare(`INSERT INTO planned_loans (user_id, library_biblio_id, source, title, author)
    SELECT 1, ?, 'request_book', 'New', 'B' WHERE NOT EXISTS (
      SELECT 1 FROM planned_loan_dismissals WHERE user_id = 1 AND library_biblio_id = ?)
    RETURNING id, library_biblio_id`);
  expect(legacyInsert.get(789, 789)).toEqual({
    id: 100,
    library_biblio_id: 789,
  });
  expect(() => legacyInsert.get(789, 789)).toThrow(
    'planned_loans.user_id, planned_loans.library_biblio_id',
  );
  expect(rows('planned_loans')[1]).toMatchObject({
    catalog_id: '789',
    library: 'knue',
  });
  db.exec(`INSERT OR IGNORE INTO planned_loan_dismissals (user_id, library_biblio_id)
     SELECT user_id, library_biblio_id FROM planned_loans WHERE id = 100 AND user_id = 1 AND source = 'request_book'`);
  expect(rows('planned_loan_dismissals')[1]).toMatchObject({
    id: 100,
    library_biblio_id: 789,
    catalog_id: '789',
    library: 'knue',
  });
  expect(
    db
      .prepare(
        'DELETE FROM planned_loans WHERE user_id = ? AND library_biblio_id IN (?)',
      )
      .run(1, 789).changes,
  ).toBe(1);
  expect(legacyInsert.get(789, 789)).toBeUndefined();
  // A running legacy sync may finish after the new Worker has written.
  db.exec(`INSERT INTO planned_loans (user_id, library, catalog_id, source, title, author)
    VALUES (1, 'knue', '77', 'search', 'New KNUE', 'A'),
           (1, 'sejong', '77', 'search', 'Sejong', 'B'),
           (1, 'knue', '0077', 'search', 'Opaque', 'C')`);
  expect(
    db
      .prepare(
        'DELETE FROM planned_loans WHERE user_id = 1 AND library_biblio_id = ?',
      )
      .run(77).changes,
  ).toBe(1);
  expect(rows('planned_loans').map((row) => row.catalog_id)).toEqual([
    '123',
    '77',
    '0077',
  ]);
  db.exec(`INSERT INTO planned_loan_dismissals (user_id, library, catalog_id) VALUES (1,'knue','77');
    INSERT OR IGNORE INTO planned_loan_dismissals (user_id, library_biblio_id) VALUES (1,77)`);
  expect(legacyInsert.get(77, 77)).toBeUndefined();
  expect(rows('planned_loan_dismissals').map((row) => row.catalog_id)).toEqual([
    '456',
    '789',
    '77',
  ]);
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  db.close();
});
