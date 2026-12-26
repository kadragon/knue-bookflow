-- One pending Start or one linked private chat per reader.
CREATE TABLE telegram_links (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    chat_id INTEGER UNIQUE,
    token_digest TEXT UNIQUE,
    expires_at INTEGER,
    CHECK ((chat_id IS NULL AND token_digest IS NOT NULL AND expires_at IS NOT NULL)
        OR (chat_id IS NOT NULL AND token_digest IS NULL AND expires_at IS NULL))
);
