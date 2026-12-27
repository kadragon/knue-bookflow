import { describe, expect, it, vi } from 'vitest';
import {
  createPlannedLoanDismissalRepository,
  PlannedLoanDismissalRepository,
} from '../planned-loan-dismissal-repository';

const USER_ID = 7;

function createMockD1(): D1Database {
  const mockPrepare = vi.fn();
  const mockBind = vi.fn();
  const mockRun = vi.fn();
  const mockAll = vi.fn();

  mockPrepare.mockReturnValue({
    bind: mockBind,
  });

  mockBind.mockReturnValue({
    run: mockRun,
    all: mockAll,
  });

  return {
    prepare: mockPrepare,
    dump: vi.fn(),
    batch: vi.fn(),
    exec: vi.fn(),
  } as unknown as D1Database;
}

describe('PlannedLoanDismissalRepository', () => {
  it('marks catalog id as dismissed via INSERT OR IGNORE', async () => {
    const mockDb = createMockD1();
    const repository = new PlannedLoanDismissalRepository(mockDb);
    const mockBind = vi.fn().mockReturnValue({
      run: vi.fn().mockResolvedValue({ meta: { changes: 1 } }),
    });
    (mockDb.prepare as ReturnType<typeof vi.fn>).mockReturnValue({
      bind: mockBind,
    });

    await repository.markDismissed(USER_ID, 'knue', '123');

    expect(mockDb.prepare).toHaveBeenCalledWith(
      expect.stringContaining('INSERT OR IGNORE INTO planned_loan_dismissals'),
    );
    expect(mockBind).toHaveBeenCalledWith(USER_ID, 'knue', '123');
  });

  it('reads dismissed catalog ids through the database supplied to the factory', async () => {
    const mockDb = createMockD1();
    const repository = createPlannedLoanDismissalRepository(mockDb);
    const mockBind = vi.fn().mockReturnValue({
      all: vi.fn().mockResolvedValue({
        results: [{ catalog_id: '123' }, { catalog_id: '456' }],
      }),
    });
    (mockDb.prepare as ReturnType<typeof vi.fn>).mockReturnValue({
      bind: mockBind,
    });

    const ids = await repository.findAllCatalogIds(USER_ID, 'knue');

    expect(ids).toEqual(['123', '456']);
    expect(mockDb.prepare).toHaveBeenCalledWith(
      'SELECT catalog_id FROM planned_loan_dismissals WHERE user_id = ? AND library = ?',
    );
    expect(mockBind).toHaveBeenCalledWith(USER_ID, 'knue');
  });
});

describe('createPlannedLoanDismissalRepository', () => {
  it('creates repository instance', () => {
    const mockDb = createMockD1();
    const repository = createPlannedLoanDismissalRepository(mockDb);
    expect(repository).toBeInstanceOf(PlannedLoanDismissalRepository);
  });
});
