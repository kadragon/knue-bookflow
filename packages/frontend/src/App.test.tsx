import { ThemeProvider } from '@mui/material';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { BrowserRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { type BookItem, getBooks } from './api';
import { ReadStatusButtonGroup } from './components/ReadStatusButtonGroup';
import { useReadStatusMutation } from './hooks/useReadStatusMutation';
import theme from './theme';

const createTestQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });

const createBook = (overrides: Partial<BookItem> = {}): BookItem => ({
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

// Drive the real mutation alongside the active list to exercise cache races
// independently of which page now owns the status controls.
function ConcurrentChanges({ onError }: { onError: () => void }) {
  const { pathname } = useLocation();
  const { data } = useQuery({
    queryKey: ['books'],
    queryFn: getBooks,
    enabled: false,
  });
  const change = useReadStatusMutation({ onError });
  if (pathname !== '/') return null;
  return data?.items.map((book) => (
    <ReadStatusButtonGroup
      key={book.dbId}
      size="small"
      readStatus={book.readStatus}
      disabled={change.isPending}
      onReadStatusChange={(readStatus) =>
        change.mutate({ bookId: book.dbId, readStatus })
      }
    />
  ));
}

const renderApp = (
  queryClient = createTestQueryClient(),
  concurrentError?: () => void,
) => {
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider theme={theme}>
        <BrowserRouter>
          <App />
          {concurrentError && <ConcurrentChanges onError={concurrentError} />}
        </BrowserRouter>
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return queryClient;
};

let fetchMock: ReturnType<typeof vi.spyOn>;

function mockBooks(
  items: BookItem[],
  identity: Response | Promise<Response> = Response.json({ isAdmin: false }),
) {
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    if (url.includes('/api/books')) {
      return new Response(JSON.stringify({ items }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url === '/api/me') {
      return identity;
    }

    if (url === '/trigger') {
      return Response.json({ message: 'Workflow started' });
    }

    return new Response(JSON.stringify({ error: 'Not found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  });
}

describe('App Component', () => {
  beforeEach(() => {
    // Exercise the mobile shelf, including its featured book's quick note action.
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
      matchMedia(query.replace('min-width:900px', 'min-width:2000px')),
    );
    fetchMock = vi.spyOn(globalThis, 'fetch');
    mockBooks([createBook()]);
  });

  afterEach(() => {
    fetchMock.mockRestore();
    vi.restoreAllMocks();
    window.history.replaceState(null, '', '/');
  });

  it.each([
    {
      surface: 'shelf',
      path: '/',
      listLoads: 2,
    },
    {
      surface: 'detail',
      path: '/books/1',
      listLoads: 0,
    },
  ])(
    'preserves the $surface note editor workflow',
    async ({ path, listLoads }) => {
      const keys = [['notes', 1], ['book', 1], ['books'], ['practice']];
      const book = createBook();
      const note = {
        id: 7,
        pageNumber: null,
        content: 'draft',
        createdAt: '2025-01-01',
      };
      const writes: unknown[] = [];
      let rejectSave = true;
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        if (init?.method && init.method !== 'GET') {
          writes.push([
            init.method,
            url,
            init.body && JSON.parse(String(init.body)),
          ]);
          if (rejectSave)
            return Response.json({ error: 'Save failed' }, { status: 500 });
          return Response.json({ note, success: true });
        }
        if (url === '/api/me') return Response.json({ isAdmin: false });
        if (url === '/api/books/1/notes' || url === '/api/books/1') {
          return Response.json({ book, notes: [note] });
        }
        return Response.json({ items: [book] });
      });

      window.history.replaceState(null, '', path);
      const client = renderApp();
      const invalidate = vi.spyOn(client, 'invalidateQueries');
      if (path === '/') fireEvent.click(await screen.findByText('메모 0개'));
      const draft = await screen.findByText('draft');
      // jsdom does not implement the modal's scrollTo.
      const dialog = draft.closest('.MuiDialogContent-root');
      if (dialog) dialog.scrollTo = vi.fn();
      fireEvent.click(screen.getByText('메모 쓰기'));
      fireEvent.change(screen.getByLabelText(/내용/), {
        target: { value: '  new note  ' },
      });
      fireEvent.click(screen.getByText('추가'));
      await screen.findByText('Save failed');
      expect(screen.getByLabelText(/내용/)).toHaveProperty(
        'value',
        '  new note  ',
      );
      expect(invalidate).not.toHaveBeenCalled();

      rejectSave = false;
      fireEvent.click(screen.getByText('추가'));
      await screen.findByText('메모 쓰기');
      const created = [
        'POST',
        '/api/books/1/notes',
        { page_number: null, content: '  new note  ' },
      ];
      expect(writes).toEqual([created, created]);
      expect(
        invalidate.mock.calls.map(([filters]) => filters?.queryKey),
      ).toEqual(keys);
      // The first load and one more for the note write.
      expect(
        fetchMock.mock.calls.filter(([url]: unknown[]) => url === '/api/books'),
      ).toHaveLength(listLoads);

      fireEvent.click(screen.getByLabelText('노트 수정'));
      expect(screen.getByLabelText(/내용/)).toHaveProperty('value', 'draft');
      fireEvent.change(screen.getByLabelText('페이지 (선택)'), {
        target: { value: '12' },
      });
      fireEvent.click(screen.getByText('수정'));
      await screen.findByText('메모 쓰기');
      expect(writes[2]).toEqual([
        'PUT',
        '/api/notes/7',
        { page_number: 12, content: 'draft' },
      ]);

      fireEvent.click(screen.getByLabelText('노트 삭제'));
      expect(writes).toHaveLength(3);
      fireEvent.click(screen.getByText('삭제'));
      await waitFor(() =>
        expect(
          invalidate.mock.calls.map(([filters]) => filters?.queryKey),
        ).toEqual([...keys, ...keys, ...keys]),
      );
      expect(writes[3]).toEqual(['DELETE', '/api/notes/7', undefined]);
    },
  );

  function mockNotes(
    notes: { id: number; pageNumber: number | null; content: string }[],
  ) {
    const writes: string[] = [];
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method && init.method !== 'GET') writes.push(init.method);
      if (init?.method === 'POST')
        return Response.json({
          note: { id: 9, content: 'new note', pageNumber: null },
        });
      if (url === '/api/me') return Response.json({ isAdmin: false });
      if (url === '/api/books/1/notes' || url === '/api/books/1') {
        return Response.json({ book: createBook(), notes });
      }
      return Response.json({ items: [createBook()] });
    });
    return writes;
  }

  it('shows a note added while the first note list load is running', async () => {
    const notes: { id: number; pageNumber: null; content: string }[] = [];
    let answerFirstLoad: () => void = () => {};
    let noteGets = 0;
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const note = { id: 7, pageNumber: null, content: 'new note' };
        notes.push(note);
        return Promise.resolve(Response.json({ note }));
      }
      if (url === '/api/books/1/notes') {
        const answer = Response.json({ notes });
        noteGets += 1;
        if (noteGets > 1) return Promise.resolve(answer);
        return new Promise<Response>((resolve) => {
          answerFirstLoad = () => resolve(answer);
        });
      }
      return Promise.resolve(
        Response.json(
          url === '/api/me' ? { isAdmin: false } : { items: [createBook()] },
        ),
      );
    });
    renderApp();
    fireEvent.click(await screen.findByText('메모 0개'));
    fireEvent.click(await screen.findByText('메모 쓰기'));
    fireEvent.change(screen.getByLabelText(/내용/), {
      target: { value: 'new note' },
    });
    fireEvent.click(screen.getByText('추가'));
    await screen.findByText('메모 쓰기');

    answerFirstLoad();
    expect(await screen.findByText('new note')).toBeDefined();
    // The late answer must not replace the list either.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText('new note')).toBeDefined();
  });

  it.each(['/', '/books/1'])(
    'refreshes the loan countdown on %s when returning after KST midnight',
    async (path) => {
      vi.useFakeTimers({
        toFake: ['Date'],
        now: new Date('2026-12-31T23:59:50+09:00'),
      });
      try {
        const midnight = Date.parse('2027-01-01T00:00:00+09:00');
        const loads = vi.fn(() =>
          createBook({
            dueDate: '2027-01-01',
            daysLeft: Date.now() < midnight ? 1 : 0,
          }),
        );
        fetchMock.mockImplementation(async (url: string) => {
          if (url === '/api/me') return Response.json({ isAdmin: false });
          const book = loads();
          return Response.json({ items: [book], book, notes: [] });
        });
        window.history.replaceState(null, '', path);
        renderApp();
        await screen.findByText(path === '/' ? '1일' : '1일 남음');
        fireEvent(window, new Event('visibilitychange'));
        vi.setSystemTime(midnight + 1000);
        fireEvent(window, new Event('visibilitychange'));
        await screen.findByText('오늘까지');
        expect(loads).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each([201, 409])(
    'keeps a late registration response (%i) out of the reopened dialog',
    async (status) => {
      let finish!: (response: Response) => void;
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        if (url === '/api/me') return Response.json({ isAdmin: false });
        if (url.startsWith('/api/external-search')) {
          const first = url.includes('query=A');
          return Response.json({
            items: [
              {
                isbn13: first ? '9780000000002' : '9780000000003',
                title: first ? 'Result A' : 'Result B',
                author: '',
              },
            ],
            meta: { totalResults: 1 },
          });
        }
        if (init?.method === 'POST')
          return new Promise<Response>((resolve) => {
            finish = resolve;
          });
        return Response.json({ items: [] });
      });
      const client = renderApp();
      const search = async (query: string) => {
        fireEvent.click(screen.getByLabelText('직접 등록'));
        fireEvent.change(screen.getByLabelText('도서 검색'), {
          target: { value: query },
        });
        fireEvent.click(screen.getByRole('button', { name: '검색' }));
        await screen.findByText(`Result ${query}`);
      };
      await search('A');
      fireEvent.click(screen.getByRole('button', { name: '등록' }));
      await waitFor(() => expect(finish).toBeDefined());
      fireEvent.click(screen.getByLabelText('직접 등록 창 닫기'));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await search('B');
      // Let the dialog's exit transition finish if the late response closed it.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        await act(async () => {
          finish(
            Response.json(
              status === 201
                ? { item: createBook() }
                : { code: 'DUPLICATE_MANUAL_BOOK' },
              { status },
            ),
          );
          await vi.advanceTimersByTimeAsync(500);
        });
      } finally {
        vi.useRealTimers();
      }
      expect(client.isMutating()).toBe(0);
      if (status === 201)
        expect(screen.getByText(/책장에 등록했습니다/)).toBeDefined();
      else
        expect(
          screen.getByText(/Result A.*이미 책장에 등록한 도서입니다/),
        ).toBeDefined();
      expect(screen.queryByText('이미 책장에 등록한 도서입니다.')).toBeNull();
      expect(screen.getByRole('dialog')).toBeDefined();
      expect(screen.getByLabelText('도서 검색')).toHaveProperty('value', 'B');
    },
  );

  it.each(['failure', 'fast clock'])(
    'recovers a stale midnight countdown on the next focus (%s)',
    async (cause) => {
      const midnight = Date.parse('2027-01-01T00:00:00+09:00');
      vi.useFakeTimers({ toFake: ['Date'], now: midnight - 10_000 });
      try {
        let reads = 0;
        fetchMock.mockImplementation(async (url: string) => {
          if (url === '/api/me') return Response.json({ isAdmin: false });
          reads++;
          if (cause === 'failure' && reads === 2)
            return new Response(null, { status: 503 });
          const book = createBook({
            dueDate: '2027-01-01',
            daysLeft: Date.now() < midnight + 5000 ? 1 : 0,
          });
          return Response.json({ items: [book] });
        });
        const client = renderApp();
        await screen.findByText('1일');
        vi.setSystemTime(midnight);
        fireEvent(window, new Event('visibilitychange'));
        await waitFor(() => expect(reads).toBe(2));
        await waitFor(() => expect(client.isFetching()).toBe(0));
        vi.setSystemTime(midnight + 60_000);
        fireEvent(window, new Event('visibilitychange'));
        await screen.findByText('오늘까지');
        expect(reads).toBe(3);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('shows a book registered while the first shelf load is running', async () => {
    const books = [createBook()];
    let answerFirstLoad: () => void = () => {};
    let listGets = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/api/me') return Response.json({ isAdmin: false });
      if (url.startsWith('/api/external-search')) {
        return Response.json({
          items: [{ isbn13: '9780000000002', title: '검색 결과', author: '' }],
          meta: { totalResults: 1 },
        });
      }
      if (init?.method === 'POST') {
        const item = createBook({ id: 'manual-2', dbId: 2, title: '등록한책' });
        books.push(item);
        return Response.json({ item }, { status: 201 });
      }
      const answer = Response.json({ items: books });
      listGets += 1;
      if (listGets > 1) return answer;
      return new Promise<Response>((resolve) => {
        answerFirstLoad = () => resolve(answer);
      });
    });
    renderApp();
    fireEvent.click(screen.getAllByRole('button', { name: '직접 등록' })[0]);
    fireEvent.change(screen.getByLabelText('도서 검색'), {
      target: { value: '책' },
    });
    fireEvent.click(screen.getByRole('button', { name: '검색' }));
    fireEvent.click(await screen.findByRole('button', { name: '등록' }));
    await screen.findByText(/책장에 등록했습니다/);

    answerFirstLoad();
    expect(await screen.findByTitle('등록한책')).toBeDefined();
    // The late answer must not replace the list either.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByTitle('등록한책')).toBeDefined();
  });

  describe.each([
    { surface: 'shelf', path: '/' },
    { surface: 'detail', path: '/books/1' },
  ])('practice page after a note write on the $surface', ({ path }) => {
    // Serves the first note as the practice note, then leaves the practice page.
    const openNotesAfterPractice = async (contents: string[]) => {
      let notes = contents.map((content, index) => ({
        id: index + 1,
        bookId: 1,
        pageNumber: null,
        content,
      }));
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        if (url === '/api/me') return Response.json({ isAdmin: false });
        const { content } = JSON.parse(String(init?.body ?? '{}'));
        if (init?.method === 'POST') {
          notes = [{ id: 9, bookId: 1, pageNumber: null, content }];
        }
        if (init?.method === 'PUT') notes = [{ ...notes[0], content }];
        if (init?.method === 'DELETE') notes = notes.slice(1);
        if (url === '/api/practice/today') {
          return notes.length > 0
            ? Response.json({ note: notes[0], book: createBook() })
            : Response.json({ error: 'No notes available' }, { status: 404 });
        }
        return Response.json({
          book: createBook(),
          notes,
          note: notes[0],
          items: [createBook()],
        });
      });
      window.history.replaceState(null, '', '/practice');
      const client = renderApp();
      await waitFor(() =>
        expect(client.isFetching({ queryKey: ['practice'] })).toBe(0),
      );
      fireEvent.click(within(screen.getByRole('navigation')).getByText('책장'));
      if (path === '/') {
        fireEvent.click(await screen.findByText('메모 0개'));
      } else {
        fireEvent.click(await screen.findByTitle('테스트책'));
      }
      await screen.findByText('메모 쓰기');
      const dialog = document.querySelector('.MuiDialogContent-root');
      if (dialog) dialog.scrollTo = vi.fn();
      return client;
    };

    const returnToPractice = async () => {
      const close = screen.queryByLabelText('노트 창 닫기');
      if (close) fireEvent.click(close);
      // The navigation is hidden until every dialog has closed.
      const nav = within(await screen.findByRole('navigation'));
      fireEvent.click(nav.getByText('연습장'));
    };

    const save = async (openForm: HTMLElement, content: string) => {
      fireEvent.click(openForm);
      fireEvent.change(screen.getByLabelText(/내용/), {
        target: { value: content },
      });
      fireEvent.submit(
        screen.getByLabelText(/내용/).closest('form') as HTMLFormElement,
      );
      await screen.findByText('메모 쓰기');
    };

    it('shows the edited text', async () => {
      await openNotesAfterPractice(['old text']);
      await save(await screen.findByLabelText('노트 수정'), 'new text');
      await returnToPractice();

      expect(await screen.findByText(/new text/)).toBeDefined();
      expect(screen.queryByText(/old text/)).toBeNull();
    });

    it('draws another note once its note is deleted', async () => {
      const client = await openNotesAfterPractice(['deleted', 'remaining']);
      const refresh = vi.spyOn(client, 'invalidateQueries');
      fireEvent.click((await screen.findAllByLabelText('노트 삭제'))[0]);
      fireEvent.click(screen.getByText('삭제'));
      await waitFor(() => expect(refresh).toHaveBeenCalled());
      await returnToPractice();

      expect(await screen.findByText(/remaining/)).toBeDefined();
      expect(screen.queryByText(/deleted/)).toBeNull();
    });

    it('shows the first note once it is written', async () => {
      await openNotesAfterPractice([]);
      await save(screen.getByText('메모 쓰기'), 'first note');
      await returnToPractice();

      expect(await screen.findByText(/first note/)).toBeDefined();
    });
  });

  describe.each([
    { surface: 'shelf', path: '/' },
    { surface: 'detail', path: '/books/1' },
  ])('note editor on the $surface', ({ path }) => {
    const openNotes = async () => {
      window.history.replaceState(null, '', path);
      const client = renderApp();
      if (path === '/') fireEvent.click(await screen.findByText('메모 0개'));
      return client;
    };

    it.each(['transient', 'persistent'])(
      'bounds proofreading polling on %s errors without losing a draft',
      async (failure) => {
        let reads = 0;
        fetchMock.mockImplementation(async (url: string) => {
          if (url === '/api/me') return Response.json({ isAdmin: false });
          if (url !== '/api/books/1' && url !== '/api/books/1/notes') {
            return Response.json({ items: [createBook()] });
          }
          reads++;
          if (reads === 2 || (reads > 2 && failure === 'persistent')) {
            return Response.json({ error: 'Unavailable' }, { status: 500 });
          }
          const proofread =
            reads === 1
              ? { status: 'pending' }
              : {
                  status: 'ready',
                  version: 'v1',
                  suggested: '안 돼요',
                  changes: [],
                };
          return Response.json({
            book: createBook(),
            notes: [{ id: 7, content: '안되요', proofread }],
          });
        });

        // Leave React Query's notification timeouts on the real clock.
        vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
        try {
          await openNotes();
          await screen.findByText('안되요');
          fireEvent.click(screen.getByText('메모 쓰기'));
          typeContent('다른 노트');
          const advance = async (ms: number) => {
            await act(async () => {
              await vi.advanceTimersByTimeAsync(ms);
            });
          };
          // A background tab may resume long after the last successful read.
          vi.setSystemTime(Date.now() + 40_000);
          await advance(1500);
          expect(reads).toBe(2);
          expect(contentField()).toHaveProperty('value', '다른 노트');
          await advance(1500);
          expect(reads).toBe(3);
          if (failure === 'transient') {
            expect(await screen.findByLabelText('수정안')).toHaveProperty(
              'value',
              '안 돼요',
            );
          }
          await advance(30000);
          const stoppedAt = reads;
          await advance(60000);
          expect(reads).toBe(stoppedAt);
          expect(contentField()).toHaveProperty('value', '다른 노트');
        } finally {
          vi.useRealTimers();
        }
      },
    );

    it('polls for changes and saves an edited proposal without replacing a draft', async () => {
      const original = '그렇게 하면 안되요. 잘할수 있어요.';
      const suggested = '그렇게 하면 안 돼요. 잘할 수 있어요.';
      const edited = '  그렇게 하면 안 돼요. 잘할 수 있어요!  ';
      let reads = 0;
      const writes: unknown[] = [];
      const note = { id: 7, pageNumber: 1, content: original };
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        if (url === '/api/me') return Response.json({ isAdmin: false });
        if (init?.method === 'PUT') {
          const body = JSON.parse(String(init.body));
          writes.push([url, body]);
          note.content = body.content;
          return Response.json({ note });
        }
        if (url === '/api/books/1' || url === '/api/books/1/notes') {
          const proofread = writes.length
            ? undefined
            : ++reads === 1
              ? { status: 'pending' }
              : {
                  status: 'ready',
                  version: 'v1',
                  suggested,
                  changes: [
                    { before: '안되요', after: '안 돼요' },
                    { before: '잘할수', after: '잘할 수' },
                  ],
                };
          return Response.json({
            book: createBook(),
            notes: [{ ...note, proofread }],
          });
        }
        return Response.json({ items: [createBook()] });
      });
      await openNotes();
      await screen.findByText(original);
      fireEvent.click(screen.getByText('메모 쓰기'));
      typeContent('다른 노트를 쓰는 중');
      const proposal = await screen.findByLabelText(
        '수정안',
        {},
        { timeout: 3500 },
      );
      expect(proposal).toHaveProperty('value', suggested);
      expect(screen.getByText(/안되요 →/).textContent).toBe('안되요 → 안 돼요');
      expect(screen.getByText(/잘할수 →/).textContent).toBe('잘할수 → 잘할 수');
      expect(writes).toEqual([]);
      fireEvent.change(proposal, { target: { value: edited } });
      fireEvent.click(screen.getByText('수정안 저장'));
      await waitFor(() => expect(proposal.isConnected).toBe(false));
      expect(writes).toEqual([
        ['/api/notes/7', { proofread_version: 'v1', content: edited }],
      ]);
      expect(contentField()).toHaveProperty('value', '다른 노트를 쓰는 중');
    });

    it('dismisses the exact suggestion without sending content or overwriting an open edit', async () => {
      const note = { id: 7, pageNumber: null, content: '안되요' };
      const writes: unknown[] = [];
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        if (url === '/api/me') return Response.json({ isAdmin: false });
        if (init?.method === 'PUT') {
          writes.push(JSON.parse(String(init.body)));
          return Response.json({ note });
        }
        if (url === '/api/books/1' || url === '/api/books/1/notes') {
          const proofread = writes.length
            ? undefined
            : {
                status: 'ready',
                version: 'v2',
                suggested: '안 돼요',
                changes: [{ before: '안되요', after: '안 돼요' }],
              };
          return Response.json({
            book: createBook(),
            notes: [{ ...note, proofread }],
          });
        }
        return Response.json({ items: [createBook()] });
      });
      await openNotes();
      const saved = await screen.findByText('안되요');
      const dialog = saved.closest('.MuiDialogContent-root');
      if (dialog) dialog.scrollTo = vi.fn();
      fireEvent.click(screen.getByLabelText('노트 수정'));
      typeContent('편집 중');
      expect(screen.getByText('수정안 저장')).toHaveProperty('disabled', true);
      fireEvent.click(screen.getByText('제안 닫기'));
      await waitFor(() => expect(screen.queryByLabelText('수정안')).toBeNull());
      expect(writes).toEqual([{ proofread_version: 'v2' }]);
      expect(contentField()).toHaveProperty('value', '편집 중');
    });

    it('offers only the add button when there are no notes', async () => {
      mockNotes([]);
      await openNotes();

      expect(
        await screen.findByText('아직 작성된 노트가 없습니다.'),
      ).toBeDefined();
      expect(screen.getByText('메모 쓰기')).toBeDefined();
      expect(screen.queryByLabelText('노트 수정')).toBeNull();
    });

    it('discards a cancelled edit and shows a page chip only for paged notes', async () => {
      const writes = mockNotes([
        { id: 7, pageNumber: 12, content: 'paged' },
        { id: 8, pageNumber: null, content: 'unpaged' },
      ]);
      await openNotes();
      const note = await screen.findByText('paged');
      const dialog = note.closest('.MuiDialogContent-root');
      const scrollTo = vi.fn();
      if (dialog) dialog.scrollTo = scrollTo;

      expect(
        screen.getAllByText(/^p\. /).map((chip) => chip.textContent),
      ).toEqual(['p. 12']);

      fireEvent.click(screen.getAllByLabelText('노트 수정')[0]);
      expect(screen.getByLabelText('페이지 (선택)')).toHaveProperty(
        'value',
        '12',
      );
      expect(screen.getByLabelText(/내용/)).toHaveProperty('value', 'paged');
      expect(screen.getByRole('button', { name: '수정' })).toBeDefined();
      // Only the shelf modal scrolls its form into view.
      expect(scrollTo.mock.calls).toEqual(
        path === '/' ? [[{ top: 0, behavior: 'smooth' }]] : [],
      );

      fireEvent.change(screen.getByLabelText(/내용/), {
        target: { value: 'changed' },
      });
      fireEvent.click(screen.getByText('취소'));
      expect(document.activeElement).toBe(
        screen.getAllByLabelText('노트 수정')[0],
      );
      fireEvent.click(screen.getByText('메모 쓰기'));
      expect(screen.getByLabelText('페이지 (선택)')).toHaveProperty(
        'value',
        '',
      );
      expect(screen.getByLabelText(/내용/)).toHaveProperty('value', '');
      expect(screen.getByRole('button', { name: '추가' })).toBeDefined();
      fireEvent.click(screen.getByText('취소'));
      expect(document.activeElement).toBe(screen.getByText('메모 쓰기'));
      expect(writes).toEqual([]);
    });

    it('closes only the delete confirmation on cancel or Escape', async () => {
      const writes = mockNotes([{ id: 7, pageNumber: 12, content: 'paged' }]);
      await openNotes();
      await screen.findByText('paged');

      for (const dismiss of [
        () => fireEvent.click(screen.getByText('취소')),
        () =>
          fireEvent.keyDown(document.activeElement ?? document.body, {
            key: 'Escape',
          }),
      ]) {
        fireEvent.click(screen.getByLabelText('노트 삭제'));
        const confirm = await screen.findByText('이 노트를 삭제하시겠습니까?');
        expect(document.activeElement?.textContent).toBe('삭제');
        dismiss();
        await waitFor(() => expect(confirm.isConnected).toBe(false));
        expect(screen.getByText('paged')).toBeDefined();
      }
      expect(writes).toEqual([]);
    });

    it('drops loads of closed pages that began before a note was added', async () => {
      mockNotes([{ id: 7, pageNumber: null, content: 'saved note' }]);
      window.history.replaceState(null, '', path);
      const client = renderApp();
      if (path === '/') fireEvent.click(await screen.findByText('메모 0개'));
      await screen.findByText('saved note');
      // The other surface reads its notes from this query.
      const queryKey = path === '/' ? ['book', 1] : ['notes', 1];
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

      fireEvent.click(screen.getByText('메모 쓰기'));
      fireEvent.change(screen.getByLabelText(/내용/), {
        target: { value: 'new note' },
      });
      fireEvent.click(screen.getByText('추가'));
      await screen.findByText('메모 쓰기');
      answerLoad({ notes: [] });
      await load;

      expect(client.getQueryData(queryKey)).toBeUndefined();
    });

    it.each(['create', 'edit', 'delete'])(
      'keeps a confirmed %s when the notes refresh fails',
      async (action) => {
        const original = { id: 7, pageNumber: 2, content: 'original' };
        const saved = {
          id: action === 'create' ? 8 : 7,
          pageNumber: 1,
          content: 'saved',
        };
        let written = false;
        fetchMock.mockImplementation(
          async (url: string, init?: RequestInit) => {
            if (init?.method && init.method !== 'GET') {
              written = true;
              return Response.json(
                action === 'delete' ? { success: true } : { note: saved },
              );
            }
            if (url === '/api/me') return Response.json({ isAdmin: false });
            if (url === '/api/books')
              return Response.json({ items: [createBook()] });
            return written
              ? Response.json({ error: 'offline' }, { status: 503 })
              : Response.json({ book: createBook(), notes: [original] });
          },
        );
        await openNotes();
        const dialog = (await screen.findByText('original')).closest(
          '.MuiDialogContent-root',
        );
        if (dialog) dialog.scrollTo = vi.fn();

        if (action === 'delete') {
          fireEvent.click(screen.getByLabelText('노트 삭제'));
          fireEvent.click(await screen.findByText('삭제'));
        } else {
          fireEvent.click(
            action === 'create'
              ? screen.getByText('메모 쓰기')
              : screen.getByLabelText('노트 수정'),
          );
          typeContent(saved.content);
          fireEvent.change(screen.getByLabelText('페이지 (선택)'), {
            target: { value: '1' },
          });
          fireEvent.click(
            screen.getByText(action === 'create' ? '추가' : '수정'),
          );
        }

        await screen.findByText(
          path === '/' ? 'offline' : '책 정보를 불러오지 못했습니다.',
        );
        if (action === 'delete') {
          expect(screen.queryByLabelText('노트 수정')).toBeNull();
        } else {
          fireEvent.click(screen.getAllByLabelText('노트 수정')[0]);
          expect(contentField()).toHaveProperty('value', 'saved');
        }
      },
    );

    // Holds every write until the test answers it.
    const holdWrites = (proofread?: object) => {
      const writes: { request: string; respond: (error?: string) => void }[] =
        [];
      let notes: { id: number; [field: string]: unknown }[] = [
        { id: 7, bookId: 1, pageNumber: 1, content: 'note A', proofread },
        { id: 8, bookId: 1, pageNumber: 2, content: 'note B' },
      ];
      fetchMock.mockImplementation((url: string, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        if (method !== 'GET') {
          return new Promise<Response>((resolve) => {
            writes.push({
              request: `${method} ${url}`,
              respond: (error) => {
                if (error) {
                  resolve(Response.json({ error }, { status: 500 }));
                  return;
                }
                if (method === 'DELETE') {
                  notes = notes.filter(({ id }) => !url.endsWith(`/${id}`));
                  resolve(Response.json({ success: true }));
                  return;
                }
                const { content, page_number } = JSON.parse(String(init?.body));
                const id = method === 'POST' ? 9 : Number(url.split('/').pop());
                const saved = {
                  id,
                  bookId: 1,
                  content,
                  pageNumber: page_number,
                };
                notes = notes.map((note) => (note.id === id ? saved : note));
                resolve(Response.json({ note: saved }));
              },
            });
          });
        }
        if (url === '/api/me') {
          return Promise.resolve(Response.json({ isAdmin: false }));
        }
        if (url === '/api/practice/today') {
          return Promise.resolve(
            Response.json({ note: notes[0], book: createBook() }),
          );
        }
        return Promise.resolve(
          url === '/api/books/1/notes' || url === '/api/books/1'
            ? Response.json({ book: createBook(), notes })
            : Response.json({ items: [createBook()] }),
        );
      });
      return writes;
    };

    const openHeldNotes = async () => {
      const client = await openNotes();
      const note = await screen.findByText('note A');
      const dialog = note.closest('.MuiDialogContent-root');
      if (dialog) dialog.scrollTo = vi.fn();
      return client;
    };

    const contentField = () => screen.getByLabelText(/내용/);
    const typeContent = (value: string) =>
      fireEvent.change(contentField(), { target: { value } });
    const discardDialog = () =>
      screen.findByRole('dialog', { name: '작성 중인 내용 버리기' });
    const pressInDiscardDialog = async (name: string) => {
      const dialog = await discardDialog();
      fireEvent.click(within(dialog).getByRole('button', { name }));
      await waitFor(() => expect(dialog.isConnected).toBe(false));
    };

    it.each(['edited', 'new'])(
      'keeps the form of another note when the save of an %s note answers late',
      async (kind) => {
        const writes = holdWrites();
        await openHeldNotes();
        if (kind === 'edited') {
          fireEvent.click(screen.getAllByLabelText('노트 수정')[0]);
          fireEvent.click(screen.getByRole('button', { name: '수정' }));
        } else {
          fireEvent.click(screen.getByText('메모 쓰기'));
          fireEvent.change(screen.getByLabelText(/내용/), {
            target: { value: 'note C' },
          });
          fireEvent.click(screen.getByRole('button', { name: '추가' }));
        }
        await waitFor(() => expect(writes).toHaveLength(1));

        fireEvent.click(screen.getAllByLabelText('노트 수정')[1]);
        if (kind === 'new') await pressInDiscardDialog('버리기');
        fireEvent.change(screen.getByLabelText(/내용/), {
          target: { value: 'note B, rewritten' },
        });
        await screen.findByText('저장 중…');
        writes[0].respond();

        // The submit label comes back once the save has settled.
        await screen.findByRole('button', { name: '수정' });
        expect(screen.getByLabelText(/내용/)).toHaveProperty(
          'value',
          'note B, rewritten',
        );
        fireEvent.click(screen.getByRole('button', { name: '수정' }));
        await waitFor(() =>
          expect(writes[1]?.request).toBe('PUT /api/notes/8'),
        );
      },
    );

    it('keeps the typed text when the edited note is opened again', async () => {
      holdWrites();
      await openHeldNotes();
      fireEvent.click(screen.getAllByLabelText('노트 수정')[0]);
      typeContent('note A, rewritten');

      fireEvent.click(screen.getAllByLabelText('노트 수정')[0]);

      expect(contentField()).toHaveProperty('value', 'note A, rewritten');
      expect(screen.queryByText('작성 중인 내용 버리기')).toBeNull();
    });

    it.each(['edited', 'new'])(
      'asks before another note replaces the unsaved text of an %s note',
      async (kind) => {
        holdWrites();
        await openHeldNotes();
        fireEvent.click(
          kind === 'edited'
            ? screen.getAllByLabelText('노트 수정')[0]
            : screen.getByText('메모 쓰기'),
        );
        typeContent('unsaved text');
        const editB = screen.getAllByLabelText('노트 수정')[1];

        fireEvent.click(editB);
        await pressInDiscardDialog('취소');
        expect(contentField()).toHaveProperty('value', 'unsaved text');

        fireEvent.click(editB);
        await pressInDiscardDialog('버리기');
        expect(contentField()).toHaveProperty('value', 'note B');
      },
    );

    it('keeps the other note open when the discard button is pressed twice', async () => {
      holdWrites();
      await openHeldNotes();
      fireEvent.click(screen.getAllByLabelText('노트 수정')[0]);
      typeContent('unsaved text');
      fireEvent.click(screen.getAllByLabelText('노트 수정')[1]);
      const dialog = await discardDialog();
      // The button stays on screen while the dialog fades out.
      const discard = within(dialog).getByRole('button', { name: '버리기' });
      fireEvent.click(discard);
      fireEvent.click(discard);

      await waitFor(() => expect(dialog.isConnected).toBe(false));
      expect(contentField()).toHaveProperty('value', 'note B');
    });

    it('asks before a changed page number is dropped', async () => {
      holdWrites();
      await openHeldNotes();
      fireEvent.click(screen.getAllByLabelText('노트 수정')[0]);
      fireEvent.change(screen.getByLabelText('페이지 (선택)'), {
        target: { value: '99' },
      });

      fireEvent.click(screen.getAllByLabelText('노트 수정')[1]);

      await pressInDiscardDialog('취소');
      expect(screen.getByLabelText('페이지 (선택)')).toHaveProperty(
        'value',
        '99',
      );
    });

    it('moves on without asking when nothing was typed', async () => {
      holdWrites();
      await openHeldNotes();
      fireEvent.click(screen.getAllByLabelText('노트 수정')[0]);
      fireEvent.click(screen.getAllByLabelText('노트 수정')[1]);

      expect(contentField()).toHaveProperty('value', 'note B');
      expect(screen.queryByText('작성 중인 내용 버리기')).toBeNull();
    });

    it.each(['save', 'delete'])(
      'opens the other note once the %s it was asked during succeeds',
      async (action) => {
        const writes = holdWrites();
        await openHeldNotes();
        fireEvent.click(screen.getAllByLabelText('노트 수정')[0]);
        typeContent('note A, rewritten');
        if (action === 'save') {
          fireEvent.click(screen.getByRole('button', { name: '수정' }));
        } else {
          fireEvent.click(screen.getAllByLabelText('노트 삭제')[0]);
          const confirm = await screen.findByText('삭제');
          fireEvent.click(confirm);
          await waitFor(() => expect(confirm.isConnected).toBe(false));
        }
        await waitFor(() => expect(writes).toHaveLength(1));
        fireEvent.click(screen.getAllByLabelText('노트 수정')[1]);
        const dialog = await discardDialog();

        writes[0].respond();

        await waitFor(() => expect(dialog.isConnected).toBe(false));
        expect(contentField()).toHaveProperty('value', 'note B');
      },
    );

    const reopenNotes = async () => {
      if (path === '/') {
        fireEvent.click(screen.getByLabelText('노트 창 닫기'));
        await waitFor(() => expect(screen.queryByText('note A')).toBeNull());
        fireEvent.click(await screen.findByText('메모 0개'));
      } else {
        fireEvent.click(screen.getByLabelText('내 책장으로 돌아가기'));
        await screen.findByText('메모 0개');
        act(() => window.history.back());
      }
      const dialog = (await screen.findByText('note A')).closest(
        '.MuiDialogContent-root',
      );
      if (dialog) dialog.scrollTo = vi.fn();
    };

    describe('a note reopened while its edit is saving', () => {
      const editNote = (index: number) =>
        fireEvent.click(screen.getAllByLabelText('노트 수정')[index]);
      const saveNoteA = async () => {
        const writes = holdWrites();
        await openHeldNotes();
        editNote(0);
        typeContent('note A, rewritten');
        fireEvent.click(screen.getByRole('button', { name: '수정' }));
        await waitFor(() => expect(writes).toHaveLength(1));
        await screen.findByText('저장 중…');
        return writes;
      };
      it.each([
        { via: 'cancel', ok: true },
        { via: 'cancel', ok: false },
        { via: 'another page', ok: true },
        { via: 'another page', ok: false },
      ])('shows the text being saved after $via (saved: $ok)', async (test) => {
        const writes = await saveNoteA();
        if (test.via === 'cancel') fireEvent.click(screen.getByText('취소'));
        else await reopenNotes();
        editNote(0);

        expect(contentField()).toHaveProperty('value', 'note A, rewritten');
        expect(contentField()).toHaveProperty('disabled', true);
        expect(screen.getByText('저장 중…')).toHaveProperty('disabled', true);

        writes[0].respond(test.ok ? undefined : 'Save failed');
        if (test.ok) {
          await screen.findByText('메모 쓰기');
          editNote(0);
        } else {
          await screen.findByText('Save failed');
        }
        await waitFor(() =>
          expect(contentField()).toHaveProperty('disabled', false),
        );
        expect(contentField()).toHaveProperty('value', 'note A, rewritten');
      });

      it.each([true, false])(
        'keeps its text while a draft of another note is discarded (saved: %s)',
        async (ok) => {
          const writes = await saveNoteA();
          fireEvent.click(screen.getByText('취소'));
          editNote(1);
          typeContent('note B, rewritten');
          editNote(0);
          await discardDialog();

          writes[0].respond(ok ? undefined : 'Save failed');
          await waitFor(() =>
            expect(screen.queryByText('저장 중…')).toBeNull(),
          );
          await pressInDiscardDialog('버리기');

          expect(contentField()).toHaveProperty('value', 'note A, rewritten');
          expect(contentField()).toHaveProperty('disabled', false);
        },
      );
    });

    describe('a note opened again while another write of it is pending', () => {
      const goTo = async (page: string) => {
        const close = screen.queryByLabelText('노트 창 닫기');
        if (close) fireEvent.click(close);
        // The navigation is hidden until every dialog has closed.
        const nav = within(await screen.findByRole('navigation'));
        fireEvent.click(nav.getByText(page));
      };
      const practiceEdit = () => screen.findByRole('button', { name: '수정' });
      const openPracticeEditor = async () => {
        const edit = await practiceEdit();
        await waitFor(() => expect(edit).toHaveProperty('disabled', false));
        fireEvent.click(edit);
        return screen.getByLabelText('노트 내용 수정');
      };
      const editA = () => screen.getAllByLabelText('노트 수정')[0];
      const expectEditable = (editable: boolean) =>
        waitFor(() => expect(editA()).toHaveProperty('disabled', !editable));

      it.each([true, false])(
        'waits for the spelling suggestion (saved: %s)',
        async (ok) => {
          const writes = holdWrites({
            status: 'ready',
            version: 'v1',
            suggested: 'note A, corrected',
            changes: [{ before: 'A', after: 'A, corrected' }],
          });
          await openHeldNotes();
          fireEvent.change(screen.getByLabelText('수정안'), {
            target: { value: 'note A, my correction' },
          });
          fireEvent.click(screen.getByText('수정안 저장'));
          await waitFor(() => expect(writes).toHaveLength(1));

          await reopenNotes();
          await expectEditable(false);
          fireEvent.click(editA());
          expect(screen.queryByLabelText(/^내용/)).toBeNull();
          const proposal = screen.getByLabelText('수정안');
          expect(proposal).toHaveProperty('value', 'note A, my correction');
          expect(proposal).toHaveProperty('disabled', true);

          writes[0].respond(ok ? undefined : 'Save failed');
          if (ok) {
            await screen.findByText('note A, my correction');
            await expectEditable(true);
            fireEvent.click(editA());
            expect(contentField()).toHaveProperty(
              'value',
              'note A, my correction',
            );
          } else {
            await screen.findByText('Save failed');
            await expectEditable(true);
            expect(screen.getByLabelText('수정안')).toHaveProperty(
              'value',
              'note A, my correction',
            );
          }
        },
      );

      it.each([true, false])(
        'waits for the delete (deleted: %s)',
        async (ok) => {
          const writes = holdWrites();
          await openHeldNotes();
          fireEvent.click(screen.getAllByLabelText('노트 삭제')[0]);
          const confirm = await screen.findByText('삭제');
          fireEvent.click(confirm);
          await waitFor(() => expect(confirm.isConnected).toBe(false));
          await waitFor(() => expect(writes).toHaveLength(1));

          await reopenNotes();
          await expectEditable(false);
          fireEvent.click(editA());
          expect(screen.queryByLabelText(/^내용/)).toBeNull();

          writes[0].respond(ok ? undefined : 'Delete failed');
          if (ok) {
            await waitFor(() =>
              expect(screen.queryByText('note A')).toBeNull(),
            );
          } else {
            await screen.findByText('Delete failed');
            await expectEditable(true);
          }
        },
      );

      it('keeps submitted suggestion text out of a newer suggestion', async () => {
        const proofread = {
          status: 'ready',
          version: 'v1',
          suggested: 'note A, corrected',
          changes: [{ before: 'A', after: 'A, corrected' }],
        };
        const writes = holdWrites(proofread);
        const client = await openHeldNotes();
        fireEvent.change(screen.getByLabelText('수정안'), {
          target: { value: 'note A, my correction' },
        });
        fireEvent.click(screen.getByText('수정안 저장'));
        await waitFor(() => expect(writes).toHaveLength(1));
        await reopenNotes();

        // Another device changed the note meanwhile.
        Object.assign(proofread, { version: 'v2', suggested: 'newer text' });
        await act(() => client.invalidateQueries());

        await waitFor(() =>
          expect(screen.getByLabelText('수정안')).toHaveProperty(
            'value',
            'newer text',
          ),
        );
      });

      it('keeps the practice page from editing a note deleted during its save', async () => {
        const writes = holdWrites();
        await openHeldNotes();
        fireEvent.click(editA());
        fireEvent.click(screen.getByRole('button', { name: '수정' }));
        await waitFor(() => expect(writes).toHaveLength(1));
        fireEvent.click(screen.getAllByLabelText('노트 삭제')[0]);
        fireEvent.click(await screen.findByText('삭제'));
        await waitFor(() => expect(writes).toHaveLength(2));

        await goTo('연습장');
        await screen.findByText(/note A/);
        expect(await practiceEdit()).toHaveProperty('disabled', true);
      });

      it('keeps the practice page from editing a note being deleted', async () => {
        const writes = holdWrites();
        await openHeldNotes();
        fireEvent.click(screen.getAllByLabelText('노트 삭제')[0]);
        fireEvent.click(await screen.findByText('삭제'));
        await waitFor(() => expect(writes).toHaveLength(1));

        await goTo('연습장');
        await screen.findByText(/note A/);
        expect(await practiceEdit()).toHaveProperty('disabled', true);

        writes[0].respond();
        await screen.findByText(/note B/);
        expect(await openPracticeEditor()).toHaveProperty('value', 'note B');
      });

      const savePractice = async () => {
        const writes = holdWrites();
        window.history.replaceState(null, '', '/practice');
        renderApp();
        fireEvent.change(await openPracticeEditor(), {
          target: { value: 'note A, practiced' },
        });
        fireEvent.click(screen.getByRole('button', { name: '저장' }));
        await waitFor(() => expect(writes).toHaveLength(1));
        return writes;
      };

      it.each([true, false])(
        'shows the practice text being saved (saved: %s)',
        async (ok) => {
          const writes = await savePractice();
          await goTo('책장');
          fireEvent.click(
            path === '/'
              ? await screen.findByText('메모 0개')
              : await screen.findByTitle('테스트책'),
          );
          const dialog = (await screen.findByText('note A')).closest(
            '.MuiDialogContent-root',
          );
          if (dialog) dialog.scrollTo = vi.fn();
          fireEvent.click(editA());
          expect(contentField()).toHaveProperty('value', 'note A, practiced');
          expect(contentField()).toHaveProperty('disabled', true);

          writes[0].respond(ok ? undefined : 'Save failed');
          if (ok) {
            await screen.findByText('메모 쓰기');
            fireEvent.click(editA());
          } else {
            await screen.findByText('Save failed');
          }
          await waitFor(() =>
            expect(contentField()).toHaveProperty('disabled', false),
          );
          expect(contentField()).toHaveProperty('value', 'note A, practiced');
        },
      );

      it.each([true, false])(
        'shows the text being saved on the practice page again (saved: %s)',
        async (ok) => {
          const writes = await savePractice();
          await goTo('책장');
          await screen.findByText('메모 0개');
          await goTo('연습장');
          const field = await openPracticeEditor();
          expect(field).toHaveProperty('value', 'note A, practiced');
          expect(field).toHaveProperty('disabled', true);

          writes[0].respond(ok ? undefined : 'Save failed');
          if (ok) {
            await waitFor(() => expect(field.isConnected).toBe(false));
            await screen.findByText(/note A, practiced/);
          } else {
            await screen.findByText('Save failed');
            expect(field).toHaveProperty('value', 'note A, practiced');
            expect(field).toHaveProperty('disabled', false);
          }
        },
      );

      it('retries a failed edit from the practice page with its page number', async () => {
        const writes = holdWrites();
        await openHeldNotes();
        fireEvent.click(editA());
        typeContent('note A, rewritten');
        fireEvent.change(screen.getByLabelText('페이지 (선택)'), {
          target: { value: '99' },
        });
        fireEvent.click(screen.getByRole('button', { name: '수정' }));
        await waitFor(() => expect(writes).toHaveLength(1));

        await goTo('연습장');
        const field = await openPracticeEditor();
        expect(field).toHaveProperty('value', 'note A, rewritten');
        writes[0].respond('Save failed');
        await screen.findByText('Save failed');
        fireEvent.click(screen.getByRole('button', { name: '저장' }));
        await waitFor(() => expect(writes).toHaveLength(2));
        expect(JSON.parse(String(fetchMock.mock.lastCall?.[1]?.body))).toEqual({
          content: 'note A, rewritten',
          page_number: 99,
        });
      });
    });

    it('locks only the form whose save is pending', async () => {
      const writes = holdWrites();
      await openHeldNotes();
      const fields = () => [
        screen.getByLabelText('페이지 (선택)'),
        screen.getByLabelText(/내용/),
      ];
      const expectLocked = (locked: boolean) =>
        waitFor(() => {
          for (const field of fields()) {
            expect(field).toHaveProperty('disabled', locked);
          }
        });
      const submitNew = async (content: string) => {
        fireEvent.click(screen.getByText('메모 쓰기'));
        fireEvent.change(screen.getByLabelText(/내용/), {
          target: { value: content },
        });
        fireEvent.click(screen.getByRole('button', { name: '추가' }));
        await screen.findByText('저장 중…');
      };

      await submitNew('note C');
      await expectLocked(true);

      // A failed save hands the draft back for another try.
      writes[0].respond('Save failed');
      await expectLocked(false);
      expect(fields()[1]).toHaveProperty('value', 'note C');
      fireEvent.click(screen.getByText('취소'));

      await submitNew('note D');
      await expectLocked(true);
      fireEvent.click(screen.getAllByLabelText('노트 수정')[0]);
      await pressInDiscardDialog('버리기');
      await expectLocked(false);
      expect(screen.getByText('저장 중…')).toBeDefined();
    });

    it.each(['new', 'edited'])(
      'returns focus to the note action after a slow save of an %s note',
      async (kind) => {
        const writes = holdWrites();
        await openHeldNotes();
        const isNew = kind === 'new';
        const save = async (count: number) => {
          fireEvent.click(
            isNew
              ? screen.getByText('메모 쓰기')
              : screen.getAllByLabelText('노트 수정')[1],
          );
          typeContent('slow note');
          fireEvent.click(
            screen.getByRole('button', { name: isNew ? '추가' : '수정' }),
          );
          await screen.findByText('저장 중…');
          await waitFor(() => expect(writes).toHaveLength(count));
        };

        await save(1);
        // Browsers blur the disabled submit button; jsdom keeps it focused.
        act(() => (document.activeElement as HTMLElement).blur());
        // The dialog focus trap then takes focus to its container.
        const parked =
          path === '/'
            ? document.querySelector('.MuiDialog-container')
            : document.body;
        await waitFor(() => expect(document.activeElement).toBe(parked));
        writes[0].respond();
        const add = await screen.findByText('메모 쓰기');
        expect(document.activeElement).toBe(
          isNew ? add : screen.getAllByLabelText('노트 수정')[1],
        );

        await save(2);
        const elsewhere = screen.getAllByLabelText('노트 삭제')[0];
        act(() => elsewhere.focus());
        writes[1].respond();
        await screen.findByText('메모 쓰기');
        expect(document.activeElement).toBe(elsewhere);
      },
    );

    it('drops the error of an earlier note action when another one starts', async () => {
      const writes = holdWrites();
      await openHeldNotes();
      fireEvent.click(screen.getByText('메모 쓰기'));
      fireEvent.change(screen.getByLabelText(/내용/), {
        target: { value: 'note C' },
      });
      fireEvent.click(screen.getByRole('button', { name: '추가' }));
      await waitFor(() => expect(writes).toHaveLength(1));
      writes[0].respond('Add failed');
      await screen.findByText('Add failed');
      fireEvent.click(screen.getByText('취소'));

      fireEvent.click(screen.getAllByLabelText('노트 수정')[0]);
      fireEvent.click(screen.getByRole('button', { name: '수정' }));
      await waitFor(() => expect(writes).toHaveLength(2));
      expect(screen.queryByText('Add failed')).toBeNull();
      writes[1].respond('Edit failed');
      await screen.findByText('Edit failed');
      expect(screen.queryByText('Add failed')).toBeNull();

      fireEvent.click(screen.getAllByLabelText('노트 삭제')[1]);
      fireEvent.click(await screen.findByText('삭제'));
      await waitFor(() => expect(writes).toHaveLength(3));
      expect(screen.queryByText('Edit failed')).toBeNull();
      writes[2].respond('Delete failed');
      await screen.findByText('Delete failed');
    });

    it.each([
      { deleted: 'the edited note', index: 0, formStays: false },
      { deleted: 'another note', index: 1, formStays: true },
    ])(
      'after deleting $deleted, leaves the edit form open: $formStays',
      async ({ index, formStays }) => {
        const writes = holdWrites();
        await openHeldNotes();
        fireEvent.click(screen.getAllByLabelText('노트 수정')[0]);
        fireEvent.click(screen.getAllByLabelText('노트 삭제')[index]);
        fireEvent.click(await screen.findByText('삭제'));
        await waitFor(() => expect(writes).toHaveLength(1));
        writes[0].respond();

        await waitFor(() =>
          expect(screen.getAllByLabelText('노트 삭제')).toHaveLength(1),
        );
        expect(screen.queryByLabelText(/내용/) !== null).toBe(formStays);
      },
    );

    it.each([
      { index: 0, locked: true },
      { index: 1, locked: false },
    ])(
      'locks the open form only while deleting its note (delete index $index)',
      async ({ index, locked }) => {
        const writes = holdWrites();
        await openHeldNotes();
        fireEvent.click(screen.getAllByLabelText('노트 수정')[0]);
        typeContent('unsaved draft');
        const controls = [
          screen.getByLabelText('페이지 (선택)'),
          contentField(),
          screen.getByRole('button', { name: '수정' }),
        ];

        fireEvent.click(screen.getAllByLabelText('노트 삭제')[index]);
        fireEvent.click(await screen.findByText('삭제'));
        await waitFor(() => expect(writes).toHaveLength(1));
        await waitFor(() => {
          expect(screen.getAllByLabelText('노트 수정')[index]).toHaveProperty(
            'disabled',
            true,
          );
          for (const control of controls) {
            expect(control).toHaveProperty('disabled', locked);
          }
        });

        writes[0].respond('Delete failed');
        await screen.findByText('Delete failed');
        for (const control of controls) {
          expect(control).toHaveProperty('disabled', false);
        }
        expect(contentField()).toHaveProperty('value', 'unsaved draft');
      },
    );

    it('blocks editing only the note whose delete is pending', async () => {
      const writes = holdWrites();
      await openHeldNotes();
      fireEvent.click(screen.getAllByLabelText('노트 삭제')[0]);
      fireEvent.click(await screen.findByText('삭제'));
      await waitFor(() => expect(writes).toHaveLength(1));

      const [editA, editB] = screen.getAllByLabelText('노트 수정');
      await waitFor(() => expect(editA).toHaveProperty('disabled', true));
      fireEvent.click(editB);
      expect(screen.getByLabelText(/내용/)).toHaveProperty('value', 'note B');

      writes[0].respond();
      await waitFor(() => expect(screen.queryByText('note A')).toBeNull());
      expect(screen.getByLabelText(/내용/)).toHaveProperty('value', 'note B');
    });

    it('sends one DELETE when the confirm button is pressed twice', async () => {
      const writes = holdWrites();
      await openHeldNotes();
      fireEvent.click(screen.getAllByLabelText('노트 삭제')[0]);
      const confirm = await screen.findByText('삭제');
      fireEvent.click(confirm);
      await waitFor(() => expect(writes).toHaveLength(1));
      fireEvent.click(confirm);
      writes[0].respond();

      await waitFor(() => expect(screen.queryByText('note A')).toBeNull());
      expect(writes.map(({ request }) => request)).toEqual([
        'DELETE /api/notes/7',
      ]);
    });
  });

  it.each([
    { result: 'a saved', ok: true, pressed: 'true' },
    { result: 'a failed', ok: false, pressed: 'false' },
  ])(
    'shows $result shelf status change on the cached detail page',
    async ({ ok, pressed }) => {
      let respond: (response: Response) => void = () => {};
      fetchMock.mockImplementation((url: string, init?: RequestInit) => {
        if (init?.method === 'PATCH') {
          return new Promise<Response>((resolve) => {
            respond = resolve;
          });
        }
        return Promise.resolve(
          url === '/api/me'
            ? Response.json({ isAdmin: false })
            : Response.json({ items: [createBook()] }),
        );
      });
      const client = createTestQueryClient();
      client.setQueryData(['book', 1], { book: createBook(), notes: [] });
      renderApp(client, vi.fn());

      fireEvent.click(await screen.findByRole('button', { name: '완독' }));
      const cachedStatus = () =>
        client.getQueryData<{ book: BookItem }>(['book', 1])?.book.readStatus;
      await waitFor(() => expect(cachedStatus()).toBe('finished'));

      respond(
        Response.json(ok ? { success: true } : {}, { status: ok ? 200 : 500 }),
      );
      await waitFor(() =>
        expect(screen.getByRole('button', { name: '완독' })).toHaveProperty(
          'disabled',
          false,
        ),
      );
      expect(cachedStatus()).toBe(ok ? 'finished' : 'unread');

      // Keep the detail GET pending so the page renders the cached entry.
      fetchMock.mockImplementation(() => new Promise<Response>(() => {}));
      fireEvent.click(screen.getAllByTitle('테스트책')[0]);
      await screen.findByRole('heading', { name: '책 상세' });
      expect(
        screen
          .getByRole('button', { name: '완독' })
          .getAttribute('aria-pressed'),
      ).toBe(pressed);
    },
  );

  it('still refetches a detail that was out of date before a shelf status change', async () => {
    const client = createTestQueryClient();
    client.setQueryData(['book', 1], { book: createBook(), notes: [] });
    await client.invalidateQueries({ queryKey: ['book', 1] });
    renderApp(client, vi.fn());

    fireEvent.click(await screen.findByRole('button', { name: '완독' }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]: unknown[]) =>
          String(url).endsWith('read-status'),
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '완독' })).toHaveProperty(
        'disabled',
        false,
      ),
    );
    expect(client.getQueryState(['book', 1])?.isInvalidated).toBe(true);
  });

  describe('detail opened while a shelf status change is pending', () => {
    // The cached detail is older than the note the server already holds.
    const openDetailDuringChange = async () => {
      let stored: BookItem['readStatus'] = 'unread';
      let detailGets = 0;
      const answers: ((ok?: boolean) => void)[] = [];
      fetchMock.mockImplementation((url: string, init?: RequestInit) => {
        if (init?.method === 'PATCH') {
          const { readStatus } = JSON.parse(String(init.body));
          return new Promise<Response>((resolve) => {
            answers.push((ok = true) => {
              if (ok) stored = readStatus;
              resolve(Response.json({}, { status: ok ? 200 : 500 }));
            });
          });
        }
        if (url === '/api/books/1') {
          detailGets += 1;
          return Promise.resolve(
            Response.json({
              book: createBook({ readStatus: stored }),
              notes: [{ id: 7, pageNumber: null, content: 'saved note' }],
            }),
          );
        }
        return Promise.resolve(
          url === '/api/me'
            ? Response.json({ isAdmin: false })
            : Response.json({ items: [createBook({ readStatus: stored })] }),
        );
      });
      const client = createTestQueryClient();
      client.setQueryData(['book', 1], { book: createBook(), notes: [] });
      await client.invalidateQueries({ queryKey: ['book', 1] });
      renderApp(client, vi.fn());

      fireEvent.click(await screen.findByRole('button', { name: '완독' }));
      await waitFor(() => expect(answers).toHaveLength(1));
      fireEvent.click(screen.getAllByTitle('테스트책')[0]);
      await screen.findByRole('heading', { name: '책 상세' });
      const cached = () => [
        client.getQueryData<{ book: BookItem }>(['book', 1])?.book.readStatus,
        client.getQueryData<{ items: BookItem[] }>(['books'])?.items[0]
          .readStatus,
      ];
      return { answers, cached, detailGets: () => detailGets };
    };

    const abandonOnDetail = async (answers: unknown[]) => {
      fireEvent.click(screen.getByRole('button', { name: '중단' }));
      await waitFor(() => expect(answers).toHaveLength(2));
    };
    const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

    const isPressed = (name: string) =>
      screen.getByRole('button', { name }).getAttribute('aria-pressed');

    it('shows the saved note once the change settles', async () => {
      const { answers } = await openDetailDuringChange();
      expect(isPressed('완독')).toBe('true');

      answers[0]();
      expect(await screen.findByText('saved note')).toBeDefined();
      expect(isPressed('완독')).toBe('true');
    });

    it('waits for a second change made on the detail page', async () => {
      const { answers, detailGets } = await openDetailDuringChange();
      fireEvent.click(screen.getByRole('button', { name: '중단' }));
      await waitFor(() => expect(answers).toHaveLength(2));

      answers[0]();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(detailGets()).toBe(0);
      expect(isPressed('중단')).toBe('true');

      answers[1]();
      expect(await screen.findByText('saved note')).toBeDefined();
      expect(isPressed('중단')).toBe('true');
    });

    it('keeps a later pending choice when the earlier change fails', async () => {
      const { answers, cached } = await openDetailDuringChange();
      await abandonOnDetail(answers);

      answers[0](false);
      await settle();
      expect(cached()).toEqual(['abandoned', 'abandoned']);
      expect(isPressed('중단')).toBe('true');

      answers[1]();
      expect(await screen.findByText('saved note')).toBeDefined();
      expect(cached()).toEqual(['abandoned', 'abandoned']);
    });

    it.each([{ order: [0, 1] }, { order: [1, 0] }])(
      'returns to the first status when both changes fail (order: $order)',
      async ({ order }) => {
        const { answers, cached } = await openDetailDuringChange();
        await abandonOnDetail(answers);
        // Without an answer to the refetch, only the rollback sets the status.
        const respond = fetchMock.getMockImplementation();
        fetchMock.mockImplementation((url: string, init?: RequestInit) =>
          init?.method === 'PATCH'
            ? respond?.(url, init)
            : new Promise<Response>(() => {}),
        );

        for (const index of order) {
          answers[index](false);
          await settle();
        }
        expect(cached()).toEqual(['unread', 'unread']);
      },
    );

    it('keeps a later saved choice when the earlier change fails last', async () => {
      const { answers, cached } = await openDetailDuringChange();
      await abandonOnDetail(answers);
      fetchMock.mockImplementation(() => new Promise<Response>(() => {}));

      answers[1]();
      await settle();
      answers[0](false);
      await settle();
      expect(cached()).toEqual(['abandoned', 'abandoned']);
    });
  });

  describe('shelf list during a status change', () => {
    // Holds every PATCH, and the list GETs named in `heldListGets`.
    const openShelf = async (heldListGets: number[] = []) => {
      const books = [
        createBook(),
        createBook({ id: 'charge-2', dbId: 2, title: '다른책' }),
      ];
      const changes: ((ok: boolean) => void)[] = [];
      const releaseListGets: (() => void)[] = [];
      let listGets = 0;
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        const id = Number(url.match(/\/api\/books\/(\d+)/)?.[1]);
        const book = books.find(({ dbId }) => dbId === id);
        if (book && init?.method === 'PATCH') {
          const { readStatus } = JSON.parse(String(init.body));
          return new Promise<Response>((resolve) => {
            changes.push((ok) => {
              if (ok) book.readStatus = readStatus;
              resolve(Response.json({}, { status: ok ? 200 : 500 }));
            });
          });
        }
        if (book && init?.method === 'POST') {
          book.noteCount += 1;
          return Response.json({ note: {} });
        }
        if (book) return Response.json({ book, notes: [] });
        if (url === '/api/me') return Response.json({ isAdmin: false });
        listGets += 1;
        const answer = Response.json({ items: books });
        return heldListGets.includes(listGets)
          ? new Promise<Response>((resolve) => {
              releaseListGets.push(() => resolve(answer));
            })
          : answer;
      });
      renderApp(undefined, vi.fn());
      await screen.findAllByTitle('테스트책');
      return { changes, releaseListGets, listGets: () => listGets };
    };

    // Card order on the shelf: 테스트책, 다른책.
    const finishButton = (card: number) =>
      screen.getAllByRole('button', { name: '완독' })[card];
    const isFinished = (card: number) =>
      finishButton(card).getAttribute('aria-pressed') === 'true';

    const saveNote = async () => {
      fireEvent.click(screen.getAllByText('메모 0개')[0]);
      fireEvent.click(await screen.findByText('메모 쓰기'));
      fireEvent.change(screen.getByLabelText(/내용/), {
        target: { value: 'note' },
      });
      fireEvent.click(screen.getByRole('button', { name: '추가' }));
      await screen.findByText('메모 쓰기');
      fireEvent.click(screen.getByLabelText('노트 창 닫기'));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    };

    it.each([{ ok: true }, { ok: false }])(
      'sends no list GET for the change alone (saved: $ok)',
      async ({ ok }) => {
        const { changes, listGets } = await openShelf();
        fireEvent.click(finishButton(0));
        await waitFor(() => expect(changes).toHaveLength(1));

        changes[0](ok);
        await waitFor(() =>
          expect(finishButton(0)).toHaveProperty('disabled', false),
        );
        expect(isFinished(0)).toBe(ok);
        expect(listGets()).toBe(1);
      },
    );

    it.each([{ ok: true }, { ok: false }])(
      'shows the note count whose refetch the change canceled (saved: $ok)',
      async ({ ok }) => {
        const { changes, listGets } = await openShelf([2]);
        await saveNote();
        const before = listGets();
        fireEvent.click(finishButton(0));
        await waitFor(() => expect(changes).toHaveLength(1));
        expect(screen.queryByText('메모 1개')).toBeNull();

        changes[0](ok);
        expect(await screen.findByText('메모 1개')).toBeDefined();
        expect(isFinished(0)).toBe(ok);
        expect(listGets()).toBe(before + 1);
      },
    );

    it.each([{ ok: true }, { ok: false }])(
      'keeps a note saved during the change (saved: $ok)',
      async ({ ok }) => {
        const { changes } = await openShelf();
        fireEvent.click(finishButton(0));
        await waitFor(() => expect(changes).toHaveLength(1));
        await saveNote();
        await screen.findByText('메모 1개');

        changes[0](ok);
        await waitFor(() =>
          expect(finishButton(0)).toHaveProperty('disabled', false),
        );
        await waitFor(() => expect(isFinished(0)).toBe(ok));
        expect(screen.getByText('메모 1개')).toBeDefined();
      },
    );

    it('ignores a list GET still running when the shelf was left', async () => {
      const { changes, releaseListGets } = await openShelf([2]);
      fireEvent.click(finishButton(0));
      await waitFor(() => expect(changes).toHaveLength(1));
      await saveNote();
      const nav = within(screen.getByRole('navigation'));
      fireEvent.click(nav.getByText('찾기'));
      await waitFor(() => expect(screen.queryByTitle('테스트책')).toBeNull());

      changes[0](true);
      await new Promise((resolve) => setTimeout(resolve, 50));
      for (const release of releaseListGets) release();
      await new Promise((resolve) => setTimeout(resolve, 50));
      fireEvent.click(within(screen.getByRole('navigation')).getByText('책장'));

      expect(await screen.findByText('메모 1개')).toBeDefined();
      expect(isFinished(0)).toBe(true);
    });

    it.each([{ ok: true }, { ok: false }])(
      'keeps the pending status of another book (saved: $ok)',
      async ({ ok }) => {
        const { changes, listGets } = await openShelf();
        fireEvent.click(finishButton(0));
        await waitFor(() => expect(changes).toHaveLength(1));
        fireEvent.click(screen.getByTitle('다른책'));
        await screen.findByRole('heading', { name: '책 상세' });
        fireEvent.click(await screen.findByRole('button', { name: '완독' }));
        await waitFor(() => expect(changes).toHaveLength(2));
        fireEvent.click(screen.getByLabelText('내 책장으로 돌아가기'));
        await screen.findAllByTitle('테스트책');
        expect([isFinished(0), isFinished(1)]).toEqual([true, true]);

        changes[0](ok);
        await waitFor(() => expect(isFinished(0)).toBe(ok));
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(isFinished(1)).toBe(true);
        expect(listGets()).toBe(1);

        changes[1](true);
        await waitFor(() => expect(listGets()).toBe(2));
        expect([isFinished(0), isFinished(1)]).toEqual([ok, true]);
      },
    );
  });

  it('navigates between counted lists and focuses each destination heading', async () => {
    window.history.replaceState(null, '', '/planned');
    fetchMock.mockImplementation(async () => Response.json({ items: [] }));
    renderApp();
    for (const [current, next, path] of [
      ['빌릴 책 0', '희망도서 신청 0', '/requests'],
      ['희망도서 신청 0', '빌릴 책 0', '/planned'],
    ]) {
      const group = within(
        screen.getByRole('group', { name: '대출 예정 메뉴' }),
      );
      await group.findByRole('link', { name: current, current: 'page' });
      const link = await group.findByRole('link', { name: next });
      link.focus();
      fireEvent.click(link);
      expect(window.location.pathname).toBe(path);
      expect(document.activeElement).toBe(
        screen.getByRole('heading', { level: 1 }),
      );
    }
  });

  it.each([{ from: '검색' }, { from: '신작' }])(
    'lists a planned loan added from $from without waiting for the cache to expire',
    async ({ from }) => {
      vi.stubGlobal(
        'IntersectionObserver',
        class {
          observe() {}
          disconnect() {}
        },
      );
      const catalogBook = {
        library: 'knue',
        id: 100,
        title: '추가한 책',
        author: '저자',
        isbn: null,
        branchVolumes: [],
      };
      const planned: unknown[] = [];
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        if (url === '/api/planned-loans') {
          if (init?.method === 'POST') {
            expect(JSON.parse(String(init.body))).toMatchObject({
              library: 'knue',
              catalogId: '100',
            });
            planned.push({
              ...catalogBook,
              id: 1,
              library: 'knue',
              catalogId: '100',
              source: 'search',
              availability: null,
              createdAt: '2026-12-01T00:00:00.000Z',
            });
            return Response.json({ item: planned[0] }, { status: 201 });
          }
          return Response.json({ items: planned });
        }
        return Response.json({ items: [catalogBook], meta: { totalCount: 1 } });
      });

      try {
        window.history.replaceState(null, '', '/planned');
        const client = renderApp();
        await waitFor(() =>
          expect(client.getQueryState(['planned-loans'])?.status).toBe(
            'success',
          ),
        );

        const nav = within(screen.getByRole('navigation'));
        fireEvent.click(nav.getByText('찾기'));
        expect(document.activeElement).toBe(
          screen.getByRole('textbox', { name: '도서 검색' }),
        );
        if (from === '신작') {
          fireEvent.click(screen.getByRole('link', { name: '새로 들어온 책' }));
        }
        if (from === '검색') {
          fireEvent.change(screen.getByRole('textbox'), {
            target: { value: 'book' },
          });
          fireEvent.submit(
            screen.getByRole('textbox').closest('form') as HTMLFormElement,
          );
        }
        fireEvent.click(
          await screen.findByRole('button', {
            name: '추가한 책 대출 예정에 담기',
          }),
        );
        await screen.findByText('대출 예정에 추가했어요.');

        fireEvent.click(
          within(screen.getByRole('navigation')).getByText('대출 예정'),
        );
        expect(await screen.findByText('추가한 책')).toBeDefined();
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it('lists every loan once by due date on desktop and links finished spines', async () => {
    vi.mocked(window.matchMedia).mockRestore();
    mockBooks([
      createBook(),
      createBook({
        title: '먼저',
        dbId: 2,
        daysLeft: -2,
        dueStatus: 'overdue',
      }),
      createBook({
        title: '다 읽은 책 제목',
        dbId: 3,
        loanState: 'returned',
        readStatus: 'finished',
      }),
    ]);
    renderApp();
    await screen.findByTitle('먼저');
    expect(
      screen.getByRole('link', {
        name: /먼저.*2일 연체.*반납 기한 2월 10일.*직접 반납/,
      }),
    ).toBeDefined();
    expect(
      screen
        .getAllByRole('link', { name: /상세 보기/ })
        .map((link) => link.getAttribute('href')),
    ).toEqual(['/books/2', '/books/1', '/books/3']);
    expect(screen.queryByText('메모 0개')).toBeNull();
  });

  it('announces the visible shelf count as the search changes', async () => {
    mockBooks([
      createBook(),
      createBook({
        dbId: 2,
        title: '완독',
        loanState: 'returned',
        readStatus: 'finished',
      }),
    ]);
    renderApp();
    await screen.findByTitle('테스트책');
    fireEvent.click(screen.getByRole('button', { name: '책장 검색' }));
    const status = screen.getByRole('status');
    const input = screen.getByRole('textbox', { name: '검색' });
    fireEvent.change(input, { target: { value: '완독' } });
    expect(status.textContent).toBe('책장 검색 결과 1권');
    fireEvent.change(input, { target: { value: '없는 제목' } });
    expect(status.textContent).toBe('책장 검색 결과 0권');
  });

  it('announces a finished book that is still on loan once', async () => {
    mockBooks([
      createBook({ title: '겹친 책', readStatus: 'finished' }),
      createBook({
        dbId: 2,
        title: '겹친 책 반납',
        loanState: 'returned',
        readStatus: 'finished',
      }),
      createBook({ dbId: 3, title: '겹친 책 등록', source: 'manual' }),
      createBook({ dbId: 4, title: '다른 책' }),
    ]);
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: '책장 검색' }));
    const input = screen.getByRole('textbox', { name: '검색' });
    fireEvent.change(input, { target: { value: '겹친 책' } });
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe('책장 검색 결과 3권'),
    );
    screen.getByRole('button', { name: '빌린 책 1권' });
  });

  it('distinguishes a filtered shelf from an empty one', async () => {
    const book = createBook({
      loanState: 'returned',
      dischargeDate: '2025-02-03',
    });
    mockBooks([book]);
    renderApp();

    await screen.findByText('현재 조건에 맞는 책이 없어요.');
    expect(screen.queryByText(/책장이 비어 있어요/)).toBeNull();

    fireEvent.click(screen.getByText('빌린 책 0권'));
    fireEvent.click(await screen.findByText('전체'));
    expect(await screen.findByTitle(book.title)).toBeDefined();
    expect(screen.queryByText('현재 조건에 맞는 책이 없어요.')).toBeNull();
  });

  describe.each([
    ['/', '책장이 비어 있어요. 새로 대출된 책이 여기에 나타납니다.'],
    ['/new-books', '해당 기간에 신착 도서가 없습니다.'],
    ['/planned', '대출 예정인 책이 없습니다.'],
    ['/requests', '신청한 책이 없습니다.'],
  ])('list at %s', (path, emptyMessage) => {
    function openList(status: number) {
      window.history.replaceState(null, '', path);
      fetchMock.mockImplementation(async (url: string) => {
        if (url === '/api/me') return Response.json({ isAdmin: false });
        if (status !== 200)
          return Response.json({ error: 'offline' }, { status });
        return Response.json({
          items: [],
          meta: { totalCount: 0, hasMore: false },
        });
      });
      renderApp();
    }

    it('shows the error without claiming the list is empty', async () => {
      openList(500);
      await screen.findByRole('alert');
      expect(screen.queryByText(emptyMessage)).toBeNull();
    });

    it('shows the empty message after a successful empty response', async () => {
      openList(200);
      await screen.findByText(emptyMessage);
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });

  it.each([0, 1])(
    'keeps the add form available when shelf notes fail to load (count %i)',
    async (noteCount) => {
      fetchMock.mockImplementation(async (url: string) => {
        if (url === '/api/me') return Response.json({ isAdmin: false });
        if (url === '/api/books/1/notes') {
          return Response.json({ error: 'Load failed' }, { status: 500 });
        }
        return Response.json({ items: [createBook({ noteCount })] });
      });
      renderApp();
      fireEvent.click(await screen.findByText(`메모 ${noteCount}개`));

      expect(
        screen.getByRole('progressbar', { name: '불러오는 중' }),
      ).toBeDefined();
      expect(screen.getByText('메모 쓰기')).toBeDefined();
      expect(screen.queryByText('아직 작성된 노트가 없습니다.')).toBeNull();

      expect(await screen.findByText('Load failed')).toBeDefined();
      expect(screen.queryByRole('progressbar')).toBeNull();
      expect(screen.getByText('메모 쓰기')).toBeDefined();
      expect(screen.queryByText('아직 작성된 노트가 없습니다.')).toBeNull();
    },
  );

  it('carries the library, period and draft into the arrivals filter', async () => {
    window.history.replaceState(null, '', '/search?library=sejong');
    fetchMock.mockImplementation(async () =>
      Response.json({ items: [], meta: { totalCount: 0, hasMore: false } }),
    );
    renderApp();
    fireEvent.mouseDown(screen.getByRole('combobox', { name: '기간' }));
    fireEvent.click(await screen.findByRole('option', { name: '최근 90일' }));
    fireEvent.change(screen.getByRole('textbox', { name: '도서 검색' }), {
      target: { value: '소설' },
    });
    fireEvent.click(screen.getByRole('link', { name: '새로 들어온 책' }));

    await screen.findByText(/입력하면 불러온 신착 도서에서 찾아요/);
    expect(
      screen.getByRole('button', { name: '국립세종도서관', pressed: true }),
    ).toBeDefined();
    expect(screen.getByRole('combobox', { name: '기간' }).textContent).toBe(
      '최근 90일',
    );
    expect(screen.getByRole('textbox', { name: '도서 검색' })).toHaveProperty(
      'value',
      '소설',
    );

    fireEvent.change(screen.getByRole('textbox', { name: '도서 검색' }), {
      target: { value: '' },
    });
    cleanup();
    renderApp();
    await screen.findByText(/입력하면 불러온 신착 도서에서 찾아요/);
    expect(screen.getByRole('textbox', { name: '도서 검색' })).toHaveProperty(
      'value',
      '',
    );
    expect(screen.getByRole('combobox', { name: '기간' }).textContent).toBe(
      '최근 30일',
    );
  });

  it('keeps navigation and a way back to the shelf on unmatched URLs', async () => {
    window.history.replaceState(null, '', '/settings');
    renderApp();
    expect(screen.getByRole('navigation')).toBeDefined();
    expect(
      screen.getByRole('heading', { name: '페이지를 찾을 수 없습니다' }),
    ).toBeDefined();
    expect(document.title).toBe('페이지를 찾을 수 없습니다 · BookFlow');
    fireEvent.click(screen.getByRole('link', { name: '책장으로 돌아가기' }));
    await screen.findByRole('heading', { name: '책장' });
    expect(window.location.pathname).toBe('/');
  });

  it('renders without crashing', () => {
    renderApp();

    expect(screen.getByRole('heading', { name: '책장' })).toBeDefined();
    expect(document.title).toBe('책장 · BookFlow');
  });

  it.each([true, false])(
    'allows a personal refresh after verifying identity (isAdmin: %s)',
    async (isAdmin) => {
      let resolveIdentity: (response: Response) => void = () => {};
      const identity = new Promise<Response>((resolve) => {
        resolveIdentity = resolve;
      });
      mockBooks([createBook()], identity);
      renderApp();

      await screen.findByTitle('테스트책');
      expect(screen.queryByRole('button', { name: '갱신' })).toBeNull();

      resolveIdentity(Response.json({ isAdmin }));
      const button = await screen.findByRole('button', { name: '갱신' });
      expect(screen.queryByTestId('RefreshIcon')).toBeNull();
      expect(
        screen.getAllByRole('button', { name: '직접 등록' }).length,
      ).toBeGreaterThan(0);

      fireEvent.click(button);
      await screen.findByText(
        '갱신을 요청했어요. 설정에서 동기화가 끝났는지 확인한 뒤 책장을 새로고침해 주세요.',
      );
      expect(fetchMock).toHaveBeenCalledWith('/trigger', {
        method: 'POST',
        headers: { Accept: 'application/json' },
      });
    },
  );

  it('hides manual refresh on identity error and keeps manual registration', async () => {
    mockBooks(
      [createBook()],
      Response.json({ error: 'Unauthorized' }, { status: 401 }),
    );
    renderApp();
    await screen.findByRole('button', { name: '권한 다시 확인' });
    expect(screen.queryByRole('button', { name: '갱신' })).toBeNull();
    expect(
      screen.getAllByRole('button', { name: '직접 등록' }).length,
    ).toBeGreaterThan(0);
  });

  it('hides refresh while rechecking a cached admin identity for a member', async () => {
    let resolveIdentity: (response: Response) => void = () => {};
    const identity = new Promise<Response>((resolve) => {
      resolveIdentity = resolve;
    });
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(['me'], { isAdmin: true });
    mockBooks([createBook()], identity);
    renderApp(queryClient);

    await waitFor(() =>
      expect(queryClient.getQueryState(['me'])?.fetchStatus).toBe('fetching'),
    );
    expect(screen.queryByRole('button', { name: '갱신' })).toBeNull();

    resolveIdentity(Response.json({ isAdmin: false }));
    await waitFor(() =>
      expect(queryClient.getQueryData(['me'])).toEqual({ isAdmin: false }),
    );
    expect(await screen.findByRole('button', { name: '갱신' })).toBeDefined();
  });

  it('lets an admin recover from a failed identity lookup', async () => {
    const books = [createBook()];
    mockBooks(books, Response.json({ error: 'Unavailable' }, { status: 503 }));
    renderApp();

    const retryButton = await screen.findByRole('button', {
      name: '권한 다시 확인',
    });
    expect(screen.queryByRole('button', { name: '갱신' })).toBeNull();

    mockBooks(books, Response.json({ isAdmin: true }));
    fireEvent.click(retryButton);

    expect(await screen.findByRole('button', { name: '갱신' })).toBeDefined();
    expect(screen.queryByRole('button', { name: '권한 다시 확인' })).toBeNull();
  });

  it('links both libraries without reusing a React key for the same upstream charge', async () => {
    const errors = vi.spyOn(console, 'error');
    mockBooks([createBook(), createBook({ dbId: 2, library: 'sejong' })]);
    renderApp();
    const covers = await screen.findAllByTitle('테스트책');
    expect(covers.map((link) => link.getAttribute('href'))).toEqual([
      '/books/2',
      '/books/1',
    ]);
    expect(screen.getByText('직접 반납')).toBeDefined();
    expect(
      screen
        .getByRole('link', { name: /5일 남음.*2월 10일까지.*직접 반납/ })
        .getAttribute('href'),
    ).toBe('/books/2');
    expect(
      screen
        .getByRole('link', { name: /5일 남음.*2월 10일까지$/ })
        .getAttribute('href'),
    ).toBe('/books/1');
    expect(errors.mock.calls.flat().join(' ')).not.toContain('same key');
    errors.mockRestore();
  });

  it.each([
    ['knue', '한국교원대학교 도서관'],
    ['sejong', '국립세종도서관'],
  ] as const)(
    'shows the %s library and repeat ordinal on detail',
    async (library, name) => {
      const book = createBook({ library, loanOrdinal: 3, renewCount: 1 });
      fetchMock.mockImplementation(async (url: string) =>
        Response.json(
          url === '/api/books/1' ? { book, notes: [] } : { items: [book] },
        ),
      );
      renderApp();
      fireEvent.click(await screen.findByTitle(book.title));
      expect(
        await screen.findByText(`${name} · 연장 1회 · 3번째 대여`),
      ).toBeDefined();
    },
  );

  it('shows a manual book with its registration date and no due countdown', async () => {
    mockBooks([
      createBook({
        source: 'manual',
        chargeDate: '2025-02-01',
        dueDate: '2025-02-01',
        daysLeft: 0,
      }),
    ]);
    renderApp();

    const date = await screen.findByText('2025-02-01');
    expect(date.parentElement?.textContent).toBe('등록 2025-02-01');
    expect(screen.queryByText('한국교원대학교 도서관')).toBeNull();
    expect(screen.getByText('직접 등록')).toBeDefined();
    expect(screen.queryByText(/^반납 /)).toBeNull();
    expect(screen.queryByText('오늘까지')).toBeNull();
  });

  it('does not render N번째 대여 when loanOrdinal is 1', async () => {
    window.history.replaceState(null, '', '/books/1');
    mockNotes([]);
    renderApp();
    await screen.findByText(/한국교원대학교 도서관/);
    expect(screen.queryByText(/1번째 대여/)).toBeNull();
  });

  const finishBtn = () =>
    screen.getByRole('button', { name: '완독' }) as HTMLButtonElement;

  it('flips read status optimistically without refetching the list', async () => {
    let booksGetCount = 0;
    let resolvePatch: (value: Response) => void = () => {};
    const patchGate = new Promise<Response>((resolve) => {
      resolvePatch = resolve;
    });

    fetchMock.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        const method = init?.method ?? 'GET';

        if (url.includes('/read-status') && method === 'PATCH') {
          return patchGate;
        }
        if (url.includes('/api/books')) {
          booksGetCount += 1;
          // A refetch returns the server's stored value (still 'unread'),
          // so any stray refetch would flip the button back to unpressed.
          return new Response(JSON.stringify({ items: [createBook()] }), {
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

    const onError = vi.fn();
    renderApp(undefined, onError);

    await screen.findByRole('button', { name: '완독' });
    expect(finishBtn().getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(finishBtn());

    // Optimistic: flips and disables the control before the PATCH resolves.
    await waitFor(() => {
      expect(finishBtn().getAttribute('aria-pressed')).toBe('true');
      expect(finishBtn().disabled).toBe(true);
    });
    expect(booksGetCount).toBe(1);

    // Resolve the slow PATCH and wait for the mutation lifecycle to settle
    // (the control re-enables). A re-added onSettled refetch would have fired
    // by now, bumping the GET count and reverting the optimistic value.
    resolvePatch(
      new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    await waitFor(() => expect(finishBtn().disabled).toBe(false));

    expect(booksGetCount).toBe(1);
    expect(finishBtn().getAttribute('aria-pressed')).toBe('true');
  });

  it('rolls back the optimistic read status when the PATCH fails', async () => {
    let failPatch: (value: Response) => void = () => {};
    const patchGate = new Promise<Response>((resolve) => {
      failPatch = resolve;
    });

    fetchMock.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        const method = init?.method ?? 'GET';

        if (url.includes('/read-status') && method === 'PATCH') {
          return patchGate;
        }
        if (url.includes('/api/books')) {
          return new Response(JSON.stringify({ items: [createBook()] }), {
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

    const onError = vi.fn();
    renderApp(undefined, onError);

    await screen.findByRole('button', { name: '완독' });
    expect(finishBtn().getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(finishBtn());

    // Optimistic flip is observed first.
    await waitFor(() =>
      expect(finishBtn().getAttribute('aria-pressed')).toBe('true'),
    );

    // PATCH fails → rollback to the original value + error notification.
    failPatch(
      new Response(JSON.stringify({ error: 'fail' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await waitFor(() =>
      expect(finishBtn().getAttribute('aria-pressed')).toBe('false'),
    );
    expect(onError).toHaveBeenCalledOnce();
  });
});
