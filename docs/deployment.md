# Deployment

How ChainTelescope runs in production today. The detailed AWS runbook (first
deploy order, GitHub Actions setup, cutover steps) lives in
[`infra/README.md`](../infra/README.md); this page is the map.

## Production topology

| Surface | Where | Notes |
|---------|-------|-------|
| Web (`chaintelescope.flabs.tech`) | Vercel (`apps/web/vercel.json` rewrites) | `/api/*`, `/auth/*`, `/scans*`, `/newsletter/subscribe` rewrite to `https://api.chaintelescope.flabs.tech`; `/paper/*` rewrites there only for API-style requests (see note below); everything else serves the SPA |
| API (production path) | ECS Fargate behind an ALB (HTTPS via ACM) | `buildApi` in CDK; manual deploy via `.github/workflows/deploy-api.yml` (OIDC, image `<sha>`+`latest`, PRIMARY rollout poll, `/healthz` + `/api/news` smokes) |
| API (EC2 candidate) | Single t4g.micro + Elastic IP + Caddy, existing RDS | Deployed and receiving SSM app deploys since 2026-12-15 (`deploy-ec2.yml`, `ec2-<sha>` image tags); **not yet serving** — DNS still points at the ALB until the cutover in #244 |
| Database | RDS Postgres 16 (`db.t4g.micro`, single-AZ) | Shared by ECS and EC2 paths; backups are the RDS baseline only |
| News ingest | Python job on ECS, EventBridge `cron(0 * * * ? *)` hourly | Writes `news_items` from rights-approved sources; disable-rule → push images → deploy → verify → re-enable protocol in `infra/README.md` |
| Legacy Streamlit | `apps/python/` (Streamlit Community Cloud URL in root README) | Feature-frozen reference UI; not the production path |

> `/paper/*` is conditionally rewritten: it reaches the API when the request
> carries `Accept: application/json` **or** an `Origin` header (the two
> `has:` rules in `vercel.json`), and falls through to the SPA otherwise —
> e.g. a plain browser navigation to `/paper/...` gets HTML, not an API
> error. The web client always sets `Accept: application/json`
> (`apps/web/src/api/client.ts`), so its calls match both rules.

## Deploying the API

Both paths publish the same ECR repository (`chaintelescope/api`) but under
disjoint tag namespaces — ECS owns `latest` + bare `<sha>`, EC2 owns
`ec2-<sha>` + `ec2-latest` — so a publish-only run on one path can never
change what the other pulls.

- **ECS (current production):** dispatch *Deploy API (ECS)* from `main`.
  The workflow does **not** run migrations — never roll an image whose
  migrations have not run. For a release with a new migration, follow
  publish-before-migrate (detail in `infra/README.md`): dispatch with
  `deploy_service=false` to publish only, run the one-off migration task
  against the new image, then dispatch again with `deploy_service=true`
  using the **same full SHA** to roll the service. A failed PRIMARY
  rollout fails the run.
- **EC2 (candidate):** dispatch *Deploy API (EC2 demo)* from `main`.
  `deploy_service=false` publishes only; `true` also applies via SSM
  SendCommand (pull → materialize `.env` from Secrets Manager → migrations →
  compose up → local `/healthz` check on the instance).

> Infrastructure changes go through CDK (`infra/`). When re-deploying the
> existing stack, pass the production `WEB_ORIGIN` and
> `API_CERTIFICATE_ARN` explicitly — see the warning in `infra/README.md`;
> an unset certificate downgrades the ALB HTTPS listener to HTTP.

## Cutover to EC2 (#244)

1. Additive `cdk deploy` (done 2026-12-15) and repo variables
   `AWS_DEPLOY_ROLE_ARN_EC2` / `EC2_INSTANCE_ID` from stack outputs.
2. Publish-only dispatch, then a full dispatch (same full SHA).
3. Replace the `api.chaintelescope.flabs.tech` CNAME (→ ALB) with an A
   record to the EC2 Elastic IP (stack output `Ec2DemoElasticIp`); Caddy
   then obtains its certificate. Rollback is the reverse DNS change.
4. Verify `/healthz` + `/api/news` and an authenticated paper-strategy save
   on the hostname, then decommission ECS/ALB as a separate change
   (keep RDS and the ECR repository; the EIP and alarms follow the stack).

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
