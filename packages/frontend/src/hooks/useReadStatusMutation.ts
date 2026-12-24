import {
  type QueryKey,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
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

/** What a change needs to undo its patch and refetch. */
interface ChangeContext {
  previousDetail: ReadStatus | undefined;
  previousList: ReadStatus | undefined;
  queries: PatchedQuery[];
}

/** A cached query that shows the status, and what happened to it meanwhile. */
interface PatchedQuery {
  queryKey: QueryKey;
  /** Pending changes that patch this query, the current one included. */
  countPending: () => number;
  /** Known at the start of the change to need a refetch once it settles. */
  needsRefetch: boolean;
  /** Data updates counted right after the optimistic patch. */
  updateCount: number | undefined;
}

const MUTATION_KEY = ['read-status'];
const LIST_KEY = ['books'];

export function useReadStatusMutation({
  onError,
}: UseReadStatusMutationOptions) {
  const queryClient = useQueryClient();

  const findQuery = (queryKey: QueryKey) =>
    queryClient.getQueryCache().find({ queryKey });

  const patchDetail = (bookId: number, readStatus: ReadStatus) =>
    queryClient.setQueryData<BookDetailResponse>(['book', bookId], (data) =>
      patchBookDetailReadStatus(data, readStatus),
    );

  const patchList = (bookId: number, readStatus: ReadStatus) =>
    queryClient.setQueryData<ApiResponse>(LIST_KEY, (data) =>
      patchBooksReadStatus(data, bookId, readStatus),
    );

  const watch = (
    queryKey: QueryKey,
    countPending: () => number,
  ): PatchedQuery => {
    const query = findQuery(queryKey);
    return {
      queryKey,
      countPending,
      needsRefetch:
        // A page opened while this change is pending shows the patched cache
        // without fetching, so it has to be loaded once the change settles.
        !query?.isActive() ||
        countPending() > 1 ||
        // Canceling a running fetch (a note saved just before) drops its
        // result, so that fetch has to run again as well.
        query.state.fetchStatus !== 'idle',
      updateCount: undefined,
    };
  };

  // The change of the same book made right after this one, unless it failed.
  const findNextChange = (bookId: number, context: ChangeContext) => {
    const changes = queryClient.getMutationCache().findAll({
      mutationKey: MUTATION_KEY,
      predicate: ({ state }) =>
        (state.variables as ReadStatusChange | undefined)?.bookId === bookId,
    });
    const own = changes.findIndex(({ state }) => state.context === context);
    return changes
      .slice(own + 1)
      .find(({ state }) => state.context && state.status !== 'error')?.state
      .context as ChangeContext | undefined;
  };

  // Put back the status only: the rest may be newer than this change. A later
  // change keeps its own status and takes over the one to go back to.
  const rollBack = (bookId: number, context: ChangeContext) => {
    const { previousDetail, previousList } = context;
    const next = findNextChange(bookId, context);
    if (next) {
      if (previousDetail) next.previousDetail = previousDetail;
      if (previousList) next.previousList = previousList;
      return;
    }
    if (previousDetail) patchDetail(bookId, previousDetail);
    if (previousList) patchList(bookId, previousList);
  };

  // Something else fetched, patched or invalidated the query since the patch
  // (a note saved meanwhile). Its data may carry the status from before.
  const hasChanged = ({ queryKey, updateCount }: PatchedQuery) => {
    const state = findQuery(queryKey)?.state;
    return (
      state?.fetchStatus !== 'idle' ||
      state.isInvalidated ||
      state.dataUpdateCount !== updateCount
    );
  };

  return useMutation({
    mutationKey: MUTATION_KEY,
    mutationFn: ({ bookId, readStatus }: ReadStatusChange) =>
      updateReadStatus(bookId, readStatus),
    // Optimistic: patch both the detail and list caches in place and skip the
    // refetch, so the status flips instantly instead of blocking on the PATCH
    // round-trip plus two fresh GETs.
    onMutate: async ({ bookId, readStatus }): Promise<ChangeContext> => {
      const detailKey = ['book', bookId];
      const queries = [
        watch(detailKey, () =>
          queryClient.isMutating({
            mutationKey: MUTATION_KEY,
            predicate: ({ state }) =>
              (state.variables as ReadStatusChange | undefined)?.bookId ===
              bookId,
          }),
        ),
        // The list shows every book, so it waits for the changes of all books.
        watch(LIST_KEY, () =>
          queryClient.isMutating({ mutationKey: MUTATION_KEY }),
        ),
      ];
      await Promise.all(
        queries.map(({ queryKey }) => queryClient.cancelQueries({ queryKey })),
      );
      const previousDetail =
        queryClient.getQueryData<BookDetailResponse>(detailKey)?.book
          .readStatus;
      const previousList = queryClient
        .getQueryData<ApiResponse>(LIST_KEY)
        ?.items.find(({ dbId }) => dbId === bookId)?.readStatus;
      patchDetail(bookId, readStatus);
      patchList(bookId, readStatus);
      for (const query of queries) {
        query.updateCount = findQuery(query.queryKey)?.state.dataUpdateCount;
      }
      return { previousDetail, previousList, queries };
    },
    onError,
    // The last pending change refetches what it or an earlier one disturbed, so
    // no optimistic status is lost. A change that ran alone sends no GET: its
    // patch is final and the query refetches on its next visit.
    onSettled: (_data, error, { bookId }, context) => {
      if (!context) return;
      const settled = context.queries.map((query) => ({
        queryKey: query.queryKey,
        refetch:
          query.countPending() === 1 &&
          (query.needsRefetch || hasChanged(query)),
      }));
      if (error) rollBack(bookId, context);
      for (const { queryKey, refetch } of settled) {
        // A page left meanwhile may still be fetching the earlier status.
        if (refetch) void queryClient.cancelQueries({ queryKey });
        queryClient.invalidateQueries({
          queryKey,
          refetchType: refetch ? 'active' : 'none',
        });
      }
    },
  });
}
