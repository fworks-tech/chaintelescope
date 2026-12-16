# Architecture

This document describes how ChainTelescope is structured today. For setup and run instructions, see [README.md](../README.md).

## Overview

The repository holds two stacks during the migration (target: three deployable apps — see [ADR-0008](adr/0008-monorepo-target-architecture.md)):

1. **Python / Streamlit** (working, feature-frozen in `apps/python/`) — entrypoint in [`app.py`](../apps/python/app.py), routed pages under [`pages/`](../apps/python/pages/), UI modules under [`src/`](../apps/python/src/). The browser talks to a Streamlit server that reruns the entry script on interaction. This is the reference implementation and the scheduled news writer; the live URL today is the React web app (stack 2 below).
2. **Node.js / TypeScript monorepo** (target, mid-migration) — Hapi.js API in [`apps/api`](../apps/api), React + Vite client in [`apps/web`](../apps/web), shared contracts in [`packages/shared`](../packages/shared). The API serves auth, scans, newsletter, `GET /api/news`, `GET /api/price-trend`, and the simulation-only paper-trading API + live runner (`GET /api/snapshot` returns 503 until #122); `apps/web` ships Dashboard, News, Login and the paper-trading surfaces (strategy builder, backtest/live detail) with Redux Toolkit stores for auth, news and paper, but alerts/risk/newsletter screens are still placeholders and it is not yet at Streamlit parity. In production the web app is served from Vercel (`vercel.json` rewrites `/api/*`, `/auth`, `/scans`, `/newsletter/subscribe` unconditionally to the Node API hostname, and `/paper` only for API-style requests carrying `Accept: application/json` or an `Origin` header — plain navigations to `/paper/...` fall through to the SPA; see [`deployment.md`](deployment.md)); the scheduled Python news job runs hourly on the same EC2 instance (EventBridge → SSM SendCommand) and writes `news_items`. Production API hosting is a single t4g.micro + Caddy + Elastic IP with SSM deploys since the Dec 2026 cutover that decommissioned ECS/ALB (#244) — see [`deployment.md`](deployment.md).

[`docs/port-inventory.md`](port-inventory.md) records what has actually been ported, file by file. Treat it as the source of truth over any milestone label.

The product direction in [README.md](../README.md) calls for Python data pipelines, alerts, and newsletter automation. Market and feed ingestion modules are wired through a shared dashboard query layer with mock and remote fallbacks.

## Related documentation

- [README.md](README.md) — docs index (start here)
- [CHANGELOG.md](../CHANGELOG.md) — release history
- [adr/0008-monorepo-target-architecture.md](adr/0008-monorepo-target-architecture.md) — multi-app target layout
- [configuration.md](configuration.md) — environment variables and secrets
- [source-inventory-m4.md](source-inventory-m4.md) — M4 source discovery research

## Runtime flow

### Streamlit (local dev)

```mermaid
flowchart LR
  Browser[Browser]
  StreamlitServer[Streamlit server]
  AppPy[app.py]
  Pages[pages]
  QueryLayer[dashboard_query]
  Providers[market_and_news_modules]
  Components[src_components]

  Browser -->|HTTP| StreamlitServer
  StreamlitServer --> AppPy
  AppPy --> Pages
  Pages --> Components
  Components --> QueryLayer
  QueryLayer --> Providers
```

On each run, `apps/python/app.py` configures the page, applies global styles, and delegates to `st.navigation` routes in `apps/python/pages/`. Shared sidebar filters come from [`src/app_shell.py`](../apps/python/src/app_shell.py). Dashboard panels consume a `DashboardSnapshot` from [`src/data/dashboard_query.py`](../apps/python/src/data/dashboard_query.py).

### Node.js API (target stack, in progress)

```mermaid
flowchart LR
  Client[React client apps/web]
  Hapi[Hapi.js apps/api]
  Shared[packages/shared contracts]
  DB[(Postgres)]
  Stream[hash scan pipeline]

  Client -->|HTTP /api| Hapi
  Hapi --> Shared
  Hapi --> Stream
  Hapi --> DB
```

What exists: `buildServer()` composes plugins (`db-pool`, `health`), `env.ts` validates the environment at import time, `hashing/` + `workers/` provide the non-blocking scan path, and the route surface covers health, auth, scans, newsletter, `GET /api/news`, `GET /api/price-trend`, and the `/paper/...` strategy/backtest/live API with its in-process live runner (see `apps/api/test/matrix.integration.test.ts` for the pinned status matrix). The React client calls the API through `api/client.ts` (Node calls use `VITE_NODE_API_BASE_URL`, or the same origin in prod builds behind the `vercel.json` rewrites); its News page uses a typed Redux Toolkit store with normalized entities, serializable errors, request-id guards and abortable lifecycle, and the paper pages use the auth/paper stores (in-memory access token, refresh-cookie bootstrap, one 401-refresh retry). What does not exist yet: `GET /api/snapshot` parity (returns 503 until the remaining #122 deps land), `alerts` routes, and a market-data scheduler. See [ADR-0001](adr/0001-node-ts-refactor.md) for the cutover decision and [ADR-0004](adr/0004-postgres-over-json-files.md) for the persistence direction.

## Module map

| Path | Role |
|------|------|
| [`apps/python/app.py`](../apps/python/app.py) | Streamlit entrypoint and navigation shell |
| [`apps/python/pages/`](../apps/python/pages/) | Routed Dashboard, Alerts, News, Risk, and Newsletter pages |
| [`src/app_shell.py`](../apps/python/src/app_shell.py) | Sidebar filter engine (time window, watchlist, market source, trend filter) |
| [`src/styles.py`](../apps/python/src/styles.py) | Global CSS injection |
| [`src/components/dashboard_header.py`](../apps/python/src/components/dashboard_header.py) | Greeting and UTC snapshot caption |
| [`src/components/kpi_row.py`](../apps/python/src/components/kpi_row.py) | KPI card row |
| [`src/components/price_trend.py`](../apps/python/src/components/price_trend.py) | Price trend chart panel |
| [`src/components/trending_report.py`](../apps/python/src/components/trending_report.py) | Trending report table |
| [`src/components/risk_graph.py`](../apps/python/src/components/risk_graph.py) | Risk bar chart panel |
| [`src/components/feed_panels.py`](../apps/python/src/components/feed_panels.py) | Alerts and news snapshot panels |
| [`src/components/assistant.py`](../apps/python/src/components/assistant.py) | In-app GPT assistant with safe fallbacks |
| [`src/components/newsletter.py`](../apps/python/src/components/newsletter.py) | Newsletter subscription form and saved subscriptions |
| [`src/data/dashboard_query.py`](../apps/python/src/data/dashboard_query.py) | Filter-aware dashboard snapshot assembly |
| [`src/data/mock_market.py`](../apps/python/src/data/mock_market.py) | Mock market series, table, and risk inputs |
| [`src/data/market/`](../apps/python/src/data/market/) | Market provider adapters and fallback orchestration |
| [`src/data/news/`](../apps/python/src/data/news/) | Feed ingestion and normalized feed models |
| [`src/data/alerts/rules.py`](../apps/python/src/data/alerts/rules.py) | MVP threshold rules for alert output |
| [`src/data/newsletter/`](../apps/python/src/data/newsletter/) | Local subscription persistence and stub delivery |
| [`src/validation/email.py`](../apps/python/src/validation/email.py) | Newsletter email validation |
| [`src/logging.py`](../apps/python/src/logging.py) | Structured loguru sink configuration |
| [`src/views/__init__.py`](../apps/python/src/views/__init__.py) | Cached dashboard snapshot wrapper (`@st.cache_data(ttl=30)`) |
| [`apps/python/notebooks/`](../apps/python/notebooks/) | Jupyter notebooks for EDA, strategy backtesting, and report generation |

Import flow: routed pages import view renderers and shared filters. Views call `load_dashboard_snapshot(time_window, watchlist, market_source, trend_filter)` and pass the snapshot into components.

## UI composition

### Sidebar

The sidebar shows branding, a time-window select box, and a watchlist multiselect. Navigation is owned by `st.navigation` in `apps/python/app.py`, not by a decorative radio group.

### Routed pages

- **Dashboard:** header, KPI cards, price trend, trending report, risk graph, alerts/news snapshots, and assistant chat
- **Alerts:** rule-driven alert output and configured rule documentation
- **News:** normalized feed items with safe fallback
- **Risk:** risk graph for the selected window
- **Newsletter:** subscribe form, local persistence, and stub delivery messaging

Styling uses injected CSS for cards and panels; layout uses Streamlit columns.

## Filter-to-data flow

1. Sidebar widgets in `apps/python/src/app_shell.py` return `time_window` and `watchlist`.
2. `load_dashboard_snapshot()` maps the time window to a day count and selects the primary watchlist asset for the price chart.
3. Market adapters in `apps/python/src/data/market/` attempt remote providers, then fall back to mock series in `apps/python/src/data/mock_market.py`.
4. News ingestion in `apps/python/src/data/news/` loads RSS/Atom feeds or fallback items and filters by watchlist tags/titles when possible.
5. Alert rules in `apps/python/src/data/alerts/rules.py` evaluate threshold conditions over the selected price series.
6. Components and the assistant consume the same snapshot so visible panels and fallback chat context stay aligned.

## Data today vs planned

| Area | Today | Planned |
|------|-------|---------|
| Market KPIs | Filter-aware mock values with optional provider-backed price series | Cached live market metrics and broader KPI coverage |
| Price trend | Binance/CoinGecko adapters with mock fallback | Cached OHLCV per watchlist asset and multi-asset overlays |
| Trending report | Watchlist-filtered mock table | Computed rankings and sentiment from pipeline output |
| Risk graph | Window-adjusted mock scores | Derived risk model inputs and history |
| Alerts and news | Rule-driven alerts plus ingested or fallback feed items | Broader rules engine and richer investor/developer signals |
| Assistant | Optional OpenAI-compatible chat over dashboard snapshot context | Tool use and retrieval over ingested datasets |
| Newsletter | Local persistence with stub delivery | Scheduled generation and outbound delivery |
| Sidebar filters | Drive dashboard snapshots and page queries | Additional query dimensions as ingestion matures |

Assistant, market, feed, and newsletter settings are optional. Full variable lists and defaults are in [configuration.md](configuration.md).

When provider values are absent or remote calls fail, the app falls back to mock or cached-safe output instead of hard failure.

M4 source discovery for market, feed, investor, and developer inputs is documented in [`docs/source-inventory-m4.md`](source-inventory-m4.md).

## Dependencies

| Package | Role today | Role planned |
|---------|------------|--------------|
| `streamlit` | UI shell, widgets, layout | Same |
| `pandas` | Trending table and rolling mean on price series | Pipeline transforms and report tables |
| `plotly` | Price trend and risk charts | Same |
| `requests` | Assistant and market provider HTTP calls | HTTP market and news sources |
| `httpx` + `xml.etree.ElementTree` | RSS/Atom ingestion with fallback | Expanded feed ingestion |
| `ipywidgets` | Jupyter notebook widgets for exploration | Same |
| `loguru` | Structured logging across all data modules | Same |
| `tenacity` | Retry with exponential backoff on exchange API calls | Same |
| `pydantic` | Market and feed models | Validated config and API models |
| `python-dotenv` | Local provider and newsletter configuration | Local and deployment secrets |

CI and local setup install the full [`requirements.txt`](../apps/python/requirements.txt) for the Python app; the Node workspaces install through `pnpm` (see [README.md](../README.md)).

## Repository boundaries

| Path | Role |
|------|------|
| [`apps/python/app.py`](../apps/python/app.py) | Streamlit UI entrypoint (working product today) |
| [`apps/python/pages/`](../apps/python/pages/) | Streamlit routed pages |
| [`apps/python/src/`](../apps/python/src/) | Python: FastAPI API, data layer, validation, logging |
| [`apps/api/`](../apps/api/) | Hapi.js + TypeScript API (auth, scans, newsletter, `GET /api/price-trend`) |
| [`apps/web/`](../apps/web/) | React + Vite SPA shell (router + typed API client + `vercel.json`) |
| [`packages/shared/`](../packages/shared/) | TypeScript contracts shared by API and client |
| [`packages/openapi/`](../packages/openapi/) | Generated OpenAPI spec (never hand-edit) |
| [`apps/api/bench/`](../apps/api/bench/) | Benchmark scripts (worker threads vs main thread) |
| [`apps/api/migrations/`](../apps/api/migrations/) | Plain-SQL schema + runner |
| [`adr/0008-monorepo-target-architecture.md`](adr/0008-monorepo-target-architecture.md) | Multi-app target layout; Python freeze policy lives here |
| [`../infra/README.md`](../infra/README.md) | AWS baseline (EC2 + RDS + alarms), deploy runbook, WA notes |
| [`apps/python/requirements.txt`](../apps/python/requirements.txt) | Python dependencies |
| [`apps/python/notebooks/`](../apps/python/notebooks/) | Jupyter notebooks for EDA, strategies, and report generation |
| [`docs/`](../docs/) | Architecture, configuration, ADRs, port inventory |

## Snapshot assembly flow

Filters from `apps/python/src/app_shell.py` flow into `load_dashboard_snapshot()` which orchestrates:

1. Market providers in `apps/python/src/data/market/` (Binance → CoinGecko → Coinbase → mock fallback)
2. News ingestion in `apps/python/src/data/news/` (RSS/Atom feeds → fallback items)
3. Alert rules in `apps/python/src/data/alerts/rules.py` (drawdown and momentum thresholds)
4. Newsletter persistence in `apps/python/src/data/newsletter/` (local JSON store + stub delivery)

See `apps/python/src/data/dashboard_query.py` for the `DashboardSnapshot` dataclass with 16 fields.

## Issue mapping

| Issue | Repository surface |
|-------|-------------------|
| [#12](https://github.com/fworks-tech/chain-telescope/issues/12) | `apps/python/app.py`, `apps/python/pages/`, `apps/python/src/views/` |
| [#14](https://github.com/fworks-tech/chain-telescope/issues/14) | `apps/python/src/app_shell.py`, `apps/python/src/data/dashboard_query.py` |
| [#15](https://github.com/fworks-tech/chain-telescope/issues/15) | `apps/python/src/data/market/` |
| [#16](https://github.com/fworks-tech/chain-telescope/issues/16) | `apps/python/src/data/news/` |
| [#17](https://github.com/fworks-tech/chain-telescope/issues/17) | `apps/python/src/data/alerts/rules.py` |
| [#18](https://github.com/fworks-tech/chain-telescope/issues/18) | `apps/python/src/data/newsletter/` |
| [#13](https://github.com/fworks-tech/chain-telescope/issues/13) | `.github/workflows/ci.yml`, `apps/python/tests/test_app_smoke.py` |

## Automation

- **CI** ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)): on push to `main` and on any pull request, runs five jobs:
  - `lint-and-typecheck` — `pnpm -r typecheck` (shared, api, web) and `pnpm -r lint` (oxlint on the web app)
  - `test-workspaces` — `pnpm test` (builds first, then Vitest unit suites), then `pnpm test:integration` against the `postgres:16-alpine` service container (migrations round-tripped up/down/up first)
  - `build` — `pnpm -r build`
  - `python-app` — Ruff lint/format, `py_compile` + import smoke check, and the Python unittest suite
  - `quality-gate` — requires all four
- **Visual regression**: deferred. The planned pilot is Playwright snapshot checks against `streamlit run apps/python/app.py` on localhost for the dashboard and one alternate route, with dynamic KPI and timestamp regions masked. CI does not run browser screenshots today.

## Evolution

Near-term architecture tracked in GitHub milestones (`Refactor M1`–`M6`):

- Create the Postgres schema and ports the scan/ingest path onto it
- Port the FastAPI surface to Hapi.js routes with Joi contracts and Boom errors
- Add OWASP-compliant auth (Argon2id + rotating refresh tokens)
- Grow the React app (Dashboard + News + Login + paper-trading surfaces) into the remaining product surfaces (alerts/risk/newsletter are still placeholders)
- Ship profiling evidence (V8 profiles, event-loop lag, load-test SLOs) alongside the code
- Retire the Streamlit pages once the React client reaches feature parity
