import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CreateBookRequestPayload } from '../api';
import { useBookRequestMutation } from './useBookRequestMutation';

const payload: CreateBookRequestPayload = {
  isbn13: '9780000000002',
  title: '신청한 책',
};

describe('useBookRequestMutation', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    { cache: 'an empty cache', cached: undefined },
    { cache: 'an earlier list', cached: ['earlier list'] },
  ])(
    'ignores a list load over $cache that was still running at the add',
    async ({ cached }) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => Response.json({ item: { id: 1 } }, { status: 201 })),
      );
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const queryKey = ['book-requests'];
      if (cached) client.setQueryData(queryKey, cached);
      let answerList: (items: string[]) => void = () => {};
      // The page that started this load is already closed, so nothing observes it.
      const load = client
        .fetchQuery({
          queryKey,
          queryFn: () =>
            new Promise<string[]>((resolve) => {
              answerList = resolve;
            }),
        })
        .catch(() => undefined);

      const { result } = renderHook(() => useBookRequestMutation(), {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      });
      act(() => result.current.mutate(payload));
      await waitFor(() => expect(result.current.feedback.open).toBe(true));

      answerList(['list without the requested book']);
      await load;

      expect(client.getQueryData(queryKey)).toEqual(cached);
      // Opening the list within its staleTime must ask the server again.
      const reopened = await client.fetchQuery({
        queryKey,
        queryFn: async () => ['list with the requested book'],
        staleTime: 30_000,
      });
      expect(reopened).toEqual(['list with the requested book']);
    },
  );
});
