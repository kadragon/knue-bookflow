import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { TelegramLinkCard } from './TelegramLinkCard';

async function setup() {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ linked: false }));
  const open = vi.fn();
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('open', open);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <TelegramLinkCard />
    </QueryClientProvider>,
  );
  const button = await screen.findByRole('button', { name: '텔레그램 연결' });
  return { button, client, request, open };
}

afterEach(() => vi.unstubAllGlobals());

it('opens a private Start URL only on click, keeps it out of caches and checks the link on return', async () => {
  const { button, client, request, open } = await setup();
  const url = `https://t.me/reader_bot?start=${'a'.repeat(64)}`;
  expect(request).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('textbox')).toBeNull();
  request.mockResolvedValueOnce(Response.json({ url }));
  fireEvent.click(button);
  await waitFor(() =>
    expect(open).toHaveBeenCalledWith(url, '_self', 'noreferrer'),
  );
  expect(request).toHaveBeenLastCalledWith(
    '/api/telegram/link',
    expect.objectContaining({ method: 'POST', cache: 'no-store' }),
  );
  expect(
    JSON.stringify(
      client
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
    ),
  ).not.toContain(url);
  expect(client.getMutationCache().getAll()).toHaveLength(0);
  expect(document.body.innerHTML).not.toContain(url);
  request.mockResolvedValueOnce(Response.json({ linked: true }));
  fireEvent(window, new Event('visibilitychange'));
  expect(await screen.findByText('연결 완료')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '텔레그램 연결' })).toBeNull();
});

it('checks the latest status instead of opening a link after a concurrent Start', async () => {
  const { button, request, open } = await setup();
  request
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ linked: true }));
  fireEvent.click(button);
  expect(await screen.findByText('연결 완료')).toBeTruthy();
  expect(open).not.toHaveBeenCalled();
});

it('rejects off-site redirects without exposing the supplied URL', async () => {
  const { button, request, open } = await setup();
  request.mockResolvedValueOnce(
    Response.json({
      url: `https://t.me.example.org/reader_bot?start=${'b'.repeat(64)}`,
    }),
  );
  fireEvent.click(button);
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(open).not.toHaveBeenCalled();
  expect(document.body.innerHTML).not.toContain('t.me.example.org');
});
