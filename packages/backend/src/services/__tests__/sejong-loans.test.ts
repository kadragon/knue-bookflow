import { afterEach, expect, it, vi } from 'vitest';
import { fetchSejongLoans } from '../sejong-loans';

const input = { loginId: 'fixture', password: 'synthetic' };
const key = 'SH1_KMO202612345';
function row(number: number, date: string, status = '') {
  return `<tr><td>${number}</td><td><a href="/search/searchDetail.do?rec_key=${key}&amp;page=myPage&amp;extra=private">Example</a></td>
    <td>1</td><td>Author</td><td>F1</td><td>${date}</td><td>2026-12-15</td><td>${status}</td></tr>`;
}
function list(history: boolean, rows: string[]) {
  return `<form id="searchVO" name="listForm"><input type="hidden" name="pageIndex" value="1">
   총 게시물 수 : <strong>${rows.length}</strong> 현재 페이지 : 1 / 1
   <table class="board_table"><thead><tr>
   <th>번호</th><th>제목</th><th>편/권차</th><th>저자</th><th>청구기호</th><th>대출일</th>
   ${history ? '<th>반납완료일</th><th></th>' : '<th>반납예정일</th><th>대출연장</th>'}
   </tr></thead><tbody>${rows.join('')}</tbody></table></form>`;
}
const current = list(false, [row(1, '2026-12-11', '연장완료')]);
const history = list(true, [row(1, '2026-11-20')]);
// Synthetic variants. Nobody has seen the real markup of an empty list.
function empty(body = '', pages = '1 / 1', returned = false) {
  return list(returned, [])
    .replace('1 / 1', pages)
    .replace('<tbody>', `<tbody>${body}`);
}
function mock(loans: string | Response, returns: string | Response) {
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      new Response('', { headers: { 'Set-Cookie': 'sid=first; Path=/' } }),
    )
    .mockResolvedValueOnce(
      new Response('<script>parent.location.href="/html/c7/c701.jsp"</script>'),
    )
    .mockResolvedValueOnce(
      typeof loans === 'string'
        ? new Response(loans, {
            headers: { 'Set-Cookie': 'sid=rotated; Path=/' },
          })
        : loans,
    )
    .mockResolvedValueOnce(
      typeof returns === 'string' ? new Response(returns) : returns,
    );
  vi.stubGlobal('fetch', request);
  return request;
}
afterEach(() => vi.unstubAllGlobals());

it('uses one session, reuses the probe and imports separate borrowing periods without renewal', async () => {
  const request = mock(
    current,
    list(
      true,
      Array.from({ length: 7 }, (_, i) => row(i + 1, `2026-11-${10 + i}`)),
    ),
  );
  const check = vi.fn().mockResolvedValue(undefined);
  const result = await fetchSejongLoans(input, check);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.loans).toHaveLength(8);
  expect(result.loans[0]).toEqual({
    recordKey: key,
    chargeDate: '2026-12-11',
    title: 'Example',
    author: 'Author',
    volume: '1',
    callNumber: 'F1',
    dueDate: '2026-12-15',
    returnedDate: null,
    detailUrl: `https://sejong.nl.go.kr/search/searchDetail.do?rec_key=${key}`,
  });
  expect(result.loans[1]).toMatchObject({
    chargeDate: '2026-11-10',
    dueDate: null,
    returnedDate: '2026-12-15',
  });
  expect(request).toHaveBeenCalledTimes(4);
  expect(check).toHaveBeenCalledTimes(4);
  expect(request.mock.calls[1][1]).toMatchObject({
    method: 'POST',
    headers: { Cookie: 'sid=first' },
  });
  expect(request.mock.calls[2][1]).toMatchObject({
    headers: { Cookie: 'sid=first' },
  });
  expect(request.mock.calls[3][0]).toContain('/html/c8/c803.jsp?menuId=O813');
  expect(request.mock.calls[3][1]).toMatchObject({
    headers: { Cookie: 'sid=rotated', 'User-Agent': 'library-client/1.0' },
    redirect: 'manual',
  });
});

it.each([
  ['', '1 / 1'],
  ['', '1 / 0'],
  ['', '0 / 0'],
  ['<tr><td colspan="8">대출 내역이 없습니다.</td></tr>', '1 / 1'],
  ['<tr><td colspan="8"></td></tr>', '1 / 0'],
  [`<tr>${'<td></td>'.repeat(8)}</tr>`, '0 / 0'],
])(
  'accepts either list as empty when the counter says 0 (%#)',
  async (body, pages) => {
    const request = mock(empty(body, pages), history);
    expect(await fetchSejongLoans(input, vi.fn())).toMatchObject({
      ok: true,
      loans: [{ chargeDate: '2026-11-20', returnedDate: '2026-12-15' }],
    });
    expect(request).toHaveBeenCalledTimes(4);
    mock(current, empty(body, pages, true));
    expect(await fetchSejongLoans(input, vi.fn())).toMatchObject({
      ok: true,
      loans: [{ chargeDate: '2026-12-11', returnedDate: null }],
    });
  },
);

