import type {
  CreateNoteRequest,
  UpdateNoteRequest,
} from '@knue-bookflow/shared';
import {
  matchMutation,
  type QueryClient,
  useMutation,
  useMutationState,
  useQueryClient,
} from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import {
  createNote,
  deleteNote,
  type NoteItem,
  type NotesResponse,
  updateNote,
} from '../api';
import { refreshQuery } from '../refreshQuery';

// Track each cached query independently, including across observer remounts.
const firstPollError = new WeakMap<object, number>();

export function proofreadInterval(query: {
  state: { data?: NotesResponse; status: string; errorUpdatedAt: number };
}) {
  const { state } = query;
  if (state.status !== 'error') firstPollError.delete(query);
  if (!state.data?.notes.some((note) => note.proofread?.status === 'pending')) {
    return false;
  }

  // A background tab can miss polls. Start the 30s window at the first
  // exhausted refetch, regardless of how old the pending data is.
  if (state.status === 'error') {
    const start = firstPollError.get(query) ?? state.errorUpdatedAt;
    firstPollError.set(query, start);
    if (Date.now() - start >= 30_000) return false;
  }
  return 1500;
}

interface NoteFormData {
  pageNumber: string;
  content: string;
}

const EMPTY_FORM: NoteFormData = { pageNumber: '', content: '' };

export interface NoteForm {
  // Identifies one opening of the form, so a late response can tell whether
  // the form it was sent from is still the one on screen.
  session: symbol;
  // null while adding a new note
  note: NoteItem | null;
  // The text the form opened with, to tell whether anything was typed.
  initialData: NoteFormData;
  data: NoteFormData;
  // The form to open next, while the user is asked to drop the typed text.
  nextForm: NoteForm | null;
}

export interface NoteUpdate {
  kind: 'update';
  noteId: number;
  // The form as it was submitted.
  form: NoteForm;
  data: UpdateNoteRequest;
}

interface NoteReview {
  kind: 'review';
  noteId: number;
  version: string;
  // Left out to dismiss the suggestion.
  content?: string;
}

interface NoteDelete {
  kind: 'delete';
  noteId: number;
}

export type NoteWrite = NoteUpdate | NoteReview | NoteDelete;

// Every page writes saved notes under this key. The mutation cache then shows a
// write that outlived the screen it was sent from.
export const noteWriteKey = (bookId?: number) =>
  bookId === undefined ? ['note-write'] : ['note-write', bookId];

/** The pending writes of one book, or of every book. */
export const usePendingNoteWrites = (bookId?: number) =>
  useMutationState({
    filters: { mutationKey: noteWriteKey(bookId), status: 'pending' },
    select: ({ state }) => state.variables as NoteWrite,
  });

/** Reports how each update, review or delete ends, whichever screen sent it. */
export function useNoteWriteResult(
  onResult: (write: NoteWrite, error: Error | null, data: unknown) => void,
  bookId?: number,
) {
  const queryClient = useQueryClient();
  useEffect(
    () =>
      queryClient.getMutationCache().subscribe((event) => {
        if (event.type !== 'updated') return;
        const { mutation, action } = event;
        if (!matchMutation({ mutationKey: noteWriteKey(bookId) }, mutation)) {
          return;
        }
        const write = mutation.state.variables as NoteWrite;
        if (action.type === 'error') onResult(write, action.error, undefined);
        if (action.type === 'success') onResult(write, null, action.data);
      }),
    [queryClient, bookId, onResult],
  );
}

export const createForm = (note: NoteItem | null): NoteForm => {
  const data = note
    ? { pageNumber: String(note.pageNumber ?? ''), content: note.content }
    : EMPTY_FORM;
  return {
    session: Symbol('note-form'),
    note,
    initialData: data,
    data,
    nextForm: null,
  };
};

const hasUnsavedText = ({ data, initialData }: NoteForm) =>
  data.content !== initialData.content ||
  data.pageNumber !== initialData.pageNumber;

// A refetch may fail. Keep confirmed changes in both existing lists so the
// next edit cannot start from the old text. Never seed a partial list.
export function refreshBookNotes(
  client: QueryClient,
  bookId: number,
  change?: (notes: NoteItem[]) => NoteItem[],
) {
  for (const queryKey of [
    ['notes', bookId],
    ['book', bookId],
  ]) {
    void client.cancelQueries({ queryKey });
    if (change) {
      client.setQueryData<NotesResponse>(
        queryKey,
        (data) => data && { ...data, notes: change(data.notes) },
      );
    }
    void client.invalidateQueries({ queryKey });
  }
  refreshQuery(client, ['books']);
}

export function replaceNote(saved: NoteItem) {
  return (notes: NoteItem[]) =>
    notes
      .map((note) =>
        note.id === saved.id && !(note.updatedAt > saved.updatedAt)
          ? saved
          : note,
      )
      .sort(byPage);
}

const byPage = (a: NoteItem, b: NoteItem) =>
  (a.pageNumber ?? 0) - (b.pageNumber ?? 0) || a.id - b.id;

