import { BookmarkAdd as BookmarkAddIcon } from '@mui/icons-material';
import {
  Alert,
  Box,
  ButtonBase,
  CircularProgress,
  Container,
  Typography,
} from '@mui/material';
import { useState } from 'react';
import { deletePlannedLoan, type PlannedLoanItem } from '../api';
import { BookCover } from '../components/BookCover';
import { BookDetailModal } from '../components/BookDetailModal';
import { DateLabel } from '../components/DateLabel';
import { FeedbackSnackbar } from '../components/FeedbackSnackbar';
import { Header } from '../components/Header';
import { LoanListRow, loanListGrid } from '../components/LoanListRow';
import { LoanListSwitch, useLoanLists } from '../components/LoanListSwitch';
import { LIBRARY_NAMES, PAGE_CONTAINER_PADDING_BOTTOM } from '../constants';
import { useListRemoval } from '../hooks/useListRemoval';
import { summarizeBranches } from '../plannedLoanPayload';
import { formatAddedDate } from './formatAddedDate';

// Trace: spec_id: SPEC-loan-plan-001, SPEC-loan-plan-002
//        task_id: TASK-043, TASK-061

interface PlannedLoanCardProps {
  item: PlannedLoanItem;
  onRemove: (id: number) => void;
  onImageClick: (isbn: string) => void;
}

function PlannedLoanCard({
  item,
  onRemove,
  onImageClick,
}: PlannedLoanCardProps) {
  const { availability, isbn, branchVolumes } = item;
  const due = availability?.earliestDueDate?.split(/[T ]/)[0];
  const calls = branchVolumes
    .map((branch) => branch.callNumber)
    .filter(Boolean)
    .join(', ');
  return (
    <LoanListRow
      item={item}
      onRemove={onRemove}
      cover={
        <ButtonBase
          onClick={() => isbn && onImageClick(isbn)}
          aria-label={`${item.title} 상세 보기`}
          disabled={!isbn}
        >
          <BookCover book={item} />
        </ButtonBase>
      }
    >
      <Typography
        variant="body2"
        sx={{
          color:
            availability?.status === 'available'
              ? 'primary.main'
              : 'text.primary',
          fontWeight: 700,
          wordBreak: 'keep-all',
        }}
      >
        {!availability ? (
          '대출 가능 여부 확인 불가'
        ) : availability.status === 'available' ? (
          `대출 가능 (${availability.availableItems}/${availability.totalItems}권)`
        ) : due ? (
          <>
            대출 중 · 반납예정 <DateLabel>{due}</DateLabel>
          </>
        ) : (
          '대출 중'
        )}
      </Typography>
      {calls && (
        <Typography variant="body2" color="text.secondary">
          청구기호: {calls}
        </Typography>
      )}
      <Box
        component="details"
        sx={{ typography: 'caption', color: 'text.secondary' }}
      >
        <Box
          component="summary"
          sx={{ minHeight: 44, py: 1.5, cursor: 'pointer' }}
        >
          {LIBRARY_NAMES[item.library]}
        </Box>
        <Box>{summarizeBranches(branchVolumes)}</Box>
        <Box>
          {[item.author, item.publisher, item.year, isbn && `ISBN: ${isbn}`]
            .filter(Boolean)
            .join(' · ')}
        </Box>
        <Box>
          추가일: <DateLabel>{formatAddedDate(item.createdAt)}</DateLabel>
        </Box>
      </Box>
    </LoanListRow>
  );
}

export default function PlannedLoansPage() {
  const { remove, feedback, closeFeedback } = useListRemoval({
    queryKey: ['planned-loans'],
    removeItem: deletePlannedLoan,
    removedMessage: '대출 예정에서 제거했습니다.',
  });
  const [selectedIsbn, setSelectedIsbn] = useState<string | null>(null);

  const lists = useLoanLists();
  const { data, isLoading, isError, isSuccess } = lists.planned;
  const items = data?.items ?? [];

  return (
    <Box sx={{ minHeight: '100vh', bgcolor: 'background.default' }}>
      <Header title="대출 예정" />

      <Container maxWidth="lg" sx={{ pb: PAGE_CONTAINER_PADDING_BOTTOM }}>
        <LoanListSwitch {...lists} />
        {isLoading && (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 8 }}>
            <CircularProgress />
          </Box>
        )}

        {isError && (
          <Alert severity="error" sx={{ mb: 3 }}>
            대출 예정 목록을 불러오지 못했습니다.
          </Alert>
        )}

        {isSuccess && items.length === 0 && (
          <Box sx={{ textAlign: 'center', py: 8, color: 'text.secondary' }}>
            <BookmarkAddIcon sx={{ fontSize: 64, opacity: 0.3, mb: 2 }} />
            <Typography variant="h6" gutterBottom>
              대출 예정인 책이 없습니다.
            </Typography>
            <Typography variant="body2">
              찾기에서 담기를 눌러 빌릴 책을 추가해 보세요.
            </Typography>
          </Box>
        )}

        {[
          {
            heading: '지금 빌릴 수 있는 책',
            books: items.filter(
              (item) => item.availability?.status === 'available',
            ),
          },
          {
            heading: '기다리는 책',
            books: items.filter(
              (item) => item.availability?.status !== 'available',
            ),
          },
        ].map(
          ({ heading, books }) =>
            books.length > 0 && (
              <Box
                key={heading}
                component="section"
                aria-label={heading}
                sx={{ mb: 3 }}
              >
                <Typography component="h2" variant="h6" sx={{ mb: 1.5 }}>
                  {heading}
                </Typography>
                <Box sx={loanListGrid}>
                  {books.map((item) => (
                    <PlannedLoanCard
                      key={item.id}
                      item={item}
                      onRemove={remove}
                      onImageClick={setSelectedIsbn}
                    />
                  ))}
                </Box>
              </Box>
            ),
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
