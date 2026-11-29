/**
 * External search handler tests (Kakao keyword search)
 */

import { describe, expect, it, vi } from 'vitest';
import type { Env, KakaoBookDocument } from '../../types';
import { handleExternalSearch } from '../external-search-handler';

function makeEnv(): Env {
  return {
    DB: null as unknown as D1Database,
    ASSETS: { fetch: async () => new Response('') } as unknown as Fetcher,
    LIBRARY_USER_ID: '',
    LIBRARY_PASSWORD: '',
    KAKAO_REST_API_KEY: 'test-key',
    TELEGRAM_BOT_TOKEN: '',
    TELEGRAM_CHAT_ID: '',
    ENVIRONMENT: 'test',
  };
}

const item: KakaoBookDocument = {
  title: '클린 코드',
  contents: 'desc',
  url: 'https://search.daum.net/search?w=bookpage&bookId=1',
  isbn: '8966262473 9788966262472',
  datetime: '2013-12-24T00:00:00.000+09:00',
  authors: ['로버트 마틴', '공저자'],
  publisher: '인사이트',
  thumbnail: 'https://search1.kakaocdn.net/thumb/1.jpg',
};

describe('handleExternalSearch', () => {
  it('returns 400 when query is missing', async () => {
    const search = vi.fn();
    const req = new Request('http://localhost/api/external-search');
    const res = await handleExternalSearch(makeEnv(), req, search);

    expect(res.status).toBe(400);
    expect(search).not.toHaveBeenCalled();
  });

  it('returns mapped Kakao items and the real totalResults', async () => {
    const search = vi
      .fn()
      .mockResolvedValue({ items: [item], totalResults: 42 });
    const req = new Request(
      'http://localhost/api/external-search?query=클린 코드',
    );
    const res = await handleExternalSearch(makeEnv(), req, search);

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      items: Record<string, unknown>[];
      meta: Record<string, unknown>;
    };
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({
      isbn13: '9788966262472',
      isbn: '8966262473',
      title: '클린 코드',
      author: '로버트 마틴, 공저자',
      publisher: '인사이트',
      pubDate: '2013-12-24',
      coverUrl: 'https://search1.kakaocdn.net/thumb/1.jpg',
      infoLink: 'https://search.daum.net/search?w=bookpage&bookId=1',
      description: 'desc',
    });
    expect(body.meta.totalResults).toBe(42);
    expect(search).toHaveBeenCalledWith('클린 코드', 10, 0);
  });

  it('derives the ISBN-13 for items that only carry an ISBN-10', async () => {
    const search = vi.fn().mockResolvedValue({
      items: [{ ...item, isbn: '8966262473' }],
      totalResults: 1,
    });
    const req = new Request('http://localhost/api/external-search?query=x');
    const res = await handleExternalSearch(makeEnv(), req, search);

    const body = (await res.json()) as {
      items: { isbn13: string; isbn: string }[];
    };
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({
      isbn13: '9788966262472',
      isbn: '8966262473',
    });
  });

  it('filters out items without isbn13', async () => {
    const search = vi.fn().mockResolvedValue({
      items: [item, { ...item, isbn: '' }],
      totalResults: 2,
    });
    const req = new Request('http://localhost/api/external-search?query=x');
    const res = await handleExternalSearch(makeEnv(), req, search);

    const body = (await res.json()) as { items: unknown[] };
    expect(body.items).toHaveLength(1);
  });

  it('returns 200 with empty items when Kakao has no results', async () => {
    const search = vi.fn().mockResolvedValue({ items: [], totalResults: 0 });
    const req = new Request('http://localhost/api/external-search?query=zzz');
    const res = await handleExternalSearch(makeEnv(), req, search);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: unknown[] };
    expect(body.items).toEqual([]);
  });

  it('returns 502 with an UPSTREAM_ERROR code when the Kakao upstream fails', async () => {
    const search = vi.fn().mockRejectedValue(new Error('boom'));
    const req = new Request('http://localhost/api/external-search?query=x');
    const res = await handleExternalSearch(makeEnv(), req, search);

    expect(res.status).toBe(502);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe('UPSTREAM_ERROR');
  });

  it('returns 400 on invalid max without calling search', async () => {
    const search = vi.fn();
    const req = new Request(
      'http://localhost/api/external-search?query=x&max=999',
    );
    const res = await handleExternalSearch(makeEnv(), req, search);

    expect(res.status).toBe(400);
    expect(search).not.toHaveBeenCalled();
  });
});
