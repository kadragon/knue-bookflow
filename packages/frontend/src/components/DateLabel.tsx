import { Box } from '@mui/material';

export function DateLabel({ children }: { children: string }) {
  return (
    <Box component="span" sx={{ display: 'inline-block', maxWidth: '100%' }}>
      {children}
    </Box>
  );
}
