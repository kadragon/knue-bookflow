import { ThemeProvider } from '@mui/material';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type { BookItem } from '../api';
import theme from '../theme';
import BookDetailPage from './BookDetailPage';

const makeBook = (overrides: Partial<BookItem> = {}): BookItem => ({
  id: 'charge-1',
  dbId: 1,
  title: '테스트책',
  author: '테스터',
  publisher: null,
  coverUrl: null,
  description: null,
  isbn13: null,
  pubDate: null,
  chargeDate: '2025-02-01',
  dueDate: '2099-02-10',
  dischargeDate: null,
  renewCount: 0,
  daysLeft: 5,
  dueStatus: 'ok',
  loanState: 'on_loan',
  noteCount: 0,
  noteState: 'not_started',
  readStatus: 'unread',
  source: 'library',
  library: overrides.source === 'manual' ? null : 'knue',
  loanOrdinal: 1,
  ...overrides,
});

function renderDetail() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const { unmount } = render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider theme={theme}>
        <MemoryRouter initialEntries={['/books/1']}>
          <Routes>
            <Route path="/books/:id" element={<BookDetailPage />} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return { queryClient, unmount };
}

function urlOf(input: RequestInfo | URL): string {
  return typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.toString()
      : input.url;
}

const finishBtn = () =>
  screen.getByRole('button', { name: '완독' }) as HTMLButtonElement;

let fetchMock: ReturnType<typeof vi.spyOn>;

