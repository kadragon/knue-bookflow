import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { FeedbackState } from '../components/FeedbackSnackbar';

interface UseListRemovalOptions {
  /** Cache key of the `{ items }` list the item is removed from. */
  queryKey: readonly string[];
  removeItem: (id: number) => Promise<{ success: boolean }>;
  removedMessage: string;
}

/**
 * Remove an item from a cached list at once, put it back if the request
 * fails, and refetch the list either way.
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

  const mutation = useMutation({
    mutationFn: removeItem,
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<{ items: { id: number }[] }>(
        queryKey,
      );
      queryClient.setQueryData<{ items: { id: number }[] }>(queryKey, (old) =>
        old
          ? { ...old, items: old.items.filter((item) => item.id !== id) }
          : old,
      );
      return { previous };
    },
    onSuccess: ({ success }) => {
      setFeedback({
        open: true,
        message: success ? removedMessage : '이미 목록에 없습니다.',
        severity: success ? 'success' : 'info',
      });
    },
    onError: (_error, _id, context) => {
      if (context?.previous) {
        queryClient.setQueryData(queryKey, context.previous);
      }
      setFeedback({
        open: true,
        message: '삭제 중 오류가 발생했습니다.',
        severity: 'error',
      });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey });
    },
  });

  return {
    remove: (id: number) => mutation.mutate(id),
    feedback,
    closeFeedback: () => setFeedback((prev) => ({ ...prev, open: false })),
  };
}
