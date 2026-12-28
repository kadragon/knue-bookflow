import Add from '@mui/icons-material/Add';
import CloseIcon from '@mui/icons-material/Close';
import ExpandMore from '@mui/icons-material/ExpandMore';
import Search from '@mui/icons-material/Search';
import Sync from '@mui/icons-material/Sync';
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  CircularProgress,
  Container,
  Dialog,
  DialogContent,
  DialogTitle,
  IconButton,
  Menu,
  MenuItem,
  Snackbar,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import {
  focusManager,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Route,
  Link as RouterLink,
  Routes,
  useLocation,
} from 'react-router-dom';
import {
  type ApiResponse,
  type BookItem,
  getBooks,
  getMe,
  getNotes,
  triggerWorkflow,
} from './api';
import {
  BorrowedCovers,
  CoverGrid,
  FinishedShelf,
} from './components/CoverShelf';
import { Header } from './components/Header';
import { ManualBookRegisterDialog } from './components/ManualBookRegisterDialog';
import { NoteEditor } from './components/NoteEditor';
import { PAGE_CONTAINER_PADDING_BOTTOM } from './constants';
import {
  borrowedShelf,
  defaultFilters,
  type Filters as FilterState,
  filterBooks,
  type StatFilter,
} from './filterBooks';
import { proofreadInterval, useNoteEditor } from './hooks/useNoteEditor';
import BookDetailPage from './pages/BookDetailPage';
import BookRequestsPage from './pages/BookRequestsPage';
import LibraryAccountsPage from './pages/LibraryAccountsPage';
import NewBooksPage from './pages/NewBooksPage';
import PlannedLoansPage from './pages/PlannedLoansPage';
import PracticePage from './pages/PracticePage';
import SearchBooksPage from './pages/SearchBooksPage';
import { refreshQuery } from './refreshQuery';

// Trace: spec_id: SPEC-frontend-001, SPEC-notes-002, SPEC-scheduler-001, task_id: TASK-019, TASK-023, TASK-029, TASK-070

// The API computes daysLeft for the Korean calendar day of each request.
const DAY_MS = 86_400_000;
const kstTime = () => Date.now() + 9 * 60 * 60 * 1000;

function useLoanDayRefresh() {
  const client = useQueryClient();
  useEffect(() => {
    let day = Math.floor(kstTime() / DAY_MS);
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const now = kstTime();
      const today = Math.floor(now / DAY_MS);
      if (day !== today) {
        day = today;
        refreshQuery(client, ['books']);
        refreshQuery(client, ['book']);
      }
      clearTimeout(timer);
      // Give the server a few seconds to cross midnight if the device clock runs fast.
      timer = setTimeout(schedule, DAY_MS - (now % DAY_MS) + 5_000);
    };
    schedule();
    // A sleeping tab may miss the timer.
    const unsubscribe = focusManager.subscribe((focused) => {
      if (focused) schedule();
    });
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [client]);
}

function useBooks() {
  return useQuery<ApiResponse>({
    queryKey: ['books'],
    queryFn: getBooks,
    // A failed or early midnight read can recover on focus once stale.
    staleTime: 30 * 1000,
  });
}

function FilterBar({
  filters,
  onChange,
}: {
  filters: FilterState;
  onChange: (next: FilterState) => void;
}) {
  return (
    <Box sx={{ mb: 3, mt: 3 }}>
      <TextField
        autoFocus
        fullWidth
        label="검색"
        placeholder="제목, 저자, ISBN"
        value={filters.search}
        onChange={(e) =>
          onChange({ ...filters, search: e.currentTarget.value })
        }
        variant="outlined"
        size="small"
      />
    </Box>
  );
}

function EmptyState({ hasBooks }: { hasBooks: boolean }) {
  return (
    <Box sx={{ textAlign: 'center', py: 8, color: 'text.secondary' }}>
      <Typography>
        {hasBooks
          ? '현재 조건에 맞는 책이 없어요.'
          : '책장이 비어 있어요. 새로 대출된 책이 여기에 나타납니다.'}
      </Typography>
    </Box>
  );
}

// Note Modal Component
interface NoteModalProps {
  book: BookItem;
  onClose: () => void;
}

