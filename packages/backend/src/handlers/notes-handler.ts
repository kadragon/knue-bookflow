/**
 * Notes API handler
 * Handles CRUD operations for book notes
 *
 * Trace: spec_id: SPEC-notes-002, task_id: TASK-023
 */

import { z } from 'zod';
import { createBookRepository, createNoteRepository } from '../services';
import { proofread } from '../services/proofread';
import type { Env, NoteRecord, NoteViewModel } from '../types';
import { jsonResponse } from '../utils/response';

const noteFields = z.object({
  page_number: z
    .number()
    .int()
    .positive('must be a positive integer')
    .nullable()
    .optional(),
  content: z
    .string()
    .refine((text) => text.trim().length > 0, 'must be a non-empty string'),
});

const updateNoteSchema = noteFields
  .partial()
  .extend({ proofread_version: z.uuid().optional() })
  .refine(
    (data) =>
      data.proofread_version
        ? data.page_number === undefined
        : data.page_number !== undefined || data.content !== undefined,
    'expected a note edit or proofreading decision',
  );

function invalidNote(error: z.ZodError): Response {
  const issue = error.issues[0];
  return Response.json(
    {
      error: issue.path.length
        ? `${issue.path.join('.')}: ${issue.message}`
        : issue.message,
    },
    { status: 400 },
  );
}

async function fingerprint(content: string) {
  const hash = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(content),
  );
  return btoa(String.fromCharCode(...new Uint8Array(hash)));
}

type Background = Pick<ExecutionContext, 'waitUntil'>;

async function checkNote(
  ai: Ai,
  repo: ReturnType<typeof createNoteRepository>,
  userId: number,
  id: number,
  version: string,
  content: string,
) {
  let result = null;
  try {
    if (!(await repo.wasDismissed(userId, id, await fingerprint(content)))) {
      result = await proofread(ai, content);
    }
  } catch {
    // Provider errors may include private text.
    console.warn('[Notes] Proofreading unavailable');
  }
  try {
    await repo.finishProofread(
      userId,
      id,
      version,
      result ? JSON.stringify(result) : null,
    );
  } catch {
    // Pending entries expire even if this write fails.
    console.warn('[Notes] Could not finish proofreading');
  }
}

function scheduleProofread(
  env: Env,
  ctx: Background | undefined,
  userId: number,
  note: NoteRecord,
  version: string | undefined,
) {
  if (ctx && env.AI && version && note.proof_version === version && note.id) {
    ctx.waitUntil(
      checkNote(
        env.AI,
        createNoteRepository(env.DB),
        userId,
        note.id,
        version,
        note.content,
      ),
    );
  }
}

function proofreadView(record: NoteRecord): NoteViewModel['proofread'] {
  if (!record.proof_version) return;
  if (record.proof_result) {
    return {
      status: 'ready',
      version: record.proof_version,
      ...JSON.parse(record.proof_result),
    };
  }
  if (
    record.proof_started_at &&
    Date.now() - Date.parse(record.proof_started_at) < 30_000
  ) {
    return { status: 'pending' };
  }
}

/**
 * Convert NoteRecord to NoteViewModel
 */
export function toNoteViewModel(record: NoteRecord): NoteViewModel {
  return {
    id: record.id ?? 0,
    bookId: record.book_id,
    pageNumber: record.page_number,
    content: record.content,
    proofread: proofreadView(record),
    createdAt: record.created_at || new Date().toISOString(),
    updatedAt: record.updated_at || new Date().toISOString(),
  };
}

/**
 * GET /api/books/:id/notes
 * Returns all notes for a book sorted by page number
 */
export async function handleGetNotes(
  env: Env,
  userId: number,
  bookId: number,
): Promise<Response> {
  const noteRepository = createNoteRepository(env.DB);
  const bookRepository = createBookRepository(env.DB);

  const book = await bookRepository.findById(userId, bookId);

  if (!book) {
    return new Response(JSON.stringify({ error: 'Book not found' }), {
      status: 404,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      },
    });
  }

  const notes = await noteRepository.findByBookId(userId, bookId);
  const viewModels = notes.map(toNoteViewModel);

  return new Response(JSON.stringify({ notes: viewModels }), {
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  });
}

/**
 * POST /api/books/:id/notes
 * Creates a new note for a book
 */
export async function handleCreateNote(
  env: Env,
  userId: number,
  bookId: number,
  body: unknown,
  ctx?: Background,
): Promise<Response> {
  const parsed = noteFields.safeParse(body);
  if (!parsed.success) return invalidNote(parsed.error);

  const noteRepository = createNoteRepository(env.DB);
  const bookRepository = createBookRepository(env.DB);

  const book = await bookRepository.findById(userId, bookId);

  if (!book) {
    return new Response(JSON.stringify({ error: 'Book not found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const version = ctx && env.AI ? crypto.randomUUID() : undefined;
  const note = await noteRepository.create(userId, {
    ...(version && { proof_version: version }),
    book_id: bookId,
    page_number: parsed.data.page_number ?? null,
    content: parsed.data.content,
  });

  if (!note) {
    return new Response(JSON.stringify({ error: 'Book not found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  scheduleProofread(env, ctx, userId, note, version);
  return new Response(JSON.stringify({ note: toNoteViewModel(note) }), {
    status: 201,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * PUT /api/notes/:id
 * Updates an existing note
 */
export async function handleUpdateNote(
  env: Env,
  userId: number,
  noteId: number,
  body: unknown,
  ctx?: Background,
): Promise<Response> {
  const parsed = updateNoteSchema.safeParse(body);
  if (!parsed.success) return invalidNote(parsed.error);

  const noteRepository = createNoteRepository(env.DB);

  const existing = await noteRepository.findById(userId, noteId);
  if (!existing) {
    return new Response(JSON.stringify({ error: 'Note not found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const { content, proofread_version: expected } = parsed.data;
  const stale = () => jsonResponse({ error: 'Note changed' }, { status: 409 });
  if (expected) {
    if (expected !== existing.proof_version || !existing.proof_result)
      return stale();
    if (content === undefined || content === existing.content) {
      const dismissed = await noteRepository.dismissProofread(
        userId,
        noteId,
        expected,
        await fingerprint(existing.content),
      );
      if (!dismissed) return stale();
      return jsonResponse({
        note: toNoteViewModel({
          ...existing,
          proof_version: null,
          proof_result: null,
        }),
      });
    }
  }

  const version =
    ctx && env.AI && content !== undefined ? crypto.randomUUID() : undefined;
  const updated = await noteRepository.update(userId, noteId, {
    ...parsed.data,
    ...(version && { proof_version: version }),
  });

  if (!updated) return stale();

  scheduleProofread(env, ctx, userId, updated, version);
  return jsonResponse({ note: toNoteViewModel(updated) });
}

/**
 * DELETE /api/notes/:id
 * Deletes a note
 */
export async function handleDeleteNote(
  env: Env,
  userId: number,
  noteId: number,
): Promise<Response> {
  const noteRepository = createNoteRepository(env.DB);

  const existing = await noteRepository.findById(userId, noteId);
  if (!existing) {
    return new Response(JSON.stringify({ error: 'Note not found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const deleted = await noteRepository.delete(userId, noteId);

  return new Response(JSON.stringify({ success: deleted }), {
    headers: { 'Content-Type': 'application/json' },
  });
}
