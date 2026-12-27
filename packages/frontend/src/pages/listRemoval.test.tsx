/**
 * Displaying and removing items in the planned-loan and book-request lists
 */

import { ThemeProvider } from '@mui/material';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import theme from '../theme';
import BookRequestsPage from './BookRequestsPage';
import PlannedLoansPage from './PlannedLoansPage';

// The API lists the newest item first, so item 1 is the newest.
const listedAt = (id: number) => `2026-12-0${9 - id}T00:00:00.000Z`;

const plannedLoan = (id: number, title: string) => ({
  id,
  library: 'knue',
  catalogId: String(id * 100),
  source: 'search',
  title,
  author: '저자',
  publisher: null,
  year: null,
  isbn: null,
  coverUrl: null,
  materialType: null,
  branchVolumes: [],
  availability: null,
  createdAt: listedAt(id),
});

const bookRequest = (id: number, title: string) => ({
  id,
  isbn13: `978000000000${id}`,
  isbn: null,
  title,
  author: '저자',
  publisher: null,
  pubDate: null,
  coverUrl: null,
  infoLink: null,
  createdAt: listedAt(id),
});

const pages = [
  {
    name: 'PlannedLoansPage',
    Page: PlannedLoansPage,
    endpoint: '/api/planned-loans',
    toItem: plannedLoan,
    removedMessage: '대출 예정에서 제거했습니다.',
  },
  {
    name: 'BookRequestsPage',
    Page: BookRequestsPage,
    endpoint: '/api/book-requests',
    toItem: bookRequest,
    removedMessage: '신청 목록에서 제거했습니다.',
  },
];

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

