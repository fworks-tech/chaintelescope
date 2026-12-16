# ChainTelescope — Agent Guide

One repo, two stacks (target: three deployable apps — see [ADR-0008](docs/adr/0008-monorepo-target-architecture.md)):

- **Python 3.11 / Streamlit (`apps/python/`)** — the only working product today. Frozen for features, still gets bug fixes.
- **Node.js 20+ / TypeScript monorepo in `apps/` + `packages/`** — the target architecture, mid-migration. Right now it serves auth, scans, newsletter, and `GET /api/price-trend`; `GET /api/snapshot` returns 503 until #122.

Do not describe the Node side as a finished port. `docs/port-inventory.md` is the honest scorecard; regenerate its status column from the code before claiming parity.

## Quick start

```powershell
# Python app (works today; lives in apps/python/)
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r apps/python/requirements.txt
streamlit run apps/python/app.py

# Node API (needs a DATABASE_URL, ARGON2_PEPPER and JWT_ACCESS_SECRET; see apps/api/.env.example)
pnpm install
pnpm build
pnpm --filter @chaintelescope/api start        # -> dist/main.js
```

## Quality gates (run before every PR)

Python (run from `apps/python/`):

1. `ruff check app.py src pages tests`
2. `ruff format --check app.py src pages tests`
3. `python -m py_compile app.py` + `python -c "import importlib; importlib.import_module('app')"`
4. `python -m unittest discover -s tests -p 'test_*.py' -v` (126 tests, ~60 s)

Node:

1. `pnpm build` — must precede tests: `apps/api/test/worker-pool.test.ts` imports `../dist/**` and `@chaintelescope/shared` resolves to its `dist/`
2. `pnpm -r typecheck` (shared, api, web) — needs `packages/shared` built first (`pnpm build:shared`), because types resolve through its `dist/`
3. `pnpm -r lint` (oxlint on `apps/web`; the API has no lint yet)
4. `pnpm test` (= `pnpm build && pnpm -r test`) — unit suites only
5. `pnpm test:integration` — needs `DATABASE_URL`; fails fast without it

CI (`.github/workflows/ci.yml`) jobs: `lint-and-typecheck`, `test-workspaces` (Postgres 16 service container; migrations are round-tripped, then unit and integration suites run), `build`, `python-app`, and `quality-gate` which requires all four.

## Project structure

Node:

- `apps/api` — Hapi.js server (`src/main.ts` entry, `src/server.ts` builder, `src/env.ts` Joi-validated env)
  - `src/hashing/` — `digest`, streaming `scanStream`, `CountingSink`, `ProgressTransform`
  - `src/workers/` — `TaskPool` + `tasks/{parse-feed,match-blocklist}.ts`
  - `src/ingest/` — canonicalise → sha256 → repo `insertIfAbsent` (no caller yet)
  - `src/scans/` — state machine, `runScan`, in-process `ScanDaemon`, cancellation registry; wired into `buildServer` only when a source adapter is supplied
  - `src/auth/` — Argon2id + pepper, login throttle, JWT access tokens (`@hapi/jwt`), opaque refresh tokens with rotation/reuse detection, scheme + `/auth/*` routes
  - `src/errors/` — domain errors (`NotFoundError`, `ConflictError`, ..., stable `code`) built on Boom
  - `src/plugins/` — `validation.ts` (Joi + 422 `failAction`) and `errors.ts` (single error envelope, 500 opacity, 503 when `server.app.degraded`)
  - `src/db/` — `schema.ts` (hand-written `DB` mirroring the migrations), `tx.ts` (`withTx`), `repos/{scans,artifacts,news,snapshots,assets,auth}.ts`, `chunks.ts`, `pool.ts` (Kysely decorated as `server.db`), `migrate.ts`, `analytics.ts` (carrega os `.sql`)
  - `sql/` — as três consultas analíticas (histórico, cobertura, blocklist), lidas em runtime por `db/analytics.ts`
  - `src/routes/` — `health.ts`, `scans.ts` (streamed upload, keyset list, cancel/delete), `news.ts` (`GET /api/news`), `newsletter.ts`, and `market.ts` (`GET /api/price-trend`, `GET /api/snapshot` returns 503 until non-market deps land); `alerts` is not registered until its data source lands
