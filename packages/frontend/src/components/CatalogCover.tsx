import { Box } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { type CatalogBookItem, getBookByIsbn } from '../api';
import { BookCover } from './BookCover';

// Share four slots across both lists. Hand a released slot directly to the
// next waiter so a new card cannot jump ahead of an already queued one.
let available = 4;
const waiting: Array<() => void> = [];

async function lookup(isbn: string, signal: AbortSignal) {
  if (available) available--;
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    signal.throwIfAborted();
    return await getBookByIsbn(isbn, signal);
  } finally {
    const next = waiting.shift();
    if (next) next();
    else available++;
  }
}

type Props = {
  book: Pick<CatalogBookItem, 'title' | 'author' | 'coverUrl' | 'isbn'>;
  layout: 'new' | 'search';
};

export function CatalogCover({ book, layout }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const isbn = book.isbn?.replace(/[\s-]/g, '').toUpperCase();
  const libraryCover = book.coverUrl?.trim();

  const needsLookup =
    !libraryCover && !!isbn && /^(?:\d{9}[\dX]|\d{13})$/.test(isbn);
  useEffect(() => {
    if (
      !needsLookup ||
      !ref.current ||
      typeof IntersectionObserver === 'undefined'
    )
      return;
    const observer = new IntersectionObserver(
      (entries) => setNear(entries[entries.length - 1].isIntersecting),
      { rootMargin: '240px' },
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [needsLookup]);

  // Detach from the query on scroll-out so React Query cancels obsolete work.
  const target = near && needsLookup ? isbn : null;
  const { data } = useQuery({
    queryKey: ['catalog-cover', target],
    queryFn: ({ signal }) => (target ? lookup(target, signal) : null),
    enabled: !!target,
    staleTime: 1000 * 60 * 30,
    retry: false,
  });
  const src = libraryCover || data?.book.coverUrl;
  const isNew = layout === 'new';
  return (
    <Box
      ref={ref}
      sx={{
        width: isNew ? 100 : '100%',
        display: 'flex',
        transition: 'transform 0.2s',
        '&:hover': book.isbn ? { transform: 'scale(1.05)' } : {},
      }}
    >
      <BookCover
        book={{ ...book, coverUrl: src ?? null }}
        fit={isNew ? 'cover' : 'contain'}
      />
    </Box>
  );
}
