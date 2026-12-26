# Architecture

## Stack

| Layer       | Technology                                                                 |
| ----------- | -------------------------------------------------------------------------- |
| Language    | TypeScript 5.7 (strict, project references)                                |
| Runtime     | Cloudflare Workers (compat date `2024-11-01`)                              |
| Database    | Cloudflare D1 (binding `DB`)                                               |
| Frontend    | React 19 + MUI 7 + Vite 7, served by the Worker via `ASSETS`               |
| Build       | Bun 1.2.20 workspaces, pinned `cf` CLI with Wrangler bundler               |
| Lint/Format | Biome 2.4                                                                  |
| Test        | Vitest 4 (`--configLoader runner`)                                         |
| CI          | GitHub Actions (`.github/workflows/ci.yml`)                                |
| Pre-commit  | simple-git-hooks → `bunx lint-staged && bun run typecheck && bun run test` |

## Source Layout

```
packages/
  backend/
    migrations/                 # Numbered .sql files; append-only
    src/
      index.ts                  # Worker entry — fetch + scheduled + queue dispatch
      handlers/                 # HTTP / Telegram handlers
      services/                 # API clients + D1 repositories + business orchestration
      types/                    # env.ts, library.ts, kakao.ts, renewal.ts, database.ts
      utils/                    # date, pagination, response, branch-volumes
    cloudflare.config.ts        # bindings, route, cron, placement, observability
    wrangler.config.ts          # bundler assets directory
  frontend/
    src/
      pages/                    # route-level views
      components/               # presentational + container
      hooks/                    # React Query + UI hooks
      api.ts                    # fetch layer to /api/*
    vite.config.mts
  shared/
    src/index.ts                # cross-package types and enums (e.g. ReadStatus)
```

## Layer Rules

### Backend dependency direction

```
handlers/ → services/ → repositories (services/*-repository.ts) → DB binding
                     ↘ external clients (library-client, kakao-client) → fetch
utils/ and types/ are leaf — they import nothing from handlers/services.
```

- Handlers orchestrate request → validation (Zod) → service call → response shaping.
- Services own the business rules (renewal eligibility, broadcast composition).
- Repositories are the **only** modules that may touch `env.DB`.
- User-owned data is scoped by `user_id`: every repository method on books, notes (through books), note send stats, planned loans, dismissals and book requests takes `userId`. Handlers get it from the verified Cloudflare Access identity (`services/access-auth.ts`); renewal and sync use the same reader ID for credentials, the job lease and every write. Every KNUE job requires a saved connection, including the owner’s jobs. Personal calendar URLs resolve a token digest to one reader in `calendar_feeds`.
- External clients (`library-client`, `kakao-client`) wrap `fetch` and never touch D1.

### Cross-package boundaries

- `shared` exports types only — no runtime code that imports backend or frontend internals.
- `frontend` consumes `shared` for response shapes; never imports `backend/src/**`.
- `backend` consumes `shared` for shared enums (`ReadStatus`, payload shapes).

## Data Access

All D1 work goes through repository factories returning typed query helpers:

```
services/book-repository.ts                  # books table
services/note-repository.ts                  # notes + send stats
services/planned-loan-repository.ts          # planned_loans + dismissals
services/telegram-message-repository.ts      # broadcast audit
services/planned-loan-dismissal-repository.ts
services/book-request-repository.ts          # book_requests
services/user-repository.ts                  # users (Cloudflare Access identities)
```

Each file exports a `create*Repository(db: D1Database)` factory. Handlers receive `env.DB`, build the repo, then call typed methods. **No raw `env.DB.prepare(...)` outside this layer.**

Migrations live in `packages/backend/migrations/NNNN_description.sql`. Run `bun run db:migrate:local` for development. On `main`, Workers Builds applies pending production migrations with `npm run db:migrate` before deploying the Worker.

## Scheduled & External Surfaces

| Surface                                                                                | Entry                       | Notes                                                   |
| -------------------------------------------------------------------------------------- | --------------------------- | ------------------------------------------------------- |
| Cron `0 3 * * *` UTC (12:00 KST)                                                       | `scheduled()` in `index.ts` | Runs renewal → sync → due-soon alert in `ctx.waitUntil` |
| `GET /api/books`, `/api/notes`, `/api/planned-loans`, `/api/search`, `/api/isbn/:isbn` | `fetch()` in `index.ts`     | All JSON; pagination via `utils/pagination.ts`          |
| `POST /trigger`                                                                        | `index.ts`                  | Personal renewal → sync for the verified reader         |
| Static assets                                                                          | `ASSETS`                    | Frontend dist served from Worker                        |

## Key Abstractions

1. **Repository factory** — `createXRepository(db)` returns a typed object; handlers never see `D1Database` directly.
2. **External client factory** — `createLibraryClient(env)`, `createKakaoClient(apiKey)`; both encapsulate auth, retries, and parsing.
3. **`ctx.waitUntil` pipeline** — Scheduled work returns fast; durable work runs after response. Renewal and broadcast both use this.
4. **`ReadStatus` tri-state** — `0` unread, `1` finished, `2` abandoned. Shared between backend and frontend through `@knue-bookflow/shared`.
5. **Book source** — `books.source` is `library` (synced from the library account) or `manual` (registered from an external book search via `POST /api/books/manual`, `charge_id = manual:<uuid>`). Manual books have no library due date: due-date consumers (Telegram due-soon, calendar feed, return-sync ISBN + charge date fallback) read `library` rows only, finishing or abandoning a manual book sets its `discharge_date`, and a partial unique index (migration 0022) allows one on-loan manual copy per user and ISBN.
6. **Zod schemas at handler boundary** — Input parsing and validation happens before any service call. Schemas colocated with handlers.

## Observability

`cloudflare.config.ts` redacts query strings and enables logs (1.0 sample) and traces (0.1 sample). Use `console.log` / `console.warn` with structured prefixes (`[BookFlow]`, `[Renewal]`, etc.).
