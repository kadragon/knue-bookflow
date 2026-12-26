import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CalendarFeedCard } from './CalendarFeedCard';

function openCard(active: boolean) {
  const request = vi.fn().mockResolvedValueOnce(Response.json({ active }));
  vi.stubGlobal('fetch', request);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <CalendarFeedCard />
    </QueryClientProvider>,
  );
  return { request, client };
}

afterEach(() => vi.unstubAllGlobals());

const endpoint = '/api/calendar-feed';
const url = 'https://bookflow.test/api/calendar.ics?token=synthetic';
const click = async (name: string) =>
  fireEvent.click(await screen.findByRole('button', { name }));

it('shows the URL only on issuance and keeps it out of both caches', async () => {
  const { request, client } = openCard(false);
  const writeText = vi.fn().mockRejectedValue(new Error('Denied'));
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  request.mockResolvedValueOnce(Response.json({ url }));
  await click('구독 주소 발급');
  expect(request).toHaveBeenLastCalledWith(
    endpoint,
    expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ replace: false }),
    }),
  );
  await click('주소 복사');
  expect(writeText).toHaveBeenCalledWith(url);
  expect(await screen.findByText(/직접 복사/)).toBeTruthy();
  expect(screen.getByDisplayValue(url)).toHaveProperty('readOnly', true);
  await click('닫기');
  expect(screen.queryByDisplayValue(url)).toBeNull();
  expect(
    client
      .getQueryCache()
      .getAll()
      .map((q) => q.state.data),
  ).toEqual([true]);
  expect(client.getMutationCache().getAll()).toHaveLength(0);
});

it('requires confirmation to replace or revoke the active address', async () => {
  const { request } = openCard(true);
  await click('구독 주소 재발급');
  expect(request).toHaveBeenCalledTimes(1);
  request.mockResolvedValueOnce(Response.json({ url }));
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: '재발급' }),
  );
  expect(await screen.findByDisplayValue(url)).toBeTruthy();
  expect(request).toHaveBeenLastCalledWith(
    endpoint,
    expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ replace: true }),
    }),
  );
  await click('닫기');
  await click('주소 폐기');
  await click('취소');
  expect(request).toHaveBeenCalledTimes(2);
  await click('주소 폐기');
  request.mockResolvedValueOnce(Response.json({ active: false }));
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: '폐기' }),
  );
  expect(
    await screen.findByRole('button', { name: '구독 주소 발급' }),
  ).toBeTruthy();
  expect(request).toHaveBeenLastCalledWith(
    endpoint,
    expect.objectContaining({ method: 'DELETE' }),
  );
});

it('reloads after a concurrent issuance without replacing the address', async () => {
  const { request } = openCard(false);
  request
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ active: true }));
  await click('구독 주소 발급');
  expect(await screen.findByText(/주소 상태가 바뀌었어요/)).toBeTruthy();
  expect(
    await screen.findByRole('button', { name: '구독 주소 재발급' }),
  ).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(3);
});
