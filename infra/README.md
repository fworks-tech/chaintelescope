# infra — AWS baseline (CDK TypeScript)

Dev baseline for the Node API: ECS Fargate + RDS Postgres behind an ALB, with
SNS-paged CloudWatch alarms. Synth-only in CI; deploys are manual.

## Layout

- `bin/app.ts` — app entry, one `Chaintelescope` stack (account/region from
  `CDK_DEFAULT_ACCOUNT`/`CDK_DEFAULT_REGION`, `WEB_ORIGIN` for CORS)
- `lib/network.ts` — 2-AZ VPC, no NAT gateway; public subnets for Fargate,
  isolated subnets for RDS
- `lib/data.ts` — Postgres 16, `db.t4g.micro`, 20 GB gp3, single-AZ, generated
  secret, 1-day backups
- `lib/api.ts` — out-of-stack ECR repo + `ApplicationLoadBalancedFargateService`
  (0.5 vCPU / 1 GB, 1 task, `/healthz` checks), PG\* secrets wiring
- `lib/jobs.ts` — scheduled Python news ingest: EventBridge hourly rule →
  run-to-complete Fargate task (0.25 vCPU / 0.5 GB), out-of-stack ECR repo
  `chaintelescope/news-job`, own log group + SG (RDS opens 5432 to it)
- `lib/observability.ts` — 9 alarms (ALB 5xx, target 5xx, ECS CPU/mem, RDS
  CPU/connections/free storage, news-job failed launch + writer crash) → one SNS topic
- `test/stack.test.ts` — synth assertions (no credentials needed)

## Gates

```bash
pnpm --filter @chaintelescope/infra typecheck
pnpm --filter @chaintelescope/infra lint
pnpm --filter @chaintelescope/infra test
pnpm --filter @chaintelescope/infra build
pnpm --filter @chaintelescope/infra exec cdk synth --strict
```

## First deploy (manual, in order)

1. `cdk bootstrap aws://ACCOUNT/REGION`
2. Create the app secrets (names must match `lib/api.ts`):
   `aws secretsmanager create-secret --name chaintelescope/app-secrets
   --secret-string '{"jwtAccessSecret":"<32+ chars>","argon2Pepper":"<64 hex>"}'`
   (strip `\r` from generated values — a stray carriage return breaks JSON
   parsing at task startup; the ECS error reads `invalid character '\r'`)
3. Pre-create the out-of-stack image repo once, then build and push; the URI
   is deterministic (`ACCOUNT.dkr.ecr.REGION.amazonaws.com/chaintelescope/api`):
   `aws ecr create-repository --repository-name chaintelescope/api`
   `docker build -f apps/api/Dockerfile -t <uri>:latest .`
   `aws ecr get-login-password --region <region> | docker login --username AWS --password-stdin <account>.dkr.ecr.<region>.amazonaws.com`
   `docker push <uri>:latest`
   (The repo lives outside the stack on purpose: the service needs `:latest`
   to exist before its first deploy, which an in-stack repo cannot provide.
   Builder note: the Dockerfile installs `python3/make/g++` for the argon2
   native build — the slim base image has no toolchain.)
3b. Same hand-push for the news job image (`apps/python/Dockerfile`,
   `python -m src.data.news.writer`, runs as non-root `job`):
   `aws ecr create-repository --repository-name chaintelescope/news-job`
   `docker build -f apps/python/Dockerfile -t <uri>:latest .`
   `docker push <uri>:latest`
   (Verify the schedule after deploy: `aws events list-rules
   --query 'Rules[?contains(Name,\`NewsJobSchedule\`)]'` and tail
   `/aws/ecs/news-job` in CloudWatch Logs after the hour.)
   The rule has no retry/DLQ by design (hourly cadence, idempotent rerun):
   redrive a failed run by hand with `aws ecs run-task` using the same task
   definition and subnets (see step 6 for the network flags).
   News sources are rights-gated by `packages/shared/src/news-sources.ts`;
   `NEWS_FEED_URLS` is ignored. Before replacing an older running image, disable
   the `NewsJobSchedule` rule and stop any in-flight task. Push the rebuilt job
   image, deploy the Node API with the matching serving gate, and redeploy every
   Python web runtime that serves `/api/news` or the dashboard. Verify those
   endpoints hide denied sources and that no new denied-source rows appear in
   `news_items`. Only then re-enable the rule.
