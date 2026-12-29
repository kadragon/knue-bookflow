import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import {
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  IconButton,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import type { SxProps, Theme } from '@mui/material/styles';
import { useLayoutEffect, useRef, useState } from 'react';
import type { NoteItem } from '../api';
import type { useNoteEditor } from '../hooks/useNoteEditor';
import { formatAddedDate } from '../pages/formatAddedDate';

// Notes flow with the page height instead of creating an inner scrollbar.
// Trace: spec_id: SPEC-book-detail-001, task_id: TASK-031
export const NOTES_LIST_SX: SxProps<Theme> = {};

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}

function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <Dialog open={open} onClose={onCancel}>
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        <DialogContentText>{message}</DialogContentText>
      </DialogContent>
      <DialogActions>
        <Button onClick={onCancel} color="inherit">
          취소
        </Button>
        <Button onClick={onConfirm} color="error" variant="contained" autoFocus>
          {confirmLabel}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function NoteReview({
  noteId,
  result,
  submitted,
  editing,
  disabled,
  onReview,
}: {
  noteId: number;
  result: Extract<NoteItem['proofread'], { status: 'ready' }>;
  // The text being saved, when the notes are opened again meanwhile.
  submitted?: string;
  editing: boolean;
  disabled: boolean;
  onReview: ReturnType<typeof useNoteEditor>['handleReview'];
}) {
  const [text, setText] = useState(submitted ?? result.suggested);
  return (
    <Stack
      id={`review-${noteId}`}
      tabIndex={-1}
      spacing={1.5}
      sx={{ mt: 2, pt: 2, borderTop: 1, borderColor: 'divider' }}
    >
      <Typography variant="subtitle2" color="text.primary">
        AI 맞춤법 제안
      </Typography>
      <Box
        component="ul"
        sx={{ m: 0, pl: 2, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}
      >
        {result.changes.map(({ before, after }) => (
          <Typography key={before} component="li" variant="body2">
            {before} → <strong>{after}</strong>
          </Typography>
        ))}
      </Box>
      <TextField
        fullWidth
        multiline
        minRows={2}
        maxRows={6}
        label="수정안"
        value={text}
        disabled={disabled || editing}
        onChange={(event) => setText(event.target.value)}
        helperText={
          editing
            ? '이 노트를 편집 중입니다. 편집을 마친 뒤 제안을 적용하세요.'
            : '인용문은 원문과 대조해 주세요.'
        }
      />
      <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end' }}>
        <Button
          size="small"
          color="inherit"
          disabled={disabled}
          onClick={() => onReview({ noteId, version: result.version })}
        >
          제안 닫기
        </Button>
        <Button
          size="small"
          variant="contained"
          disabled={disabled || editing || !text.trim()}
          onClick={() =>
            onReview({ noteId, version: result.version, content: text })
          }
        >
          수정안 저장
        </Button>
      </Stack>
    </Stack>
  );
}

interface NoteEditorProps {
  editor: ReturnType<typeof useNoteEditor>;
  notes: NoteItem[];
  isLoading?: boolean;
  showEmptyState?: boolean;
}

/**
 * Note form, list and delete confirmation driven by useNoteEditor. The
 * surrounding screen shows `editor.error` and owns its own layout.
 */
export function NoteEditor({
  editor,
  notes,
  isLoading = false,
  showEmptyState = true,
}: NoteEditorProps) {
  const {
    isFormOpen,
    openForm,
    editingNote,
    formData,
    setFormData,
    deleteConfirmId,
    isSaving,
    isFormSaving,
    isDeleting,
    deletingNoteId,
    handleReview,
    pendingReview,
    handleSubmit,
    handleEdit,
    handleCancel,
    handleDeleteClick,
    handleDeleteConfirm,
    handleDeleteCancel,
    isDiscardConfirmOpen,
    handleDiscardConfirm,
    handleDiscardCancel,
  } = editor;
  const suggestions = notes.filter(
    (note) => note.proofread?.status === 'ready',
  );
  const addButton = useRef<HTMLButtonElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<HTMLButtonElement | 'add' | null>(null);

  useLayoutEffect(() => {
    if (isFormOpen) {
      returnTo.current = editingNote ? editButton.current : 'add';
      return;
    }
    const trigger = returnTo.current;
    returnTo.current = null;
    if (!trigger) return;
    const target =
      trigger === 'add' || !trigger.isConnected ? addButton.current : trigger;
    // A save can finish after the user has moved to another control. Lost
    // focus sits on an ancestor: the body, or a dialog's focus trap container.
    if (document.activeElement?.contains(target)) target?.focus();
  }, [isFormOpen, editingNote]);

  const isFormDeleting = editingNote?.id === deletingNoteId;

  return (
    <>
      <Stack spacing={1.5}>
        {isFormOpen && (
          <Paper variant="outlined" sx={{ p: 2 }}>
            <form onSubmit={handleSubmit}>
              <Stack spacing={2}>
                <TextField
                  fullWidth
                  label="페이지 (선택)"
                  type="number"
                  value={formData.pageNumber}
                  onChange={(e) =>
                    setFormData({ ...formData, pageNumber: e.target.value })
                  }
                  disabled={isFormSaving || isFormDeleting}
                  size="small"
                  slotProps={{ htmlInput: { min: 1 } }}
                />
                <TextField
                  fullWidth
                  key={editingNote?.id}
                  autoFocus
                  label="내용"
                  multiline
                  rows={4}
                  value={formData.content}
                  onChange={(e) =>
                    setFormData({ ...formData, content: e.target.value })
                  }
                  disabled={isFormSaving || isFormDeleting}
                  required
                />
                <Box
                  sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1 }}
                >
                  <Button onClick={handleCancel} color="inherit">
                    취소
                  </Button>
                  <Button
                    type="submit"
                    variant="contained"
                    disabled={isSaving || isFormDeleting}
                  >
                    {isSaving ? '저장 중…' : editingNote ? '수정' : '추가'}
                  </Button>
                </Box>
              </Stack>
            </form>
          </Paper>
        )}

        {suggestions.length > 0 && (
          <Box role="status">
            <Button
              size="small"
              onClick={() => {
                const review = document.getElementById(
                  `review-${suggestions[0].id}`,
                );
                review?.focus({ preventScroll: true });
                review?.scrollIntoView({ block: 'center' });
              }}
            >
              맞춤법 제안이 있는 노트 {suggestions.length}개 보기
            </Button>
          </Box>
        )}

        {isLoading ? (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
            <CircularProgress />
          </Box>
        ) : notes.length === 0 ? (
          showEmptyState && (
            <Box sx={{ textAlign: 'center', py: 4, color: 'text.secondary' }}>
              <Typography>아직 작성된 노트가 없습니다.</Typography>
            </Box>
          )
        ) : (
          <Stack spacing={1.25} sx={NOTES_LIST_SX}>
            {notes.map((note) => (
              <Paper
                key={note.id}
                elevation={0}
                sx={{ px: 2, pt: 1.5, pb: 0.5, borderRadius: 2 }}
              >
                <Typography sx={{ whiteSpace: 'pre-wrap' }}>
                  {note.content}
                </Typography>
                <Box
                  sx={{
                    display: 'flex',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 1,
                  }}
                >
                  {note.pageNumber != null && (
                    <Typography variant="body2" color="text.secondary">
                      p. {note.pageNumber}
                    </Typography>
                  )}
                  <Typography variant="body2" color="text.secondary">
                    {formatAddedDate(note.createdAt)}
                  </Typography>
                  <Box sx={{ ml: 'auto' }}>
                    <IconButton
                      size="small"
                      ref={editingNote?.id === note.id ? editButton : undefined}
                      onClick={() => handleEdit(note)}
                      disabled={
                        note.id === deletingNoteId ||
                        note.id === pendingReview?.noteId
                      }
                      aria-label="노트 수정"
                    >
                      <EditIcon fontSize="small" />
                    </IconButton>
                    <IconButton
                      size="small"
                      onClick={() => handleDeleteClick(note.id)}
                      color="error"
                      disabled={isDeleting || note.id === pendingReview?.noteId}
                      aria-label="노트 삭제"
                    >
                      <DeleteIcon fontSize="small" />
                    </IconButton>
                  </Box>
                </Box>
                {note.proofread?.status === 'ready' && (
                  <NoteReview
                    key={note.proofread.version}
                    noteId={note.id}
                    result={note.proofread}
                    submitted={
                      // A newer suggestion corrects other text.
                      note.id === pendingReview?.noteId &&
                      note.proofread.version === pendingReview.version
                        ? pendingReview.content
                        : undefined
                    }
                    disabled={
                      pendingReview !== undefined ||
                      note.id === deletingNoteId ||
                      isSaving
                    }
                    editing={editingNote?.id === note.id}
                    onReview={handleReview}
                  />
                )}
              </Paper>
            ))}
          </Stack>
        )}
        {!isFormOpen && (
          <Box
            sx={{
              position: 'sticky',
              bottom: { xs: 'calc(72px + env(safe-area-inset-bottom))', md: 0 },
              py: 1.5,
              bgcolor: 'background.default',
              '.MuiDialogContent-root &': {
                bottom: 0,
                bgcolor: 'background.paper',
              },
            }}
          >
            <Button
              fullWidth
              variant="contained"
              ref={addButton}
              onClick={openForm}
              sx={{
                minHeight: 54,
                fontSize: 17,
                fontWeight: 800,
                borderRadius: '27px',
              }}
            >
              메모 쓰기
            </Button>
          </Box>
        )}
      </Stack>

      <ConfirmDialog
        open={deleteConfirmId !== null}
        title="확인"
        message="이 노트를 삭제하시겠습니까?"
        confirmLabel="삭제"
        onConfirm={handleDeleteConfirm}
        onCancel={handleDeleteCancel}
      />
      <ConfirmDialog
        open={isDiscardConfirmOpen}
        title="작성 중인 내용 버리기"
        message="저장하지 않은 내용이 있습니다. 버리고 다른 노트를 수정하시겠습니까?"
        confirmLabel="버리기"
        onConfirm={handleDiscardConfirm}
        onCancel={handleDiscardCancel}
      />
    </>
  );
}