- `apps/web` — Vite + React 19 app: `createBrowserRouter` (`Layout` + `Dashboard` + `News` + `Login` + paper-trading surfaces + `NotFound`; alerts/risk/newsletter are placeholders), typed `api/client.ts` (shared types plus runtime `TIME_WINDOW_DAYS`; `VITE_API_BASE_URL`, default `/api`), Redux Toolkit stores for News, Auth and Paper with typed hooks, dev proxy `/api` → `localhost:3000`, Vercel SPA rewrite
- `packages/openapi/` is generated, never hand-edited: `pnpm api:openapi` builds shared/api and reads `server.table()` + Joi `describe()`. CI's build job regenerates it and fails on `git diff`. `apps/api/test/matrix.integration.test.ts` pins every route's statuses and cross-checks its route list against `server.table()`; add a row with every new route.
- `packages/shared` — contracts: `canonicalize`, `digestsEqual`, `HEALTH_PATH`, the Joi request schemas in `validation.ts`, and the opaque `(created_at, id)` cursor in `cursor.ts`
- `apps/api/bench/` — `main-thread-vs-pool.mjs` (worker-vs-main JSON parse); not wired into CI
- `infra/` — CDK TypeScript (`bin/app.ts`, `lib/{network,data,ec2-demo,jobs,observability}.ts`); `cdk synth --strict` needs no credentials, deploys are manual (see `infra/README.md`)
- `docs/spec/` — canonical specs (`tasks/` retired in ADR-0008)

Python:

- `apps/python/app.py` — Streamlit entrypoint (`st.navigation`), `apps/python/pages/` thin stubs → `apps/python/src/views/` → `apps/python/src/components/`
- `apps/python/src/api.py` — FastAPI, 7 endpoints (Node coverage is partial; see `docs/port-inventory.md`)
- `apps/python/src/data/` — dashboard query, market providers via `ccxt_adapter.py`, news ingestion, alerts, newsletter
- `apps/python/src/data/assets.py` — 100 asset symbols with provider ID mappings
- `apps/python/tests/` — unittest only

## Conventions