function NoteModal({ book, onClose }: NoteModalProps) {
  const dialogContentRef = useRef<HTMLDivElement>(null);

  // Fetch notes using react-query
  const {
    data: notesData,
    isSuccess,
    isLoading,
    error: fetchError,
  } = useQuery({
    queryKey: ['notes', book.dbId],
    queryFn: () => getNotes(book.dbId),
    refetchInterval: proofreadInterval,
    staleTime: 15 * 1000,
    refetchOnWindowFocus: false,
  });

  const notes = notesData?.notes || [];

  const editor = useNoteEditor(book.dbId);
  const { editingNote } = editor;

  const error = fetchError || editor.error;

  // Scroll to top when editing a note
  useEffect(() => {
    if (editingNote) {
      dialogContentRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [editingNote]);

  return (
    <Dialog open={true} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle
        sx={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
        }}
      >
        {book.title}
        <IconButton onClick={onClose} size="small" aria-label="노트 창 닫기">
          <CloseIcon />
        </IconButton>
      </DialogTitle>
      <DialogContent dividers ref={dialogContentRef}>
        {error && (
          <Alert severity="error" sx={{ mb: 2 }}>
            {error instanceof Error ? error.message : '오류가 발생했습니다.'}
          </Alert>
        )}

        <NoteEditor
          editor={editor}
          notes={notes}
          isLoading={isLoading}
          showEmptyState={isSuccess}
        />
      </DialogContent>
    </Dialog>
  );
}

const views: Record<StatFilter, string> = {
  on_loan: '대여중',
  incomplete: '미완료',
  completed: '완료·중단',
  none: '전체',
};

function BookshelfPage() {
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const { data, isLoading, isError, isSuccess } = useBooks();
  const me = useQuery({ queryKey: ['me'], queryFn: getMe });
  const canTriggerRenewal = me.isSuccess && me.fetchStatus === 'idle';
  const [filters, setFilters] = useState<FilterState>(defaultFilters);
  const [notification, setNotification] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const [selectedBook, setSelectedBook] = useState<BookItem | null>(null);
  const [isRegisterOpen, setIsRegisterOpen] = useState(false);

  const triggerMutation = useMutation({
    mutationFn: triggerWorkflow,
    onSuccess: () => {
      setNotification({
        type: 'success',
        message:
          '갱신을 요청했어요. 설정에서 동기화가 끝났는지 확인한 뒤 책장을 새로고침해 주세요.',
      });
    },
    onError: () => {
      setNotification({
        type: 'error',
        message: '갱신을 요청하지 못했어요. 잠시 후 다시 시도해 주세요.',
      });
    },
  });

  // Clear notification after 5 seconds
  useEffect(() => {
    if (notification) {
      const timer = setTimeout(() => {
        setNotification(null);
      }, 5000);
      return () => clearTimeout(timer);
    }
  }, [notification]);

  const { loans, featured, others, finished, count } = useMemo(() => {
    const all = filterBooks(data?.items ?? [], { ...filters, stat: 'none' });
    const selected = filterBooks(all, { ...filters, search: '' });
    const finished = (filters.stat === 'on_loan' ? all : selected).filter(
      (book) => book.readStatus === 'finished',
    );
    const others = selected.filter(
      (book) =>
        book.readStatus !== 'finished' &&
        (book.source === 'manual' || book.loanState === 'returned'),
    );
    return {
      ...borrowedShelf(selected),
      others,
      finished,
      count: selected.length,
    };
  }, [data, filters]);
  const title =
    filters.stat === 'on_loan'
      ? `빌린 책 ${loans.length}권`
      : `${views[filters.stat]} ${count}권`;

  return (
    <Box sx={{ minHeight: '100vh', bgcolor: 'background.default' }}>
      {/* Trace: spec_id: SPEC-scheduler-001, task_id: TASK-070 */}
      <Header
        title="책장"
        heading={
          data && (
            <ButtonBase
              aria-haspopup="menu"
              aria-expanded={!!menu}
              onClick={(event) => setMenu(event.currentTarget)}
              sx={{ font: 'inherit', textAlign: 'left', wordBreak: 'keep-all' }}
            >
              {title}
              <ExpandMore />
            </ButtonBase>
          )
        }
        actions={
          <Stack direction="row" sx={{ alignItems: 'center' }}>
            <IconButton
              aria-label="책장 검색"
              aria-expanded={searchOpen}
              onClick={() => {
                setSearchOpen(!searchOpen);
                if (searchOpen) setFilters({ ...filters, search: '' });
              }}
            >
              {searchOpen ? <CloseIcon /> : <Search />}
            </IconButton>
            <IconButton
              aria-label="직접 등록"
              title="직접 등록"
              onClick={() => setIsRegisterOpen(true)}
            >
              <Add />
            </IconButton>
            {me.isError && me.fetchStatus === 'idle' && (
              <Button size="small" onClick={() => void me.refetch()}>
                권한 다시 확인
              </Button>
            )}
            {canTriggerRenewal && (
              <IconButton
                aria-label="갱신"
                title="갱신"
                onClick={() => triggerMutation.mutate()}
                disabled={triggerMutation.isPending}
              >
                <Sync />
              </IconButton>
            )}
          </Stack>
        }
      />

      <Menu anchorEl={menu} open={!!menu} onClose={() => setMenu(null)}>
        {(Object.keys(views) as StatFilter[]).map((stat) => (
          <MenuItem
            key={stat}
            selected={stat === filters.stat}
            onClick={() => {
              setFilters({ ...filters, stat });
              setMenu(null);
            }}
            sx={{ height: 48 }}
          >
            {views[stat]}
          </MenuItem>
        ))}
      </Menu>
      <Container
        maxWidth="lg"
        sx={{ pt: { xs: 1, md: 4 }, pb: PAGE_CONTAINER_PADDING_BOTTOM }}
      >
        {searchOpen && <FilterBar filters={filters} onChange={setFilters} />}
        <Box role="status" sx={visuallyHidden}>
          {searchOpen &&
            isSuccess &&
            // A finished book still on loan is in two of these lists.
            `책장 검색 결과 ${new Set([...loans, ...others, ...finished]).size}권`}
        </Box>

        {isLoading && (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 8 }}>
            <CircularProgress />
          </Box>
        )}

        {isError && (
          <Alert severity="error" sx={{ mb: 4 }}>
            목록을 불러오지 못했습니다.
          </Alert>
        )}

        {isSuccess && count === 0 && finished.length === 0 && (
          <EmptyState hasBooks={data.items.length > 0} />
        )}
        {featured && (
          <BorrowedCovers
            loans={loans}
            featured={featured}
            onNotes={setSelectedBook}
          />
        )}
        {others.length > 0 && (
          <Box sx={{ mt: featured ? 4 : 0 }}>
            <Typography component="h2" variant="h6" sx={{ mb: 2 }}>
              {filters.stat === 'on_loan' ? '직접 등록한 책' : '그 밖의 책'}
            </Typography>
            <CoverGrid books={others} />
          </Box>
        )}
        {finished.length > 0 && <FinishedShelf books={finished} />}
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

      {selectedBook && (
        <NoteModal book={selectedBook} onClose={() => setSelectedBook(null)} />
      )}

      <ManualBookRegisterDialog
        open={isRegisterOpen}
        onClose={() => setIsRegisterOpen(false)}
        onLateError={(message) => setNotification({ type: 'error', message })}
        onRegistered={(book) => {
          setNotification({
            type: 'success',
            message: `'${book.title}'을(를) 책장에 등록했습니다.`,
          });
        }}
      />
    </Box>
  );
}

