import { ToggleButton, ToggleButtonGroup } from '@mui/material';
import type { Library } from '../api';
import { LIBRARY_NAMES } from '../constants';

export function CatalogSelector({
  library,
  onChange,
}: {
  library: Library;
  onChange: (library: Library) => void;
}) {
  return (
    <ToggleButtonGroup
      aria-label="도서관 선택"
      exclusive
      fullWidth
      color="primary"
      value={library}
      onChange={(_, next: Library | null) => {
        if (next) onChange(next);
      }}
      sx={{
        mt: 3,
        maxWidth: 440,
        '& .MuiToggleButton-root': {
          px: 1,
          wordBreak: 'keep-all',
          fontSize: { xs: '0.875rem', sm: '1rem' },
        },
      }}
    >
      <ToggleButton value="knue">{LIBRARY_NAMES.knue}</ToggleButton>
      <ToggleButton value="sejong">{LIBRARY_NAMES.sejong}</ToggleButton>
    </ToggleButtonGroup>
  );
}
