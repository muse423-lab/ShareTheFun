#!/usr/bin/env bash
# One-command production deploy/update for ShareTheFun.
# Usage: ./deploy/deploy.sh
set -euo pipefail

cd "$(dirname "$0")/.."

if [ ! -f deploy/.env ]; then
  cp deploy/.env.example deploy/.env
  echo "[deploy] Created deploy/.env from the example."
  echo "[deploy] Edit secrets / SITE_ADDRESS / WEB_ORIGIN in deploy/.env, then re-run."
  exit 1
fi

docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env up -d --build
docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env ps
echo "[deploy] Done. Check logs with: docker compose -f deploy/docker-compose.prod.yml logs -f server"
