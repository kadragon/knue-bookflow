/**
 * Due-soon Telegram broadcast service
 * Exports: DAILY_CRON, formatDueSoonMessage, broadcastDueSoonBooks, DueSoonBroadcastOutcome
 */

import type { BookRecord, Env } from '../types';
import {
  DAY_MS,
  DUE_SOON_BROADCAST_DAYS,
  daysFromToday,
  formatDate,
  getTodayString,
  KST_OFFSET_MINUTES,
  MAX_RENEWALS_PER_LOAN,
  OWNER_USER_ID,
} from '../utils';
import { createBookRepository } from './book-repository';
import { createTelegramLinkRepository } from './telegram-link-repository';

const MARKDOWN_V2_SPECIAL_CHARS = /([_*[\]()~`>#+\-=|{}.!\\])/g;

export const DAILY_CRON = '0 3 * * *';

export function formatDueSoonMessage(books: BookRecord[]): string {
  if (books.length === 0) return '';

  const escapeMarkdownV2 = (value: string): string =>
    value.replace(MARKDOWN_V2_SPECIAL_CHARS, '\\$1');

  const header = '📅 반납 예정 도서\n─────────────';
  const items = books.map((book) => {
    const title = escapeMarkdownV2(book.title);
    const dueDate = escapeMarkdownV2(book.due_date);
    const days = daysFromToday(book.due_date);
    const dayLabel = days > 0 ? `${days}일 남음` : '오늘';
    if (book.library === 'sejong')
      return `• ${title} — 국립세종도서관 — ${dueDate} \\(${dayLabel}\\)`;
    const renewCount = book.renew_count ?? 0;
    const remainingRenewals =
      book.is_renewable === 0
        ? 0
        : Math.max(0, MAX_RENEWALS_PER_LOAN - renewCount);
    const renewalLabel = escapeMarkdownV2(`연장 가능 ${remainingRenewals}회`);
    return `• ${title} — 한국교원대학교 도서관 — ${dueDate} \\(${dayLabel}\\) / ${renewalLabel}`;
  });

  return [header, ...items].join('\n');
}

async function sendTelegramMessage(
  token: string,
  chatId: string | number,
  text: string,
  fetchFn: typeof fetch,
): Promise<void> {
  const url = `https://api.telegram.org/bot${token}/sendMessage`;

  const response = await fetchFn(url, {
    signal: AbortSignal.timeout(5000),
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: 'MarkdownV2',
      disable_web_page_preview: true,
    }),
  });

  if (!response.ok) {
    throw new Error(`Telegram send failed: ${response.status}`);
  }

  const data = await response
    .json<{ result?: { message_id?: number } } | null>()
    .catch(() => null);
  if (!data?.result?.message_id) {
    throw new Error('Telegram response missing result.message_id');
  }
}

export interface DueSoonBroadcastDeps {
  fetchFn?: typeof fetch;
  bookRepository?: {
    findDueSoonBooks(
      userId: number,
      fromDate: string,
      toDate: string,
    ): Promise<BookRecord[]>;
  };
}

export type DueSoonBroadcastOutcome =
  'sent' | 'no_due_books' | 'missing_credentials';

/**
 * Sends each linked reader their own due books. The owner uses the legacy chat
 * until linked. Tries every recipient, then throws the first lookup or delivery
 * failure.
 */
export async function broadcastDueSoonBooks(
  env: Env,
  deps: DueSoonBroadcastDeps = {},
): Promise<DueSoonBroadcastOutcome> {
  const fetchFn = deps.fetchFn ?? fetch;
  const bookRepository = deps.bookRepository ?? createBookRepository(env.DB);

  if (!env.TELEGRAM_BOT_TOKEN) return 'missing_credentials';

  // One snapshot makes Start a switch between destinations, never a second send.
  const recipients: { userId: number; chatId: number | string }[] =
    await createTelegramLinkRepository(env.DB).listLinked();
  const legacyChat = env.TELEGRAM_CHAT_ID;
  if (
    legacyChat &&
    !recipients.some(
      ({ userId, chatId }) =>
        userId === OWNER_USER_ID || chatId === Number(legacyChat),
    )
  ) {
    recipients.unshift({ userId: OWNER_USER_ID, chatId: legacyChat });
  }
  if (recipients.length === 0) return 'missing_credentials';

  const kstOffsetMs = KST_OFFSET_MINUTES * 60 * 1000;
  const today = getTodayString();
  const futureDate = formatDate(
    new Date(Date.now() + kstOffsetMs + DUE_SOON_BROADCAST_DAYS * DAY_MS),
  );
  let outcome: DueSoonBroadcastOutcome = 'no_due_books';
  const failures: unknown[] = [];
  for (const { userId, chatId } of recipients) {
    try {
      const dueSoonBooks = await bookRepository.findDueSoonBooks(
        userId,
        today,
        futureDate,
      );
      if (dueSoonBooks.length === 0) continue;
      await sendTelegramMessage(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        formatDueSoonMessage(dueSoonBooks),
        fetchFn,
      );
      outcome = 'sent';
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) throw failures[0];
  return outcome;
}
