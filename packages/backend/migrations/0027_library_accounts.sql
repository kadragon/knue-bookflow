-- Keep a tombstone on disconnect. Only this initial row can use legacy secrets.
CREATE TABLE library_accounts (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    library TEXT NOT NULL CHECK (library IN ('knue', 'sejong')),
    state TEXT NOT NULL CHECK (state IN ('legacy', 'connected', 'suspended', 'disconnected')),
    revision INTEGER NOT NULL DEFAULT 1,
    ciphertext TEXT,
    iv TEXT,
    key_version INTEGER,
    job_id TEXT,
    job_expires_at INTEGER,
    last_sync_at TEXT,
    last_sync_result TEXT CHECK (last_sync_result IN ('success', 'failure')),
    PRIMARY KEY (user_id, library),
    CHECK (state <> 'legacy' OR (user_id = 1 AND library = 'knue')),
    CHECK ((state IN ('legacy', 'disconnected', 'suspended')
            AND ciphertext IS NULL AND iv IS NULL AND key_version IS NULL)
        OR (state IN ('connected', 'suspended')
            AND ciphertext IS NOT NULL AND iv IS NOT NULL AND key_version IS NOT NULL))
);

INSERT INTO library_accounts (user_id, library, state) VALUES (1, 'knue', 'legacy');
