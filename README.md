# ChainTelescope

[![CI](https://github.com/fworks-tech/chaintelescope/actions/workflows/ci.yml/badge.svg)](https://github.com/fworks-tech/chaintelescope/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node 20](https://img.shields.io/badge/node-20-brightgreen.svg)](apps/api)
[![Python 3.11](https://img.shields.io/badge/python-3.11-blue.svg)](apps/python)

A focused crypto market-intelligence app: live trend charts, a rights-gated news stream, watchlists, and simulation-only paper trading in virtual USDT — no real orders, no custody, no exchange credentials.

## Live

- Web app: [https://chaintelescope.flabs.tech](https://chaintelescope.flabs.tech/) (Vercel; `/api/*` rewrites to the API, `/auth`, `/paper`, `/scans` and `/newsletter/subscribe` rewrite to the Node API on AWS)
- Vercel preview: [https://hasheyes-web-fworks-apps.vercel.app](https://hasheyes-web-fworks-apps.vercel.app/)
- Legacy Streamlit demo: [https://chain-telescope.streamlit.app](https://chain-telescope.streamlit.app/)

## What it does

- Dashboard with live price-trend charts by asset and time window
- Rights-gated news stream (`GET /api/news`), ingested hourly in AWS from approved sources only (SEC press releases and Federal Register cryptocurrency documents)
- Simulation-only paper trading: authenticated strategy builder with visual indicators and AND/OR rules, signal/DCA/GRID strategy kinds with TP/SL, backtests and a restart-safe live runner in virtual USDT (fees/slippage modelled; never routed to an exchange)
- Auth with short-lived JWT access tokens and rotating refresh cookies; the React client keeps access tokens in memory only
- Content-hash scan uploads, email newsletter subscription, health/readiness probes

## Status

Two stacks live side by side during the migration:

- **Python 3.11 + Streamlit** (`apps/python/`) — the reference implementation and the scheduled news writer. Feature-frozen for the UI; still gets fixes.
- **Node.js 20 + TypeScript + Hapi.js** (`apps/api`) with a **React + Vite** client (`apps/web`) — the target architecture. The API serves auth, scans, newsletter, `GET /api/news`, `GET /api/price-trend`, the paper-trading API (`/paper/...`) and the live paper runner; the web app ships Dashboard, News, Login and the paper-trading surfaces. `GET /api/snapshot` still returns 503 until the remaining parity deps land (#122), and alerts/risk/newsletter screens are placeholders in the web app.

See [ADR-0008](docs/adr/0008-monorepo-target-architecture.md) and [`docs/port-inventory.md`](docs/port-inventory.md) — the honest, module-by-module port scorecard.

## Quick start

Prerequisites: Python 3.11, Node.js 20 + pnpm 12, Git.

```bash
python -m venv .venv && source .venv/bin/activate   # Windows: .\.venv\Scripts\Activate.ps1
pip install -r apps/python/requirements.txt
streamlit run apps/python/app.py                     # http://localhost:8501
```

```bash
pnpm install && pnpm build
node --env-file=apps/api/.env apps/api/dist/main.js # needs Postgres; copy apps/api/.env.example first (dev values only)
curl http://localhost:3000/healthz
```

Full setup, conventions, and environment variables: [`docs/development.md`](docs/development.md), [`docs/configuration.md`](docs/configuration.md).

## Validation

```bash
cd apps/python && python -m unittest discover -s tests -p 'test_*.py'  # 126 tests
python -m ruff check app.py src pages tests && python -m ruff format --check app.py src pages tests
pnpm test   # Node unit suites (builds first); pnpm test:integration needs a DATABASE_URL
```

All gates, in order: [`AGENTS.md`](AGENTS.md). CI runs the same gates on every push and PR.

## Project layout

- `apps/python/` — Streamlit app + FastAPI data layer (working product, feature-frozen)
- `apps/api/` — Hapi.js + TypeScript server (entrypoint `src/main.ts`; plain-SQL migrations in `migrations/`)
- `apps/web/` — React + Vite SPA (Dashboard, News, Login, paper-trading builder/backtest/live pages; Redux Toolkit stores for auth, news and paper)
- `packages/shared/` — runtime-free TypeScript contracts shared by server and client
- `packages/openapi/` — generated OpenAPI spec (never hand-edit; `pnpm api:openapi`)
- `infra/` — AWS CDK (single EC2 instance + Caddy + RDS + alarms; production since the Dec 2026 cutover that decommissioned ECS/ALB; see [`infra/README.md`](infra/README.md))
- `docs/` — architecture, configuration, ADRs, port inventory ([index](docs/README.md))

## Docs

- [`docs/README.md`](docs/README.md) — docs index (start here)
- [`docs/Architecture.md`](docs/Architecture.md) — system structure and runtime flow
- [`docs/configuration.md`](docs/configuration.md) — environment variables and secrets
- [`docs/api-contract.md`](docs/api-contract.md) — HTTP contract and pinned status matrix
- [`infra/README.md`](infra/README.md) — AWS baseline and deploy runbook

## Contributing

See [`CONTRIBUTING.md`](CONTRIBUTING.md): setup, gates, Conventional Commits, and the PR process. Do not commit secrets or API keys.

## License

MIT — see [`LICENSE`](LICENSE).

<!-- fworks-readme-footer v1 -->
## Links

- Repository: https://github.com/fworks-tech/chaintelescope
- Live app: https://chaintelescope.flabs.tech/
- Portfolio: https://fworks.tech
<!-- /fworks-readme-footer v1 -->
