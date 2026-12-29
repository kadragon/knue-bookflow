# Personal library accounts and Sejong integration

Status: active

## Problem Statement

BookFlow already separates readers by Cloudflare Access identity. At `8ff282a`, library jobs still use one KNUE login. Sync writes to the owner, due reminders go to one chat, and the calendar reads the owner's loans. Giving everyone access to the existing trigger would still run the owner's workflow.

The National Library of Korea, Sejong (국립세종도서관) has its own catalog and lending records. A catalog ID such as `KMO202618999` cannot pass the current numeric planned-loan validator. Even numeric IDs can collide across libraries.

## Solution

Each reader manages two independent connections. A connection supplies credentials and a private session to one library client. Scheduled and manual jobs use the same account selection rules. The shelf identifies the lending library. Search and new arrivals show one selected catalog at a time.

Telegram and calendar subscriptions belong to the reader across both libraries. The owner can move the KNUE login and calendar independently without interrupting either service.

## User Stories

- As a reader, I want to verify, edit and disconnect either library account and see when it last synced.
- As a reader, I want to understand how BookFlow stores my password before I enter it.
- As a borrower, I want my current loans and past returns from Sejong, including books I returned before connecting.
- As a KNUE borrower, I want daily renewal and a refresh button that acts only on my accounts.
- As a reader, I want to switch catalogs and save a search result or new arrival for a later loan.
- As a borrower, I want to start the bot myself and receive only my due reminders.
- As a reader, I want to replace or revoke my calendar URL without affecting anyone else's subscription.
- As the owner, I want to verify each replacement before retiring the corresponding legacy secret.

## Implementation Decisions

### Accounts and credentials

- Settings MUST show a `도서관 계정` page with separate KNUE and Sejong cards.
- Each card MUST show connection state, last sync time and result, and controls to connect, edit and disconnect.
- Before submission, the form MUST explain that BookFlow stores the password in decryptable form for automatic login.
- Account handlers MUST derive the user from verified Access identity and validate library and input with Zod.
- The Worker MUST verify each save or edit through a real login to the selected library before replacing the account.
- The first live Sejong login check MUST occur only when the user registers through the new settings UI.
- The Sejong client MUST confirm an authenticated session before saving, even if the login endpoint returns HTTP 200.
- The client MUST distinguish confirmed rejection from an inconclusive response without retrying an ambiguous login automatically.
- An unsuccessful edit MUST NOT overwrite the stored credential or report success.
- The credential implementation MUST add this explicit exception to Golden Principle 3 in `AGENTS.md` before storing credentials.
  > Only encrypted per-user library credentials may reside in D1. All encryption keys and service secrets remain Worker secret bindings.
- The Worker MUST encrypt the login ID and password together using AES-GCM and a fresh random 96-bit IV per write.
- The Worker MUST authenticate an unambiguous encoding of the user ID and library as additional authenticated data.
- D1 MUST store one encrypted credential per user and library, including the authentication tag, IV and key version.
- The Worker MUST select the corresponding secret by version and fail closed on missing keys or authentication failure.
- Rotation MUST retain old keys until all affected records have been re-encrypted and verified with the new version.
- Logs and API responses MUST NOT include passwords, encrypted credentials, session cookies, raw login responses or upstream personal details.
- Disconnect MUST immediately delete the credential and invalidate that connection's pending work without deleting reading history or notes.
- A definitive login rejection MUST suspend further use of that account until the reader successfully re-enters the password.
- Scheduled jobs, manual refresh and client retries MUST respect suspension, including between renewal and sync in the same run.
- Network failures and unrecognized pages MUST report a distinct failure without claiming invalid credentials or a successful empty sync.
- Concurrent jobs MUST NOT retry a rejected login or restore stale credentials or status after an edit or disconnect.

### Owner migration

- The owner confirmed successful sync through the saved KNUE connection on 2026-12-26 at 16:39 KST.
- All KNUE jobs MUST use the reader's saved connection. A missing, disconnected or suspended account or a decryption failure MUST prevent login.
- Retiring the login bindings MUST NOT affect personal calendar subscriptions.

### Personal jobs and library records

