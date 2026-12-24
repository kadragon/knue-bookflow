import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  type ApiResponse,
  type BookDetailResponse,
  type ReadStatus,
  updateReadStatus,
} from '../api';
import {
  patchBookDetailReadStatus,
  patchBooksReadStatus,
} from '../optimisticReadStatus';

interface UseReadStatusMutationOptions {
  onError: () => void;
}

export function useReadStatusMutation({
  onError,
}: UseReadStatusMutationOptions) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      bookId,
      readStatus,
    }: {
      bookId: number;
      readStatus: ReadStatus;
    }) => updateReadStatus(bookId, readStatus),
    // Optimistic: patch both the detail and list caches in place and skip the
    // refetch, so the status flips instantly instead of blocking on the PATCH
    // round-trip plus two fresh GETs.
    onMutate: async ({ bookId, readStatus }) => {
      const detailKey = ['book', bookId];
      await Promise.all([
        queryClient.cancelQueries({ queryKey: detailKey }),
        queryClient.cancelQueries({ queryKey: ['books'] }),
      ]);
      const previousDetail =
        queryClient.getQueryData<BookDetailResponse>(detailKey);
      const previousList = queryClient.getQueryData<ApiResponse>(['books']);
      queryClient.setQueryData<BookDetailResponse>(detailKey, (data) =>
        patchBookDetailReadStatus(data, readStatus),
      );
      queryClient.setQueryData<ApiResponse>(['books'], (data) =>
        patchBooksReadStatus(data, bookId, readStatus),
      );
      return { previousDetail, previousList };
    },
    onError: (_err, { bookId }, context) => {
      if (context?.previousDetail) {
        queryClient.setQueryData(['book', bookId], context.previousDetail);
      }
      if (context?.previousList) {
        queryClient.setQueryData(['books'], context.previousList);
      }
      onError();
    },
    // Patching marks both entries fresh, which would hide an earlier
    // invalidation (a note saved just before). Refetch on the next visit only.
    onSettled: (_data, _err, { bookId }) => {
      for (const queryKey of [['book', bookId], ['books']]) {
        queryClient.invalidateQueries({ queryKey, refetchType: 'none' });
      }
    },
  });
}
