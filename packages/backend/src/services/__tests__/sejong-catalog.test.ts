import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchSejongCatalog } from '../sejong-catalog';

const book = `<li><div class="bookPhoto"><img src="/data/wonmun/cover.jpg"><span>일반도서</span></div>
  <div class="book_explain"><a><span class="booktit"><b><font>별</font></b> &amp; 달</span></a>
  <ul><li><span>·저자:&nbsp;</span><a>김별</a></li>
      <li><span>발행처: </span>달빛</li><li><span>발행연도: </span>2025</li></ul>
  <a href="javascript:fn_searchStorageDetail('KMO000123','SH1_KMO000123','','1')">미리보기</a></div></li>`;
const unit =
  '<select id="pageUnit"><option selected value="10">10</option></select>';
const paging =
  '<div class="paginate"><a class="on">2</a><input id="pageIndex" value="2"></div>';
const category = `<input id="kwd1" value="별"><input id="subCategory1" value="book">
  <ul class="category"><li><a class="selected">단행 (11)</a></li></ul>`;
const search = `<div id="contentDrt">${category}${unit}<ul class="bookList">${book}${paging}
  <div id="policyTab"></div><ul class="bookList"><li>정책정보</li></ul></ul></div>`;
const empty = `<div id="contentDrt">${category.replace('(11)', '(0)')}${unit}
  <ul class="bookList"><li>입력한 검색어 " <b>전체 : <font class="noSearchFontC">별</font></b> " 에 대한 검색 결과가 없습니다.</li></ul>
  <div id="policyTab"><ul class="bookList"><li>정책정보</li></ul></div></div>`;
const arrivals = `<div id="contentDrt"><form id="searchVO" action="/search/newBookListAll.do?menuId=O241&amp;upperMenuId=O200">
  <div class="btn_ebox">배가일 최근 순 / 총 11건</div>
  <select id="dt_gap"><option selected value="30">한달 전</option></select>${unit}
  <ul class="bookList">${book}</ul>${paging}</form></div>`;

function serve(html: string, status = 200) {
  const mock = vi.fn(
    async (_url: string, _init: RequestInit) => new Response(html, { status }),
  );
  vi.stubGlobal('fetch', mock);
  return mock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Sejong public catalog', () => {
  it.each([
    [
      search,
      { query: '별' },
      'searchStorage.do',
      {
        kwd: '별',
        topF1: '',
        subCategory: 'book',
        menuId: 'O201',
        upperMenuId: 'O200',
      },
    ],
    [
      arrivals,
      { days: 30 },
      'newBookListAll.do?menuId=O241&upperMenuId=O200',
      { dt_gap: '30' },
    ],
  ] as const)(
    'reads the selected catalog page for $2',
    async (html, filter, path, params) => {
      const mock = serve(html);
      const { items, totalCount } = await fetchSejongCatalog({
        ...filter,
        offset: 10,
      });
      expect(mock).toHaveBeenCalledTimes(1);
      const [url, init] = mock.mock.calls[0];
      expect(new Headers(init.headers).get('user-agent')).toBe(
        'library-client/1.0',
      );
      expect(url).toBe(`https://sejong.nl.go.kr/search/${path}`);
      expect(init).toMatchObject({ method: 'POST', redirect: 'manual' });
      expect(
        Object.fromEntries(new URLSearchParams(String(init.body))),
      ).toEqual({ ...params, pageIndex: '2', pageUnit: '10' });
      expect(totalCount).toBe(11);
      expect(items).toMatchObject([
        {
          library: 'sejong',
          id: 'KMO000123',
          title: '별 & 달',
          author: '김별',
          publisher: '달빛',
          year: '2025',
          availability: null,
          branchVolumes: [],
          isbn: null,
          coverUrl: 'https://sejong.nl.go.kr/data/wonmun/cover.jpg',
        },
      ]);
    },
  );
  it('requires the explicit zero-hit message in the catalog, ignoring policy results', async () => {
    serve(empty);
    expect(await fetchSejongCatalog({ query: '별', offset: 0 })).toEqual({
      items: [],
      totalCount: 0,
    });
  });
  it('recognizes an empty arrivals list only with a zero total and first page', async () => {
    serve(
      arrivals
        .replace('11건', '0건')
        .replace(book, '')
        .replace(paging, paging.replaceAll('2', '1')),
    );
    expect(await fetchSejongCatalog({ days: 30, offset: 0 })).toEqual({
      items: [],
      totalCount: 0,
    });
  });
  it.each([
    ['unknown layout', '<html>로그인</html>'],
    ['missing marker', empty.replace('검색 결과가 없습니다.', '오류')],
    [
      'missing primary list',
      empty.replace(/<ul class="bookList">.*?<\/ul>/, ''),
    ],
    [
      'only policy results',
      empty.replace(
        '<ul class="bookList">',
        '<div id="policyTab"></div><ul class="bookList">',
      ),
    ],
    [
      'ambiguous primary list',
      empty.replace(
        '<div id="policyTab">',
        '<ul class="bookList"></ul><div id="policyTab">',
      ),
    ],
    ['wrong term', empty.replace('value="별"', 'value="달"')],
    ['contradictory total', empty.replace('(0)', '(1)')],
    ['broken row', search.replace('fn_searchStorageDetail', 'unknown')],
    ['mismatched ID', search.replace('SH1_KMO000123', 'SH1_KMO000999')],
    ['missing title', search.replace('booktit', 'changed')],
    ['partial page', search.replace('(11)', '(12)')],
    ['repeated page', search.replace('value="2"', 'value="1"')],
    ['wrong period', arrivals.replace('value="30"', 'value="60"')],
    [
      'duplicate ID',
      arrivals.replace('11건', '12건').replace(book, book + book),
    ],
  ])('rejects %s', async (_, html) => {
    serve(html);
    const filter = html.includes('searchVO') ? { days: 30 } : { query: '별' };
    await expect(
      fetchSejongCatalog({
        ...filter,
        offset: html.includes('paginate') ? 10 : 0,
      }),
    ).rejects.toThrow();
  });
  it.each([302, 503])(
    'rejects HTTP %i even with an empty result body',
    async (status) => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      serve(empty, status);
      await expect(
        fetchSejongCatalog({ query: '별', offset: 0 }),
      ).rejects.toThrow();
      expect(log.mock.calls).toEqual([
        ['Sejong catalog request failed', { status }],
      ]);
    },
  );
});
