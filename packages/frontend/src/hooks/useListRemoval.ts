import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { FeedbackState } from '../components/FeedbackSnackbar';
import { refreshQuery } from '../refreshQuery';

interface ListItem {
  id: number;
  createdAt: string;
}

interface CachedList {
  items: ListItem[];
}

/** Put an item back where the API lists it: newest first, then highest id. */
function restoreItem(items: ListItem[], item: ListItem): ListItem[] {
  // A refetch that finished during the removal may have brought it back.
  if (items.some(({ id }) => id === item.id)) return items;

  const next = items.findIndex(
    ({ id, createdAt }) =>
      createdAt < item.createdAt ||
      (createdAt === item.createdAt && id < item.id),
  );
  const index = next === -1 ? items.length : next;
  return [...items.slice(0, index), item, ...items.slice(index)];
}

interface UseListRemovalOptions {
  /** Cache key of the `{ items }` list the item is removed from. */
  queryKey: readonly string[];
  removeItem: (id: number) => Promise<{ success: boolean }>;
  removedMessage: string;
}

/**
 * Remove an item from a cached list at once, put it back if the request
 * fails, and refetch the list either way once no other removal is pending.
 */
export function useListRemoval({
  queryKey,
  removeItem,
  removedMessage,
}: UseListRemovalOptions) {
  const queryClient = useQueryClient();
  const [feedback, setFeedback] = useState<FeedbackState>({
    open: false,
    message: '',
    severity: 'success',
  });

  const mutationKey = ['list-removal', ...queryKey];

  const mutation = useMutation({
    mutationKey,
    mutationFn: removeItem,
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey });
      const removed = queryClient
        .getQueryData<CachedList>(queryKey)
        ?.items.find((item) => item.id === id);
      queryClient.setQueryData<CachedList>(queryKey, (old) =>
        old
          ? { ...old, items: old.items.filter((item) => item.id !== id) }
          : old,
      );
      return { removed };
    },
    onSuccess: ({ success }) => {
      setFeedback({
        open: true,
        message: success ? removedMessage : '이미 목록에 없습니다.',
        severity: success ? 'success' : 'info',
      });
    },
    onError: (_error, _id, context) => {
      const removed = context?.removed;
      if (removed) {
        queryClient.setQueryData<CachedList>(queryKey, (old) =>
          old ? { ...old, items: restoreItem(old.items, removed) } : old,
        );
      }
      setFeedback({
        open: true,
        message: '삭제 중 오류가 발생했습니다.',
        severity: 'error',
      });
    },
    onSettled: () => {
      // The server still lists an item whose removal is pending, so only the
      // last removal refetches.
      if (queryClient.isMutating({ mutationKey }) === 1) {
        refreshQuery(queryClient, queryKey);
      }
    },
  });

  return {
    remove: (id: number) => mutation.mutate(id),
    feedback,
    closeFeedback: () => setFeedback((prev) => ({ ...prev, open: false })),
  };
}
