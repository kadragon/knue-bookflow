import { afterEach, expect, it, vi } from 'vitest';
import { verifySejongLogin } from '../sejong-client';

const login = { loginId: 'Reader317', password: '한글😀 x ' };
const origin = 'https://sejong.nl.go.kr';
const page = `<form id="searchVO" name="listForm">
<table class="board_table"><tr><th>대출일</th><th>반납예정일</th><th>대출연장</th></tr></table></form>`;
const headers = new Headers();
headers.append('Set-Cookie', 'sid=private; HttpOnly; Path=/');
headers.append('Set-Cookie', 'route=one; Secure; Path=/');

afterEach(() => vi.unstubAllGlobals());

it.each([
  ['한글😀 x ', '2427580b3a1b822d1a9f6282e0da75b5'],
  [
    '0123456789abcdef',
    'e0b439df289e0cdcf4efa50b366118f74e8364bb6288327474356f111c48e852',
  ],
])(
  'matches the form encoding and probes only the fixed loans URL (%s)',
  async (password, hex) => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 302, headers }))
      .mockResolvedValueOnce(new Response(page));
    vi.stubGlobal('fetch', request);
    expect(await verifySejongLogin({ ...login, password })).toEqual({
      ok: true,
    });
    expect(request).toHaveBeenCalledTimes(2);
    for (const [, options] of request.mock.calls) {
      expect(new Headers(options.headers).get('user-agent')).toBe(
        'library-client/1.0',
      );
    }
    const [url, init] = request.mock.calls[0];
    expect(url).toBe(`${origin}/lgn/actionLogin2.do`);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual' });
    expect(Object.fromEntries(new URLSearchParams(init.body))).toMatchObject({
      site: 'sejong',
      popup: 'N',
      userId: 'e02969d79bee003ad3788fa638b0d693',
      password: hex,
    });
    expect(request.mock.calls[1][0]).toBe(
      `${origin}/html/c8/c801.jsp?menuId=O811&upperMenuId=O810&sel=O810`,
    );
    expect(request.mock.calls[1][1].redirect).toBe('manual');
    expect(request.mock.calls[1][1]).not.toHaveProperty('cache');
    expect(
      new Headers(request.mock.calls[1][1].headers).get('cache-control'),
    ).toContain('no-store');
    expect(new Headers(request.mock.calls[1][1].headers).get('cookie')).toBe(
      'sid=private; route=one',
    );
  },
);

it.each([
  ['login', '/html/error/block_web.jsp'],
  ['probe', `${origin}/html/error/block_web.jsp?private`],
])('reports a library block during %s', async (step, location) => {
  const request = vi.fn();
  if (step === 'probe')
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
  });
  expect(request).toHaveBeenCalledTimes(step === 'probe' ? 2 : 1);
});

it.each([
  [
    () =>
      new Response(null, {
        status: 302,
        headers: { Location: '/html/c7/c701.jsp' },
      }),
    'SESSION_EXPIRED',
  ],
  [
    () =>
      new Response(
        `<script>alert('로그인 후 이용 가능 합니다.')</script>${page}`,
      ),
    'SESSION_EXPIRED',
  ],
  [
    () =>
      new Response(
        `<script>top.location.href = '/html/c7/c701.jsp'</script>${page}`,
      ),
    'SESSION_EXPIRED',
  ],
  [
    () =>
      new Response(
        `<script>alert('세션이 만료되었습니다.');location.href='/html/c7/c701.jsp';</script>${page}`,
      ),
    'SESSION_EXPIRED',
  ],
  [() => new Response('private', { status: 401 }), 'SESSION_EXPIRED'],
  [
    () =>
      new Response(
        '<form id="searchVO"><table class="board_table"></table></form>',
      ),
    'LOGIN_UNCONFIRMED',
  ],
  [() => new Response(''), 'LOGIN_UNCONFIRMED'],
  [() => Response.json({ page }), 'LOGIN_UNCONFIRMED'],
  [() => new Response(page, { status: 503 }), 'LOGIN_UNCONFIRMED'],
  [
    () => {
      throw new Error('private');
    },
    'LOGIN_UNCONFIRMED',
  ],
] as const)(
  'never trusts login HTTP 200 without a recognized session (%#)',
  async (probe, error) => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(
        new Response('<script>private()</script>', { headers }),
      )
      .mockImplementationOnce(probe);
    vi.stubGlobal('fetch', request);
    expect(await verifySejongLogin(login)).toEqual({
      ok: false,
      error,
      responseKind: 'script',
    });
    expect(request).toHaveBeenCalledTimes(2);
  },
);

it.each([
  [() => new Response('<script>alert("private")</script>'), 'alert'],
  [() => new Response('<html>private</html>'), 'html'],
  [() => Response.json({ private: true }), 'json'],
  [() => new Response('private'), 'text'],
  [() => new Response(null), 'empty'],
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
    const request = vi.fn().mockImplementationOnce(reply);
    vi.stubGlobal('fetch', request);
    expect(await verifySejongLogin(login)).toEqual({
      ok: false,
      error: 'LOGIN_UNCONFIRMED',
      responseKind,
    });
    expect(request).toHaveBeenCalledOnce();
  },
);

it('keeps concurrent sessions private and cannot reuse an earlier cookie', async () => {
  const cookies: string[] = [];
  let count = 0;
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    const cookie = new Headers(init.headers).get('cookie');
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
  expect(cookies.sort()).toEqual(['sid=fixture1', 'sid=fixture2']);
});

it.each([
  '<html><script>function showFailure(){alert("아이디 또는 비밀번호가 일치하지 않습니다.")}</script></html>',
  '<!-- <script>alert("아이디 또는 비밀번호가 일치하지 않습니다.")</script> -->',
])(
  'never suspends an account for inactive rejection markup (%#)',
  async (body) => {
    const request = vi.fn().mockResolvedValueOnce(new Response(body));
    vi.stubGlobal('fetch', request);
    expect(await verifySejongLogin(login)).toMatchObject({
      ok: false,
      error: 'LOGIN_UNCONFIRMED',
    });
    expect(request).toHaveBeenCalledOnce();
  },
);

it.each([
  '<script type="text/javascript">alert("아이디 또는 비밀번호가 일치하지 않습니다.");history.back();</script>',
  `<script>alert('아이디 또는 비밀번호가 일치하지 않습니다.');location.href='/html/c7/c701.jsp';</script>`,
])('recognizes an explicit rejection before navigation (%#)', async (body) => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response(body, { headers }));
  vi.stubGlobal('fetch', request);
  expect(await verifySejongLogin(login)).toMatchObject({
    ok: false,
    error: 'LOGIN_REJECTED',
  });
  expect(request).toHaveBeenCalledOnce();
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
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response('ok', { headers: rotated }))
    .mockResolvedValueOnce(new Response(page));
  vi.stubGlobal('fetch', request);
  expect(await verifySejongLogin(login)).toEqual({ ok: true });
  expect(new Headers(request.mock.calls[1][1].headers).get('cookie')).toBe(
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
      vi
        .fn()
        .mockResolvedValueOnce(new Response('ok', { headers }))
        .mockResolvedValueOnce(new Response(prefix + page)),
    );
    expect((await verifySejongLogin(login)).ok).toBe(ok);
  },
);
