import { Box } from '@mui/material';
import { useState } from 'react';
import type { ExternalSearchResultItem } from '../api';

const colors = [
  { bgcolor: '#1C5D6B', color: '#F2FAFA' },
  { bgcolor: '#7A2E3A', color: '#FBEFEA' },
  { bgcolor: '#D9D4C7', color: '#22201C' },
  { bgcolor: '#22405C', color: '#FFFFFF' },
  { bgcolor: '#D8C7A6', color: '#2A2218' },
  { bgcolor: '#97502F', color: '#FFFFFF' },
  { bgcolor: '#395F79', color: '#FFFFFF' },
  { bgcolor: '#EEB94E', color: '#241F1D' },
  { bgcolor: '#537040', color: '#FFFFFF' },
  { bgcolor: '#A6C9C0', color: '#241F1D' },
  { bgcolor: '#B8A6D4', color: '#241F1D' },
  { bgcolor: '#853F60', color: '#FFFFFF' },
  { bgcolor: '#D88D45', color: '#241F1D' },
  { bgcolor: '#4F4776', color: '#FFFFFF' },
  { bgcolor: '#AE4636', color: '#FFFFFF' },
  { bgcolor: '#92B6D2', color: '#241F1D' },
  { bgcolor: '#24534A', color: '#FFFFFF' },
  { bgcolor: '#624434', color: '#FFFFFF' },
  { bgcolor: '#E3AAA1', color: '#241F1D' },
];

export function coverColor(title: string, author: string | null) {
  let hash = 0;
  for (const char of `${title}|${author ?? ''}`) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  }
  return colors[hash % colors.length];
}

interface BookCoverProps {
  book: Pick<ExternalSearchResultItem, 'title' | 'author' | 'coverUrl'>;
  width?: number | string;
  height?: number | string;
  fit?: 'cover' | 'contain';
}

export function BookCover({
  book: { title, author, coverUrl },
  width = '100%',
  height,
  fit = 'cover',
}: BookCoverProps) {
  const [failed, setFailed] = useState<string>();
  const src = coverUrl?.trim();
  const frame = {
    width,
    height,
    maxWidth: '100%',
    aspectRatio: '5 / 7',
    flexShrink: 0,
    alignSelf: 'center',
    borderRadius: '2px 4px 4px 2px',
    boxShadow: '0 10px 18px rgba(0, 0, 0, .35)',
  };

  if (src && src !== failed) {
    return (
      <Box
        component="img"
        loading="lazy"
        src={src}
        alt={title}
        onError={() => setFailed(src)}
        sx={{ ...frame, objectFit: fit }}
      />
    );
  }

  return (
    <Box
      role="img"
      aria-label={author ? `${title} 표지, ${author}` : `${title} 표지`}
      data-title={title}
      data-author={author}
      sx={{
        ...frame,
        ...coverColor(title, author),
        containerType: 'inline-size',
        textAlign: 'left',
        lineHeight: 1.25,
        overflow: 'hidden',
        wordBreak: 'keep-all',
        overflowWrap: 'anywhere',
        '&::before, &::after': {
          display: '-webkit-box',
          WebkitBoxOrient: 'vertical',
          overflow: 'hidden',
          mx: '10%',
          ml: '14%',
        },
        '&::before': {
          content: 'attr(data-title)',
          mt: '10%',
          fontSize: 'clamp(12px, 13cqw, 21px)',
          fontWeight: 700,
          WebkitLineClamp: 4,
        },
        '&::after': {
          content: 'attr(data-author)',
          mt: '4%',
          fontSize: 'clamp(11px, 11cqw, 15px)',
          WebkitLineClamp: 2,
        },
      }}
    />
  );
}
