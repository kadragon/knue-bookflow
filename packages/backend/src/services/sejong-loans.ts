import type { DefaultTreeAdapterTypes } from 'parse5';
import { z } from 'zod';
import type { LoginRequest } from '../types';
import { openSejongSession } from './sejong-client';
import { attr, children, descendants, label } from './sejong-html';

type Element = DefaultTreeAdapterTypes.Element;
type List = 'CURRENT' | 'HISTORY';
type PageError =
  | 'BLOCKED'
  | 'SESSION'
  | 'NETWORK'
  | 'SHAPE'
  | 'PAGINATION'
  | 'TOTAL'
  | 'IDENTITY';
export type SejongLoanError =
  | 'LOGIN_REJECTED'
  | 'LOGIN_UNCONFIRMED'
  | 'LOGIN_BLOCKED'
  | 'LOGIN_NETWORK'
  | 'SESSION_EXPIRED'
  | 'AMBIGUOUS_LOAN'
  | `${List}_${PageError}`;
export type SejongLoan = {
  recordKey: string;
  chargeDate: string;
  title: string;
  author: string;
  volume: string;
  callNumber: string;
  dueDate: string | null;
  returnedDate: string | null;
  detailUrl: string;
};

const isoDate = z.iso.date();
const origin = 'https://sejong.nl.go.kr';

function detailLink(cell: Element) {
  const links = [...descendants(cell)].filter((el) => el.tagName === 'a');
  const href = links.length === 1 && attr(links[0], 'href');
  if (!href || !label(links[0])) return;
  let url: URL;
  try {
    url = new URL(href, origin);
  } catch {
    return;
  }
  if (
    url.origin !== origin ||
    url.pathname !== '/search/searchDetail.do' ||
    url.username ||
    url.password
  )
    return;
  const keys = url.searchParams.getAll('rec_key');
  if (keys.length !== 1 || !/^SH\d_KMO\d{9}$/.test(keys[0])) return;
  // Never forward session or personal parameters from a private link.
  return {
    recordKey: keys[0],
    detailUrl: `${origin}${url.pathname}?rec_key=${keys[0]}`,
  };
}

// The counter may contain nested spans. Ignore scripts and book text.
function summaryText(node: DefaultTreeAdapterTypes.Node): string {
  if ('value' in node) return node.value;
  if ('tagName' in node && ['script', 'style', 'table'].includes(node.tagName))
    return '';
  return 'childNodes' in node ? node.childNodes.map(summaryText).join(' ') : '';
}

// The markup of an empty list is unverified. Allow one placeholder row of any
// wording, but nothing that could be a loan: a link or a second filled cell.
function placeholderOnly(rows: Element[]) {
  return (
    rows.length === 0 ||
    (rows.length === 1 &&
      ![...descendants(rows[0])].some((el) => el.tagName === 'a') &&
      children(rows[0]).filter(label).length <= 1)
  );
}

