import { parse } from 'parse5';
import { CookieJar } from 'tough-cookie';
import type { LoginRequest } from '../types';
import { attr, descendants, label, text } from './sejong-html';
import { sejongUserAgent } from './sejong-http';

const origin = 'https://sejong.nl.go.kr';
const loginURL = `${origin}/lgn/actionLogin2.do`;
const loginPage = '/html/c7/c701.jsp';
const paths = {
  CURRENT: '/html/c8/c801.jsp?menuId=O811&upperMenuId=O810&sel=O810',
  HISTORY: '/html/c8/c803.jsp?menuId=O813&upperMenuId=O810&sel=O810',
};

// Public wire format from c701.jsp and /js/aes-sejong.js. This constant
// belongs to the public form, never to credential storage.
async function loginForm({ loginId, password }: LoginRequest) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode('sejongghijklmnop'),
    'AES-CBC',
    false,
    ['encrypt'],
  );
  async function encode(value: string) {
    // The form uses the low byte of each UTF-16 code unit and always pads.
    const padded = value + ' '.repeat(16 - (value.length % 16));
    const bytes = Uint8Array.from({ length: padded.length }, (_, i) =>
      padded.charCodeAt(i),
    );
    let hex = '';
    for (let i = 0; i < bytes.length; i += 16) {
      // Web Crypto has no ECB. The first CBC block with a zero IV is
      // identical; discard the extra PKCS#7 block on every call.
      const result = await crypto.subtle.encrypt(
        { name: 'AES-CBC', iv: new Uint8Array(16) },
        key,
        bytes.subarray(i, i + 16),
      );
      for (const byte of new Uint8Array(result, 0, 16))
        hex += byte.toString(16).padStart(2, '0');
    }
    return hex;
  }
  return new URLSearchParams({
    site: 'sejong',
    beforeUrl: '',
    requestUrl: '',
    type: '',
    ext_gbn: '',
    ext_name: '',
    ext_handphone: '',
    ext_email: '',
    returnUrl: '',
    popup: 'N',
    userId: await encode(loginId),
    password: await encode(password),
    message: '',
  });
}

// Never log arbitrary paths (which can carry account IDs), query strings,
// fragments or servlet path parameters such as ;jsessionid.
const publicCookieNames = new Set(['JSESSIONID', 'sid', 'route']);
const publicPaths = new Set([
  '/',
  '/index.jsp',
  loginPage,
  new URL(loginURL).pathname,
  '/html/error/block_web.jsp',
  ...Object.values(paths).map((path) => new URL(path, origin).pathname),
]);
function safePath(value: string | null | undefined, base: string) {
  if (!value) return null;
  try {
    const target = new URL(value, base);
    const path = target.pathname.split(';')[0];
    if (target.origin === origin && publicPaths.has(path)) return path;
  } catch {
    // Malformed upstream links must not expose their contents either.
  }
  return 'other';
}

