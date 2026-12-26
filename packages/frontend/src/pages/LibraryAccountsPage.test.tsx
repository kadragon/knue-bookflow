import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../App';
import type { LibraryAccount } from '../api';

function accounts(state: LibraryAccount['state']) {
  const synced = state === 'suspended' || state === 'connected';
  return Response.json({
    accounts: [
      {
        library: 'knue',
        state,
        lastSyncAt: synced ? '2026-10-15T04:05:00Z' : null,
        lastSyncResult: synced
          ? state === 'connected'
            ? 'success'
            : 'failure'
          : null,
      },
      {
        library: 'sejong',
        state: 'unavailable',
        lastSyncAt: null,
        lastSyncResult: null,
      },
    ],
  });
}

async function openSettings(state: LibraryAccount['state']) {
  const request = vi.fn().mockResolvedValueOnce(accounts(state));
  vi.stubGlobal('fetch', (path: string, ...args: unknown[]) =>
    path === '/api/telegram/link'
      ? Promise.resolve(Response.json({ linked: false }))
      : path === '/api/calendar-feed'
        ? Promise.resolve(Response.json({ active: false }))
        : request(path, ...args),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/settings/library-accounts']}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByText('한국교원대학교 도서관');
  return { request, client };
}

afterEach(() => vi.unstubAllGlobals());

it('shows both libraries in settings and explains storage before submitting KNUE credentials', async () => {
  const { request, client } = await openSettings('disconnected');
  expect(
    screen.getByRole('button', { name: '설정' }).getAttribute('aria-current'),
  ).toBe('page');
  expect(screen.getByRole('heading', { name: '도서관 계정' })).toBeTruthy();
  expect(screen.getByText(/매일 낮 12시.*연장.*갱신/)).toBeTruthy();
  expect(screen.getByText('국립세종도서관')).toBeTruthy();
  expect(
    await screen.findByRole('button', { name: '텔레그램 연결' }),
  ).toBeTruthy();
  expect(screen.getByText('준비 중')).toBeTruthy();
  expect(screen.getByText('미연결')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '계정 연결' }));
  expect(screen.getByText(/자동 로그인.*복호화/)).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(1);
  request.mockResolvedValueOnce(accounts('connected'));
  submitCredentials();
  expect(await screen.findByText('연결됨')).toBeTruthy();
  expect(request).toHaveBeenLastCalledWith(
    '/api/library-accounts/knue',
    expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ loginId: 'reader', password: ' synthetic pass ' }),
    }),
  );
  expect(
    JSON.stringify(
      client
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
    ),
  ).not.toContain('synthetic pass');
  expect(client.getMutationCache().getAll()).toHaveLength(0);
  expect(screen.getByText(/13:05.*성공/)).toBeTruthy();
});

function submitCredentials() {
  fireEvent.change(screen.getByLabelText(/아이디/), {
    target: { value: 'reader' },
  });
  const password = screen.getByLabelText(/비밀번호/);
  expect(password.getAttribute('type')).toBe('password');
  fireEvent.change(password, { target: { value: ' synthetic pass ' } });
  fireEvent.click(screen.getByRole('button', { name: '로그인 확인 후 저장' }));
}

it.each([
  [422, /아이디와 비밀번호를 확인/],
  [502, /로그인 여부를 확인하지 못했어요/],
] as const)(
  'keeps the legacy connection on failed verification (%i) and hides upstream details',
  async (status, message) => {
    const { request } = await openSettings('legacy');
    expect(screen.getByText('기존 계정 사용 중')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '계정 등록' }));
    request.mockResolvedValueOnce(
      Response.json({ message: 'private upstream data' }, { status }),
    );
    submitCredentials();
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByText(/private upstream data/)).toBeNull();
    expect(screen.getByLabelText(/비밀번호/)).toHaveProperty('value', '');
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(screen.getByText('기존 계정 사용 중')).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(2);
  },
);

it('offers a new login or confirmed disconnect after suspension', async () => {
  const { request } = await openSettings('suspended');
  expect(screen.getByText('로그인 중단')).toBeTruthy();
  expect(screen.getByText(/13:05.*실패/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '계정 수정' }));
  expect(screen.getByLabelText(/비밀번호/)).toHaveProperty('value', '');
  fireEvent.click(screen.getByRole('button', { name: '취소' }));
  fireEvent.click(screen.getByRole('button', { name: '연결 해제' }));
  expect(request).toHaveBeenCalledTimes(1);
  request.mockResolvedValueOnce(accounts('disconnected'));
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', {
      name: '연결 해제',
    }),
  );
  expect(await screen.findByText('미연결')).toBeTruthy();
  expect(request).toHaveBeenLastCalledWith(
    '/api/library-accounts/knue',
    expect.objectContaining({ method: 'DELETE' }),
  );
});

it('refreshes the current state when another request changed the connection during verification', async () => {
  const { request } = await openSettings('connected');
  fireEvent.click(screen.getByRole('button', { name: '계정 수정' }));
  request
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(accounts('disconnected'));
  submitCredentials();
  await screen.findByText(/계정 상태가 바뀌었어요/);
  fireEvent.click(screen.getByRole('button', { name: '취소' }));
  expect(await screen.findByText('미연결')).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(3);
});
