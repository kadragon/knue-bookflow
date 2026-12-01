/**
 * Book Detail Page
 * Shows book information and reading notes in a two-column layout
 *
 * Trace: spec_id: SPEC-book-detail-001, task_id: TASK-030,TASK-031
 */

import type { ReadingDates } from '@knue-bookflow/shared';
import {
  ArrowBack as ArrowBackIcon,
  Delete as DeleteIcon,
  Download as DownloadIcon,
  Edit as EditIcon,
} from '@mui/icons-material';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Container,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Divider,
  IconButton,
  Paper,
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
  type ApiResponse,
  type BookDetailResponse,
  type BookItem,
  createNote,
  deleteNote,
  getBook,
  type NoteItem,
  type ReadStatus,
  updateNote,
  updateReadingDates,
  updateReadStatus,
} from '../api';
import { Header } from '../components/Header';
import { ReadStatusButtonGroup } from '../components/ReadStatusButtonGroup';
import { PAGE_CONTAINER_PADDING_BOTTOM } from '../constants';
import {
  formatDdayLabel,
  getLoanStatusChip,
  shouldShowDdayChip,
} from '../loanStatusPresentation';
import {
  downloadMarkdown,
  formatBookNotesMarkdown,
  toMarkdownFilename,
} from '../notesMarkdown';
import {
  patchBookDetailReadStatus,
  patchBooksReadStatus,
} from '../optimisticReadStatus';
import { NOTES_LIST_SX } from './bookDetailLayout';

function formatDate(dateStr: string): string {
  return dateStr.split(' ')[0];
}

// Confirm Dialog Component
interface ConfirmDialogProps {
  open: boolean;
  message: string;
  onConfirm: () => void;
  onCancel: () => void;
}

