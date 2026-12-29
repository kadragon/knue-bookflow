import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import {
  ApiError,
  type LibraryAccount,
  SejongConfirmationError,
  SejongLoginError,
  updateLibraryAccount,
} from '../api';

export const libraryAccountsKey = ['library-accounts'];
const stepLabels = new Map([
  ['login-page', '로그인 페이지를 여는 중'],
  ['login-response', '로그인 응답을 확인하는 중'],
  ['loans-page', '대출 내역을 확인하는 중'],
]);
const responseLabels = new Map([
  ['redirect', '다른 페이지로 이동(리디렉션)'],
  ['html', '웹 페이지(HTML)'],
  ['script', '스크립트'],
  ['alert', '알림 창'],
  ['json', 'JSON 데이터'],
  ['text', '일반 텍스트'],
  ['empty', '빈 응답'],
  ['http-error', 'HTTP 오류'],
  ['network', '네트워크 오류'],
]);

export function LibraryAccountActions({
  library,
  state,
}: Pick<LibraryAccount, 'library' | 'state'>) {
  const sejong = library === 'sejong';
  const name = sejong ? '국립세종도서관' : '한국교원대학교 도서관';
  const client = useQueryClient();
  const [dialog, setDialog] = useState<'edit' | 'disconnect' | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  // Held only while the reader decides, so the password is not typed twice.
  const [confirmation, setConfirmation] = useState<{
    change: boolean;
    credentials: { loginId: string; password: string };
  } | null>(null);
  const saved = state === 'connected' || state === 'suspended';
  const action = saved ? '계정 수정' : '계정 연결';
  const disconnect = dialog === 'disconnect';

  function open(next: 'edit' | 'disconnect') {
    setDialog(next);
    setError('');
  }

  function close() {
    setDialog(null);
    setConfirmation(null);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError('');
    // Read once from the form so credentials never enter React Query's mutation cache.
    const form = new FormData(event.currentTarget);
    event.currentTarget.reset();
    const credentials = confirmation?.credentials ?? {
      loginId: String(form.get('loginId')).trim(),
      password: String(form.get('password')),
    };
    try {
      const accounts = await updateLibraryAccount(
        library,
        disconnect
          ? null
          : confirmation
            ? { ...credentials, confirmed: true }
            : credentials,
      );
      await client.cancelQueries({ queryKey: libraryAccountsKey });
      client.setQueryData(libraryAccountsKey, accounts);
      close();
    } catch (e) {
      if (e instanceof SejongConfirmationError) {
        setConfirmation({ change: e.change, credentials });
        return;
      }
      setConfirmation(null);
      const code = e instanceof ApiError ? e.code : undefined;
      if (e instanceof SejongLoginError) {
        const step = stepLabels.get(e.step);
        const prefix = step ? `${step} 문제가 생겼어요. ` : '';
        if (code === '422') {
          setError(`${prefix}아이디와 비밀번호를 확인해 주세요.`);
          if (saved)
            void client.invalidateQueries({ queryKey: libraryAccountsKey });
          return;
        }
        if (e.responseKind === 'blocked') {
          setError(
            `${prefix}국립세종도서관에서 요청을 차단했어요. 잠시 후 다시 시도해 주세요.`,
          );
          return;
        }
        const reason = e.expired
          ? '로그인 상태가 유지되지 않았어요.'
          : '로그인 여부를 확인하지 못했어요.';
        const label = responseLabels.get(e.responseKind);
        setError(
          `${prefix}${reason}${label ? ` 응답 유형은 ${label}입니다.` : ''}`,
        );
      } else if (code === '409') {
        setError('계정 상태가 바뀌었어요. 창을 닫고 다시 확인해 주세요.');
        void client.invalidateQueries({ queryKey: libraryAccountsKey });
      } else if (sejong && code === '400') {
        setError(
          '아이디는 영문과 숫자로 3자 이상 입력하고 비밀번호를 확인해 주세요.',
        );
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
      {sejong && (
        <Typography variant="body2" color="text.secondary">
          대출 중인 책과 반납 내역을 가져와요. 자동 연장은 지원하지 않아요.
        </Typography>
      )}
      {state === 'suspended' && (
        <Alert severity="warning">
          도서관에서 로그인을 거부했어요. 계정 수정에서 아이디와 비밀번호를 다시
          입력해 주세요.
        </Alert>
      )}
      {sejong && !dialog && error && <Alert severity="error">{error}</Alert>}
      <Stack direction="row" useFlexGap sx={{ gap: 1, flexWrap: 'wrap' }}>
        <Button
          color={state === 'suspended' ? 'primary' : 'inherit'}
          variant={state === 'suspended' ? 'contained' : 'outlined'}
          onClick={() => open('edit')}
        >
          {action}
        </Button>
        {saved && (
          <Button
            variant="outlined"
            color="inherit"
            onClick={() => open('disconnect')}
          >
            연결 해제
          </Button>
        )}
      </Stack>
      {dialog && (
        <Dialog
          open
          onClose={() => !pending && close()}
          fullWidth
          maxWidth="xs"
        >
          <Box component="form" onSubmit={submit}>
            <DialogTitle>
              {disconnect
                ? '도서관 연결을 해제할까요?'
                : confirmation
                  ? confirmation.change
                    ? '다른 아이디로 바꿀까요?'
                    : '전에 연결한 아이디와 같은가요?'
                  : `${name} ${action}`}
            </DialogTitle>
            <DialogContent>
              <Stack spacing={2}>
                {disconnect ? (
                  <Typography>
                    저장한 로그인 정보를 삭제해요. 대출 기록과 노트는 그대로
                    남아요.
                  </Typography>
                ) : confirmation ? (
                  <>
                    <Alert severity="warning">
                      {confirmation.change
                        ? '지금 연결한 아이디와 다른 아이디예요. 아직 반납하지 않은 책이 있어서, 바꾸면 그 책이 대출 중으로 남아 있는 동안 새 아이디로는 동기화할 수 없어요.'
                        : '아직 반납하지 않은 책이 있어요. 그 책을 빌린 아이디와 같은지 확인해 주세요. 다른 아이디라면 그 책이 대출 중으로 남아 있는 동안 새 아이디로는 동기화할 수 없어요.'}
                    </Alert>
                    <Typography>
                      다른 아이디를 쓰려면 먼저 책을 반납하고 이전 아이디로
                      동기화한 뒤에 바꾸는 것이 좋아요.
                    </Typography>
                  </>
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
              <Button
                // Remount to move focus off the submit button for the warning.
                key={String(!!confirmation)}
                autoFocus={!!confirmation}
                disabled={pending}
                onClick={close}
              >
                취소
              </Button>
              <Button
                type="submit"
                variant="contained"
                color={disconnect ? 'error' : 'primary'}
                loading={pending}
              >
                {disconnect
                  ? '연결 해제'
                  : confirmation
                    ? confirmation.change
                      ? '그래도 바꾸기'
                      : '확인하고 연결'
                    : '로그인 확인 후 저장'}
              </Button>
            </DialogActions>
          </Box>
        </Dialog>
      )}
    </>
  );
}
