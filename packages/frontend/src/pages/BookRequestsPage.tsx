import LibraryAddIcon from '@mui/icons-material/LibraryAdd';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Container,
  Link,
  Typography,
} from '@mui/material';
import { type BookRequestViewModel, deleteBookRequest } from '../api';
import { BookCover } from '../components/BookCover';
import { DateLabel } from '../components/DateLabel';
import { FeedbackSnackbar } from '../components/FeedbackSnackbar';
import { Header } from '../components/Header';
import { LoanListRow, loanListGrid } from '../components/LoanListRow';
import { LoanListSwitch, useLoanLists } from '../components/LoanListSwitch';
import { PAGE_CONTAINER_PADDING_BOTTOM } from '../constants';
import { useListRemoval } from '../hooks/useListRemoval';
import { formatAddedDate } from './formatAddedDate';

// TODO: confirm the exact KNUE 희망도서 신청 (acquisition request) URL with the
// maintainer. Until then, link to the library site so the user can submit there.
const KNUE_WISHLIST_URL = 'https://lib.knue.ac.kr';

interface BookRequestCardProps {
  item: BookRequestViewModel;
  onRemove: (id: number) => void;
}

function BookRequestCard({ item, onRemove }: BookRequestCardProps) {
  return (
    <LoanListRow
      item={item}
      onRemove={onRemove}
      cover={<BookCover book={item} />}
    >
      <Typography
        variant="body2"
        sx={{ color: 'text.secondary', wordBreak: 'keep-all' }}
      >
        {[item.author, item.publisher].filter(Boolean).join(' · ')}
        {item.pubDate && (
          <>
            {(item.author || item.publisher) && ' · '}
            <DateLabel>{item.pubDate}</DateLabel>
          </>
        )}
      </Typography>
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ display: 'block' }}
      >
        ISBN: {item.isbn13}
      </Typography>
      {item.infoLink && (
        <Link
          href={item.infoLink}
          target="_blank"
          rel="noopener noreferrer"
          variant="caption"
          sx={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 0.5,
            mt: 0.5,
          }}
        >
          도서 정보 보기 <OpenInNewIcon sx={{ fontSize: 14 }} />
        </Link>
      )}
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ display: 'block' }}
      >
        추가일: <DateLabel>{formatAddedDate(item.createdAt)}</DateLabel>
      </Typography>
    </LoanListRow>
  );
}

export default function BookRequestsPage() {
  const { remove, feedback, closeFeedback } = useListRemoval({
    queryKey: ['book-requests'],
    removeItem: deleteBookRequest,
    removedMessage: '신청 목록에서 제거했습니다.',
  });

  const lists = useLoanLists();
  const { data, isLoading, isError, isSuccess } = lists.requests;
  const items = data?.items ?? [];

  return (
    <Box sx={{ minHeight: '100vh', bgcolor: 'background.default' }}>
      <Header title="대출 예정" />

      <Container maxWidth="lg" sx={{ pb: PAGE_CONTAINER_PADDING_BOTTOM }}>
        <LoanListSwitch {...lists} />
        <Box sx={{ mt: 3, mb: 2 }}>
          <Button
            variant="outlined"
            sx={{ borderRadius: 999 }}
            href={KNUE_WISHLIST_URL}
            target="_blank"
            rel="noopener noreferrer"
            startIcon={<OpenInNewIcon />}
          >
            도서관 희망도서 신청 바로가기
          </Button>
        </Box>

        {isLoading && (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 8 }}>
            <CircularProgress />
          </Box>
        )}

        {isError && (
          <Alert severity="error" sx={{ mb: 3 }}>
            신청 목록을 불러오지 못했습니다.
          </Alert>
        )}

        {isSuccess && items.length === 0 && (
          <Box sx={{ textAlign: 'center', py: 8, color: 'text.secondary' }}>
            <LibraryAddIcon sx={{ fontSize: 64, opacity: 0.3, mb: 2 }} />
            <Typography variant="h6" gutterBottom>
              신청한 책이 없습니다.
            </Typography>
            <Typography variant="body2">
              검색 결과가 없을 때 표시되는 외부 검색 도서에서 신청해보세요.
            </Typography>
          </Box>
        )}

        {!isLoading && items.length > 0 && (
          <Box sx={loanListGrid}>
            {items.map((item) => (
              <BookRequestCard key={item.id} item={item} onRemove={remove} />
            ))}
          </Box>
        )}
      </Container>

      <FeedbackSnackbar feedback={feedback} onClose={closeFeedback} />
    </Box>
  );
}
