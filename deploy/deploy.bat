@echo off
rem One-command production deploy/update for ShareTheFun on Windows
rem (requires Docker Desktop with Compose v2).
rem Single all-in-one container: PostgreSQL + Redis + coturn + Go API server + SPA.
rem Exposed ports: web HTTP port + coturn (3478 tcp/udp, 34500-34520/udp).
rem Usage: deploy\deploy.bat
rem In prebuilt Linux release bundles (no apps\ source, but sharethefun-server +
rem web\ present) it automatically uses deploy\docker-compose.release.yml.

setlocal EnableExtensions

cd /d "%~dp0.."

where docker >nul 2>nul
if errorlevel 1 (
  echo [deploy] Docker not found. Please install Docker Desktop and make sure docker is in PATH.
  exit /b 1
)

if not exist "deploy\.env" (
  copy /Y "deploy\.env.example" "deploy\.env" >nul
  echo [deploy] Created deploy\.env from the example.
  echo [deploy] Edit TURN_EXTERNAL_IP / HTTP_PORT in deploy\.env, then re-run.
  exit /b 1
)

set "COMPOSE_FILES=-f deploy\docker-compose.prod.yml"
if exist "sharethefun-server" if exist "web" if not exist "apps" (
  set "COMPOSE_FILES=%COMPOSE_FILES% -f deploy\docker-compose.release.yml"
  echo [deploy] Detected prebuilt release bundle; using prebuilt server binary and web assets.
)

docker compose %COMPOSE_FILES% --env-file deploy\.env up -d --build
if errorlevel 1 (
  echo [deploy] docker compose up failed.
  exit /b 1
)

docker compose %COMPOSE_FILES% --env-file deploy\.env ps
echo [deploy] Done. Check logs with: docker compose -f deploy\docker-compose.prod.yml logs -f sharethefun

endlocal