function ConfirmDialog({
  open,
  message,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <Dialog open={open} onClose={onCancel}>
      <DialogTitle>확인</DialogTitle>
      <DialogContent>
        <DialogContentText>{message}</DialogContentText>
      </DialogContent>
      <DialogActions>
        <Button onClick={onCancel} color="inherit">
          취소
        </Button>
        <Button onClick={onConfirm} color="error" variant="contained" autoFocus>
          삭제
        </Button>
      </DialogActions>
    </Dialog>
  );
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
      void queryClient.invalidateQueries({ queryKey });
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

// Book Info Panel (Left Side)
function BookInfoPanel({
  book,
  onReadStatusChange,
  isUpdating,
}: {
  book: BookDetailResponse['book'];
  onReadStatusChange: (readStatus: ReadStatus) => void;
  isUpdating: boolean;
}) {
  const statusChip = getLoanStatusChip(
    book.loanState,
    book.dueStatus,
    book.source,
  );
  const isManual = book.source === 'manual';

  return (
    <Paper variant="outlined" sx={{ p: 3, height: '100%' }}>
      <Stack spacing={3}>
        {/* Cover Image */}
        <Box sx={{ display: 'flex', justifyContent: 'center' }}>
          {book.coverUrl ? (
            <Box
              component="img"
              src={book.coverUrl}
              alt={book.title}
              sx={{
                width: '100%',
                maxWidth: 200,
                borderRadius: 1,
                boxShadow: 2,
              }}
            />
          ) : (
            <Box
              sx={{
                width: 200,
                height: 280,
                borderRadius: 1,
                bgcolor: 'action.hover',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Typography variant="caption" color="text.secondary">
                No Cover
              </Typography>
            </Box>
          )}
        </Box>

        {/* Title and Author */}
        <Box>
          <Typography variant="h5" sx={{ fontWeight: 'bold' }} gutterBottom>
            {book.title}
          </Typography>
          <Typography variant="subtitle1" color="text.secondary">
            {book.author}
          </Typography>
        </Box>

        <Divider />

        {/* Book Details */}
        <Stack spacing={2}>
          {book.publisher && (
            <Box>
              <Typography variant="caption" color="text.secondary">
                출판사
              </Typography>
              <Typography variant="body2">{book.publisher}</Typography>
            </Box>
          )}

          {book.pubDate && (
            <Box>
              <Typography variant="caption" color="text.secondary">
                출판일
              </Typography>
              <Typography variant="body2">{book.pubDate}</Typography>
            </Box>
          )}

          <Box>
            <Typography variant="caption" color="text.secondary">
              대출 상태
            </Typography>
            <Stack direction="row" spacing={1} sx={{ mt: 0.5 }}>
              <Chip
                label={statusChip.label}
                color={statusChip.color}
                size="small"
              />
              {book.renewCount > 0 && (
                <Chip
                  label={`연장 ${book.renewCount}회`}
                  color="primary"
                  size="small"
                  variant="outlined"
                />
              )}
              {shouldShowDdayChip(book.loanState, book.source) && (
                <Chip
                  label={formatDdayLabel(book.daysLeft)}
                  size="small"
                  variant="outlined"
                />
              )}
            </Stack>
          </Box>

          <Box>
            <Typography variant="caption" color="text.secondary">
              {isManual ? '등록일' : '대출일'}
            </Typography>
            <Typography variant="body2">
              {formatDate(book.chargeDate)}
            </Typography>
          </Box>

          {isManual ? (
            <ReadingDatesEditor
              key={book.dbId}
              book={book}
              disabled={isUpdating}
            />
          ) : (
            <Box>
              <Typography variant="caption" color="text.secondary">
                반납 예정일
              </Typography>
              <Typography variant="body2">
                {formatDate(book.dueDate)}
              </Typography>
            </Box>
          )}
        </Stack>

        <Divider />

        {/* Description */}
        {book.description && (
          <Box>
            <Typography variant="caption" color="text.secondary">
              책 소개
            </Typography>
            <Typography
              variant="body2"
              sx={{
                mt: 0.5,
                maxHeight: 200,
                overflow: 'auto',
                lineHeight: 1.6,
              }}
            >
              {book.description}
            </Typography>
          </Box>
        )}

        {/* Completion Toggle */}
        <ReadStatusButtonGroup
          readStatus={book.readStatus}
          onReadStatusChange={onReadStatusChange}
          size="large"
          disabled={isUpdating}
        />
      </Stack>
    </Paper>
  );
}

// Notes Panel (Right Side)
function NotesPanel({
  book,
  bookId,
  notes,
  onNotesChanged,
}: {
  book: BookItem;
  bookId: number;
  notes: NoteItem[];
  onNotesChanged: () => void;
}) {
  const queryClient = useQueryClient();
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingNote, setEditingNote] = useState<NoteItem | null>(null);
  const [formData, setFormData] = useState({ pageNumber: '', content: '' });
  const [deleteConfirmId, setDeleteConfirmId] = useState<number | null>(null);

  // Shared query invalidation logic
  const invalidateQueries = () => {
    queryClient.invalidateQueries({ queryKey: ['book', bookId] });
    queryClient.invalidateQueries({ queryKey: ['notes', bookId] });
    queryClient.invalidateQueries({ queryKey: ['books'] });
    onNotesChanged();
  };

  // Create note mutation
  const createMutation = useMutation({
    mutationFn: (data: { page_number: number | null; content: string }) =>
      createNote(bookId, data),
    onSuccess: () => {
      invalidateQueries();
      setFormData({ pageNumber: '', content: '' });
      setIsFormOpen(false);
    },
  });

  // Update note mutation
  const updateMutation = useMutation({
    mutationFn: ({
      noteId,
      data,
    }: {
      noteId: number;
      data: { page_number: number | null; content: string };
    }) => updateNote(noteId, data),
    onSuccess: () => {
      invalidateQueries();
      setFormData({ pageNumber: '', content: '' });
      setIsFormOpen(false);
      setEditingNote(null);
    },
  });

  // Delete note mutation
  const deleteMutation = useMutation({
    mutationFn: (noteId: number) => deleteNote(noteId),
    onSuccess: () => {
      invalidateQueries();
      setDeleteConfirmId(null);
    },
  });

  const isSaving = createMutation.isPending || updateMutation.isPending;
  const error =
    createMutation.error || updateMutation.error || deleteMutation.error;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.content.trim()) return;

    const data = {
      page_number: formData.pageNumber ? Number(formData.pageNumber) : null,
      content: formData.content.trim(),
    };

    if (editingNote) {
      updateMutation.mutate({ noteId: editingNote.id, data });
    } else {
      createMutation.mutate(data);
    }
  };

  const handleEdit = (note: NoteItem) => {
    setEditingNote(note);
    setFormData({
      pageNumber: String(note.pageNumber ?? ''),
      content: note.content,
    });
    setIsFormOpen(true);
  };

  const handleCancel = () => {
    setIsFormOpen(false);
    setEditingNote(null);
    setFormData({ pageNumber: '', content: '' });
  };

  const handleDeleteClick = (noteId: number) => {
    setDeleteConfirmId(noteId);
  };

  const handleDeleteConfirm = () => {
    if (deleteConfirmId !== null) {
      deleteMutation.mutate(deleteConfirmId);
    }
  };

  const handleDeleteCancel = () => {
    setDeleteConfirmId(null);
  };

  const handleExportMarkdown = () => {
    downloadMarkdown(
      toMarkdownFilename(book.title),
      formatBookNotesMarkdown(book, notes),
    );
  };

  return (
    <Paper variant="outlined" sx={{ p: 3, height: '100%' }}>
      <Stack spacing={3}>
        <Box
          sx={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <Typography variant="h6" sx={{ fontWeight: 'bold' }}>
            독서 노트 ({notes.length})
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

        {/* Add Note Form */}
        {isFormOpen ? (
          <Paper variant="outlined" sx={{ p: 2 }}>
            <form onSubmit={handleSubmit}>
              <Stack spacing={2}>
                <TextField
                  fullWidth
                  label="페이지 (선택)"
                  type="number"
                  value={formData.pageNumber}
                  onChange={(e) =>
                    setFormData({ ...formData, pageNumber: e.target.value })
                  }
                  size="small"
                  slotProps={{ htmlInput: { min: 1 } }}
                />
                <TextField
                  fullWidth
                  label="내용"
                  multiline
                  rows={4}
                  value={formData.content}
                  onChange={(e) =>
                    setFormData({ ...formData, content: e.target.value })
                  }
                  required
                />
                <Box
                  sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1 }}
                >
                  <Button onClick={handleCancel} color="inherit">
                    취소
                  </Button>
                  <Button type="submit" variant="contained" disabled={isSaving}>
                    {isSaving ? '저장 중…' : editingNote ? '수정' : '추가'}
                  </Button>
                </Box>
              </Stack>
            </form>
          </Paper>
        ) : (
          <Button
            fullWidth
            variant="outlined"
            onClick={() => setIsFormOpen(true)}
            sx={{ borderStyle: 'dashed', py: 2 }}
          >
            + 노트 추가
          </Button>
        )}

        {/* Notes List */}
        {notes.length === 0 ? (
          <Box sx={{ textAlign: 'center', py: 4, color: 'text.secondary' }}>
            <Typography>아직 작성된 노트가 없습니다.</Typography>
          </Box>
        ) : (
          <Stack spacing={2} sx={NOTES_LIST_SX}>
            {notes.map((note) => (
              <Paper key={note.id} variant="outlined" sx={{ p: 2 }}>
                <Box
                  sx={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    mb: 1,
                  }}
                >
                  {note.pageNumber != null && (
                    <Chip
                      label={`p. ${note.pageNumber}`}
                      size="small"
                      color="primary"
                    />
                  )}
                  <Box sx={{ ml: 'auto' }}>
                    <IconButton
                      size="small"
                      onClick={() => handleEdit(note)}
                      aria-label="노트 수정"
                    >
                      <EditIcon fontSize="small" />
                    </IconButton>
                    <IconButton
                      size="small"
                      onClick={() => handleDeleteClick(note.id)}
                      color="error"
                      disabled={deleteMutation.isPending}
                      aria-label="노트 삭제"
                    >
                      <DeleteIcon fontSize="small" />
                    </IconButton>
                  </Box>
                </Box>
                <Typography
                  variant="body2"
                  sx={{
                    whiteSpace: 'pre-wrap',
                    pl: 1,
                    borderLeft: 3,
                    borderColor: 'primary.main',
                  }}
                >
                  {note.content}
                </Typography>
              </Paper>
            ))}
          </Stack>
        )}
      </Stack>

      <ConfirmDialog
        open={deleteConfirmId !== null}
        message="이 노트를 삭제하시겠습니까?"
        onConfirm={handleDeleteConfirm}
        onCancel={handleDeleteCancel}
      />
    </Paper>
  );
}

