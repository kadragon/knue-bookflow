import { Card, Stack, Typography } from '@mui/material';
import type { ReactNode } from 'react';

interface ConnectionCardProps {
  title: string;
  status?: string;
  statusColor?: 'primary.main' | 'warning.main' | 'text.secondary';
  children: ReactNode;
}

export function ConnectionCard({
  title,
  status,
  statusColor = 'text.secondary',
  children,
}: ConnectionCardProps) {
  return (
    <Card
      component="section"
      aria-label={title}
      elevation={0}
      sx={{
        p: { xs: 2, md: 3 },
        borderRadius: 2.5,
        minWidth: 0,
        '& .MuiButton-root': { borderRadius: 8, minHeight: 48, px: 2 },
        '& .MuiButton-outlinedInherit': {
          color: 'text.primary',
          borderColor: 'text.secondary',
        },
      }}
    >
      <Stack spacing={1.5}>
        <Stack
          direction="row"
          sx={{
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 1,
          }}
        >
          <Typography component="h2" variant="h6">
            {title}
          </Typography>
          {status && (
            <Typography
              variant="body2"
              sx={{ color: statusColor, fontWeight: 800 }}
            >
              {status}
            </Typography>
          )}
        </Stack>
        {children}
      </Stack>
    </Card>
  );
}
