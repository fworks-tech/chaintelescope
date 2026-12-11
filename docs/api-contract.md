# API contract

The canonical description of the HTTP surface is generated, not written by hand:

- `packages/openapi/openapi.json` — OpenAPI 3.0 document produced from the Hapi route table and the Joi schemas in `packages/shared/src/validation.ts`.
- `apps/api/test/matrix.integration.test.ts` — the status matrix: every route × anonymous/user/admin/invalid payload/missing resource/conflict, with the route list cross-checked against `server.table()` so a new route without a row fails the suite.

Regenerate the document with:

```powershell
pnpm api:openapi          # builds shared + api, then writes packages/openapi/openapi.json
pnpm api:openapi:check    # fails if regeneration changes the committed file
```

CI (`build` job) runs the generator after `pnpm -r build` and fails on `git diff`, so the committed document cannot drift from the routes.

## Auth model

| Surface                                                          | Requirement                                                 |
| ---------------------------------------------------------------- | ----------------------------------------------------------- |
| `/healthz`                                                       | public                                                      |
| `/auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout` | public (cookie for refresh/logout)                          |
| `/auth/me`                                                       | `user` or `admin` bearer token                              |
| `/scans`, `/scans/{id}`, `/scans/{id}/cancel`                    | bearer token; `requestor` is the token subject on upload    |
| `DELETE /scans/{id}`                                             | `admin` scope (`403 insufficient_scope` for a `user` token) |
| `/newsletter/subscribe`                                          | public; duplicate e-mail is `409`                           |

## Status matrix

| Route                        | Anonymous | User | Admin | Invalid payload | Missing resource | Conflict |
| ---------------------------- | --------- | ---- | ----- | --------------- | ---------------- | -------- |
| `GET /healthz`               | 200       | —    | —     | —               | —                | —        |
| `POST /auth/register`        | 201       | —    | —     | 422             | —                | 409      |
| `POST /auth/login`           | 200       | —    | —     | 422             | —                | 401      |
| `POST /auth/refresh`         | 401       | 200  | —     | 401             | —                | —        |
| `POST /auth/logout`          | 204       | 204  | —     | —               | —                | —        |
| `GET /auth/me`               | 401       | 200  | 200   | —               | —                | —        |
| `POST /scans`                | 401       | 201  | 201   | 415             | —                | —        |
| `GET /scans`                 | 401       | 200  | 200   | 400 (cursor)    | —                | —        |
| `GET /scans/{id}`            | 401       | 200  | 200   | —               | 404              | —        |
| `POST /scans/{id}/cancel`    | 401       | 202  | —     | —               | 404              | 409      |
| `DELETE /scans/{id}`         | 401       | 403  | 204   | —               | 404              | —        |
| `POST /newsletter/subscribe` | 201       | 201  | —     | 422             | —                | 409      |
| `GET /api/price-trend`       | 200       | 200  | —     | 422             | —                | —        |
| `GET /api/news`              | 200       | 200  | 200   | 422             | —                | —        |
| `GET /api/snapshot`          | 503       | 503  | —     | —               | —                | —        |

`GET /api/news` serves only rights-approved sources (`packages/shared/src/news-sources.ts`). The `watchlist` query filters by title substring / lowercase tag; when nothing matches, it falls back to the latest items from the pool of approved sources — one global `limit` across sources, not items from every source (mirrors the Python `_filter_by_watchlist`), so a non-empty result does not guarantee a watchlist match. An empty table is a valid `200 []`.

Every `429` from the token bucket (`#121`) is outside this matrix; it is covered by `test/rate-limit.integration.test.ts` with a frozen clock. The bucket has four rules: `/scans` 30/min, `/api` 30/min (this also gates `price-trend`/`snapshot`), `/auth/login` 5/min, other `/auth/*` 10/min. Every error body follows `{ error: { code, message, requestId }, details? }` from `#118`.

## Python production snapshot

The Vercel FastAPI deployment currently serves `GET /api/snapshot` using the shared `DashboardSnapshot` shape from `packages/shared/src/api.ts`: top-level fields are `camelCase`, dates are ISO strings, and valid windows are `24H`, `7D`, `30D` and `90D`. An unknown window returns `422`.

This is separate from the Node route above, which still returns `503 snapshot_not_ready` until #122 parity work lands.

## Not registered

- `GET /api/newsletter/subscriptions` — the Python version lists every subscriber e-mail; not exposed.

## Registered but blocked

- `GET /api/snapshot` — registered, but returns `503 snapshot_not_ready` until non-market deps (news/alerts/kpi/risk) land in #122.

These are marked blocked in `docs/port-inventory.md` rather than stubbed.
