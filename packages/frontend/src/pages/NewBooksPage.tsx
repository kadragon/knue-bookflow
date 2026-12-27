import AutoStoriesIcon from '@mui/icons-material/AutoStories';
import FilterAltOutlined from '@mui/icons-material/FilterAltOutlined';
import RefreshIcon from '@mui/icons-material/Refresh';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Container,
  IconButton,
  Link,
  MenuItem,
  Select,
  Typography,
} from '@mui/material';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Link as RouterLink,
  useLocation,
  useMatch,
  useNavigate,
  useSearchParams,
} from 'react-router-dom';
import {
  getNewBooks,
  type Library,
  type NewBookItem,
  type NewBooksResponse,
} from '../api';
import { BookDetailModal } from '../components/BookDetailModal';
import { CatalogBookActions } from '../components/CatalogCover';
import { CatalogSelector } from '../components/CatalogSelector';
import { FeedbackSnackbar } from '../components/FeedbackSnackbar';
import { Header } from '../components/Header';
import { PAGE_CONTAINER_PADDING_BOTTOM } from '../constants';
import { usePlannedLoanMutation } from '../hooks/usePlannedLoanMutation';
import { buildFromNewBook } from '../plannedLoanPayload';

// Trace: spec_id: SPEC-new-books-001, SPEC-loan-plan-001, task_id: TASK-new-books, TASK-043, TASK-066

function useNewBooks(library: Library, days: number) {
  const max = library === 'sejong' ? 10 : 50;
  return useInfiniteQuery({
    queryKey: ['newBooks', library, days, max],
    queryFn: ({ pageParam }: { pageParam: number }) =>
      getNewBooks(days, max, pageParam, library),
    staleTime: 1000 * 60 * 5, // 5 minutes
    getNextPageParam: (lastPage: NewBooksResponse) => {
      return lastPage.meta.hasMore
        ? lastPage.meta.offset + lastPage.meta.max
        : undefined;
    },
    initialPageParam: 0,
  });
}

function EmptyState({ filtered }: { filtered: boolean }) {
  return (
    <Box sx={{ textAlign: 'center', py: 8, color: 'text.secondary' }}>
      <AutoStoriesIcon sx={{ fontSize: 48, mb: 2, opacity: 0.5 }} />
      <Typography>
        {filtered
          ? '불러온 도서 중 일치하는 책이 없습니다.'
          : '해당 기간에 신착 도서가 없습니다.'}
      </Typography>
    </Box>
  );
}

