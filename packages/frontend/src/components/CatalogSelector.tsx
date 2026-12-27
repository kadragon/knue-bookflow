import Search from '@mui/icons-material/Search';
import {
  Box,
  IconButton,
  InputAdornment,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
} from '@mui/material';
import { useNavigate } from 'react-router-dom';
import type { Library } from '../api';
import { LIBRARY_NAMES } from '../constants';

export function CatalogSelector({
  library,
  onChange,
  input,
  onInput,
  filterArrivals = false,
  onSubmitQuery,
}: {
  library: Library;
  onChange: (library: Library) => void;
  input: string;
  onInput: (value: string) => void;
  filterArrivals?: boolean;
  onSubmitQuery?: (query: string) => void;
}) {
  const navigate = useNavigate();
  return (
    <Box
      component="form"
      onSubmit={(event) => {
        event.preventDefault();
        const q = input.trim();
        if (!q) return;
        onSubmitQuery?.(q);
        navigate(`/search?${new URLSearchParams({ library, q, page: '1' })}`);
      }}
      sx={{
        display: 'flex',
        flexDirection: { xs: 'column', md: 'row' },
        alignItems: 'flex-start',
        gap: 2,
        mt: { xs: 1, md: 3 },
        mb: 2,
      }}
    >
      <TextField
        fullWidth
        autoFocus={!filterArrivals}
        placeholder="제목, 저자, ISBN"
        value={input}
        onChange={(event) => onInput(event.target.value)}
        helperText={
          filterArrivals
            ? '입력하면 불러온 신착 도서에서 찾아요. 검색 버튼을 누르면 전체 도서에서 찾아요.'
            : undefined
        }
        slotProps={{
          htmlInput: { 'aria-label': '도서 검색' },
          input: {
            endAdornment: (
              <InputAdornment
                position="end"
                sx={{ color: 'background.default' }}
              >
                <IconButton
                  aria-label="검색"
                  type="submit"
                  disabled={!input.trim()}
                  sx={{
                    color: 'inherit',
                    '&.Mui-disabled': { color: 'inherit' },
                  }}
                >
                  <Search />
                </IconButton>
              </InputAdornment>
            ),
            sx: {
              bgcolor: 'text.primary',
              color: 'background.default',
              borderRadius: 999,
              pl: 1,
              pr: 0.5,
              height: 50,
              colorScheme: 'light',
              '& .MuiInputBase-input::placeholder': {
                color: 'background.default',
              },
              '&.Mui-focused': {
                outline: '2px solid',
                outlineColor: 'primary.main',
                outlineOffset: 2,
              },
            },
          },
        }}
      />
      <ToggleButtonGroup
        aria-label="도서관 선택"
        exclusive
        fullWidth
        value={library}
        onChange={(_, next: Library | null) => {
          if (next) onChange(next);
        }}
        sx={{
          '& .MuiToggleButton-root:first-of-type': {
            borderRadius: '999px 0 0 999px',
          },
          '& .MuiToggleButton-root:last-of-type': {
            borderRadius: '0 999px 999px 0',
          },
          maxWidth: { md: 420 },
          '& .MuiToggleButton-root': {
            minHeight: 46,
            px: 1,
            py: 1,
            wordBreak: 'keep-all',
            fontSize: { xs: 14, sm: 15 },
            color: 'text.primary',
            borderColor: 'secondary.dark',
            '&.Mui-selected, &.Mui-selected:hover': {
              bgcolor: 'text.primary',
              color: 'background.default',
            },
          },
        }}
      >
        <ToggleButton value="knue">{LIBRARY_NAMES.knue}</ToggleButton>
        <ToggleButton value="sejong">{LIBRARY_NAMES.sejong}</ToggleButton>
      </ToggleButtonGroup>
    </Box>
  );
}
