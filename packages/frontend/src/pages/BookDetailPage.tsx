/**
 * Book Detail Page
 * Shows book information and reading notes in a two-column layout
 *
 * Trace: spec_id: SPEC-book-detail-001, task_id: TASK-030,TASK-031
 */

import type { ReadingDates } from '@knue-bookflow/shared';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import DownloadIcon from '@mui/icons-material/Download';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Container,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Snackbar,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  type BookDetailResponse,
  type BookItem,
  getBook,
  type NoteItem,
  type ReadStatus,
  updateReadingDates,
} from '../api';
import { BookCover, coverColor } from '../components/BookCover';
import { Header } from '../components/Header';
import { NoteEditor } from '../components/NoteEditor';
import { ReadStatusButtonGroup } from '../components/ReadStatusButtonGroup';
import { LIBRARY_NAMES, PAGE_CONTAINER_PADDING_BOTTOM } from '../constants';
import { proofreadInterval, useNoteEditor } from '../hooks/useNoteEditor';
import { useReadStatusMutation } from '../hooks/useReadStatusMutation';
import { loanPresentation } from '../loanStatusPresentation';
import {
  downloadMarkdown,
  formatBookNotesMarkdown,
  toMarkdownFilename,
} from '../notesMarkdown';
import { refreshQuery } from '../refreshQuery';

function formatDate(dateStr: string): string {
  return dateStr.split(' ')[0];
}

function ReadingDatesEditor({
  book,
  disabled,
}: {
  book: BookDetailResponse['book'];
  disabled: boolean;
}) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<ReadingDates | null>(null);
  const start = draft?.readingStartedOn ?? '';
  const end = draft?.readingEndedOn ?? '';
  const invalidRange = Boolean(start && end && start > end);
  const mutation = useMutation({
    mutationFn: (dates: ReadingDates) => updateReadingDates(book.dbId, dates),
    onSuccess: (dates) => {
      const queryKey = ['book', book.dbId];
      queryClient.setQueryData<BookDetailResponse>(queryKey, (detail) =>
        detail ? { ...detail, book: { ...detail.book, ...dates } } : detail,
      );
      refreshQuery(queryClient, queryKey);
      setDraft(null);
    },
  });

  return (
    <Box>
      <Stack spacing={1}>
        <Box>
          <Typography variant="caption" color="text.secondary">
            독서 시작일
          </Typography>
          <Typography variant="body2">
            {book.readingStartedOn ?? '미입력'}
          </Typography>
        </Box>
        <Box>
          <Typography variant="caption" color="text.secondary">
            독서 종료일
          </Typography>
          <Typography variant="body2">
            {book.readingEndedOn ?? '미입력'}
          </Typography>
        </Box>
        <Button
          size="small"
          sx={{ alignSelf: 'flex-start' }}
          disabled={disabled}
          onClick={() => {
            mutation.reset();
            setDraft({
              readingStartedOn: book.readingStartedOn ?? null,
              readingEndedOn: book.readingEndedOn ?? null,
            });
          }}
        >
          독서 날짜 수정
        </Button>
      </Stack>
      <Dialog
        open={draft !== null}
        onClose={() => {
          if (!mutation.isPending) setDraft(null);
        }}
        aria-labelledby="reading-dates-title"
      >
        <DialogTitle id="reading-dates-title">독서 날짜 수정</DialogTitle>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (draft && !invalidRange && !mutation.isPending)
              mutation.mutate(draft);
          }}
        >
          <DialogContent>
            <Stack spacing={2} sx={{ pt: 1 }}>
              <TextField
                label="독서 시작일"
                type="date"
                value={start}
                slotProps={{ inputLabel: { shrink: true } }}
                disabled={mutation.isPending}
                onChange={(event) =>
                  setDraft({
                    readingStartedOn: event.target.value || null,
                    readingEndedOn: end || null,
                  })
                }
              />
              <TextField
                label="독서 종료일"
                type="date"
                value={end}
                slotProps={{ inputLabel: { shrink: true } }}
                disabled={mutation.isPending}
                error={invalidRange}
                helperText={
                  invalidRange
                    ? '종료일은 시작일과 같거나 이후여야 합니다.'
                    : undefined
                }
                onChange={(event) =>
                  setDraft({
                    readingStartedOn: start || null,
                    readingEndedOn: event.target.value || null,
                  })
                }
              />
              {mutation.isError && (
                <Alert severity="error">독서 날짜를 저장하지 못했습니다.</Alert>
              )}
            </Stack>
          </DialogContent>
          <DialogActions>
            <Button
              onClick={() => setDraft(null)}
              disabled={mutation.isPending}
            >
              취소
            </Button>
            <Button
              type="submit"
              variant="contained"
              disabled={invalidRange || mutation.isPending}
            >
              저장
            </Button>
          </DialogActions>
        </form>
      </Dialog>
    </Box>
  );
}