export default function NewBooksPage() {
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const library = params.get('library') === 'sejong' ? 'sejong' : 'knue';
  const filterArrivals = !!useMatch('/new-books');
  const location = useLocation();
  const navigate = useNavigate();
  const draft: { days: number; search: string } | null = filterArrivals
    ? location.state
    : null;
  const [period, setDays] = useState(draft?.days ?? 30);
  const days = library === 'sejong' && period === 180 ? 30 : period;
  const [search, setSearch] = useState(draft?.search ?? '');
  useEffect(() => {
    // Consume the draft once so a reload or Back cannot restore discarded text.
    if (draft) navigate(location, { replace: true, state: null });
  }, [draft, location, navigate]);

  const [selectedIsbn, setSelectedIsbn] = useState<string | null>(null);
  const {
    data,
    isLoading,
    isSuccess,
    isError,
    isFetchNextPageError,
    refetch,
    fetchNextPage,
    hasNextPage,
    isFetching,
    isFetchingNextPage,
  } = useNewBooks(library, days);
  const {
    mutate: planMutate,
    isPending: isPlanPending,
    feedback,
    closeFeedback,
  } = usePlannedLoanMutation();

  // Filtering can unmount the trigger without changing the query.
  const observeLoadMore = useCallback(
    (trigger: HTMLDivElement | null) => {
      if (!trigger || isFetching || isError) return;

      const observer = new IntersectionObserver(
        ([entry]) => {
          if (entry.isIntersecting) void fetchNextPage();
        },
        { threshold: 0.1 },
      );
      observer.observe(trigger);
      return () => observer.disconnect();
    },
    [fetchNextPage, isFetching, isError],
  );

  // Merge all pages data
  const allBooks = useMemo(() => {
    return data?.pages.flatMap((page) => page.items) ?? [];
  }, [data]);

  const filteredBooks = useMemo(() => {
    if (!allBooks.length) return [];
    if (!filterArrivals || !search.trim()) return allBooks;

    const searchLower = search.trim().toLowerCase();
    return allBooks.filter(
      (book) =>
        book.title.toLowerCase().includes(searchLower) ||
        book.author.toLowerCase().includes(searchLower) ||
        book.publisher?.toLowerCase().includes(searchLower) ||
        book.isbn?.toLowerCase().includes(searchLower),
    );
  }, [allBooks, filterArrivals, search]);

  const handlePlan = (book: NewBookItem) => {
    planMutate(buildFromNewBook(book));
  };

  return (
    <Box sx={{ minHeight: '100vh', bgcolor: 'background.default' }}>
      <Header
        title="찾기"
        actions={
          <IconButton
            onClick={() => void refetch({ cancelRefetch: false })}
            disabled={isFetching}
            color="inherit"
            aria-label="신착 도서 새로고침"
          >
            <RefreshIcon />
          </IconButton>
        }
      />

      <Container maxWidth="lg" sx={{ pb: PAGE_CONTAINER_PADDING_BOTTOM }}>
        <CatalogSelector
          library={library}
          input={search}
          onInput={setSearch}
          filterArrivals={filterArrivals}
          onChange={(next) => {
            // A cached infinite query would restore every previously loaded page.
            queryClient.removeQueries({ queryKey: ['newBooks', next] });
            if (next === 'sejong' && days === 180) setDays(30);
            setParams({ library: next });
          }}
        />

        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 1,
            mb: 1.5,
            flexWrap: 'wrap',
          }}
        >
          <Typography variant="h6" component="h2">
            {filterArrivals ? (
              '새로 들어온 책'
            ) : (
              <Link
                component={RouterLink}
                state={{ days, search }}
                to={
                  library === 'sejong'
                    ? '/new-books?library=sejong'
                    : '/new-books'
                }
                color="inherit"
                underline="hover"
                sx={{ gap: 0.5 }}
              >
                새로 들어온 책
                <FilterAltOutlined fontSize="small" />
              </Link>
            )}
          </Typography>
          <Select
            value={days}
            size="small"
            inputProps={{ 'aria-label': '기간' }}
            MenuProps={{ sx: { '& .MuiMenuItem-root': { minHeight: 44 } } }}
            onChange={(e) => setDays(Number(e.target.value))}
            sx={{ borderRadius: 999, color: 'text.secondary' }}
          >
            <MenuItem value={30}>최근 30일</MenuItem>
            <MenuItem value={60}>최근 60일</MenuItem>
            <MenuItem value={90}>최근 90일</MenuItem>
            {library === 'knue' && <MenuItem value={180}>최근 180일</MenuItem>}
          </Select>
        </Box>
        {filterArrivals && (
          <Box role="status">
            {data?.pages[0]?.meta && (
              <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                {data.pages[0].meta.fromDate} ~ {data.pages[0].meta.toDate} (
                {data.pages[0].meta.totalCount}권 중 {filteredBooks.length}권
                표시)
              </Typography>
            )}
          </Box>
        )}
        {library === 'sejong' && filteredBooks.length > 0 && (
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            대출 가능 여부 확인 불가
          </Typography>
        )}

        {/* Loading state */}
        {isLoading && (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 8 }}>
            <CircularProgress />
          </Box>
        )}

        {/* Error state */}
        {isError && !isFetchNextPageError && (
          <Alert severity="error" sx={{ mb: 4 }}>
            신착 도서 목록을 불러오지 못했습니다.
          </Alert>
        )}

        {/* Empty state */}
        {isSuccess && filteredBooks.length === 0 && (
          <EmptyState filtered={allBooks.length > 0} />
        )}

        {/* Book grid */}
        {!isLoading && filteredBooks.length > 0 && (
          <>
            <Box
              sx={{
                display: 'grid',
                gridTemplateColumns: {
                  xs: 'repeat(3, minmax(0, 1fr))',
                  sm: 'repeat(4, minmax(0, 1fr))',
                  md: 'repeat(6, minmax(0, 1fr))',
                  lg: 'repeat(7, minmax(0, 1fr))',
                },
                columnGap: { xs: 1.5, md: 3 },
                rowGap: 3,
              }}
            >
              {filteredBooks.map((book) => (
                <CatalogBookActions
                  key={book.id}
                  book={book}
                  layout="new"
                  onPlan={() => handlePlan(book)}
                  isSaving={isPlanPending}
                  onImageClick={setSelectedIsbn}
                >
                  <Typography
                    component="h3"
                    variant="body2"
                    title={book.title}
                    sx={{
                      fontWeight: 700,
                      display: '-webkit-box',
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden',
                    }}
                  >
                    {book.title}
                  </Typography>
                </CatalogBookActions>
              ))}
            </Box>

            {/* Infinite scroll trigger */}
            {hasNextPage && !isFetchNextPageError && (
              <Box
                ref={observeLoadMore}
                sx={{ display: 'flex', justifyContent: 'center', py: 4 }}
              >
                {isFetchingNextPage && <CircularProgress />}
              </Box>
            )}
          </>
        )}

        {isFetchNextPageError && (
          <Alert
            severity="error"
            sx={{ mt: 2 }}
            action={
              <Button
                color="inherit"
                size="small"
                sx={{ whiteSpace: 'nowrap' }}
                loading={isFetchingNextPage}
                onClick={() => void fetchNextPage({ cancelRefetch: false })}
              >
                다시 시도
              </Button>
            }
          >
            다음 페이지를 불러오지 못했습니다.
          </Alert>
        )}
      </Container>

      <FeedbackSnackbar feedback={feedback} onClose={closeFeedback} />

      <BookDetailModal
        isbn={selectedIsbn}
        onClose={() => setSelectedIsbn(null)}
      />
    </Box>
  );
}
