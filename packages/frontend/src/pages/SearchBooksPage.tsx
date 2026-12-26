import {
  BookmarkAdd as BookmarkAddIcon,
  LibraryAdd as LibraryAddIcon,
  Search as SearchIcon,
} from '@mui/icons-material';
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  Card,
  CardContent,
  CardMedia,
  Chip,
  CircularProgress,
  Container,
  InputAdornment,
  Pagination,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { ExternalSearchResultItem, Library, SearchBookItem } from '../api';
import { searchBooks, searchExternalBooks } from '../api';
import { buildFromExternalItem } from '../bookRequestPayload';
import { BookDetailModal } from '../components/BookDetailModal';
import { CatalogSelector } from '../components/CatalogSelector';
import { ExternalBookCard } from '../components/ExternalBookCard';
import { FeedbackSnackbar } from '../components/FeedbackSnackbar';
import { Header } from '../components/Header';
import { PAGE_CONTAINER_PADDING_BOTTOM } from '../constants';
import { useBookRequestMutation } from '../hooks/useBookRequestMutation';
import { usePlannedLoanMutation } from '../hooks/usePlannedLoanMutation';
import { buildFromSearch } from '../plannedLoanPayload';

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
  const branchInfo =
    book.branchVolumes.length > 0
      ? book.branchVolumes
          .filter((bv) => bv.branchName && bv.volumes !== undefined)
          .map((bv) => `${bv.branchName} (${bv.volumes})`)
          .join(', ') || '소장 정보 없음'
      : '소장 정보 없음';

  const callNumbersDisplay = [
    ...new Set(
      book.branchVolumes
        .filter((bv) => bv.callNumber)
        .map((bv) => bv.callNumber as string),
    ),
  ].join(', ');

  /**
   * Format due date for display
   */
  const formatDueDate = (date: string | null): string | null => {
    if (!date) return null;
    // If already in YYYY-MM-DD format, return as-is
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
    // Otherwise extract date part
    return date.split('T')[0] || date.split(' ')[0] || date;
  };

  const renderAvailability = () => {
    const availability = book.availability;
    if (!availability) {
      return book.library === 'sejong' ? (
        <Typography variant="caption" color="text.secondary">
          대출 가능 여부 확인 불가
        </Typography>
      ) : null;
    }

    if (availability.status === 'available') {
      return (
        <Chip
          label={`대출 가능 (${availability.availableItems}/${availability.totalItems}권)`}
          size="small"
          color="success"
          sx={{ mt: 0.5 }}
        />
      );
    }

    const due = formatDueDate(availability.earliestDueDate);
    const label = due ? `대출 중 · 반납예정 ${due}` : '대출 중';

    return <Chip label={label} size="small" color="warning" sx={{ mt: 0.5 }} />;
  };

  return (
    <Card variant="outlined" sx={{ display: 'flex', minHeight: 180 }}>
      <ButtonBase
        sx={{
          width: 120,
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          bgcolor: 'background.paper',
          p: 2,
          borderRadius: 1,
          '&:focus-visible': {
            outline: '2px solid',
            outlineColor: 'primary.main',
            outlineOffset: 2,
          },
        }}
        onClick={() => {
          if (book.isbn) {
            onImageClick(book.isbn);
          }
        }}
        aria-label={`${book.title} 상세 보기`}
        disabled={!book.isbn}
      >
        {book.coverUrl ? (
          <CardMedia
            component="img"
            image={book.coverUrl}
            alt={book.title}
            sx={{
              width: '100%',
              height: '100%',
              objectFit: 'contain',
              borderRadius: 1,
              transition: 'transform 0.2s',
              '&:hover': book.isbn
                ? {
                    transform: 'scale(1.05)',
                  }
                : {},
            }}
          />
        ) : (
          <Box
            sx={{
              width: '100%',
              height: '100%',
              borderRadius: 1,
              bgcolor: 'action.hover',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Typography variant="caption" color="text.secondary" align="center">
              No Cover
            </Typography>
          </Box>
        )}
      </ButtonBase>
      <CardContent
        sx={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 0.5 }}
      >
        <Typography
          variant="h6"
          component="h3"
          sx={{ fontSize: '1rem', fontWeight: 600 }}
        >
          {book.title}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {book.author}
        </Typography>
        {book.publisher && (
          <Typography variant="caption" color="text.secondary">
            {book.publisher}
            {book.year && ` · ${book.year}`}
          </Typography>
        )}
        {book.isbn && (
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{ display: 'block' }}
          >
            ISBN: {book.isbn}
          </Typography>
        )}
        {callNumbersDisplay && (
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{ display: 'block', mt: 0.5 }}
          >
            청구기호: {callNumbersDisplay}
          </Typography>
        )}
        <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', mt: 0.5 }}>
          {book.materialType && (
            <Chip label={book.materialType} size="small" variant="outlined" />
          )}
          {book.library !== 'sejong' && (
            <Chip
              label={branchInfo}
              size="small"
              color="primary"
              variant="outlined"
            />
          )}
        </Stack>

        <Box sx={{ mt: 0.5 }}>{renderAvailability()}</Box>

        <Button
          variant="outlined"
          startIcon={<BookmarkAddIcon />}
          onClick={() => onPlan(book)}
          disabled={isSaving}
          sx={{ alignSelf: 'flex-start', mt: 1 }}
        >
          대출 예정
        </Button>
      </CardContent>
    </Card>
  );
}

