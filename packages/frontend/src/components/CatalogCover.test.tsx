import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CatalogCover } from './CatalogCover';

afterEach(() => {
  vi.unstubAllGlobals();
});

const book = {
  title: 'Book',
  author: 'Author',
  isbn: '9780000000001',
  coverUrl: null,
};
const hit = () => Response.json({ book: { coverUrl: '/kakao.jpg' } });

function setup() {
  const callbacks: ((near: boolean) => void)[] = [];
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        callbacks.push((near) =>
          callback([{ isIntersecting: !near }, { isIntersecting: near }]),
        );
      }
      observe() {}
      disconnect() {}
    },
  );
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const client = new QueryClient();
  function show(children: React.ReactNode) {
    return render(
      <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    );
  }
  return {
    show,
    fetch,
    client,
    near: (visible: boolean, index?: number) =>
      act(() => {
        if (index === undefined) {
          for (const callback of callbacks) callback(visible);
        } else callbacks[index](visible);
      }),
  };
}

it('keeps library images, skips missing ISBNs and replaces broken images', () => {
  const { show, fetch, near } = setup();
  show(
    <>
      <CatalogCover
        book={{ ...book, coverUrl: '/library.jpg' }}
        layout="search"
      />
      <CatalogCover book={{ ...book, isbn: null }} layout="new" />
    </>,
  );
  near(true);
  const img = screen.getByRole('img', { name: 'Book' });
  expect(img.getAttribute('src')).toBe('/library.jpg');
  fireEvent.error(img);
  expect(
    screen.getAllByRole('img', { name: 'Book 표지, Author' }),
  ).toHaveLength(2);
  expect(fetch).not.toHaveBeenCalled();
});

it('shares only nearby ISBN lookups across both lists and falls back on image errors', async () => {
  const { show, fetch, near } = setup();
  fetch.mockResolvedValueOnce(hit());
  show(
    <>
      <CatalogCover book={book} layout="new" />
      <CatalogCover book={book} layout="search" />
    </>,
  );
  expect(fetch).not.toHaveBeenCalled();
  near(true);
  const imgs = await screen.findAllByRole('img', { name: 'Book' });
  expect(imgs).toHaveLength(2);
  expect(imgs[0].getAttribute('src')).toBe('/kakao.jpg');
  fireEvent.error(imgs[0]);
  expect(screen.getByRole('img', { name: 'Book 표지, Author' })).toBeTruthy();
  near(false);
  near(true);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('limits concurrent requests and skips queued cards scrolled out of view', async () => {
  const { show, fetch, near } = setup();
  const release: (() => void)[] = [];
  fetch.mockImplementation(
    () => new Promise((resolve) => release.push(() => resolve(hit()))),
  );
  show(
    Array.from({ length: 6 }, (_, i) => {
      const isbn = String(9780000000000 + i);
      return <CatalogCover key={isbn} book={{ ...book, isbn }} layout="new" />;
    }),
  );
  near(true);
  expect(fetch).toHaveBeenCalledTimes(4);
  near(false, 4);
  release[0]();
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(5));
  expect(fetch.mock.calls[4][0]).toBe('/api/isbn/9780000000005');
  for (const done of release.slice(1)) done();
  await waitFor(() =>
    expect(screen.getAllByRole('img', { name: 'Book' })).toHaveLength(5),
  );
});

it('retries transient errors on re-entry without storing a miss', async () => {
  const { show, fetch, near, client } = setup();
  fetch
    .mockResolvedValueOnce(Response.json({ error: 'failed' }, { status: 502 }))
    .mockResolvedValueOnce(hit());
  show(<CatalogCover book={book} layout="search" />);
  near(true);
  await waitFor(() =>
    expect(client.getQueryState(['catalog-cover', book.isbn])?.status).toBe(
      'error',
    ),
  );
  expect(screen.getByRole('img', { name: 'Book 표지, Author' })).toBeTruthy();
  near(false);
  near(true);
  await screen.findByRole('img', { name: 'Book' });
  expect(fetch).toHaveBeenCalledTimes(2);
});
