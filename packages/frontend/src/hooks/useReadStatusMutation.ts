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

interface ReadStatusChange {
  bookId: number;
  readStatus: ReadStatus;
}

const MUTATION_KEY = ['read-status'];

export function useReadStatusMutation({
  onError,
}: UseReadStatusMutationOptions) {
  const queryClient = useQueryClient();

  const countPending = (bookId: number) =>
    queryClient.isMutating({
      mutationKey: MUTATION_KEY,
      predicate: ({ state }) =>
        (state.variables as ReadStatusChange | undefined)?.bookId === bookId,
    });

  return useMutation({
    mutationKey: MUTATION_KEY,
    mutationFn: ({ bookId, readStatus }: ReadStatusChange) =>
      updateReadStatus(bookId, readStatus),
    // Optimistic: patch both the detail and list caches in place and skip the
    // refetch, so the status flips instantly instead of blocking on the PATCH
    // round-trip plus two fresh GETs.
    onMutate: async ({ bookId, readStatus }) => {
      const detailKey = ['book', bookId];
      // A detail page opened while this change is pending shows the patched
      // cache without fetching, so it has to be loaded once the change settles.
      const isDetailOpen =
        queryClient.getQueryCache().find({ queryKey: detailKey })?.isActive() ??
        false;
      // Canceling a running fetch (a note saved just before) drops its result,
      // so that fetch has to run again as well.
      const refetchDetail =
        !isDetailOpen ||
        countPending(bookId) > 1 ||
        queryClient.isFetching({ queryKey: detailKey }) > 0;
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
      return { previousDetail, previousList, refetchDetail };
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
    // invalidation (a note saved just before). The list refetches on its next
    // visit. The detail does too, unless it was opened during the change or its
    // fetch was canceled; then the last pending change refetches it, so no
    // optimistic status is lost.
    onSettled: (_data, _err, { bookId }, context) => {
      const refetchNow = context?.refetchDetail && countPending(bookId) === 1;
      queryClient.invalidateQueries({
        queryKey: ['book', bookId],
        refetchType: refetchNow ? 'active' : 'none',
      });
      queryClient.invalidateQueries({
        queryKey: ['books'],
        refetchType: 'none',
      });
    },
  });
}