/**
 * Validates and sanitizes page parameter from URL
 * Returns 1 for invalid values (NaN, zero, negative)
 */
function validatePageParam(pageStr: string | null): number {
  const parsedPage = parseInt(pageStr || '1', 10);
  return !Number.isNaN(parsedPage) && parsedPage > 0 ? parsedPage : 1;
}

export default function SearchBooksPage() {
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

  const offset = (pageParam - 1) * pageSize;

  const { data, isLoading, isError, isSuccess, refetch } = useQuery({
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

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const query = searchInput.trim();
    if (!query) return;

    // Submitting the same first page leaves both query keys unchanged.
    if (query === queryParam && pageParam === 1) {
      if (isError) void refetch();
      else if (knueEmpty && externalIsError) void refetchExternal();
    }
    setSearchParams({ library, q: query, page: '1' });
  };

  const handlePageChange = (
    _event: React.ChangeEvent<unknown>,
    page: number,
  ) => {
    setSearchParams({ library, q: queryParam, page: page.toString() });
    window.scrollTo({ top: 0, behavior: 'smooth' });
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
      <Header title="도서 검색" />

      <Container maxWidth="lg" sx={{ pb: PAGE_CONTAINER_PADDING_BOTTOM }}>
        <CatalogSelector
          library={library}
          onChange={(next) =>
            setSearchParams({ library: next, q: queryParam, page: '1' })
          }
        />
        <Box component="form" onSubmit={handleSearch} sx={{ mb: 4, mt: 3 }}>
          <TextField
            fullWidth
            autoFocus
            label="검색"
            placeholder="제목, 저자, ISBN 등으로 검색"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            variant="outlined"
            size="medium"
            slotProps={{
              input: {
                startAdornment: (
                  <InputAdornment position="start">
                    <SearchIcon />
                  </InputAdornment>
                ),
                endAdornment: (
                  <InputAdornment position="end">
                    <Button
                      variant="contained"
                      type="submit"
                      disabled={!searchInput.trim()}
                      sx={{ minWidth: 80 }}
                    >
                      검색
                    </Button>
                  </InputAdornment>
                ),
              },
            }}
          />
        </Box>

        {queryParam === '' && (
          <Box sx={{ textAlign: 'center', py: 8, color: 'text.secondary' }}>
            <SearchIcon sx={{ fontSize: 64, opacity: 0.3, mb: 2 }} />
            <Typography variant="h6" gutterBottom>
              도서관 자료를 검색하세요
            </Typography>
            <Typography variant="body2">
              제목, 저자, ISBN 등으로 검색할 수 있습니다
            </Typography>
          </Box>
        )}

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

        {data && (
          <>
            {(isSuccess || data.meta.totalCount > 0) && (
              <Box sx={{ mb: 3 }}>
                <Typography variant="body2" color="text.secondary">
                  &quot;{queryParam}&quot; 검색 결과: 총 {data.meta.totalCount}
                  건{data.meta.isFuzzy && ' (일부 검색어 포함)'}
                </Typography>
              </Box>
            )}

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
                    <Stack spacing={2} sx={{ mb: 4 }}>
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
                    </Stack>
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
                <Stack spacing={2} sx={{ mb: 4 }}>
                  {data.items.map((book) => (
                    <SearchBookCard
                      key={book.id}
                      book={book}
                      onPlan={handlePlan}
                      isSaving={isPlanPending}
                      onImageClick={setSelectedIsbn}
                    />
                  ))}
                </Stack>

                {totalPages > 1 && (
                  <Box
                    sx={{ display: 'flex', justifyContent: 'center', mt: 4 }}
                  >
                    <Pagination
                      count={totalPages}
                      page={pageParam}
                      onChange={handlePageChange}
                      color="primary"
                      size="large"
                      showFirstButton
                      showLastButton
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