- The daily job MUST process every registered user at 12:00 KST, subject to connection suspension.
- For each user, the job MUST run KNUE renewal, then sync connected libraries, then evaluate due reminders.
- KNUE renewal MUST preserve the current KST window and renewal count rules in `handleScheduledRenewal` and `renewal-service.ts`.
- Each run MUST isolate sessions, writes, outcomes and failures by user and library.
- The scheduler MUST bound concurrency and continue processing other accounts after a failure.
- Every signed-in user MUST see `갱신` and run renewal and sync only for their own connections through `POST /trigger`.
- Manual refresh MUST NOT send scheduled reminders or accept a target user from the caller.
- The existing admin-only `POST /api/books/sync` MUST use the admin's own connections.
- Cron diagnostics MUST remain admin-only and exclude personal details, including from sync failure notifications.
- Repositories MUST scope library loan identity, reconciliation and renewal updates by user, library and loan identity within that library.
- Migrations MUST preserve existing KNUE loans, book row IDs, notes, reading state and the distinct manual-book source.
- Library book cards MUST show the library name, even when both libraries share an ISBN or an upstream ID.
- Shelf grouping and UI keys MUST preserve distinct loans across libraries.
- Sejong sync MUST import current loans and return history, including previously unseen returns.
- Repeated imports MUST preserve distinct borrowing periods and avoid duplicate records.
- Sync MUST NOT infer a return from a missing row, an incomplete page or a failed login.
- A recognized list whose counter reports 0 MUST count as a valid empty list, for current loans and history alike. A reader without past returns has an empty history.
- A zero counter with loan data in the table MUST fail as a mismatched total.
- An open Sejong loan in D1 that appears in neither list MUST fail the sync with `LOAN_MISSING` and leave all stored loans unchanged.
- Sejong sync MUST use the signed-in table descriptions below for current loans and history.
- The client MUST treat the login alert or redirect as an expired or failed session, never as an empty list.
- The client MUST check page progression and reconcile parsed row counts with the reported totals for each list.
- Sync MUST flag incomplete or unrecognized results and preserve existing loans when it cannot establish completeness.
- Sync MUST validate loan identity across both lists before matching returns and leave ambiguous matches unresolved.
- The separate Sejong renewal issue MUST wait for sanitized evidence of a renewable row and its action parameters.
- The renewal implementation MUST verify eligibility, action and outcome before enabling renewal.
- Developers MUST NOT call `/mylib/lonReturnPostpone.do` to explore its behavior.
- Sejong sync MUST NOT attempt renewal or inherit KNUE renewal rules.

### Catalogs and planned loans

- Search and new arrivals MUST each provide a KNUE/Sejong selector at the top of the page.
- Each page MUST display only the selected library's list and reset pagination when switching libraries.
- Queries and caches MUST distinguish libraries so late results cannot replace the selected list.
- Sejong search and new arrivals MUST support paging and adding results to planned loans.
- The search implementation MUST verify actual result and empty pages before defining its parser.
- Planned loans and dismissals MUST use a unique tuple of user ID, library and opaque string catalog ID.
- The migration MUST backfill existing rows as KNUE and preserve numeric IDs as decimal strings.
- Shared payloads and Zod schemas MUST distinguish the library from the catalog ID currently called `libraryId`.
- Deduplication, dismissals, request-book import and cleanup after borrowing MUST match the same tuple.
- BookFlow MUST NOT send Sejong IDs to KNUE availability, detail or request-book services.
- A Sejong item without verified availability MUST show availability as unknown.

### Telegram

