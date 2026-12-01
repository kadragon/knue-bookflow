/**
 * Notes API handler
 * Handles CRUD operations for book notes
 *
 * Trace: spec_id: SPEC-notes-002, task_id: TASK-023
 */

import { z } from 'zod';
import { createBookRepository, createNoteRepository } from '../services';
import type { Env, NoteRecord, NoteViewModel } from '../types';

const noteFields = z.object({
  page_number: z
    .number()
    .int()
    .positive('must be a positive integer')
    .nullable()
    .optional(),
  content: z.string().trim().min(1, 'must be a non-empty string'),
});

const updateNoteSchema = noteFields
  .partial()
  .refine(
    (data) => data.page_number !== undefined || data.content !== undefined,
    'page_number or content is required',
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

/**
 * Convert NoteRecord to NoteViewModel
 */
function toNoteViewModel(record: NoteRecord): NoteViewModel {
  return {
    id: record.id ?? 0,
    bookId: record.book_id,
    pageNumber: record.page_number,
    content: record.content,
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

  const note = await noteRepository.create(userId, {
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

  const updated = await noteRepository.update(userId, noteId, parsed.data);

  if (!updated) {
    return new Response(JSON.stringify({ error: 'Failed to update note' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  return new Response(JSON.stringify({ note: toNoteViewModel(updated) }), {
    headers: { 'Content-Type': 'application/json' },
  });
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
