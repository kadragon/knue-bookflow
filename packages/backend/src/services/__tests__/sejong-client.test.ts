import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { verifySejongLogin } from '../sejong-client';

const login = { loginId: 'Reader317', password: '한글😀 x ' };
const origin = 'https://sejong.nl.go.kr';
const page = `<form id="searchVO" name="listForm">
<table class="board_table"><tr><th>대출일</th><th>반납예정일</th><th>대출연장</th></tr></table></form>`;
const headers = new Headers();
headers.append('Set-Cookie', 'sid=private; HttpOnly; Path=/');
headers.append('Set-Cookie', 'route=one; Secure; Path=/');

function prime(session = '') {
  return vi.fn().mockResolvedValueOnce(
    new Response('<form action="/lgn/actionLogin2.do"></form>', {
      headers: session
        ? { 'Set-Cookie': `JSESSIONID=${session}; HttpOnly; Path=/` }
        : {},
    }),
  );
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  ['한글😀 x ', '2427580b3a1b822d1a9f6282e0da75b5'],
  [
    '0123456789abcdef',
    'e0b439df289e0cdcf4efa50b366118f74e8364bb6288327474356f111c48e852',
  ],
])(
  'matches the form encoding and probes only the fixed loans URL (%s)',
  async (password, hex) => {
    const request = prime('private')
      .mockResolvedValueOnce(new Response('', { status: 302, headers }))
      .mockResolvedValueOnce(new Response(page));
    vi.stubGlobal('fetch', request);
    expect(await verifySejongLogin({ ...login, password })).toEqual({
      ok: true,
    });
    expect(request).toHaveBeenCalledTimes(3);
    for (const [, options] of request.mock.calls) {
      expect(new Headers(options.headers).get('user-agent')).toBe(
        'library-client/1.0',
      );
    }
    expect(request.mock.calls[0][0]).toBe(`${origin}/html/c7/c701.jsp`);
    expect(request.mock.calls[0][1]).toMatchObject({
      method: 'GET',
      redirect: 'manual',
    });
    const [url, init] = request.mock.calls[1];
    expect(new Headers(init.headers).get('cookie')).toBe('JSESSIONID=private');
    expect(url).toBe(`${origin}/lgn/actionLogin2.do`);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual' });
    expect(Object.fromEntries(new URLSearchParams(init.body))).toMatchObject({
      site: 'sejong',
      popup: 'N',
      returnUrl: '',
      userId: 'e02969d79bee003ad3788fa638b0d693',
      password: hex,
    });
    expect(request.mock.calls[2][0]).toBe(
      `${origin}/html/c8/c801.jsp?menuId=O811&upperMenuId=O810&sel=O810`,
    );
    expect(request.mock.calls[2][1].redirect).toBe('manual');
    expect(request.mock.calls[2][1]).not.toHaveProperty('cache');
    expect(
      new Headers(request.mock.calls[2][1].headers).get('cache-control'),
    ).toContain('no-store');
    expect(new Headers(request.mock.calls[2][1].headers).get('cookie')).toBe(
      'JSESSIONID=private; sid=private; route=one',
    );
  },
);

it.each([
  ['login-page', '/html/error/block_web.jsp'],
  ['login-response', '/html/error/block_web.jsp'],
  ['loans-page', `${origin}/html/error/block_web.jsp?private`],
])('reports a library block during %s', async (step, location) => {
  const request = step === 'login-page' ? vi.fn() : prime();
  if (step === 'loans-page')
    request.mockResolvedValueOnce(new Response('ok', { headers }));
  const blocked = new Headers(headers);
  blocked.set('Location', location);
  request.mockResolvedValueOnce(
    new Response(null, { status: 302, headers: blocked }),
  );
  vi.stubGlobal('fetch', request);
  expect(await verifySejongLogin(login)).toEqual({
    ok: false,
    error: 'LOGIN_UNCONFIRMED',
    responseKind: 'blocked',
    step,
  });
  expect(request).toHaveBeenCalledTimes(
    step === 'loans-page' ? 3 : step === 'login-response' ? 2 : 1,
  );
});

