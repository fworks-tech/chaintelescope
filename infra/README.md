# infra — AWS baseline (CDK TypeScript)

Dev baseline for the Node API: a single EC2 instance (Caddy HTTPS) + RDS
Postgres, with SNS-paged CloudWatch alarms. Synth-only in CI; deploys are
manual. (Production ran on ECS Fargate + ALB until the Dec 2026 cutover in
#244 decommissioned it; that history is kept only where noted.)

## Layout

- `bin/app.ts` — app entry, one `Chaintelescope` stack (account/region from
  `CDK_DEFAULT_ACCOUNT`/`CDK_DEFAULT_REGION`, `WEB_ORIGIN` for CORS)
- `lib/network.ts` — 2-AZ VPC, no NAT gateway; public subnets for the EC2
  instance, isolated subnets for RDS
- `lib/data.ts` — Postgres 16, `db.t4g.micro`, 20 GB gp3, single-AZ, generated
  secret, 1-day backups
- `lib/ec2-demo.ts` — the single t4g.micro API host (Caddy + Elastic IP +
  SSM deploy role); AMI pinned to the deployed image so deploys do not
  replace the instance on AL2023 rotation (see the note there)
- `lib/jobs.ts` — scheduled Python news ingest: EventBridge hourly rule →
  SSM SendCommand on the instance (`AWS-RunShellScript` pulls and runs
  `chaintelescope/news-job:latest` with `/opt/ct/.env`), own log group
- `lib/observability.ts` — 6 alarms (RDS CPU/connections/free storage,
  news-job target errors/failed invocation + writer crash) → one SNS topic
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
2. Create the app secrets (names must match `lib/ec2-demo.ts`):
   `aws secretsmanager create-secret --name chaintelescope/app-secrets
   --secret-string '{"jwtAccessSecret":"<32+ chars>","argon2Pepper":"<64 hex>"}'`
   (strip `\r` from generated values — a stray carriage return breaks JSON
   parsing at startup; the API error reads `invalid character '\r'`)
3. Pre-create the out-of-stack image repo once, then build and push; the URI
   is deterministic (`ACCOUNT.dkr.ecr.REGION.amazonaws.com/chaintelescope/api`):
   `aws ecr create-repository --repository-name chaintelescope/api`
   `docker build -f apps/api/Dockerfile -t <uri>:latest .`
   `aws ecr get-login-password --region <region> | docker login --username AWS --password-stdin <account>.dkr.ecr.<region>.amazonaws.com`
   `docker push <uri>:latest`
   (The repo lives outside the stack on purpose: the instance needs the
   image to exist before its first boot, which an in-stack repo cannot provide.
   Builder note: the Dockerfile installs `python3/make/g++` for the argon2
   native build — the slim base image has no toolchain.)
3b. Same hand-push for the news job image (`apps/python/Dockerfile`,
   `python -m src.data.news.writer`, runs as non-root `job`). The image
   must be multi-arch: it runs on the ARM instance (and may still be
   pulled by amd64 tooling):
   `aws ecr create-repository --repository-name chaintelescope/news-job`
   `docker buildx build --platform linux/amd64,linux/arm64 -f apps/python/Dockerfile -t <uri>:latest --push .`
   (Verify the schedule after deploy: `aws events list-rules
   --query 'Rules[?contains(Name,\`NewsJobSchedule\`)]'` and tail
   `/aws/ssm/news-job` in CloudWatch Logs after the hour.)
   The rule has no retry/DLQ by design (hourly cadence, idempotent rerun):
   redrive a failed run by hand with an SSM SendCommand on the instance
   running the same pull + `docker run --env-file /opt/ct/.env` lines as
   `lib/jobs.ts`.
   News sources are rights-gated by `packages/shared/src/news-sources.ts`;
   `NEWS_FEED_URLS` is ignored. Before replacing an older running image, disable
   the `NewsJobSchedule` rule. Push the rebuilt job
   image, deploy the Node API with the matching serving gate, and redeploy every
   Python web runtime that serves `/api/news` or the dashboard. Verify those
   endpoints hide denied sources and that no new denied-source rows appear in
   `news_items`. Only then re-enable the rule.
4. `WEB_ORIGIN=https://<vercel-web-url> cdk deploy --strict` (diff first).
   Production terminates HTTPS at Caddy on the instance (automatic Let's
   Encrypt): point the `api.chaintelescope` A record in Vercel DNS at the
   Elastic IP (`vercel dns add flabs.tech api.chaintelescope A <ip>`; the
   stack output `Ec2DemoElasticIp` has it) and Caddy obtains its
   certificate once DNS resolves there. If it is sitting in ACME
   backoff from pre-DNS failures, `docker compose restart caddy` forces
   an immediate retry. Production deploys must pass both web origins:
   `WEB_ORIGIN="https://chaintelescope.flabs.tech,https://<vercel-web-url>"`
   — an unset/changed value rewrites user-data and replaces the instance
   (see the EC2 section below). The matching
   `apps/web/vercel.json` rewrites must point at the HTTPS hostname.
5. Subscribe to alarms: `aws sns subscribe --topic-arn <Alarms ARN>
   --protocol email --notification-endpoint you@example.com`
6. Migrations run on the instance — RDS sits in isolated subnets, and the
   instance is the only shell with a route to it. `/opt/ct/.env` does not
   exist on a fresh instance (user-data writes only `env.sh`); it is
   materialised by the first EC2 deploy dispatch, which also runs
   migrations before `compose up` — so for a schema change, the dispatch
   in the deploy section above *is* the migration step (publish-only
   first, then the full dispatch with the same SHA). For a manual rerun
   afterwards, via SSM SendCommand on the instance:
   `docker run --rm --env-file /opt/ct/.env <api-image> dist/db/migrate-cli.js`
   (the distroless entrypoint is the node binary, so the script path is
   the argument). The env file carries the PG\* parts materialised by the
   deploy script (`env-db.ts` composes `DATABASE_URL`; `resolvePgSsl`
   turns TLS on for non-loopback hosts — RDS enforces it).

## GitHub Actions deploy (API)

> **Retired.** `.github/workflows/deploy-api.yml` (ECS rollout) was deleted
> with the ECS/ALB stack in #244, along with its hand-created OIDC role
> `chaintelescope-gha-deploy` and the `AWS_DEPLOY_ROLE_ARN` /
> `ECS_CLUSTER_ARN` / `ECS_SERVICE_ARN` repo variables. API deploys now go
> through `.github/workflows/deploy-ec2.yml` — see the next section.

Deploy order still matters when the target commit adds a migration: the
migrator ships inside the image, so **publish first, migrate second,
deploy last** — dispatch with `deploy_service=false` (pushes only), then
dispatch again with `deploy_service=true` using the **same full commit
SHA** as `ref` (never a moving branch): the second run rebuilds from its
checkout, and its SSM deploy script runs migrations against the new image
before `compose up`. The workflow intentionally does **not** run on push
or `cdk deploy` — infra changes stay manual (steps 4/6 above).

## EC2 instance (production since the Dec 2026 cutover)

`lib/ec2-demo.ts` runs **one** t4g.micro (API image from the same ECR repo,
Caddy for HTTPS, existing RDS) with an Elastic IP, an SSM-managed instance
role (ECR pull incl. `chaintelescope/news-job`, Secrets Manager read), and
an OIDC deploy role (`chaintelescope-gha-deploy-ec2`, codified in the
stack). No SSH ingress — deploys go through SSM SendCommand
(`.github/workflows/deploy-ec2.yml`, script `infra/ec2/deploy.sh` runs
migrations then `docker compose up`). The hourly news writer runs on this
instance too (`lib/jobs.ts`, EventBridge → SSM SendCommand).

Cutover history (#244, completed 2026-12-16):

1. `cdk deploy` additive — ECS kept serving. (done 2026-12-15)
2. Repo variables `AWS_DEPLOY_ROLE_ARN_EC2` + `EC2_INSTANCE_ID` set from
   stack outputs. (done)
3. Publish-only dispatch, then a full dispatch (same full SHA) to boot
   the compose stack. (done)
4. Replaced the `api.chaintelescope.flabs.tech` CNAME → ALB with an A
   record to the Elastic IP (`Ec2DemoElasticIp`); Caddy obtained its
   certificate. (done — rollback was the reverse DNS change, until step 5)
5. Verified `/healthz` + `/api/news` + an authenticated paper-strategy
   save on the hostname, then decommissioned ECS/ALB: `buildApi` removed
   from the stack, ECS-only resources disposed, the news job moved to
   SSM-on-instance, `deploy-api.yml` and its hand-created OIDC role
   deleted. The `chaintelescope/api` ECR repository and RDS stay — the
   instance pulls its image from there. (done)

Rollback after step 5 is a stack redeploy, not a DNS flip: ECS/ALB no
longer exist. The AMI pin in `lib/ec2-demo.ts` keeps deploys from
replacing the instance on AL2023 rotation; when it is upgraded, the
instance **is** replaced (new instance ID, same Elastic IP) — refresh
`EC2_INSTANCE_ID` from the outputs and re-dispatch the app deploy.

Config changes (`WEB_ORIGIN`, hostname, DB endpoint) live in user-data, which
only runs on first boot — the instance is created with
`userDataCausesReplacement: true`, so a `cdk deploy` touching user-data
**replaces** the instance (Elastic IP moves with it). After such a deploy,
refresh the `EC2_INSTANCE_ID` repo variable from the stack output and
re-dispatch the app deploy onto the fresh instance.

## Cost (~$23/mo us-east-1, dev baseline)

t4g.micro + Elastic IP (~$8, attached EIP is free) + db.t4g.micro
single-AZ (~$13) + 20 GB gp3 (~$2) + secret (~$0.40). No NAT gateway
(~$32 saved). Single-AZ RDS has no failover — that is the accepted dev
trade-off.

(Historical ECS baseline, for comparison: Fargate 0.5/1 GB (~$18) + ALB
(~$17 + LCU) on top of the same RDS/storage/secret ≈ $40+/mo — the stack
the #244 cutover removed.)

## Production hardening (not this baseline)

- `removalPolicy: RETAIN`, `multiAz: true`, 7-day backups, deletion protection
- Instance/cloudwatch agent metrics + alarms for the EC2 host (CPU/mem)
- Redis-backed rate limiter + login throttle (per-process today)
- `cdk-nag` (`AwsSolutionsChecks`) + `cdk drift` in CI
- WAF in front of the hostname, Shield Advanced if DDoS is in scope
- Private subnets + NAT once outbound allowlisting matters (any move
  must preserve the instance's ECR/RSS egress)

## Well-Architected notes

- **Reliability:** single instance, single AZ by default (documented
  above); alarms on RDS connections/storage/news-job-failures page
  SNS; idempotent ingest (`ON CONFLICT DO NOTHING`) makes reruns safe.
- **Security:** RDS secret generated, app secrets by reference (never in the
  template), no `DATABASE_URL` string assembled at synth time, isolated DB
  subnets, least-privilege SG (instance → 5432 only; 80/443 in, no SSH),
  rights-gated news sources.
- **Cost:** smallest EC2/RDS Graviton sizes, gp3, no NAT, 1-day backups.
- **Operations:** one stack, `cdk diff` before every deploy, synth assertions
  pin the baseline shape.
- **Sustainability:** Graviton (`t4g`) for both compute and database.
