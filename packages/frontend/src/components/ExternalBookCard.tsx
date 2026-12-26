import { Box, Button, Card, CardContent, Typography } from '@mui/material';
import type { ReactNode } from 'react';
import type { ExternalSearchResultItem } from '../api';
import { BookCover } from './BookCover';
import { DateLabel } from './DateLabel';

/**
 * One keyword-search result with a single action button: 신청 on the
 * search page fallback, 등록 in the manual registration dialog.
 */
export function ExternalBookCard({
  item,
  actionLabel,
  actionIcon,
  onAction,
  isSaving,
}: {
  item: ExternalSearchResultItem;
  actionLabel: string;
  actionIcon: ReactNode;
  onAction: (item: ExternalSearchResultItem) => void;
  isSaving: boolean;
}) {
  return (
    <Card
      variant="outlined"
      sx={{ display: 'flex', minHeight: 160, gap: 2, p: 1.5 }}
    >
      <Box
        sx={{
          width: 'min(32%, 144px)',
          flexShrink: 0,
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'center',
          bgcolor: 'background.paper',
        }}
      >
        <BookCover book={item} fit="contain" />
      </Box>
      <CardContent
        sx={{
          flex: 1,
          minWidth: 0,
          p: 0,
          '&:last-child': { pb: 0 },
          display: 'flex',
          flexDirection: 'column',
          gap: 0.5,
        }}
      >
        <Typography
          variant="h6"
          component="h3"
          sx={{ fontSize: '1rem', fontWeight: 600 }}
        >
          {item.title}
        </Typography>
        {item.author && (
          <Typography variant="body2" color="text.secondary">
            {item.author}
          </Typography>
        )}
        {item.publisher && (
          <Typography variant="caption" color="text.secondary">
            {item.publisher}
            {item.pubDate && (
              <>
                {' '}
                · <DateLabel>{item.pubDate}</DateLabel>
              </>
            )}
          </Typography>
        )}
        <Typography variant="caption" color="text.secondary">
          ISBN: {item.isbn13}
        </Typography>
        <Button
          variant="contained"
          color="secondary"
          startIcon={actionIcon}
          onClick={() => onAction(item)}
          disabled={isSaving}
          sx={{ alignSelf: 'flex-start', mt: 1, borderRadius: 999 }}
        >
          {actionLabel}
        </Button>
      </CardContent>
    </Card>
  );
}
