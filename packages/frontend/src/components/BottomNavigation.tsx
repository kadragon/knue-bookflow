import {
  AutoStories as AutoStoriesIcon,
  BookmarkAdd as BookmarkAddIcon,
  Create as CreateIcon,
  LibraryAdd as LibraryAddIcon,
  MenuBook as MenuBookIcon,
  Search as SearchIcon,
  Settings as SettingsIcon,
} from '@mui/icons-material';
import {
  BottomNavigationAction,
  BottomNavigation as MuiBottomNavigation,
  Paper,
} from '@mui/material';
import type { SyntheticEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

const navigationItems = [
  { label: '내 책장', value: '/', icon: <MenuBookIcon /> },
  { label: '검색', value: '/search', icon: <SearchIcon /> },
  { label: '신작', value: '/new-books', icon: <AutoStoriesIcon /> },
  { label: '대출 예정', value: '/planned', icon: <BookmarkAddIcon /> },
  { label: '신청', value: '/requests', icon: <LibraryAddIcon /> },
  { label: '연습장', value: '/practice', icon: <CreateIcon /> },
  {
    label: '설정',
    value: '/settings/library-accounts',
    icon: <SettingsIcon />,
  },
];

export function BottomNavigation() {
  const location = useLocation();
  const navigate = useNavigate();

  const handleChange = (_event: SyntheticEvent, newValue: string) => {
    navigate(newValue);
  };

  return (
    <Paper
      sx={{
        position: 'fixed',
        bottom: 0,
        left: 0,
        right: 0,
        zIndex: 1000,
        displayPrint: 'none',
      }}
      elevation={3}
    >
      <MuiBottomNavigation
        component="nav"
        aria-label="주 메뉴"
        showLabels
        value={location.pathname}
        onChange={handleChange}
      >
        {navigationItems.map((item) => (
          <BottomNavigationAction
            key={item.value}
            label={item.label}
            value={item.value}
            icon={item.icon}
            aria-current={location.pathname === item.value ? 'page' : undefined}
            sx={{
              minWidth: 0,
              px: 0,
              whiteSpace: 'nowrap',
              flexGrow: item.value === '/planned' ? 1.25 : 1,
            }}
          />
        ))}
      </MuiBottomNavigation>
    </Paper>
  );
}
