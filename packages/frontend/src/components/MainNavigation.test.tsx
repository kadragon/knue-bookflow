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

  it.each([
    ['찾기', '검색', '/search', '신작', '/new-books'],
    ['대출 예정', '대출 예정', '/planned', '신청', '/requests'],
  ])(
    'switches between both %s pages',
    (section, first, firstPath, second, secondPath) => {
      render(
        <MemoryRouter>
          <Header title="테스트" />
        </MemoryRouter>,
      );
      fireEvent.click(screen.getByRole('link', { name: section }));
      const group = within(
        screen.getByRole('group', { name: `${section} 메뉴` }),
      );
      expect(
        group.getByRole('link', { current: 'page' }).getAttribute('href'),
      ).toBe(firstPath);
      fireEvent.click(group.getByRole('link', { name: second }));
      expect(
        group.getByRole('link', { current: 'page' }).getAttribute('href'),
      ).toBe(secondPath);
      fireEvent.click(group.getByRole('link', { name: first }));
      expect(
        group.getByRole('link', { current: 'page' }).getAttribute('href'),
      ).toBe(firstPath);
    },
  );
});
