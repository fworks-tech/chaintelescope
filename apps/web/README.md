# @chaintelescope/web

React 19 + Vite shell for the ChainTelescope UI, replacing the Streamlit views
page by page. Stack decision and styling rules live in
[ADR-0009](../../docs/adr/0009-mui-tailwind-ui-stack.md).

## Run

From the repository root:

```bash
pnpm install
pnpm build:shared          # packages/shared must be built before the app typechecks
pnpm --filter @chaintelescope/web dev
```

`/api` is proxied to `http://localhost:3000` in dev (see `vite.config.ts`); set
`VITE_API_BASE_URL` to point at another origin. Same-origin `/api` is the
default; in prod the Vercel rewrite sends `/api/*` to the API origin
(`vercel.json`) — so dev, default and prod can hit three different backends.
When verifying, confirm which backend served the response. Note: every Vercel
preview rewrites to the same prod API — fine for reads, think twice once a
preview can write (newsletter subscribe is public).
Node routes (`/scans`, `/auth/*`, `/newsletter/subscribe`, `/paper/*`) use
`VITE_NODE_API_BASE_URL` with no same-origin fallback; dev proxies them to
`http://localhost:3000`. Paper trading (#227) needs that variable pointing at
the API origin (or the dev proxy) plus a signed-in session — the access token
lives in memory and the refresh cookie re-mints it on load/401.

## Structure

| Path                                              | Role                                                                                                                                                                                                                                   |
| :------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/theme.ts`                                    | MUI theme: Streamlit tokens, typography scale, component defaults                                                                                                                                                                      |
| `src/index.css`                                   | Tailwind v4 layers (no preflight) + CSS tokens and global rules                                                                                                                                                                        |
| `src/components/Layout.tsx`                       | App shell: sticky header, primary nav, sign-in/out area, page container                                                                                                                                                                |
| `src/components/ProtectedRoute.tsx`               | Bootstrap-aware gate for authenticated surfaces; redirects to `/login?returnTo=…`                                                                                                                                                      |
| `src/components/IndicatorEditor.tsx`              | Visual indicator list (type + spec params from `PAPER_INDICATOR_SPECS`)                                                                                                                                                                |
| `src/components/OperandEditor.tsx`                | One rule operand: price field, indicator output, or constant                                                                                                                                                                           |
| `src/components/RuleGroupEditor.tsx`              | Recursive AND/OR rule groups with per-kind accessible numbering, depth-capped by the shared limits                                                                                                                                     |
| `src/components/PaperPanels.tsx`                  | Paper-only banner, universe/survivorship disclosure, run assumptions, metric tiles, orders/fills tables                                                                                                                                |
| `src/components/EquityChart.tsx`                  | Lazy equity/cash chart (recharts stays out of the initial chunk)                                                                                                                                                                       |
| `src/pages/Login.tsx`                             | Sign-in/register form against the Node auth API; same-origin return targets only                                                                                                                                                       |
| `src/pages/Paper.tsx`                             | Paper hub: create/enable/delete strategies, recent backtests and live simulations                                                                                                                                                      |
| `src/pages/StrategyBuilder.tsx`                   | Visual definition editor (shared validator errors inline), save-version, backtest and live start forms                                                                                                                                 |
| `src/pages/BacktestDetail.tsx`                    | Backtest report: metrics, equity, gaps/stale, assumptions, universe, paginated ledger                                                                                                                                                  |
| `src/pages/LiveDetail.tsx`                        | Live simulation: virtual cash/holdings, last market data, pause/resume/stop, failure explanations, ledger                                                                                                                              |
| `src/lib/paper.ts`                                | Paper formatting/labels, Top-10 candidates, indicator defaults, default definition                                                                                                                                                     |
| `src/components/PageHeader.tsx`                   | Title + caption + actions, shared by every screen                                                                                                                                                                                      |
| `src/components/StatTile.tsx`                     | One KPI figure (label / value / delta)                                                                                                                                                                                                 |
| `src/pages/`                                      | One file per route; stubs use `Placeholder`                                                                                                                                                                                            |
| `src/api/client.ts`                               | Typed fetch wrapper over `GET /api/*` plus Node calls (`/scans`, `/auth/*`, `/newsletter/subscribe`, `/paper/*`); parses Boom errors (incl. 422 `details`) into `HttpApiError`, and `toApiError` returns serializable rejection values |
| `src/store/index.ts`                              | Typed Redux Toolkit store (`RootState` / `AppDispatch`)                                                                                                                                                                                |
| `src/store/StoreProvider.tsx`                     | Single approved React-Redux `Provider` boundary                                                                                                                                                                                        |
| `src/store/hooks.ts`                              | Only approved `useAppDispatch` / `useAppSelector` hooks                                                                                                                                                                                |
| `src/store/news/newsSlice.ts`                     | Normalized News entities + abortable `fetchNews` lifecycle                                                                                                                                                                             |
| `src/store/scans/scansSlice.ts`                   | Normalized Scan entities + `fetchScans`/`fetchScan`/`cancelScan`/`createScan` thunks with bearer token, stale-response guards and abortable lifecycle                                                                                  |
| `src/store/uploadProgress/uploadProgressSlice.ts` | Upload fraction for the active `createScan` request id; stale progress ignored, abort resets without error                                                                                                                             |
| `src/store/auth/authSlice.ts`                     | In-memory access token + user; login/register/refresh/logout thunks; bootstrap dedupe so the refresh cookie rotates once                                                                                                               |
| `src/store/paper/paperSlice.ts`                   | Normalized strategies/backtests/live runs, versions per strategy, cursor-paged ledger buckets; 401 → refresh → one retry inside the thunk helper                                                                                       |

## Styling rules

- Component styling through MUI `sx`; layout and spacing through Tailwind
  utilities. No new raw CSS except tokens.
- `Typography`'s `color` prop only accepts `textSecondary`-style keys in MUI v9;
  a dotted path like `color="text.secondary"` silently does nothing. Use
  `sx={{ color: "text.secondary" }}`.
- Semantic colors: `success.dark` / `error.dark` for text, `success.main` /
  `error.main` for fills and chart strokes — `#12b76a` on white is 2.4:1.
- Direction is never color-only: deltas carry an arrow glyph and a sign.

## Gates

```bash
pnpm --filter @chaintelescope/web typecheck
pnpm --filter @chaintelescope/web lint
pnpm --filter @chaintelescope/web test
pnpm --filter @chaintelescope/web build
```