describe('BookDetailPage optimistic read-status', () => {
  beforeEach(() => {
    fetchMock = vi.spyOn(globalThis, 'fetch');
  });
  afterEach(() => {
    fetchMock.mockRestore();
  });

  function mockDetail(patchGate: Promise<Response>) {
    fetchMock.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = urlOf(input);
        const method = init?.method ?? 'GET';

        if (url.includes('/read-status') && method === 'PATCH') {
          return patchGate;
        }
        if (/\/api\/books\/1$/.test(url)) {
          return new Response(JSON.stringify({ book: makeBook(), notes: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ error: 'Not found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    );
  }

  it.each([
    { dischargeDate: '2025-02-09', showReturnDate: true, label: '반납일' },
    {
      dischargeDate: '2025-02-09',
      showReturnDate: false,
      label: '반납 예정일',
    },
    { dischargeDate: null, showReturnDate: false, label: '반납 예정일' },
  ])(
    'shows $label for Sejong (placeholder=$showReturnDate, returned=$dischargeDate)',
    async ({ dischargeDate, showReturnDate, label }) => {
      const book = makeBook({
        library: 'sejong',
        loanState: dischargeDate ? 'returned' : 'on_loan',
        dischargeDate,
        showReturnDate,
        dueDate: showReturnDate ? '2025-02-09' : '2025-02-10',
      });
      fetchMock.mockImplementation(async () =>
        Response.json({ book, notes: [] }),
      );
      renderDetail();
      expect(await screen.findByText(label)).toBeDefined();
      expect(screen.getByText(book.dueDate)).toBeDefined();
      if (showReturnDate) expect(screen.queryByText('반납 예정일')).toBeNull();
    },
  );

  it('does not present the Sejong default as a known renewal count', async () => {
    const book = makeBook({ library: 'sejong', renewCount: 0, loanOrdinal: 2 });
    fetchMock.mockResolvedValue(Response.json({ book, notes: [] }));
    renderDetail();
    await screen.findByText(/국립세종도서관/);
    expect(screen.queryByText(/연장 0회/)).toBeNull();
    expect(screen.getByText(/2번째 대여/)).toBeDefined();
    expect(screen.getByText(/직접 반납/)).toBeDefined();
  });

  it('shows the loan action and repeat-loan context alongside the reading controls', async () => {
    const book = makeBook({
      renewCount: 1,
      loanOrdinal: 3,
      publisher: '출판사명',
      description: '도서 설명',
    });
    fetchMock.mockResolvedValue(Response.json({ book, notes: [] }));
    renderDetail();
    expect(await screen.findByText('5일 남음')).toBeDefined();
    expect(screen.getByText(/직접 반납/)).toBeDefined();
    expect(screen.getByText(/한국교원대학교 도서관/)).toBeDefined();
    expect(screen.getByText(/연장 1회/)).toBeDefined();
    expect(screen.getByText(/3번째 대여/)).toBeDefined();
    expect(screen.getByText('출판사명')).toBeDefined();
    expect(screen.getByText('도서 설명')).toBeDefined();
    expect(
      screen.getByRole('button', { name: '읽는 중', pressed: true }),
    ).toBeDefined();
    expect(screen.getByRole('button', { name: '메모 쓰기' })).toBeDefined();
  });

  it('clears the note draft on a direct switch to another cached book', () => {
    const client = new QueryClient();
    for (const dbId of [1, 2]) {
      client.setQueryData(['book', dbId], {
        book: makeBook({ dbId, title: `Book ${dbId}` }),
        notes: [],
      });
    }
    render(
      <QueryClientProvider client={client}>
        <ThemeProvider theme={theme}>
          <MemoryRouter initialEntries={['/books/1']}>
            <Link to="/books/2">Switch books</Link>
            <Routes>
              <Route path="/books/:id" element={<BookDetailPage />} />
            </Routes>
          </MemoryRouter>
        </ThemeProvider>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByText('메모 쓰기'));
    fireEvent.change(screen.getByLabelText(/내용/), {
      target: { value: 'First book only' },
    });
    expect(screen.getByDisplayValue('First book only')).toBeDefined();

    fireEvent.click(screen.getByText('Switch books'));
    expect(screen.getByText('Book 2')).toBeDefined();
    expect(screen.queryByDisplayValue('First book only')).toBeNull();
    expect(screen.getByText('메모 쓰기')).toBeDefined();
  });

  it('hides the download action when there are no notes', async () => {
    mockDetail(Promise.resolve(new Response()));
    renderDetail();
    expect(
      await screen.findByText('아직 작성된 노트가 없습니다.'),
    ).toBeDefined();
    expect(
      screen.queryByRole('button', { name: 'Markdown 다운로드' }),
    ).toBeNull();
  });

  it('does not claim the list is empty when the first save succeeds but the refresh fails', async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({ book: makeBook(), notes: [] }))
      .mockResolvedValueOnce(
        Response.json(
          { note: { id: 1, content: 'First note' } },
          { status: 201 },
        ),
      )
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    renderDetail();

    expect(await screen.findByText('메모 0개')).toBeDefined();
    expect(screen.getByText('아직 작성된 노트가 없습니다.')).toBeDefined();
    fireEvent.click(screen.getByText('메모 쓰기'));
    fireEvent.change(screen.getByLabelText(/내용/), {
      target: { value: 'First note' },
    });
    fireEvent.click(screen.getByRole('button', { name: '추가' }));

    expect(
      await screen.findByText('책 정보를 불러오지 못했습니다.'),
    ).toBeDefined();
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      '/api/books/1/notes',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(screen.queryByText('아직 작성된 노트가 없습니다.')).toBeNull();
    expect(screen.queryByText('메모 0개')).toBeNull();
    expect(screen.getByText('메모 쓰기')).toBeDefined();
  });

  it('keeps cached notes visible when the detail refresh fails', async () => {
    fetchMock
      .mockResolvedValueOnce(
        Response.json({
          book: makeBook(),
          notes: [{ id: 1, pageNumber: 1, content: 'Cached note' }],
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    const { queryClient } = renderDetail();

    await screen.findByText('Cached note');
    await queryClient.invalidateQueries({ queryKey: ['book', 1] });
    expect(
      await screen.findByText('책 정보를 불러오지 못했습니다.'),
    ).toBeDefined();
    expect(screen.getByText('Cached note')).toBeDefined();
    expect(screen.getByText('메모 1개')).toBeDefined();
  });

  // Trace: spec_id: SPEC-book-detail-001, task_id: TASK-031
  it('lets the notes list grow with the page without an inner scrollbar', async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        book: makeBook({ noteCount: 2 }),
        notes: [
          { id: 1, content: 'First note', createdAt: '2025-01-01' },
          { id: 2, content: 'Second note', createdAt: '2025-01-02' },
        ],
      }),
    );
    renderDetail();
    const first = await screen.findByText('First note');
    const second = screen.getByText('Second note');
    let list = first.parentElement;
    while (list && !list.contains(second)) list = list.parentElement;
    assert(list);

    const style = getComputedStyle(list);
    expect(['', 'none']).toContain(style.maxHeight);
    expect(['', 'visible']).toContain(style.overflow);
    expect(['', 'visible']).toContain(style.overflowY);
  });

  it('offers Markdown download when notes exist', async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          book: makeBook(),
          notes: [
            { id: 1, pageNumber: 1, content: '메모', createdAt: '2025-01-01' },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    renderDetail();
    expect(
      (
        (await screen.findByRole('button', {
          name: 'Markdown 다운로드',
        })) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it('shows a manual book registration date without a due date', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) =>
      /\/api\/books\/1$/.test(urlOf(input))
        ? new Response(
            JSON.stringify({
              book: makeBook({ source: 'manual', daysLeft: 0 }),
              notes: [],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        : new Response('{}', { status: 404 }),
    );

    renderDetail();

    expect(await screen.findByText('등록일')).toBeDefined();
    expect(screen.getByText('직접 등록')).toBeDefined();
    expect(screen.queryByText('대출일')).toBeNull();
    expect(screen.queryByText('반납 예정일')).toBeNull();
    expect(screen.queryByText('D-0')).toBeNull();
  });

  it('drops a detail load that began before the reading dates were saved', async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
      Response.json(
        init?.method === 'PUT'
          ? { readingStartedOn: '2026-12-01', readingEndedOn: null }
          : { book: makeBook({ source: 'manual' }), notes: [] },
      ),
    );
    const { queryClient, unmount } = renderDetail();
    fireEvent.click(
      await screen.findByRole('button', { name: '독서 날짜 수정' }),
    );
    fireEvent.click(await screen.findByRole('button', { name: '저장' }));
    // The page closes before the save answers, with a load still running.
    unmount();
    let answerLoad: (data: unknown) => void = () => {};
    const load = queryClient
      .fetchQuery({
        queryKey: ['book', 1],
        queryFn: () =>
          new Promise((resolve) => {
            answerLoad = resolve;
          }),
      })
      .catch(() => undefined);
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    answerLoad({ book: makeBook({ source: 'manual' }), notes: [] });
    await load;

    expect(queryClient.getQueryData(['book', 1])).toMatchObject({
      book: { readingStartedOn: '2026-12-01' },
    });
    expect(queryClient.getQueryState(['book', 1])?.isInvalidated).toBe(true);
  });

  it('flips optimistically and keeps the value on success', async () => {
    let resolvePatch: (value: Response) => void = () => {};
    const patchGate = new Promise<Response>((resolve) => {
      resolvePatch = resolve;
    });
    mockDetail(patchGate);

    renderDetail();

    await screen.findByRole('button', { name: '완독' });
    expect(finishBtn().getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(finishBtn());

    await waitFor(() => {
      expect(finishBtn().getAttribute('aria-pressed')).toBe('true');
      expect(finishBtn().disabled).toBe(true);
    });

    resolvePatch(
      new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    await waitFor(() => expect(finishBtn().disabled).toBe(false));
    expect(finishBtn().getAttribute('aria-pressed')).toBe('true');
    // The page was already open, so the change sends no extra detail GET.
    expect(
      fetchMock.mock.calls.filter(([url]: unknown[]) =>
        String(url).endsWith('/api/books/1'),
      ),
    ).toHaveLength(1);
  });

  it.each([
    { result: 'saved', ok: true, pressed: 'true' },
    { result: 'failed', ok: false, pressed: 'false' },
  ])(
    'shows a note whose refetch a $result status change cancelled',
    async ({ ok, pressed }) => {
      const note = {
        id: 1,
        pageNumber: null,
        content: '새 메모',
        createdAt: '2025-01-01',
      };
      let stored: BookItem['readStatus'] = 'unread';
      let saved = false;
      let detailGets = 0;
      fetchMock.mockImplementation(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          if (init?.method === 'POST') {
            saved = true;
            return Response.json({ note });
          }
          if (init?.method === 'PATCH') {
            if (ok) stored = 'finished';
            return Response.json({}, { status: ok ? 200 : 500 });
          }
          if (!/\/api\/books\/1$/.test(urlOf(input))) {
            return Response.json({}, { status: 404 });
          }
          detailGets += 1;
          // The refetch for the saved note is still running at the press.
          if (detailGets === 2) return new Promise<Response>(() => {});
          return Response.json({
            book: makeBook({ readStatus: stored }),
            notes: saved ? [note] : [],
          });
        },
      );
      renderDetail();

      fireEvent.click(await screen.findByText('메모 쓰기'));
      fireEvent.change(screen.getByLabelText(/내용/), {
        target: { value: note.content },
      });
      fireEvent.click(screen.getByRole('button', { name: '추가' }));
      await screen.findByText('메모 쓰기');
      expect(detailGets).toBe(2);
      fireEvent.click(finishBtn());

      expect(await screen.findByText(note.content)).toBeDefined();
      expect(finishBtn().getAttribute('aria-pressed')).toBe(pressed);
      expect(detailGets).toBe(3);
    },
  );

  it.each([
    { result: 'saved', refetch: 'finished', ok: true, pressed: 'true' },
    { result: 'saved', refetch: 'running', ok: true, pressed: 'true' },
    { result: 'failed', refetch: 'finished', ok: false, pressed: 'false' },
    { result: 'failed', refetch: 'running', ok: false, pressed: 'false' },
  ])(
    'keeps a note saved during a $result status change whose refetch is $refetch',
    async ({ refetch, ok, pressed }) => {
      const note = {
        id: 1,
        pageNumber: null,
        content: '새 메모',
        createdAt: '2025-01-01',
      };
      let stored: BookItem['readStatus'] = 'unread';
      let saved = false;
      let detailGets = 0;
      let settleChange: () => void = () => {};
      fetchMock.mockImplementation(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          if (init?.method === 'POST') {
            saved = true;
            return Response.json({ note });
          }
          if (init?.method === 'PATCH') {
            return new Promise<Response>((resolve) => {
              settleChange = () => {
                if (ok) stored = 'finished';
                resolve(Response.json({}, { status: ok ? 200 : 500 }));
              };
            });
          }
          if (!/\/api\/books\/1$/.test(urlOf(input))) {
            return Response.json({}, { status: 404 });
          }
          detailGets += 1;
          if (detailGets === 2 && refetch === 'running') {
            return new Promise<Response>(() => {});
          }
          return Response.json({
            book: makeBook({ readStatus: stored }),
            notes: saved ? [note] : [],
          });
        },
      );
      renderDetail();

      fireEvent.click(await screen.findByRole('button', { name: '완독' }));
      fireEvent.click(screen.getByText('메모 쓰기'));
      fireEvent.change(screen.getByLabelText(/내용/), {
        target: { value: note.content },
      });
      fireEvent.click(screen.getByRole('button', { name: '추가' }));
      await screen.findByText('메모 쓰기');
      if (refetch === 'finished') await screen.findByText(note.content);
      expect(detailGets).toBe(2);

      settleChange();
      await waitFor(() => expect(detailGets).toBe(3));
      expect(await screen.findByText(note.content)).toBeDefined();
      await waitFor(() =>
        expect(finishBtn().getAttribute('aria-pressed')).toBe(pressed),
      );
      expect(finishBtn().disabled).toBe(false);
    },
  );

  it('rolls back the detail cache when the PATCH fails', async () => {
    let failPatch: (value: Response) => void = () => {};
    const patchGate = new Promise<Response>((resolve) => {
      failPatch = resolve;
    });
    mockDetail(patchGate);

    renderDetail();

    await screen.findByRole('button', { name: '완독' });
    fireEvent.click(finishBtn());

    await waitFor(() =>
      expect(finishBtn().getAttribute('aria-pressed')).toBe('true'),
    );

    failPatch(
      new Response(JSON.stringify({ error: 'fail' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await waitFor(() =>
      expect(finishBtn().getAttribute('aria-pressed')).toBe('false'),
    );
    expect(
      await screen.findByText('독서 상태 변경에 실패했습니다.'),
    ).toBeDefined();
  });
});
