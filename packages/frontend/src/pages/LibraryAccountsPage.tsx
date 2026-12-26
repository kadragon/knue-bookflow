import {
  Alert,
  Box,
  Button,
  Card,
  Chip,
  CircularProgress,
  Container,
  Stack,
  Typography,
} from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { getLibraryAccounts } from '../api';
import { CalendarFeedCard } from '../components/CalendarFeedCard';
import { Header } from '../components/Header';
import {
  LibraryAccountActions,
  libraryAccountsKey,
} from '../components/LibraryAccountActions';
import { TelegramLinkCard } from '../components/TelegramLinkCard';
import { PAGE_CONTAINER_PADDING_BOTTOM } from '../constants';

const labels = {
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

export default function LibraryAccountsPage() {
  const accounts = useQuery({
    queryKey: libraryAccountsKey,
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
          매일 낮 12시에 교원대 도서관에서 연장 가능한 책의 대출을 연장하고,
          연결한 도서관의 대출 내역을 동기화해요. 책장에서 갱신을 눌러도 같은
          작업을 실행해요.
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
            ({
              library,
              state,
              lastSyncAt,
              lastSyncResult,
              lastSyncReason,
            }) => (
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
                  {lastSyncResult === 'failure' && lastSyncReason && (
                    <Alert severity="warning" sx={{ overflowWrap: 'anywhere' }}>
                      동기화 실패 코드 · {lastSyncReason}
                    </Alert>
                  )}
                  <LibraryAccountActions library={library} state={state} />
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
