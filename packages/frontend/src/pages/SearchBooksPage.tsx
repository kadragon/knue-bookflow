import LibraryAddIcon from '@mui/icons-material/LibraryAdd';
import {
  Alert,
  Box,
  CircularProgress,
  Container,
  Link,
  Pagination,
  Typography,
} from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link as RouterLink, useSearchParams } from 'react-router-dom';
import type { ExternalSearchResultItem, Library, SearchBookItem } from '../api';
import { searchBooks, searchExternalBooks } from '../api';
import { buildFromExternalItem } from '../bookRequestPayload';
import { BookDetailModal } from '../components/BookDetailModal';
import { CatalogBookActions } from '../components/CatalogCover';
import { CatalogSelector } from '../components/CatalogSelector';
import { DateLabel } from '../components/DateLabel';
import { ExternalBookCard } from '../components/ExternalBookCard';
import { FeedbackSnackbar } from '../components/FeedbackSnackbar';
import { Header } from '../components/Header';
import { PAGE_CONTAINER_PADDING_BOTTOM } from '../constants';
import { useBookRequestMutation } from '../hooks/useBookRequestMutation';
import { usePlannedLoanMutation } from '../hooks/usePlannedLoanMutation';
import { buildFromSearch, summarizeBranches } from '../plannedLoanPayload';
import NewBooksPage from './NewBooksPage';

// Trace: spec_id: SPEC-search-001, SPEC-loan-plan-001, task_id: TASK-042, TASK-043

function SearchBookCard({
  book,
  onPlan,
  isSaving,
  onImageClick,
}: {
  book: SearchBookItem;
  onPlan: (book: SearchBookItem) => void;
  isSaving: boolean;
  onImageClick: (isbn: string) => void;
}) {
  const callNumbers = [
    ...new Set(
      book.branchVolumes.map((branch) => branch.callNumber).filter(Boolean),
    ),
  ].join(', ');
  const availability = book.availability;
  const due = availability?.earliestDueDate?.split(/[T ]/)[0];
  return (
    <Box
      component="article"
      sx={{
        display: 'grid',
        gridTemplateColumns: 'min(32%, 144px) minmax(0, 1fr)',
        gap: { xs: 2, md: 3 },
        alignItems: 'start',
        borderBottom: 1,
        borderColor: 'divider',
        pb: 3,
      }}
    >
      <CatalogBookActions
        book={book}
        layout="search"
        onImageClick={onImageClick}
        onPlan={() => onPlan(book)}
        isSaving={isSaving}
      />
      <Box
        sx={{
          display: 'flex',
          flexDirection: 'column',
          gap: 0.5,
          color: 'text.secondary',
        }}
      >
        <Typography variant="h6" component="h3" sx={{ color: 'text.primary' }}>
          {book.title}
        </Typography>
        <Typography variant="body2">{book.author}</Typography>
        <Typography variant="caption">
          {[book.publisher, book.year, book.materialType]
            .filter(Boolean)
            .join(' · ')}
        </Typography>
        {book.isbn && (
          <Typography variant="caption">ISBN: {book.isbn}</Typography>
        )}
        {availability ? (
          <Typography
            variant="body2"
            sx={{
              fontWeight: 700,
              color:
                availability.status === 'available'
                  ? 'success.main'
                  : 'warning.main',
            }}
          >
            {availability.status === 'available' ? (
              `대출 가능 (${availability.availableItems}/${availability.totalItems}권)`
            ) : due ? (
              <>
                대출 중 · 반납예정 <DateLabel>{due}</DateLabel>
              </>
            ) : (
              '대출 중'
            )}
          </Typography>
        ) : (
          <Typography variant="body2">대출 가능 여부 확인 불가</Typography>
        )}
        {callNumbers && (
          <Typography variant="body2" color="text.primary">
            청구기호: {callNumbers}
          </Typography>
        )}
        {(book.library !== 'sejong' || book.branchVolumes.length > 0) && (
          <Typography variant="caption">
            {summarizeBranches(book.branchVolumes)}
          </Typography>
        )}
      </Box>
    </Box>
  );
}

const resultGrid = {
  display: 'grid',
  gridTemplateColumns: {
    xs: 'minmax(0, 1fr)',
    md: 'repeat(2, minmax(0, 1fr))',
  },
  gap: { xs: 3, md: 4 },
  mb: 3,
};

/**
 * Validates and sanitizes page parameter from URL
 * Returns 1 for invalid values (NaN, zero, negative)
 */
