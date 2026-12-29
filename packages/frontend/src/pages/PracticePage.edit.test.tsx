import { ThemeProvider } from '@mui/material';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { refreshQuery } from '../refreshQuery';
import theme from '../theme';
import PracticePage from './PracticePage';

const note = {
  id: 5,
  bookId: 1,
  pageNumber: 12,
  content: '오탈자가 있는 문장이다.',
  createdAt: '2026-06-01T00:00:00Z',
  updatedAt: '2026-06-01T00:00:00Z',
};

const book = {
  id: 1,
  title: '테스트책',
  author: '테스터',
  publisher: '출판사',
};

function urlOf(input: RequestInfo | URL): string {
  return typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.toString()
      : input.url;
}

function renderPractice() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const { unmount } = render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider theme={theme}>
        <MemoryRouter initialEntries={['/practice']}>
          <PracticePage />
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return { queryClient, unmount };
}

describe('PracticePage note editing', () => {
  let putBody: unknown;

  beforeEach(() => {
    putBody = undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = urlOf(input);
        if (url.startsWith('/api/practice/today')) {
          return new Response(JSON.stringify({ note, book }), { status: 200 });
        }
        if (url === '/api/notes/5' && init?.method === 'PUT') {
          putBody = JSON.parse(String(init.body));
          return new Response(
            JSON.stringify({
              note: { ...note, content: '오탈자가 없는 문장이다.' },
            }),
            { status: 200 },
          );
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function openEditor() {
    const editBtn = (await screen.findByRole('button', {
      name: '수정',
    })) as HTMLButtonElement;
    await waitFor(() => {
      expect(editBtn.disabled).toBe(false);
    });
    fireEvent.click(editBtn);
  }

  it('edits the note content and saves via PUT /api/notes/:id', async () => {
    renderPractice();

    await openEditor();

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(textarea.value).toBe('오탈자가 있는 문장이다.');

    fireEvent.change(textarea, {
      target: { value: '오탈자가 없는 문장이다.' },
    });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => {
      expect(putBody).toEqual({ content: '오탈자가 없는 문장이다.' });
    });
    // editor closes and the sheet shows the corrected content
    await waitFor(() => {
      expect(screen.queryByRole('textbox')).toBeNull();
    });
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: '수정' }),
    );
    expect(
      screen.getAllByText(/오탈자가 없는 문장이다\./).length,
    ).toBeGreaterThan(0);
  });

  it('cancel discards the draft without saving', async () => {
    renderPractice();

    await openEditor();
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '바뀐 내용' } });
    fireEvent.click(screen.getByRole('button', { name: '취소' }));

    expect(screen.queryByRole('textbox')).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: '수정' }),
    );
    expect(putBody).toBeUndefined();
    expect(
      screen.getAllByText(/오탈자가 있는 문장이다\./).length,
    ).toBeGreaterThan(0);
  });

  it('shows error and keeps editor open when PUT fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = urlOf(input);
        if (url.startsWith('/api/practice/today')) {
          return new Response(JSON.stringify({ note, book }), { status: 200 });
        }
        if (url === '/api/notes/5' && init?.method === 'PUT') {
          return new Response(JSON.stringify({ error: '서버 오류' }), {
            status: 500,
          });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    renderPractice();
    await openEditor();
    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe('서버 오류');
    });
    expect(screen.queryByRole('textbox')).not.toBeNull();
    expect(
      (screen.getByRole('button', { name: '저장' }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  it('takes no text while a save is pending, and takes it again when the save fails', async () => {
    renderPractice();
    await openEditor();
    const field = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(field, { target: { value: '고친 문장' } });

    let answerSave: (response: Response) => void = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            answerSave = resolve;
          }),
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    // The editor closes on success, so text typed now would be lost.
    expect(field.disabled).toBe(true);
    field.blur();
    await waitFor(() => expect(fetch).toHaveBeenCalled());

    answerSave(Response.json({ error: '서버 오류' }, { status: 500 }));
    await screen.findByText('서버 오류');
    expect(field.disabled).toBe(false);
    expect(field.value).toBe('고친 문장');
    expect(document.activeElement).toBe(field);
  });

  it('저장 button is disabled when draft is blank', async () => {
    renderPractice();
    await openEditor();

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '   ' } });

    const saveBtn = screen.getByRole('button', {
      name: '저장',
    }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
  });

  it('다시 뽑기 is disabled while editing', async () => {
    renderPractice();
    await openEditor();

    const redrawBtn = screen.getByRole('button', {
      name: /다시 뽑기/i,
    }) as HTMLButtonElement;
    expect(redrawBtn.disabled).toBe(true);
  });

  it('shows redrawError when 다시 뽑기 API fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = urlOf(input);
        if (url === '/api/practice/today') {
          return new Response(JSON.stringify({ note, book }), { status: 200 });
        }
        if (url === '/api/practice/today?force=1') {
          return new Response(JSON.stringify({ error: '서버 오류' }), {
            status: 500,
          });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }),
    );

    renderPractice();
    await screen.findByRole('button', { name: /다시 뽑기/i });

    fireEvent.click(screen.getByRole('button', { name: /다시 뽑기/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe('서버 오류');
    });
  });

  it('invalidates note/book/books caches after successful save', async () => {
    const { queryClient } = renderPractice();
    const spy = vi.spyOn(queryClient, 'invalidateQueries');

    await openEditor();
    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith({ queryKey: ['notes', 1] });
    });
    expect(spy).toHaveBeenCalledWith({ queryKey: ['book', 1] });
    expect(spy).toHaveBeenCalledWith({ queryKey: ['books'] });
  });

  it('drops a note list load that began before the save', async () => {
    const { queryClient } = renderPractice();
    let answerLoad: (data: unknown) => void = () => {};
    // The page that started this load is already closed.
    const load = queryClient
      .fetchQuery({
        queryKey: ['notes', 1],
        queryFn: () =>
          new Promise((resolve) => {
            answerLoad = resolve;
          }),
      })
      .catch(() => undefined);

    await openEditor();
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    answerLoad({ notes: [note] });
    await load;

    expect(queryClient.getQueryData(['notes', 1])).toBeUndefined();
  });

  describe('redraw', () => {
    const redrawn = { ...note, id: 6, content: '다시 뽑은 문장이다.' };
    const redrawButton = () =>
      screen.getByRole('button', { name: /다시 뽑기/ });
    // Each practice load waits until the test answers it, by its URL.
    let answers: Record<string, (content: typeof note) => void>;

    beforeEach(() => {
      answers = {};
      vi.stubGlobal(
        'fetch',
        vi.fn(
          (input: RequestInfo | URL) =>
            new Promise<Response>((resolve) => {
              answers[urlOf(input)] = (answered) =>
                resolve(Response.json({ note: answered, book }));
            }),
        ),
      );
    });

    it('waits for the first draw to finish before recording a redraw', async () => {
      renderPractice();
      fireEvent.click(redrawButton());
      const redraw = '/api/practice/today?force=1';
      expect(answers[redraw]).toBeUndefined();
      answers['/api/practice/today'](note);
      await waitFor(() => expect(answers[redraw]).toBeDefined());
      answers[redraw](redrawn);
      await screen.findByText(/다시 뽑은 문장이다/);
      expect(screen.queryByText(/오탈자가 있는/)).toBeNull();
    });

    it('loads again when a note was written before the redraw answered', async () => {
      const { queryClient, unmount } = renderPractice();
      answers['/api/practice/today'](note);
      await screen.findByText(/오탈자가 있는/);
      fireEvent.click(redrawButton());
      unmount();
      refreshQuery(queryClient, ['practice']);

      answers['/api/practice/today?force=1'](redrawn);
      await waitFor(() =>
        expect(
          queryClient.getQueriesData<{ note: typeof note }>({
            queryKey: ['practice'],
          })[0][1]?.note.id,
        ).toBe(6),
      );
      const [query] = queryClient.getQueryCache().findAll();
      expect(query.state.isInvalidated).toBe(true);
    });
  });

  it('saves the draft to its own note when another one loads meanwhile', async () => {
    const { queryClient } = renderPractice();
    await openEditor();
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: '고친 문장' },
    });
    act(() => {
      queryClient.setQueriesData(
        { queryKey: ['practice'] },
        { note: { ...note, id: 8, content: '다른 노트' }, book },
      );
    });
    await screen.findByText(/다른 노트/);

    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(putBody).toEqual({ content: '고친 문장' }));
    // The sheet shows the note that was saved.
    expect(await screen.findByText(/오탈자가 없는 문장이다/)).toBeTruthy();
  });

  it.each([
    { today: 'another note', id: 8 },
    { today: 'the same note', id: note.id },
  ])(
    'keeps the sheet of the new day after midnight ($today)',
    async ({ id }) => {
      vi.useFakeTimers({
        toFake: ['Date'],
        now: new Date('2026-06-01T23:59+09:00'),
      });
      try {
        renderPractice();
        await openEditor();
        const savedFetch = fetch;
        const todayLoads = vi.fn(() =>
          Response.json({
            note: { ...note, id, content: '새 날의 노트' },
            book,
          }),
        );
        vi.stubGlobal('fetch', async (url: string, init?: RequestInit) =>
          url === '/api/practice/today' ? todayLoads() : savedFetch(url, init),
        );
        vi.setSystemTime(new Date('2026-06-02T00:01+09:00'));
        fireEvent.change(screen.getByRole('textbox'), {
          target: { value: '고친 문장' },
        });
        await screen.findByText(/새 날의 노트/);

        fireEvent.click(screen.getByRole('button', { name: '저장' }));
        await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
        expect(screen.getByText(/새 날의 노트/)).toBeTruthy();
        // The new day may show the saved note too, so it loads once more.
        await waitFor(() => expect(todayLoads).toHaveBeenCalledTimes(2));
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('shows the saved text when the save is the first action after midnight', async () => {
    vi.useFakeTimers({
      toFake: ['Date'],
      now: new Date('2026-06-01T23:59+09:00'),
    });
    try {
      renderPractice();
      await openEditor();
      fireEvent.change(screen.getByRole('textbox'), {
        target: { value: '고친 문장' },
      });

      let stored = '새 날의 저장 전 문장';
      let answerSave: () => void = () => {};
      vi.stubGlobal('fetch', async (url: string) => {
        if (url === '/api/practice/today') {
          return Response.json({ note: { ...note, content: stored }, book });
        }
        await new Promise<void>((resolve) => {
          answerSave = resolve;
        });
        stored = '고친 문장';
        return Response.json({ note: { ...note, content: stored } });
      });
      vi.setSystemTime(new Date('2026-06-02T00:01+09:00'));
      fireEvent.click(screen.getByRole('button', { name: '저장' }));
      // The new day loads before the note is stored.
      await screen.findByText(/새 날의 저장 전 문장/);

      answerSave();
      await screen.findByText(/고친 문장/, { selector: 'pre' });
      expect(screen.queryByText(/새 날의 저장 전 문장/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('allows no edit of the earlier text while the note loads again', async () => {
    const { queryClient } = renderPractice();
    const editButton = screen.getByRole('button', { name: '수정' });
    await waitFor(() => expect(editButton).toHaveProperty('disabled', false));

    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise(() => {})),
    );
    act(() => refreshQuery(queryClient, ['practice']));
    await waitFor(() => expect(editButton).toHaveProperty('disabled', true));
  });
  it('blocks editing stale text after a failed refresh until retry succeeds', async () => {
    const { queryClient } = renderPractice();
    await screen.findByText(/오탈자가 있는/);
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({ error: 'offline' }, { status: 503 }),
        )
        .mockResolvedValueOnce(
          Response.json({ note: { ...note, content: '새 내용' }, book }),
        ),
    );
    act(() => refreshQuery(queryClient, ['practice']));
    expect((await screen.findByRole('alert')).textContent).toBe(
      '노트를 불러오지 못했습니다.',
    );
    expect(screen.getByText('수정')).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByText('다시 시도'));
    await openEditor();
    expect(screen.getByRole('textbox')).toHaveProperty('value', '새 내용');
  });
});
