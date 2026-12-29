import type {
  CreateNoteRequest,
  UpdateNoteRequest,
} from '@knue-bookflow/shared';
import {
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

interface NoteForm {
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

interface NoteUpdate {
  // The form as it was submitted.
  form: NoteForm;
  noteId: number;
  data: UpdateNoteRequest;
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

  const reportError = {
    onMutate: () => setError(null),
    onError: (failure: Error) => setError(failure),
  };

  // Once the text is saved, a form waiting for an answer opens.
  const closeSession = (session: symbol) =>
    setForm((current) =>
      current?.session === session ? current.nextForm : current,
    );

  // Read edits from the cache: one may outlive the screen it was sent from.
  const updateKey = ['update-note', bookId];
  const pendingUpdates = useMutationState({
    filters: { mutationKey: updateKey, status: 'pending' },
    select: ({ state }) => state.variables as NoteUpdate,
  });

  useEffect(
    () =>
      queryClient.getMutationCache().subscribe((event) => {
        if (event.type !== 'updated') return;
        const { mutation, action } = event;
        const [name, id] = mutation.options.mutationKey ?? [];
        if (name !== 'update-note' || id !== bookId) return;
        if (action.type === 'error') setError(action.error);
        if (action.type !== 'success') return;
        const { session } = (mutation.state.variables as NoteUpdate).form;
        const { note } = action.data as { note: NoteItem };
        setForm((current) => {
          if (current?.session === session) return current.nextForm;
          return current?.nextForm?.session === session
            ? { ...current, nextForm: createForm(note) }
            : current;
        });
      }),
    [queryClient, bookId],
  );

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
    mutationKey: updateKey,
    mutationFn: ({ noteId, data }: NoteUpdate) => updateNote(noteId, data),
    // The subscription above closes the form or shows the error.
    onMutate: reportError.onMutate,
    onSuccess: ({ note }) => refreshNotes(replaceNote(note)),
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
      updateMutation.mutate({ form, noteId: note.id, data });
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
    isSaving: createMutation.isPending || pendingUpdates.length > 0,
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