it.each([
  [
    () =>
      new Response(null, {
        status: 302,
        headers: { Location: '/html/c7/c701.jsp' },
      }),
    'SESSION_EXPIRED',
    'redirect',
  ],
  [
    () =>
      new Response(
        `<script>alert('로그인 후 이용 가능 합니다.')</script>${page}`,
      ),
    'SESSION_EXPIRED',
    'alert',
  ],
  [
    () =>
      new Response(
        `<script>top.location.href = '/html/c7/c701.jsp'</script>${page}`,
      ),
    'SESSION_EXPIRED',
    'script',
  ],
  [
    () =>
      new Response(
        `<script>alert('세션이 만료되었습니다.');location.href='/html/c7/c701.jsp';</script>${page}`,
      ),
    'SESSION_EXPIRED',
    'alert',
  ],
  [
    () => new Response('private', { status: 401 }),
    'SESSION_EXPIRED',
    'http-error',
  ],
  [
    () =>
      new Response(
        '<form id="searchVO"><table class="board_table"></table></form>',
      ),
    'LOGIN_UNCONFIRMED',
    'html',
  ],
  [() => new Response(''), 'LOGIN_UNCONFIRMED', 'empty'],
  [() => Response.json({ page }), 'LOGIN_UNCONFIRMED', 'json'],
  [
    () => new Response(page, { status: 503 }),
    'LOGIN_UNCONFIRMED',
    'http-error',
  ],
  [
    () => {
      throw new Error('private');
    },
    'LOGIN_UNCONFIRMED',
    'network',
  ],
] as const)(
  'never trusts login HTTP 200 without a recognized session (%#)',
  async (probe, error, responseKind) => {
    const request = prime()
      .mockResolvedValueOnce(
        new Response('<script>private()</script>', { headers }),
      )
      .mockImplementationOnce(probe);
    vi.stubGlobal('fetch', request);
    expect(await verifySejongLogin(login)).toEqual({
      ok: false,
      error,
      step: 'loans-page',
      responseKind,
    });
    expect(request).toHaveBeenCalledTimes(3);
  },
);

it.each([
  () => new Response('<script>alert("private")</script>'),
  () => new Response('<html>private</html>'),
  () => Response.json({ private: true }),
  () => new Response('private'),
  () => new Response(null),
  () =>
    new Response(
      '<html><script>parent.location.href="/html/c7/c701.jsp"</script></html>',
    ),
  () => new Response('로그인 후 이용 가능 합니다.'),
  () =>
    new Response('', {
      status: 302,
      headers: { Location: '/html/c7/c701.jsp' },
    }),
])('probes loans even after an ambiguous response (%#)', async (reply) => {
  const request = prime('active')
    .mockImplementationOnce(reply)
    .mockResolvedValueOnce(new Response(page));
  vi.stubGlobal('fetch', request);
  expect(await verifySejongLogin(login)).toEqual({ ok: true });
  expect(request).toHaveBeenCalledTimes(3);
  expect(request.mock.calls[2][1].headers.Cookie).toBe('JSESSIONID=active');
  expect(console.warn).not.toHaveBeenCalled();
});

it.each([
  [() => new Response('private', { status: 503 }), 'http-error'],
  [
    () => {
      throw new Error('private');
    },
    'network',
  ],
] as const)(
  'reports only the form response kind and never retries (%#)',
  async (reply, responseKind) => {
    const request = prime().mockImplementationOnce(reply);
    vi.stubGlobal('fetch', request);
    expect(await verifySejongLogin(login)).toEqual({
      ok: false,
      error: 'LOGIN_UNCONFIRMED',
      step: 'login-response',
      responseKind,
    });
    expect(request).toHaveBeenCalledTimes(2);
    expect(console.warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain(
      'private',
    );
  },
);

it('keeps concurrent sessions private and cannot reuse an earlier cookie', async () => {
  const cookies: string[] = [];
  let count = 0;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const cookie = new Headers(init.headers).get('cookie');
    if (url.endsWith('/c701.jsp')) return new Response('');
    if (init.method === 'POST') {
      if (cookie) throw new Error('unexpected cookie');
      count++;
      return count > 2
        ? new Response('no session')
        : new Response('ok', {
            headers: { 'Set-Cookie': `sid=fixture${count}; Path=/` },
          });
    }
    cookies.push(String(cookie));
    return new Response(page);
  });
  const sessions = await Promise.all([
    verifySejongLogin(login),
    verifySejongLogin({ ...login, loginId: 'Second' }),
  ]);
  expect(sessions).toEqual([{ ok: true }, { ok: true }]);
  expect(await verifySejongLogin(login)).toMatchObject({
    ok: false,
    error: 'LOGIN_UNCONFIRMED',
  });
  expect(cookies.sort()).toEqual(['null', 'sid=fixture1', 'sid=fixture2']);
});

it.each([
  '<html><script>function showFailure(){alert("아이디 또는 비밀번호가 일치하지 않습니다.")}</script></html>',
  '<!-- <script>alert("아이디 또는 비밀번호가 일치하지 않습니다.")</script> -->',
])(
  'never suspends an account for inactive rejection markup (%#)',
  async (body) => {
    const request = prime()
      .mockResolvedValueOnce(new Response(body))
      .mockResolvedValueOnce(new Response(''));
    vi.stubGlobal('fetch', request);
    expect(await verifySejongLogin(login)).toMatchObject({
      ok: false,
      error: 'LOGIN_UNCONFIRMED',
    });
    expect(request).toHaveBeenCalledTimes(3);
  },
);

