-- Replace the old UNIQUE(user_id, charge_id). Preserve its error text for
-- overlapping syncs on the deployed Worker by indexing each source separately.
CREATE TABLE books_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL DEFAULT 1 REFERENCES users(id),
    charge_id TEXT NOT NULL,
    isbn TEXT,
    isbn13 TEXT,
    title TEXT NOT NULL,
    author TEXT,
    publisher TEXT,
    cover_url TEXT,
    description TEXT,
    pub_date TEXT,
    charge_date DATE NOT NULL,
    due_date DATE NOT NULL,
    discharge_date DATE,
    renew_count INTEGER DEFAULT 0,
    is_renewable INTEGER CHECK (is_renewable IN (0, 1)),
    is_read INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    source TEXT NOT NULL DEFAULT 'library' CHECK (source IN ('library', 'manual')),
    reading_started_on DATE,
    reading_ended_on DATE,
    -- The old Worker omits library even for manual rows. Source takes
    -- precedence there and the API exposes no lending library for them.
    library TEXT NOT NULL DEFAULT 'knue' CHECK (library IN ('knue', 'sejong'))
);

INSERT INTO books_new SELECT books.*, 'knue' FROM books;
UPDATE sqlite_sequence SET seq = (SELECT seq FROM sqlite_sequence WHERE name = 'books')
WHERE name = 'books_new' AND EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'books');

-- D1 enforces cascading foreign keys during DROP TABLE. Move both levels
-- out of the way, retaining note IDs and the notes sequence.
CREATE TABLE notes_backup AS SELECT * FROM notes;
CREATE TABLE note_send_stats_backup AS SELECT * FROM note_send_stats;
CREATE TABLE note_proof_dismissals_backup AS SELECT * FROM note_proof_dismissals;
DELETE FROM note_proof_dismissals;
DELETE FROM note_send_stats;
DELETE FROM notes;
DROP TABLE books;
ALTER TABLE books_new RENAME TO books;
INSERT INTO notes SELECT * FROM notes_backup;
INSERT INTO note_send_stats SELECT * FROM note_send_stats_backup;
INSERT INTO note_proof_dismissals SELECT * FROM note_proof_dismissals_backup;
DROP TABLE note_proof_dismissals_backup;
DROP TABLE notes_backup;
DROP TABLE note_send_stats_backup;

CREATE UNIQUE INDEX idx_books_knue_charge ON books(user_id, charge_id)
    WHERE source = 'library' AND library = 'knue';
CREATE UNIQUE INDEX idx_books_sejong_charge ON books(user_id, charge_id)
    WHERE source = 'library' AND library = 'sejong';
CREATE UNIQUE INDEX idx_books_manual_charge ON books(user_id, charge_id)
    WHERE source = 'manual';
CREATE UNIQUE INDEX idx_books_on_loan_manual_isbn ON books(user_id, isbn)
    WHERE source = 'manual' AND discharge_date IS NULL AND isbn <> '';
CREATE INDEX idx_books_user_charge_date ON books(user_id, charge_date DESC);
CREATE INDEX idx_books_user_isbn_charge_date ON books(user_id, isbn, charge_date DESC);
