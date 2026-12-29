import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import App from '../App';
import type { LibraryAccount } from '../api';

function accounts(
  state: LibraryAccount['state'],
  sejong: LibraryAccount['state'] = 'disconnected',
  reason?: string,
) {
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
        state: sejong,
        lastSyncAt: reason ? '2026-10-15T04:05:00Z' : null,
        lastSyncResult: reason ? 'failure' : null,
        lastSyncReason: reason,
      },
    ],
  });
}

async function openSettings(
  state: LibraryAccount['state'],
  sejong?: LibraryAccount['state'],
  reason?: string,
) {
  const request = vi
    .fn()
    .mockResolvedValueOnce(accounts(state, sejong, reason));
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
    screen.getByRole('link', { name: '설정' }).getAttribute('aria-current'),
  ).toBe('page');
  expect(screen.getByRole('heading', { level: 1, name: '설정' })).toBeTruthy();
  expect(screen.getByText(/매일 낮 12시.*연장.*갱신/)).toBeTruthy();
  expect(screen.getByText('국립세종도서관')).toBeTruthy();
  expect(
    await screen.findByRole('button', { name: '텔레그램 연결' }),
  ).toBeTruthy();
  expect(screen.getAllByText('미연결')).toHaveLength(2);
  fireEvent.click(screen.getAllByRole('button', { name: '계정 연결' })[0]);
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
  'keeps the saved connection on failed verification (%i) and hides upstream details',
  async (status, message) => {
    const { request } = await openSettings('connected');
    expect(screen.getByText('연결됨')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '계정 수정' }));
    request.mockResolvedValueOnce(
      Response.json({ message: 'private upstream data' }, { status }),
    );
    submitCredentials();
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByText(/private upstream data/)).toBeNull();
    expect(screen.getByLabelText(/비밀번호/)).toHaveProperty('value', '');
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(screen.getByText('연결됨')).toBeTruthy();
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
  await waitFor(() => expect(screen.getAllByText('미연결')).toHaveLength(2));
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
  await waitFor(() => expect(screen.getAllByText('미연결')).toHaveLength(2));
  expect(request).toHaveBeenCalledTimes(3);
});

it('connects and disconnects Sejong without claiming that loans have synced', async () => {
  const { request } = await openSettings('disconnected');
  fireEvent.click(screen.getAllByRole('button', { name: '계정 연결' })[1]);
  expect(
    screen.getByRole('dialog', { name: '국립세종도서관 계정 연결' }),
  ).toBeTruthy();
  expect(screen.getByText(/자동 로그인.*복호화/)).toBeTruthy();
  request.mockResolvedValueOnce(accounts('disconnected', 'connected'));
  submitCredentials();
  expect(await screen.findByText('연결됨')).toBeTruthy();
  expect(
    screen.getByText(/대출 중인 책과 반납 내역.*자동 연장은 지원하지 않아요/),
  ).toBeTruthy();
  expect(screen.queryByText(/성공/)).toBeNull();
  expect(request).toHaveBeenLastCalledWith(
    '/api/library-accounts/sejong',
    expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ loginId: 'reader', password: ' synthetic pass ' }),
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: '연결 해제' }));
  request.mockResolvedValueOnce(accounts('disconnected'));
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', {
      name: '연결 해제',
    }),
  );
  await waitFor(() => expect(screen.getAllByText('미연결')).toHaveLength(2));
  expect(request).toHaveBeenLastCalledWith(
    '/api/library-accounts/sejong',
    expect.objectContaining({ method: 'DELETE' }),
  );
});

it.each([
  [
    'LOGIN_UNCONFIRMED',
    'blocked',
    'login-page',
    /로그인 페이지.*국립세종도서관에서 요청을 차단했어요/,
  ],
  ['LOGIN_UNCONFIRMED', 'script', 'login-response', /로그인 응답.*스크립트/],
  ['SESSION_EXPIRED', 'alert', 'loans-page', /대출 내역.*로그인 상태.*알림/],
  [
    'LOGIN_UNCONFIRMED',
    'private-response',
    'private-step',
    /로그인 여부를 확인하지 못했어요/,
  ],
] as const)(
  'shows only safe Sejong login diagnostics for %s (%s)',
  async (error, responseKind, step, diagnostic) => {
    const { request } = await openSettings('disconnected');
    fireEvent.click(screen.getAllByRole('button', { name: '계정 연결' })[1]);
    request.mockResolvedValueOnce(
      Response.json(
        { error, responseKind, step, message: 'private-message' },
        { status: 502 },
      ),
    );
    submitCredentials();
    expect(await screen.findByText(diagnostic)).toBeTruthy();
    expect(screen.queryByText(/private-/)).toBeNull();
    expect(screen.getByLabelText(/비밀번호/)).toHaveProperty('value', '');
    expect(request).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    if (step !== 'private-step')
      expect(await screen.findByText(diagnostic)).toBeTruthy();
  },
);

