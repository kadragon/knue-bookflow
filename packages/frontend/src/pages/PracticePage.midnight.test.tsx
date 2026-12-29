import { ThemeProvider } from '@mui/material';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import theme from '../theme';
import PracticePage from './PracticePage';

const TODAY = '/api/practice/today';
const REDRAW = '/api/practice/today?force=1';

const book = { id: 1, title: '테스트책', author: '테스터', publisher: null };
const noteOf = (id: number, content: string) => ({
  id,
  bookId: 1,
  pageNumber: null,
  content,
  createdAt: '2026-06-01T00:00:00Z',
  updatedAt: '2026-06-01T00:00:00Z',
});
const firstDay = noteOf(5, '첫날의 문장');
const newDay = noteOf(6, '새 날의 문장');
const redrawn = noteOf(7, '다시 뽑은 문장');

/**
 * Each test opens the page before midnight KST. In rollover tests the first action
 * after midnight happens without an intervening render.
 */
describe('PracticePage: daily sheet', () => {
  // Requests wait here until the test answers them, oldest first.
  let requests: {
    url: string;
    method: string;
    answer: (body: unknown, status?: number) => void;
  }[];

  const sent = () => requests.map(({ method, url }) => `${method} ${url}`);
  const sheet = (note: ReturnType<typeof noteOf>) => ({ note, book });
  // By text: a role query is slow on this page.
  const button = (name: string) => screen.findByText(name);

  async function answer(url: string, body: unknown, status = 200) {
    const isWaiting = (request: { url: string }) => request.url === url;
    await waitFor(() => expect(requests.some(isWaiting)).toBe(true));
    const [request] = requests.splice(requests.findIndex(isWaiting), 1);
    request.answer(body, status);
  }

  function openPage() {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ThemeProvider theme={theme}>
          <MemoryRouter initialEntries={['/practice']}>
            <PracticePage />
          </MemoryRouter>
        </ThemeProvider>
      </QueryClientProvider>,
    );
  }

  async function openFirstDay() {
    openPage();
    await answer(TODAY, sheet(firstDay));
    await screen.findByText(/첫날의 문장/);
    screen.getByText(/2026년 6월 1일/);
  }

  const passMidnight = () =>
    vi.setSystemTime(new Date('2026-06-02T00:01+09:00'));

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['Date'],
      now: new Date('2026-06-01T23:59+09:00'),
    });
    requests = [];
    vi.stubGlobal(
      'fetch',
      (url: string, init?: RequestInit) =>
        new Promise<Response>((resolve) => {
          requests.push({
            url,
            method: init?.method ?? 'GET',
            answer: (body, status) => resolve(Response.json(body, { status })),
          });
        }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  it('loads only the new day on focus after a failed load', async () => {
    openPage();
    await answer(TODAY, { error: '서버 오류' }, 500);
    await button('다시 시도');
    passMidnight();
    fireEvent(window, new Event('visibilitychange'));
    await screen.findByRole('progressbar', { hidden: true });
    expect(sent()).toEqual([`GET ${TODAY}`]);

    await answer(TODAY, sheet(newDay));
    await waitFor(() => screen.getByText(/2026년 6월 2일/));
    expect(sent()).toEqual([]);
    await screen.findByText(/새 날의 문장/);
  });

  it('blocks retry while redrawing after a failed load', async () => {
    openPage();
    await answer(TODAY, { error: 'offline' }, 500);
    const retry = await button('다시 시도');
    fireEvent.click(await button('다시 뽑기'));
    fireEvent.click(retry);
    expect(sent()).toEqual([`GET ${REDRAW}`]);

    await answer(REDRAW, sheet(redrawn));
    await screen.findByText(/다시 뽑은 문장/);
    // The failed query is invalidated, so it refreshes after the redraw.
    await answer(TODAY, sheet(redrawn));
    expect(sent()).toEqual([]);
  });

  it('clears the previous sheet when a redraw finds no notes', async () => {
    await openFirstDay();
    fireEvent.click(await button('다시 뽑기'));
    await answer(REDRAW, {}, 404);
    await screen.findByText('연습할 노트가 없습니다');
    expect(screen.queryByText(/첫날의 문장/)).toBeNull();
    expect(await button('수정')).toHaveProperty('disabled', true);
    expect(await button('인쇄')).toHaveProperty('disabled', true);
  });

  it('다시 뽑기 shows the redrawn note as the sheet of the new day', async () => {
    await openFirstDay();
    passMidnight();
    fireEvent.click(await button('다시 뽑기'));

    // A load beside the redraw would draw a second note for the new day.
    expect(sent()).toEqual([`GET ${REDRAW}`]);
    screen.getByRole('progressbar', { hidden: true });
    expect(screen.queryByText('연습할 노트가 없습니다')).toBeNull();

    await answer(REDRAW, sheet(redrawn));
    await screen.findByText(/다시 뽑은 문장/);
    screen.getByText(/2026년 6월 2일/);
    expect(sent()).toEqual([]);
  });

  it('다시 뽑기 loads the sheet of the new day when it fails', async () => {
    await openFirstDay();
    passMidnight();
    fireEvent.click(await button('다시 뽑기'));
    await answer(REDRAW, { error: '서버 오류' }, 500);

    await answer(TODAY, sheet(newDay));
    await screen.findByText(/새 날의 문장/);
    screen.getByText('서버 오류');
  });

  it('다시 뽑기 pressed before midnight and answered after it loads the new day', async () => {
    await openFirstDay();
    fireEvent.click(await button('다시 뽑기'));
    passMidnight();
    await answer(REDRAW, sheet(redrawn));

    // The server knows which day it recorded the redraw for.
    await answer(TODAY, sheet(newDay));
    await screen.findByText(/새 날의 문장/);
  });

  it('다시 시도 loads the new day, once', async () => {
    openPage();
    await answer(TODAY, { error: '서버 오류' }, 500);
    const retry = await button('다시 시도');
    passMidnight();
    fireEvent.click(retry);

    await waitFor(() => expect(sent()).toEqual([`GET ${TODAY}`]));
    await answer(TODAY, sheet(newDay));
    await screen.findByText(/새 날의 문장/);
    screen.getByText(/2026년 6월 2일/);
    expect(sent()).toEqual([]);
  });

  it('다시 시도 loads the same day again', async () => {
    openPage();
    await answer(TODAY, { error: '서버 오류' }, 500);
    fireEvent.click(await button('다시 시도'));

    await answer(TODAY, sheet(firstDay));
    await screen.findByText(/첫날의 문장/);
  });

  it('수정 edits the note that was on screen and keeps the new day', async () => {
    await openFirstDay();
    passMidnight();
    fireEvent.click(await button('수정'));
    expect(screen.getByLabelText('노트 내용 수정')).toHaveProperty(
      'value',
      '첫날의 문장',
    );
    await answer(TODAY, sheet(newDay));
    await screen.findByText(/새 날의 문장/);

    fireEvent.click(await button('저장'));
    await waitFor(() => expect(sent()).toEqual(['PUT /api/notes/5']));
    await answer('/api/notes/5', { note: firstDay });
    await answer(TODAY, sheet(newDay));
    await waitFor(() =>
      expect(screen.queryByLabelText('노트 내용 수정')).toBeNull(),
    );
    await screen.findByText(/새 날의 문장/);
  });

  it('취소 shows the new day', async () => {
    await openFirstDay();
    fireEvent.click(await button('수정'));
    passMidnight();
    fireEvent.click(await button('취소'));

    await answer(TODAY, sheet(newDay));
    await screen.findByText(/새 날의 문장/);
  });

  it('a display control shows the new day', async () => {
    await openFirstDay();
    passMidnight();
    fireEvent.click(await button('격자'));

    await answer(TODAY, sheet(newDay));
    await screen.findByText(/2026년 6월 2일/);
  });

  it('인쇄 prints the sheet on screen with its own date', async () => {
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { ready: Promise.resolve() },
    });
    const printed = vi.fn(() => {
      screen.getByText(/2026년 6월 1일/);
      screen.getByText(/첫날의 문장/);
    });
    vi.stubGlobal('print', printed);
    try {
      await openFirstDay();
      passMidnight();
      fireEvent.click(await button('인쇄'));
      await waitFor(() => expect(printed).toHaveReturned());
      expect(sent()).toEqual([]);
    } finally {
      Reflect.deleteProperty(document, 'fonts');
    }
  });
  it('loads the new day once on focus after a successful load', async () => {
    await openFirstDay();
    passMidnight();
    fireEvent(window, new Event('visibilitychange'));
    await answer(TODAY, sheet(newDay));
    await screen.findByText(/새 날의 문장/);
    expect(screen.queryByText(/첫날의 문장/)).toBeNull();
    expect(sent()).toEqual([]);
  });
});
