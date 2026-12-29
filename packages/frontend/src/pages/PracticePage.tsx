/**
 * Writing practice sheet page
 * A4 landscape — traced handwriting with adjustable guide lines and opacity
 */

import type { PracticeSheetResponse } from '@knue-bookflow/shared';
import CreateIcon from '@mui/icons-material/Create';
import {
  Box,
  Button,
  CircularProgress,
  Slider,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import {
  focusManager,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from 'react';
import { getPracticeNote, updateNote } from '../api';
import { Header } from '../components/Header';
import { PAGE_CONTAINER_PADDING_BOTTOM } from '../constants';
import {
  createForm,
  type NoteForm,
  type NoteUpdate,
  type NoteWrite,
  noteWriteKey,
  refreshBookNotes,
  replaceNote,
  useNoteWriteResult,
  usePendingNoteWrites,
} from '../hooks/useNoteEditor';
import { refreshQuery } from '../refreshQuery';
import { fillPracticeContent } from './practiceFill';

type GuideMode = 'none' | 'lines' | 'grid';

const PRACTICE_FONT = 'Yeon Sung';

const FONT_SIZES = [18, 24, 32, 40].map((value) => ({ value }));

/** Guide modes drawn as a CSS background — 'grid' is excluded, <GridSheet> renders it per-cell. */
type LineGuideMode = Exclude<GuideMode, 'grid'>;

function guideBackground(mode: LineGuideMode, lineHeight: number): string {
  const lineColor = 'rgba(80, 110, 200, 0.18)';
  switch (mode) {
    case 'none':
      return 'transparent';
    case 'lines':
      return `repeating-linear-gradient(
      to bottom,
      transparent 0px,
      transparent ${lineHeight - 1}px,
      ${lineColor} ${lineHeight - 1}px,
      ${lineColor} ${lineHeight}px
    )`;
    default: {
      const exhaustive: never = mode;
      return exhaustive;
    }
  }
}

// Keep the preview readable on white while printing the selected ink density.
function tracingInk(opacity: number) {
  return {
    color: `rgba(0,0,0,${opacity})`,
    '@media screen': { color: `rgba(0,0,0,${0.54 + (opacity - 0.1) * 0.8})` },
  };
}

const GRID_LINE = 'rgba(80, 110, 200, 0.18)';

const graphemeSegmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

/** Split a line into user-perceived characters so emoji clusters stay in one cell. */
function toGraphemes(line: string): string[] {
  if (!graphemeSegmenter) return Array.from(line);
  return Array.from(graphemeSegmenter.segment(line), (s) => s.segment);
}

/** Manuscript-paper grid: one character centered per square cell, responsive columns. */
function GridSheet({
  content,
  cell,
  fontSize,
  opacity,
}: {
  content: string;
  cell: number;
  fontSize: number;
  opacity: number;
}) {
  // `?? ''` is defensive only — TS types content as string; guards a null slipping in at runtime
  const lines = (content ?? '').split('\n');
  const gridBg = (color: string) =>
    `linear-gradient(to right, ${color} 1px, transparent 1px), linear-gradient(to bottom, ${color} 1px, transparent 1px)`;
  return (
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: `repeat(auto-fill, ${cell}px)`,
        alignContent: 'start',
        height: '100%',
        backgroundImage: gridBg(GRID_LINE),
        backgroundSize: `${cell}px ${cell}px`,
        backgroundPosition: '0 0',
        WebkitPrintColorAdjust: 'exact',
        printColorAdjust: 'exact',
        '@media print': { backgroundImage: gridBg('#ccc') },
      }}
    >
      {lines.map((line, li) => {
        const chars = toGraphemes(line);
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: cells are fixed positional slots, never reordered
          <Fragment key={li}>
            {/* Empty source line → one full-height blank cell so blank paragraphs keep their row */}
            {chars.length === 0 ? (
              <Box sx={{ width: cell, height: cell }} />
            ) : (
              chars.map((ch, ci) => (
                <Box
                  // biome-ignore lint/suspicious/noArrayIndexKey: cells are fixed positional slots, never reordered
                  key={ci}
                  sx={{
                    width: cell,
                    height: cell,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontFamily: PRACTICE_FONT,
                    fontSize: `${fontSize}px`,
                    lineHeight: 1,
                    ...tracingInk(opacity),
                    WebkitPrintColorAdjust: 'exact',
                    printColorAdjust: 'exact',
                  }}
                >
                  {ch}
                </Box>
              ))
            )}
            {li < lines.length - 1 && <Box sx={{ gridColumn: '1 / -1' }} />}
          </Fragment>
        );
      })}
    </Box>
  );
}

