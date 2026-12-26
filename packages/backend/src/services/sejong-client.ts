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

function isBlocked(response: Response) {
  if (response.status < 300 || response.status >= 400) return false;
  const location = response.headers.get('location');
  if (!location) return false;
  const target = new URL(location, origin);
  return (
    target.origin === origin && target.pathname === '/html/error/block_web.jsp'
  );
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

function inspectPage(body: string) {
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
      return {
        message: alert?.[2] ?? '',
        next: alert ? source.slice(alert[0].length) : source,
      };
    });
  const rejected = scripts.some(
    ({ message }) => message === '아이디 또는 비밀번호가 일치하지 않습니다.',
  );
  const notice = /로그인\s*후\s*이용\s*가능\s*합니다\s*\./;
  const signedOut =
    scripts.some(
      ({ message, next }) =>
        notice.test(message) ||
        /^(?:(?:top|parent|window|self|document)\.)?location\s*(?:\.href\s*=|=|\.(?:replace|assign)\s*\()\s*['"][^'"]*\/html\/c7\/c701\.jsp/i.test(
          next,
        ),
    ) ||
    elements.some(
      (el) =>
        el.tagName !== 'script' &&
        el.childNodes.some(
          (child) => 'value' in child && notice.test(child.value),
        ),
    );
  return { elements, rejected, signedOut };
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

export async function openSejongSession(input: LoginRequest) {
  let responseKind: ReturnType<typeof classify> | 'blocked' | 'network' =
    'network';
  function failure(
    error:
      | 'LOGIN_UNCONFIRMED'
      | 'LOGIN_REJECTED'
      | 'SESSION_EXPIRED' = 'LOGIN_UNCONFIRMED',
  ) {
    return { ok: false, error, responseKind } as const;
  }
  const form = await loginForm(input);
  try {
    const response = await fetch(loginURL, {
      method: 'POST',
      body: form,
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
      headers: {
        'User-Agent': sejongUserAgent,
        Origin: origin,
        Referer: origin + loginPage,
      },
    });
    if (isBlocked(response)) {
      responseKind = 'blocked';
      return failure();
    }
    const body = await response.text();
    responseKind = classify(response, body);
    const result = responseKind === 'json' ? null : inspectPage(body);
    if (response.status === 401 || (response.ok && result?.rejected))
      return failure('LOGIN_REJECTED');
    if (responseKind === 'http-error') return failure();
    if (
      result?.signedOut ||
      response.headers.get('location')?.includes(loginPage)
    )
      return failure('SESSION_EXPIRED');

    // A fresh jar per login. Only these two fixed URLs receive cookies.
    const jar = new CookieJar();
    function rotate(reply: Response, url: string) {
      for (const value of reply.headers.getSetCookie())
        jar.setCookieSync(value, url, { ignoreError: true });
    }
    rotate(response, loginURL);
    if (!jar.getCookieStringSync(origin + paths.CURRENT)) return failure();
    async function read(page: keyof typeof paths) {
      const url = origin + paths[page];
      const cookie = jar.getCookieStringSync(url);
      if (!cookie) return { ok: false, error: 'SESSION' } as const;
      try {
        const reply = await fetch(url, {
          redirect: 'manual',
          // This Worker's compatibility date predates RequestInit.cache.
          headers: {
            'User-Agent': sejongUserAgent,
            Cookie: cookie,
            'Cache-Control': 'no-cache, no-store',
          },
          signal: AbortSignal.timeout(10000),
        });
        if (isBlocked(reply)) return { ok: false, error: 'BLOCKED' } as const;
        if (reply.status === 401 || (reply.status >= 300 && reply.status < 400))
          return { ok: false, error: 'SESSION' } as const;
        if (reply.status !== 200)
          return { ok: false, error: 'NETWORK' } as const;
        rotate(reply, url);
        const body = await reply.text();
        if (classify(reply, body) === 'json')
          return { ok: false, error: 'SHAPE' } as const;
        const html = inspectPage(body);
        if (
          html.signedOut ||
          html.rejected ||
          html.elements.some(
            (el) =>
              el.tagName === 'meta' &&
              attr(el, 'http-equiv')?.toLowerCase() === 'refresh',
          )
        )
          return { ok: false, error: 'SESSION' } as const;
        return { ok: true, html } as const;
      } catch {
        return { ok: false, error: 'NETWORK' } as const;
      }
    }
    return { ok: true, read, responseKind } as const;
  } catch {
    return failure();
  }
}

export async function verifySejongLogin(input: LoginRequest) {
  const session = await openSejongSession(input);
  if (!session.ok) return session;
  const page = await session.read('CURRENT');
  if (page.ok && authenticated(page.html)) return { ok: true } as const;
  return {
    ok: false,
    error:
      !page.ok && page.error === 'SESSION'
        ? 'SESSION_EXPIRED'
        : 'LOGIN_UNCONFIRMED',
    responseKind:
      !page.ok && page.error === 'BLOCKED' ? 'blocked' : session.responseKind,
  } as const;
}
