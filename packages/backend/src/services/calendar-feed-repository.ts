export function createCalendarFeedRepository(db: D1Database) {
  return {
    async isActive(userId: number) {
      return !!(await db
        .prepare('SELECT 1 FROM calendar_feeds WHERE user_id = ?')
        .bind(userId)
        .first());
    },

    async findUserId(digest: string) {
      const row = await db
        .prepare('SELECT user_id FROM calendar_feeds WHERE token_digest = ?')
        .bind(digest)
        .first<{ user_id: number }>();
      return row?.user_id;
    },

    async save(userId: number, digest: string, replace: boolean) {
      const sql = replace
        ? 'UPDATE calendar_feeds SET token_digest = ? WHERE user_id = ?'
        : 'INSERT INTO calendar_feeds (token_digest, user_id) VALUES (?, ?) ON CONFLICT(user_id) DO NOTHING';
      const result = await db.prepare(sql).bind(digest, userId).run();
      return result.meta.changes === 1;
    },

    async revoke(userId: number) {
      await db
        .prepare('DELETE FROM calendar_feeds WHERE user_id = ?')
        .bind(userId)
        .run();
    },
  };
}
