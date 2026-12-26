# knue-bookflow

한국교원대학교 도서관에서 빌린 책의 대출 기간을 자동으로 연장하고 반납 예정일을 Telegram으로 알려 줍니다. 서재에서 ISBN-13으로 책을 찾고 독서 시작일과 종료일을 기록할 수 있습니다. 독서 노트를 쓸 때는 페이지를 생략해도 됩니다.

## 시스템 구성

Bun 워크스페이스 하나에서 세 패키지를 관리합니다.

- `packages/backend` — Cloudflare Worker가 API와 예약 작업을 실행하고 D1에 데이터를 저장합니다.
- `packages/frontend` — React와 Vite로 만든 화면에서 `/api/books`로 서재를 조회합니다. Worker는 `ASSETS` 바인딩으로 `packages/frontend/dist/`의 파일을 브라우저로 보냅니다.
- `packages/shared` — 프런트엔드와 백엔드가 함께 쓰는 타입을 정의합니다.

`LibraryClient`는 한국교원대학교 도서관의 Pyxis API로 로그인하고 대출 내역과 소장 자료를 조회하며 연장을 요청합니다. 동기화할 때는 `KakaoClient`가 ISBN으로 카카오(Daum) 책 검색 API를 조회해 부족한 서지 정보를 채우고 `BookRepository`가 결과를 D1에 씁니다.

## 실행 환경과 설정

매일 한국 시각 정오(`0 3 * * *`, UTC)에 대출 연장, 대출 내역 동기화, Telegram 반납 알림을 차례로 실행합니다. 한국 날짜 기준으로 반납일이 어제부터 모레 사이이고 연장 이력이 없는 책(`renewCnt == 0`)에 한해 연장을 시도합니다. 로그인한 독자는 책장의 **갱신** 버튼(`POST /trigger`)으로 본인이 연결한 교원대 도서관 계정의 대출을 연장하고 동기화할 수 있습니다. 수동 갱신 때는 Telegram 알림을 보내지 않습니다.

[Wrangler 설정](packages/backend/wrangler.toml)에서 호환 날짜(`compatibility_date`)는 `2024-11-01`, D1 바인딩은 `DB`, 서비스 경로는 `book.kadragon.work/*`입니다. 로그는 모두 수집하고 트레이스는 10%만 표본으로 남깁니다.

운영 환경에서는 다음 값을 Wrangler 시크릿으로 등록합니다.

| 용도                                 | 변수                                              |
| ------------------------------------ | ------------------------------------------------- |
| 도서관 로그인                        | `LIBRARY_USER_ID`, `LIBRARY_PASSWORD`             |
| 책 검색                              | `KAKAO_REST_API_KEY`                              |
| Telegram 알림                        | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`          |
| Cloudflare Access 인증과 관리자 지정 | `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `ADMIN_EMAIL` |
| 반납 일정 구독(선택)                 | `CALENDAR_FEED_TOKEN`                             |

## 반납 일정 구독

마지막 동기화 시점에 대출 중인 책을 한국 시각 기준 반납일별로 묶어 종일 일정으로 표시합니다. 일정 제목은 `N권 반납`이고 설명에는 책 제목이 나옵니다. 도서관에서 연장을 허용하지 않은 책과 연장 횟수를 모두 쓴 책도 일정에 나옵니다.

```bash
openssl rand -hex 32
bun run --cwd packages/backend wrangler secret put CALENDAR_FEED_TOKEN
```

Wrangler가 값을 요청하면 첫 명령으로 만든 토큰을 붙여 넣습니다. Google이 일정을 가져갈 수 있도록 [운영 안내서](docs/runbook.md#loan-due-date-calendar)에 따라 Cloudflare Access에서 `/api/calendar.ics` 경로만 로그인 예외로 지정하세요.

Google Calendar 웹에서 **Other calendars → + → From URL**을 선택하고 `https://book.kadragon.work/api/calendar.ics?token=<CALENDAR_FEED_TOKEN>`의 자리표시자를 실제 토큰으로 바꿔 입력합니다. 구독 주소에는 토큰이 들어 있으므로 공유하지 마세요. Google이 자체 주기로 일정을 갱신하므로 변경 사항이 보이기까지 몇 시간이 걸릴 수 있습니다.

## 구현 방식

- 도서, 독서 노트, 대출 예정 도서 등은 각각 전용 저장소(`BookRepository`, `NoteRepository`, `PlannedLoanRepository`)에서 D1을 읽고 씁니다.
- 예약 작업은 `ctx.waitUntil`로 실행합니다.
- D1의 `is_read` 값은 0(미독), 1(완독), 2(중단)입니다. API에서는 `ReadStatus` 타입의 `unread`, `finished`, `abandoned`를 각각 사용합니다.

## 개발

CI에서는 Bun 1.2.20과 Node.js 22를 사용합니다. [로컬 인증 설정](docs/runbook.md#local-development-identity)에 따라 `packages/backend/.dev.vars`에 `ENVIRONMENT=development`와 `DEV_AUTH_EMAIL`을 넣습니다. 관리자 기능을 확인하려면 `ADMIN_EMAIL`도 같은 주소로 설정합니다.

저장소 루트에서 의존성을 설치하고 로컬 D1에 마이그레이션을 적용한 뒤 두 개발 서버를 각각 별도 터미널에서 실행하세요.

```bash
bun install --frozen-lockfile
bun run --cwd packages/backend wrangler d1 migrations apply knue-bookflow-db --local
bun run dev            # 백엔드
bun run dev:frontend   # 프런트엔드
```

```bash
bun run build          # 공유 패키지 → 프런트엔드 → 백엔드 순으로 빌드
bun run test           # Vitest로 전체 테스트 실행 (--configLoader runner)
bun run lint           # 코드와 서식 검사
bun run lint:fix       # 검사 후 자동 수정
bun run format         # 서식 정리
bun run typecheck      # 타입 검사
```

커밋 전 훅은 `bunx lint-staged`, `bun run typecheck`, `bun run test`를 순서대로 실행합니다.

`main`이 바뀌면 Cloudflare Git 연동으로 자동으로 배포됩니다. 새 마이그레이션은 `bun run db:migrate`로 운영 D1에 별도 적용합니다. 수동 배포가 필요하면 `bun run build`로 전체를 빌드한 뒤 `bun run deploy`로 Worker를 배포합니다.
