/**
 * Due-soon Telegram broadcast service
 * Exports: DAILY_CRON, formatDueSoonMessage, broadcastDueSoonBooks, DueSoonBroadcastOutcome
 */

import type { Library, LibraryAccount } from '@knue-bookflow/shared';
import type { BookRecord, Env } from '../types';
import {
  DAY_MS,
  DUE_SOON_BROADCAST_DAYS,
  daysFromToday,
  formatDate,
  getTodayString,
  KST_OFFSET_MINUTES,
  MAX_RENEWALS_PER_LOAN,
  normalizeKstDate,
  OWNER_USER_ID,
} from '../utils';
import { createBookRepository } from './book-repository';
import { createLibraryAccountRepository } from './library-account-repository';
import { createTelegramLinkRepository } from './telegram-link-repository';

const MARKDOWN_V2_SPECIAL_CHARS = /([_*[\]()~`>#+\-=|{}.!\\])/g;

export const DAILY_CRON = '0 3 * * *';

const libraryNames = {
  knue: '한국교원대학교 도서관',
  sejong: '국립세종도서관',
};

function staleReason(
  account: Pick<
    LibraryAccount,
    'state' | 'lastSyncAt' | 'lastSyncResult'
  > | null,
  syncStartedAt?: number,
) {
  if (!account || account.state === 'disconnected') return '연결 해제';
  // Failed attempts also update lastSyncAt.
  const checked =
    account.lastSyncResult === 'success' &&
    normalizeKstDate(account.lastSyncAt);
  const lastCheck = checked ? ` · 마지막 확인 ${checked}` : '';
  if (account.state === 'suspended') return `로그인 확인 필요${lastCheck}`;
  if (account.lastSyncResult === 'failure') return '최근 동기화 실패';
  if (!account.lastSyncResult) return '동기화 기록 없음';
  // A lost lease can leave a previous run's success in place.
  if (
    syncStartedAt !== undefined &&
    (!checked ||
      !account.lastSyncAt ||
      Date.parse(account.lastSyncAt) < syncStartedAt)
  ) {
    return `이번 동기화 미확인${lastCheck}`;
  }
}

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
  const accounts = createLibraryAccountRepository(env.DB);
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
      await sendTelegramMessage(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        formatDueSoonMessage(dueSoonBooks, warnings),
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
