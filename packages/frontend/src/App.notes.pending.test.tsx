import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';

import { describe, expect, it, vi } from 'vitest';
import { createNoteEditorHelpers, noteSurfaces } from './appNoteTestUtils';
import { fetchMock, renderApp, setupAppTests } from './appTestUtils';

describe('App Component', () => {
  setupAppTests();

  describe.each(noteSurfaces)('note editor on the $surface', ({ path }) => {
    const {
      holdWrites,
      openHeldNotes,
      contentField,
      typeContent,
      discardDialog,
      pressInDiscardDialog,
    } = createNoteEditorHelpers(path);

    const reopenNotes = async () => {
      if (path === '/') {
        fireEvent.click(screen.getByLabelText('노트 창 닫기'));
        await waitFor(() => expect(screen.queryByText('note A')).toBeNull());
        fireEvent.click(await screen.findByText('메모 0개'));
      } else {
        fireEvent.click(screen.getByLabelText('내 책장으로 돌아가기'));
        await screen.findByText('메모 0개');
        act(() => window.history.back());
      }
      const dialog = (await screen.findByText('note A')).closest(
        '.MuiDialogContent-root',
      );
      if (dialog) dialog.scrollTo = vi.fn();
    };

    describe('a note reopened while its edit is saving', () => {
      const editNote = (index: number) =>
        fireEvent.click(screen.getAllByLabelText('노트 수정')[index]);
      const saveNoteA = async () => {
        const writes = holdWrites();
        await openHeldNotes();
        editNote(0);
        typeContent('note A, rewritten');
        fireEvent.click(screen.getByRole('button', { name: '수정' }));
        await waitFor(() => expect(writes).toHaveLength(1));
        await screen.findByText('저장 중…');
        return writes;
      };
      it.each([
        { via: 'cancel', ok: true },
        { via: 'cancel', ok: false },
        { via: 'another page', ok: true },
        { via: 'another page', ok: false },
      ])('shows the text being saved after $via (saved: $ok)', async (test) => {
        const writes = await saveNoteA();
        if (test.via === 'cancel') fireEvent.click(screen.getByText('취소'));
        else await reopenNotes();
        editNote(0);

        expect(contentField()).toHaveProperty('value', 'note A, rewritten');
        expect(contentField()).toHaveProperty('disabled', true);
        expect(screen.getByText('저장 중…')).toHaveProperty('disabled', true);

        writes[0].respond(test.ok ? undefined : 'Save failed');
        if (test.ok) {
          await screen.findByText('메모 쓰기');
          editNote(0);
        } else {
          await screen.findByText('Save failed');
        }
        await waitFor(() =>
          expect(contentField()).toHaveProperty('disabled', false),
        );
        expect(contentField()).toHaveProperty('value', 'note A, rewritten');
      });

      it.each([true, false])(
        'keeps its text while a draft of another note is discarded (saved: %s)',
        async (ok) => {
          const writes = await saveNoteA();
          fireEvent.click(screen.getByText('취소'));
          editNote(1);
          typeContent('note B, rewritten');
          editNote(0);
          await discardDialog();

          writes[0].respond(ok ? undefined : 'Save failed');
          await waitFor(() =>
            expect(screen.queryByText('저장 중…')).toBeNull(),
          );
          await pressInDiscardDialog('버리기');

          expect(contentField()).toHaveProperty('value', 'note A, rewritten');
          expect(contentField()).toHaveProperty('disabled', false);
        },
      );
    });

    describe('a note opened again while another write of it is pending', () => {
      const goTo = async (page: string) => {
        const close = screen.queryByLabelText('노트 창 닫기');
        if (close) fireEvent.click(close);
        // The navigation is hidden until every dialog has closed.
        const nav = within(await screen.findByRole('navigation'));
        fireEvent.click(nav.getByText(page));
      };
      const practiceEdit = () => screen.findByRole('button', { name: '수정' });
      const openPracticeEditor = async () => {
        const edit = await practiceEdit();
        await waitFor(() => expect(edit).toHaveProperty('disabled', false));
        fireEvent.click(edit);
        return screen.getByLabelText('노트 내용 수정');
      };
      const editA = () => screen.getAllByLabelText('노트 수정')[0];
      const expectEditable = (editable: boolean) =>
        waitFor(() => expect(editA()).toHaveProperty('disabled', !editable));

      it.each([true, false])(
        'waits for the spelling suggestion (saved: %s)',
        async (ok) => {
          const writes = holdWrites({
            status: 'ready',
            version: 'v1',
            suggested: 'note A, corrected',
            changes: [{ before: 'A', after: 'A, corrected' }],
          });
          await openHeldNotes();
          fireEvent.change(screen.getByLabelText('수정안'), {
            target: { value: 'note A, my correction' },
          });
          fireEvent.click(screen.getByText('수정안 저장'));
          await waitFor(() => expect(writes).toHaveLength(1));

          await reopenNotes();
          await expectEditable(false);
          fireEvent.click(editA());
          expect(screen.queryByLabelText(/^내용/)).toBeNull();
          const proposal = screen.getByLabelText('수정안');
          expect(proposal).toHaveProperty('value', 'note A, my correction');
          expect(proposal).toHaveProperty('disabled', true);

          writes[0].respond(ok ? undefined : 'Save failed');
          if (ok) {
            await screen.findByText('note A, my correction');
            await expectEditable(true);
            fireEvent.click(editA());
            expect(contentField()).toHaveProperty(
              'value',
              'note A, my correction',
            );
          } else {
            await screen.findByText('Save failed');
            await expectEditable(true);
            expect(screen.getByLabelText('수정안')).toHaveProperty(
              'value',
              'note A, my correction',
            );
          }
        },
      );

      it.each([true, false])(
        'waits for the delete (deleted: %s)',
        async (ok) => {
          const writes = holdWrites();
          await openHeldNotes();
          fireEvent.click(screen.getAllByLabelText('노트 삭제')[0]);
          const confirm = await screen.findByText('삭제');
          fireEvent.click(confirm);
          await waitFor(() => expect(confirm.isConnected).toBe(false));
          await waitFor(() => expect(writes).toHaveLength(1));

          await reopenNotes();
          await expectEditable(false);
          fireEvent.click(editA());
          expect(screen.queryByLabelText(/^내용/)).toBeNull();

          writes[0].respond(ok ? undefined : 'Delete failed');
          if (ok) {
            await waitFor(() =>
              expect(screen.queryByText('note A')).toBeNull(),
            );
          } else {
            await screen.findByText('Delete failed');
            await expectEditable(true);
          }
        },
      );

      it('keeps submitted suggestion text out of a newer suggestion', async () => {
        const proofread = {
          status: 'ready',
          version: 'v1',
          suggested: 'note A, corrected',
          changes: [{ before: 'A', after: 'A, corrected' }],
        };
        const writes = holdWrites(proofread);
        const client = await openHeldNotes();
        fireEvent.change(screen.getByLabelText('수정안'), {
          target: { value: 'note A, my correction' },
        });
        fireEvent.click(screen.getByText('수정안 저장'));
        await waitFor(() => expect(writes).toHaveLength(1));
        await reopenNotes();

        // Another device changed the note meanwhile.
        Object.assign(proofread, { version: 'v2', suggested: 'newer text' });
        await act(() => client.invalidateQueries());

        await waitFor(() =>
          expect(screen.getByLabelText('수정안')).toHaveProperty(
            'value',
            'newer text',
          ),
        );
      });

      it('keeps the practice page from editing a note deleted during its save', async () => {
        const writes = holdWrites();
        await openHeldNotes();
        fireEvent.click(editA());
        fireEvent.click(screen.getByRole('button', { name: '수정' }));
        await waitFor(() => expect(writes).toHaveLength(1));
        fireEvent.click(screen.getAllByLabelText('노트 삭제')[0]);
        fireEvent.click(await screen.findByText('삭제'));
        await waitFor(() => expect(writes).toHaveLength(2));

        await goTo('연습장');
        await screen.findByText(/note A/);
        expect(await practiceEdit()).toHaveProperty('disabled', true);
      });

      it('keeps the practice page from editing a note being deleted', async () => {
        const writes = holdWrites();
        await openHeldNotes();
        fireEvent.click(screen.getAllByLabelText('노트 삭제')[0]);
        fireEvent.click(await screen.findByText('삭제'));
        await waitFor(() => expect(writes).toHaveLength(1));

        await goTo('연습장');
        await screen.findByText(/note A/);
        expect(await practiceEdit()).toHaveProperty('disabled', true);

        writes[0].respond();
        await screen.findByText(/note B/);
        expect(await openPracticeEditor()).toHaveProperty('value', 'note B');
      });

      const savePractice = async () => {
        const writes = holdWrites();
        window.history.replaceState(null, '', '/practice');
        renderApp();
        fireEvent.change(await openPracticeEditor(), {
          target: { value: 'note A, practiced' },
        });
        fireEvent.click(screen.getByRole('button', { name: '저장' }));
        await waitFor(() => expect(writes).toHaveLength(1));
        return writes;
      };

      it.each([true, false])(
        'shows the practice text being saved (saved: %s)',
        async (ok) => {
          const writes = await savePractice();
          await goTo('책장');
          fireEvent.click(
            path === '/'
              ? await screen.findByText('메모 0개')
              : await screen.findByTitle('테스트책'),
          );
          const dialog = (await screen.findByText('note A')).closest(
            '.MuiDialogContent-root',
          );
          if (dialog) dialog.scrollTo = vi.fn();
          fireEvent.click(editA());
          expect(contentField()).toHaveProperty('value', 'note A, practiced');
          expect(contentField()).toHaveProperty('disabled', true);

          writes[0].respond(ok ? undefined : 'Save failed');
          if (ok) {
            await screen.findByText('메모 쓰기');
            fireEvent.click(editA());
          } else {
            await screen.findByText('Save failed');
          }
          await waitFor(() =>
            expect(contentField()).toHaveProperty('disabled', false),
          );
          expect(contentField()).toHaveProperty('value', 'note A, practiced');
        },
      );

      it.each([true, false])(
        'shows the text being saved on the practice page again (saved: %s)',
        async (ok) => {
          const writes = await savePractice();
          await goTo('책장');
          await screen.findByText('메모 0개');
          await goTo('연습장');
          const field = await openPracticeEditor();
          expect(field).toHaveProperty('value', 'note A, practiced');
          expect(field).toHaveProperty('disabled', true);

          writes[0].respond(ok ? undefined : 'Save failed');
          if (ok) {
            await waitFor(() => expect(field.isConnected).toBe(false));
            await screen.findByText(/note A, practiced/);
          } else {
            await screen.findByText('Save failed');
            expect(field).toHaveProperty('value', 'note A, practiced');
            expect(field).toHaveProperty('disabled', false);
          }
        },
      );

      it('retries a failed edit from the practice page with its page number', async () => {
        const writes = holdWrites();
        await openHeldNotes();
        fireEvent.click(editA());
        typeContent('note A, rewritten');
        fireEvent.change(screen.getByLabelText('페이지 (선택)'), {
          target: { value: '99' },
        });
        fireEvent.click(screen.getByRole('button', { name: '수정' }));
        await waitFor(() => expect(writes).toHaveLength(1));

        await goTo('연습장');
        const field = await openPracticeEditor();
        expect(field).toHaveProperty('value', 'note A, rewritten');
        writes[0].respond('Save failed');
        await screen.findByText('Save failed');
        fireEvent.click(screen.getByRole('button', { name: '저장' }));
        await waitFor(() => expect(writes).toHaveLength(2));
        expect(JSON.parse(String(fetchMock.mock.lastCall?.[1]?.body))).toEqual({
          content: 'note A, rewritten',
          page_number: 99,
        });
      });
    });

    it('locks only the form whose save is pending', async () => {
      const writes = holdWrites();
      await openHeldNotes();
      const fields = () => [
        screen.getByLabelText('페이지 (선택)'),
        screen.getByLabelText(/내용/),
      ];
      const expectLocked = (locked: boolean) =>
        waitFor(() => {
          for (const field of fields()) {
            expect(field).toHaveProperty('disabled', locked);
          }
        });
      const submitNew = async (content: string) => {
        fireEvent.click(screen.getByText('메모 쓰기'));
        fireEvent.change(screen.getByLabelText(/내용/), {
          target: { value: content },
        });
        fireEvent.click(screen.getByRole('button', { name: '추가' }));
        await screen.findByText('저장 중…');
      };

      await submitNew('note C');
      await expectLocked(true);

      // A failed save hands the draft back for another try.
      writes[0].respond('Save failed');
      await expectLocked(false);
      expect(fields()[1]).toHaveProperty('value', 'note C');
      fireEvent.click(screen.getByText('취소'));

      await submitNew('note D');
      await expectLocked(true);
      fireEvent.click(screen.getAllByLabelText('노트 수정')[0]);
      await pressInDiscardDialog('버리기');
      await expectLocked(false);
      expect(screen.getByText('저장 중…')).toBeDefined();
    });

    it.each(['new', 'edited'])(
      'returns focus to the note action after a slow save of an %s note',
      async (kind) => {
        const writes = holdWrites();
        await openHeldNotes();
        const isNew = kind === 'new';
        const save = async (count: number) => {
          fireEvent.click(
            isNew
              ? screen.getByText('메모 쓰기')
              : screen.getAllByLabelText('노트 수정')[1],
          );
          typeContent('slow note');
          fireEvent.click(
            screen.getByRole('button', { name: isNew ? '추가' : '수정' }),
          );
          await screen.findByText('저장 중…');
          await waitFor(() => expect(writes).toHaveLength(count));
        };

        await save(1);
        // Browsers blur the disabled submit button; jsdom keeps it focused.
        act(() => (document.activeElement as HTMLElement).blur());
        // The dialog focus trap then takes focus to its container.
        const parked =
          path === '/'
            ? document.querySelector('.MuiDialog-container')
            : document.body;
        await waitFor(() => expect(document.activeElement).toBe(parked));
        writes[0].respond();
        const add = await screen.findByText('메모 쓰기');
        expect(document.activeElement).toBe(
          isNew ? add : screen.getAllByLabelText('노트 수정')[1],
        );

        await save(2);
        const elsewhere = screen.getAllByLabelText('노트 삭제')[0];
        act(() => elsewhere.focus());
        writes[1].respond();
        await screen.findByText('메모 쓰기');
        expect(document.activeElement).toBe(elsewhere);
      },
    );

    it('drops the error of an earlier note action when another one starts', async () => {
      const writes = holdWrites();
      await openHeldNotes();
      fireEvent.click(screen.getByText('메모 쓰기'));
      fireEvent.change(screen.getByLabelText(/내용/), {
        target: { value: 'note C' },
      });
      fireEvent.click(screen.getByRole('button', { name: '추가' }));
      await waitFor(() => expect(writes).toHaveLength(1));
      writes[0].respond('Add failed');
      await screen.findByText('Add failed');
      fireEvent.click(screen.getByText('취소'));

      fireEvent.click(screen.getAllByLabelText('노트 수정')[0]);
      fireEvent.click(screen.getByRole('button', { name: '수정' }));
      await waitFor(() => expect(writes).toHaveLength(2));
      expect(screen.queryByText('Add failed')).toBeNull();
      writes[1].respond('Edit failed');
      await screen.findByText('Edit failed');
      expect(screen.queryByText('Add failed')).toBeNull();

      fireEvent.click(screen.getAllByLabelText('노트 삭제')[1]);
      fireEvent.click(await screen.findByText('삭제'));
      await waitFor(() => expect(writes).toHaveLength(3));
      expect(screen.queryByText('Edit failed')).toBeNull();
      writes[2].respond('Delete failed');
      await screen.findByText('Delete failed');
    });

    it.each([
      { deleted: 'the edited note', index: 0, formStays: false },
      { deleted: 'another note', index: 1, formStays: true },
    ])(
      'after deleting $deleted, leaves the edit form open: $formStays',
      async ({ index, formStays }) => {
        const writes = holdWrites();
        await openHeldNotes();
        fireEvent.click(screen.getAllByLabelText('노트 수정')[0]);
        fireEvent.click(screen.getAllByLabelText('노트 삭제')[index]);
        fireEvent.click(await screen.findByText('삭제'));
        await waitFor(() => expect(writes).toHaveLength(1));
        writes[0].respond();

        await waitFor(() =>
          expect(screen.getAllByLabelText('노트 삭제')).toHaveLength(1),
        );
        expect(screen.queryByLabelText(/내용/) !== null).toBe(formStays);
      },
    );

    it.each([
      { index: 0, locked: true },
      { index: 1, locked: false },
    ])(
      'locks the open form only while deleting its note (delete index $index)',
      async ({ index, locked }) => {
        const writes = holdWrites();
        await openHeldNotes();
        fireEvent.click(screen.getAllByLabelText('노트 수정')[0]);
        typeContent('unsaved draft');
        const controls = [
          screen.getByLabelText('페이지 (선택)'),
          contentField(),
          screen.getByRole('button', { name: '수정' }),
        ];

        fireEvent.click(screen.getAllByLabelText('노트 삭제')[index]);
        fireEvent.click(await screen.findByText('삭제'));
        await waitFor(() => expect(writes).toHaveLength(1));
        await waitFor(() => {
          expect(screen.getAllByLabelText('노트 수정')[index]).toHaveProperty(
            'disabled',
            true,
          );
          for (const control of controls) {
            expect(control).toHaveProperty('disabled', locked);
          }
        });

        writes[0].respond('Delete failed');
        await screen.findByText('Delete failed');
        for (const control of controls) {
          expect(control).toHaveProperty('disabled', false);
        }
        expect(contentField()).toHaveProperty('value', 'unsaved draft');
      },
    );

    it('blocks editing only the note whose delete is pending', async () => {
      const writes = holdWrites();
      await openHeldNotes();
      fireEvent.click(screen.getAllByLabelText('노트 삭제')[0]);
      fireEvent.click(await screen.findByText('삭제'));
      await waitFor(() => expect(writes).toHaveLength(1));

      const [editA, editB] = screen.getAllByLabelText('노트 수정');
      await waitFor(() => expect(editA).toHaveProperty('disabled', true));
      fireEvent.click(editB);
      expect(screen.getByLabelText(/내용/)).toHaveProperty('value', 'note B');

      writes[0].respond();
      await waitFor(() => expect(screen.queryByText('note A')).toBeNull());
      expect(screen.getByLabelText(/내용/)).toHaveProperty('value', 'note B');
    });

    it('sends one DELETE when the confirm button is pressed twice', async () => {
      const writes = holdWrites();
      await openHeldNotes();
      fireEvent.click(screen.getAllByLabelText('노트 삭제')[0]);
      const confirm = await screen.findByText('삭제');
      fireEvent.click(confirm);
      await waitFor(() => expect(writes).toHaveLength(1));
      fireEvent.click(confirm);
      writes[0].respond();

      await waitFor(() => expect(screen.queryByText('note A')).toBeNull());
      expect(writes.map(({ request }) => request)).toEqual([
        'DELETE /api/notes/7',
      ]);
    });
  });
});