it.each([
  [current.replace('>1</strong>', '>0</strong>'), history, 'CURRENT_TOTAL'],
  [current, history.replace('>1</strong>', '>0</strong>'), 'HISTORY_TOTAL'],
  // A zero counter never excuses loan data in an unfamiliar row shape.
  [empty('<tr><td>1</td><td>Example</td></tr>'), history, 'CURRENT_TOTAL'],
  [
    empty(
      `<tr><td><a href="/search/searchDetail.do?rec_key=${key}">Example</a></td></tr>`,
    ),
    history,
    'CURRENT_TOTAL',
  ],
  [empty('<tr></tr><tr></tr>'), history, 'CURRENT_TOTAL'],
  [
    empty().replace('<strong>0</strong>', '<strong></strong>'),
    history,
    'CURRENT_TOTAL',
  ],
  [empty('', '1 / 2'), history, 'CURRENT_PAGINATION'],
  [empty().replace('value="1"', 'value="2"'), history, 'CURRENT_PAGINATION'],
  [empty().replace('<th>제목</th>', ''), history, 'CURRENT_SHAPE'],
  [empty().replace('board_table', 'other'), history, 'CURRENT_SHAPE'],
  [
    `<script>alert('로그인 후 이용 가능 합니다.')</script>${empty()}`,
    history,
    'CURRENT_SESSION',
  ],
  [
    new Response(null, {
      status: 302,
      headers: { Location: '/html/error/block_web.jsp' },
    }),
    history,
    'CURRENT_BLOCKED',
  ],
  [current, '<p>private</p>', 'HISTORY_SHAPE'],
  [current.replace('1 / 1', '1 / 2'), history, 'CURRENT_PAGINATION'],
  [current, history.replace('1 / 1', '2 / 2'), 'HISTORY_PAGINATION'],
  [current, history.replace('value="1"', 'value="2"'), 'HISTORY_PAGINATION'],
  [current, history + history, 'HISTORY_SHAPE'],
  [current, history.replace('>1</strong>', '>2</strong>'), 'HISTORY_TOTAL'],
  [current.replace('2026-12-11', '2026-02-29'), history, 'CURRENT_SHAPE'],
  [current, history.replace('<td></td>', ''), 'HISTORY_SHAPE'],
  [current, current, 'HISTORY_SHAPE'],
  [current.replace(key, 'SH12_KMO202612345'), history, 'CURRENT_IDENTITY'],
  [current.replace(key, 'SHX_KMO202612345'), history, 'CURRENT_IDENTITY'],
  [current.replace(key, 'SH1_KMO20261234'), history, 'CURRENT_IDENTITY'],
  [current.replace(key, 'SH1_KMO2026123456'), history, 'CURRENT_IDENTITY'],
  [current.replace(key, 'SH1_KMA202612345'), history, 'CURRENT_IDENTITY'],
  [current.replace(key, ''), history, 'CURRENT_IDENTITY'],
  [
    current,
    history.replace('/search/', 'https://other.invalid/search/'),
    'HISTORY_IDENTITY',
  ],
  [current, history.replace(key, `${key}&rec_key=${key}`), 'HISTORY_IDENTITY'],
  [current, history.replace('2026-11-20', '2026-12-11'), 'AMBIGUOUS_LOAN'],
  [
    current,
    history
      .replace('2026-11-20', '2026-12-11')
      .replace(key, 'SH1_KMO202612346'),
    'AMBIGUOUS_LOAN',
  ],
  [
    current,
    list(true, [row(1, '2026-11-10'), row(2, '2026-11-10')]),
    'AMBIGUOUS_LOAN',
  ],
  [
    current,
    `<script>alert('로그인 후 이용 가능 합니다.')</script>${history}`,
    'HISTORY_SESSION',
  ],
  [
    current,
    new Response(null, {
      status: 302,
      headers: { Location: '/html/c7/c701.jsp' },
    }),
    'HISTORY_SESSION',
  ],
  [
    current,
    new Response(null, {
      status: 302,
      headers: { Location: '/html/error/block_web.jsp' },
    }),
    'HISTORY_BLOCKED',
  ],
  [current, new Response('private', { status: 500 }), 'HISTORY_NETWORK'],
] as const)(
  'rejects an unproven snapshot without exposing page content (%#)',
  async (loans, returns, error) => {
    mock(loans, returns);
    expect(await fetchSejongLoans(input, vi.fn())).toEqual({
      ok: false,
      error,
    });
  },
);

it.each([
  [401, 'LOGIN_REJECTED'],
  [503, 'LOGIN_NETWORK'],
] as const)(
  'distinguishes login HTTP %i from a list failure without retrying',
  async (status, error) => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(new Response(''))
      .mockResolvedValueOnce(new Response('private', { status }));
    vi.stubGlobal('fetch', request);
    expect(await fetchSejongLoans(input, vi.fn())).toEqual({
      ok: false,
      error,
    });
    expect(request).toHaveBeenCalledTimes(2);
  },
);

it.each([1, 2, 3])(
  'stops before the next request on lease loss after %i requests',
  async (count) => {
    const request = mock(current, history);
    const check = vi.fn();
    for (let i = 0; i < count; i++) check.mockResolvedValueOnce(undefined);
    check.mockRejectedValueOnce(new Error('inactive'));
    await expect(fetchSejongLoans(input, check)).rejects.toThrow('inactive');
    expect(request).toHaveBeenCalledTimes(count);
  },
);
