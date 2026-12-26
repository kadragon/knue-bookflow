import { parse } from 'parse5';
import type { LoginRequest } from '../types';
import { attr, descendants, label } from './sejong-html';

const origin = 'https://sejong.nl.go.kr';
const loginPage = '/html/c7/c701.jsp';
const loans = '/html/c8/c801.jsp?menuId=O811&upperMenuId=O810&sel=O810';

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

function signedOut(body: string) {
  return (
    /(?:^\s*|\balert\s*\(\s*['"])로그인\s*후\s*이용\s*가능\s*합니다\s*\./.test(
      body,
    ) ||
    /\blocation\s*(?:\.href\s*=|\s*=|\.(?:replace|assign)\s*\()\s*['"][^'"]*\/html\/c7\/c701\.jsp/i.test(
      body,
    )
  );
}

function authenticated(html: string) {
  const elements = [...descendants(parse(html))];
  if (
    elements.some(
      (el) =>
        el.tagName === 'meta' &&
        attr(el, 'http-equiv')?.toLowerCase() === 'refresh',
    )
  )
    return false;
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

export async function verifySejongLogin(input: LoginRequest) {
  let responseKind: ReturnType<typeof classify> | 'network' = 'network';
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
    const response = await fetch(`${origin}/lgn/actionLogin2.do`, {
      method: 'POST',
      body: form,
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
      headers: { Origin: origin, Referer: origin + loginPage },
    });
    const body = await response.text();
    responseKind = classify(response, body);
    // Only an explicit credential denial at login can suspend an account.
    if (
      response.status === 401 ||
      (response.ok &&
        /^\s*<script>\s*alert\s*\(\s*(['"])아이디 또는 비밀번호가 일치하지 않습니다\.\1\s*\)\s*;?\s*<\/script>\s*$/i.test(
          body,
        ))
    )
      return failure('LOGIN_REJECTED');
    if (responseKind === 'http-error') return failure();
    if (
      signedOut(body) ||
      response.headers.get('location')?.includes(loginPage)
    )
      return failure('SESSION_EXPIRED');

    // Never follow a redirect or forward the form or cookies to its target.
    const cookie = response.headers
      .getSetCookie()
      .map((value) => value.split(';', 1)[0])
      .join('; ');
    if (!cookie) return failure();
    const probe = await fetch(origin + loans, {
      redirect: 'manual',
      // This Worker's compatibility date predates RequestInit.cache.
      headers: { Cookie: cookie, 'Cache-Control': 'no-cache, no-store' },
      signal: AbortSignal.timeout(10000),
    });
    if (probe.status === 401 || (probe.status >= 300 && probe.status < 400))
      return failure('SESSION_EXPIRED');
    if (probe.status !== 200) return failure();
    const html = await probe.text();
    if (signedOut(html)) return failure('SESSION_EXPIRED');
    return authenticated(html) ? ({ ok: true } as const) : failure();
  } catch {
    return failure();
  }
}
