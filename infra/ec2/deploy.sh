#!/usr/bin/env bash
# Runs ON the EC2 demo instance via SSM SendCommand (see deploy-ec2.yml).
# Expects: IMAGE_TAG env (set by the workflow), /opt/ct/env.sh (user-data),
# docker + awscli installed by user-data.
set -euo pipefail
# .env holds DB password + JWT secret + pepper: restrict from creation
# (the Python child below inherits this umask).
umask 077
cd /opt/ct
# shellcheck disable=SC1091
set -a
source ./env.sh
set +a

REGION="${AWS_REGION:?AWS_REGION required (written by user-data env.sh)}"
IMAGE_TAG="${IMAGE_TAG:?IMAGE_TAG required}"
IMAGE="${ECR_REPO}:${IMAGE_TAG}"

echo "==> ECR login"
aws ecr get-login-password --region "$REGION" \
  | docker login --username AWS --password-stdin "${ECR_REPO%%/*}" >/dev/null

echo "==> Pull ${IMAGE}"
docker pull "$IMAGE"

echo "==> Materialize .env from Secrets Manager"
python3 - <<'PY'
import json, subprocess, pathlib
def secret(arn):
    out = subprocess.run(
        ["aws", "secretsmanager", "get-secret-value", "--secret-id", arn,
         "--query", "SecretString", "--output", "text"],
        capture_output=True, text=True, check=True)
    return json.loads(out.stdout)
app = secret(__import__("os").environ["APP_SECRETS_ARN"])
db = secret(__import__("os").environ["DB_SECRETS_ARN"])
env = pathlib.Path("/opt/ct/env.sh").read_text()
static = {}
for line in env.splitlines():
    line = line.removeprefix("export ").strip()
    if "=" in line and not line.startswith("#"):
        k, v = line.split("=", 1)
        static[k] = v
lines = [
    f"NODE_ENV=production", "HOST=0.0.0.0", "PORT=3000",
    f"PGHOST={static['PGHOST']}", f"PGPORT={static['PGPORT']}",
    f"PGDATABASE={static['PGDATABASE']}", f"PGUSER={db['username']}",
    f"PGPASSWORD={db['password']}", f"CORS_ORIGINS={static['CORS_ORIGINS']}",
    f"JWT_ACCESS_SECRET={app['jwtAccessSecret']}",
    f"ARGON2_PEPPER={app['argon2Pepper']}",
    f"ECR_REPO={static['ECR_REPO']}",
]
pathlib.Path("/opt/ct/.env").write_text("\n".join(lines) + "\n")
PY
chmod 600 .env

echo "==> Migrations (idempotent)"
# The distroless image ENTRYPOINT is /nodejs/bin/node (not on PATH); passing
# the script as an argument replaces CMD and reuses that entrypoint.
docker run --rm --env-file .env "$IMAGE" dist/db/migrate-cli.js

echo "==> Pull Caddy (compose runs --pull never below)"
docker pull caddy:2-alpine

echo "==> Compose up (image tag ${IMAGE_TAG})"
IMAGE_TAG="$IMAGE_TAG" docker compose up -d --pull never

echo "==> Local health check on the instance (pre-DNS)"
# The public hostname still points at the old ALB until cutover, so verify
# the API right here; a failure fails this SSM command (and the workflow run).
for i in $(seq 1 12); do
  if docker compose exec -T api /nodejs/bin/node -e \
      "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" \
      >/dev/null 2>&1; then
    echo "local /healthz OK"
    break
  fi
  if [ "$i" = "12" ]; then
    echo "local /healthz falhou após o compose up" >&2
    docker compose logs --tail=50 api >&2 || true
    exit 1
  fi
  sleep 10
done

echo "==> Done"