// Trace: spec_id: SPEC-book-detail-001, SPEC-new-books-001, SPEC-search-001, SPEC-loan-plan-001, task_id: TASK-030, TASK-new-books, TASK-search, TASK-043
export default function App() {
  useLoanDayRefresh();
  const { pathname } = useLocation();
  const previousPage = useRef(pathname);
  useEffect(() => {
    if (
      previousPage.current !== pathname &&
      document.activeElement === document.body
    ) {
      document.querySelector('h1')?.focus();
    }
    previousPage.current = pathname;
  }, [pathname]);

  return (
    <Routes>
      <Route path="/" element={<BookshelfPage />} />
      <Route path="/books/:id" element={<BookDetailPage />} />
      <Route path="/planned" element={<PlannedLoansPage />} />
      <Route path="/new-books" element={<NewBooksPage />} />
      <Route path="/search" element={<SearchBooksPage />} />
      <Route path="/requests" element={<BookRequestsPage />} />
      <Route
        path="/settings/library-accounts"
        element={<LibraryAccountsPage />}
      />
      <Route path="/practice" element={<PracticePage />} />
      <Route
        path="*"
        element={
          <>
            <Header title="페이지를 찾을 수 없습니다" />
            <Container maxWidth="lg" sx={{ py: 3 }}>
              <Button component={RouterLink} to="/" variant="contained">
                책장으로 돌아가기
              </Button>
            </Container>
          </>
        }
      />
    </Routes>
  );
}
