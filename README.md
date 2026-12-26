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

[Worker 설정](packages/backend/cloudflare.config.ts)에서 호환 날짜(`compatibilityDate`)는 `2024-11-01`, D1 바인딩은 `DB`, 서비스 경로는 `book.kadragon.work/*`입니다. 로그는 모두 수집하고 트레이스는 10%만 표본으로 남깁니다.

운영 환경에서는 다음 값을 [Worker 시크릿](docs/runbook.md#worker-bindings)으로 등록합니다.

| 용도                                 | 변수                                              |
| ------------------------------------ | ------------------------------------------------- |
| 도서관 계정 암호화                   | `LIBRARY_CREDENTIAL_KEY_V1`                       |
| 책 검색                              | `KAKAO_REST_API_KEY`                              |
| Telegram 알림                        | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`          |
| Telegram 연결                        | `TELEGRAM_WEBHOOK_SECRET`                         |
| Cloudflare Access 인증과 관리자 지정 | `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `ADMIN_EMAIL` |

## 반납 일정 구독

**설정 → 도서관 계정 → 반납 일정 구독**에서 **구독 주소 발급**을 누르고 창을 닫기 전에 주소를 복사하세요. Google Calendar 웹에서 **Other calendars → + → From URL**을 선택해 붙여 넣으면 됩니다. 변경 사항이 보이기까지 몇 시간이 걸릴 수 있습니다.

한국교원대학교 도서관에서 빌린 책은 연장할 수 없거나 연장 횟수를 모두 썼을 때만 일정에 표시됩니다. 국립세종도서관에서 빌린 책은 서재에 기록된 미반납 도서가 모두 포함됩니다. 한국 시각 기준으로 반납일이 같은 책은 `N권 반납`이라는 종일 일정 하나로 묶이고 설명에 책 제목이 나옵니다.

주소를 아는 사람은 책 제목과 반납일을 볼 수 있습니다. 주소를 잃어버리거나 다른 사람에게 노출했다면 재발급 후 다시 구독하세요. 재발급하거나 폐기하면 이전 개인 주소는 즉시 사용할 수 없습니다.

## 구현 방식

- 도서, 독서 노트, 대출 예정 도서 등은 각각 전용 저장소(`BookRepository`, `NoteRepository`, `PlannedLoanRepository`)에서 D1을 읽고 씁니다.
- 예약 작업은 `ctx.waitUntil`로 실행합니다.
- D1의 `is_read` 값은 0(미독), 1(완독), 2(중단)입니다. API에서는 `ReadStatus` 타입의 `unread`, `finished`, `abandoned`를 각각 사용합니다.

## 개발

CI에서는 Bun 1.2.20과 Node.js 22를 사용합니다. 백엔드에 버전을 고정한 Cloudflare CLI(`cf`)를 실행하려면 Node.js 22.19.0 이상이 필요합니다. [로컬 인증 설정](docs/runbook.md#local-development-identity)에 따라 `packages/backend/.dev.vars`에 `ENVIRONMENT=development`와 `DEV_AUTH_EMAIL`을 넣습니다. 관리자 기능을 확인하려면 `ADMIN_EMAIL`도 같은 주소로 설정합니다.

저장소 루트에서 의존성을 설치하고 전체 패키지를 빌드하세요. 로컬 D1에 마이그레이션을 적용한 뒤 두 개발 서버를 각각 별도 터미널에서 실행하세요.

```bash
bun install --frozen-lockfile
bun run build
bun run db:migrate:local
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

`main`이 바뀌면 Cloudflare Workers Builds가 저장소 루트에서 `npm run build && npm run db:migrate`를 실행해 운영 D1에 남은 마이그레이션을 적용한 뒤 `npm run deploy`로 Worker를 배포합니다. 병합 후에는 마이그레이션이나 배포를 수동으로 실행하지 마세요.

새 Worker 배포가 실패해도 기존 Worker가 변경된 스키마에서 계속 작동해야 합니다. 데이터 손실이나 서비스 중단 위험이 있다면 [병합 전에 운영 데이터를 백업하고 별도 환경에서 마이그레이션을 시험하세요](docs/runbook.md#deploy-steps).
