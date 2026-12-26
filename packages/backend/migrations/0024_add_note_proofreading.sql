-- A new version identifies each content edit, even when reverting to older text.
ALTER TABLE notes ADD COLUMN proof_version TEXT;
ALTER TABLE notes ADD COLUMN proof_started_at DATETIME;
ALTER TABLE notes ADD COLUMN proof_result TEXT;

-- Keep dismissed text fingerprints only for the lifetime of the note.
CREATE TABLE note_proof_dismissals (
    note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    content_hash TEXT NOT NULL,
    PRIMARY KEY (note_id, content_hash)
);
