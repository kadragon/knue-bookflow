import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import NewBooksPage from './NewBooksPage';

function page(offset: number) {
  return Response.json({
    items: [
      {
        id: offset + 1,
        title: `Book ${offset}`,
        author: 'Author',
        branchVolumes: [],
      },
    ],
    meta: { offset, max: 50, totalCount: 51, hasMore: offset === 0 },
  });
}

function renderPage() {
  let reveal: (() => void) | undefined;
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(
        private callback: (entries: { isIntersecting: boolean }[]) => void,
      ) {}
      observe(target: Element) {
        reveal = () => {
          if (target.isConnected) this.callback([{ isIntersecting: true }]);
        };
      }
      disconnect() {
        reveal = undefined;
      }
    },
  );
  const fetchPage = vi.fn().mockResolvedValueOnce(page(0));
  vi.stubGlobal('fetch', fetchPage);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/new-books']}>
        <NewBooksPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { fetchPage, scrollToEnd: () => reveal?.() };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it('loads the next page after clearing a filter that hid all cards', async () => {
  const { fetchPage, scrollToEnd } = renderPage();
  fetchPage.mockResolvedValueOnce(page(50));
  await screen.findByText('Book 0');
  const search = screen.getByRole('textbox');
  const status = screen.getByRole('status');
  fireEvent.change(search, { target: { value: 'missing' } });
  expect(status.textContent).toContain('51권 중 0권 표시');
  expect(screen.queryByText('Book 0')).toBeNull();
  expect(
    screen.getByText('불러온 도서 중 일치하는 책이 없습니다.'),
  ).toBeTruthy();
  expect(screen.queryByText('해당 기간에 신착 도서가 없습니다.')).toBeNull();
  fireEvent.change(search, { target: { value: '' } });
  scrollToEnd();
  await screen.findByText('Book 50');
  expect(status.textContent).toContain('51권 중 2권 표시');
  expect(screen.getByText('Book 0')).toBeTruthy();
  scrollToEnd();
  expect(fetchPage).toHaveBeenCalledTimes(2);
});

