/**
 * Due-soon Telegram broadcast service
 * Exports: DAILY_CRON, formatDueSoonMessage, broadcastDueSoonBooks, DueSoonBroadcastOutcome
 */

import type { Library } from '@knue-bookflow/shared';
import { z } from 'zod';
import type { BookRecord, Env } from '../types';
import {
  DAY_MS,
  DUE_SOON_BROADCAST_DAYS,
  daysFromToday,
  formatDate,
  KST_OFFSET_MINUTES,
  MAX_RENEWALS_PER_LOAN,
  OWNER_USER_ID,
} from '../utils';
import { createBookRepository } from './book-repository';
import { createCronRunRepository } from './cron-run-repository';
import { createLibraryAccountRepository } from './library-account-repository';
import { libraryNames, staleReason } from './loan-freshness';
import { createTelegramLinkRepository } from './telegram-link-repository';

const TELEGRAM_TEXT_LIMIT = 4096;
const MARKDOWN_V2_SPECIAL_CHARS = /([_*[\]()~`>#+\-=|{}.!\\])/g;

export const DAILY_CRON = '0 3 * * *';

export function formatDueSoonMessage(
  books: BookRecord[],
  warnings: string[] = [],
): string {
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
      return `• ${title} — ${libraryNames.sejong} — ${dueDate} \\(${dayLabel}\\)`;
    const renewCount = book.renew_count ?? 0;
    const remainingRenewals =
      book.is_renewable === 0
        ? 0
        : Math.max(0, MAX_RENEWALS_PER_LOAN - renewCount);
    const renewalLabel = escapeMarkdownV2(`연장 가능 ${remainingRenewals}회`);
    return `• ${title} — ${libraryNames.knue} — ${dueDate} \\(${dayLabel}\\) / ${renewalLabel}`;
  });

  if (warnings.length) {
    items.push(
      '',
      ...warnings.map(escapeMarkdownV2),
      escapeMarkdownV2(
        '대출 정보가 달라졌을 수 있어요. 도서관에서 확인해 주세요.',
      ),
    );
  }
  return [header, ...items].join('\n');
}

// Split between loans so each part has its own header, complete Markdown
// escapes and the same freshness warnings. Telegram counts the text after parsing.
function dueSoonMessages(books: BookRecord[], warnings: string[]): string[] {
  const text = formatDueSoonMessage(books, warnings);
  const length = Array.from(text.replace(/\\(.)/g, '$1')).length;
  if (length <= TELEGRAM_TEXT_LIMIT) return [text];

  if (books.length === 1) {
    // Leave room for the due date and warnings even with an oversized title.
    const excess = length - TELEGRAM_TEXT_LIMIT;
    const title =
      Array.from(books[0].title)
        .slice(0, -excess - 1)
        .join('') + '…';
    return [formatDueSoonMessage([{ ...books[0], title }], warnings)];
  }
  const middle = Math.ceil(books.length / 2);
  return [
    ...dueSoonMessages(books.slice(0, middle), warnings),
    ...dueSoonMessages(books.slice(middle), warnings),
  ];
}

const telegramAcknowledgement = z.object({
  ok: z.literal(true),
  result: z.object({ message_id: z.number().int().positive() }),
});

export async function sendTelegramMessage(
  token: string,
  chatId: string | number,
  text: string,
  fetchFn: typeof fetch,
  parseMode?: 'MarkdownV2',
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
      parse_mode: parseMode,
      disable_web_page_preview: true,
    }),
  });

  if (!response.ok) {
    throw new Error(`Telegram send failed: ${response.status}`);
  }

  const data = await response.json().catch(() => null);
  if (!telegramAcknowledgement.safeParse(data).success) {
    throw new Error('Telegram delivery not confirmed');
  }
}

export interface DueSoonBroadcastDeps {
  syncStartedAt?: number;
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
  'sent' | 'already_sent' | 'no_due_books' | 'missing_credentials';

// Scope receipts to a reader across legacy and linked chats without storing
// raw reader or chat IDs in cron history.
async function deliveryKey(day: string, userId: number): Promise<string> {
  const bytes = new TextEncoder().encode(`${day}:${userId}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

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

  const nowKst = Date.now() + KST_OFFSET_MINUTES * 60_000;
  const today = formatDate(new Date(nowKst));
  const futureDate = formatDate(
    new Date(nowKst + DUE_SOON_BROADCAST_DAYS * DAY_MS),
  );
  const runs = createCronRunRepository(env.DB);
  // An unreadable history is not an empty one. Retry once D1 can read it.
  const delivered = await runs.loadDueSoonDeliveries(today);
  const accounts = createLibraryAccountRepository(env.DB);
  let outcome: DueSoonBroadcastOutcome = 'no_due_books';
  const failures: unknown[] = [];
  for (const { userId, chatId } of recipients) {
    try {
      const key = await deliveryKey(today, userId);
      if (delivered.has(key)) {
        if (outcome === 'no_due_books') outcome = 'already_sent';
        continue;
      }
      const dueSoonBooks = await bookRepository.findDueSoonBooks(
        userId,
        today,
        futureDate,
      );
      if (dueSoonBooks.length === 0) continue;
      const libraries = new Set<Library>(
        dueSoonBooks.map((book) => book.library ?? 'knue'),
      );
      const warnings: string[] = [];
      for (const library of libraries) {
        let reason: string | undefined;
        try {
          reason = staleReason(
            await accounts.get(userId, library),
            deps.syncStartedAt,
          );
        } catch (error) {
          failures.push(error);
          reason = '연결 상태 확인 불가';
        }
        if (reason) warnings.push(`⚠️ ${libraryNames[library]} · ${reason}`);
      }
      let complete = true;
      for (const text of dueSoonMessages(dueSoonBooks, warnings)) {
        try {
          await sendTelegramMessage(
            env.TELEGRAM_BOT_TOKEN,
            chatId,
            text,
            fetchFn,
            'MarkdownV2',
          );
        } catch (error) {
          complete = false;
          failures.push(error);
        }
      }
      if (complete) {
        await runs.recordDueSoonDelivery(today, key);
        outcome = 'sent';
      }
    } catch (error) {
      failures.push(error);
    }
  }
  try {
    await runs.pruneDueSoonDeliveries(today);
  } catch {
    console.warn('[DueSoonBroadcast] Could not prune old delivery receipts');
  }
  if (failures.length > 0) throw failures[0];
  return outcome;
}