it.each([
  '<script type="text/javascript">alert("아이디 또는 비밀번호가 일치하지 않습니다.");history.back();</script>',
  `<script>alert('아이디 또는 비밀번호가 일치하지 않습니다.');location.href='/html/c7/c701.jsp';</script>`,
])('recognizes an explicit rejection before navigation (%#)', async (body) => {
  const request = prime().mockResolvedValueOnce(
    new Response(body, { headers }),
  );
  vi.stubGlobal('fetch', request);
  expect(await verifySejongLogin(login)).toMatchObject({
    ok: false,
    error: 'LOGIN_REJECTED',
    step: 'login-response',
  });
  expect(request).toHaveBeenCalledTimes(2);
  expect(console.warn).toHaveBeenCalledOnce();
  expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).toContain(
    '"rejected":true',
  );
});

it('sends only current cookies applicable to the loans path', async () => {
  const rotated = new Headers();
  for (const value of [
    'sid=old; Path=/',
    'sid=new; Path=/',
    'route=gone; Path=/; Max-Age=0',
    'extra=gone; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'form=private; Path=/lgn',
  ])
    rotated.append('Set-Cookie', value);
  const request = prime()
    .mockResolvedValueOnce(new Response('ok', { headers: rotated }))
    .mockResolvedValueOnce(new Response(page));
  vi.stubGlobal('fetch', request);
  expect(await verifySejongLogin(login)).toEqual({ ok: true });
  expect(new Headers(request.mock.calls[2][1].headers).get('cookie')).toBe(
    'sid=new',
  );
});

it.each([
  [
    '<script>function goLogin(){location.href="/html/c7/c701.jsp"}</script>',
    true,
  ],
  ['<p>로그인 후 이용 가능 합니다.</p>', false],
] as const)(
  'distinguishes an inactive login link from visible sign-out text (%#)',
  async (prefix, ok) => {
    vi.stubGlobal(
      'fetch',
      prime()
        .mockResolvedValueOnce(new Response('ok', { headers }))
        .mockResolvedValueOnce(new Response(prefix + page)),
    );
    expect((await verifySejongLogin(login)).ok).toBe(ok);
  },
);

it('does not send credentials or suspend an account for a login page error', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response('private', { status: 401 }));
  vi.stubGlobal('fetch', request);
  expect(await verifySejongLogin(login)).toEqual({
    ok: false,
    step: 'login-page',
    error: 'LOGIN_UNCONFIRMED',
    responseKind: 'http-error',
  });
  expect(request).toHaveBeenCalledOnce();
  expect(request.mock.calls[0][1].method).toBe('GET');
  expect(console.warn).toHaveBeenCalledOnce();
});

it('logs one safe diagnostic with paths, cookie names and known phrases across the attempt', async () => {
  const form =
    '<form action="/lgn/actionLogin2.do?user=secret-query"><input name="userId" value="secret-id"></form>';
  const loginBody =
    '<html><script>alert("secret-alert");parent.location.href="/html/c7/c701.jsp;jsessionid=secret-session?secret-query"</script><form action="/user/secret-id"></form></html>';
  const loansBody = '<p>로그인 후 이용 가능 합니다.</p>secret-body';
  const rotated = new Headers();
  rotated.append('Set-Cookie', 'JSESSIONID=secret-new; Path=/');
  rotated.append('Set-Cookie', 'secret-id=private; Path=/lgn');
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(form, {
        headers: { 'Set-Cookie': 'JSESSIONID=secret-cookie; Path=/' },
      }),
    )
    .mockResolvedValueOnce(
      new Response(loginBody, {
        headers: rotated,
      }),
    )
    .mockResolvedValueOnce(
      new Response(loansBody, {
        status: 302,
        headers: {
          Location: '/html/c7/c701.jsp?user=secret-id#secret-fragment',
        },
      }),
    );
  vi.stubGlobal('fetch', request);
  expect(await verifySejongLogin(login)).toEqual({
    ok: false,
    step: 'loans-page',
    error: 'SESSION_EXPIRED',
    responseKind: 'redirect',
  });
  expect(request.mock.calls[2][1].headers.Cookie).toBe('JSESSIONID=secret-new');
  expect(console.warn).toHaveBeenCalledOnce();
  expect(console.warn).toHaveBeenCalledWith({
    source: 'sejong-login',
    step: 'loans-page',
    responses: [
      expect.objectContaining({
        step: 'login-page',
        status: 200,
        cookieNames: ['JSESSIONID'],
        formActions: ['/lgn/actionLogin2.do'],
      }),
      expect.objectContaining({
        step: 'login-response',
        status: 200,
        responseKind: 'html',
        scriptPaths: ['/html/c7/c701.jsp'],
        rejected: false,
      }),
      expect.objectContaining({
        step: 'loans-page',
        status: 302,
        responseKind: 'redirect',
        bodyLength: loansBody.length,
        redirectPath: '/html/c7/c701.jsp',
        notice: true,
      }),
    ],
  });
  expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toMatch(
    /secret-|Reader317|한글|로그인|[?]/,
  );
});
