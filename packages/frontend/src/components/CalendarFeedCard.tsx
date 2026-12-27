import {
  Alert,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, hasCalendarFeed, updateCalendarFeed } from '../api';
import { ConnectionCard } from './ConnectionCard';

const queryKey = ['calendar-feed'];

function IssuedAddress({ url, onClose }: { url: string; onClose: () => void }) {
  const [message, setMessage] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setMessage('주소를 복사했어요.');
    } catch {
      setMessage('위 주소를 직접 복사해 주세요.');
    }
  }

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>반납 일정 구독 주소</DialogTitle>
      <DialogContent>
        <Stack spacing={2}>
          <Typography>
            이 창을 닫으면 주소를 다시 볼 수 없어요. 주소를 복사해 캘린더 앱에서
            URL로 구독해 주세요.
          </Typography>
          <TextField
            label="개인 구독 주소"
            value={url}
            slotProps={{ input: { readOnly: true } }}
            onFocus={(event) => event.target.select()}
          />
          {message && <Typography role="status">{message}</Typography>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>닫기</Button>
        <Button variant="contained" onClick={copy}>
          주소 복사
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export function CalendarFeedCard() {
  const client = useQueryClient();
  const status = useQuery({ queryKey, queryFn: hasCalendarFeed, gcTime: 0 });
  const [confirm, setConfirm] = useState<'replace' | 'revoke' | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const revoke = confirm === 'revoke';

  async function update(action: 'issue' | 'replace' | 'revoke') {
    setPending(true);
    setError('');
    try {
      // Only the status belongs in React Query. Keep the bearer URL local.
      const issued = await updateCalendarFeed(action);
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, issued !== null);
      setUrl(issued);
    } catch (cause) {
      setError(
        cause instanceof ApiError && cause.code === '409'
          ? '구독 주소 상태가 바뀌었어요. 현재 상태를 확인해 주세요.'
          : '구독 주소 변경 결과를 확인하지 못했어요. 현재 상태를 확인해 주세요.',
      );
      void status.refetch();
    } finally {
      setConfirm(null);
      setPending(false);
    }
  }

  return (
    <ConnectionCard
      title="반납 일정 구독"
      status={
        status.isSuccess ? (status.data ? '사용 중' : '사용 안 함') : undefined
      }
      statusColor={
        status.isSuccess && status.data ? 'primary.main' : 'text.secondary'
      }
    >
      <Typography variant="body2" color="text.secondary">
        캘린더 앱에서 반납 일정을 확인할 수 있어요. 주소를 아는 사람은 책 제목과
        반납일을 볼 수 있으니 공유하지 마세요.
      </Typography>
      {error && <Alert severity="error">{error}</Alert>}
      {status.isPending ? (
        <CircularProgress aria-label="반납 일정 구독 상태 불러오는 중" />
      ) : status.isError ? (
        <Alert
          severity="error"
          action={
            <Button onClick={() => void status.refetch()}>다시 시도</Button>
          }
        >
          구독 상태를 불러오지 못했어요.
        </Alert>
      ) : (
        <Stack direction="row" useFlexGap sx={{ gap: 1, flexWrap: 'wrap' }}>
          {status.data ? (
            <>
              <Button
                variant="outlined"
                color="inherit"
                disabled={pending}
                onClick={() => setConfirm('replace')}
              >
                구독 주소 재발급
              </Button>
              <Button
                variant="outlined"
                color="inherit"
                disabled={pending}
                onClick={() => setConfirm('revoke')}
              >
                주소 폐기
              </Button>
            </>
          ) : (
            <Button
              variant="outlined"
              color="inherit"
              loading={pending}
              onClick={() => update('issue')}
            >
              구독 주소 발급
            </Button>
          )}
        </Stack>
      )}
      {confirm && (
        <Dialog
          open
          onClose={pending ? undefined : () => setConfirm(null)}
          maxWidth="xs"
          fullWidth
        >
          <DialogTitle>
            {revoke
              ? '구독 주소를 폐기할까요?'
              : '구독 주소를 다시 발급할까요?'}
          </DialogTitle>
          <DialogContent>
            <Typography>
              지금 쓰는 개인 구독 주소는 즉시 중지돼요.{' '}
              {revoke
                ? '캘린더 앱에 남은 일정은 직접 삭제해 주세요.'
                : '캘린더 앱에서 새 주소로 다시 구독해 주세요.'}
            </Typography>
          </DialogContent>
          <DialogActions>
            <Button disabled={pending} onClick={() => setConfirm(null)}>
              취소
            </Button>
            <Button
              variant="contained"
              color={revoke ? 'error' : 'primary'}
              loading={pending}
              onClick={() => update(confirm)}
            >
              {revoke ? '폐기' : '재발급'}
            </Button>
          </DialogActions>
        </Dialog>
      )}
      {url && <IssuedAddress url={url} onClose={() => setUrl(null)} />}
    </ConnectionCard>
  );
}
