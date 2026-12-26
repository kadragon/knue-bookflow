import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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
      <NewBooksPage />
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
  fireEvent.change(search, { target: { value: 'missing' } });
  expect(screen.queryByText('Book 0')).toBeNull();
  expect(
    screen.getByText('불러온 도서 중 일치하는 책이 없습니다.'),
  ).toBeTruthy();
  expect(screen.queryByText('해당 기간에 신착 도서가 없습니다.')).toBeNull();
  fireEvent.change(search, { target: { value: '' } });
  scrollToEnd();
  await screen.findByText('Book 50');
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
