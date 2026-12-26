import {
  Alert,
  Box,
  Button,
  Card,
  Chip,
  CircularProgress,
  Container,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import {
  ApiError,
  getLibraryAccounts,
  type LibraryAccount,
  updateKnueAccount,
} from '../api';
import { CalendarFeedCard } from '../components/CalendarFeedCard';
import { Header } from '../components/Header';
import { TelegramLinkCard } from '../components/TelegramLinkCard';
import { PAGE_CONTAINER_PADDING_BOTTOM } from '../constants';

const queryKey = ['library-accounts'];
const labels = {
  legacy: '기존 계정 사용 중',
  connected: '연결됨',
  suspended: '로그인 중단',
  disconnected: '미연결',
  unavailable: '준비 중',
};
const syncTime = new Intl.DateTimeFormat('ko-KR', {
  dateStyle: 'medium',
  timeStyle: 'short',
  hour12: false,
  timeZone: 'Asia/Seoul',
});

function KnueActions({ state }: { state: LibraryAccount['state'] }) {
  const client = useQueryClient();
  const [dialog, setDialog] = useState<'edit' | 'disconnect' | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const saved = state === 'connected' || state === 'suspended';
  const action = saved
    ? '계정 수정'
    : state === 'legacy'
      ? '계정 등록'
      : '계정 연결';
  const disconnect = dialog === 'disconnect';

  function close() {
    setDialog(null);
    setError('');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError('');
    // Read once from the form so credentials never enter React Query's mutation cache.
    const form = new FormData(event.currentTarget);
    event.currentTarget.reset();
    try {
      const accounts = await updateKnueAccount(
        disconnect
          ? null
          : {
              loginId: String(form.get('loginId')).trim(),
              password: String(form.get('password')),
            },
      );
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, accounts);
      close();
    } catch (e) {
      const code = e instanceof ApiError ? e.code : undefined;
      if (code === '409') {
        setError('계정 상태가 바뀌었어요. 창을 닫고 다시 확인해 주세요.');
        void client.invalidateQueries({ queryKey });
      } else if (code === '400' || code === '422') {
        setError('아이디와 비밀번호를 확인해 주세요.');
      } else if (code === '502') {
        setError(
          '로그인 여부를 확인하지 못했어요. 잠시 후 다시 시도해 주세요.',
        );
      } else {
        setError(
          '계정 변경 결과를 확인하지 못했어요. 새로고침 후 상태를 확인해 주세요.',
        );
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      {state === 'legacy' && (
        <Typography variant="body2">
          계정을 등록하면 기존 로그인 정보는 더 이상 사용하지 않아요. 연결을
          해제해도 기존 계정으로 돌아가지 않아요.
        </Typography>
      )}
      {state === 'suspended' && (
        <Alert severity="warning">
          도서관에서 로그인을 거부했어요. 계정 수정에서 아이디와 비밀번호를 다시
          입력해 주세요.
        </Alert>
      )}
      <Stack direction="row" spacing={1}>
        <Button variant="contained" onClick={() => setDialog('edit')}>
          {action}
        </Button>
        {saved && (
          <Button color="error" onClick={() => setDialog('disconnect')}>
            연결 해제
          </Button>
        )}
      </Stack>
      {dialog && (
        <Dialog
          open
          onClose={pending ? undefined : close}
          fullWidth
          maxWidth="xs"
        >
          <Box component="form" onSubmit={submit}>
            <DialogTitle>
              {disconnect
                ? '도서관 연결을 해제할까요?'
                : `한국교원대학교 도서관 ${action}`}
            </DialogTitle>
            <DialogContent>
              <Stack spacing={2}>
                {disconnect ? (
                  <Typography>
                    저장한 로그인 정보를 삭제해요. 대출 기록과 노트는 그대로
                    남아요.
                  </Typography>
                ) : (
                  <>
                    <Alert severity="info">
                      BookFlow는 자동 로그인을 위해 아이디와 비밀번호를 암호화해
                      저장해요. 도서관에 로그인할 때는 BookFlow가 이 정보를
                      복호화해 사용해요.
                    </Alert>
                    <TextField
                      required
                      name="loginId"
                      label="아이디"
                      autoComplete="username"
                      disabled={pending}
                    />
                    <TextField
                      required
                      name="password"
                      type="password"
                      label="비밀번호"
                      autoComplete="current-password"
                      disabled={pending}
                    />
                  </>
                )}
                {error && <Alert severity="error">{error}</Alert>}
              </Stack>
            </DialogContent>
            <DialogActions>
              <Button disabled={pending} onClick={close}>
                취소
              </Button>
              <Button
                type="submit"
                variant="contained"
                color={disconnect ? 'error' : 'primary'}
                loading={pending}
              >
                {disconnect ? '연결 해제' : '로그인 확인 후 저장'}
              </Button>
            </DialogActions>
          </Box>
        </Dialog>
      )}
    </>
  );
}

export default function LibraryAccountsPage() {
  const accounts = useQuery({
    queryKey,
    queryFn: getLibraryAccounts,
    gcTime: 0,
  });

  return (
    <>
      <Header title="도서관 계정" />
      <Container
        maxWidth="lg"
        sx={{ pt: 3, pb: PAGE_CONTAINER_PADDING_BOTTOM }}
      >
        <Typography color="text.secondary" sx={{ mb: 2 }}>
          교원대 계정을 연결하면 매일 낮 12시에 연장 가능한 책의 대출을 연장하고
          대출 내역을 동기화해요. 책장에서 갱신을 눌러도 같은 작업을 실행해요.
        </Typography>
        {accounts.isPending && <CircularProgress />}
        {accounts.isError && (
          <Alert
            severity="error"
            action={
              <Button onClick={() => void accounts.refetch()}>다시 시도</Button>
            }
          >
            계정 정보를 불러오지 못했어요.
          </Alert>
        )}
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: { md: '1fr 1fr' },
            gap: 2,
          }}
        >
          {accounts.data?.map(
            ({ library, state, lastSyncAt, lastSyncResult }) => (
              <Card
                variant="outlined"
                key={library}
                sx={{ p: { xs: 2, sm: 3 } }}
              >
                <Stack spacing={2}>
                  <Stack
                    direction="row"
                    useFlexGap
                    sx={{
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: 1,
                    }}
                  >
                    <Typography component="h2" variant="h6">
                      {library === 'knue'
                        ? '한국교원대학교 도서관'
                        : '국립세종도서관'}
                    </Typography>
                    <Chip
                      size="small"
                      label={labels[state]}
                      color={state === 'connected' ? 'success' : 'default'}
                    />
                  </Stack>
                  <Typography
                    variant="body2"
                    color="text.secondary"
                    sx={{ wordBreak: 'keep-all' }}
                  >
                    마지막 동기화 ·{' '}
                    {lastSyncAt && lastSyncResult
                      ? `${syncTime.format(new Date(lastSyncAt))} (한국 시간) · ${lastSyncResult === 'success' ? '성공' : '실패'}`
                      : '기록 없음'}
                  </Typography>
                  {library === 'knue' && <KnueActions state={state} />}
                </Stack>
              </Card>
            ),
          )}
        </Box>
        <TelegramLinkCard />
        <CalendarFeedCard />
      </Container>
    </>
  );
}
