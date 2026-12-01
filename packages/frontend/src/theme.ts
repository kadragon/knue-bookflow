import { createTheme } from '@mui/material/styles';

const theme = createTheme({
  palette: {
    mode: 'light',
    background: { default: '#f4f5f6', paper: '#ffffff' },
    primary: {
      main: '#256ef4',
      light: '#d8e5fd',
      dark: '#0b50d0',
      contrastText: '#ffffff',
    },
    secondary: {
      main: '#256ef4',
      light: '#d8e5fd',
      dark: '#0b50d0',
      contrastText: '#ffffff',
    },
    success: { main: '#228738', contrastText: '#ffffff' },
    warning: { main: '#9e6a00', light: '#fff3db', contrastText: '#ffffff' },
    error: { main: '#de3412', contrastText: '#ffffff' },
    info: { main: '#0b78cb', contrastText: '#ffffff' },
    text: { primary: '#1e2124', secondary: '#6d7882' },
    divider: '#cdd1d5',
  },
  typography: {
    fontFamily:
      '"Pretendard GOV Variable", "Pretendard GOV", -apple-system, BlinkMacSystemFont, system-ui, sans-serif',
    body1: { fontSize: '17px' },
    body2: { fontSize: '15px' },
    button: { fontSize: '17px' },
    h1: {
      fontSize: '24px',
      fontWeight: 700,
      '@media (min-width:900px)': { fontSize: '32px' },
    },
    h2: {
      fontSize: '22px',
      fontWeight: 700,
      '@media (min-width:900px)': { fontSize: '24px' },
    },
    h3: { fontSize: '19px', fontWeight: 700 },
    h4: {
      fontSize: '24px',
      fontWeight: 700,
      '@media (min-width:900px)': { fontSize: '32px' },
    },
    h5: {
      fontSize: '22px',
      fontWeight: 700,
      '@media (min-width:900px)': { fontSize: '24px' },
    },
    h6: { fontSize: '19px', fontWeight: 700 },
  },
  shape: { borderRadius: 4 },
  components: {
    MuiButton: {
      styleOverrides: {
        root: {
          textTransform: 'none',
          fontWeight: 600,
          borderRadius: 4,
        },
      },
      defaultProps: {
        disableElevation: true,
      },
    },
    MuiCard: {
      styleOverrides: {
        root: {
          backgroundImage: 'none',
          backgroundColor: '#ffffff',
          border: '1px solid #cdd1d5',
        },
      },
      defaultProps: {
        elevation: 0,
      },
    },
    MuiAppBar: {
      styleOverrides: {
        root: {
          backgroundImage: 'none',
          backgroundColor: '#ffffff',
          boxShadow: 'none',
          borderBottom: '1px solid #cdd1d5',
        },
      },
      defaultProps: {
        elevation: 0,
      },
    },
    MuiPaper: {
      styleOverrides: {
        root: {
          backgroundImage: 'none',
        },
      },
    },
  },
});

export default theme;
