import type { BookItem } from './api';

export type Loan = Pick<
  BookItem,
  | 'source'
  | 'loanState'
  | 'library'
  | 'renewCount'
  | 'isRenewable'
  | 'daysLeft'
  | 'dueDate'
>;

export function loanPresentation(book: Loan) {
  if (book.source !== 'library' || book.loanState !== 'on_loan') return null;
  const { daysLeft, dueDate, library, renewCount, isRenewable } = book;
  const overdue = daysLeft < 0;
  const manualReturn =
    overdue || library === 'sejong' || renewCount > 0 || isRenewable === false;
  const [, month, day] = dueDate.slice(0, 10).split('-');
  const date = `${Number(month)}월 ${Number(day)}일`;
  return {
    countdown: overdue
      ? `${-daysLeft}일 연체`
      : daysLeft === 0
        ? '오늘까지'
        : `${daysLeft}일 남음`,
    date: overdue ? `반납 기한 ${date}` : `${date}까지`,
    action: manualReturn
      ? '직접 반납'
      : library === 'knue' && isRenewable
        ? '연장 가능'
        : '',
    manualReturn,
  };
}
