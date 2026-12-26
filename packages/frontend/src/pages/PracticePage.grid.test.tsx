import { ThemeProvider } from '@mui/material';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import theme from '../theme';
import PracticePage from './PracticePage';

// 👩‍👩‍👦 is a single ZWJ grapheme cluster that Array.from() would split into 5 cells
const note = {
  id: 5,
  bookId: 1,
  pageNumber: 84,
  content: '가나👩‍👩‍👦',
  createdAt: '2026-06-01T00:00:00Z',
  updatedAt: '2026-06-01T00:00:00Z',
};

const book = {
  id: 1,
  title: '테스트책',
  author: '테스터',
  publisher: '출판사',
};

function renderPractice(): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider theme={theme}>
        <MemoryRouter initialEntries={['/practice']}>
          <PracticePage />
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

/** Switch the guide toggle to 격자 and return the grid container element. */
async function showGrid(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: '격자' }));
  const cell = await screen.findByText('가');
  const grid = cell.parentElement;
  if (!grid) throw new Error('grid container not found');
  return grid;
}

describe('PracticePage grid sheet', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ note, book }))),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps the source and updates the sheet from both controls below it', async () => {
    renderPractice();
    const source = await screen.findByText(/테스트책.*p\.84/);
    const guide = screen.getByRole('group', { name: '안내선' });
    expect(
      source.compareDocumentPosition(guide) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await showGrid();
    const ink = screen.getByRole('slider', { name: '글자 농도' });
    const size = screen.getByRole('slider', { name: '글자 크기' });
    fireEvent.change(ink, { target: { value: '0.5' } });
    fireEvent.change(size, { target: { value: '32' } });
    const cell = getComputedStyle(screen.getByText('가'));
    expect(cell.fontSize).toBe('32px');
    expect(ink.getAttribute('aria-valuenow')).toBe('0.5');
    // Screen ink has a contrast floor. The print styles use the requested 50%.
    expect(cell.color).toBe('rgba(0, 0, 0, 0.86)');
  });

  it('packs rows to the top with alignContent: start', async () => {
    renderPractice();
    const grid = await showGrid();

    await waitFor(() => {
      expect(getComputedStyle(grid).display).toBe('grid');
    });
    expect(getComputedStyle(grid).alignContent).toBe('start');
  });

  it('keeps a ZWJ emoji cluster in a single cell', async () => {
    renderPractice();
    await showGrid();

    expect(screen.getAllByText('👩‍👩‍👦')).toHaveLength(1);
  });
});