4. `WEB_ORIGIN=https://<vercel-web-url> cdk deploy --strict` (diff first).
   Production also terminates HTTPS so credential-bearing rewrites never run
   cleartext: request an ACM cert (DNS validation) for
   `api.chaintelescope.flabs.tech`, add the validation CNAME and the
   `api.chaintelescope` CNAME → ALB DNS record in Vercel DNS (`vercel dns add`),
   wait for `ISSUED`, then deploy with
   `API_CERTIFICATE_ARN=arn:aws:acm:... WEB_ORIGIN="https://chaintelescope.flabs.tech,https://<vercel-web-url>"`.
   Unset `API_CERTIFICATE_ARN` keeps the HTTP-only baseline. The matching
   `apps/web/vercel.json` rewrites must point at the HTTPS hostname.
5. Subscribe to alarms: `aws sns subscribe --topic-arn <Alarms ARN>
   --protocol email --notification-endpoint you@example.com`
6. Migrations run as ECS one-off tasks — RDS sits in isolated subnets, so no
   shell reaches it directly (the old "any shell with PG* parts" line only
   works locally). Same task definition, command override, public subnets +
   the service SG so the task can reach RDS on 5432:
   `aws ecs run-task --cluster <clusterArn> --task-definition <taskDefArn>
   --launch-type FARGATE --network-configuration
   "awsvpcConfiguration={subnets=[...],securityGroups=[<serviceSg>],assignPublicIp=ENABLED}"
   --overrides '{"containerOverrides":[{"name":"web","command":["dist/db/migrate-cli.js"]}]}'`
   The container inherits the PG\* env/secrets from the task definition
   (`env-db.ts` composes `DATABASE_URL`; `resolvePgSsl` turns TLS on for
   non-loopback hosts — RDS enforces it).

## GitHub Actions deploy (API)

`.github/workflows/deploy-api.yml` publishes `apps/api` to ECS on manual
dispatch (Actions → Deploy API → Run workflow): OIDC assume →
`docker build`/`push` to ECR (`:<sha>` + `:latest`) → `ecs update-service
--force-new-deployment` → require that exact deployment to reach
`COMPLETED` (a circuit-breaker rollback fails the run) → smoke
`GET /healthz` on
`api.chaintelescope.flabs.tech`. It intentionally does **not** run on push,
run migrations, or `cdk deploy` — infra changes and schema migrations stay
manual (steps 4/6 above). Order matters when the target commit adds a
migration: the migrator ships inside the image, so **publish first, migrate
second, deploy last** — dispatch with `deploy_service=false` (pushes only),
run the step-6 one-off migration task against the new `:latest`, then
dispatch again with `deploy_service=true` to roll the service. Use the
**same full commit SHA** as `ref` in both dispatches (never a moving
branch): the second run rebuilds from its checkout, so a branch that
advanced in between would deploy a newer commit whose migrations never ran.

One-time setup (from a session with admin rights):

1. OIDC provider (skip if `aws iam get-open-id-connect-provider
   --open-id-connect-provider-arn arn:aws:iam::<ACCOUNT>:oidc-provider/token.actions.githubusercontent.com`
   already succeeds; omit `--thumbprint-list` so IAM fetches it):
   `aws iam create-open-id-connect-provider --url https://token.actions.githubusercontent.com --client-id-list sts.amazonaws.com`
2. Role trusted only by this repo's `main`:
   `aws iam create-role --role-name chaintelescope-gha-deploy --assume-role-policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Federated":"arn:aws:iam::<ACCOUNT>:oidc-provider/token.actions.githubusercontent.com"},"Action":"sts:AssumeRoleWithWebIdentity","Condition":{"StringEquals":{"token.actions.githubusercontent.com:aud":"sts.amazonaws.com"},"StringLike":{"token.actions.githubusercontent.com:sub":["repo:fworks-tech/chaintelescope:ref:refs/heads/main","repo:fworks-tech@*:ref:refs/heads/main"]}}}]}'`
   (both `sub` shapes: GitHub now emits `repo:owner@<id>/repo@<id>:ref:…`)
3. Least-privilege policy on that role: ECR push to
   `chaintelescope/api` (`GetAuthorizationToken` on `*`,
   `BatchCheckLayerAvailability`/`BatchGetImage`/`CompleteLayerUpload`/
   `DescribeRepositories`/`GetDownloadUrlForLayer`/`InitiateLayerUpload`/
   `PutImage`/`UploadLayerPart` on the repo ARN); ECS discovery
   `ecs:ListClusters` on `Resource: "*"` and `ecs:ListServices` on `*`
   with Condition `{"StringEquals": {"ecs:cluster": "<cluster ARN>"}}`
   (list actions do not support resource ARNs); `ecs:DescribeServices` and
   `ecs:UpdateService` scoped to the API service ARN.
