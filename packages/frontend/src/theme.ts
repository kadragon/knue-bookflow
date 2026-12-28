import { createTheme } from '@mui/material/styles';
import { PAGE_CONTAINER_PADDING_BOTTOM } from './constants';

const ground = '#241F1D';
const surface = '#332C28';
const text = '#F6F1EC';
const muted = '#BDB2AA';
const divider = '#40372F';
const outline = '#85786E';
const ink = '#241705';
const target = { minWidth: 44, minHeight: 44 };

const theme = createTheme({
  motion: { reducedMotion: 'system' },
  palette: {
    mode: 'dark',
    background: { default: ground, paper: surface },
    primary: { main: '#F2B84B', dark: '#DCA13B', contrastText: ink },
    secondary: { main: '#D8C7A6', dark: '#BDAA89', contrastText: ink },
    success: { main: '#A8D6B0', dark: '#86BA92', contrastText: ink },
    warning: { main: '#F8B592', dark: '#E89B79', contrastText: ink },
    error: { main: '#FFAAA4', dark: '#EB8E88', contrastText: ink },
    info: { main: '#ACCFEC', dark: '#89B4DA', contrastText: ink },
    text: { primary: text, secondary: muted, disabled: muted },
    action: { active: text, disabled: muted, disabledBackground: divider },
    divider,
  },
  typography: {
    fontFamily: '"Gothic A1", system-ui, sans-serif',
    body1: { fontSize: '1rem', lineHeight: 1.6 },
    body2: { fontSize: '0.9375rem', lineHeight: 1.5 },
    caption: { fontSize: '0.8125rem' },
    button: { fontSize: '0.9375rem', fontWeight: 700, textTransform: 'none' },
    h4: {
      fontSize: '1.375rem',
      fontWeight: 800,
      '@media (min-width:900px)': { fontSize: '1.75rem' },
    },
    h5: { fontSize: '1.375rem', fontWeight: 700 },
    h6: { fontSize: '1.125rem', fontWeight: 700 },
  },
  shape: { borderRadius: 6 },
  components: {
    MuiCircularProgress: { defaultProps: { 'aria-label': '불러오는 중' } },
    MuiCssBaseline: {
      styleOverrides: {
        body: { colorScheme: 'dark', overflowWrap: 'anywhere' },
        '@media (max-width:899.95px)': {
          html: { scrollPaddingBottom: PAGE_CONTAINER_PADDING_BOTTOM.xs },
        },
        '@media print': {
          body: { colorScheme: 'light', backgroundColor: '#fff' },
        },
      },
    },
    MuiButtonBase: {
      styleOverrides: {
        root: {
          ...target,
          '&.Mui-focusVisible': {
            outline: '2px solid currentColor',
            outlineOffset: 2,
          },
        },
      },
    },
    MuiButton: {
      defaultProps: { disableElevation: true },
      styleOverrides: {
        root: {
          wordBreak: 'keep-all',
          '&.MuiButton-contained.Mui-focusVisible': { outlineOffset: -5 },
        },
      },
    },
    MuiLink: {
      defaultProps: { color: 'info.main' },
      styleOverrides: {
        root: { display: 'inline-flex', alignItems: 'center', ...target },
      },
    },
    MuiToggleButton: {
      styleOverrides: {
        root: {
          borderColor: outline,
          '&.Mui-focusVisible': { outlineOffset: -5 },
        },
      },
    },
    MuiOutlinedInput: {
      styleOverrides: {
        root: {
          minHeight: 44,
          '&.MuiInputBase-sizeSmall:not(.MuiInputBase-multiline) .MuiOutlinedInput-input':
            {
              paddingBlock: '11px',
            },
        },
        notchedOutline: { borderColor: outline },
        input: { '&::placeholder': { opacity: 1, color: muted } },
      },
    },
    MuiPaper: { styleOverrides: { root: { backgroundImage: 'none' } } },
    MuiSnackbar: {
      styleOverrides: {
        root: {
          '@media (max-width:899.95px)': {
            bottom: 'calc(80px + env(safe-area-inset-bottom))',
          },
        },
      },
    },
  },
});

export default theme;
