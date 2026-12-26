import { Box, ButtonBase } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { NavLink } from 'react-router-dom';
import { getBookRequests, getPlannedLoans } from '../api';

const freshness = { staleTime: 30_000, refetchOnWindowFocus: false };

export function useLoanLists() {
  const planned = useQuery({
    queryKey: ['planned-loans'],
    queryFn: getPlannedLoans,
    ...freshness,
  });
  const requests = useQuery({
    queryKey: ['book-requests'],
    queryFn: getBookRequests,
    ...freshness,
  });
  return { planned, requests };
}

export function LoanListSwitch({
  planned,
  requests,
}: ReturnType<typeof useLoanLists>) {
  return (
    <Box
      role="group"
      aria-label="대출 예정 메뉴"
      sx={{
        display: 'flex',
        border: 1,
        borderColor: 'secondary.dark',
        borderRadius: 999,
        maxWidth: 460,
        mt: { xs: 0.5, md: 3 },
        mb: 2.5,
      }}
    >
      {[
        {
          path: '/planned',
          label: '빌릴 책',
          count: planned.data?.items.length,
        },
        {
          path: '/requests',
          label: '희망도서 신청',
          count: requests.data?.items.length,
        },
      ].map(({ path, label, count }) => (
        <ButtonBase
          key={path}
          component={NavLink}
          to={path}
          sx={{
            flex: 1,
            fontSize: 15,
            fontWeight: 700,
            '&:first-child': { borderRadius: '999px 0 0 999px' },
            '&:last-child': { borderRadius: '0 999px 999px 0' },
            '&[aria-current]': {
              bgcolor: 'text.primary',
              color: 'background.default',
            },
            '&.Mui-focusVisible': { outlineColor: 'primary.main' },
          }}
        >
          {label} {count ?? '–'}
        </ButtonBase>
      ))}
    </Box>
  );
}