function BookMetadata({
  book,
  disabled,
}: {
  book: BookDetailResponse['book'];
  disabled: boolean;
}) {
  const isManual = book.source === 'manual';
  const returnDate = book.showReturnDate && book.dischargeDate;
  return (
    <Stack spacing={2} sx={{ borderTop: 1, borderColor: 'divider', pt: 2 }}>
      <Typography variant="h6" component="h2">
        책 정보
      </Typography>
      <Box
        component="dl"
        sx={{
          display: 'grid',
          gridTemplateColumns: 'auto minmax(0, 1fr)',
          gap: 1,
          columnGap: 2,
          '& dt': { color: 'text.secondary' },
          '& dd': { m: 0 },
        }}
      >
        {book.publisher && (
          <>
            <dt>출판사</dt>
            <dd>{book.publisher}</dd>
          </>
        )}
        {book.pubDate && (
          <>
            <dt>출판일</dt>
            <dd>{book.pubDate}</dd>
          </>
        )}
        <dt>{isManual ? '등록일' : '대출일'}</dt>
        <dd>{formatDate(book.chargeDate)}</dd>
        {!isManual && (
          <>
            <dt>{returnDate ? '반납일' : '반납 예정일'}</dt>
            <dd>{formatDate(returnDate || book.dueDate)}</dd>
          </>
        )}
      </Box>
      {isManual && (
        <ReadingDatesEditor key={book.dbId} book={book} disabled={disabled} />
      )}
      {book.description && (
        <Box>
          <Typography color="text.secondary" gutterBottom>
            책 소개
          </Typography>
          <Typography sx={{ whiteSpace: 'pre-line' }}>
            {book.description}
          </Typography>
        </Box>
      )}
    </Stack>
  );
}

function LoanSummary({ book }: { book: BookItem }) {
  const loan = loanPresentation(book);
  return (
    <Box>
      {loan ? (
        <Stack
          direction="row"
          useFlexGap
          sx={{
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 1,
          }}
        >
          <Typography
            variant="h5"
            component="p"
            sx={{
              fontSize: 24,
              fontWeight: 800,
              color: loan.manualReturn ? 'primary.main' : 'text.primary',
            }}
          >
            {loan.countdown}
          </Typography>
          <Typography variant="body2">
            {loan.date} {loan.action}
          </Typography>
        </Stack>
      ) : (
        <Typography variant="h6" component="p">
          {book.source === 'manual' ? '직접 등록' : '반납 완료'}
        </Typography>
      )}
      {book.library && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
          {LIBRARY_NAMES[book.library]}
          {/* Sejong imports leave the renewal count at its database default. */}
          {book.library === 'knue' || book.renewCount > 0
            ? ` · 연장 ${book.renewCount}회`
            : null}
          {book.loanOrdinal && book.loanOrdinal > 1
            ? ` · ${book.loanOrdinal}번째 대여`
            : null}
        </Typography>
      )}
    </Box>
  );
}

function NotesPanel({
  book,
  bookId,
  notes,
  showEmptyState,
}: {
  book: BookItem;
  bookId: number;
  notes: NoteItem[];
  showEmptyState: boolean;
}) {
  const editor = useNoteEditor(bookId);
  const { error } = editor;

  const handleExportMarkdown = () => {
    downloadMarkdown(
      toMarkdownFilename(book.title),
      formatBookNotesMarkdown(book, notes),
    );
  };

  return (
    <Stack spacing={1}>
      <Box
        sx={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
        }}
      >
        <Typography variant="h6" component="h2">
          메모
          {(showEmptyState || notes.length > 0) && ` ${notes.length}개`}
        </Typography>
        {notes.length > 0 && (
          <Tooltip
            describeChild
            title="개인 메모가 담긴 파일입니다. 공개 저장소에 올리지 마세요."
          >
            <Button
              size="small"
              startIcon={<DownloadIcon />}
              onClick={handleExportMarkdown}
            >
              Markdown 다운로드
            </Button>
          </Tooltip>
        )}
      </Box>

      {error && (
        <Alert severity="error">
          {error instanceof Error ? error.message : '오류가 발생했습니다.'}
        </Alert>
      )}

      <NoteEditor
        editor={editor}
        notes={notes}
        showEmptyState={showEmptyState}
      />
    </Stack>
  );
}