/**
 * The KST day now. An action must call this itself: the page does not render at
 * midnight, so the day of the last render may be over.
 */
function getKstToday(): string {
  return new Date().toLocaleDateString('ko-KR', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'Asia/Seoul',
  });
}

export default function PracticePage() {
  const [opacity, setOpacity] = useState(0.35);
  const [fontSize, setFontSize] = useState(24);
  const [guide, setGuide] = useState<GuideMode>('lines');
  // The sheet the draft belongs to and its day. The one on screen may load again
  // meanwhile, and it changes at midnight.
  const [edited, setEdited] = useState<{
    sheet: PracticeSheetResponse;
    day: string;
    form: NoteForm;
  } | null>(null);
  const editing = edited !== null;
  const draft = edited?.form.data.content ?? '';
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [redrawError, setRedrawError] = useState<string | null>(null);
  const [redrawing, setRedrawing] = useState(false);

  const editButton = useRef<HTMLButtonElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const wasEditing = useRef(false);
  useLayoutEffect(() => {
    if (wasEditing.current && document.activeElement === document.body) {
      if (!editing) editButton.current?.focus();
      else if (saveError) editor.current?.focus();
    }
    wasEditing.current = editing;
  }, [editing, saveError]);

  // The day of the sheet on screen, not of an action: see `getKstToday`.
  const sheetDay = getKstToday();
  const [, renderCurrentDay] = useReducer((count: number) => count + 1, 0);
  const queryClient = useQueryClient();

  const { data, isPending, isFetching, isError, refetch } = useQuery({
    queryKey: ['practice', 'today', sheetDay],
    queryFn: () => getPracticeNote(false),
    // The first redraw of a day also renders that day. A load beside it would
    // make the server draw a second note, which may replace the redrawn one.
    enabled: !redrawing,
    staleTime: Infinity,
    refetchOnWindowFocus: () => sheetDay === getKstToday(),
    retry: false,
  });

  // A successful sheet stays fresh indefinitely, even across midnight.
  useEffect(() => {
    return focusManager.subscribe((focused) => {
      if (focused && sheetDay !== getKstToday()) renderCurrentDay();
    });
  }, [sheetDay]);

  // A load that began earlier must not replace the sheet. If a note was written
  // on another page since the last load, the sheet may be out of date as well.
  const showSheet = (sheet: PracticeSheetResponse | null, day: string) => {
    const queryKey = ['practice', 'today', day];
    void queryClient.cancelQueries({ queryKey });
    const isOutdated = queryClient.getQueryState(queryKey)?.isInvalidated;
    queryClient.setQueryData(queryKey, sheet);
    if (isOutdated) refreshQuery(queryClient, queryKey);
  };

  const handleRedraw = async () => {
    const day = getKstToday();
    setRedrawError(null);
    setRedrawing(true);
    try {
      // The server records a draw even if the client cancels the load.
      const load = queryClient
        .getQueryCache()
        .find({ queryKey: ['practice', 'today', day] });
      if (load?.state.fetchStatus === 'fetching') {
        // A failed load still allows an explicit redraw.
        await load.promise?.catch(() => undefined);
      }
      const newData = await getPracticeNote(true);
      showSheet(newData, day);
    } catch (err) {
      setRedrawError(
        err instanceof Error ? err.message : '다시 뽑기에 실패했습니다.',
      );
    } finally {
      setRedrawing(false);
    }
  };

  const pendingWrite = usePendingNoteWrites().find(
    ({ noteId }) => noteId === data?.note.id,
  );

  useNoteWriteResult((write, failure) => {
    if (write.kind !== 'update' || write.form.session !== edited?.form.session)
      return;
    setSaving(false);
    if (failure) setSaveError(failure.message);
    else setEdited(null);
  });

  const saveMutation = useMutation({
    mutationKey: noteWriteKey(edited?.sheet.note.bookId),
    mutationFn: ({ noteId, data }: NoteUpdate) => updateNote(noteId, data),
    // Offline, fail at once instead of locking the text until the network is back.
    networkMode: 'always',
    // This runs even after the page is left.
    onSuccess: ({ note }) => {
      if (!edited) return;
      const { sheet, day } = edited;
      showSheet({ ...sheet, note }, day);
      // The sheet of the new day may show the same note.
      if (day !== getKstToday()) refreshQuery(queryClient, ['practice']);
      refreshBookNotes(queryClient, note.bookId, replaceNote(note));
    },
  });

  const handleEditStart = () => {
    if (!data) return;
    // The sheet still shows the old text of a note that is being saved. Ask the
    // cache itself: a save that ended since the last render never unlocks the form.
    const pending = queryClient
      .getMutationCache()
      .findAll({ mutationKey: noteWriteKey(), status: 'pending' })
      .map(({ state }) => state.variables as NoteWrite)
      .find((it) => it.kind === 'update' && it.noteId === data.note.id);
    setSaving(pending !== undefined);
    setSaveError(null);
    setRedrawError(null);
    setEdited({
      sheet: data,
      day: sheetDay,
      form: pending?.kind === 'update' ? pending.form : createForm(data.note),
    });
  };

  const handleEditSave = () => {
    if (!edited) return;
    const { sheet, form } = edited;
    const { content, pageNumber } = form.data;
    setSaving(true);
    setSaveError(null);
    saveMutation.mutate({
      kind: 'update',
      noteId: sheet.note.id,
      form,
      data: {
        content,
        // Changed only in a form that the notes window or book page submitted.
        ...(pageNumber !== form.initialData.pageNumber && {
          page_number: pageNumber ? Number(pageNumber) : null,
        }),
      },
    });
  };

  const handleRetry = () => {
    // Rendering the new day loads it. `refetch` would load the day before too.
    if (getKstToday() === sheetDay) void refetch();
    else renderCurrentDay();
  };

  const handlePrint = async () => {
    await document.fonts.ready;
    window.print();
  };

  return (
    <Box
      sx={{
        minHeight: '100vh',
        backgroundColor: 'background.default',
        pb: PAGE_CONTAINER_PADDING_BOTTOM,
        // Print: no extra padding/height so nothing spills onto a second page
        '@media print': { minHeight: 0, pb: 0, backgroundColor: '#fff' },
      }}
    >
      <Header title="연습장" />
      {/* Sheet area */}
      {isPending && (
        <Box sx={{ display: 'flex', justifyContent: 'center', mt: 8 }}>
          <CircularProgress size={32} />
        </Box>
      )}

      {isError && (
        <Box sx={{ displayPrint: 'none', textAlign: 'center', mt: 10 }}>
          <Typography role="alert" sx={{ color: 'error.main', mb: 2 }}>
            노트를 불러오지 못했습니다.
          </Typography>
          <Button
            onClick={handleRetry}
            disabled={redrawing}
            variant="outlined"
            size="small"
            sx={{ color: 'text.secondary' }}
          >
            다시 시도
          </Button>
        </Box>
      )}

      {!isPending && !isError && !data && (
        <Box
          sx={{
            displayPrint: 'none',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            mt: 12,
            gap: 1.5,
          }}
        >
          <CreateIcon sx={{ fontSize: 40, color: 'text.secondary' }} />
          <Typography
            sx={{
              color: 'text.secondary',
              fontSize: '1rem',
              letterSpacing: '0.01em',
            }}
          >
            연습할 노트가 없습니다
          </Typography>
          <Typography variant="caption" color="text.disabled">
            독서 노트를 먼저 작성해주세요.
          </Typography>
        </Box>
      )}

      {data && (
        <Box
          className="practice-sheet"
          sx={{
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
            colorScheme: 'light',
            overflowWrap: 'normal',
            boxSizing: 'border-box',
            '@media screen': {
              maxWidth: 1120,
              mx: 'auto',
              mt: { xs: 0.5, md: 3 },
              px: 2.5,
              gap: 1.25,
              flexDirection: 'column-reverse',
            },
            // Print: fill the single page; overflow stays clipped
            '@media print': {
              width: '100%',
              height: '185mm',
              mx: 0,
              mt: 0,
              boxShadow: 'none',
              p: 0,
              backgroundColor: '#fff',
              pageBreakInside: 'avoid',
              breakInside: 'avoid',
            },
          }}
        >
          {/* Header */}
          <Box
            sx={{
              mb: `${(fontSize + 8) * 0.5}px`,
              pb: `${(fontSize + 8) * 0.5}px`,
              borderBottom: '1px solid rgba(0,0,0,0.12)',
              '@media print': { borderBottom: '1px solid #ccc' },
              '@media screen': { m: 0, p: 0, border: 0 },
            }}
          >
            <Typography
              variant="caption"
              sx={{
                display: 'block',
                color: '#605750',
                fontFamily: PRACTICE_FONT,
                lineHeight: 1.5,
                fontSize: '0.72rem',
                letterSpacing: '0.02em',
                '@media print': { color: '#666' },
                '@media screen': {
                  typography: 'body2',
                  color: 'text.secondary',
                  overflowWrap: 'anywhere',
                },
              }}
            >
              {sheetDay} · {data.book.title} · {data.book.author}
              {data.note.pageNumber ? ` · p.${data.note.pageNumber}` : ''}
            </Typography>
          </Box>

          {/* Traceable content — fills the remaining sheet height, clipped by overflow */}
          <Box
            sx={{
              flex: 1,
              minHeight: 0,
              overflow: 'hidden',
              // Preview whole rows. Printing still uses all remaining A4 space.
              '@media screen': {
                flex: 'none',
                height: `${Math.round(280 / (fontSize + 8)) * (fontSize + 8)}px`,
                boxSizing: 'content-box',
                border: '14px solid #fff',
                borderRadius: 0.75,
                bgcolor: '#fff',
                boxShadow: '0 8px 20px rgba(0,0,0,.25)',
              },
            }}
          >
            {guide === 'grid' ? (
              <GridSheet
                content={fillPracticeContent(data.note.content)}
                cell={fontSize + 8}
                fontSize={fontSize}
                opacity={opacity}
              />
            ) : (
              <Typography
                component="pre"
                sx={{
                  fontFamily: PRACTICE_FONT,
                  fontSize: `${fontSize}px`,
                  lineHeight: `${fontSize + 8}px`,
                  ...tracingInk(opacity),
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  m: 0,
                  p: 0,
                  height: '100%',
                  backgroundImage: guideBackground(guide, fontSize + 8),
                  backgroundSize: `100% ${fontSize + 8}px`,
                  backgroundPosition: '0 0',
                  WebkitPrintColorAdjust: 'exact',
                  printColorAdjust: 'exact',
                }}
              >
                {fillPracticeContent(data.note.content)}
              </Typography>
            )}
          </Box>
        </Box>
      )}

      <Box
        sx={{
          displayPrint: 'none',
          display: 'grid',
          gap: 1.5,
          maxWidth: 680,
          mx: 'auto',
          mt: 2,
          px: 2.5,
          pb: 2,
        }}
      >
        <ToggleButtonGroup
          aria-label="안내선"
          value={guide}
          exclusive
          fullWidth
          onChange={(_e, v) => v && setGuide(v as GuideMode)}
          sx={{
            '& .MuiToggleButton-root': {
              '&:first-of-type': { borderRadius: '999px 0 0 999px' },
              '&:last-of-type': { borderRadius: '0 999px 999px 0' },
              color: 'text.primary',
              py: 1,
              '&.Mui-selected, &.Mui-selected:hover': {
                bgcolor: 'text.primary',
                color: 'background.default',
              },
            },
          }}
        >
          <ToggleButton value="none">없음</ToggleButton>
          <ToggleButton value="lines">줄선</ToggleButton>
          <ToggleButton value="grid">격자</ToggleButton>
        </ToggleButtonGroup>
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: 'auto 1fr',
            columnGap: 3,
            alignItems: 'center',
            pr: 1.5,
            '& .MuiSlider-root': { py: '20px' },
          }}
        >
          <Typography variant="body2">글자 농도</Typography>
          <Slider
            aria-label="글자 농도"
            value={opacity}
            min={0.1}
            max={0.6}
            step={0.05}
            valueLabelDisplay="auto"
            valueLabelFormat={(v) => `인쇄 ${Math.round(v * 100)}%`}
            onChange={(_e, v) => setOpacity(v as number)}
          />
          <Typography variant="body2">글자 크기</Typography>
          <Slider
            aria-label="글자 크기"
            value={fontSize}
            min={18}
            max={40}
            step={null}
            marks={FONT_SIZES}
            valueLabelDisplay="auto"
            valueLabelFormat={(v) => `${v}px`}
            onChange={(_e, v) => setFontSize(v as number)}
          />
        </Box>
        <Box
          sx={{
            display: 'flex',
            gap: 1,
            mt: 2,
            flexWrap: 'wrap',
            '& .MuiButton-root': {
              borderRadius: 8,
              minHeight: 48,
              fontSize: 17,
              px: 2,
            },
          }}
        >
          <Button
            color="inherit"
            variant="outlined"
            onClick={handleRedraw}
            disabled={editing || saving || redrawing}
          >
            다시 뽑기
          </Button>
          <Button
            color="inherit"
            variant="outlined"
            ref={editButton}
            onClick={handleEditStart}
            disabled={
              !data ||
              isError ||
              isFetching ||
              editing ||
              saving ||
              redrawing ||
              // Its suggestion is being saved, or the note is being deleted.
              (pendingWrite !== undefined && pendingWrite.kind !== 'update')
            }
          >
            수정
          </Button>
          <Button
            variant="contained"
            onClick={handlePrint}
            disabled={!data}
            sx={{ flex: 1 }}
          >
            인쇄
          </Button>
        </Box>
      </Box>

      {/* Note editor — hidden in print */}
      {editing && (
        <Box
          sx={{
            displayPrint: 'none',
            px: 3,
            py: 2,
            backgroundColor: 'background.paper',
            borderBottom: 1,
            borderColor: 'divider',
            display: 'flex',
            flexDirection: 'column',
            gap: 1,
          }}
        >
          <TextField
            inputRef={editor}
            value={draft}
            onChange={(e) => {
              const content = e.target.value;
              setEdited(
                (current) =>
                  current && {
                    ...current,
                    form: {
                      ...current.form,
                      data: { ...current.form.data, content },
                    },
                  },
              );
            }}
            disabled={saving}
            multiline
            minRows={4}
            fullWidth
            size="small"
            label="노트 내용 수정"
            autoFocus
          />
          {saveError && (
            <Typography role="alert" variant="caption" color="error">
              {saveError}
            </Typography>
          )}
          <Box sx={{ display: 'flex', gap: 1, justifyContent: 'flex-end' }}>
            <Button
              size="small"
              onClick={() => setEdited(null)}
              disabled={saving}
              sx={{ color: 'text.secondary' }}
            >
              취소
            </Button>
            <Button
              size="small"
              variant="contained"
              onClick={handleEditSave}
              disabled={saving || !draft.trim()}
            >
              저장
            </Button>
          </Box>
        </Box>
      )}

      {redrawError && !editing && (
        <Box sx={{ displayPrint: 'none', px: 3, py: 1 }}>
          <Typography role="alert" variant="caption" color="error">
            {redrawError}
          </Typography>
        </Box>
      )}

      {/* Global print styles */}
      <style>{`
        @media print {
          @page { size: A4 landscape; margin: 12mm; }
        }
      `}</style>
    </Box>
  );
}
