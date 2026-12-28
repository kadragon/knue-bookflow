import CloseIcon from '@mui/icons-material/Close';
import LibraryAddIcon from '@mui/icons-material/LibraryAdd';
import SearchIcon from '@mui/icons-material/Search';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogContent,
  DialogTitle,
  IconButton,
  InputAdornment,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import {
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useRef, useState } from 'react';
import {
  ApiError,
  type BookItem,
  createManualBook,
  type ExternalSearchResultItem,
  searchExternalBooks,
} from '../api';
import { buildManualBookFromExternalItem } from '../bookRequestPayload';
import { refreshQuery } from '../refreshQuery';
import { ExternalBookCard } from './ExternalBookCard';

interface ManualBookRegisterDialogProps {
  open: boolean;
  onClose: () => void;
  onRegistered: (book: BookItem) => void;
  onLateError: (message: string) => void;
}

const REGISTER_KEY = ['register-manual-book'];
const SEARCH_PAGE_SIZE = 10;
const EXTERNAL_SEARCH_RESULT_LIMIT = 200;

function registerErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.code === 'DUPLICATE_MANUAL_BOOK') {
    return '이미 책장에 등록한 도서입니다.';
  }
  return error instanceof Error ? error.message : '등록에 실패했습니다.';
}

/**
 * Register a book that did not come from the library account: search by keyword, pick a result, and add it to the bookshelf.
 */
export function ManualBookRegisterDialog({
  open,
  onClose,
  onRegistered,
  onLateError,
}: ManualBookRegisterDialogProps) {
  const queryClient = useQueryClient();
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const pendingIsbns = useMutationState({
    filters: { mutationKey: REGISTER_KEY, status: 'pending' },
    select: ({ state }) => (state.variables as ExternalSearchResultItem).isbn13,
  });
  const [registerError, setRegisterError] = useState<string | null>(null);

  const { data, isLoading, isError, isSuccess, refetch } = useQuery({
    queryKey: ['externalSearch', query, offset],
    queryFn: () => searchExternalBooks(query, SEARCH_PAGE_SIZE, offset),
    enabled: open && query.length > 0,
  });
  const totalResults = Math.min(
    data?.meta.totalResults ?? 0,
    EXTERNAL_SEARCH_RESULT_LIMIT,
  );
  const canGoBack = offset > 0;
  const canGoNext = offset + SEARCH_PAGE_SIZE < totalResults;

  // Results from an earlier search must not close a reopened dialog or
  // attach their error to a different book.
  const session = useRef(0);
  const handleClose = () => {
    session.current++;
    setRegisterError(null);
    onClose();
  };

  const registerMutation = useMutation({
    mutationKey: REGISTER_KEY,
    mutationFn: (item: ExternalSearchResultItem) =>
      createManualBook(buildManualBookFromExternalItem(item)),
    onMutate: () => session.current,
    onSuccess: ({ item }, _input, startedIn) => {
      refreshQuery(queryClient, ['books']);
      onRegistered(item);
      if (startedIn === session.current) handleClose();
    },
    onError: (error, item, startedIn) => {
      const message = registerErrorMessage(error);
      if (startedIn === session.current) setRegisterError(message);
      else onLateError(`'${item.title}' 등록 실패 · ${message}`);
    },
  });

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed) return;

    setRegisterError(null);
    if (trimmed === query) {
      void refetch();
      return;
    }
    session.current++;
    setQuery(trimmed);
    setOffset(0);
  };

  const handlePageChange = (nextOffset: number) => {
    setRegisterError(null);
    session.current++;
    setOffset(nextOffset);
  };

  const handleRegister = (item: ExternalSearchResultItem) => {
    setRegisterError(null);
    registerMutation.mutate(item);
  };

  return (
    <Dialog open={open} onClose={handleClose} maxWidth="sm" fullWidth>
      <DialogTitle
        sx={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
        }}
      >
        책 직접 등록
        <IconButton
          onClick={handleClose}
          size="small"
          aria-label="직접 등록 창 닫기"
        >
          <CloseIcon />
        </IconButton>
      </DialogTitle>
      <DialogContent dividers>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          도서관에서 빌리지 않은 책을 검색해 책장에 추가합니다. 다 읽거나 그만
          읽으면 대출 중 목록에서 빠집니다.
        </Typography>

        <Box component="form" onSubmit={handleSearch} sx={{ mb: 2 }}>
          <TextField
            fullWidth
            autoFocus
            label="도서 검색"
            placeholder="제목, 저자, ISBN"
            value={input}
            onChange={(e) => setInput(e.target.value)}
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
                      disabled={!input.trim()}
                    >
                      검색
                    </Button>
                  </InputAdornment>
                ),
              },
            }}
          />
        </Box>

        {registerError && (
          <Alert severity="error" sx={{ mb: 2 }}>
            {registerError}
          </Alert>
        )}

        <Box role="status" sx={visuallyHidden}>
          {isSuccess &&
            `"${query}" 검색 결과 ${offset / SEARCH_PAGE_SIZE + 1}페이지, ${data.items.length}권 표시`}
        </Box>

        {isLoading && (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
            <CircularProgress />
          </Box>
        )}

        {isError && (
          <Alert severity="error">
            도서 검색에 실패했어요. 잠시 후 다시 시도해 주세요.
          </Alert>
        )}

        {isSuccess && data.items.length === 0 && (
          <Typography
            color="text.secondary"
            sx={{ textAlign: 'center', py: 4 }}
          >
            {canGoBack || canGoNext
              ? '이 페이지에 표시할 도서가 없어요.'
              : '검색 결과를 찾지 못했어요.'}
          </Typography>
        )}

        {data && data.items.length > 0 && (
          <Stack spacing={2}>
            {data.items.map((item) => (
              <ExternalBookCard
                key={item.isbn13}
                item={item}
                actionLabel="등록"
                actionIcon={<LibraryAddIcon />}
                onAction={handleRegister}
                isSaving={pendingIsbns.includes(item.isbn13)}
              />
            ))}
          </Stack>
        )}

        {(canGoBack || canGoNext) && (
          <Stack
            direction="row"
            spacing={1}
            sx={{ justifyContent: 'center', mt: 2 }}
          >
            <Button
              disabled={!canGoBack}
              onClick={() => handlePageChange(offset - SEARCH_PAGE_SIZE)}
            >
              이전 페이지
            </Button>
            <Button
              disabled={!canGoNext}
              onClick={() => handlePageChange(offset + SEARCH_PAGE_SIZE)}
            >
              다음 페이지
            </Button>
          </Stack>
        )}
      </DialogContent>
    </Dialog>
  );
}