it('refreshes the suspended Sejong connection after a rejected edit and allows re-entry', async () => {
  const { request } = await openSettings('disconnected', 'connected');
  fireEvent.click(screen.getByRole('button', { name: '계정 수정' }));
  request
    .mockResolvedValueOnce(
      Response.json(
        { error: 'LOGIN_REJECTED', step: 'login-response' },
        { status: 422 },
      ),
    )
    .mockResolvedValueOnce(accounts('disconnected', 'suspended'));
  submitCredentials();
  expect(
    await screen.findByText(/로그인 응답.*아이디와 비밀번호를 확인/),
  ).toBeTruthy();
  expect(await screen.findByText('로그인 중단')).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(3);
  request.mockResolvedValueOnce(accounts('disconnected', 'connected'));
  submitCredentials();
  expect(await screen.findByText('연결됨')).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(4);
});

it.each([
  [
    'connected',
    '계정 수정',
    'CONFIRM_LOGIN_CHANGE',
    '다른 아이디로 바꿀까요?',
    '그래도 바꾸기',
  ],
  [
    'disconnected',
    '계정 연결',
    'CONFIRM_SAME_LOGIN',
    '전에 연결한 아이디와 같은가요?',
    '확인하고 연결',
  ],
] as const)(
  'warns before a Sejong login that open loans would block (%s)',
  async (state, action, error, title, proceed) => {
    const { request, client } = await openSettings('disconnected', state);
    const sejong = within(
      screen.getByRole('region', { name: '국립세종도서관' }),
    );
    const refuse = () => Response.json({ error }, { status: 409 });
    fireEvent.click(sejong.getByRole('button', { name: action }));
    request.mockResolvedValueOnce(refuse());
    submitCredentials();
    const dialog = await screen.findByRole('dialog', { name: title });
    expect(dialog.textContent).toMatch(/새 아이디로는 동기화할 수 없어요/);
    expect(dialog.textContent).toMatch(/먼저 책을 반납하고 이전 아이디로/);
    const cancel = screen.getByRole('button', { name: '취소' });
    expect(document.activeElement).toBe(cancel);

    // Cancelling drops the typed login and sends nothing.
    fireEvent.click(cancel);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(request).toHaveBeenCalledTimes(2);
    fireEvent.click(sejong.getByRole('button', { name: action }));
    expect(screen.getByLabelText(/비밀번호/)).toHaveProperty('value', '');

    request.mockResolvedValueOnce(refuse());
    submitCredentials();
    request.mockResolvedValueOnce(accounts('disconnected', 'connected'));
    fireEvent.click(await screen.findByRole('button', { name: proceed }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sejong.getByText('연결됨')).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(4);
    expect(request).toHaveBeenLastCalledWith(
      '/api/library-accounts/sejong',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({
          loginId: 'reader',
          password: ' synthetic pass ',
          confirmed: true,
        }),
      }),
    );
    expect(client.getMutationCache().getAll()).toHaveLength(0);
  },
);

it('returns to an empty form when a confirmed Sejong login is rejected', async () => {
  const { request } = await openSettings('disconnected');
  fireEvent.click(screen.getAllByRole('button', { name: '계정 연결' })[1]);
  request.mockResolvedValueOnce(
    Response.json({ error: 'CONFIRM_SAME_LOGIN' }, { status: 409 }),
  );
  submitCredentials();
  request.mockResolvedValueOnce(
    Response.json(
      { error: 'LOGIN_REJECTED', step: 'login-response' },
      { status: 422 },
    ),
  );
  fireEvent.click(await screen.findByRole('button', { name: '확인하고 연결' }));
  expect(await screen.findByText(/아이디와 비밀번호를 확인/)).toBeTruthy();
  expect(screen.getByLabelText(/비밀번호/)).toHaveProperty('value', '');
});

it('shows the Sejong failure code alongside the last sync time', async () => {
  await openSettings('connected', 'connected', 'HISTORY_PAGINATION');
  expect(screen.getByText(/13:05.*실패/)).toBeTruthy();
  expect(screen.getByText(/동기화 실패 코드.*HISTORY_PAGINATION/)).toBeTruthy();
});

it('reserves the accent action for a suspended account across all four connections', async () => {
  await openSettings('connected', 'suspended');
  await screen.findByText('사용 안 함');
  await screen.findByText('연결 안 됨');
  expect(
    screen
      .getAllByRole('region')
      .map((card) => within(card).getByRole('heading').textContent),
  ).toEqual([
    '한국교원대학교 도서관',
    '국립세종도서관',
    '텔레그램 알림',
    '반납 일정 구독',
  ]);
  const highlighted = screen
    .getAllByRole('button')
    .filter((button) => button.classList.contains('MuiButton-contained'));
  expect(highlighted).toEqual([
    within(screen.getByRole('region', { name: '국립세종도서관' })).getByRole(
      'button',
      { name: '계정 수정' },
    ),
  ]);
});
