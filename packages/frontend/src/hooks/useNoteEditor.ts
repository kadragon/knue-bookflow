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

export function useNoteEditor({ bookId, onInvalidate }: UseNoteEditorOptions) {
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingNote, setEditingNote] = useState<NoteItem | null>(null);
  const [formData, setFormData] = useState<NoteFormData>(EMPTY_FORM);
  const [deleteConfirmId, setDeleteConfirmId] = useState<number | null>(null);

  const createMutation = useMutation({
    mutationFn: (data: CreateNoteRequest) => createNote(bookId, data),
    onSuccess: () => {
      onInvalidate();
      setFormData(EMPTY_FORM);
      setIsFormOpen(false);
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({
      noteId,
      data,
    }: {
      noteId: number;
      data: UpdateNoteRequest;
    }) => updateNote(noteId, data),
    onSuccess: () => {
      onInvalidate();
      setFormData(EMPTY_FORM);
      setIsFormOpen(false);
      setEditingNote(null);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (noteId: number) => deleteNote(noteId),
    onSuccess: () => {
      onInvalidate();
      setDeleteConfirmId(null);
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.content.trim()) return;

    const data = {
      page_number: formData.pageNumber ? Number(formData.pageNumber) : null,
      content: formData.content.trim(),
    };

    if (editingNote) {
      updateMutation.mutate({ noteId: editingNote.id, data });
    } else {
      createMutation.mutate(data);
    }
  };

  const handleEdit = (note: NoteItem) => {
    setEditingNote(note);
    setFormData({
      pageNumber: String(note.pageNumber ?? ''),
      content: note.content,
    });
    setIsFormOpen(true);
  };

  const handleCancel = () => {
    setIsFormOpen(false);
    setEditingNote(null);
    setFormData(EMPTY_FORM);
  };

  const handleDeleteConfirm = () => {
    if (deleteConfirmId !== null) {
      deleteMutation.mutate(deleteConfirmId);
    }
  };

  return {
    isFormOpen,
    openForm: () => setIsFormOpen(true),
    editingNote,
    formData,
    setFormData,
    deleteConfirmId,
    isSaving: createMutation.isPending || updateMutation.isPending,
    isDeleting: deleteMutation.isPending,
    error: createMutation.error || updateMutation.error || deleteMutation.error,
    handleSubmit,
    handleEdit,
    handleCancel,
    handleDeleteClick: (noteId: number) => setDeleteConfirmId(noteId),
    handleDeleteConfirm,
    handleDeleteCancel: () => setDeleteConfirmId(null),
  };
}