export function useNoteEditor(bookId: number) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState<NoteForm | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<number | null>(null);
  // The most recent failure; starting another note action clears it.
  const [error, setError] = useState<Error | null>(null);

  // Every query that shows notes, whichever page the note is changed on.
  const refreshNotes = (change?: (notes: NoteItem[]) => NoteItem[]) => {
    refreshBookNotes(queryClient, bookId, change);
    refreshQuery(queryClient, ['practice']);
  };

  const onMutate = () => setError(null);

  // Once the text is saved, a form waiting for an answer opens.
  const closeSession = (session: symbol) =>
    setForm((current) =>
      current?.session === session ? current.nextForm : current,
    );

  const mutationKey = noteWriteKey(bookId);
  const pendingWrites = usePendingNoteWrites(bookId);
  const pendingUpdates = pendingWrites.filter((it) => it.kind === 'update');
  const pendingReview = pendingWrites.find((it) => it.kind === 'review');
  const pendingDelete = pendingWrites.find((it) => it.kind === 'delete');

  useNoteWriteResult((write, failure, data) => {
    if (failure) setError(failure);
    else if (write.kind === 'update') {
      const { session } = write.form;
      const { note } = data as { note: NoteItem };
      setForm((current) => {
        if (current?.session === session) return current.nextForm;
        return current?.nextForm?.session === session
          ? { ...current, nextForm: createForm(note) }
          : current;
      });
    }
  }, bookId);

  const handleEdit = (note: NoteItem) => {
    // The list still shows the old text of a note that is being saved.
    const next =
      pendingUpdates.find(({ noteId }) => noteId === note.id)?.form ??
      createForm(note);
    setForm((current) => {
      if (current?.note?.id === note.id) return current;
      return current && hasUnsavedText(current)
        ? { ...current, nextForm: next }
        : next;
    });
  };

  const createMutation = useMutation({
    onMutate,
    onError: setError,
    mutationFn: ({ data }: { session: symbol; data: CreateNoteRequest }) =>
      createNote(bookId, data),
    onSuccess: ({ note }, { session }) => {
      refreshNotes((notes) =>
        notes.some((item) => item.id === note.id)
          ? notes
          : [...notes, note].sort(byPage),
      );
      closeSession(session);
    },
  });

  const updateMutation = useMutation({
    mutationKey,
    mutationFn: ({ noteId, data }: NoteUpdate) => updateNote(noteId, data),
    // `useNoteWriteResult` above closes the form or shows the error.
    onMutate,
    onSuccess: ({ note }) => refreshNotes(replaceNote(note)),
  });

  // Reviewing a saved note never opens, replaces or closes the main form.
  const reviewMutation = useMutation({
    mutationKey,
    onMutate,
    mutationFn: ({ noteId, version, content }: NoteReview) =>
      updateNote(noteId, { proofread_version: version, content }),
    onSettled: (result, _error, { version }) => {
      refreshNotes(
        result &&
          ((notes) =>
            notes.map((current) =>
              current.id === result.note.id &&
              current.proofread?.status === 'ready' &&
              current.proofread.version === version
                ? result.note
                : current,
            )),
      );
    },
  });

  const deleteMutation = useMutation({
    mutationKey,
    onMutate,
    mutationFn: ({ noteId }: NoteDelete) => deleteNote(noteId),
    onSuccess: (_result, { noteId }) => {
      refreshNotes((notes) => notes.filter((note) => note.id !== noteId));
      setForm((current) =>
        current?.note?.id === noteId ? current.nextForm : current,
      );
    },
  });

  // A successful save closes its form, so text typed meanwhile would be lost.
  const isFormSaving =
    (createMutation.isPending &&
      createMutation.variables.session === form?.session) ||
    pendingUpdates.some((update) => update.form.session === form?.session);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form?.data.content.trim()) return;

    const { session, note } = form;
    const data = {
      page_number: form.data.pageNumber ? Number(form.data.pageNumber) : null,
      content: form.data.content,
    };

    if (note) {
      updateMutation.mutate({ kind: 'update', form, noteId: note.id, data });
    } else {
      createMutation.mutate({ session, data });
    }
  };

  const handleDeleteConfirm = () => {
    if (deleteConfirmId === null) return;
    // Close first, so a second press finds nothing to delete.
    setDeleteConfirmId(null);
    deleteMutation.mutate({ kind: 'delete', noteId: deleteConfirmId });
  };

  return {
    isFormOpen: form !== null,
    openForm: () => setForm(createForm(null)),
    editingNote: form?.note ?? null,
    formData: form?.data ?? EMPTY_FORM,
    setFormData: (data: NoteFormData) =>
      setForm((current) => current && { ...current, data }),
    deleteConfirmId,
    isSaving: createMutation.isPending || pendingUpdates.length > 0,
    isFormSaving,
    isDeleting: pendingDelete !== undefined,
    deletingNoteId: pendingDelete?.noteId ?? null,
    error,
    pendingReview,
    handleReview: (review: Omit<NoteReview, 'kind'>) =>
      reviewMutation.mutate({ kind: 'review', ...review }),
    handleSubmit,
    handleEdit,
    isDiscardConfirmOpen: Boolean(form?.nextForm),
    handleDiscardConfirm: () =>
      // A second press finds no waiting form and must not close the new one.
      setForm((current) => current?.nextForm ?? current),
    handleDiscardCancel: () =>
      setForm((current) => current && { ...current, nextForm: null }),
    handleCancel: () => setForm(null),
    handleDeleteClick: (noteId: number) => setDeleteConfirmId(noteId),
    handleDeleteConfirm,
    handleDeleteCancel: () => setDeleteConfirmId(null),
  };
}
