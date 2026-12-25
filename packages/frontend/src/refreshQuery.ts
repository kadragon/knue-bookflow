import type { QueryClient, QueryKey } from '@tanstack/react-query';

/**
 * Refetch a query after a write. `invalidateQueries` alone keeps a load that is
 * still running when the query has no data yet or no page shows it, and that
 * load would mark its answer from before the write as fresh. Stop it first.
 */
export function refreshQuery(queryClient: QueryClient, queryKey: QueryKey) {
  void queryClient.cancelQueries({ queryKey });
  void queryClient.invalidateQueries({ queryKey });
}
