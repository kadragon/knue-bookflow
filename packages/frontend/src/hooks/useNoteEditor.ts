import type {
  CreateNoteRequest,
  UpdateNoteRequest,
} from '@knue-bookflow/shared';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { createNote, deleteNote, type NoteItem, updateNote } from '../api';

interface UseNoteEditorOptions {
  bookId: number;
  // Surface-specific cache invalidation, run after every successful mutation.
  onInvalidate: () => void;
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
  data: NoteFormData;
}

export function useNoteEditor({ bookId, onInvalidate }: UseNoteEditorOptions) {
  const [form, setForm] = useState<NoteForm | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<number | null>(null);
  // The most recent failure; starting another note action clears it.
  const [error, setError] = useState<Error | null>(null);
  const reportError = {
    onMutate: () => setError(null),
    onError: (failure: Error) => setError(failure),
  };

  const openForm = (note: NoteItem | null, data: NoteFormData) =>
    setForm({ session: Symbol('note-form'), note, data });

  const closeSession = (session: symbol) =>
    setForm((current) => (current?.session === session ? null : current));

  const createMutation = useMutation({
    ...reportError,
    mutationFn: ({ data }: { session: symbol; data: CreateNoteRequest }) =>
      createNote(bookId, data),
    onSuccess: (_result, { session }) => {
      onInvalidate();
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
    onSuccess: (_result, { session }) => {
      onInvalidate();
      closeSession(session);
    },
  });

  const deleteMutation = useMutation({
    ...reportError,
    mutationFn: (noteId: number) => deleteNote(noteId),
    onSuccess: (_result, noteId) => {
      onInvalidate();
      setForm((current) => (current?.note?.id === noteId ? null : current));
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
      content: form.data.content.trim(),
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
    openForm: () => openForm(null, EMPTY_FORM),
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
    handleSubmit,
    handleEdit: (note: NoteItem) =>
      openForm(note, {
        pageNumber: String(note.pageNumber ?? ''),
        content: note.content,
      }),
    handleCancel: () => setForm(null),
    handleDeleteClick: (noteId: number) => setDeleteConfirmId(noteId),
    handleDeleteConfirm,
    handleDeleteCancel: () => setDeleteConfirmId(null),
  };
}