- Settings MUST offer `텔레그램 연결` through a [Telegram deep link](https://core.telegram.org/bots/features#deep-linking) with a short-lived, single-use random start token.
- The Worker MUST bind the token digest to the signed-in user and consume it atomically on private-chat Start.
- The webhook MUST reject expired or replayed tokens and prevent a chat from receiving another user's loans.
- Users MUST NOT enter chat IDs by hand.
- Cloudflare Access MUST bypass only the exact webhook path for this integration, leaving settings behind Access.
- The Worker MUST verify [Telegram's secret header](https://core.telegram.org/bots/api#setwebhook) `X-Telegram-Bot-Api-Secret-Token` against `TELEGRAM_WEBHOOK_SECRET` before processing POST updates.
- The handler MUST validate the update with Zod before changing any link.
- Due alerts MUST contain only the recipient's own outstanding loans from both libraries.
- Each linked reader MUST receive alerts only in their linked chat. A failed delivery MUST NOT trigger a fallback.
- Until the owner links, the sender MUST keep using `TELEGRAM_CHAT_ID` for the owner alone, provided no other reader has linked that chat. The sender MUST skip all other unlinked readers.
- Messages MUST identify the library and avoid suggesting KNUE renewal eligibility for Sejong loans.

### Calendar

- Settings MUST let each reader issue, reissue and revoke a private feed URL.
- The Worker MUST store only a digest of each new random bearer token and resolve it to one user.
- Reissue and revocation MUST invalidate the previous personal URL immediately.
- The existing `/api/calendar.ics` endpoint MUST return only that user's due events and prevent shared caching.
- The feed MUST preserve KNUE's return-due filter and include outstanding Sejong due dates without assuming KNUE renewability.
- The Worker MUST reject any token without an active personal subscription.
- Logs MUST NOT contain calendar URLs, bearer tokens or Telegram start tokens.

## Alternatives rejected

- A separate decryption Worker adds a service boundary and another secret-bearing deployment.
- Session tokens alone cannot guarantee unattended login after session expiry.
- User-held keys require user participation during scheduled login.
- A shared account or chat exposes one reader's activity to another.
- A merged catalog obscures the lending library and makes paging ambiguous.
- Numeric coercion loses Sejong IDs. A catalog ID alone cannot distinguish libraries.
- Immediate removal of owner secrets interrupts existing jobs and subscriptions before the owner can switch.
- Manual chat ID entry lacks the bot Start handshake and invites misdelivery.

## Testing Decisions

- Migration tests MUST upgrade populated D1 fixtures through append-only migrations and check row counts, links, uniqueness and manual books.
- Worker tests MUST exercise two users and both libraries through `user-scoping.test.ts` and `manual-trigger.test.ts`, including spoofed targets and overlapping runs.
- Credential tests MUST verify fresh IVs, tamper rejection, cross-user and cross-library swaps, rotation, failed edits and immediate deletion.
- Mocked login tests MUST count attempts after rejection, transient failure, password replacement and disconnect.
- Owner migration tests MUST cover an unregistered owner, verified registration, disconnect without fallback and operation after binding removal.
- Tests MUST inspect logs and API errors for sensitive data using synthetic inputs.
- Client and sync tests MUST use synthetic rows based on the observed current and history columns, including the empty eighth history cell.
- Tests MUST reject false success on login redirects, login alerts, unrecognized markup, repeated pages, mismatched totals and open loans missing from both lists.
- Tests MUST cover repeat borrowing, ambiguous matches and the absence of a loan ID or ISBN.
- Tests MUST NOT treat `연장완료` as a numeric renewal count or evidence of a renewable action.
- Sync tests MUST verify failure isolation, per-user KNUE renewal order and no Sejong renewal during import.
- Planned-loan tests MUST cover identical IDs across users and libraries, alphanumeric IDs, dismissal and scoped cleanup.
- React tests MUST cover account disclosure and states, non-admin refresh, library labels, catalog switching and stale responses.
- Webhook tests MUST cover invalid headers, missing Start, group chats, replay, expiry, conflicting links and recipient isolation.
- Calendar tests MUST cover both libraries, user isolation, replacement, revocation and independent owner cutovers.
- Implementers MUST run `bun run lint`, `bun run typecheck`, `bun run build` and `bun run test`.
- UI verification MUST include narrow and wide screens using synthetic data.
- The owner MUST verify the live connections, Telegram delivery and calendar subscription privately before confirming cutovers.

## Out of Scope

- This design does not change KNUE purchase requests, Kakao enrichment or manual reading workflows.
- The design phase MUST NOT sign in to either library or collect credentials, personal records or session material.
- Files, issues and pull requests MUST NOT contain credentials or personal data.

## Further Notes

### Evidence and limits on 2026-12-26

- The public [Sejong login form](https://sejong.nl.go.kr/html/c7/c701.jsp) posts to `/lgn/actionLogin2.do` with `site=sejong` and `popup=N`. The page pads each input with spaces based on JavaScript string length, adding a full block when aligned. The intake identified AES-128-ECB and hex encoding for the form. This describes wire compatibility only. Non-ASCII handling remains unverified.
- The Sejong client has two evidence gaps. Nobody observed the login request or its success and failure responses. The markup for an empty loan list is only partly known, as described under Empty lists. A signed-out current-loans page displays `로그인 후 이용 가능 합니다.` and redirects to login. The first user registration can verify the session against a recognizable authenticated page without requiring a deliberate failed login.
- The public [new arrivals page](https://sejong.nl.go.kr/search/newBookListAll.do?menuId=O241&upperMenuId=O200) renders HTML with `dt_gap`, `pageIndex`, `pageUnit=10` and string IDs in `fn_searchStorageDetail`. The search form posts to `/search/searchStorage.do` with `kwd`, `topF1`, `subCategory`, `menuId=O201` and `upperMenuId=O200`. No search or login was submitted.
- See [Web Crypto AES-GCM parameters](https://developer.mozilla.org/en-US/docs/Web/API/AesGcmParams) and [Cloudflare Access policies](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/). Encryption protects stored data. A Worker with access to the key can still decrypt it.

### Signed-in Sejong pages observed on 2026-12-26

The home session inspected the user's existing session read-only. It retained no markup. These field descriptions suffice to start loan sync work.

**[Current loans](https://sejong.nl.go.kr/html/c8/c801.jsp?menuId=O811&upperMenuId=O810&sel=O810).** The server renders `table.board_table` inside `form#searchVO` named `listForm`. The form posts to the same path. Hidden fields are `menuId`, `upperMenuId`, `lon_reqst_knd`, `lon_sttus_list` and `pageIndex`. Date filters are `lon_de_from` and `lon_de_to`.

**[Return history](https://sejong.nl.go.kr/html/c8/c803.jsp?menuId=O813&upperMenuId=O810&sel=O810).** The form follows the same pattern with additional `main_title` and `authr` filters. Title links use the same record key format as current loans.

| Position | Current loans             | Current cell class | Return history            |
| -------- | ------------------------- | ------------------ | ------------------------- |
| 1        | 번호                      | `num`              | 번호                      |
| 2        | 제목                      | `tLeft`            | 제목                      |
| 3        | 편/권차                   | `state`            | 편/권차                   |
| 4        | 저자                      | `autor`            | 저자                      |
| 5        | 청구기호                  | `state`            | 청구기호                  |
| 6        | 대출일 (`YYYY-MM-DD`)     | `dateWide`         | 대출일                    |
| 7        | 반납예정일 (`YYYY-MM-DD`) | `dateWide`         | 반납완료일                |
| 8        | 대출연장                  | `state`            | Empty in the observed row |

- **Completeness.** Both lists report `총 게시물 수 : N 현재 페이지 : a / b`. Only one page was available. The script defines `fn_egov_link_page`, but its role in pagination remains unconfirmed.
- **Empty lists.** On 2026-12-29 a scheduled sync failed with the former code `CURRENT_EMPTY`. The parser reached that code only after finding one `listForm`, one `board_table` and one counter with a total of 0, and the session check had found the current-loan column names. Nobody has seen the raw HTML. The placeholder row, its wording, the page counter (`1 / 1`, `1 / 0` or `0 / 0`) and the hidden `pageIndex` value remain unverified, as does every part of an empty history page. The parser accepts these variants and rejects links or more than one filled cell in the placeholder row.
- **Identity.** The current loan and all seven history titles linked to `/search/searchDetail.do` with one `rec_key` starting with `SH1_KMO` followed by nine digits. The digit in the prefix was masked in the original notes. Accept only `^SH[0-9]_KMO[0-9]{9}$`. Keep the full key with the loan date, volume and call number in the stored identity. Strip the prefix only when matching current loans to planned catalog IDs. Public catalog detail pages echo the full key in a hidden `rec_key` input and can repeat the same ISBN in a hidden `ISBN` input.
- **Renewal.** An already renewed loan showed `연장완료` without a count. The script references `/mylib/lonReturnPostpone.do`. Its purpose, parameters and the controls for a renewable row remain unconfirmed. Keep renewal disabled pending that evidence.

### Delivery order

1. Start with protected KNUE account settings and owner compatibility. Extend personal refresh and scheduled processing together with user isolation checks.
2. Separate loan and catalog identities. Public catalog browsing can progress independently of Sejong login.
3. Build the Sejong client and import both lists using the observed structure. Only renewal still awaits a renewable row.
4. Link chats before enabling personal reminders. Deliver personal feeds independently. Retire each legacy path only after its own confirmation.
