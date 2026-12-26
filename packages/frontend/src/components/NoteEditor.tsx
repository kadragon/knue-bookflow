import { Delete as DeleteIcon, Edit as EditIcon } from '@mui/icons-material';
import {
  Box,
  Button,
  Chip,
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
import type { NoteItem } from '../api';
import type { useNoteEditor } from '../hooks/useNoteEditor';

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
  const isFormDeleting = editingNote?.id === deletingNoteId;

  return (
    <>
      <Stack spacing={3}>
        {isFormOpen ? (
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
        ) : (
          <Button
            fullWidth
            variant="outlined"
            onClick={openForm}
            sx={{ borderStyle: 'dashed', py: 2 }}
          >
            + 노트 추가
          </Button>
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
          <Stack spacing={2} sx={NOTES_LIST_SX}>
            {notes.map((note) => (
              <Paper key={note.id} variant="outlined" sx={{ p: 2 }}>
                <Box
                  sx={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    mb: 1,
                  }}
                >
                  {note.pageNumber != null && (
                    <Chip
                      label={`p. ${note.pageNumber}`}
                      size="small"
                      color="primary"
                    />
                  )}
                  <Box sx={{ ml: 'auto' }}>
                    <IconButton
                      size="small"
                      onClick={() => handleEdit(note)}
                      disabled={note.id === deletingNoteId}
                      aria-label="노트 수정"
                    >
                      <EditIcon fontSize="small" />
                    </IconButton>
                    <IconButton
                      size="small"
                      onClick={() => handleDeleteClick(note.id)}
                      color="error"
                      disabled={isDeleting}
                      aria-label="노트 삭제"
                    >
                      <DeleteIcon fontSize="small" />
                    </IconButton>
                  </Box>
                </Box>
                <Typography
                  variant="body2"
                  sx={{
                    whiteSpace: 'pre-wrap',
                    pl: 1,
                    borderLeft: 3,
                    borderColor: 'primary.main',
                  }}
                >
                  {note.content}
                </Typography>
              </Paper>
            ))}
          </Stack>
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