function classify(response: Response, body: string) {
  if (response.status >= 300 && response.status < 400) return 'redirect';
  if (!response.ok) return 'http-error';
  if (!body.trim()) return 'empty';
  const mime = response.headers.get('content-type') ?? '';
  if (mime.includes('json') || /^\s*[{[]/.test(body)) return 'json';
  if (/^\s*(?:<!doctype\s+html|<html)\b/i.test(body)) return 'html';
  if (/\balert\s*\(/i.test(body)) return 'alert';
  if (/<script\b/i.test(body) || mime.includes('javascript')) return 'script';
  if (/^\s*</.test(body) || mime.includes('html')) return 'html';
  return 'text';
}

function inspectPage(body: string, url: string) {
  const elements = [...descendants(parse(body))];
  // Only consider leading statements of inline scripts. A shared helper,
  // commented example or inert script is not a login result.
  const scripts = elements
    .filter(
      (el) =>
        el.tagName === 'script' &&
        attr(el, 'src') === undefined &&
        /^(?:(?:text|application)\/javascript)?$/i.test(attr(el, 'type') ?? ''),
    )
    .map((el) => {
      const source = text(el).trim();
      const alert = source.match(
        /^(?:window\.)?alert\s*\(\s*(['"])(.*?)\1\s*\)\s*;?\s*/,
      );
      const next = alert ? source.slice(alert[0].length) : source;
      const target = next.match(
        /^(?:(?:top|parent|window|self|document)\.)?location\s*(?:\.href\s*=|=|\.(?:replace|assign)\s*\()\s*['"]([^'"]*)/i,
      );
      return {
        message: alert?.[2] ?? '',
        path: safePath(target?.[1], url),
        loginNavigation: /\/html\/c7\/c701\.jsp/i.test(target?.[1] ?? ''),
      };
    });
  const rejected = scripts.some(
    ({ message }) => message === '아이디 또는 비밀번호가 일치하지 않습니다.',
  );
  const phrase = /로그인\s*후\s*이용\s*가능\s*합니다\s*\./;
  const notice =
    scripts.some(({ message }) => phrase.test(message)) ||
    elements.some(
      (el) =>
        el.tagName !== 'script' &&
        el.childNodes.some(
          (child) => 'value' in child && phrase.test(child.value),
        ),
    );
  const scriptPaths = scripts.flatMap(({ path }) => (path ? [path] : []));
  const formActions = elements.flatMap((el) => {
    const action = el.tagName === 'form' && safePath(attr(el, 'action'), url);
    return action ? [action] : [];
  });
  const loginNavigation = scripts.some(
    (script) => script.loginNavigation || script.path === loginPage,
  );
  return {
    elements,
    rejected,
    notice,
    scriptPaths,
    formActions,
    loginNavigation,
  };
}

function authenticated({ elements }: ReturnType<typeof inspectPage>) {
  const form = elements.find(
    (el) =>
      el.tagName === 'form' &&
      attr(el, 'id') === 'searchVO' &&
      attr(el, 'name') === 'listForm',
  );
  if (!form) return false;
  for (const el of descendants(form)) {
    if (
      el.tagName !== 'table' ||
      !attr(el, 'class')?.split(/\s+/).includes('board_table')
    )
      continue;
    const columns = [...descendants(el)]
      .filter((node) => node.tagName === 'th')
      .map((node) => label(node).replace(/\s/g, ''));
    if (
      columns.includes('대출일') &&
      columns.includes('반납예정일') &&
      columns.includes('대출연장')
    )
      return true;
  }
  return false;
}

type Step = 'login-page' | 'login-response' | 'loans-page';
type Kind = ReturnType<typeof classify> | 'blocked' | 'network';

export async function openSejongSession(
  input: LoginRequest,
  check?: () => Promise<void>,
) {
  const jar = new CookieJar();
  const responses: object[] = [];

  async function request(step: Step, url: string, form?: URLSearchParams) {
    // Lease loss must stop sync before the next request, especially the POST.
    await check?.();
    const cookie = jar.getCookieStringSync(url);
    let reply: Response | undefined;
    let body = '';
    let responseKind: Kind;
    let redirectPath: string | null = null;
    try {
      reply = await fetch(url, {
        method: form ? 'POST' : 'GET',
        body: form,
        redirect: 'manual',
        signal: AbortSignal.timeout(10000),
        headers: {
          'User-Agent': sejongUserAgent,
          'Cache-Control': 'no-cache, no-store',
          ...(cookie && { Cookie: cookie }),
          ...(form && { Origin: origin, Referer: origin + loginPage }),
        },
      });
      for (const value of reply.headers.getSetCookie())
        jar.setCookieSync(value, url, { ignoreError: true });
      redirectPath = safePath(reply.headers.get('location'), url);
      body = await reply.text();
      responseKind = classify(reply, body);
      if (
        responseKind === 'redirect' &&
        redirectPath === '/html/error/block_web.jsp'
      )
        responseKind = 'blocked';
    } catch {
      responseKind = 'network';
    }
    const html = inspectPage(responseKind === 'json' ? '' : body, url);
    const { rejected, notice, scriptPaths, formActions } = html;
    const status = reply?.status ?? null;
    responses.push({
      step,
      status,
      responseKind,
      bodyLength: body.length,
      cookieNames: jar
        .getCookiesSync(url)
        .map(({ key }) => (publicCookieNames.has(key) ? key : 'other')),
      redirectPath,
      scriptPaths,
      formActions,
      rejected,
      notice,
    });
    function failure<T extends string>(error: T) {
      console.warn({ source: 'sejong-login', step, responses });
      return { ok: false, error, step, responseKind } as const;
    }
    return { status, responseKind, html, cookie, failure, ok: reply?.ok };
  }

  const page = await request('login-page', origin + loginPage);
  if (page.status !== 200 || page.responseKind === 'network')
    return page.failure('LOGIN_UNCONFIRMED');

  const login = await request(
    'login-response',
    loginURL,
    await loginForm(input),
  );
  if (login.status === 401 || (login.ok && login.html.rejected))
    return login.failure('LOGIN_REJECTED');
  if (['network', 'blocked', 'http-error'].includes(login.responseKind))
    return login.failure('LOGIN_UNCONFIRMED');

  // The form posts into an iframe. Its navigation or notice alone cannot
  // establish whether the session is authenticated. Probe CURRENT once.
  async function read(list: keyof typeof paths) {
    const { status, responseKind, html, cookie, failure } = await request(
      'loans-page',
      origin + paths[list],
    );
    if (responseKind === 'blocked') return failure('BLOCKED');
    if (status === 401 || responseKind === 'redirect')
      return failure('SESSION');
    if (status !== 200 || responseKind === 'network') return failure('NETWORK');
    if (
      html.notice ||
      html.loginNavigation ||
      html.rejected ||
      html.elements.some(
        (el) =>
          el.tagName === 'meta' &&
          attr(el, 'http-equiv')?.toLowerCase() === 'refresh',
      )
    )
      return failure('SESSION');
    if (
      !cookie ||
      responseKind === 'json' ||
      (list === 'CURRENT' && !authenticated(html))
    )
      return failure('SHAPE');
    return { ok: true, html } as const;
  }
  return { ok: true, read } as const;
}

export async function verifySejongLogin(input: LoginRequest) {
  const session = await openSejongSession(input);
  if (!session.ok) return session;
  const page = await session.read('CURRENT');
  if (page.ok) return { ok: true } as const;
  return {
    ok: false,
    error: page.error === 'SESSION' ? 'SESSION_EXPIRED' : 'LOGIN_UNCONFIRMED',
    step: page.step,
    responseKind: page.responseKind,
  } as const;
}
