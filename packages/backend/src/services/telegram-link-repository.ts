export function createTelegramLinkRepository(db: D1Database) {
  return {
    async isLinked(userId: number): Promise<boolean> {
      const row = await db
        .prepare(
          'SELECT 1 FROM telegram_links WHERE user_id = ? AND chat_id IS NOT NULL',
        )
        .bind(userId)
        .first();
      return row !== null;
    },

    async listLinked() {
      const { results } = await db
        .prepare(
          'SELECT user_id AS userId, chat_id AS chatId FROM telegram_links WHERE chat_id IS NOT NULL ORDER BY user_id',
        )
        .all<{ userId: number; chatId: number }>();
      return results;
    },

    async issue(userId: number, digest: string): Promise<boolean> {
      const result = await db
        .prepare(
          `INSERT INTO telegram_links (user_id, token_digest, expires_at)
         VALUES (?, ?, unixepoch() + 300)
         ON CONFLICT(user_id) DO UPDATE SET
           token_digest = excluded.token_digest, expires_at = excluded.expires_at
         WHERE telegram_links.chat_id IS NULL`,
        )
        .bind(userId, digest)
        .run();
      return result.meta.changes === 1;
    },

    async consume(digest: string, chatId: number): Promise<void> {
      // Check both identities and erase the bearer digest in the same write.
      await db
        .prepare(
          `UPDATE telegram_links
         SET chat_id = ?, token_digest = NULL, expires_at = NULL
         WHERE token_digest = ? AND expires_at > unixepoch() AND chat_id IS NULL
           AND NOT EXISTS (SELECT 1 FROM telegram_links WHERE chat_id = ?)`,
        )
        .bind(chatId, digest, chatId)
        .run();
    },
  };
}
