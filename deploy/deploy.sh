#!/usr/bin/env bash
# One-command production deploy/update for ShareTheFun.
# Usage: ./deploy/deploy.sh
# In prebuilt release bundles (no `apps/` source, but `sharethefun-server` +
# `web/` present) it automatically uses the release Dockerfiles.
set -euo pipefail

cd "$(dirname "$0")/.."

if [ ! -f deploy/.env ]; then
  cp deploy/.env.example deploy/.env
  echo "[deploy] Created deploy/.env from the example."
  echo "[deploy] Edit secrets / SITE_ADDRESS / WEB_ORIGIN in deploy/.env, then re-run."
  exit 1
fi

compose=(docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env)
if [ -f sharethefun-server ] && [ -d web ] && [ ! -d apps ]; then
  compose+=(-f deploy/docker-compose.release.yml)
  echo "[deploy] Detected prebuilt release bundle; using prebuilt server binary and web assets."
fi

"${compose[@]}" up -d --build
"${compose[@]}" ps
echo "[deploy] Done. Check logs with: docker compose -f deploy/docker-compose.prod.yml logs -f server"