function parseList(elements: Element[], list: List): SejongLoan[] | PageError {
  const forms = elements.filter(
    (el) =>
      el.tagName === 'form' &&
      attr(el, 'id') === 'searchVO' &&
      attr(el, 'name') === 'listForm',
  );
  if (forms.length !== 1) return 'SHAPE';
  const inside = [...descendants(forms[0])];
  const tables = inside.filter(
    (el) =>
      el.tagName === 'table' &&
      attr(el, 'class')?.split(/\s+/).includes('board_table'),
  );
  if (tables.length !== 1) return 'SHAPE';
  const summary = summaryText(forms[0]);
  const counts = [
    ...summary.matchAll(
      /총\s*게시물\s*수\s*:\s*(\d+)\s*현재\s*페이지\s*:\s*(\d+)\s*\/\s*(\d+)\b/g,
    ),
  ];
  if (counts.length !== 1) return 'TOTAL';
  const [, total, current, pages] = counts[0];
  const empty = Number(total) === 0;
  // An empty list may count its pages from 0 or 1.
  const onlyPage = (value?: string) =>
    value === '1' || (empty && (value === '0' || value === ''));
  // No evidence for page navigation yet. Reject before attempting another request.
  if (
    !onlyPage(current) ||
    !onlyPage(pages) ||
    inside.some(
      (el) =>
        el.tagName === 'input' &&
        attr(el, 'name') === 'pageIndex' &&
        !onlyPage(attr(el, 'value')),
    )
  )
    return 'PAGINATION';
  const [header, ...rows] = [...descendants(tables[0])].filter(
    (el) => el.tagName === 'tr',
  );
  if (!header) return 'SHAPE';
  const history = list === 'HISTORY';
  const columns = children(header);
  const names = columns.map((el) => label(el).replace(/\s/g, '')).join('|');
  const end = history ? '반납완료일' : '반납예정일|대출연장';
  const expected = `번호|제목|편/권차|저자|청구기호|대출일|${end}`;
  if (
    columns.some((el) => el.tagName !== 'th') ||
    (names !== expected && !(history && names === `${expected}|`))
  )
    return 'SHAPE';
  if (empty) return placeholderOnly(rows) ? [] : 'TOTAL';
  if (rows.length !== Number(total)) return 'TOTAL';
  const loans: SejongLoan[] = [];
  const numbers = new Set<string>();
  for (const row of rows) {
    const cells = children(row);
    if (
      cells.length !== 8 ||
      cells.some(
        (el) =>
          el.tagName !== 'td' || attr(el, 'colspan') || attr(el, 'rowspan'),
      )
    )
      return 'SHAPE';
    const [
      number,
      title,
      volume,
      author,
      callNumber,
      chargeDate,
      endDate,
      status,
    ] = cells.map(label);
    if (
      !/^[1-9]\d*$/.test(number) ||
      Number(number) > rows.length ||
      numbers.has(number) ||
      !isoDate.safeParse(chargeDate).success ||
      !isoDate.safeParse(endDate).success ||
      endDate < chargeDate ||
      (history && status)
    )
      return 'SHAPE';
    numbers.add(number);
    const detail = detailLink(cells[1]);
    if (!detail) return 'IDENTITY';
    loans.push({
      ...detail,
      title,
      volume,
      author,
      callNumber,
      chargeDate,
      dueDate: history ? null : endDate,
      returnedDate: history ? endDate : null,
    });
  }
  return loans;
}

export async function fetchSejongLoans(
  input: LoginRequest,
  check: () => Promise<void>,
): Promise<
  { ok: true; loans: SejongLoan[] } | { ok: false; error: SejongLoanError }
> {
  const session = await openSejongSession(input, check);
  if (!session.ok && session.responseKind === 'blocked')
    return { ok: false, error: 'LOGIN_BLOCKED' };
  if (!session.ok)
    return {
      ok: false,
      error:
        session.error === 'LOGIN_UNCONFIRMED' &&
        (session.responseKind === 'network' ||
          session.responseKind === 'http-error')
          ? 'LOGIN_NETWORK'
          : session.error,
    };
  const loans: SejongLoan[] = [];
  const periods = new Set<string>();
  const copies = new Set<string>();
  for (const list of ['CURRENT', 'HISTORY'] as const) {
    const page = await session.read(list);
    const result = page.ok ? parseList(page.html.elements, list) : page.error;
    if (typeof result === 'string')
      return { ok: false, error: `${list}_${result}` };
    for (const loan of result) {
      const period = loan.recordKey + loan.chargeDate;
      const copy = JSON.stringify([
        loan.chargeDate,
        loan.title,
        loan.author,
        loan.volume,
        loan.callNumber,
      ]);
      if (periods.has(period) || copies.has(copy))
        return { ok: false, error: 'AMBIGUOUS_LOAN' };
      periods.add(period);
      copies.add(copy);
      loans.push(loan);
    }
  }
  return { ok: true, loans };
}
