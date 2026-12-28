import Close from '@mui/icons-material/Close';
import { Box, IconButton, Typography } from '@mui/material';
import { type ReactNode, useRef } from 'react';
import type { BookRequestViewModel, PlannedLoanItem } from '../api';

export const loanListGrid = {
  display: 'grid',
  gridTemplateColumns: {
    xs: 'minmax(0, 1fr)',
    md: 'repeat(2, minmax(0, 1fr))',
  },
  columnGap: 6,
  rowGap: 2.5,
};

interface LoanListRowProps {
  item: PlannedLoanItem | BookRequestViewModel;
  cover: ReactNode;
  children: ReactNode;
  onRemove: (id: number) => void;
}

export function LoanListRow({
  item,
  cover,
  children,
  onRemove,
}: LoanListRowProps) {
  const title = useRef<HTMLHeadingElement>(null);

  return (
    <Box
      component="article"
      sx={{
        display: 'grid',
        gridTemplateColumns: {
          xs: '84px minmax(0, 1fr) 44px',
          md: '112px minmax(0, 1fr) 44px',
        },
        gap: { xs: 1.5, md: 2.5 },
        alignItems: 'center',
      }}
    >
      {cover}
      <Box>
        <Typography
          component="h3"
          ref={title}
          tabIndex={-1}
          data-loan-title=""
          variant="h6"
          sx={{ lineHeight: 1.35, mb: 0.5 }}
        >
          {item.title}
        </Typography>
        {children}
      </Box>
      <IconButton
        aria-label="삭제"
        aria-description={item.title}
        onClick={(event) => {
          if (event.currentTarget === document.activeElement && title.current) {
            // The planned list groups books by availability, not API order.
            const titles = Array.from(
              document.querySelectorAll<HTMLElement>('[data-loan-title]'),
            );
            const index = titles.indexOf(title.current);
            const next =
              titles[index + 1] ??
              titles[index - 1] ??
              document.querySelector('h1');
            next?.focus();
          }
          onRemove(item.id);
        }}
        sx={{ color: 'text.secondary' }}
      >
        <Close fontSize="small" />
      </IconButton>
    </Box>
  );
}