it('stops automatic pagination after a failure and resumes after refresh', async () => {
  const { fetchPage, scrollToEnd } = renderPage();
  fetchPage
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(page(0))
    .mockResolvedValueOnce(page(50));
  await screen.findByText('Book 0');
  scrollToEnd();
  await screen.findByRole('alert');
  expect(screen.getByText('Book 0')).toBeTruthy();
  scrollToEnd();
  expect(fetchPage).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole('button', { name: '신착 도서 새로고침' }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  scrollToEnd();
  await screen.findByText('Book 50');
  expect(fetchPage).toHaveBeenCalledTimes(4);
});

it('retries only the failed next page below the loaded books', async () => {
  const { fetchPage, scrollToEnd } = renderPage();
  fetchPage
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(page(50));
  const first = await screen.findByText('Book 0');
  scrollToEnd();
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  expect(first.compareDocumentPosition(retry)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  scrollToEnd();
  expect(fetchPage).toHaveBeenCalledTimes(2);
  fireEvent.click(retry);
  await screen.findByText('Book 50');
  expect(screen.getByText('Book 0')).toBeTruthy();
  expect(fetchPage).toHaveBeenCalledTimes(3);
  expect(fetchPage.mock.calls[2][0]).toBe(fetchPage.mock.calls[1][0]);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps a single retry pending and allows another after failure', async () => {
  const { fetchPage, scrollToEnd } = renderPage();
  let failRetry!: (error: Error) => void;
  const pending = new Promise<Response>((_, reject) => {
    failRetry = reject;
  });
  fetchPage
    .mockRejectedValueOnce(new Error('offline'))
    .mockReturnValueOnce(pending)
    .mockResolvedValueOnce(page(50));
  await screen.findByText('Book 0');
  scrollToEnd();
  const retry = await screen.findByRole('button', { name: '다시 시도' });
  fireEvent.click(retry);
  fireEvent.click(retry);
  expect(fetchPage).toHaveBeenCalledTimes(3);
  await screen.findByRole('progressbar');
  expect(retry.hasAttribute('disabled')).toBe(true);
  failRetry(new Error('offline'));
  await waitFor(() => expect(retry.hasAttribute('disabled')).toBe(false));
  fireEvent.click(retry);
  await screen.findByText('Book 50');
  expect(fetchPage).toHaveBeenCalledTimes(4);
});

function sejongPage(offset: number) {
  return Response.json({
    items: [
      {
        library: 'sejong',
        id: `KMO00${offset}`,
        title: `Sejong ${offset}`,
        author: 'Author',
        branchVolumes: [],
      },
    ],
    meta: { offset, max: 10, totalCount: 11, hasMore: offset === 0 },
  });
}

it('isolates late arrivals and starts each catalog at its first page on return', async () => {
  const { fetchPage, scrollToEnd } = renderPage();
  let release!: (response: Response) => void;
  fetchPage
    .mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        release = resolve;
      }),
    )
    .mockResolvedValueOnce(sejongPage(0))
    .mockResolvedValueOnce(sejongPage(10))
    .mockResolvedValueOnce(page(0))
    .mockResolvedValueOnce(sejongPage(0));
  await screen.findByText('Book 0');
  scrollToEnd();
  await waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(2));
  const sejong = screen.getByRole('button', { name: '국립세종도서관' });
  fireEvent.click(sejong);
  await screen.findByText('Sejong 0');
  expect(screen.getByText('대출 가능 여부 확인 불가')).toBeTruthy();
  release(page(50));
  scrollToEnd();
  await screen.findByText('Sejong 10');
  expect(screen.queryByText(/Book /)).toBeNull();
  const params = new URL(fetchPage.mock.calls[3][0], 'https://example.org')
    .searchParams;
  expect(Object.fromEntries(params)).toMatchObject({
    library: 'sejong',
    max: '10',
    offset: '10',
  });
  fireEvent.click(
    screen.getByRole('button', { name: '한국교원대학교 도서관' }),
  );
  await screen.findByText('Book 0');
  expect(screen.queryByText('Book 50')).toBeNull();
  fireEvent.click(sejong);
  await screen.findByText('Sejong 0');
  expect(screen.queryByText('Sejong 10')).toBeNull();
  fetchPage.mockResolvedValueOnce(Response.json({ item: {} }));
  fireEvent.click(
    screen.getByRole('button', { name: 'Sejong 0 대출 예정에 담기' }),
  );
  await screen.findByText('대출 예정에 추가했어요.');
  const [url, request] = fetchPage.mock.lastCall ?? [];
  expect(url).toBe('/api/planned-loans');
  expect(JSON.parse(request.body)).toMatchObject({
    library: 'sejong',
    catalogId: 'KMO000',
    source: 'new_books',
  });
});

it('distinguishes an empty Sejong catalog from an upstream failure', async () => {
  const { fetchPage } = renderPage();
  fetchPage
    .mockResolvedValueOnce(Response.json({}, { status: 502 }))
    .mockResolvedValueOnce(
      Response.json({ items: [], meta: { totalCount: 0, hasMore: false } }),
    );
  await screen.findByText('Book 0');
  fireEvent.click(screen.getByRole('button', { name: '국립세종도서관' }));
  const empty = '해당 기간에 신착 도서가 없습니다.';
  await screen.findByText('신착 도서 목록을 불러오지 못했습니다.');
  expect(screen.queryByText(empty)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '신착 도서 새로고침' }));
  await screen.findByText(empty);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps a single header refresh running on repeated taps', async () => {
  const { fetchPage } = renderPage();
  let finish!: (response: Response) => void;
  fetchPage.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      finish = resolve;
    }),
  );
  await screen.findByText('Book 0');
  const refresh = screen.getByRole('button', { name: '신착 도서 새로고침' });
  fireEvent.click(refresh);
  fireEvent.click(refresh);
  expect(fetchPage).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(refresh).toHaveProperty('disabled', true));
  finish(page(0));
  await waitFor(() => expect(refresh).toHaveProperty('disabled', false));
});
