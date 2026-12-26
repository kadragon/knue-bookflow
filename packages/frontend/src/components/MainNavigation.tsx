import {
  BookmarkBorder,
  EditOutlined,
  LibraryBooksOutlined,
  Search,
} from '@mui/icons-material';
import { Box, ButtonBase, Container } from '@mui/material';
import { Link, matchPath, NavLink, useLocation } from 'react-router-dom';

const sections = [
  {
    label: '책장',
    path: '/',
    icon: LibraryBooksOutlined,
    detail: '/books/:id',
  },
  {
    label: '찾기',
    path: '/search',
    icon: Search,
    pages: [
      { label: '검색', path: '/search' },
      { label: '신작', path: '/new-books' },
    ],
  },
  {
    label: '대출 예정',
    path: '/planned',
    icon: BookmarkBorder,
    pages: [
      { label: '대출 예정', path: '/planned' },
      { label: '신청', path: '/requests' },
    ],
  },
  { label: '연습장', path: '/practice', icon: EditOutlined },
];

function useSection() {
  const { pathname } = useLocation();
  return sections.find(
    ({ path, detail, pages }) =>
      matchPath(path, pathname) ||
      (detail && matchPath(detail, pathname)) ||
      pages?.some((page) => matchPath(page.path, pathname)),
  );
}

export function MainNavigation() {
  const current = useSection();

  return (
    <Box
      component="nav"
      aria-label="주 메뉴"
      sx={{
        position: { xs: 'fixed', md: 'static' },
        bottom: 0,
        left: 0,
        right: 0,
        zIndex: 'appBar',
        display: 'flex',
        flex: 1,
        gap: { md: 3 },
        minHeight: { xs: 'calc(72px + env(safe-area-inset-bottom))', md: 44 },
        pb: { xs: 'env(safe-area-inset-bottom)', md: 0 },
        bgcolor: { xs: '#1B1715', md: 'inherit' },
        borderTop: { xs: 1, md: 0 },
        borderColor: 'divider',
      }}
    >
      {sections.map(({ label, path, icon: Icon }) => (
        <ButtonBase
          key={path}
          component={Link}
          to={path}
          aria-current={current?.path === path ? 'page' : undefined}
          sx={{
            flex: { xs: 1, md: 'none' },
            flexDirection: 'column',
            gap: 0.5,
            fontSize: { xs: 13, md: 16 },
            color: 'text.secondary',
            fontWeight: 500,
            '&[aria-current]': { color: 'primary.main', fontWeight: 700 },
            '&:hover': { color: 'text.primary' },
          }}
        >
          <Icon sx={{ fontSize: 22, display: { md: 'none' } }} />
          {label}
        </ButtonBase>
      ))}
    </Box>
  );
}

export function SectionSwitch() {
  const current = useSection();
  if (!current?.pages) return null;
  return (
    <Container
      maxWidth="lg"
      role="group"
      aria-label={`${current.label} 메뉴`}
      sx={{ display: 'flex', gap: 2, mb: 1 }}
    >
      {current.pages.map(({ path, label }) => (
        <ButtonBase
          key={path}
          component={NavLink}
          to={path}
          sx={{
            color: 'text.secondary',
            borderBottom: '2px solid transparent',
            '&[aria-current]': {
              color: 'primary.main',
              borderColor: 'currentColor',
              fontWeight: 700,
            },
          }}
        >
          {label}
        </ButtonBase>
      ))}
    </Container>
  );
}
