import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { BottomNavigation } from './BottomNavigation';

describe('BottomNavigation', () => {
  it('keeps all labels visible and marks the current destination', () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <BottomNavigation />
      </MemoryRouter>,
    );
    for (const label of [
      '내 책장',
      '검색',
      '신작',
      '대출 예정',
      '신청',
      '연습장',
    ]) {
      const button = screen.getByRole('button', { name: label });
      expect(
        button
          .querySelector('.MuiBottomNavigationAction-label')
          ?.classList.contains('MuiBottomNavigationAction-iconOnly'),
      ).toBe(false);
    }
    expect(
      screen
        .getByRole('button', { name: '내 책장' })
        .getAttribute('aria-current'),
    ).toBe('page');
    fireEvent.click(screen.getByRole('button', { name: '검색' }));
    expect(
      screen.getByRole('button', { name: '검색' }).getAttribute('aria-current'),
    ).toBe('page');
  });
});
