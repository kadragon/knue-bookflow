import { describe, expect, it } from 'vitest';
import { loanPresentation } from './loanStatusPresentation';

const loan = {
  source: 'library',
  loanState: 'on_loan',
  library: 'knue',
  renewCount: 0,
  daysLeft: 3,
  dueDate: '2026-12-31',
} as const;

describe('loan presentation', () => {
  it('only describes confirmed eligibility, never a scheduled renewal', () => {
    expect(loanPresentation({ ...loan, isRenewable: true })).toEqual({
      countdown: '3일 남음',
      date: '12월 31일까지',
      action: '연장 가능',
      manualReturn: false,
    });
    expect(loanPresentation(loan)?.action).toBe('');
    expect(loanPresentation({ ...loan, isRenewable: null })?.action).toBe('');
  });
  it.each([
    { library: 'sejong' as const },
    { renewCount: 1 },
    { isRenewable: false },
    { daysLeft: -2 },
  ])('requires manual return for %o', (overrides) => {
    expect(
      loanPresentation({ ...loan, isRenewable: true, ...overrides }),
    ).toMatchObject({ action: '직접 반납', manualReturn: true });
  });
  it('distinguishes today and overdue', () => {
    expect(loanPresentation({ ...loan, daysLeft: 0 })?.countdown).toBe(
      '오늘까지',
    );
    expect(loanPresentation({ ...loan, daysLeft: -2 })).toMatchObject({
      countdown: '2일 연체',
      date: '반납 기한 12월 31일',
    });
  });
  it.each([{ source: 'manual' as const }, { loanState: 'returned' as const }])(
    'omits loan timing for %o',
    (overrides) => {
      expect(loanPresentation({ ...loan, ...overrides })).toBeNull();
    },
  );
});
