# Runbook

Operational cheat sheet. Commands assume you are at the repo root unless noted.

## Quick Start

### Prerequisites

- Bun 1.2.20 (`bun --version`) — pinned via `packageManager` in `package.json`
- Node.js 22.19.0 or newer for the backend's pinned `cf` CLI. Use `bun run --cwd packages/backend cf` from the root. Wrangler supplies the bundler and dev server.
- A Cloudflare account with Workers + D1 access for deployment
- macOS / Linux (Husky symlinks expected)

### Setup

```bash
git clone <repo>
cd knue-bookflow
bun install --frozen-lockfile
bun run build               # build shared types and frontend assets first
bun run db:migrate:local    # initialize the local D1 database
# Set a local identity in packages/backend/.dev.vars (see below).
bun run dev                 # starts cf dev for the backend

# In another terminal:
bun run dev:frontend        # starts vite dev server
```

The Worker is at `http://localhost:8787` by default; the Vite dev server runs on `http://localhost:5173`. In dev, Vite proxies `/api/*` to the Worker (see `packages/frontend/vite.config.mts`).

### Verify

- `curl http://localhost:8787/api/books` returns JSON once `.dev.vars` sets the local identity (see [Local development identity](#local-development-identity)); without it the API answers 500 or 401.
- `bun run typecheck && bun run lint && bun run test` all pass.

## Build

| Command                                 | Purpose                                                         |
| --------------------------------------- | --------------------------------------------------------------- |
| `bun run build`                         | Full chain: shared → frontend → backend (`cf build`)            |
| `bun run --cwd packages/frontend build` | Frontend only (`tsc && vite build` → `packages/frontend/dist/`) |
| `bun run --cwd packages/backend build`  | Worker only (`cf build`)                                        |
| `bun run typecheck`                     | `tsc --build` across project references                         |

The Worker uses a [placement hint](https://developers.cloudflare.com/workers/configuration/placement/) to run `fetch()` near Seoul (`aws:ap-northeast-2`). Placement does not apply to `scheduled()`. The daily run awaits the same Worker's `SELF.fetch()` for each connected Sejong reader after KNUE sync and before reminders. Keep the service name aligned with the Worker name. The private URL accepts only a one-time pending Sejong lease, consumed atomically. A failed handoff does not retry login. Verify the Workers Build and the next noon sync separately. Refresh the Sejong card and report only the failure code, never page content. Leave the nullable column from 0030 in place on Worker rollback.

The `ASSETS` binding in `packages/backend/cloudflare.config.ts` serves `../frontend/dist` as configured in `packages/backend/wrangler.config.ts`. After a full build, check the deployment bundle without publishing it with `bun run --cwd packages/backend cf deploy --dry-run`.

## Test

| Command                                                  | Purpose                                      |
| -------------------------------------------------------- | -------------------------------------------- |
| `bun run test`                                           | Full suite (Vitest, `--configLoader runner`) |
| `bun run --cwd packages/backend test`                    | Backend only                                 |
| `bun run --cwd packages/frontend test`                   | Frontend only                                |
| `bun run --cwd packages/backend test -- path/to.test.ts` | Single file                                  |
| `bun run --cwd packages/backend test -- --coverage`      | Backend coverage (v8)                        |

### Conventions

- Test files: `*.test.ts` / `*.test.tsx`, colocated under `__tests__/` or next to source.
- Fixtures: keep small inline; large fixtures go under `__tests__/fixtures/`.
- Frontend uses `@testing-library/react` + `jsdom`.

## Lint & Format

| Command            | Purpose                               |
| ------------------ | ------------------------------------- |
| `bun run lint`     | `biome check .` (lint + format check) |
| `bun run lint:fix` | `biome check --write .`               |
| `bun run format`   | `biome format --write .`              |

`lint-staged` (via `simple-git-hooks` pre-commit) runs `biome check --write --no-errors-on-unmatched` on staged files automatically.

## Database (D1)

D1 commands take the database UUID. **They target production by default.** Use `--local` on supported commands for development. The backend stores local state in `packages/backend/.cloudflare/state`. Previous local databases under `.wrangler/state` stay in place. The new path starts empty.

```bash
DB=4f8f9103-6005-47ef-83fd-37977ca20ffd
# Local only. The root script supplies --local.
bun run db:migrate:local
bun run --cwd packages/backend cf d1 raw "$DB" --local --sql "SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1"

# Production, read-only. Keep the DB assignment above in this shell.
bun run --cwd packages/backend cf d1 migrations list "$DB"
bun run --cwd packages/backend cf d1 query "$DB" --sql "SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1"
bun run --cwd packages/backend cf d1 time-travel get-bookmark "$DB"
```

Add numbered SQL files under `packages/backend/migrations/`. Never edit a committed migration. Both migration scripts run in the backend, where `cf` defaults to `./migrations` and the existing `d1_migrations` table.

### Backup and recovery

The pinned `cf` 1.4.0 has no `d1 export` command. Use the [D1 export API](https://developers.cloudflare.com/api/d1/methods/export/) with an authorized account. Set `output_format` to `polling` and poll the same endpoint, passing each response's `result.at_bookmark` as the next request's `current_bookmark`. On completion, download the SQL from `result.result.signed_url` to protected storage outside the repository. Keep the URL and data private. Verify the backup in an isolated environment. Record the Time Travel bookmark separately.

Only with explicit recovery approval, `bun run --cwd packages/backend cf d1 time-travel restore "$DB" --bookmark "$BOOKMARK"` restores production to the saved Time Travel bookmark. Review intervening writes first. Restoring loses later changes.

## Deploy

| Environment | URL                           | Branch | Method                                   |
| ----------- | ----------------------------- | ------ | ---------------------------------------- |
| Local       | `http://localhost:8787`       | any    | `bun run dev`                            |
| Production  | `https://book.kadragon.work/` | `main` | Cloudflare auto-deploy on push to `main` |

### Deploy steps

1. Before merging, compare pending files against production with the [read-only D1 checks](#database-d1). A migration must work with the **currently deployed Worker**, even if the next deployment fails. Before merging a risky change, [back up production](#backup-and-recovery) and rehearse the migration against a representative isolated copy. Check row counts and test both Worker versions.
2. Merge a reviewed PR with green CI. Workers Builds runs `npm run build && npm run db:migrate` at `/` on `main`, then `npm run deploy`. This applies pending migrations to production before releasing the Worker. Do not run migrations or deploy manually after merge.
3. Verify the build for the merge commit, the active Worker version, bindings, route and daily `0 3 * * *` cron. Check migration history even if deployment failed. Without credentials, expect Access protection on `/api/books` and 404 on `/api/calendar.ics` without a token. Verify the next scheduled sync separately.

### Deployment conflicts

After a dashboard or API change, including secret maintenance, check the active version and compare the live settings with the reviewed configuration before merging. In unattended builds, `cf deploy` can refuse an upload after a script API deployment or a conflicting dashboard edit. The migration step may already have completed.

If the upload stops with a conflict, check the build log, applied migrations and active traffic before retrying. Keep the compatible Worker serving. Compare the reported differences with the intended routes, cron, placement, bindings and observability. Check secret names only. Preserve intentional changes in a reviewed PR. If a remote correction or override is needed, stop for owner approval. Never add `--force` to the automatic deploy script. Once the conflict is resolved, verify the next Workers Build and repeat the production checks above.

### Rollback

Inspect `bun run --cwd packages/backend cf workers deployments list --worker knue-bookflow`. Identify the previous good **version_id** and confirm its secrets and schema are still compatible. With rollback approval, replace `VERSION_UUID` below and direct traffic to that version. Keep the deployment checks enabled.

```bash
bun run --cwd packages/backend cf workers deployments create --worker knue-bookflow --strategy percentage --versions '[{"version_id":"VERSION_UUID","percentage":100}]'
```

Recheck the active version and site. Revert the faulty change through a PR and verify the next Workers Build. Worker rollback leaves D1 unchanged. Keep applied migrations and correct schema problems with a new migration.

## Secrets

Set secrets as Worker bindings. Never commit values.

### KNUE account rollout (operator only)

For a new installation, verify that Workers Builds has applied the database migrations and configure the credential key before connecting accounts.

1. Generate 32 cryptographically random bytes privately in a password manager. Encode them as exactly 64 hexadecimal characters, without a prefix or whitespace. Never put the value in a command, log, file, ticket or pull request.
2. In [Workers & Pages](https://developers.cloudflare.com/workers/configuration/secrets/), select **knue-bookflow → Settings → Variables and Secrets → Add → Secret**. Enter `LIBRARY_CREDENTIAL_KEY_V1` and the generated value. Deploy the secret to the current Worker. Reopen the settings and verify the binding name and Secret type without exposing the value.

Connect each account through **설정 → 도서관 계정**. Preserve disconnected rows and all credential keys. Fix forward if a deployment fails.

**One-time cleanup after #323.** The owner confirmed a successful saved-account sync at 16:39 KST on 2026-12-26. Once the retirement build is live, open **Workers & Pages → knue-bookflow → Settings → Variables and Secrets**, delete only `LIBRARY_USER_ID` and `LIBRARY_PASSWORD` without retrieving their values, then deploy. Use **갱신** and verify a new successful sync on the connected KNUE card.

For rotation, add a new numbered secret (e.g. `LIBRARY_CREDENTIAL_KEY_V2`) using the same private process. Never overwrite V1. Deploy support for writing the new version while retaining reads by stored version. Re-encrypt each remaining credential inside the Worker with a fresh IV, guarding against concurrent edits and disconnects. Verify each new record by decrypting it with the new key and comparing in memory. Retain all old keys until verification succeeds and no stored credential uses an old version. This release writes V1 and does not run a rotation automatically.

### Worker bindings

| Secret                      | Used by                        |
| --------------------------- | ------------------------------ |
| `LIBRARY_CREDENTIAL_KEY_V1` | Library credential encryption  |
| `KAKAO_REST_API_KEY`        | Kakao book search (metadata)   |
| `TELEGRAM_BOT_TOKEN`        | Telegram broadcast and getMe   |
| `TELEGRAM_WEBHOOK_SECRET`   | Private chat linking webhook   |
| `TELEGRAM_CHAT_ID`          | Owner alerts and transition    |
| `ACCESS_TEAM_DOMAIN`        | Cloudflare Access JWT issuer   |
| `ACCESS_AUD`                | Cloudflare Access JWT audience |
| `ADMIN_EMAIL`               | Owner (admin) identity         |

```bash
bun run --cwd packages/backend cf workers secrets update TELEGRAM_BOT_TOKEN --worker knue-bookflow --type secret_text
bun run --cwd packages/backend cf workers secrets list --worker knue-bookflow
```

Enter values only at the masked interactive prompt. Updating a secret creates a Worker version. For local development, place development values in `packages/backend/.dev.vars` (gitignored).

### Private Telegram linking (#320)

**Webhook setup (operator).** Before merge, complete steps 1 and 2. The retired webhook left a `TELEGRAM_WEBHOOK_SECRET` binding. Its presence does not establish a known or safe value. Do not recover or reuse it.

1. In a password manager, generate and save 32 cryptographically random bytes encoded as exactly 64 hex characters. Keep the value masked. Use the manager's paste action in a private session with clipboard history, screen sharing and terminal recording disabled.
2. In [Workers & Pages](https://developers.cloudflare.com/workers/configuration/secrets/), select **knue-bookflow → Settings → Variables and Secrets → Edit**. Replace the existing `TELEGRAM_WEBHOOK_SECRET` as a **Secret** (if absent, **Add → Secret**). Paste the new value into the masked field and deploy the change to the current Worker. Verify only the name and Secret type. Keep the same saved value for activation. Leave the existing `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` unchanged.
3. Verify the migration record for `0029_telegram_links.sql` before activation. Workers Builds applies it before deployment. It adds an empty table and leaves the deployed Worker's tables and existing broadcasts intact.

**Merge can precede activation.** Wait for deployment and verify the migration before opening Access or calling Telegram. Until activation, readers can open links but Start cannot complete linking. Issue fresh links after activation.

**Activate after deployment (operator).** In Cloudflare Zero Trust → Access → Applications, keep the host-wide Access application and calendar exception. [Access paths can cover descendants](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/app-paths/). Protect `book.kadragon.work/api/telegram/webhook/*` first with the host's normal sign-in policy. Then add a self-hosted application for `book.kadragon.work` with path exactly `/api/telegram/webhook` and **Bypass → Include → Everyone** only there. Never bypass `/api/telegram` or a wildcard. The Worker exempts only the exact POST and checks the secret header itself.

Probe without cookies, credentials or redirect following. Expect HTTP 401 with `Invalid webhook secret` only on the first request. The others must require Access (sign-in redirect or edge denial). If any check fails, remove the bypass and investigate before proceeding.

```sh
base=https://book.kadragon.work
curl -sS -X POST -w '\n%{http_code}\n' "$base/api/telegram/webhook"
for probe_path in /api/telegram/link /api/telegram/webhooks /api/telegram/webhook/child /settings/library-accounts; do
  curl -sS -o /dev/null -w "$probe_path %{http_code}\n" "$base$probe_path"
done
```

Paste this entire block into a private interactive terminal with Python 3. Choose `activate`. If Telegram still points to the retired BookFlow endpoint `/webhook/telegram`, confirm that the old integration is retired before typing `replace`. This replaces it directly without opening another Access exception. At the hidden prompts paste the existing bot token from your vault and **the same newly saved webhook secret** used in Workers. The script refuses visible input fallback and an unrelated webhook. It sends JSON by HTTPS POST, never putting values in command arguments, files or output. Do not enable tracing or print raw responses. See [setWebhook, getWebhookInfo and deleteWebhook](https://core.telegram.org/bots/api#setwebhook).

```sh
python3 -I -c '
import getpass, http.client, json, re, sys, warnings
warnings.simplefilter("error", getpass.GetPassWarning)
url = "https://book.kadragon.work/api/telegram/webhook"

def post(method, **payload):
    conn = http.client.HTTPSConnection("api.telegram.org", timeout=15)
    try:
        conn.request("POST", "/bot" + bot + "/" + method, json.dumps(payload),
                     {"Content-Type": "application/json"})
        response = conn.getresponse()
        data = json.load(response)
        if response.status != 200 or data.get("ok") is not True:
            raise ValueError()
        return data["result"]
    finally:
        conn.close()

try:
    if not sys.stdin.isatty():
        raise SystemExit("Use a private terminal.")
    action = input("activate / verify / rollback: ")
    if action not in ("activate", "verify", "rollback"):
        raise SystemExit("Unknown action.")
    bot = getpass.getpass("Existing bot token: ")
    if not re.fullmatch(r"[0-9]+:[A-Za-z0-9_-]+", bot):
        raise SystemExit("Invalid bot token format.")
    current = post("getWebhookInfo")["url"]
    if current == "https://book.kadragon.work/webhook/telegram" and action == "activate":
        if input("Replace the retired BookFlow webhook? Type replace: ") != "replace":
            raise SystemExit("No changes made.")
    elif current not in ("", url):
        raise SystemExit("Another webhook is configured. Stopping.")
    if action == "activate":
        secret = getpass.getpass("New Worker webhook secret: ")
        if not re.fullmatch(r"[0-9A-Fa-f]{64}", secret):
            raise SystemExit("Expected exactly 64 hex characters.")
        post("setWebhook", url=url, secret_token=secret, allowed_updates=["message"])
    elif action == "rollback":
        post("deleteWebhook")
    info = post("getWebhookInfo")
    if info["url"] != ("" if action == "rollback" else url):
        raise SystemExit("Webhook URL check failed.")
    print("Webhook URL checked. Pending updates:", int(info["pending_update_count"]))
    print("Delivery error recorded:", bool(info.get("last_error_date")))
except (Exception, KeyboardInterrupt):
    raise SystemExit("Check the configuration privately. No response details shown.")
'
```

`getWebhookInfo` cannot verify the secret. Sign in to BookFlow, open **설정 → 텔레그램 연결**, press **Start** once in the bot's private chat within five minutes, then return to settings and confirm **연결 완료**. Use **연결 상태 확인** if needed. Never share the Start URL. Run the block again with `verify` and check that updates drain. If linking fails, check Access and repeat activation with the saved value. Rotate again if that value is lost.

**Rollback.** Run the block with `rollback` to delete the webhook and verify its URL is empty. Remove the exact bypass, then the descendant rule once host-wide protection applies. Check sign-in again. Roll back the Worker if needed. Keep the additive table and never restore the retired secret.

### Personal due reminders (#321)

Complete [private Telegram linking](#private-telegram-linking-320), including webhook activation and the private Start check, before verifying linked delivery. After daily sync, each linked reader gets one message for outstanding KNUE and Sejong loans due today through five days ahead (KST). Only KNUE entries show remaining renewals. No matching loans means no message.

Keep `TELEGRAM_CHAT_ID` in place. The owner continues receiving reminders there while unlinked or waiting for Start. All other unlinked readers are skipped. If another reader has linked the legacy chat, that chat receives only that reader's loans. Each run reads the links once. The first run that sees the owner's completed link uses only that link, even on delivery failure. Verify the next scheduled reminder privately. Owner sync-failure alerts still use the existing binding.

## Access and Per-User Data

Cloudflare Access signs users in at the edge. The Worker then verifies the `Cf-Access-Jwt-Assertion` JWT on every `/api/*` request and on `/trigger`; `/api/calendar.ics` checks its feed token and only `POST /api/telegram/webhook` checks the Telegram secret instead. Verification checks the RS256 signature against `https://<ACCESS_TEAM_DOMAIN>/cdn-cgi/access/certs`, the `aud` claim against `ACCESS_AUD`, the issuer and the expiry. The user is identified by the verified `email` claim. The `Cf-Access-Authenticated-User-Email` header is never trusted.

- `ADMIN_EMAIL` maps to the owner, user id 1. Every row that existed before per-user separation belongs to that user.
- Any other identity gets its own `users` row on first sign-in. Books, notes, planned loans, dismissals and book requests are scoped to that row. Another user's ids return 404, or `{"success": false}` on delete.
- Readers can manage their KNUE connection and request renewal and sync with an empty `POST /trigger`. A 200 response acknowledges the request. Check the account card for the last sync result. Manual requests never send reminders or failure alerts.
- The daily job processes up to two readers at a time. Each reader shares one KNUE login between renewal and sync. A suspended account requires verified credentials before another login. Overlapping jobs cannot claim the same account.
- Only admins can run `POST /api/books/sync` for their own account or read `/api/cron-runs*`. Daily phase records aggregate outcomes across readers without identifying them. Member refreshes do not write cron diagnostics. The latest-phase endpoint excludes manual runs. If a manual job still holds the owner lease, the scheduled reminder uses the last stored loan snapshot. The legacy `renewal_logs` table remains owner-only. Personal calendar URLs select their own reader.
- Missing `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` or `ADMIN_EMAIL` makes Access-protected API requests fail with 500. A request that bypasses Access, for example through a `workers.dev` URL, gets 401.

### Zero Trust configuration

1. **Team domain.** Zero Trust settings show the team domain, which looks like `<team>.cloudflareaccess.com`. Store it without the scheme.
2. **AUD tag.** Go to **Access → Applications** and open the self-hosted application for `book.kadragon.work`. Copy its **Application Audience (AUD) Tag**. Use the AUD of the host-wide application, not the calendar bypass application.
3. **Who can sign in.** In the same application's Allow policy, include every person who should get an account, by email or email domain. Anyone the policy admits gets an empty account on first visit.
4. **Secrets.** Set the three values:

   ```bash
   bun run --cwd packages/backend cf workers secrets update ACCESS_TEAM_DOMAIN --worker knue-bookflow --type secret_text   # e.g. myteam.cloudflareaccess.com
   bun run --cwd packages/backend cf workers secrets update ACCESS_AUD --worker knue-bookflow --type secret_text
   bun run --cwd packages/backend cf workers secrets update ADMIN_EMAIL --worker knue-bookflow --type secret_text          # the owner's Access login email
   ```

   Use secret bindings to keep the admin email out of source control. Git-integration deploys preserve them.

See [Cloudflare's JWT validation guide](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/).

### Local development identity

`cf dev` has no Access in front of it. Add a local identity to `packages/backend/.dev.vars`:

```bash
ENVIRONMENT=development
DEV_AUTH_EMAIL=you@example.com
ADMIN_EMAIL=you@example.com   # omit to act as a non-admin user
```

The fallback works only when `ENVIRONMENT` is `development` **and** the request host is `localhost`, `127.0.0.1` or `[::1]`. Deployed Workers get `ENVIRONMENT = "production"` from `cloudflare.config.ts`, so the fallback cannot turn on there. Apply migrations to the local D1 first with `bun run db:migrate:local`.

### Rollout of per-user separation (migrations 0016–0020)

These migrations are historical. The `user_id` columns defaulted to 1 so the previous Worker kept working during rollout. When rehearsing this upgrade on an isolated copy, [back up first](#backup-and-recovery) and compare counts in `books`, `notes`, `note_send_stats`, `planned_loans`, `planned_loan_dismissals` and `book_requests` before and after migration. Before adding other users, verify `SELECT COUNT(*) FROM books WHERE user_id <> 1` returns 0. Complete Zero Trust configuration before admitting readers.

Confirm that the admin still sees the original shelf, notes and planned loans. A new reader should have an empty shelf. Check the personal calendar feed privately. **Never roll back to code that ignores `user_id` on a multi-user database.** It exposes every reader's rows to anyone signed in.

## Loan Due Date Calendar

Keep the existing [Access bypass](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/common-policies/#bypass-a-public-endpoint) for the exact path `/api/calendar.ics`. Keep `/api/calendar-feed` behind Access and preserve `redactQueryString: true` in Worker observability. Never paste a subscription URL in logs, tickets or screenshots.

1. In **설정 → 도서관 계정 → 반납 일정 구독**, choose **구독 주소 발급**. Copy the URL before closing the dialog. Anyone with the URL can read the titles and due dates. D1 stores only a SHA-256 digest, so the app cannot show it again.
2. Subscribe privately in your calendar app. In [Google Calendar](https://support.google.com/calendar/answer/37100?hl=en#zippy=%2Cuse-a-link-to-add-a-public-calendar), select **Other calendars → + → From URL**. Clients refresh on their own schedule and may take hours to reflect changes.
3. Compare the subscription with your shelf after a sync. Expect one all-day event per KST due date with the count and titles of outstanding Sejong loans and KNUE loans that cannot renew or have reached the renewal limit. Returned and manual books are excluded. An empty calendar is valid.
4. If the URL is lost or exposed, choose **구독 주소 재발급** and subscribe again, or **주소 폐기** to stop access. Both invalidate the previous personal URL immediately. The feed returns 404 for a missing, invalid or duplicate token. Remove any old copies from the calendar client.

**One-time cleanup after #324.** The owner confirmed the personal subscription and due dates on 2026-12-26. Once the retirement build is live, open **Workers & Pages → knue-bookflow → Settings → Variables and Secrets**, remove only `CALENDAR_FEED_TOKEN` and deploy. Privately verify that the old URL returns 404 and the personal URL returns 200 with the expected due dates.

## Common Failures

### "Module not found: @knue-bookflow/shared"

**Symptom:** Backend or frontend test/build fails to resolve `@knue-bookflow/shared`.
**Cause:** `shared` not built yet, or a stale `dist/`.
**Fix:** `bun run --cwd packages/shared build` (or run the full `bun run build`).

### Pre-commit hook fails on typecheck

**Symptom:** `bun run typecheck` errors block commit.
**Cause:** Real type error or stale `tsbuildinfo`.
**Fix:** Read the error first. If it points to a stale build artifact, `rm -rf packages/*/dist packages/*/tsconfig.tsbuildinfo && bun run typecheck`. **Never** `--no-verify`.

### `cf dev` returns 401 from Pyxis

**Symptom:** Local dev calls fail at the LibraryClient login step.
**Cause:** `.dev.vars` missing or wrong credentials.
**Fix:** Check the connection state and key binding names. A suspended account needs verified re-entry through settings.

### D1 migration fails "table already exists"

**Symptom:** `db:migrate` errors on a fresh remote.
**Cause:** Migration history desynced, or someone applied SQL out-of-band.
**Fix:** Compare [pending migrations and D1 history](#database-d1) to the actual schema before retrying the build. The pinned CLI has no command to mark a migration as applied. Never edit a committed SQL file or blindly modify migration history.

## Sweep Trigger Policy

`tools/sweep.sh` is **manual** for this project — run between features or before a release. It is intentionally not part of session-start sync (too heavy). If sweep cadence becomes a problem, switch to a SessionStart hook with a 7-day staleness guard or a weekly GitHub Actions cron.

```bash
bash tools/sweep.sh         # full sweep
bash tools/sweep.sh --quick # lint scan only
```

## Environment Variables (non-secret)

| Variable      | Default      | Notes                                                                                                                                  |
| ------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `ENVIRONMENT` | `production` | Set in `cloudflare.config.ts` under `worker.env`; `development` (in `.dev.vars`) enables the localhost-only `DEV_AUTH_EMAIL` identity. |

## Trace IDs

Existing source uses `// Trace: SPEC-... / TASK-...` comments. When extending an existing flow, keep its trace; when adding a new flow, mint a new SPEC/TASK identifier and reference it in the design doc.
