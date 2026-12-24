# ShareTheFun · Together, Anything

[简体中文](README.md) | English

> Watch together, listen together, play together, and chat together with friends, partners, and family in the same room — a self-hosted real-time shared-room platform that runs in the browser.

[![License](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
![Status](https://img.shields.io/badge/status-MVP%20complete-ff7a59.svg)
[![Release](https://img.shields.io/badge/release-v0.0.3-c4b5fd.svg)](https://github.com/muse423-lab/ShareTheFun/releases/tag/v0.0.3)

Project: <https://github.com/muse423-lab/ShareTheFun>

## Quick Start

Goal: get it running locally in under 5 minutes. Requirements: **Go 1.24+** (1.26 used for development), **Node.js 24+**, and **Docker / Docker Compose**.

```bash
# 1. Clone the repository
git clone https://github.com/muse423-lab/ShareTheFun.git
cd ShareTheFun

# 2. Install dependencies and generate frontend types
npm install
npm run gen:ts

# 3. Start PostgreSQL + Redis + coturn
docker compose -f deploy/docker-compose.yml up -d

# 4. Start the backend server (:8080)
cd apps/server && go run ./cmd/server

# 5. In another terminal at the repository root, start the frontend (:5173)
npm run dev:web
```

Expected result:

- The backend terminal reports the server listening on `:8080`;
- The frontend terminal prints the local URL;
- Open <http://localhost:5173> (or `http://<LAN-IP>:5173` from another device), register an account, and create a room.

## Features

- **Accounts & Rooms**: Register/sign in, public/private rooms, 6-character room codes, plaza search, my rooms and history; owner/admin/member permissions, ownership transfer, admin grant/revoke, kick; profile and password settings; Bilibili / NetEase / QQ Music account binding plus MinIO / WebDAV / OpenList cloud storage connections.
- **Invites & Notifications**: Any member can generate a reusable 7-day invite link (copy, QR code, native share); joining a private room through a valid invite link skips the room password. The in-app notification center covers invites, accepted invites, role changes, kicks, ownership transfers, and room dissolution, with an unread badge and real-time updates.
- **Synchronized Playback**: Progress, pause/resume, track switching, and play mode are controlled by the room with automatic drift correction and state restore after reconnect or refresh.
- **Watch Together**: Common video/live formats, Bilibili video/bangumi/live parsing and keyword search, IPTV M3U playlist import (such as iptv-org); room-owner platform privileges are shared with members.
- **Listen Together**: Vinyl + scrolling-lyrics stage; supports audio links, local uploads, cloud storage, NetEase and QQ Music song/playlist parsing and keyword search (expand playlists to pick songs); foreign-language songs display Chinese translated bilingual lyrics; list/single/shuffle modes and batch adding.
- **File Manager**: Separate Watch/Listen folder trees with nested folders, rename/delete, adding while playing, and multi-file uploads; browse, cross-directory search, and pick audio/video/lyrics from bound MinIO / WebDAV / OpenList storage as read-only references; each Listen directory holds at most **500** files/folders with live remaining-capacity feedback while adding.
- **Play Together**: Gomoku, Draw & Guess, Chinese Chess, Go, and Dou Dizhu with synchronized canvas, scoring/rotation, side selection, and full game rules.
- **Voice & Screen Share**: Multi-user voice (muted by default, speaking highlight), screen sharing with automatic quality adjustment.
- **Chat & Files**: Text, emoji, image, voice, and arbitrary file messages; reactions and recall within 2 minutes; files and images transfer peer-to-peer without consuming server storage.
- **UI & Themes**: Responsive desktop/mobile layouts, light theme by default with dark mode, per-room theme colors, and themed game visuals.

### Screenshots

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

For the full feature list (in Chinese), see [`docs/FEATURES.md`](docs/FEATURES.md).

## Installation & Dependencies

### Requirements & versions

| Dependency | Requirement | Purpose |
|---|---|---|
| Go | 1.24+ (1.26 used for development) | Build and run the API server |
| Node.js | 24+ | Frontend build and type generation |
| Docker + Compose v2 | Latest stable | Run PostgreSQL 17, Redis 7, coturn, or the all-in-one deployment |
| PostgreSQL / Redis / coturn | 17 / 7 / latest stable | Provided by `deploy/docker-compose.yml` in development and bundled into the production image |

Current version: **v0.0.3**.

### Install dependencies

```bash
# Frontend dependencies and type generation
npm ci
npm run gen:ts

# Go module dependencies
cd apps/server && go mod download
```

See `apps/server/.env.example` and `deploy/.env.example` for environment variables; local defaults work directly with the services from `deploy/docker-compose.yml`.

### Production deployment (single Docker image)

All service components are packaged in one Docker image. Only the web port and voice relay ports need to be exposed:

```bash
cp deploy/.env.example deploy/.env   # adjust HTTP_PORT, TURN_EXTERNAL_IP, etc.
./deploy/deploy.sh                   # build and start; data persists in the appdata volume at /data
```

Equivalent command on Windows (Docker Desktop):

```bat
copy deploy\.env.example deploy\.env
deploy\deploy.bat
```

Prebuilt bundles are available on [Releases](https://github.com/muse423-lab/ShareTheFun/releases) (`ShareTheFun-v0.0.3-linux-amd64.tar.gz`, `ShareTheFun-v0.0.3-linux-arm64.tar.gz`, `ShareTheFun-v0.0.3-windows-amd64.zip`, `SHA256SUMS`). No Go or Node.js installation is needed — extract a bundle and run its `deploy/deploy.sh` or `deploy/deploy.bat`. See [`docs/DEPLOY.md`](docs/DEPLOY.md) (Chinese) for deployment, HTTPS, backups, and troubleshooting.

## Usage

### Web UI walkthrough

1. **Register and sign in** at <http://localhost:5173>; switch to the Register tab on the auth page.
2. **Create or join a room** from the lobby: choose public/private, member limit, tags, and theme color; join via room code or invite link.
3. **Invite friends** via the Invite button in the room header: copy the link, share the QR code, or use native share. Links stay valid for 7 days and stop working if the inviter leaves the room.
4. **Add media** under Manage → File Manager, selecting Watch or Listen, then Add:
   - Paste a direct/live URL or upload local files;
   - Parse a Bilibili / NetEase / QQ Music link or directly type keywords to search (load more pages, open playlists/seasons, add-and-play one result or batch add selected);
   - Pick a bound MinIO/S3, WebDAV, or OpenList connection in the Cloud tab to browse directories, search across directories, or import folders.
5. **Play and read lyrics**: click Watch / Listen on a file row to start synchronized playback; foreign-language NetEase and QQ Music tracks display original + Chinese translated bilingual lyrics.
6. **Notifications and settings**: the header bell shows invites, role changes, kicks, and room dissolution notifications; open the avatar menu to manage profile, password, account bindings, and cloud storage connections.

## Documentation

- [`docs/FEATURES.md`](docs/FEATURES.md) — Full feature list (Chinese)
- [`docs/ROADMAP.md`](docs/ROADMAP.md) — Roadmap and changelog (Chinese)
- [`docs/DESIGN.md`](docs/DESIGN.md) — Product positioning, scope, and design decisions (Chinese)
- [`docs/PROTOCOL.md`](docs/PROTOCOL.md) — Realtime and activity protocols (Chinese)
- [`docs/DEPLOY.md`](docs/DEPLOY.md) — Production deployment, HTTPS, backups/upgrades, troubleshooting (Chinese)
- [`docs/DEMO.md`](docs/DEMO.md) — 5–8 minute demo/recording script (Chinese)
- [`docs/releases/`](docs/releases/) — Release notes

## License

This project is licensed under the [MIT License](LICENSE).
