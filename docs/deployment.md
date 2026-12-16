# Deployment

How ChainTelescope runs in production today. The detailed AWS runbook (first
deploy order, GitHub Actions setup, cutover steps) lives in
[`infra/README.md`](../infra/README.md); this page is the map.

## Production topology

| Surface | Where | Notes |
|---------|-------|-------|
| Web (`chaintelescope.flabs.tech`) | Vercel (`apps/web/vercel.json` rewrites) | `/api/*`, `/auth/*`, `/scans*`, `/newsletter/subscribe` rewrite to `https://api.chaintelescope.flabs.tech`; `/paper/*` rewrites there only for API-style requests (see note below); everything else serves the SPA |
| API (production path) | Single t4g.micro + Elastic IP + Caddy (automatic Let's Encrypt HTTPS), same ECR repo | Manual deploy via `.github/workflows/deploy-ec2.yml` (OIDC → SSM SendCommand; image `ec2-<sha>`/`ec2-latest`; on-instance `/healthz` check + public `/healthz` + `/api/news` smokes). Serving since the DNS cutover on 2026-12-16 (#244) |
| Database | RDS Postgres 16 (`db.t4g.micro`, single-AZ) | Backups are the RDS baseline only |
| News ingest | Python job on the same EC2 instance, EventBridge `cron(0 * * * ? *)` hourly → SSM SendCommand | Writes `news_items` from rights-approved sources; disable-rule → push images → deploy → verify → re-enable protocol in `infra/README.md` |
| Legacy Streamlit | `apps/python/` (Streamlit Community Cloud URL in root README) | Feature-frozen reference UI; not the production path |

> `/paper/*` is conditionally rewritten: it reaches the API when the request
> carries `Accept: application/json` **or** an `Origin` header (the two
> `has:` rules in `vercel.json`), and falls through to the SPA otherwise —
> e.g. a plain browser navigation to `/paper/...` gets HTML, not an API
> error. The web client always sets `Accept: application/json`
> (`apps/web/src/api/client.ts`), so its calls match both rules.

## Deploying the API

Single deploy path, publishing to the `chaintelescope/api` ECR repository
under the `ec2-<sha>` / `ec2-latest` tags (the retired ECS workflow owned
`latest` + bare `<sha>`; those tags are no longer updated):

- **EC2 (production):** dispatch *Deploy API (EC2 demo)* from `main`.
  `deploy_service=false` publishes only; `true` also applies via SSM
  SendCommand (pull → materialize `.env` from Secrets Manager → migrations →
  compose up → local `/healthz` check on the instance). For a release with
  a new migration, follow publish-before-migrate (detail in
  `infra/README.md`): publish-only dispatch first, then a full dispatch
  with the **same full SHA** — the deploy script migrates before
  `compose up`, so never apply an image whose migrations have not run.

> Infrastructure changes go through CDK (`infra/`). When re-deploying the
> existing stack, pass the production `WEB_ORIGIN` explicitly (both web
> hosts) — a changed value rewrites user-data and, with
> `userDataCausesReplacement: true`, replaces the instance (same Elastic
> IP; refresh `EC2_INSTANCE_ID` afterwards). The AMI is pinned in
> `lib/ec2-demo.ts` so deploys do not replace the instance on AL2023
> rotation.

## Cutover to EC2 (#244, completed 2026-12-16)

1. Additive `cdk deploy` (done 2026-12-15) and repo variables
   `AWS_DEPLOY_ROLE_ARN_EC2` / `EC2_INSTANCE_ID` from stack outputs.
2. Publish-only dispatch, then a full dispatch (same full SHA).
3. Replaced the `api.chaintelescope.flabs.tech` CNAME (→ ALB) with an A
   record to the EC2 Elastic IP (stack output `Ec2DemoElasticIp`); Caddy
   obtained its certificate (restart the caddy container if it sits in
   ACME backoff from pre-DNS failures).
4. Verified `/healthz` + `/api/news` and an authenticated paper-strategy
   save on the hostname, then decommissioned ECS/ALB (kept RDS and the
   ECR repository; the EIP stayed, the four ECS/ALB alarms went away).
   Rollback is now a stack redeploy, not a DNS flip.

## Local runs

- Python/Streamlit: see root `README.md` quick start.
- Node API: `pnpm install && pnpm build`, then
  `node --env-file=apps/api/.env apps/api/dist/main.js` (needs Postgres;
  copy `apps/api/.env.example` first — dev values only). Nothing loads
  `.env` automatically.
- Web dev: `pnpm --filter @chaintelescope/web dev` (proxies `/api`,
  `/auth`, `/paper` to `localhost:3000`). Set `VITE_NODE_API_BASE_URL` to
  the Vite dev server origin (e.g. `http://localhost:5173`) — it is
  **required** for Node-only calls such as login, which otherwise fail
  with `node_api_not_configured` before ever reaching the proxy.

## Related

- [`infra/README.md`](../infra/README.md) — AWS baseline, deploy runbooks, EC2 cutover detail
- [Architecture.md](Architecture.md) — system structure and runtime flow
- [configuration.md](configuration.md) — environment variables and secrets
- [operations.md](operations.md) — production runbook
- [development.md](development.md) — developer guide and quality gates
