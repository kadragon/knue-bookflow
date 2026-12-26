import { afterEach, expect, it, vi } from 'vitest';
import { __clearKakaoIsbnCache } from '../kakao-client';
import { lookupSejongMetadata } from '../sejong-metadata';

function loan(id: number) {
  const recordKey = `SH1_KMO10000000${id}`;
  return {
    recordKey,
    detailUrl: `https://sejong.nl.go.kr/search/searchDetail.do?rec_key=${recordKey}`,
  };
}
const first = loan(1);
const check = async () => {};
const detail = (isbn: string, key = first.recordKey) =>
  `<input type="hidden" id="rec_key" value="${key}"><input type="hidden" id="ISBN" value="${isbn}">`;
const isbn13 = '9780132350884';
const coverUrl = 'https://example.org/cover.jpg';

afterEach(() => {
  __clearKakaoIsbnCache();
  vi.unstubAllGlobals();
});

it('queries the shared Kakao client only for a verified edition and reuses its cover', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response(detail('0-13-235088-2')))
    .mockResolvedValueOnce(
      new Response(
        detail(`${isbn13} ${isbn13}   ${isbn13}`, loan(2).recordKey),
      ),
    )
    .mockResolvedValueOnce(
      Response.json({
        documents: [
          { title: 'Another', isbn: '9788966262472', thumbnail: 'wrong' },
          { title: 'Match', isbn: isbn13, thumbnail: coverUrl },
        ],
      }),
    );
  vi.stubGlobal('fetch', request);
  const result = await lookupSejongMetadata(
    [first, first, loan(2)],
    'test',
    check,
  );
  expect(request).toHaveBeenCalledTimes(3);
  expect(request.mock.calls[0][0]).toBe(first.detailUrl);
  expect(request.mock.calls[0][1]).toMatchObject({
    redirect: 'manual',
    signal: expect.any(AbortSignal),
  });
  expect(request.mock.calls[0][1].headers).toEqual({
    'User-Agent': 'library-client/1.0',
  });
  expect(new URL(request.mock.calls[2][0]).searchParams.get('query')).toBe(
    isbn13,
  );
  expect(result.get(first.recordKey)).toEqual({
    isbn: '0132350882',
    isbn13,
    coverUrl,
  });
  expect(result.get(loan(2).recordKey)).toEqual({
    isbn: isbn13,
    isbn13,
    coverUrl,
  });
});

it('rejects a detail page with the same catalog ID under another prefix', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response(detail(isbn13, 'SH2_KMO100000001')));
  vi.stubGlobal('fetch', request);
  expect((await lookupSejongMetadata([first], 'test', check)).size).toBe(0);
  expect(request).toHaveBeenCalledTimes(1);
});

it('ignores missing, invalid, ambiguous and redirected detail data', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response(`<p>${isbn13}</p>`))
    .mockResolvedValueOnce(
      new Response(detail('9780132350885', loan(2).recordKey)),
    )
    .mockResolvedValueOnce(
      new Response(detail('0132350883', loan(3).recordKey)),
    )
    .mockResolvedValueOnce(
      new Response(detail(`${isbn13} 9788966262472`, loan(4).recordKey)),
    )
    .mockResolvedValueOnce(
      new Response(detail(isbn13, loan(5).recordKey), { status: 302 }),
    );
  vi.stubGlobal('fetch', request);
  expect(
    (await lookupSejongMetadata([1, 2, 3, 4, 5].map(loan), 'test', check)).size,
  ).toBe(0);
  expect(request).toHaveBeenCalledTimes(5);
});

it('bounds distinct detail and cover requests and preserves ISBN on a failed lookup', async () => {
  const ids = [
    isbn13,
    '9788966262472',
    '9780306406157',
    '9780140328721',
    '9780061120084',
  ];
  const request = vi.fn(async (url: string) => {
    if (url.startsWith('https://dapi.kakao.com/'))
      return new Response(null, { status: 503 });
    return new Response(
      detail(ids.shift() ?? '', new URL(url).searchParams.get('rec_key') ?? ''),
    );
  });
  vi.stubGlobal('fetch', request);
  const result = await lookupSejongMetadata(
    [1, 1, 2, 3, 4, 5, 6, 7].map(loan),
    'test',
    check,
  );
  expect(request).toHaveBeenCalledTimes(10);
  expect(result.size).toBe(5);
  expect(result.get(first.recordKey)).toEqual({
    isbn: isbn13,
    isbn13,
    coverUrl: null,
  });
  expect(result.has(loan(6).recordKey)).toBe(false);
});

it('propagates a revoked lease before cover requests', async () => {
  const lease = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('expired'));
  const request = vi.fn().mockResolvedValueOnce(new Response(detail(isbn13)));
  vi.stubGlobal('fetch', request);
  await expect(lookupSejongMetadata([first], 'test', lease)).rejects.toThrow(
    'expired',
  );
  expect(request).toHaveBeenCalledTimes(1);
});

it('ignores a valid ISBN belonging to another catalog record', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(new Response(detail(isbn13, loan(2).recordKey))),
  );
  expect((await lookupSejongMetadata([first], 'test', check)).size).toBe(0);
});
