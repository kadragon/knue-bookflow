import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { Header } from './Header';

describe('Main navigation', () => {
  it.each([
    ['/', '책장'],
    ['/books/42', '책장'],
    ['/search?q=book', '찾기'],
    ['/new-books', '찾기'],
    ['/planned', '대출 예정'],
    ['/requests', '대출 예정'],
    ['/practice', '연습장'],
  ])('marks the current section at %s', (path, label) => {
    render(
      <MemoryRouter initialEntries={[path]}>
        <Header title="테스트" />
      </MemoryRouter>,
    );
    const nav = within(screen.getByRole('navigation', { name: '주 메뉴' }));
    expect(nav.getAllByRole('link').map((link) => link.textContent)).toEqual([
      '책장',
      '찾기',
      '대출 예정',
      '연습장',
    ]);
    expect(nav.getByRole('link', { current: 'page' }).textContent).toBe(label);
    fireEvent.click(screen.getByRole('link', { name: '설정' }));
    expect(nav.queryByRole('link', { current: 'page' })).toBeNull();
    expect(
      screen.getByRole('link', { current: 'page' }).getAttribute('href'),
    ).toBe('/settings/library-accounts');
  });
});
