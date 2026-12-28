import { ThemeProvider } from '@mui/material';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import theme from '../theme';
import SearchBooksPage from './SearchBooksPage';

function renderPage(query: string, page?: string) {
  const params = new URLSearchParams({ q: query });
  if (page !== undefined) params.set('page', page);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider theme={theme}>
        <MemoryRouter initialEntries={[`/search?${params}`]}>
          <SearchBooksPage />
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return queryClient;
}

const externalItem = {
  isbn13: '9788966262472',
  isbn: '8966262473',
  title: '클린 코드(외부)',
  author: '로버트 마틴',
  publisher: '인사이트',
  pubDate: '2013-12-24',
  coverUrl: null,
  infoLink: 'https://search.daum.net/search?q=1',
  description: 'desc',
};

function urlOf(input: RequestInfo | URL): string {
  return typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.toString()
      : input.url;
}

function emptyKnue(): Response {
  return new Response(
    JSON.stringify({
      items: [],
      meta: {
        count: 0,
        totalCount: 0,
        offset: 0,
        max: 20,
        query: 'x',
        isFuzzy: false,
      },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

let fetchMock: ReturnType<typeof vi.spyOn>;

describe('SearchBooksPage', () => {
  beforeEach(() => {
    fetchMock = vi.spyOn(globalThis, 'fetch');
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    [undefined, 0],
    ['', 0],
    ['abc', 0],
    ['not-a-number', 0],
    ['0', 0],
    ['-1', 0],
    ['-999', 0],
    ['1', 0],
    ['2', 20],
    ['10', 180],
    ['999', 19960],
    ['  5  ', 80],
    ['1.5', 0],
  ] as const)('requests page %j with offset %i', async (page, offset) => {
    fetchMock.mockImplementation(async () => emptyKnue());
    renderPage('books', page);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const url = new URL(
      urlOf(fetchMock.mock.calls[0][0]),
      'https://example.org',
    );
    expect(url.pathname).toBe('/api/search');
    expect(url.searchParams.get('offset')).toBe(String(offset));
  });

  it('shows arrivals before submitting a catalog search and keeps the selected library', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = new URL(urlOf(input), 'https://example.org');
      const library = url.searchParams.get('library');
      const title =
        url.pathname === '/api/new-books'
          ? `${library} 신착`
          : '세종 검색 결과';
      return Response.json({
        items: [{ id: '1', library, title, author: '저자', branchVolumes: [] }],
        meta: { totalCount: 1, hasMore: false },
      });
    });
    renderPage('');
    await screen.findByText('knue 신착');
    expect(screen.getByRole('combobox', { name: '기간' })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: '국립세종도서관' }));
    await screen.findByText('sejong 신착');
    expect(
      screen.getByRole('link', { name: '새로 들어온 책' }).getAttribute('href'),
    ).toBe('/new-books?library=sejong');
    fireEvent.change(screen.getByRole('textbox', { name: '도서 검색' }), {
      target: { value: '책 & 글' },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: '검색' }));
    await screen.findByText('세종 검색 결과');
    const url = new URL(
      urlOf(fetchMock.mock.calls[2][0]),
      'https://example.org',
    );
    expect(url.pathname).toBe('/api/search');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      library: 'sejong',
      query: '책 & 글',
      offset: '0',
    });
    expect(screen.queryByText('sejong 신착')).toBeNull();
  });

  it('isolates paged Sejong results from a late KNUE page and saves the opaque ID', async () => {
    const result = (library: string, offset: number) =>
      Response.json({
        items: [
          {
            id: `KMO00${offset}`,
            library,
            title: `${library} ${offset}`,
            author: 'Author',
            branchVolumes: [],
          },
        ],
        meta: { offset, max: library === 'knue' ? 20 : 10, totalCount: 21 },
      });
    let release!: (response: Response) => void;
    let releaseSejong!: () => void;
    const pages: string[][] = [];
    const plans: unknown[] = [];
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    fetchMock.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(urlOf(input), 'https://example.org');
        if (url.pathname === '/api/planned-loans') {
          plans.push(JSON.parse(String(init?.body)));
          return Response.json({ item: {} });
        }
        const { library, offset, max } = Object.fromEntries(url.searchParams);
        pages.push([library, offset, max]);
        if (library === 'knue' && offset === '20') {
          return new Promise<Response>((resolve) => {
            release = resolve;
          });
        }
        if (library === 'sejong' && offset === '10') {
          return new Promise<Response>((resolve) => {
            releaseSejong = () => resolve(result('sejong', 10));
          });
        }
        return result(library, Number(offset));
      },
    );
    renderPage('books', '2');
    await waitFor(() => expect(pages).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: '국립세종도서관' }));
    await screen.findByText('sejong 0');
    expect(screen.getByText('대출 가능 여부 확인 불가')).toBeTruthy();
    release(result('knue', 20));
    fireEvent.click(screen.getByRole('button', { name: 'Go to page 2' }));
    const summary = screen.getByRole('status');
    await waitFor(() => expect(summary.getAttribute('aria-busy')).toBe('true'));
    expect(summary.textContent).not.toContain('2페이지');
    releaseSejong();
    await screen.findByText('sejong 10');
    expect(summary.textContent).toContain('2페이지');
    expect(document.activeElement).toBe(screen.getByText(/검색 결과: 총 21건/));
    expect(screen.queryByText(/knue /)).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'sejong 10 대출 예정에 담기' }),
    );
    await screen.findByText('대출 예정에 추가했어요.');
    expect(plans).toEqual([
      expect.objectContaining({
        library: 'sejong',
        catalogId: 'KMO0010',
        source: 'search',
      }),
    ]);
    fireEvent.click(
      screen.getByRole('button', { name: '한국교원대학교 도서관' }),
    );
    await screen.findByText('knue 0');
    expect(screen.queryByText(/sejong /)).toBeNull();
    expect(pages).toEqual([
      ['knue', '20', '20'],
      ['sejong', '0', '10'],
      ['sejong', '10', '10'],
      ['knue', '0', '20'],
    ]);
  });

  it('does not restore a previous page as a placeholder after a quick round trip', async () => {
    fetchMock
      .mockResolvedValueOnce(
        Response.json({
          items: [
            {
              id: 42,
              library: 'knue',
              title: 'Page two',
              author: 'Author',
              branchVolumes: [],
            },
          ],
          meta: { offset: 20, max: 20, totalCount: 21 },
        }),
      )
      .mockImplementation(() => new Promise<Response>(() => {}));
    renderPage('books', '2');
    await screen.findByText('Page two');
    fireEvent.click(screen.getByRole('button', { name: '국립세종도서관' }));
    expect(screen.queryByText('Page two')).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: '한국교원대학교 도서관' }),
    );
    expect(screen.queryByText('Page two')).toBeNull();
  });

  it('keeps cached KNUE fallback out of empty and failed Sejong searches', async () => {
    fetchMock
      .mockResolvedValueOnce(emptyKnue())
      .mockResolvedValueOnce(Response.json({ items: [externalItem] }))
      .mockResolvedValueOnce(emptyKnue())
      .mockResolvedValueOnce(Response.json({}, { status: 502 }));
    renderPage('books');
    await screen.findByText(externalItem.title);
    fireEvent.click(screen.getByRole('button', { name: '국립세종도서관' }));
    await screen.findByText('국립세종도서관에 검색 결과가 없습니다.');
    expect(screen.queryByText(externalItem.title)).toBeNull();
    expect(screen.queryByRole('button', { name: '신청' })).toBeNull();
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'new query' },
    });
    fireEvent.click(screen.getByRole('button', { name: '검색' }));
    await screen.findByText(/검색 중 오류가 발생했습니다/);
    expect(screen.queryByText(/총 0건/)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls[3][0]).toContain('library=sejong');
  });

  it('shows external results and records a request when KNUE has none', async () => {
    let externalCalled = 0;
    let postCalled = 0;

    fetchMock.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = urlOf(input);
        const method = init?.method ?? 'GET';

        if (url.includes('/api/external-search')) {
          externalCalled += 1;
          return new Response(
            JSON.stringify({
              items: [externalItem],
              meta: {
                count: 1,
                totalResults: 1,
                offset: 0,
                max: 10,
                query: 'x',
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/book-requests') && method === 'POST') {
          postCalled += 1;
          return new Response(
            JSON.stringify({
              item: { id: 1, ...externalItem, createdAt: '2026-06-05' },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/search')) {
          return emptyKnue();
        }
        return new Response(JSON.stringify({ error: 'nf' }), { status: 404 });
      },
    );

    renderPage('클린코드');

    expect(
      await screen.findByText('학교 도서관에 없는 책이에요.'),
    ).toBeDefined();
    const requestButton = await screen.findByRole('button', { name: '신청' });
    await waitFor(() => expect(externalCalled).toBe(1));
    const status = screen.getByRole('status');
    expect(status.textContent).toContain('총 0건');
    expect(status.textContent).toContain('외부 검색 결과 1권 표시');
    expect(screen.getByText('클린 코드(외부)')).toBeDefined();

    fireEvent.click(requestButton);
    await waitFor(() => expect(postCalled).toBe(1));
  });

  it('does not query external search when KNUE has results', async () => {
    let externalCalled = 0;
    const knueItem = {
      id: 1,
      title: '있는책',
      author: '저자',
      publisher: null,
      year: null,
      coverUrl: null,
      isbn: '1',
      materialType: '단행본',
      publication: '',
      branchVolumes: [
        { branchName: '자료실', volumes: 2, callNumber: '013 ㄱ' },
      ],
      availability: {
        status: 'available',
        availableItems: 1,
        totalItems: 2,
        earliestDueDate: null,
      },
    };

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = urlOf(input);
      if (url.includes('/api/external-search')) {
        externalCalled += 1;
        return new Response(JSON.stringify({ items: [], meta: {} }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/search')) {
        return new Response(
          JSON.stringify({
            items: [knueItem],
            meta: {
              count: 1,
              totalCount: 1,
              offset: 0,
              max: 20,
              query: 'x',
              isFuzzy: false,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ error: 'nf' }), { status: 404 });
    });

    renderPage('있는책');

    expect(await screen.findByText('있는책')).toBeDefined();
    expect(screen.getByText('단행본')).toBeDefined();
    expect(screen.getByText('청구기호: 013 ㄱ')).toBeDefined();
    expect(screen.getByText('자료실(2)')).toBeDefined();
    expect(screen.getByText('대출 가능 (1/2권)')).toBeDefined();
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: '있는책 대출 예정에 담기' }),
      ).toBeDefined(),
    );
    expect(externalCalled).toBe(0);
  });

  it('disables each requested card until its own 신청 settles', async () => {
    const secondItem = {
      ...externalItem,
      isbn13: '9788966262489',
      title: '리팩터링(외부)',
    };
    const releasePost: Record<string, () => void> = {};

    fetchMock.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = urlOf(input);
        const method = init?.method ?? 'GET';

        if (url.includes('/api/external-search')) {
          return new Response(
            JSON.stringify({
              items: [externalItem, secondItem],
              meta: {
                count: 2,
                totalResults: 2,
                offset: 0,
                max: 10,
                query: 'x',
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/book-requests') && method === 'POST') {
          const payload = JSON.parse(String(init?.body));
          await new Promise<void>((resolve) => {
            releasePost[payload.isbn13] = resolve;
          });
          return new Response(
            JSON.stringify({
              item: { id: 1, ...payload, createdAt: '2026-06-05' },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/search')) {
          return emptyKnue();
        }
        return new Response(JSON.stringify({ error: 'nf' }), { status: 404 });
      },
    );

    renderPage('클린코드');

    await screen.findByText('클린 코드(외부)');
    const buttons = await screen.findAllByRole('button', { name: '신청' });
    expect(buttons).toHaveLength(2);

    fireEvent.click(buttons[0] as HTMLButtonElement);

    await waitFor(() =>
      expect((buttons[0] as HTMLButtonElement).disabled).toBe(true),
    );
    expect((buttons[1] as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(buttons[1]);
    await waitFor(() =>
      expect((buttons[1] as HTMLButtonElement).disabled).toBe(true),
    );
    expect((buttons[0] as HTMLButtonElement).disabled).toBe(true);

    releasePost[secondItem.isbn13]();
    await waitFor(() =>
      expect((buttons[1] as HTMLButtonElement).disabled).toBe(false),
    );
    expect((buttons[0] as HTMLButtonElement).disabled).toBe(true);

    releasePost[externalItem.isbn13]();
    await waitFor(() =>
      expect((buttons[0] as HTMLButtonElement).disabled).toBe(false),
    );
  });

  it('renders a single snackbar shared by both feedback flows', async () => {
    fetchMock.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = urlOf(input);
        const method = init?.method ?? 'GET';

        if (url.includes('/api/external-search')) {
          return new Response(
            JSON.stringify({
              items: [externalItem],
              meta: {
                count: 1,
                totalResults: 1,
                offset: 0,
                max: 10,
                query: 'x',
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/book-requests') && method === 'POST') {
          return new Response(
            JSON.stringify({
              item: { id: 1, ...externalItem, createdAt: '2026-06-05' },
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/search')) {
          return emptyKnue();
        }
        return new Response(JSON.stringify({ error: 'nf' }), { status: 404 });
      },
    );

    renderPage('클린코드');

    const requestButton = await screen.findByRole('button', { name: '신청' });
    fireEvent.click(requestButton);

    expect(await screen.findByText('신청 목록에 추가했어요.')).toBeDefined();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it.each([
    ['catalog', /검색 중 오류가 발생했습니다/],
    ['external', /도서 검색에 실패했어요/],
  ] as const)(
    'retries only the failed %s search on resubmission',
    async (source, error) => {
      const catalog = vi.fn(emptyKnue);
      const external = vi.fn(() => Response.json({ items: [externalItem] }));
      const failing = source === 'catalog' ? catalog : external;
      failing.mockReturnValueOnce(Response.json({}, { status: 502 }));
      fetchMock.mockImplementation(async (input: RequestInfo | URL) =>
        urlOf(input).startsWith('/api/search?') ? catalog() : external(),
      );

      renderPage('books');
      await screen.findByText(error);
      fireEvent.change(screen.getByRole('textbox'), {
        target: { value: ' books ' },
      });
      fireEvent.click(screen.getByRole('button', { name: '검색' }));

      await screen.findByText(externalItem.title);
      expect(catalog).toHaveBeenCalledTimes(source === 'catalog' ? 2 : 1);
      expect(external).toHaveBeenCalledTimes(source === 'external' ? 2 : 1);
    },
  );

  it.each([
    ['search', /검색 중 오류가 발생했습니다/],
    ['externalSearch', /도서 검색에 실패했어요/],
  ] as const)(
    'hides stale empty messages when %s fails to refresh',
    async (key, error) => {
      fetchMock
        .mockResolvedValueOnce(emptyKnue())
        .mockResolvedValueOnce(Response.json({ items: [] }))
        .mockResolvedValueOnce(Response.json({}, { status: 502 }));

      const client = renderPage('books');
      const noExternal = '외부 검색에서도 결과를 찾지 못했어요.';
      await screen.findByText(noExternal);
      expect(screen.getByText(/총 0건/)).toBeDefined();

      await client.refetchQueries({ queryKey: [key] });
      await screen.findByText(error);
      expect(screen.queryByText(noExternal)).toBeNull();
      const noCatalog = '학교 도서관에 없는 책이에요.';
      if (key === 'search') {
        expect(screen.queryByText(/총 0건/)).toBeNull();
        expect(screen.queryByText(noCatalog)).toBeNull();
      } else {
        expect(screen.getByText(/총 0건/)).toBeDefined();
        expect(screen.getByText(noCatalog)).toBeDefined();
      }
    },
  );

  it('shows an error when the external fallback request fails', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = urlOf(input);
      if (url.includes('/api/external-search')) {
        return new Response(
          JSON.stringify({ error: 'Book search API unavailable' }),
          {
            status: 502,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }
      if (url.includes('/api/search')) {
        return emptyKnue();
      }
      return new Response(JSON.stringify({ error: 'nf' }), { status: 404 });
    });

    renderPage('클린코드');

    expect(
      await screen.findByText(
        '도서 검색에 실패했어요. 잠시 후 다시 시도해 주세요.',
      ),
    ).toBeDefined();
  });
});
