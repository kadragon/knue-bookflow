/**
 * Planned Loans Handler
 * Manage borrow-later list from search/new books
 *
 * Trace: spec_id: SPEC-loan-plan-001, SPEC-loan-plan-002, SPEC-backend-refactor-001
 *        task_id: TASK-043, TASK-047, TASK-061, TASK-067, TASK-079
 *        spec_id: SPEC-deps-001
 */

import { z } from 'zod';
import { lookupAvailability } from '../services/availability';
import {
  createPlannedLoanRepository,
  DuplicatePlannedLoanError,
  type PlannedLoanRepository,
} from '../services/planned-loan-repository';
import type {
  BranchAvailability,
  CreatePlannedLoanRequest,
  Env,
  PlannedLoanRecord,
  PlannedLoanViewModel,
} from '../types';
import { normalizeBranchVolumes } from '../utils';

type PlannedRepo = Pick<
  PlannedLoanRepository,
  'findAll' | 'findByCatalogId' | 'create'
>;

const branchSchema = z.object({
  branchId: z.number('branchId is required'),
  branchName: z.string('branchName is required'),
  volumes: z.number('volumes is required'),
  callNumber: z.string().nullable().optional(),
});

const plannedLoanSchema = z
  .object({
    library: z.enum(['knue', 'sejong']),
    catalogId: z
      .string()
      .refine((id) => id.trim().length > 0, 'catalogId is required'),
    libraryId: z.never().optional(),
    source: z
      .enum(['new_books', 'search', 'request_book'], {
        error: 'source must be new_books, search, or request_book',
      })
      .optional(),
    title: z.string('title is required').trim().min(1, 'title is required'),
    author: z.string('author is required').trim().min(1, 'author is required'),
    publisher: z.string().nullable().optional(),
    year: z.string().nullable().optional(),
    isbn: z.string().nullable().optional(),
    coverUrl: z.string().nullable().optional(),
    materialType: z.string().nullable().optional(),
    branchVolumes: z
      .preprocess(
        (value) => normalizeBranchVolumes(value),
        z.array(branchSchema),
      )
      .optional()
      .default([]),
  })
  .refine((data) => data.source !== undefined, {
    path: ['source'],
    message: 'source is required',
  });

function toViewModel(record: PlannedLoanRecord): PlannedLoanViewModel {
  let branchVolumes: BranchAvailability[] = [];
  try {
    const parsed = JSON.parse(record.branch_volumes || '[]');
    const result = branchSchema.array().safeParse(parsed);
    if (result.success) {
      branchVolumes = result.data;
    }
  } catch (error) {
    console.warn('[PlannedLoans] Failed to parse branch_volumes', error);
  }

  return {
    id: record.id ?? 0,
    library: record.library,
    catalogId: record.catalog_id,
    source: record.source,
    title: record.title,
    author: record.author,
    publisher: record.publisher,
    year: record.year,
    isbn: record.isbn,
    coverUrl: record.cover_url,
    materialType: record.material_type,
    branchVolumes,
    availability: null,
    createdAt: record.created_at ?? '',
  };
}

// Cached KNUE clients send only a numeric libraryId. Never infer a library
// when a client also supplied either field of the new identity.
const legacyPlan = z.looseObject({
  libraryId: z.int().positive(),
  library: z.never().optional(),
  catalogId: z.never().optional(),
});

function validatePayload(body: unknown): {
  payload?: CreatePlannedLoanRequest;
  error?: string;
} {
  const legacy = legacyPlan.safeParse(body);
  if (legacy.success) {
    const { libraryId, ...rest } = legacy.data;
    body = { ...rest, library: 'knue', catalogId: String(libraryId) };
  }
  const parsed = plannedLoanSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    if (!issue) return { error: 'Invalid request body' };

    const path = issue.path.length > 0 ? issue.path.join('.') : '';
    const message = path ? `${path}: ${issue.message}` : issue.message;
    return { error: message || 'Invalid request body' };
  }

  if (parsed.data.source === undefined) {
    return { error: 'source is required' };
  }

  return {
    payload: { ...parsed.data, source: parsed.data.source },
  };
}

function duplicatePlannedLoanResponse(): Response {
  return new Response(
    JSON.stringify({
      code: 'DUPLICATE_PLANNED_LOAN',
      message: 'Planned loan already exists for this book',
    }),
    {
      status: 409,
      headers: { 'Content-Type': 'application/json' },
    },
  );
}

export async function handleCreatePlannedLoan(
  env: Env,
  userId: number,
  request: Request,
  repo: PlannedRepo = createPlannedLoanRepository(env.DB),
): Promise<Response> {
  try {
    const body = await request.json().catch(() => null);
    const { payload, error } = validatePayload(body);

    if (error || !payload) {
      return new Response(
        JSON.stringify({ code: 'INVALID_REQUEST', message: error }),
        {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        },
      );
    }

    const existing = await repo.findByCatalogId(
      userId,
      payload.library,
      payload.catalogId,
    );
    if (existing) {
      return duplicatePlannedLoanResponse();
    }

    const created = await repo.create(userId, {
      library: payload.library,
      catalog_id: payload.catalogId,
      source: payload.source,
      title: payload.title,
      author: payload.author,
      publisher: payload.publisher ?? null,
      year: payload.year ?? null,
      isbn: payload.isbn ?? null,
      cover_url: payload.coverUrl ?? null,
      material_type: payload.materialType ?? null,
      branch_volumes: JSON.stringify(payload.branchVolumes ?? []),
    });

    return new Response(JSON.stringify({ item: toViewModel(created) }), {
      status: 201,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    // A concurrent add of the same book passed the check above and won.
    if (error instanceof DuplicatePlannedLoanError) {
      return duplicatePlannedLoanResponse();
    }
    console.error('[PlannedLoans] Failed to create planned loan', error);
    return new Response(JSON.stringify({ error: 'Internal Server Error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

export async function handleGetPlannedLoans(
  env: Env,
  userId: number,
  repo: PlannedRepo = createPlannedLoanRepository(env.DB),
): Promise<Response> {
  try {
    const items = await repo.findAll(userId);
    const view = items
      .map(toViewModel)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const withAvailability = await Promise.all(
      view.map(async (item) => {
        if (item.library !== 'knue') return item;
        const id = Number(item.catalogId);
        if (
          !Number.isSafeInteger(id) ||
          id <= 0 ||
          String(id) !== item.catalogId
        ) {
          return item;
        }
        return { ...item, availability: await lookupAvailability(id) };
      }),
    );

    return new Response(JSON.stringify({ items: withAvailability }), {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    console.error('[PlannedLoans] Failed to list planned loans', error);
    return new Response(JSON.stringify({ error: 'Internal Server Error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

export async function handleDeletePlannedLoan(
  env: Env,
  userId: number,
  id: number,
): Promise<Response> {
  try {
    const deleted = await createPlannedLoanRepository(env.DB).deleteById(
      userId,
      id,
    );

    return new Response(JSON.stringify({ success: deleted }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('[PlannedLoans] Failed to delete planned loan', error);
    return new Response(JSON.stringify({ error: 'Internal Server Error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

// Export types for tests
export type { BranchAvailability, CreatePlannedLoanRequest };