describe.each(pages)(
  '$name list',
  ({ Page, endpoint, toItem, removedMessage }) => {
    const fetchMock = vi.fn();
    let listed: ReturnType<typeof toItem>[];
    let respondToDelete: (response: Response, id?: number) => void;

    const listRequests = () =>
      fetchMock.mock.calls.filter(
        ([url, init]) => url === endpoint && init?.method !== 'DELETE',
      );

    beforeEach(() => {
      listed = [toItem(1, '첫 번째 책'), toItem(2, '두 번째 책')];
      const deletes = new Map<string, (response: Response) => void>();
      respondToDelete = (response, id = 1) =>
        deletes.get(`${endpoint}/${id}`)?.(response);
      fetchMock.mockReset();
      fetchMock.mockImplementation((url: string, init?: RequestInit) =>
        init?.method === 'DELETE'
          ? new Promise<Response>((resolve) => deletes.set(url, resolve))
          : Promise.resolve(json({ items: url === endpoint ? listed : [] })),
      );
      vi.stubGlobal('fetch', fetchMock);
    });

    afterEach(() => {
      cleanup();
      vi.unstubAllGlobals();
    });

    async function renderList() {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const { unmount } = render(
        <QueryClientProvider client={client}>
          <ThemeProvider theme={theme}>
            <MemoryRouter>
              <Page />
            </MemoryRouter>
          </ThemeProvider>
        </QueryClientProvider>,
      );
      await screen.findByText('첫 번째 책');
      return { client, unmount };
    }

    it('shows addition dates across New Year in Korea', async () => {
      listed[0].createdAt = '2026-12-31T15:00:00.000Z';
      listed[1].createdAt = '2026-12-31T14:59:59.999Z';
      await renderList();

      expect(
        screen.getAllByText(/^추가일:/).map((el) => el.textContent),
      ).toEqual(['추가일: 2027-01-01', '추가일: 2026-12-31']);
    });

    it('leaves a missing addition date blank', async () => {
      listed[0].createdAt = '';
      await renderList();
      expect(screen.getAllByText(/^추가일:/)[0].textContent?.trim()).toBe(
        '추가일:',
      );
    });

    it('moves focus to a neighboring title or the page heading after removal', async () => {
      listed.push(toItem(3, '세 번째 책'));
      await renderList();
      for (const [index, destination] of [
        [1, '세 번째 책'],
        [1, '첫 번째 책'],
        [0, '대출 예정'],
      ] as const) {
        const button = screen.getAllByRole('button', { name: '삭제' })[index];
        button.focus();
        fireEvent.click(button);
        await waitFor(() => expect(button.isConnected).toBe(false));
        expect(document.activeElement).toBe(
          screen.getByRole('heading', { name: destination }),
        );
      }
    });

    async function removeFirstBook() {
      const { client, unmount } = await renderList();
      fireEvent.click(screen.getAllByRole('button', { name: '삭제' })[0]);
      // The card leaves the list while the DELETE is still in flight.
      await waitFor(() => expect(screen.queryByText('첫 번째 책')).toBeNull());
      expect(screen.getByText('두 번째 책')).toBeTruthy();
      expect(
        screen.getByRole('link', { name: /^(빌릴 책|희망도서 신청) 1$/ }),
      ).toBeTruthy();
      expect(fetchMock).toHaveBeenCalledWith(
        `${endpoint}/1`,
        expect.objectContaining({ method: 'DELETE' }),
      );
      expect(listRequests()).toHaveLength(1);
      return { client, unmount };
    }

    it('drops a list load that began before the removal finished', async () => {
      const { client, unmount } = await removeFirstBook();
      unmount();
      const queryKey = [endpoint.replace('/api/', '')];
      let answerLoad: (data: unknown) => void = () => {};
      const load = client
        .fetchQuery({
          queryKey,
          queryFn: () =>
            new Promise((resolve) => {
              answerLoad = resolve;
            }),
        })
        .catch(() => undefined);

      respondToDelete(json({ success: true }));
      await waitFor(() => expect(client.isMutating()).toBe(0));
      answerLoad({ items: listed });
      await load;

      expect(client.getQueryData(queryKey)).toMatchObject({
        items: [{ id: 2 }],
      });
      expect(client.getQueryState(queryKey)?.isInvalidated).toBe(true);
    });

    it('drops the item at once, then confirms and refetches', async () => {
      await removeFirstBook();

      listed = [toItem(2, '두 번째 책')];
      respondToDelete(json({ success: true }));

      const alert = await screen.findByText(removedMessage);
      expect(alert.closest('.MuiAlert-root')?.className).toContain('Success');
      await waitFor(() => expect(listRequests()).toHaveLength(2));
      expect(screen.queryByText('첫 번째 책')).toBeNull();
    });

    it('says so when the item was already gone', async () => {
      await removeFirstBook();

      listed = [toItem(2, '두 번째 책')];
      respondToDelete(json({ success: false }));

      const alert = await screen.findByText('이미 목록에 없습니다.');
      expect(alert.closest('.MuiAlert-root')?.className).toContain('Info');
      await waitFor(() => expect(listRequests()).toHaveLength(2));
    });

    it('puts the item back when the removal fails', async () => {
      await removeFirstBook();

      // Hold the refetch so only the rollback can restore the item.
      fetchMock.mockImplementation(() => new Promise(() => {}));
      respondToDelete(json({ error: 'Internal Server Error' }, 500));

      const alert = await screen.findByText('삭제 중 오류가 발생했습니다.');
      expect(alert.closest('.MuiAlert-root')?.className).toContain('Error');
      expect(screen.getByText('첫 번째 책')).toBeTruthy();
      expect(
        screen.getByRole('link', { name: /^(빌릴 책|희망도서 신청) 2$/ }),
      ).toBeTruthy();
      await waitFor(() => expect(listRequests()).toHaveLength(2));
    });

    describe('when two removals overlap', () => {
      const failure = () => json({ error: 'Internal Server Error' }, 500);
      const listedTitles = () =>
        screen.queryAllByText(/번째 책$/).map((title) => title.textContent);

      async function removeBothBooks() {
        await removeFirstBook();
        fireEvent.click(screen.getByRole('button', { name: '삭제' }));
        await waitFor(() => expect(listedTitles()).toEqual([]));
        await waitFor(() =>
          expect(fetchMock).toHaveBeenCalledWith(
            `${endpoint}/2`,
            expect.objectContaining({ method: 'DELETE' }),
          ),
        );
        // Hold the refetches so only the rollback can restore an item.
        fetchMock.mockImplementation(() => new Promise(() => {}));
      }

      it('restores only the item whose removal failed', async () => {
        await removeBothBooks();

        respondToDelete(json({ success: true }), 2);
        await screen.findByText(removedMessage);
        respondToDelete(failure(), 1);

        await screen.findByText('삭제 중 오류가 발생했습니다.');
        expect(listedTitles()).toEqual(['첫 번째 책']);
      });

      it('refetches only once the last removal settles', async () => {
        await removeBothBooks();
        // The server still lists the first book until its removal finishes.
        fetchMock.mockImplementation(async () => json({ items: listed }));
        listed = [toItem(1, '첫 번째 책')];

        respondToDelete(json({ success: true }), 2);
        await screen.findByText(removedMessage);
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(listedTitles()).toEqual([]);
        expect(listRequests()).toHaveLength(1);

        listed = [toItem(3, '세 번째 책')];
        respondToDelete(json({ success: true }), 1);
        await waitFor(() => expect(listedTitles()).toEqual(['세 번째 책']));
        expect(listRequests()).toHaveLength(2);
      });

      it('keeps the list order when both removals fail', async () => {
        await removeBothBooks();

        respondToDelete(failure(), 1);
        await waitFor(() => expect(listedTitles()).toEqual(['첫 번째 책']));
        respondToDelete(failure(), 2);

        await waitFor(() =>
          expect(listedTitles()).toEqual(['첫 번째 책', '두 번째 책']),
        );
      });
    });
  },
);