// Main Page Component
export default function BookDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const bookId = parseInt(id || '0', 10);

  const [notification, setNotification] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const { data, isLoading, isError, isSuccess } = useQuery({
    queryKey: ['book', bookId],
    queryFn: () => getBook(bookId),
    refetchInterval: proofreadInterval,
    enabled: bookId > 0,
    // A failed or early midnight read can recover on focus once stale.
    staleTime: 30 * 1000,
  });

  const readStatusMutation = useReadStatusMutation({
    onError: () =>
      setNotification({
        type: 'error',
        message: '독서 상태 변경에 실패했습니다.',
      }),
  });

  const handleReadStatusChange = (readStatus: ReadStatus) => {
    readStatusMutation.mutate({ bookId, readStatus });
  };

  // Clear notification after 5 seconds
  useEffect(() => {
    if (notification) {
      const timer = setTimeout(() => {
        setNotification(null);
      }, 5000);
      return () => clearTimeout(timer);
    }
  }, [notification]);

  const book = data?.book;
  const field = book && coverColor(book.title, book.author);

  if (!bookId) {
    return (
      <>
        <Header title="책 상세" />
        <Container maxWidth="lg" sx={{ py: 4 }}>
          <Alert severity="error">잘못된 책 ID입니다.</Alert>
        </Container>
      </>
    );
  }

  return (
    <Box sx={{ minHeight: '100vh', bgcolor: 'background.default' }}>
      <Box
        sx={(theme) => ({
          [theme.breakpoints.down('md')]: {
            ...field,
            '& .MuiIconButton-root': { color: 'inherit' },
          },
        })}
      >
        <Header
          title="책 상세"
          leading={
            <IconButton
              onClick={() => navigate('/')}
              color="inherit"
              aria-label="내 책장으로 돌아가기"
            >
              <ArrowBackIcon />
            </IconButton>
          }
        />
      </Box>

      <Container
        maxWidth="lg"
        sx={{ px: { xs: 2.5, md: 3 }, pb: PAGE_CONTAINER_PADDING_BOTTOM }}
      >
        {isLoading && (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 8 }}>
            <CircularProgress />
          </Box>
        )}

        {isError && (
          <Alert severity="error" sx={{ mb: 4 }}>
            책 정보를 불러오지 못했습니다.
          </Alert>
        )}

        {book && (
          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: {
                xs: 'minmax(0, 1fr)',
                md: 'minmax(0, 2fr) minmax(0, 3fr)',
              },
              gridTemplateRows: { md: 'auto 1fr' },
              gap: { xs: 2.5, md: 4 },
              mt: { md: 3 },
            }}
          >
            <Stack
              spacing={2}
              sx={{
                ...field,
                mx: { xs: -2.5, md: 0 },
                p: 3,
                pt: { xs: 0, md: 4 },
                borderRadius: { md: 2 },
                textAlign: 'center',
                wordBreak: 'keep-all',
              }}
            >
              <Box
                sx={{
                  width: { xs: 128, md: 188 },
                  maxWidth: '100%',
                  alignSelf: 'center',
                  display: 'flex',
                }}
              >
                <BookCover book={book} fit="contain" />
              </Box>
              <Box>
                <Typography
                  variant="h4"
                  component="h2"
                  sx={{ fontSize: { xs: 25, md: 28 }, mb: 0.5 }}
                >
                  {book.title}
                </Typography>
                <Typography>{book.author}</Typography>
              </Box>
            </Stack>
            <Stack
              spacing={2}
              sx={{ gridRow: { md: '1 / 3' }, gridColumn: { md: 2 } }}
            >
              <LoanSummary book={book} />
              <ReadStatusButtonGroup
                readStatus={book.readStatus}
                onReadStatusChange={handleReadStatusChange}
                size="large"
                disabled={readStatusMutation.isPending}
              />
              <NotesPanel
                key={bookId}
                book={book}
                bookId={bookId}
                notes={data.notes}
                showEmptyState={isSuccess}
              />
            </Stack>
            <BookMetadata book={book} disabled={readStatusMutation.isPending} />
          </Box>
        )}
      </Container>

      <Snackbar
        open={!!notification}
        autoHideDuration={5000}
        onClose={() => setNotification(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert
          onClose={() => setNotification(null)}
          severity={notification?.type}
          variant="filled"
          sx={{ width: '100%' }}
        >
          {notification?.message}
        </Alert>
      </Snackbar>
    </Box>
  );
}
