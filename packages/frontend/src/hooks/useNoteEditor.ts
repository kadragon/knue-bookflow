import type {
  CreateNoteRequest,
  UpdateNoteRequest,
} from '@knue-bookflow/shared';
import {
  type QueryClient,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import { useState } from 'react';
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

interface NoteForm {
  // Identifies one opening of the form, so a late response can tell whether
  // the form it was sent from is still the one on screen.
  session: symbol;
  // null while adding a new note
  note: NoteItem | null;
  // The text the form opened with, to tell whether anything was typed.
  initialData: NoteFormData;
  data: NoteFormData;
  // The note to edit next, while the user is asked to drop the typed text.
  nextNote: NoteItem | null;
}

const createForm = (note: NoteItem | null): NoteForm => {
  const data = note
    ? { pageNumber: String(note.pageNumber ?? ''), content: note.content }
    : EMPTY_FORM;
  return {
    session: Symbol('note-form'),
    note,
    initialData: data,
    data,
    nextNote: null,
  };
};

const hasUnsavedText = ({ data, initialData }: NoteForm) =>
  data.content !== initialData.content ||
  data.pageNumber !== initialData.pageNumber;

// Once the text is saved or its note deleted, a note waiting for an answer opens.
const closeForm = ({ nextNote }: NoteForm) => nextNote && createForm(nextNote);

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

  const reportError = {
    onMutate: () => setError(null),
    onError: (failure: Error) => setError(failure),
  };

  const closeSession = (session: symbol) =>
    setForm((current) =>
      current?.session === session ? closeForm(current) : current,
    );

  const handleEdit = (note: NoteItem) =>
    setForm((current) => {
      if (current?.note?.id === note.id) return current;
      return current && hasUnsavedText(current)
        ? { ...current, nextNote: note }
        : createForm(note);
    });

  const createMutation = useMutation({
    ...reportError,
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
    ...reportError,
    mutationFn: ({
      noteId,
      data,
    }: {
      session: symbol;
      noteId: number;
      data: UpdateNoteRequest;
    }) => updateNote(noteId, data),
    onSuccess: ({ note }, { session }) => {
      refreshNotes(replaceNote(note));
      closeSession(session);
    },
  });

  // Reviewing a saved note never opens, replaces or closes the main form.
  const reviewMutation = useMutation({
    ...reportError,
    mutationFn: ({
      noteId,
      version,
      content,
    }: {
      noteId: number;
      version: string;
      content?: string;
    }) => updateNote(noteId, { proofread_version: version, content }),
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
    ...reportError,
    mutationFn: (noteId: number) => deleteNote(noteId),
    onSuccess: (_result, noteId) => {
      refreshNotes((notes) => notes.filter((note) => note.id !== noteId));
      setForm((current) =>
        current?.note?.id === noteId ? closeForm(current) : current,
      );
    },
  });

  // A successful save closes its form, so text typed meanwhile would be lost.
  const isFormSaving = [createMutation, updateMutation].some(
    ({ isPending, variables }) =>
      isPending && variables?.session === form?.session,
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form?.data.content.trim()) return;

    const { session, note } = form;
    const data = {
      page_number: form.data.pageNumber ? Number(form.data.pageNumber) : null,
      content: form.data.content,
    };

    if (note) {
      updateMutation.mutate({ session, noteId: note.id, data });
    } else {
      createMutation.mutate({ session, data });
    }
  };

  const handleDeleteConfirm = () => {
    if (deleteConfirmId === null) return;
    // Close first, so a second press finds nothing to delete.
    setDeleteConfirmId(null);
    deleteMutation.mutate(deleteConfirmId);
  };

  return {
    isFormOpen: form !== null,
    openForm: () => setForm(createForm(null)),
    editingNote: form?.note ?? null,
    formData: form?.data ?? EMPTY_FORM,
    setFormData: (data: NoteFormData) =>
      setForm((current) => current && { ...current, data }),
    deleteConfirmId,
    isSaving: createMutation.isPending || updateMutation.isPending,
    isFormSaving,
    isDeleting: deleteMutation.isPending,
    deletingNoteId: deleteMutation.isPending ? deleteMutation.variables : null,
    error,
    reviewingNoteId: reviewMutation.isPending
      ? reviewMutation.variables.noteId
      : null,
    handleReview: reviewMutation.mutate,
    handleSubmit,
    handleEdit,
    isDiscardConfirmOpen: Boolean(form?.nextNote),
    handleDiscardConfirm: () =>
      // A second press finds no waiting note and must not close the new form.
      setForm((current) => (current?.nextNote ? closeForm(current) : current)),
    handleDiscardCancel: () =>
      setForm((current) => current && { ...current, nextNote: null }),
    handleCancel: () => setForm(null),
    handleDeleteClick: (noteId: number) => setDeleteConfirmId(noteId),
    handleDeleteConfirm,
    handleDeleteCancel: () => setDeleteConfirmId(null),
  };
}
