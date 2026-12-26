import { parse } from 'parse5';
import { createKakaoClient, isValidIsbn, parseKakaoIsbn } from './kakao-client';
import { attr, descendants } from './sejong-html';
import { sejongUserAgent } from './sejong-http';

const detailLimit = 5;

type Metadata = {
  isbn: string | null;
  isbn13: string;
  coverUrl: string | null;
};

// Public searchDetail pages repeat the ISBN in one hidden field. Require
// the requested record and a single unambiguous, checksum-valid edition.
function detailIsbn(html: string, recordKey: string) {
  const fields = [...descendants(parse(html))].filter(
    (el) => el.tagName === 'input' && attr(el, 'type') === 'hidden',
  );
  function value(id: string) {
    const matches = fields.filter((el) => attr(el, 'id') === id);
    return matches.length === 1 ? attr(matches[0], 'value') : undefined;
  }
  if (value('rec_key') !== recordKey) return;
  const numbers = value('ISBN')
    ?.trim()
    .toUpperCase()
    .replaceAll('-', '')
    .split(/\s+/);
  if (!numbers || new Set(numbers).size !== 1 || !isValidIsbn(numbers[0]))
    return;
  return numbers[0];
}

export async function lookupSejongMetadata(
  loans: readonly { recordKey: string; detailUrl: string }[],
  apiKey: string,
  check: () => Promise<void>,
) {
  const result = new Map<string, Metadata>();
  const details = new Map<string, string>();
  for (const { recordKey, detailUrl } of loans) {
    details.set(recordKey, detailUrl);
    if (details.size === detailLimit) break;
  }
  if (!details.size) return result;
  await check();
  await Promise.all(
    [...details].map(async ([key, url]) => {
      try {
        // The loan parser builds public URLs with only the validated record key.
        const response = await fetch(url, {
          redirect: 'manual',
          headers: { 'User-Agent': sejongUserAgent },
          signal: AbortSignal.timeout(3000),
        });
        if (response.status !== 200) return;
        const isbn = detailIsbn(await response.text(), key);
        if (isbn)
          result.set(key, {
            isbn,
            isbn13: parseKakaoIsbn(isbn).isbn13,
            coverUrl: null,
          });
      } catch {
        // A failed optional detail request must not discard the loan.
        return;
      }
    }),
  );
  if (!result.size || !apiKey) return result;
  await check();
  const client = createKakaoClient(apiKey);
  const ids = new Set([...result.values()].map(({ isbn13 }) => isbn13));
  await Promise.all(
    [...ids].map(async (isbn13) => {
      const book = await client.lookupByIsbn(isbn13).catch(() => null);
      if (!book?.coverUrl) return;
      for (const item of result.values()) {
        if (item.isbn13 === isbn13) item.coverUrl = book.coverUrl;
      }
    }),
  );
  return result;
}
