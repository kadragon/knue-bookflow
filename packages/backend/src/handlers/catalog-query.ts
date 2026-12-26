import { z } from 'zod';

function decimal(min: number, max: number, error: string) {
  return z
    .string()
    .regex(/^\d+$/, error)
    .transform(Number)
    .refine((value) => value >= min && value <= max, error);
}

const catalogPage = z
  .object({
    library: z
      .enum(['knue', 'sejong'], 'Invalid library parameter')
      .default('knue'),
    max: decimal(1, 100, 'Invalid max parameter (1-100)').optional(),
    offset: decimal(
      0,
      Number.MAX_SAFE_INTEGER,
      'Invalid offset parameter (>= 0)',
    ).default(0),
  })
  .refine(
    ({ library, max = 10, offset }) =>
      library !== 'sejong' || (max === 10 && offset % 10 === 0),
    'Sejong requires max=10 and an offset divisible by 10',
  );

const required = 'Query parameter is required';
export const searchQuery = catalogPage.safeExtend({
  query: z.string(required).trim().min(1, required),
});

export const newBooksQuery = catalogPage
  .safeExtend({
    days: decimal(1, 365, 'Invalid days parameter (1-365)').default(30),
  })
  .refine(
    ({ library, days }) => library !== 'sejong' || [30, 60, 90].includes(days),
    'Invalid days parameter for Sejong (30, 60, 90)',
  );
