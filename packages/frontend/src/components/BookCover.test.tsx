import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { BookCover } from './BookCover';

const book = { title: '작별하지 않는다', author: '한강', coverUrl: null };

it('gives the same book the same solid cover at different sizes', () => {
  render(
    <>
      <BookCover book={book} width={100} />
      <BookCover book={{ ...book, coverUrl: ' ' }} width={200} />
      <BookCover book={{ ...book, title: '소년이 온다' }} />
    </>,
  );
  const covers = screen.getAllByRole('img', {
    name: '작별하지 않는다 표지, 한강',
  });
  expect(covers).toHaveLength(2);
  expect(covers[0].dataset.title).toBe(book.title);
  expect(covers[0].dataset.author).toBe(book.author);
  const other = screen.getByRole('img', { name: '소년이 온다 표지, 한강' });
  const color = getComputedStyle(covers[0]).backgroundColor;
  expect(color).not.toBe('rgba(0, 0, 0, 0)');
  expect(getComputedStyle(other).backgroundColor).not.toBe(color);
  expect(getComputedStyle(covers[1]).backgroundColor).toBe(color);
});

it('replaces a broken image but tries a new URL for the same book', () => {
  const { rerender } = render(
    <BookCover book={{ ...book, coverUrl: '/broken.jpg' }} />,
  );
  fireEvent.error(screen.getByRole('img', { name: book.title }));
  expect(
    screen.getByRole('img', { name: '작별하지 않는다 표지, 한강' }),
  ).toBeTruthy();
  rerender(<BookCover book={{ ...book, coverUrl: '/fixed.jpg' }} />);
  expect(screen.getByRole('img').getAttribute('src')).toBe('/fixed.jpg');
});