// Main Page Component
export default function BookDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const bookId = parseInt(id || '0', 10);

  const [notification, setNotification] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const { data, isLoading, isError } = useQuery({
    queryKey: ['book', bookId],
    queryFn: () => getBook(bookId),
    enabled: bookId > 0,
    staleTime: 30 * 1000,
    refetchOnWindowFocus: false,
  });

  const readStatusMutation = useMutation({
    mutationFn: (readStatus: ReadStatus) =>
      updateReadStatus(bookId, readStatus),
    // Optimistic: patch both the detail and list caches in place and skip the
    // refetch, so the status flips instantly instead of blocking on the PATCH
    // round-trip plus two fresh GETs.
    onMutate: async (readStatus) => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: ['book', bookId] }),
        queryClient.cancelQueries({ queryKey: ['books'] }),
      ]);
      const previousDetail = queryClient.getQueryData<BookDetailResponse>([
        'book',
        bookId,
      ]);
      const previousList = queryClient.getQueryData<ApiResponse>(['books']);
      queryClient.setQueryData<BookDetailResponse>(['book', bookId], (data) =>
        patchBookDetailReadStatus(data, readStatus),
      );
      queryClient.setQueryData<ApiResponse>(['books'], (data) =>
        patchBooksReadStatus(data, bookId, readStatus),
      );
      return { previousDetail, previousList };
    },
    onError: (_err, _vars, context) => {
      if (context?.previousDetail) {
        queryClient.setQueryData(['book', bookId], context.previousDetail);
      }
      if (context?.previousList) {
        queryClient.setQueryData(['books'], context.previousList);
      }
      setNotification({
        type: 'error',
        message: '독서 상태 변경에 실패했습니다.',
      });
    },
  });

  const handleReadStatusChange = (readStatus: ReadStatus) => {
    readStatusMutation.mutate(readStatus);
  };

  const handleNotesChanged = () => {
    // Notes are automatically refreshed via query invalidation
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

  if (!bookId) {
    return (
      <Container maxWidth="lg" sx={{ py: 4 }}>
        <Alert severity="error">잘못된 책 ID입니다.</Alert>
      </Container>
    );
  }

  return (
    <Box sx={{ minHeight: '100vh', bgcolor: 'background.default' }}>
      <Header
        title="Book Detail"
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

      <Container maxWidth="lg" sx={{ pb: PAGE_CONTAINER_PADDING_BOTTOM }}>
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

        {data && (
          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: { xs: '1fr', md: '1fr 2fr' },
              gap: 3,
              mt: 3,
            }}
          >
            <BookInfoPanel
              book={data.book}
              onReadStatusChange={handleReadStatusChange}
              isUpdating={readStatusMutation.isPending}
            />
            <NotesPanel
              book={data.book}
              bookId={bookId}
              notes={data.notes}
              onNotesChanged={handleNotesChanged}
            />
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