function validatePageParam(pageStr: string | null): number {
  const parsedPage = parseInt(pageStr || '1', 10);
  return !Number.isNaN(parsedPage) && parsedPage > 0 ? parsedPage : 1;
}

export default function SearchBooksPage() {
  const [params] = useSearchParams();
  return params.get('q')?.trim() ? <SearchResults /> : <NewBooksPage />;
}

function SearchResults() {
  const [searchParams, setSearchParams] = useSearchParams();

  const library: Library =
    searchParams.get('library') === 'sejong' ? 'sejong' : 'knue';
  const pageSize = library === 'sejong' ? 10 : 20;
  const queryParam = searchParams.get('q') || '';
  const pageParam = validatePageParam(searchParams.get('page'));
  const [searchInput, setSearchInput] = useState(queryParam);
  const [selectedIsbn, setSelectedIsbn] = useState<string | null>(null);

  // Sync input when URL changes (e.g. back button)
  useEffect(() => {
    setSearchInput(queryParam);
  }, [queryParam]);

  const summary = useRef<HTMLParagraphElement>(null);
  const offset = (pageParam - 1) * pageSize;

  const { data, isLoading, isError, isSuccess, isPlaceholderData, refetch } =
    useQuery({
      queryKey: ['search', library, queryParam, offset],
      queryFn: () => searchBooks(queryParam, pageSize, offset, library),
      enabled: !!queryParam.trim(),
      // A quick catalog round trip can leave the last successful page in memory.
      placeholderData: (previousData, previousQuery) =>
        pageParam > 1 &&
        previousQuery?.queryKey[1] === library &&
        previousQuery.queryKey[2] === queryParam
          ? previousData
          : undefined,
    });

  const {
    mutate: planMutate,
    isPending: isPlanPending,
    feedback,
    closeFeedback,
  } = usePlannedLoanMutation();

  // When the KNUE catalog has no match, fall back to Kakao so the user can
  // request a book the library does not hold. Gate on the total match count,
  // not the current page — an out-of-range page (e.g. ?page=999) has an empty
  // items array even when the library does hold the book.
  const knueEmpty =
    library === 'knue' &&
    isSuccess &&
    data.meta.totalCount === 0 &&
    !!queryParam.trim();

  const {
    data: externalData,
    isLoading: externalLoading,
    isError: externalIsError,
    isSuccess: externalSuccess,
    refetch: refetchExternal,
  } = useQuery({
    queryKey: ['externalSearch', queryParam],
    queryFn: () => searchExternalBooks(queryParam, 10, 0),
    enabled: knueEmpty,
  });

  const {
    mutate: requestMutate,
    pendingIsbns,
    feedback: requestFeedback,
    closeFeedback: closeRequestFeedback,
  } = useBookRequestMutation();

  const retrySearch = (query: string) => {
    // Submitting the same first page leaves both query keys unchanged.
    if (query === queryParam && pageParam === 1) {
      if (isError) void refetch();
      else if (knueEmpty && externalIsError) void refetchExternal();
    }
  };

  const handlePageChange = (
    _event: React.ChangeEvent<unknown>,
    page: number,
  ) => {
    setSearchParams({ library, q: queryParam, page: page.toString() });
    summary.current?.focus();
  };

  const handlePlan = (book: SearchBookItem) => {
    planMutate(buildFromSearch(book));
  };

  const handleRequest = (item: ExternalSearchResultItem) => {
    requestMutate(buildFromExternalItem(item));
  };

  // Both mutations render into one snackbar slot so the two feedback messages
  // can never stack on top of each other; 신청 wins if both are open.
  const activeFeedback = requestFeedback.open ? requestFeedback : feedback;
  const closeActiveFeedback = requestFeedback.open
    ? closeRequestFeedback
    : closeFeedback;

  const totalPages = data?.meta.totalCount
    ? Math.ceil(data.meta.totalCount / pageSize)
    : 0;

  return (
    <Box sx={{ minHeight: '100vh', bgcolor: 'background.default' }}>
      <Header title="찾기" />

      <Container maxWidth="lg" sx={{ pb: PAGE_CONTAINER_PADDING_BOTTOM }}>
        <CatalogSelector
          library={library}
          input={searchInput}
          onInput={setSearchInput}
          onSubmitQuery={retrySearch}
          onChange={(next) =>
            setSearchParams({ library: next, q: queryParam, page: '1' })
          }
        />

        <Link
          component={RouterLink}
          to={library === 'sejong' ? '/search?library=sejong' : '/search'}
          color="text.secondary"
          sx={{ mb: 1 }}
        >
          새로 들어온 책 보기
        </Link>

        {isLoading && (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 8 }}>
            <CircularProgress />
          </Box>
        )}

        {isError && (
          <Alert severity="error" sx={{ mb: 4 }}>
            검색 중 오류가 발생했습니다.
          </Alert>
        )}

        <Box role="status" aria-busy={isPlaceholderData}>
          {data && (isSuccess || data.meta.totalCount > 0) && (
            <Box sx={{ mb: 3 }}>
              <Typography
                ref={summary}
                tabIndex={-1}
                variant="body2"
                color="text.secondary"
              >
                &quot;{queryParam}&quot; 검색 결과: 총 {data.meta.totalCount}건
                {data.meta.isFuzzy && ' (일부 검색어 포함)'}
              </Typography>
              {isSuccess && !isPlaceholderData && (
                <Box sx={visuallyHidden}>
                  {totalPages > 1 && `${pageParam}페이지`}
                  {knueEmpty &&
                    externalSuccess &&
                    `외부 검색 결과 ${externalData.items.length}권 표시`}
                </Box>
              )}
            </Box>
          )}
        </Box>

        {data && (
          <>
            {data.meta.totalCount === 0 &&
              library === 'sejong' &&
              isSuccess && (
                <Typography align="center" color="text.secondary">
                  국립세종도서관에 검색 결과가 없습니다.
                </Typography>
              )}

            {knueEmpty && (
              <Box>
                <Box
                  sx={{ textAlign: 'center', py: 4, color: 'text.secondary' }}
                >
                  <Typography>학교 도서관에 없는 책이에요.</Typography>
                </Box>

                {externalLoading && (
                  <Box
                    sx={{ display: 'flex', justifyContent: 'center', py: 4 }}
                  >
                    <CircularProgress />
                  </Box>
                )}

                {externalIsError && (
                  <Alert severity="error" sx={{ mb: 4 }}>
                    도서 검색에 실패했어요. 잠시 후 다시 시도해 주세요.
                  </Alert>
                )}

                {externalData && externalData.items.length > 0 && (
                  <>
                    <Typography
                      variant="subtitle1"
                      sx={{ fontWeight: 700, mb: 2 }}
                    >
                      외부 검색 결과 · 신청 가능
                    </Typography>
                    <Box sx={resultGrid}>
                      {externalData.items.map((item) => (
                        <ExternalBookCard
                          key={item.isbn13}
                          item={item}
                          actionLabel="신청"
                          actionIcon={<LibraryAddIcon />}
                          onAction={handleRequest}
                          isSaving={pendingIsbns.includes(item.isbn13)}
                        />
                      ))}
                    </Box>
                  </>
                )}

                {externalSuccess && externalData.items.length === 0 && (
                  <Box
                    sx={{
                      textAlign: 'center',
                      py: 4,
                      color: 'text.secondary',
                    }}
                  >
                    <Typography>
                      외부 검색에서도 결과를 찾지 못했어요.
                    </Typography>
                  </Box>
                )}
              </Box>
            )}
            {data.meta.totalCount > 0 && (
              <>
                <Box sx={resultGrid}>
                  {data.items.map((book) => (
                    <SearchBookCard
                      key={book.id}
                      book={book}
                      onPlan={handlePlan}
                      isSaving={isPlanPending}
                      onImageClick={setSelectedIsbn}
                    />
                  ))}
                </Box>

                {totalPages > 1 && (
                  <Box
                    sx={{ display: 'flex', justifyContent: 'center', mt: 4 }}
                  >
                    <Pagination
                      count={totalPages}
                      page={pageParam}
                      onChange={handlePageChange}
                      color="secondary"
                      siblingCount={0}
                      sx={{
                        '& ul': { justifyContent: 'center' },
                        '& .MuiPaginationItem-root': { minWidth: 44, mx: 0 },
                      }}
                    />
                  </Box>
                )}
              </>
            )}
          </>
        )}
      </Container>

      <FeedbackSnackbar
        feedback={activeFeedback}
        onClose={closeActiveFeedback}
      />

      <BookDetailModal
        isbn={selectedIsbn}
        onClose={() => setSelectedIsbn(null)}
      />
    </Box>
  );
}
