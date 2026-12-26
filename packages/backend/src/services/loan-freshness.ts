import type { LibraryAccount } from '@knue-bookflow/shared';
import { normalizeKstDate } from '../utils/date';

export const libraryNames = {
  knue: '한국교원대학교 도서관',
  sejong: '국립세종도서관',
};

export function staleReason(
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
