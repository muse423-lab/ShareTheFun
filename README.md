# ShareTheFun · 一起玩

> 和友人、爱人、家人，在同一个房间里「一起看」、「一起听」、「一起玩」、「一起聊」。

ShareTheFun 是一个可自托管的多人实时共享房间平台：无论相隔多远，都能像待在同一间客厅里一样，同步看电影/直播、听歌、玩小游戏，开语音、共享屏幕、聊天。后端 Go + 前端 React，单一 OpenAPI 契约，支持 Docker Compose 一键部署。

项目源于一个简单的想法：想和异地的朋友、伴侣、家人一起追番、听歌、下一盘棋，或者只是开着语音聊聊天。于是把「一起做任何事」抽象为 **同步引擎 + 插件化活动**，让每一种「一起」都能被装进同一个房间。

项目地址：<https://github.com/muse423-lab/ShareTheFun>

![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)
![Go](https://img.shields.io/badge/Go-1.26-00ADD8.svg)
![React](https://img.shields.io/badge/React-19-61dafb.svg)
![Tests](https://img.shields.io/badge/tests-Go%20%2B%20Vitest%20%2B%20Playwright-2ea44f.svg)
![Status](https://img.shields.io/badge/status-MVP%20complete-ff7a59.svg)
[![Release](https://img.shields.io/badge/release-v0.0.1-c4b5fd.svg)](https://github.com/muse423-lab/ShareTheFun/releases/tag/v0.0.1)

## 界面预览

| 登录 / 注册 | 房间大厅 |
|---|---|
| ![登录页](docs/screenshots/auth.png) | ![房间大厅](docs/screenshots/lobby.png) |

| 房间聊天 | 房间管理 |
|---|---|
| ![房间聊天](docs/screenshots/room-chat.png) | ![房间管理](docs/screenshots/room-manage.png) |

| 一起听 | 添加到文件管理 |
|---|---|
| ![一起听](docs/screenshots/listen-stage.png) | ![添加到文件管理](docs/screenshots/listen-dialog.png) |

| 一起看 | 移动端 |
|---|---|
| ![一起看](docs/screenshots/watch-stage.png) | ![移动端](docs/screenshots/mobile-room.png) |

| 五子棋 | 你画我猜 |
|---|---|
| ![五子棋](docs/screenshots/gomoku.png) | ![你画我猜](docs/screenshots/draw-guess.png) |

| 亮色主题 · 房间大厅 | 亮色主题 · 一起听 |
|---|---|
| ![亮色大厅](docs/screenshots/light-lobby.png) | ![亮色一起听](docs/screenshots/light-listen.png) |

## 核心特性

- **账号与房间**：注册登录，公开/私密房间、房间码、广场搜索、我的房间与历史记录、房主/管理员/成员与控制者授权，成员转让/管理/踢出；个人资料与 B 站 / 网易云扫码绑定，超管后台。
- **同步引擎**：服务器权威状态机、时间轴锚点与漂移校正、起播 ready 门控、`seq` 事件日志与断线增量恢复。
- **一起看**：ArtPlayer 播放器，支持 MP4 / HLS / FLV 直播，可解析 B 站视频/直播与网易云歌曲/歌单链接；房主绑定的 B 站 / 网易云账号权益（高清画质、VIP 歌曲）在房间内共享；房间文件管理按「一起看 / 一起听」分类。
- **一起听**：黑胶唱片 + 滚动歌词舞台，支持音频直链、本地上传与 `.lrc` 歌词匹配，播放模式/切歌/歌词跳转全房同步；房主绑定的网易云账号 VIP 权益在房间内共享。
- **一起玩**：五子棋、你画我猜、象棋、围棋、斗地主；你画我猜谜底私有下发、画布同步、计分与轮换。
- **语音与屏幕共享**：WebRTC P2P mesh 语音说话高亮、屏幕共享自动降档、coturn 短期 TURN 凭据。
- **聊天与 P2P 文件**：文本/表情/图片/文件/语音消息、表情回应、撤回；文件与图片走 DataChannel 直传不落盘。
- **界面与主题**：暗色舞台 + 房间主题色（预设/自定义）动态生成 Material You 色板，Acrylic 浮层与 Reveal 悬停反馈，Bento 大厅卡片展示当前活动，移动端底部抽屉与悬浮胶囊；支持暗色/亮色主题切换（主舞台与浮层随主题切换，视频/屏幕画面保持暗底）、低端设备降级与 `prefers-reduced-motion`。

完整功能说明见 [`docs/FEATURES.md`](docs/FEATURES.md)。

## 技术架构

```text
Browser (React 19 SPA)                       Single all-in-one container (web + coturn ports)
 ├─ OpenAPI-generated TS types ──┐            ┌─────────────────────────────────────────────┐
 ├─ Web UI + REST + WS /api/v1  ┼───────────▶│ sharethefun-server (Go / Gin)                │
 │   (same web port: HTTP_PORT)  │            │  static SPA · auth · rooms · chat · realtime │
 ├─ WebRTC media mesh (voice/screen)          │  activities · media proxy · relay · TURN     │
 ├─ WebRTC data mesh (P2P files)              ├─────────────────────────────────────────────┤
 └─ REST / WebSocket / ICE ──────┘            │ PostgreSQL 17 · Redis 7 · coturn (同容器)    │
        │ P2P media/data (STUN/TURN)           └─────────────────────────────────────────────┘
        ▼
   Other browsers
```

| 层 | 选型 |
|---|---|
| 前端 | React 19 · TypeScript · Vite · Tailwind CSS v4 · Radix 原语 · lucide-react · Motion · Zustand · TanStack Query · ArtPlayer · hls.js · mpegts.js |
| 后端 | Go · Gin · coder/websocket · pgx/v5 + sqlc · go-redis · Argon2id · slog |
| 数据 | PostgreSQL 17（账号、房间、消息、表情、快照）· Redis 7（会话、限流） |
| 媒体 | WebRTC P2P mesh + DataChannel 文件网格 + coturn（短期 HMAC 凭据） |
| 部署 | 单个 all-in-one Docker 镜像（内置 PostgreSQL 17 + Redis 7 + coturn + Go API/SPA），仅暴露 Web 与 coturn 端口 |

## 快速开始（本机开发）

**环境要求**：Go 1.24+（开发使用 1.26）、Node.js 24+、Docker Desktop（或任意 Docker + Compose）。

```bash
# 0. 克隆仓库
git clone https://github.com/muse423-lab/ShareTheFun.git
cd ShareTheFun

# 1. 安装依赖并生成 TypeScript 类型
npm install
npm run gen:ts

# 2. 启动 PostgreSQL + Redis + coturn
docker compose -f deploy/docker-compose.yml up -d

# 3. 启动 Go API（:8080，首次启动自动建表与迁移）
cd apps/server && go run ./cmd/server

# 4. 另开终端启动前端（监听 0.0.0.0:5173，已代理 /api 与 WebSocket 到 :8080）
npm run dev:web
```

打开 <http://localhost:5173>，或通过 <http://本机局域网IP:5173> 在同一局域网的其他设备访问，注册账号即可使用。常用环境变量见 `apps/server/.env.example`，其中 `PORT`（默认 8080）、`DATABASE_URL`、`REDIS_ADDR`、`WEB_ORIGIN`、`RELAY_DIR`、`TURN_URLS/TURN_SECRET/STUN_URLS`、`SUPERADMIN_USERNAME/SUPERADMIN_PASSWORD`、`BINDING_SECRET` 可按需配置。

## 生产部署（单 Docker 镜像）

所有组件打包在**一个** Docker 镜像内：PostgreSQL 17 + Redis 7 + coturn + Go API 服务端 + 构建好的前端 SPA（无需 Caddy）。对外只需暴露两组端口：

- **Web 端口**：`HTTP_PORT`（默认 `80`）→ 容器 `8080`，同端口提供 SPA 静态资源、REST API 与 WebSocket
- **coturn 端口**：`3478/tcp`、`3478/3478/udp` 信令，以及连续中继端口段 `34500-34520/udp`

```bash
cp deploy/.env.example deploy/.env   # 修改 WEB_ORIGIN / TURN_EXTERNAL_IP 等（密钥留空会自动生成）
./deploy/deploy.sh                   # 构建并启动单个 all-in-one 容器（数据持久化在 appdata 卷 /data）
```

首次启动会自动生成 `BINDING_SECRET`、`TURN_SECRET` 并持久化在数据卷 `/data/secrets/`（`BINDING_SECRET` / `TURN_SECRET` 不出现在 `.env` 配置中；`SUPERADMIN_PASSWORD` 仍由你在 `.env` 中手动配置，留空则不创建/提升超管）；HTTP 场景直接访问 `http://<主机地址>/` 即可；如需 HTTPS，在主机前自行加 Nginx / Cloudflare 等反向代理并转发 WebSocket Upgrade，同时设置 `WEB_ORIGIN=https://你的域名` 与 `COOKIE_SECURE=true`。数据卷、备份升级、TURN/NAT 与排障见 [`docs/DEPLOY.md`](docs/DEPLOY.md)。

### 使用预编译发布包部署（无需源码构建）

从 [Releases](https://github.com/muse423-lab/ShareTheFun/releases) 下载对应平台的发布包并解压（以 `linux-amd64` 为例）：

```bash
tar -xzf ShareTheFun-v0.0.1-linux-amd64.tar.gz
cd ShareTheFun-v0.0.1-linux-amd64
cp deploy/.env.example deploy/.env   # 修改 WEB_ORIGIN / HTTP_PORT / TURN_EXTERNAL_IP 等（密钥留空自动生成）
sudo bash ./deploy/deploy.sh         # 自动识别发布包，使用 all-in-one 的 Dockerfile.release
```

发布包内已包含编译好的 `sharethefun-server` 与构建好的 `web/`，`deploy.sh` 会自动改用 `deploy/Dockerfile.release`，无需编译 Go 或前端，直接构建单容器镜像（首次仅拉取基础镜像与安装 redis/coturn）。Windows 包内为 `sharethefun-server.exe` 与 `web/`，可在 Windows 直接运行服务端并使用任意静态服务器托管 `web/`。

## 测试与检查

| 命令 | 说明 |
|---|---|
| `cd apps/server && go test ./...` | 后端单测：鉴权/房间/实时 hub/同步引擎/活动状态机/代理与中继/TURN/游戏规则等 |
| `npm run test:web` | 前端单测（Vitest）：i18n、房间事件 reducer、漂移校正、媒体格式等 |
| `PW_CHANNEL=msedge npx playwright test` 或 `npx playwright test` | Playwright 双浏览器冒烟：账号/房间/聊天/文件/同步播放/游戏/文件管理 |
| `npm run typecheck:web`、`npm run build:web`、`cd apps/server && go vet ./... && go build ./...` | 类型与构建检查（GitHub Actions CI 全量执行含 E2E） |

## 常用命令

| 命令 | 说明 |
|---|---|
| `npm run infra:up` / `npm run infra:down` | 启动/停止开发基础设施（PostgreSQL、Redis、coturn） |
| `npm run dev:web` | 前端开发服务器 |
| `npm run build:web` / `npm run typecheck:web` / `npm run test:web` | 前端构建 / 类型检查 / 单测 |
| `npm run gen` | 由 `packages/shared/openapi.yaml` 重新生成 TS + Go 类型 |
| `cd apps/server && sqlc generate` | 修改 SQL 后重新生成数据访问层 |
| `./deploy/deploy.sh` | 生产一键部署/更新 |

## 目录结构

```text
├── apps/
│   ├── web/                       # React + TS + Vite 前端
│   │   └── src/
│   │       ├── activities/        # 一起看 / 一起听 / 屏幕共享 / 五子棋 / 你画我猜
│   │       ├── components/        # UI 原语、房间组件（聊天/舞台/成员/语音等）
│   │       ├── hooks/             # 实时、媒体网格、文件网格、同步引擎
│   │       ├── lib/               # API、realtime、reducer、媒体源
│   │       └── pages/             # 登录 / 大厅 / 房间
│   └── server/                    # Go 模块化单体
│       ├── cmd/server/
│       └── internal/              # activity / auth / httpapi / mediaproxy / relay / realtime / room / turn / db ...
├── packages/shared/               # openapi.yaml（唯一契约）+ 生成的 TS 类型
├── deploy/                        # Compose、all-in-one Dockerfile/allinone 入口、开发基础设施、deploy.sh
├── docs/                          # 功能、路线图、设计、协议、部署、演示与截图
├── tests/e2e/                     # Playwright 冒烟测试
└── scripts/                       # 代码生成脚本
```

## 文档

- [`docs/FEATURES.md`](docs/FEATURES.md) — 完整功能一览
- [`docs/ROADMAP.md`](docs/ROADMAP.md) — 路线图、更新记录与后续方向
- [`docs/DESIGN.md`](docs/DESIGN.md) — 产品定位、范围边界与设计决策
- [`docs/PROTOCOL.md`](docs/PROTOCOL.md) — WebSocket 信封、事件、活动协议与游戏规则、媒体代理/中继、P2P 文件与 WebRTC mesh 信令
- [`docs/DEPLOY.md`](docs/DEPLOY.md) — 生产部署、HTTPS、TURN/NAT、备份升级与排障
- [`docs/DEMO.md`](docs/DEMO.md) — 5–8 分钟演示/录屏脚本
- [`packages/shared/openapi.yaml`](packages/shared/openapi.yaml) — HTTP 契约（唯一事实来源）

## 版本

当前版本 **v0.0.1**：在 [Releases](https://github.com/muse423-lab/ShareTheFun/releases) 提供预编译发布包：

- `ShareTheFun-v0.0.1-linux-amd64.tar.gz` / `ShareTheFun-v0.0.1-linux-arm64.tar.gz`
- `ShareTheFun-v0.0.1-windows-amd64.zip`
- `SHA256SUMS` 校验文件

每个发布包内包含 `sharethefun-server` 静态二进制、`web/` 前端构建产物、`deploy/` 部署示例与 `server.env.example`；同时 GitHub 自动提供源代码归档（Source code zip / tar.gz）。

## 开源协议

[Apache-2.0](LICENSE)
