ALTER TABLE books ADD COLUMN reading_started_on DATE;
ALTER TABLE books ADD COLUMN reading_ended_on DATE;

-- SQLite requires a table rebuild to remove NOT NULL. Clear the child rows
-- before the drop and restore them once their original note IDs exist again.
CREATE TABLE notes_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    book_id INTEGER NOT NULL,
    page_number INTEGER,
    content TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
);

INSERT INTO notes_new (id, book_id, page_number, content, created_at, updated_at)
SELECT id, book_id, page_number, content, created_at, updated_at
FROM notes;

-- Retain the high-water mark even when the newest notes have been deleted.
DELETE FROM sqlite_sequence WHERE name = 'notes_new';
INSERT INTO sqlite_sequence (name, seq)
SELECT 'notes_new', seq FROM sqlite_sequence WHERE name = 'notes';

CREATE TABLE note_send_stats_backup AS SELECT * FROM note_send_stats;
DELETE FROM note_send_stats;
DROP TABLE notes;
ALTER TABLE notes_new RENAME TO notes;

CREATE INDEX idx_notes_book_id ON notes(book_id);
CREATE INDEX idx_notes_page_number ON notes(book_id, page_number);

INSERT INTO note_send_stats (note_id, send_count, last_sent_at)
SELECT note_id, send_count, last_sent_at FROM note_send_stats_backup;

DROP TABLE note_send_stats_backup;
