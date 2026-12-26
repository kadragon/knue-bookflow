import { Tune } from '@mui/icons-material';
import { Box, Container, IconButton, Typography } from '@mui/material';
import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { MainNavigation, SectionSwitch } from './MainNavigation';

interface HeaderProps {
  title: string;
  heading?: ReactNode;
  leading?: ReactNode;
  actions?: ReactNode;
}

export function Header({ title, heading, leading, actions }: HeaderProps) {
  return (
    <Box component="header" sx={{ displayPrint: 'none' }}>
      <title>{`${title} · BookFlow`}</title>
      <Box sx={{ bgcolor: { md: '#1B1715' } }}>
        <Container
          maxWidth="lg"
          sx={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            columnGap: { xs: 1, md: 3 },
            rowGap: 2,
            py: { xs: 1, md: 1.75 },
          }}
        >
          <Typography
            sx={{
              display: { xs: 'none', md: 'block' },
              fontWeight: 800,
              fontSize: 20,
            }}
          >
            BookFlow
          </Typography>
          <MainNavigation />
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              gap: 1,
              flex: { xs: 1, md: '0 0 100%' },
              order: { md: 1 },
            }}
          >
            {leading}
            <Typography variant="h4" component="h1">
              {heading ?? title}
            </Typography>
          </Box>
          {actions}
          <IconButton
            aria-label="설정"
            component={NavLink}
            to="/settings/library-accounts"
            sx={{
              color: 'text.primary',
              '&[aria-current]': { color: 'primary.main' },
            }}
          >
            <Tune />
          </IconButton>
        </Container>
      </Box>
      <SectionSwitch />
    </Box>
  );
}
