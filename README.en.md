# ShareTheFun · Together, Anything

[简体中文](README.md) | English

> Watch together, listen together, play together, and chat together with friends, partners, and family in the same room.

ShareTheFun is a self-hosted multi-user real-time shared-room platform: no matter how far apart you are, it feels like being in the same living room — synchronized movies/live streams, music listening, mini-games, voice chat, screen sharing, and messaging. Deploy everything with one Docker Compose command.

The project started from a simple idea: watching anime, listening to music, playing board games, or just hanging out on voice chat with friends, partners, or family who are far away. So every kind of "doing things together" fits into one room.

Project: <https://github.com/muse423-lab/ShareTheFun>

![License](https://img.shields.io/badge/license-MIT-green.svg)
![Status](https://img.shields.io/badge/status-MVP%20complete-ff7a59.svg)
[![Release](https://img.shields.io/badge/release-v0.0.3-c4b5fd.svg)](https://github.com/muse423-lab/ShareTheFun/releases/tag/v0.0.3)

## Screenshots

| Sign in | Sign up |
|---|---|
| ![Auth page](docs/screenshots/auth.png) | ![Registration](docs/screenshots/register.png) |

| Room lobby | Room management |
|---|---|
| ![Room lobby](docs/screenshots/lobby.png) | ![Room management](docs/screenshots/room-manage.png) |

| Listen together | Add to file manager |
|---|---|
| ![Listen together](docs/screenshots/listen-stage.png) | ![Add to file manager](docs/screenshots/listen-dialog.png) |

| Watch together | Add to file manager |
|---|---|
| ![Watch together](docs/screenshots/watch-stage.png) | ![Add to file manager](docs/screenshots/watch-dialog.png) |

## Core Features

- **Accounts & Rooms**: Register and sign in, public/private rooms, 6-character room codes, plaza search, my rooms and history; owner/admin/member permissions, ownership transfer/management/kick; profiles, Bilibili/NetEase/QQ Music account binding, MinIO/WebDAV/OpenList cloud storage connections, room invite links, an in-app notification center, and the superadmin console.
- **Synchronized Playback**: Watch and Listen playback progress, pause, and track switching are controlled by the room, with automatic drift correction and resume after reconnect.
- **Watch Together**: Supports common video and live stream formats, resolves Bilibili videos/live streams and NetEase songs/playlists, and supports importing IPTV M3U playlists such as iptv-org; platform privileges bound by the room owner are shared in the room.
- **Listen Together**: Vinyl record + scrolling lyrics stage; the active line is enlarged and highlighted, click a lyric line to seek, and drag the progress bar to highlight the matching lyric in real time. Supports audio links/local uploads, NetEase and QQ Music song/playlist resolution, `.lrc` lyric matching, list/single/shuffle playback modes, and batch adding multiple songs.
- **File Manager**: Two independent folder trees for Watch and Listen with nested folders, rename/delete, and adding files while playing; video, audio, and lyric uploads all support multi-select. Listen playlists use the current folder directly — a folder can be played as a whole and updates automatically when files change. Audio, video and lyrics can also be browsed and picked from bound MinIO/S3, WebDAV or OpenList storage as read-only references (up to 200 items per import, no server storage consumed). Each Listen directory holds at most 500 files/folders with live remaining-capacity calculation while adding; in-app keyword search covers Bilibili videos/bangumi/live, NetEase and QQ Music songs/playlists, plus cross-directory cloud storage search. Uploaded files persist without expiry.
- **Play Together**: Gomoku, Draw & Guess, Chinese Chess, Go, and Dou Dizhu; includes synchronized canvas, scoring/rotation, side selection, and full game rules.
- **Voice & Screen Share**: Multi-user voice (muted by default, speaking highlight), screen sharing with automatic quality adjustment.
- **Chat & Files**: Text, emoji, image, voice, and arbitrary file messages; reactions and recall within 2 minutes. Files and images transfer peer-to-peer without consuming server storage.
- **UI & Themes**: Light theme by default with dark mode available; per-room theme colors, desktop and mobile layouts, member management menu, and themed game visuals.

For the full feature list (in Chinese), see [`docs/FEATURES.md`](docs/FEATURES.md).

## Quick Start (Local Development)

**Requirements**: Go 1.24+ (1.26 used for development), Node.js 24+, Docker Desktop (or any Docker + Compose).

```bash
# 0. Clone the repository
git clone https://github.com/muse423-lab/ShareTheFun.git
cd ShareTheFun

# 1. Install dependencies and generate TypeScript types
npm install
npm run gen:ts

# 2. Start PostgreSQL + Redis + coturn
docker compose -f deploy/docker-compose.yml up -d

# 3. Start the Go API (:8080; creates tables and migrates automatically on first start)
cd apps/server && go run ./cmd/server

# 4. In another terminal, start the frontend (0.0.0.0:5173, proxies /api and WebSocket to :8080)
npm run dev:web
```

Open <http://localhost:5173>, or <http://<LAN-IP>:5173> from other devices on the same LAN, then register an account. Common environment variables are documented in `apps/server/.env.example`.

## Production Deployment (Single Docker Image)

All components are packaged into **one** Docker image: database, cache, voice relay, server, and frontend SPA. No extra components or reverse proxy are required to run. Expose only the web port and voice relay ports.

```bash
cp deploy/.env.example deploy/.env   # adjust TURN_EXTERNAL_IP etc. as needed
./deploy/deploy.sh                   # build and start the single container (data persists in the appdata volume at /data)
```

Equivalent command on Windows (Docker Desktop):

```bat
copy deploy\.env.example deploy\.env
deploy\deploy.bat
```

On first start, required secrets are generated automatically and persisted; `SUPERADMIN_PASSWORD` is still configured manually in `.env` — leave it empty to skip creating/promoting a superadmin. For plain HTTP, visit `http://<host-address>/`; for HTTPS, put Nginx/Cloudflare or another reverse proxy in front and forward WebSocket Upgrade. See [`docs/DEPLOY.md`](docs/DEPLOY.md) for data volumes, backups/upgrades, voice relay, and troubleshooting.

### Deploy with Prebuilt Release Bundles (No Source Build)

Download the bundle for your platform from [Releases](https://github.com/muse423-lab/ShareTheFun/releases) and extract it (Linux amd64 shown):

```bash
tar -xzf ShareTheFun-v0.0.3-linux-amd64.tar.gz
cd ShareTheFun-v0.0.3-linux-amd64
cp deploy/.env.example deploy/.env
sudo bash ./deploy/deploy.sh         # build and start directly from the prebuilt bundle
```

Release bundles already include the prebuilt server binary, built frontend assets, and deploy scripts — no Go or Node.js installation is needed. The Windows bundle contains `sharethefun-server.exe`, `web/`, and `deploy/` (including `deploy.bat`); you can run the server directly on Windows and serve the frontend with any static server.

## Documentation

- [`docs/FEATURES.md`](docs/FEATURES.md) — Full feature list (Chinese)
- [`docs/ROADMAP.md`](docs/ROADMAP.md) — Roadmap, changelog, and future directions (Chinese)
- [`docs/DESIGN.md`](docs/DESIGN.md) — Product positioning, scope, and design decisions (Chinese)
- [`docs/PROTOCOL.md`](docs/PROTOCOL.md) — Realtime and activity protocols (Chinese)
- [`docs/DEPLOY.md`](docs/DEPLOY.md) — Production deployment, HTTPS, backups/upgrades, and troubleshooting (Chinese)
- [`docs/DEMO.md`](docs/DEMO.md) — 5–8 minute demo/recording script (Chinese)

## Version

Current version: **v0.0.3**. Prebuilt bundles are available on [Releases](https://github.com/muse423-lab/ShareTheFun/releases):

- `ShareTheFun-v0.0.3-linux-amd64.tar.gz` / `ShareTheFun-v0.0.3-linux-arm64.tar.gz`
- `ShareTheFun-v0.0.3-windows-amd64.zip`
- `SHA256SUMS` checksum file

Each bundle contains the server binary, built frontend assets, and deploy scripts. GitHub also provides source archives (Source code zip / tar.gz).

## License

[MIT](LICENSE)