4. Repo variables (Settings → Secrets and variables → Actions →
   Variables): `AWS_DEPLOY_ROLE_ARN` (role ARN), `ECS_CLUSTER_ARN` and
   `ECS_SERVICE_ARN` (from `aws ecs list-clusters` /
   `aws ecs list-services --cluster <arn>` — the workflow targets exactly
   these and refuses to guess). `AWS_REGION` defaults to `us-east-1`.

Until the role exists the workflow fails at the OIDC step — that is the
expected state, not a broken deploy path.

## EC2 demo migration (single-user cost cut)

`lib/ec2-demo.ts` adds **one** t4g.micro (API image from the same ECR repo,
Caddy for HTTPS, existing RDS) with an Elastic IP, an SSM-managed instance
role (ECR pull + Secrets Manager read), and an OIDC deploy role
(`chaintelescope-gha-deploy-ec2`). No SSH ingress — deploys go through SSM
SendCommand (`.github/workflows/deploy-ec2.yml`, script
`infra/ec2/deploy.sh` runs migrations then `docker compose up`).

Cutover order (each step reversible until the last):

1. `cdk deploy` with this stack — additive only, ECS keeps serving.
2. Set repo variables `AWS_DEPLOY_ROLE_ARN_EC2` + `EC2_INSTANCE_ID` from the
   new stack outputs.
3. Dispatch *Deploy API (EC2 demo)* with `deploy_service=false` to publish
   the image, then once with `true` to boot the compose stack on the
   instance (smoke will still hit the old ALB hostname — expected).
4. **Replace the existing `api.chaintelescope.flabs.tech` CNAME** (which
   points at the ALB) with an A record to the Elastic IP (stack output
   `Ec2DemoElasticIp`) — a CNAME cannot coexist with an A record at the same
   name; Caddy then obtains its certificate. Rollback is the reverse: restore
   the CNAME to the ALB target.
5. Verify `/healthz` + `/api/news` on the hostname, then decommission the
   ECS service (separate change: remove `buildApi`/ALB from the stack and
   dispose ECS-only resources, but **keep the `chaintelescope/api` ECR
   repository** — the EC2 instance pulls its image from there — and keep RDS).

Until step 5 the ECS deployment remains the production path; the EC2
instance is a parallel candidate costing ~US$8/mo while it exists.

Config changes (`WEB_ORIGIN`, hostname, DB endpoint) live in user-data, which
only runs on first boot — the instance is created with
`userDataCausesReplacement: true`, so a `cdk deploy` touching user-data
**replaces** the instance (Elastic IP moves with it). After such a deploy,
refresh the `EC2_INSTANCE_ID` repo variable from the stack output and
re-dispatch the app deploy onto the fresh instance.

## Cost (~$40/mo us-east-1, dev baseline)

The EC2 candidate was deployed additively on 2026-12-15 and runs in parallel
(+~US$8/mo for the t4g.micro + EIP) until the #244 cutover/decommission;
after ECS/ALB removal the target is ~US$23/mo (EC2/EIP ~$8 + RDS ~$13 +
gp3 storage ~$2 + secret ~$0.40, per the breakdown below).

Fargate 0.5/1 GB (~$18) + ALB (~$17 + LCU) + db.t4g.micro single-AZ (~$13) +
20 GB gp3 (~$2) + secret (~$0.40). No NAT gateway (~$32 saved). Single-AZ RDS
has no failover — that is the accepted dev trade-off.

## Production hardening (not this baseline)

- `removalPolicy: RETAIN`, `multiAz: true`, 7-day backups, deletion protection
- `desiredCount` + autoscaling on CPU/memory, min 2 tasks across AZs
- Redis-backed rate limiter + login throttle (per-process today)
- `cdk-nag` (`AwsSolutionsChecks`) + `cdk drift` in CI
- WAF on the ALB, Shield Advanced if DDoS is in scope
- Private subnets + NAT for Fargate once outbound allowlisting matters

## Well-Architected notes

- **Reliability:** health-checked target group, single AZ by default (documented
  above); alarms on 5xx/CPU/memory/connections/storage/news-job-failures page
  SNS; idempotent ingest (`ON CONFLICT DO NOTHING`) makes reruns safe.
- **Security:** RDS secret generated, app secrets by reference (never in the
  template), no `DATABASE_URL` string assembled at synth time, isolated DB
  subnets, least-privilege SG (Fargate → 5432 only), rights-gated news sources.
- **Cost:** smallest Fargate/RDS sizes, gp3, no NAT, 1-day backups.
- **Operations:** one stack, `cdk diff` before every deploy, synth assertions
  pin the baseline shape.
- **Sustainability:** Graviton (`t4g`) for the database; Fargate Fargate-Spot
  is a one-line `capacityProviderStrategies` change when uptime allows.
