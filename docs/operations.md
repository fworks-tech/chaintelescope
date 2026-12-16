# Operations Runbook

> **Status:** production today is Vercel (web) + a single EC2 instance
> (API, Caddy HTTPS, hourly news writer via SSM) + RDS. ECS/ALB were
> decommissioned in the Dec 2026 cutover (#244). The authoritative
> deploy/verify runbook is [`infra/README.md`](../infra/README.md); the
> Streamlit/Docker sections below describe the legacy local stack only.

Production runbook for ChainTelescope. Covers health checks, monitoring, backups, incident response, and common maintenance tasks.

## Production health (check these first)

```bash
curl -fsS https://api.chaintelescope.flabs.tech/healthz   # {"status":"ok"}
curl -fsS https://chaintelescope.flabs.tech/api/news | head -c 200
curl -s -o /dev/null -w "%{http_code}\n" https://chaintelescope.flabs.tech/   # SPA shell only — see note below
aws ec2 describe-instances --instance-ids <Ec2DemoInstanceId> \
  --region us-east-1 --query 'Reservations[0].Instances[0].State.Name'
aws ssm describe-instance-information --region us-east-1 \
  --filters Key=InstanceIds,Values=<Ec2DemoInstanceId> \
  --query 'InstanceInformationList[0].PingStatus'
aws events describe-rule --name <NewsJobSchedule> --region us-east-1 \
  --query '{state:State,schedule:ScheduleExpression}'
```

Every SSM deploy also self-checks `GET /healthz` on-instance before the
workflow's public smokes run. News-job runs land in the
`/aws/ssm/news-job` CloudWatch log group (SSM command output); the
traceback metric filter there pages the same SNS topic as before.

The web-host check above only proves the Vercel SPA shell loads: the
web rewrite sends unknown paths such as `/readyz` to `/index.html`, so a
200 there is **not** API readiness. API liveness is the `/healthz` check
on the API hostname; there is no separate `/readyz` route.

## Health checks (legacy local Streamlit)

### Application health

The Streamlit app exposes no dedicated health endpoint. Verify health by:

```bash
# Check process is running
docker ps | grep chain-telescope-streamlit

# Check HTTP response (Streamlit returns 200 on its main page)
curl -s -o /dev/null -w "%{http_code}" http://localhost:8501

# Check logs for errors
docker logs chain-telescope-streamlit --tail 50 | grep -i "error\|traceback\|exception"
```

### Data provider health

```bash
# Check mock vs live data source
# Open the dashboard and verify the price chart caption shows the expected source

# Verify approved news sources are resolving
curl -s -o /dev/null -w "%{http_code}" https://www.sec.gov/news/pressreleases.rss
```

### Services checklist

| Service | Check | Frequency |
|---------|-------|-----------|
| Streamlit UI | HTTP 200 on :8501 | Every 30s (Docker healthcheck) |
| News sources | Approved registry endpoint resolves | Daily |
| Market APIs | Price chart shows real data | Daily |
| Newsletter storage | `$NEWSLETTER_DATA_DIR/newsletter_subscriptions.json` (default `data/` relative to the process working directory) writable | Weekly |
| Disk space | `df -h` < 80% | Weekly |

## Monitoring

### Logs

Application logs go to stderr via loguru. View with:

```bash
# Tail live logs
docker logs -f chain-telescope-streamlit

# Filter warnings (provider failures, feed issues)
docker logs chain-telescope-streamlit 2>&1 | grep "WARNING"

# Search for errors in the last hour
docker logs --since 1h chain-telescope-streamlit 2>&1 | grep -i "error\|traceback"
```

Log format:
```
2026-07-01 10:15:23 |  WARNING | src.data.market.service:fetch_price_trend:25 - Provider binance failed for BTC: ...
```

### Uptime monitoring

For production, add a free uptime monitor:

- [UptimeRobot](https://uptimerobot.com/) — free tier checks every 5 minutes
- [Better Uptime](https://betteruptime.com/) — free tier with status page
- Point to `https://chain-telescope.example.com`

## Backups

> Production data lives in RDS Postgres — back it up there, not with the
> procedure below. The baseline is RDS automated backups (1-day retention
> in `infra/lib/data.ts`) plus on-demand snapshots / point-in-time restore
> via the RDS console or CLI (`aws rds create-db-snapshot`,
> `aws rds restore-db-instance-to-point-in-time`); lengthen retention per
> the hardening list in `infra/README.md` before relying on it for real
> recovery. Everything in this section is the **legacy local Streamlit
> procedure** and cannot back up or restore the production database.

### What to back up (legacy local files)

| Path | Contents | Backup strategy |
|------|----------|----------------|
| `$NEWSLETTER_DATA_DIR/newsletter_subscriptions.json` (default `data/` under the process working directory) | User subscriptions | Daily via cron |
| `apps/python/.streamlit/secrets.toml` | Secrets (if using file-based) | Manual, encrypted |
| `.env` | Environment variables | Manual, encrypted |

### Automated backup

```bash
# Daily backup script
#!/bin/bash
BACKUP_DIR=/var/backups/chain-telescope
mkdir -p $BACKUP_DIR
SRC_DIR=${NEWSLETTER_DATA_DIR:-/opt/chain-telescope/apps/python/data}
cp $SRC_DIR/newsletter_subscriptions.json $BACKUP_DIR/subscriptions-$(date +%Y%m%d).json
find $BACKUP_DIR -name "subscriptions-*.json" -mtime +30 -delete
```

Add to crontab:
```cron
0 3 * * * /opt/chain-telescope/scripts/backup.sh
```

## Incident response

### Severity levels

| Severity | Definition | Response time |
|----------|------------|--------------|
| P0 | App down, all users affected | Immediate |
| P1 | Major feature broken | 1 hour |
| P2 | Minor feature broken | 24 hours |
| P3 | Cosmetic or non-urgent | Next release |

### Runbook: P0 — App is down

1. Check server: `ping chain-telescope.example.com`
2. Check Docker: `docker ps` — is the container running?
3. Check logs: `docker logs chain-telescope-streamlit --tail 100`
4. Check resources: `df -h`, `free -m`, `top`
5. Restart: `docker compose restart streamlit`
6. If no recovery: `docker compose down && docker compose up -d --build`
7. If server is unreachable: SSH into host via VPS dashboard and reboot

### Runbook: P1 — Provider failures

Symptom: Price chart shows mock data, news shows fallback headlines

1. Check exchange API status:
   ```bash
   curl -s https://api.binance.com/api/v3/ping
   curl -s https://api.coingecko.com/api/v3/ping
   ```
2. Check the approved news source:
   ```bash
   curl -s -o /dev/null -w "%{http_code}" https://www.sec.gov/news/pressreleases.rss
   ```
3. Check logs for provider errors:
   ```bash
   docker logs chain-telescope-streamlit --since 30m 2>&1 | grep "WARNING.*Provider\|WARNING.*Feed"
   ```
4. If rate-limited, wait 5 minutes — tenacity retry will self-resolve

### Runbook: P2 — Newsletters not sending

1. Verify provider config:
   ```bash
   docker exec chain-telescope-streamlit env | grep NEWSLETTER
   ```
2. Check subscription storage (same env-relative path the app writes):
   ```bash
   cat ${NEWSLETTER_DATA_DIR:-data}/newsletter_subscriptions.json
   ```
3. Trigger dry run:
   ```bash
   # Manual dispatch via the Newsletter page in the dashboard
   ```

## Maintenance

### Updating

```bash
cd /opt/chain-telescope
git pull origin main
docker compose build --no-cache
docker compose up -d
```

### Data migration

If the `DashboardSnapshot` model changes (new fields), the cached snapshot from `@st.cache_data` will invalidate automatically within 30 seconds. No manual migration needed for cache.

For newsletter subscriptions, data is stored as JSON — format changes require a migration script.

### SSL renewal

```bash
# Certbot
sudo certbot renew

# Caddy (automatic)
# No action needed — Caddy renews automatically
```

## Common commands

```bash
# View live logs
docker logs -f chain-telescope-streamlit

# Restart without rebuilding
docker compose restart streamlit

# Full rebuild and restart
docker compose down && docker compose up -d --build

# Enter the container
docker exec -it chain-telescope-streamlit bash

# Check resource usage
docker stats chain-telescope-streamlit

# Run tests inside container
docker exec chain-telescope-streamlit python -m unittest discover -s tests
```

## Related

- [Deployment.md](deployment.md) — setup and deploy instructions
- [Architecture.md](Architecture.md) — system structure
- [configuration.md](configuration.md) — environment variables
