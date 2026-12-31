import { ThemeProvider } from '@mui/material';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { BrowserRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, vi } from 'vitest';
import App from './App';
import { type BookItem, getBooks } from './api';
import { ReadStatusButtonGroup } from './components/ReadStatusButtonGroup';
import { useReadStatusMutation } from './hooks/useReadStatusMutation';
import theme from './theme';

export const createTestQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });

export const createBook = (overrides: Partial<BookItem> = {}): BookItem => ({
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

export const renderApp = (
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

export let fetchMock: ReturnType<typeof vi.spyOn>;

export function mockBooks(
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

export function setupAppTests() {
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
}

export function mockNotes(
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
