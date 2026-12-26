import { Alert, Button, Card, Chip, Stack, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, createTelegramLink, getTelegramLinkStatus } from '../api';

export function TelegramLinkCard() {
  const status = useQuery({
    queryKey: ['telegram-link'],
    queryFn: getTelegramLinkStatus,
    gcTime: 0,
    refetchOnWindowFocus: 'always',
  });
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function connect(button: HTMLButtonElement) {
    setPending(true);
    setFailed(false);
    try {
      // Keep the one-time URL out of the DOM and React Query caches.
      const url = await createTelegramLink();
      if (button.isConnected) window.open(url, '_self', 'noreferrer');
    } catch (error) {
      if (error instanceof ApiError && error.code === '409') {
        await status.refetch();
      } else {
        setFailed(true);
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <Card variant="outlined" sx={{ mt: 2, p: { xs: 2, sm: 3 } }}>
      <Stack spacing={2}>
        <Typography component="h2" variant="h6">
          텔레그램
        </Typography>
        {status.isPending ? (
          <Typography variant="body2">연결 상태를 확인하고 있어요.</Typography>
        ) : status.isError ? (
          <Alert
            severity="error"
            action={
              <Button onClick={() => void status.refetch()}>다시 시도</Button>
            }
          >
            텔레그램 연결 상태를 확인하지 못했어요.
          </Alert>
        ) : status.data ? (
          <Chip
            size="small"
            color="success"
            label="연결 완료"
            sx={{ alignSelf: 'flex-start' }}
          />
        ) : (
          <>
            <Typography
              variant="body2"
              color="text.secondary"
              sx={{ wordBreak: 'keep-all' }}
            >
              텔레그램이 열리면 5분 안에 봇과의 개인 대화에서 시작(Start)을 눌러
              주세요. 일회용 링크는 다른 사람과 공유하지 마세요.
            </Typography>
            {failed && (
              <Alert severity="error">
                링크를 만들지 못했어요. 잠시 후 다시 시도해 주세요.
              </Alert>
            )}
            <Stack direction="row" useFlexGap sx={{ gap: 1, flexWrap: 'wrap' }}>
              <Button
                variant="contained"
                loading={pending}
                onClick={(event) => void connect(event.currentTarget)}
              >
                텔레그램 연결
              </Button>
              <Button
                disabled={pending || status.isFetching}
                onClick={() => void status.refetch()}
              >
                연결 상태 확인
              </Button>
            </Stack>
          </>
        )}
      </Stack>
    </Card>
  );
}
