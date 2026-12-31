import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';

import { describe, expect, it, vi } from 'vitest';
import { createNoteEditorHelpers, noteSurfaces } from './appNoteTestUtils';
import {
  createBook,
  fetchMock,
  mockNotes,
  renderApp,
  setupAppTests,
} from './appTestUtils';

describe('App Component', () => {
  setupAppTests();

  describe.each(noteSurfaces)('note editor on the $surface', ({ path }) => {
    const {
      openNotes,
      holdWrites,
      openHeldNotes,
      contentField,
      typeContent,
      discardDialog,
      pressInDiscardDialog,
    } = createNoteEditorHelpers(path);

    it.each(['transient', 'persistent'])(
      'bounds proofreading polling on %s errors without losing a draft',
      async (failure) => {
        let reads = 0;
        fetchMock.mockImplementation(async (url: string) => {
          if (url === '/api/me') return Response.json({ isAdmin: false });
          if (url !== '/api/books/1' && url !== '/api/books/1/notes') {
            return Response.json({ items: [createBook()] });
          }
          reads++;
          if (reads === 2 || (reads > 2 && failure === 'persistent')) {
            return Response.json({ error: 'Unavailable' }, { status: 500 });
          }
          const proofread =
            reads === 1
              ? { status: 'pending' }
              : {
                  status: 'ready',
                  version: 'v1',
                  suggested: '안 돼요',
                  changes: [],
                };
          return Response.json({
            book: createBook(),
            notes: [{ id: 7, content: '안되요', proofread }],
          });
        });

        // Leave React Query's notification timeouts on the real clock.
        vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
        try {
          await openNotes();
          await screen.findByText('안되요');
          fireEvent.click(screen.getByText('메모 쓰기'));
          typeContent('다른 노트');
          const advance = async (ms: number) => {
            await act(async () => {
              await vi.advanceTimersByTimeAsync(ms);
            });
          };
          // A background tab may resume long after the last successful read.
          vi.setSystemTime(Date.now() + 40_000);
          await advance(1500);
          expect(reads).toBe(2);
          expect(contentField()).toHaveProperty('value', '다른 노트');
          await advance(1500);
          expect(reads).toBe(3);
          if (failure === 'transient') {
            expect(await screen.findByLabelText('수정안')).toHaveProperty(
              'value',
              '안 돼요',
            );
          }
          await advance(30000);
          const stoppedAt = reads;
          await advance(60000);
          expect(reads).toBe(stoppedAt);
          expect(contentField()).toHaveProperty('value', '다른 노트');
        } finally {
          vi.useRealTimers();
        }
      },
    );

    it('polls for changes and saves an edited proposal without replacing a draft', async () => {
      const original = '그렇게 하면 안되요. 잘할수 있어요.';
      const suggested = '그렇게 하면 안 돼요. 잘할 수 있어요.';
      const edited = '  그렇게 하면 안 돼요. 잘할 수 있어요!  ';
      let reads = 0;
      const writes: unknown[] = [];
      const note = { id: 7, pageNumber: 1, content: original };
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        if (url === '/api/me') return Response.json({ isAdmin: false });
        if (init?.method === 'PUT') {
          const body = JSON.parse(String(init.body));
          writes.push([url, body]);
          note.content = body.content;
          return Response.json({ note });
        }
        if (url === '/api/books/1' || url === '/api/books/1/notes') {
          const proofread = writes.length
            ? undefined
            : ++reads === 1
              ? { status: 'pending' }
              : {
                  status: 'ready',
                  version: 'v1',
                  suggested,
                  changes: [
                    { before: '안되요', after: '안 돼요' },
                    { before: '잘할수', after: '잘할 수' },
                  ],
                };
          return Response.json({
            book: createBook(),
            notes: [{ ...note, proofread }],
          });
        }
        return Response.json({ items: [createBook()] });
      });
      await openNotes();
      await screen.findByText(original);
      fireEvent.click(screen.getByText('메모 쓰기'));
      typeContent('다른 노트를 쓰는 중');
      const proposal = await screen.findByLabelText(
        '수정안',
        {},
        { timeout: 3500 },
      );
      expect(proposal).toHaveProperty('value', suggested);
      expect(screen.getByText(/안되요 →/).textContent).toBe('안되요 → 안 돼요');
      expect(screen.getByText(/잘할수 →/).textContent).toBe('잘할수 → 잘할 수');
      expect(writes).toEqual([]);
      fireEvent.change(proposal, { target: { value: edited } });
      fireEvent.click(screen.getByText('수정안 저장'));
      await waitFor(() => expect(proposal.isConnected).toBe(false));
      expect(writes).toEqual([
        ['/api/notes/7', { proofread_version: 'v1', content: edited }],
      ]);
      expect(contentField()).toHaveProperty('value', '다른 노트를 쓰는 중');
    });

    it('dismisses the exact suggestion without sending content or overwriting an open edit', async () => {
      const note = { id: 7, pageNumber: null, content: '안되요' };
      const writes: unknown[] = [];
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        if (url === '/api/me') return Response.json({ isAdmin: false });
        if (init?.method === 'PUT') {
          writes.push(JSON.parse(String(init.body)));
          return Response.json({ note });
        }
        if (url === '/api/books/1' || url === '/api/books/1/notes') {
          const proofread = writes.length
            ? undefined
            : {
                status: 'ready',
                version: 'v2',
                suggested: '안 돼요',
                changes: [{ before: '안되요', after: '안 돼요' }],
              };
          return Response.json({
            book: createBook(),
            notes: [{ ...note, proofread }],
          });
        }
        return Response.json({ items: [createBook()] });
      });
      await openNotes();
      const saved = await screen.findByText('안되요');
      const dialog = saved.closest('.MuiDialogContent-root');
      if (dialog) dialog.scrollTo = vi.fn();
      fireEvent.click(screen.getByLabelText('노트 수정'));
      typeContent('편집 중');
      expect(screen.getByText('수정안 저장')).toHaveProperty('disabled', true);
      fireEvent.click(screen.getByText('제안 닫기'));
      await waitFor(() => expect(screen.queryByLabelText('수정안')).toBeNull());
      expect(writes).toEqual([{ proofread_version: 'v2' }]);
      expect(contentField()).toHaveProperty('value', '편집 중');
    });

    it('offers only the add button when there are no notes', async () => {
      mockNotes([]);
      await openNotes();

      expect(
        await screen.findByText('아직 작성된 노트가 없습니다.'),
      ).toBeDefined();
      expect(screen.getByText('메모 쓰기')).toBeDefined();
      expect(screen.queryByLabelText('노트 수정')).toBeNull();
    });

    it('discards a cancelled edit and shows a page chip only for paged notes', async () => {
      const writes = mockNotes([
        { id: 7, pageNumber: 12, content: 'paged' },
        { id: 8, pageNumber: null, content: 'unpaged' },
      ]);
      await openNotes();
      const note = await screen.findByText('paged');
      const dialog = note.closest('.MuiDialogContent-root');
      const scrollTo = vi.fn();
      if (dialog) dialog.scrollTo = scrollTo;

      expect(
        screen.getAllByText(/^p\. /).map((chip) => chip.textContent),
      ).toEqual(['p. 12']);

      fireEvent.click(screen.getAllByLabelText('노트 수정')[0]);
      expect(screen.getByLabelText('페이지 (선택)')).toHaveProperty(
        'value',
        '12',
      );
      expect(screen.getByLabelText(/내용/)).toHaveProperty('value', 'paged');
      expect(screen.getByRole('button', { name: '수정' })).toBeDefined();
      // Only the shelf modal scrolls its form into view.
      expect(scrollTo.mock.calls).toEqual(
        path === '/' ? [[{ top: 0, behavior: 'smooth' }]] : [],
      );

      fireEvent.change(screen.getByLabelText(/내용/), {
        target: { value: 'changed' },
      });
      fireEvent.click(screen.getByText('취소'));
      expect(document.activeElement).toBe(
        screen.getAllByLabelText('노트 수정')[0],
      );
      fireEvent.click(screen.getByText('메모 쓰기'));
      expect(screen.getByLabelText('페이지 (선택)')).toHaveProperty(
        'value',
        '',
      );
      expect(screen.getByLabelText(/내용/)).toHaveProperty('value', '');
      expect(screen.getByRole('button', { name: '추가' })).toBeDefined();
      fireEvent.click(screen.getByText('취소'));
      expect(document.activeElement).toBe(screen.getByText('메모 쓰기'));
      expect(writes).toEqual([]);
    });

    it('closes only the delete confirmation on cancel or Escape', async () => {
      const writes = mockNotes([{ id: 7, pageNumber: 12, content: 'paged' }]);
      await openNotes();
      await screen.findByText('paged');

      for (const dismiss of [
        () => fireEvent.click(screen.getByText('취소')),
        () =>
          fireEvent.keyDown(document.activeElement ?? document.body, {
            key: 'Escape',
          }),
      ]) {
        fireEvent.click(screen.getByLabelText('노트 삭제'));
        const confirm = await screen.findByText('이 노트를 삭제하시겠습니까?');
        expect(document.activeElement?.textContent).toBe('삭제');
        dismiss();
        await waitFor(() => expect(confirm.isConnected).toBe(false));
        expect(screen.getByText('paged')).toBeDefined();
      }
      expect(writes).toEqual([]);
    });

    it('drops loads of closed pages that began before a note was added', async () => {
      mockNotes([{ id: 7, pageNumber: null, content: 'saved note' }]);
      window.history.replaceState(null, '', path);
      const client = renderApp();
      if (path === '/') fireEvent.click(await screen.findByText('메모 0개'));
      await screen.findByText('saved note');
      // The other surface reads its notes from this query.
      const queryKey = path === '/' ? ['book', 1] : ['notes', 1];
      let answerLoad: (data: unknown) => void = () => {};
      const load = client
        .fetchQuery({
          queryKey,
          queryFn: () =>
            new Promise((resolve) => {
              answerLoad = resolve;
            }),
        })
        .catch(() => undefined);

      fireEvent.click(screen.getByText('메모 쓰기'));
      fireEvent.change(screen.getByLabelText(/내용/), {
        target: { value: 'new note' },
      });
      fireEvent.click(screen.getByText('추가'));
      await screen.findByText('메모 쓰기');
      answerLoad({ notes: [] });
      await load;

      expect(client.getQueryData(queryKey)).toBeUndefined();
    });

    it.each(['create', 'edit', 'delete'])(
      'keeps a confirmed %s when the notes refresh fails',
      async (action) => {
        const original = { id: 7, pageNumber: 2, content: 'original' };
        const saved = {
          id: action === 'create' ? 8 : 7,
          pageNumber: 1,
          content: 'saved',
        };
        let written = false;
        fetchMock.mockImplementation(
          async (url: string, init?: RequestInit) => {
            if (init?.method && init.method !== 'GET') {
              written = true;
              return Response.json(
                action === 'delete' ? { success: true } : { note: saved },
              );
            }
            if (url === '/api/me') return Response.json({ isAdmin: false });
            if (url === '/api/books')
              return Response.json({ items: [createBook()] });
            return written
              ? Response.json({ error: 'offline' }, { status: 503 })
              : Response.json({ book: createBook(), notes: [original] });
          },
        );
        await openNotes();
        const dialog = (await screen.findByText('original')).closest(
          '.MuiDialogContent-root',
        );
        if (dialog) dialog.scrollTo = vi.fn();

        if (action === 'delete') {
          fireEvent.click(screen.getByLabelText('노트 삭제'));
          fireEvent.click(await screen.findByText('삭제'));
        } else {
          fireEvent.click(
            action === 'create'
              ? screen.getByText('메모 쓰기')
              : screen.getByLabelText('노트 수정'),
          );
          typeContent(saved.content);
          fireEvent.change(screen.getByLabelText('페이지 (선택)'), {
            target: { value: '1' },
          });
          fireEvent.click(
            screen.getByText(action === 'create' ? '추가' : '수정'),
          );
        }

        await screen.findByText(
          path === '/' ? 'offline' : '책 정보를 불러오지 못했습니다.',
        );
        if (action === 'delete') {
          expect(screen.queryByLabelText('노트 수정')).toBeNull();
        } else {
          fireEvent.click(screen.getAllByLabelText('노트 수정')[0]);
          expect(contentField()).toHaveProperty('value', 'saved');
        }
      },
    );

    it.each(['edited', 'new'])(
      'keeps the form of another note when the save of an %s note answers late',
      async (kind) => {
        const writes = holdWrites();
        await openHeldNotes();
        if (kind === 'edited') {
          fireEvent.click(screen.getAllByLabelText('노트 수정')[0]);
          fireEvent.click(screen.getByRole('button', { name: '수정' }));
        } else {
          fireEvent.click(screen.getByText('메모 쓰기'));
          fireEvent.change(screen.getByLabelText(/내용/), {
            target: { value: 'note C' },
          });
          fireEvent.click(screen.getByRole('button', { name: '추가' }));
        }
        await waitFor(() => expect(writes).toHaveLength(1));

        fireEvent.click(screen.getAllByLabelText('노트 수정')[1]);
        if (kind === 'new') await pressInDiscardDialog('버리기');
        fireEvent.change(screen.getByLabelText(/내용/), {
          target: { value: 'note B, rewritten' },
        });
        await screen.findByText('저장 중…');
        writes[0].respond();

        // The submit label comes back once the save has settled.
        await screen.findByRole('button', { name: '수정' });
        expect(screen.getByLabelText(/내용/)).toHaveProperty(
          'value',
          'note B, rewritten',
        );
        fireEvent.click(screen.getByRole('button', { name: '수정' }));
        await waitFor(() =>
          expect(writes[1]?.request).toBe('PUT /api/notes/8'),
        );
      },
    );

    it('keeps the typed text when the edited note is opened again', async () => {
      holdWrites();
      await openHeldNotes();
      fireEvent.click(screen.getAllByLabelText('노트 수정')[0]);
      typeContent('note A, rewritten');

      fireEvent.click(screen.getAllByLabelText('노트 수정')[0]);

      expect(contentField()).toHaveProperty('value', 'note A, rewritten');
      expect(screen.queryByText('작성 중인 내용 버리기')).toBeNull();
    });

    it.each(['edited', 'new'])(
      'asks before another note replaces the unsaved text of an %s note',
      async (kind) => {
        holdWrites();
        await openHeldNotes();
        fireEvent.click(
          kind === 'edited'
            ? screen.getAllByLabelText('노트 수정')[0]
            : screen.getByText('메모 쓰기'),
        );
        typeContent('unsaved text');
        const editB = screen.getAllByLabelText('노트 수정')[1];

        fireEvent.click(editB);
        await pressInDiscardDialog('취소');
        expect(contentField()).toHaveProperty('value', 'unsaved text');

        fireEvent.click(editB);
        await pressInDiscardDialog('버리기');
        expect(contentField()).toHaveProperty('value', 'note B');
      },
    );

    it('keeps the other note open when the discard button is pressed twice', async () => {
      holdWrites();
      await openHeldNotes();
      fireEvent.click(screen.getAllByLabelText('노트 수정')[0]);
      typeContent('unsaved text');
      fireEvent.click(screen.getAllByLabelText('노트 수정')[1]);
      const dialog = await discardDialog();
      // The button stays on screen while the dialog fades out.
      const discard = within(dialog).getByRole('button', { name: '버리기' });
      fireEvent.click(discard);
      fireEvent.click(discard);

      await waitFor(() => expect(dialog.isConnected).toBe(false));
      expect(contentField()).toHaveProperty('value', 'note B');
    });

    it('asks before a changed page number is dropped', async () => {
      holdWrites();
      await openHeldNotes();
      fireEvent.click(screen.getAllByLabelText('노트 수정')[0]);
      fireEvent.change(screen.getByLabelText('페이지 (선택)'), {
        target: { value: '99' },
      });

      fireEvent.click(screen.getAllByLabelText('노트 수정')[1]);

      await pressInDiscardDialog('취소');
      expect(screen.getByLabelText('페이지 (선택)')).toHaveProperty(
        'value',
        '99',
      );
    });

    it('moves on without asking when nothing was typed', async () => {
      holdWrites();
      await openHeldNotes();
      fireEvent.click(screen.getAllByLabelText('노트 수정')[0]);
      fireEvent.click(screen.getAllByLabelText('노트 수정')[1]);

      expect(contentField()).toHaveProperty('value', 'note B');
      expect(screen.queryByText('작성 중인 내용 버리기')).toBeNull();
    });

    it.each(['save', 'delete'])(
      'opens the other note once the %s it was asked during succeeds',
      async (action) => {
        const writes = holdWrites();
        await openHeldNotes();
        fireEvent.click(screen.getAllByLabelText('노트 수정')[0]);
        typeContent('note A, rewritten');
        if (action === 'save') {
          fireEvent.click(screen.getByRole('button', { name: '수정' }));
        } else {
          fireEvent.click(screen.getAllByLabelText('노트 삭제')[0]);
          const confirm = await screen.findByText('삭제');
          fireEvent.click(confirm);
          await waitFor(() => expect(confirm.isConnected).toBe(false));
        }
        await waitFor(() => expect(writes).toHaveLength(1));
        fireEvent.click(screen.getAllByLabelText('노트 수정')[1]);
        const dialog = await discardDialog();

        writes[0].respond();

        await waitFor(() => expect(dialog.isConnected).toBe(false));
        expect(contentField()).toHaveProperty('value', 'note B');
      },
    );
  });
});
