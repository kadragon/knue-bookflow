import { Box, ButtonBase, Typography, useMediaQuery } from '@mui/material';
import { Link } from 'react-router-dom';
import type { BookItem } from '../api';
import { loanPresentation } from '../loanStatusPresentation';
import { BookCover, coverColor } from './BookCover';
import { DateLabel } from './DateLabel';

const grid = {
  display: 'grid',
  gridTemplateColumns: {
    xs: 'repeat(auto-fill, minmax(100px, 1fr))',
    md: 'repeat(auto-fill, minmax(165px, 1fr))',
    lg: 'repeat(5,minmax(0,1fr))',
  },
  columnGap: { xs: 2, md: 5, lg: 6 },
  rowGap: 4,
  alignItems: 'start',
};

function CoverLink({
  book,
  featured = false,
}: {
  book: BookItem;
  featured?: boolean;
}) {
  const loan = loanPresentation(book);
  const manual = book.source === 'manual';
  return (
    <ButtonBase
      component={Link}
      to={`/books/${book.dbId}`}
      title={book.title}
      aria-label={[
        `${book.title} 상세 보기`,
        book.author,
        loan?.countdown,
        loan?.date,
        loan?.action,
      ]
        .filter(Boolean)
        .join(', ')}
      sx={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'start',
        textAlign: 'left',
        width: '100%',
        minWidth: 0,
        '&:hover': { color: 'primary.main' },
      }}
    >
      <BookCover book={book} />
      {!featured && (
        <>
          <Typography
            component="span"
            sx={{
              mt: 1,
              fontSize: { xs: 16, md: 21 },
              fontWeight: 800,
              color: loan?.manualReturn ? 'primary.main' : 'inherit',
            }}
          >
            {loan?.countdown ?? (manual ? '직접 등록' : '반납 완료')}
          </Typography>
          <Typography
            component="span"
            variant="body2"
            color="text.secondary"
            sx={{ display: loan ? { xs: 'none', md: 'block' } : 'block' }}
          >
            {loan ? (
              [loan.date, loan.action].filter(Boolean).join(' · ')
            ) : manual ? (
              <>
                등록 <DateLabel>{book.chargeDate.slice(0, 10)}</DateLabel>
              </>
            ) : book.readStatus === 'abandoned' ? (
              '중단'
            ) : (
              '미완료'
            )}
          </Typography>
        </>
      )}
    </ButtonBase>
  );
}

export function BorrowedCovers({
  loans,
  featured,
  onNotes,
}: {
  loans: BookItem[];
  featured: BookItem;
  onNotes: (book: BookItem) => void;
}) {
  const desktop = useMediaQuery((theme) => theme.breakpoints.up('md'));
  const loan = loanPresentation(featured);
  if (desktop || !loan) return <CoverGrid books={loans} />;
  return (
    <Box>
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: 'min(49%, 200px) 1fr',
          gap: 2.5,
          alignItems: 'end',
        }}
      >
        <CoverLink book={featured} featured />
        <Box>
          <Typography
            sx={{
              color: loan.manualReturn ? 'primary.main' : 'text.primary',
              fontSize:
                featured.daysLeft < 0
                  ? 'clamp(24px, 8vw, 36px)'
                  : 'clamp(30px, 11vw, 48px)',
              fontWeight: 800,
              lineHeight: 1.2,
              mb: 1,
              wordBreak: 'keep-all',
            }}
          >
            {featured.daysLeft > 0 ? `${featured.daysLeft}일` : loan.countdown}
          </Typography>
          <Typography>{loan.date}</Typography>
          {loan.action && <Typography>{loan.action}</Typography>}
          <ButtonBase
            onClick={() => onNotes(featured)}
            sx={{ color: 'text.secondary', fontSize: 15 }}
          >
            메모 {featured.noteCount}개
          </ButtonBase>
        </Box>
      </Box>
      {loans.length > 1 && (
        <Box
          sx={{
            display: 'flex',
            gap: 1.75,
            overflowX: 'auto',
            mx: -0.75,
            px: 0.75,
            pt: 3.25,
            pb: 1,
          }}
        >
          {loans
            .filter((book) => book !== featured)
            .map((book) => (
              <Box key={book.dbId} sx={{ flex: '0 0 104px' }}>
                <CoverLink book={book} />
              </Box>
            ))}
        </Box>
      )}
    </Box>
  );
}

export function CoverGrid({ books }: { books: BookItem[] }) {
  return (
    <Box sx={grid}>
      {books.map((book) => (
        <CoverLink key={book.dbId} book={book} />
      ))}
    </Box>
  );
}

export function FinishedShelf({ books }: { books: BookItem[] }) {
  return (
    <Box sx={{ mt: { xs: 5, md: 6 } }}>
      <Typography variant="h6" component="h2" sx={{ mb: 1.5 }}>
        다 읽은 책
      </Typography>
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill,minmax(44px,1fr))',
          alignItems: 'end',
          '--height': { xs: '142px', md: '196px' },
          gridAutoRows: 'var(--height)',
          rowGap: '24px',
          background:
            'repeating-linear-gradient(to bottom, transparent 0 calc(var(--height) - 7px), #694D39 calc(var(--height) - 7px) var(--height), transparent var(--height) calc(var(--height) + 24px))',
        }}
      >
        {books.map((book) => (
          <ButtonBase
            key={book.dbId}
            component={Link}
            to={`/books/${book.dbId}`}
            title={book.title}
            aria-label={`${book.title} 상세 보기, ${book.author}`}
            sx={{
              ...coverColor(book.title, book.author),
              height: `calc(var(--height) - ${9 + ((book.title.length * 7) % 20)}px)`,
              mb: '7px',
              borderRight: 3,
              borderColor: 'background.default',
              py: 1,
              alignItems: 'start',
              '&:hover': { transform: 'translateY(-4px)' },
              '&.Mui-focusVisible': { outlineColor: 'primary.main', zIndex: 1 },
            }}
          >
            <Box
              component="span"
              sx={{
                writingMode: 'vertical-rl',
                textOrientation: 'upright',
                wordSpacing: '-0.65em',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                maxHeight: '100%',
                fontSize: 15,
                fontWeight: 800,
              }}
            >
              {book.title}
            </Box>
          </ButtonBase>
        ))}
      </Box>
    </Box>
  );
}