- **Commits:** Conventional Commits, lowercase imperative subject.
- **Python:** ruff, line-length 100, rules `E,F,I,UP,B` (ignore `E501`), double quotes; unittest only — no pytest fixtures or decorators.
- **Node:** TypeScript strict + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`, NodeNext ESM (import with `.js` suffix), Vitest in `apps/api/test/*.test.ts` (DB suites: `*.integration.test.ts`), Prettier (`pnpm format`).
- **Docs:** ADRs in `docs/adr/`; anything superseded moves to `docs/adr/archive/` instead of being rewritten. `node scripts/check-docs.mjs` (tested by `node --test scripts/check-docs.test.mjs`, enforced in CI) fails on unresolvable relative links or ADRs/specs missing from `docs/README.md`.

## Config & secrets

- Python UI: Streamlit secrets → env vars → defaults. Real vars read: `MARKET_PROVIDER`, `MARKET_REQUEST_TIMEOUT_SECONDS`, `NEWSLETTER_*`, `CORS_ORIGINS`. News sources come from the rights-gated generated registry, not `NEWS_FEED_URLS`. See `docs/configuration.md`.
- Python news job: reads `DATABASE_URL` or `PGHOST`/`PGPORT`/`PGUSER`/`PGPASSWORD`/`PGDATABASE`; on the EC2 instance it runs hourly via SSM (`lib/jobs.ts`) with the `/opt/ct/.env` materialised by the deploy script from the RDS secret. Sources come from the same rights-gated registry.
- Node: validated once in `apps/api/src/env.ts` (`NODE_ENV`, `HOST`, `PORT`, `DATABASE_URL` or `PGHOST`/`PGPORT`/`PGUSER`/`PGPASSWORD`/`PGDATABASE` parts, `JWT_ACCESS_SECRET`, `JWT_ACCESS_TTL`, `JWT_REFRESH_TTL_DAYS`, `ARGON2_PEPPER`, `SCAN_DAEMON_ENABLED`, `SCAN_POLL_INTERVAL_MS`, `SCAN_CONCURRENCY`, `PAPER_LIVE_ENABLED`, `PAPER_LIVE_POLL_INTERVAL_MS`, `CORS_ORIGINS`, `MARKET_PROVIDER`, `MARKET_REQUEST_TIMEOUT_SECONDS`). Nothing loads `.env` automatically — use `node --env-file`.
- Never commit `.env`, `.streamlit/secrets.toml`, or real peppers/JWT secrets.
- The model is written down: `docs/security/threat-model.md` (assets, boundaries, attacks, OWASP mapping) and `docs/security/secrets.md` (every variable above, rotation, leak impact). Read them before adding a secret or an outbound integration.

## Known gotchas

- `ARGON2_PEPPER` and `JWT_ACCESS_SECRET` are required at boot. The pepper feeds `src/auth/password.ts`; the secret signs 15-minute access tokens. `argon2` needs its install script (`allowBuilds: argon2` in `pnpm-workspace.yaml`) — pnpm blocks it by default and `import "argon2"` then fails at load.
- `LoginThrottle` is in-memory and per process; a second API instance has separate counters. Moving to Redis is a separate chore, noted in `docs/security/passwords.md`.
- Refresh rotation revokes the whole family when an already-rotated token is replayed. Both the stolen and the current token die; the user logs in again. Cookie is `Path=/auth`, so only the auth routes receive it.
- `GET /auth/me` and the `jwt` strategy exist, but there is no admin route yet (`/admin/*` lands in #122). Scope enforcement is proven in `test/auth-session.integration.test.ts` with a test-registered route.
- No migrations are pending: `apps/api/migrations/` holds the v1 schema and `pnpm db:migrate` applies it (runner in `apps/api/src/db/migrate.ts`). DB suites are `apps/api/test/*.integration.test.ts`, excluded from `pnpm test`; `pnpm test:integration` fails fast without `DATABASE_URL` and disables file parallelism because they share one schema.
- The live paper runner (#219, ADR-0014) polls `running` live runs in-process (`PAPER_LIVE_ENABLED`/`PAPER_LIVE_POLL_INTERVAL_MS`): each tick claims the run by lease (`claim_owner`/`claim_expires_at`, migration 0012), appends newly closed candles to the checkpoint history and replays the backtest engine with `evaluateFrom`, reconciling the ledger by deterministic order keys. Provider failure or stale/gapped data pauses the run (`failure_reason` set) without advancing the checkpoint — resume re-fetches the same range; there is no trading client or credential anywhere in the paper stack (guarded by `test/paper-live-safety.test.ts`).
- `apps/api/src/plugins/validation.ts` sets Joi as Hapi's validator and the global `failAction`: a Joi schema error is 422 with `{ path, type }` details only, while unparseable JSON is 400 from Hapi's parser before the schema runs. Auth routes use `RegisterPayloadSchema`/`LoginPayloadSchema`; `CreateScanPayloadSchema` waits for #122.
- Every error leaves through `plugins/errors.ts` as `{ error: { code, message, requestId }, details? }`. Domain errors carry stable codes (`duplicate_email`, `no_token`, `insufficient_scope`, `semantic_validation`, ...); Hapi/framework Boom errors map by status. A non-Boom throw is 500 with a generic message and a `request.log` entry tagged `internal`. 2xx bodies are untouched.
- `server.app.degraded = true` short-circuits every request to 503 `db_pool_saturated` + `Retry-After: 5`; the pool probe that sets it lands in M5-I24.
- `plugins/secure-headers.ts` is registered after `errors.ts` so the five OWASP headers land on the response object the error ext produced. It also handles a Boom response directly if the order ever changes.
- CORS is Hapi's route-level allowlist from `CORS_ORIGINS`; `*` is refused at boot in every environment because the refresh cookie requires credentials. `Access-Control-Allow-Origin` echoes the matched origin and is never `*`.
- Rate limiting is a per-process token bucket (`plugins/rate-limit.ts`): `/scans` 30/min, `/auth/login` 5/min, other `/auth/*` 10/min, keyed by `user:<id>` when authenticated and `ip:<addr>` otherwise. `/healthz` and `/readyz` are exempt; `OPTIONS` preflights never consume a token. A Redis backend swaps in behind the `RateLimiter` interface.
- Schema and TypeScript type are bound by `Joi.object<T, true>` (strict key map), not generated: a missing/extra key or wrong schema kind fails typecheck. There is no `shared:types` codegen step, deliberately (Joi 18 supports `StandardSchemaV1`, and `joi-to-typescript` still peers on Joi 17).
- SQL lives only in `apps/api/src/db/`: services and ingestion take a repository (`NewsRepo`, `ScansRepo`, ...), never a pool. `grep -rn "selectFrom\|insertInto\|\.query(" apps/api/src --include=*.ts | grep -v "src/db/"` must stay empty.
- `apps/api/src/ingest/*` compiles and both `ingestNewsItem` and `ingestSnapshot` are exercised by `test/repos.integration.test.ts`, but no route calls them yet.
- `apps/api/src/scans/*` compiles and has database coverage, but nothing claims a scan in production yet: `buildServer` only registers the daemon when `scanSourceFor` is supplied, and no fetcher exists for `feed`/`snapshot`. Uploads get their digest in the route (#122), not the daemon.
- The analytics SQL lives in `apps/api/sql/` and is read at runtime by `src/db/analytics.ts` (`../../sql/` resolves from both `src/db` and `dist/db`). `apps/api/package.json` whitelists `dist` and `sql` under `files`, which is what makes `pnpm deploy` (and the Docker image) ship the queries — dropping that field breaks analytics in production only.
- `ScanDaemon.start()` runs the boot reconciliation (`UPDATE scans SET status='failed', failure_reason='startup_reconciliation' WHERE status='running'`) before the first tick. It is single-node: starting a second instance marks the first instance's in-flight rows failed.
- The app-level transition table lives in `src/scans/state-machine.ts` and is enforced by `ScansRepo.transition`; the database only enforces the terminal-field CHECKs. `failed -> pending` is a legal edge (retry) even though the #111 sketch omitted it.
- `scans.asset_symbol` has no FK to `assets` on purpose: scans outlive the asset registry, and #114's coverage query is what surfaces orphaned symbols.
- `POST /scans` requires a bearer token and records the subject as `requestor`; `GET`/cancel also require a token, and `DELETE` requires the `admin` scope. It streams `application/octet-stream` into `scanStream`, then persists the scan and artifact; the row goes `pending -> running -> completed` inside the request because a synchronous upload has no daemon to claim it. `scan_artifacts.content_hash` is globally unique, so re-uploading the same bytes reuses the first artifact row (the second scan has no artifact of its own). Newsletter subscription stays public.
- `GET /scans` paginates on the opaque cursor from `packages/shared/src/cursor.ts` (base64url of `{createdAt, id}`); an invalid cursor is 400 `invalid_cursor`, an id that is not a UUID is 404 `scan_not_found` instead of a Postgres 22P02.
- `GET /api/news` serves the scheduled Python ingest from `news_items`; sources are rights-gated by `packages/shared/src/news-sources.ts`. `GET /api/snapshot` returns 503 until non-market deps land in #122 (the market provider chain itself is ported — see `market.ts`). `POST /newsletter/subscribe` uses `newsletter_subscriptions` (0009) so duplicate e-mail is a 409 from the unique index.
- `kysely` is pinned to `^0.28` because 0.29+ declares `engines.node >= 22`; the repo, `.nvmrc` and CI target Node 20. Moving to Node 22 (then kysely 0.29) is a separate chore.
- `ScansRepo.list` paginates on the tuple `(created_at, id)` — a timestamp-only cursor silently drops rows that share an instant.
- `hapi-pino` is registered in `buildServer` (`silent` in tests); it redacts `authorization`, `cookie` and `set-cookie`. `request.log` reaches the destination from there.
- `apps/web` (router + dashboard + News + auth/paper flows) is the production web app; alerts/risk/newsletter screens are still placeholders and the Streamlit UI remains the parity reference for those surfaces.
- Paper trading UI (#227): `/login` (in-memory access token, refresh-cookie bootstrap with dedupe) gates `/paper` (strategy hub), `/paper/strategies/:id/builder` (visual indicators + recursive AND/OR rules validated with the shared `validatePaperStrategyDefinition`, save-version, backtest/live start), `/paper/backtests/:id` and `/paper/live/:id` (metrics, equity chart, assumptions, universe/survivorship disclosure, paginated ledger; live auto-refreshes every 30s while active). Node calls need `VITE_NODE_API_BASE_URL` (dev proxies `/paper` too); there is still no universe endpoint — the builder offers registry Top-10 candidates and the server's captured snapshot rejects ineligible assets at run submit (422 details surface in the UI). Redux: `store/auth` + `store/paper` (401 → refresh → one retry).
- The bench deliberately measures caller-observed lag; its printed conclusion does not match its own numbers (pool p99 is worse than main thread). Fix the methodology before quoting it.
- `.pre-commit-config.yaml` and `.devcontainer/` no longer exist; `scripts/pr-skill.py` remains the PR helper.
