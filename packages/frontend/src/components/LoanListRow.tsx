import Close from '@mui/icons-material/Close';
import { Box, IconButton, Typography } from '@mui/material';
import type { ReactNode } from 'react';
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
        onClick={() => onRemove(item.id)}
        sx={{ color: 'text.secondary' }}
      >
        <Close fontSize="small" />
      </IconButton>
    </Box>
  );
}
