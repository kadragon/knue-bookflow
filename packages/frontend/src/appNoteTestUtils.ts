import { fireEvent, screen, waitFor, within } from '@testing-library/react';

import { expect, vi } from 'vitest';
import { createBook, fetchMock, renderApp } from './appTestUtils';

export const noteSurfaces = [
  { surface: 'shelf', path: '/' },
  { surface: 'detail', path: '/books/1' },
];

export function createNoteEditorHelpers(path: string) {
  const openNotes = async () => {
    window.history.replaceState(null, '', path);
    const client = renderApp();
    if (path === '/') fireEvent.click(await screen.findByText('메모 0개'));
    return client;
  };

  // Holds every write until the test answers it.
  const holdWrites = (proofread?: object) => {
    const writes: { request: string; respond: (error?: string) => void }[] = [];
    let notes: { id: number; [field: string]: unknown }[] = [
      { id: 7, bookId: 1, pageNumber: 1, content: 'note A', proofread },
      { id: 8, bookId: 1, pageNumber: 2, content: 'note B' },
    ];
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (method !== 'GET') {
        return new Promise<Response>((resolve) => {
          writes.push({
            request: `${method} ${url}`,
            respond: (error) => {
              if (error) {
                resolve(Response.json({ error }, { status: 500 }));
                return;
              }
              if (method === 'DELETE') {
                notes = notes.filter(({ id }) => !url.endsWith(`/${id}`));
                resolve(Response.json({ success: true }));
                return;
              }
              const { content, page_number } = JSON.parse(String(init?.body));
              const id = method === 'POST' ? 9 : Number(url.split('/').pop());
              const saved = {
                id,
                bookId: 1,
                content,
                pageNumber: page_number,
              };
              notes = notes.map((note) => (note.id === id ? saved : note));
              resolve(Response.json({ note: saved }));
            },
          });
        });
      }
      if (url === '/api/me') {
        return Promise.resolve(Response.json({ isAdmin: false }));
      }
      if (url === '/api/practice/today') {
        return Promise.resolve(
          Response.json({ note: notes[0], book: createBook() }),
        );
      }
      return Promise.resolve(
        url === '/api/books/1/notes' || url === '/api/books/1'
          ? Response.json({ book: createBook(), notes })
          : Response.json({ items: [createBook()] }),
      );
    });
    return writes;
  };

  const openHeldNotes = async () => {
    const client = await openNotes();
    const note = await screen.findByText('note A');
    const dialog = note.closest('.MuiDialogContent-root');
    if (dialog) dialog.scrollTo = vi.fn();
    return client;
  };

  const contentField = () => screen.getByLabelText(/내용/);
  const typeContent = (value: string) =>
    fireEvent.change(contentField(), { target: { value } });
  const discardDialog = () =>
    screen.findByRole('dialog', { name: '작성 중인 내용 버리기' });
  const pressInDiscardDialog = async (name: string) => {
    const dialog = await discardDialog();
    fireEvent.click(within(dialog).getByRole('button', { name }));
    await waitFor(() => expect(dialog.isConnected).toBe(false));
  };

  return {
    openNotes,
    holdWrites,
    openHeldNotes,
    contentField,
    typeContent,
    discardDialog,
    pressInDiscardDialog,
  };
}
