# ShareTheFun · 一起玩

> 和喜欢的人，在同一个房间里——一起看、一起听、一起玩、一起聊。

ShareTheFun 是一个可自部署的多人实时共享房间：把“一起做任何事”抽象为**同步引擎 + 插件化活动**，前后端分离，Go 后端 + React 前端，文件默认 P2P 直传不落盘。界面为参考 SyncTV 的**宽屏剧场式布局**（左侧主舞台 + 右侧「聊天 / 成员 / 管理」标签侧栏 + 顶栏语音胶囊，移动端底部标签导航），风格为**二次元冷色调**（夜空深蓝底 `#0B1020`、晴空蓝主色 `#6EA8FF`、冰青 `#9BE7FF` / 薰衣草紫 `#C4B5FD` / 樱粉 `#FF9ED2` 点缀）。

![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)
![Go](https://img.shields.io/badge/Go-1.26-00ADD8.svg)
![React](https://img.shields.io/badge/React-19-61dafb.svg)
![Tests](https://img.shields.io/badge/tests-Go%20%2B%20Vitest%20%2B%20Playwright-2ea44f.svg)
![Status](https://img.shields.io/badge/status-MVP%20complete-ff7a59.svg)

## 界面预览

| 登录 / 注册（二次元冷色调 · 夜空蓝） | 房间大厅（宽屏卡片流 + 搜索/标签筛选） |
|---|---|
| ![登录页](docs/screenshots/auth.png) | ![房间大厅](docs/screenshots/lobby.png) |

| 房间页：剧场主舞台 + 右侧标签侧栏 | 管理标签：活动控制与房间设置 |
|---|---|
| ![房间聊天](docs/screenshots/room-chat.png) | ![房间管理](docs/screenshots/room-manage.png) |

| 一起听：黑胶唱片 + 时间轴歌词（点击歌词跳转）+ 底部均分控制栏（队列按钮展开列表） | 右侧文件管理「添加」：一起听可同时上传音频与 .lrc 歌词文件（或同时填写链接） |
|---|---|
| ![一起听](docs/screenshots/listen-stage.png) | ![添加到文件管理](docs/screenshots/listen-dialog.png) |

| 一起看：ArtPlayer 播放器（同步按钮与时钟偏差内嵌） | 移动端（一起听舞台） |
|---|---|
| ![一起看](docs/screenshots/watch-stage.png) | ![移动端](docs/screenshots/mobile-room.png) |

| 五子棋 | 你画我猜 |
|---|---|
| ![五子棋](docs/screenshots/gomoku.png) | ![你画我猜](docs/screenshots/draw-guess.png) |

## 功能一览

- **账号与房间**：用户名/邮箱注册登录（Argon2id + Redis 不透明会话 Cookie）、公开/私密房间（**公开房间禁止设置密码；私密房间必须设置密码**，创建与编辑前后端双重校验）、6 位房间码、人数上限 2–8、标签、广场搜索、我的房间（**「拥有者 / 历史记录」徽章**）、房主自动转让、解散清理；房间内房主/管理员/成员 + 控制者授权；成员列表左键点击成员弹出操作子菜单：**转让房主**（原房主变为管理员）、**赋予/取消管理权限**、**踢出房间**（房主可移出管理员/成员，管理员仅可移出普通成员；被移出成员实时断开并返回大厅）
- **实时协议**：`/api/v1/ws` 房间单调 `seq` 事件日志 + 200 条环形缓冲 + 快照、`afterSeq` 断线增量补发/快照回退、`ackId` 应答、NTP 式时钟探测、在线状态、慢消费者踢出
- **同步引擎**：服务器权威状态机；时间轴锚点 `{pos, serverTime, rate}`；漂移校正（≤80ms 忽略 / 80–300ms ±3% 调速最长 5s / >300ms 硬跳转）；起播 ready 门控（全员就绪提前开始，3 秒兜底）；活动快照落库、重启恢复
- **一起看 / 一起听 / 直播**：直链与本地文件（房间持久存储）；**一起看视频播放器使用 ArtPlayer**（自定义 `m3u8` / `flv` / 原生源加载，内部仍用 hls.js / mpegts.js；保留服务端同步引擎、ready 门控与漂移校正；「同步」按钮内嵌在 ArtPlayer 控制栏中，时钟偏差显示在视频画面左上角，组件外不再有额外进度条/时间；ArtPlayer 的播放/暂停/进度/±10 秒操作自动转为服务器控制动作，非控制者不可操作；主题色与冷色调界面统一）；一起听音频使用 `<audio>` + 同一同步引擎；媒体代理带 SSRF 防护、Range 透传、m3u8 全量 URI 改写；**「一起听」是独立舞台活动**（不常驻后台：切到其他活动立即停止播放并清空队列），参考网易云音乐桌面播放器并贴合主舞台容器框：**左侧大型旋转黑胶唱片与唱臂**（暂停停转，中心封面为按歌曲生成的渐变封面）、**中部歌名/歌手 + 滚动歌词**（无边框渐隐、LRC 解析、当前行高亮放大、其余行弱化，随进度自动居中滚动）、**中部歌词逐句显示 LRC 时间戳**（等宽字体时间 + 歌词文本，点击歌词行可由控制者跳转到该时间点），**右侧播放列表默认隐藏，由底部控制栏的播放队列按钮点击展开/收起**（渐变封面缩略图、当前行高亮、时长/移除/清空、时钟偏差；窄屏展开时堆叠到歌词下方）；底部**固定约 80px 高的播放控制栏**（左侧 / 中间 / 右侧三段**等宽均分**以保证中间切歌与播放暂停按钮始终居中：左侧 14px 歌曲名与歌手；中间上一首 / 圆形播放暂停按钮 / 下一首及下方服务器同步进度条与时间；右侧本地音量图标+滑块、播放模式图标（列表循环 / 单曲循环 / 随机播放，服务端同步）与播放队列列表按钮）；播放时自动从「一起听」文件管理匹配同名 `.lrc` 歌词（上传文件或歌词链接均可）；**左侧主舞台只负责播放，不提供添加或「切换文件」入口，所有视频/歌曲/歌词统一在右侧「管理」→ 文件管理「添加」，并点击文件行的「一起看 / 一起听」播放或切换**；播放队列已有同一首歌（按 URL 匹配）时，从文件管理点击「一起听」直接切换播放该条目，不再重复追加
- **文件管理（房间媒体库）**：「管理」标签内的文件管理区域按「一起看」「一起听」分为两个独立目录树（各自的面包屑路径与计数，视频/直播归一起看、音频与歌词归一起听）；支持多级目录、新建文件夹；「一起看」可添加视频点播 / 直播流链接或上传本地视频；「一起听」添加歌曲时可**同时选择音频与 `.lrc` 歌词文件一起上传**（或填写音频链接并同时填写可选歌词链接，也可单独添加歌词）；一起听的 `.lrc` 歌词文件默认隐藏，「全部文件」位置栏右侧的眼睛图标按钮可切换显示/隐藏歌词文件；「添加」按钮可在**播放内容时继续添加新内容而不中断当前播放**；空目录也始终展示位置与占位提示；文件项可直接用「一起看 / 一起听」播放/切换（主舞台不再提供切换文件按钮或选择弹窗），支持重命名与删除（删除文件夹级联清理，服务端控制者权限校验 + OpenAPI/sqlc 持久化）；本地上传文件持久保存在 `RELAY_DIR`（元数据随文件落盘，服务重启后仍可访问），**没有过期时间，只有房间被删除（或文件被手动删除）时才失效清理**；若磁盘文件缺失，列出文件时自动清理对应条目
- **语音与屏幕共享**：WebRTC P2P mesh（≤8 人）；顶栏语音胶囊（加入语音 / 默认静音 / 开麦静音 / 关闭所有人声音 / 退出），WebAudio RMS 说话高亮；屏幕共享单演示者约束、演示者掉线自动清场、上行不足自动降 720p/15fps；coturn REST API 短期 TURN 凭据
- **界面与布局**：二次元冷色调宽屏剧场式布局（最大 1700px）：房间页左侧 16:9 自适应主舞台 + 右侧 420px「聊天 / 成员 / 管理」标签侧栏，活动切换（一起看 / 一起听 / 一起玩 → 弹出小游戏选择：五子棋或你画我猜 / 共享屏幕 / 结束活动，活动控制区域支持折叠/展开）、文件管理、房间编辑/删除按钮集中在「管理」标签；房间大厅卡片采用无封面图的紧凑文字卡片；移动端底部「舞台 / 聊天 / 成员 / 管理」标签栏（无管理权限时不显示管理）；主题化 Toast 与确认弹窗，不使用浏览器原生弹窗/校验提示；登录页与空状态采用克制的冷色光晕；页面不包含日文装饰文字
- **聊天与 P2P 文件**：文本/emoji、图片、任意文件、语音消息（MediaRecorder 录制 + 内联播放）、表情回应、2 分钟内撤回；文件/图片/语音字节走独立 DataChannel 网格（64 KiB 分片、背压、SHA-256 校验、内存断点续传、发送者离线失效），服务端只存元数据
- **游戏插件**：五子棋（选座、回合、五连判胜、认输、重开）与你画我猜（3 轮轮换、三选一词、**谜底仅通过私有消息下发给画手**、画布逐笔同步、猜词计分、超时/全员猜中结算）
- **部署**：开发基础设施 Compose；生产 Compose 一键起 PostgreSQL + Redis + coturn + Go 服务 + Caddy（静态资源、反代、可选自动 HTTPS）

## 与 ShareRoom 的差异

| 维度 | ShareRoom | ShareTheFun |
|---|---|---|
| 同步模型 | 各功能各自同步 | **统一同步引擎**：服务器权威状态机 + `seq` 事件日志 + 快照 + NTP 式时钟 offset + 时间轴锚点 + 漂移校正 + ready 门控 |
| 活动扩展 | 功能写死在页面 | **活动插件协议**：服务端 `Activity` 接口（`NewState / Apply / ControlActions / PrivateStateProvider`）+ 前端 `ActivityPlugin` 注册表，统一 `activity.state` / `activity.private` 事件；主舞台 + 后台音频通道 |
| 身份与房间 | 匿名房间、管理员开关 | 账号体系、公开/私密房间与密码、房间广场与搜索、房主/管理员/成员 + 控制者授权、房主离线/退出自动转让、超管最小后台接口 |
| 文件与隐私 | 服务端上传存储 | WebRTC DataChannel P2P 直传不落盘（分片/背压/哈希/断点续传）；媒体代理仅流式转发并做 SSRF 防护与 m3u8 改写；本地上传按房间持久保存，无过期时间，房间删除时清理 |
| 一起看 / 听 | 页面内嵌播放 | 一起看使用 ArtPlayer（自定义 hls.js / mpegts.js / 原生源），一起听使用原生 `<audio>`，均由独立同步引擎驱动 + 本地文件房间持久存储；一起听作为舞台活动（切走即停并重置），不常驻后台 |
| 游戏 | 五子棋、斗地主 | 五子棋、你画我猜，均为插件样例；你画我猜实现**服务端私有消息（谜底不下发公开状态）** |
| 后端 | Node 单进程（Express + Socket.IO） | Go 模块化单体：Gin + coder/websocket + pgx/sqlc + go-redis + slog；Redis 会话/限流；PostgreSQL 持久化 |
| 工程化 | 前后端同仓无契约 | Monorepo + OpenAPI 唯一事实来源（生成 TS/Go 类型）；Go 单测、Vitest、Playwright 双浏览器冒烟、GitHub Actions CI；Dockerfile + 生产 Compose + Caddy |
| 视觉 | 通用管理风格 | 参考 SyncTV 的宽屏剧场式布局（主舞台 + 右侧标签侧栏 + 移动端底栏），二次元冷色调（夜空深蓝 / 晴空蓝 / 冰青 / 薰衣草紫 / 樱粉），主题化弹窗与 Toast，完整响应式 |

## 架构总览

```text
Browser (React 19 SPA)                      Caddy (:80/:443, static + /api proxy)
 ├─ OpenAPI-generated TS types ──┐              │
 ├─ Room WebSocket /api/v1/ws  ──┼──────────────┤   ┌──────────────────────────────┐
 │   (seq events, ack, clock,   │              ├──▶│ Go API server (Gin)           │
 │    activity.action, rtc.signal)              │   │  auth · rooms · chat          │
 ├─ WebRTC media mesh (voice/screen)           │   │  realtime hub (seq/buffer)    │
 ├─ WebRTC data mesh (P2P files)               │   │  activity engine (watch/... ) │
 └─ REST (rooms/chat history/relay/proxy/ice) ─┘   │  media proxy · relay · turn   │
        │ P2P media/data (STUN/TURN)              └───────┬──────────┬────────────┘
        ▼                                                  │          │
   Other browsers                                    PostgreSQL     Redis        coturn
```

| 层 | 选型 |
|---|---|
| 前端 | React 19 · TypeScript · Vite · Tailwind CSS v4 · Radix 原语 · lucide-react · Motion · Zustand · TanStack Query · ArtPlayer · hls.js · mpegts.js |
| 后端 | Go · Gin · coder/websocket · pgx/v5 + sqlc · go-redis · Argon2id · slog |
| 数据 | PostgreSQL 17（账号、房间、消息、表情、快照）· Redis 7（会话、限流） |
| 媒体 | WebRTC P2P mesh + DataChannel 文件网格 + coturn（短期 HMAC 凭据） |
| 部署 | Docker Compose + Caddy 自动 HTTPS |

## 快速开始（本机开发）

**环境要求**：Go 1.24+（开发使用 1.26）、Node.js 24+、Docker Desktop（或任意 Docker + Compose）。

```bash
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

打开 <http://localhost:5173>，或通过 <http://0.0.0.0:5173> / <http://本机局域网IP:5173> 在同一局域网的其他设备访问，注册账号即可使用。可选环境变量（完整列表见 `apps/server/.env.example`）：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `8080` | API 端口 |
| `DATABASE_URL` | `postgres://sharethefun:sharethefun@localhost:5432/sharethefun?sslmode=disable` | PostgreSQL 连接串 |
| `REDIS_ADDR` | `localhost:6379` | Redis 地址 |
| `WEB_ORIGIN` | `http://localhost:5173` | CORS / WebSocket Origin 允许来源 |
| `COOKIE_SECURE` | `false` | HTTPS 部署时设为 `true` |
| `RELAY_DIR` / `RELAY_MAX_BYTES` | 系统临时目录 / `1 GiB` | 房间本地文件持久存储目录与单文件上限（文件不过期，随房间删除清理） |
| `TURN_URLS` / `TURN_SECRET` / `TURN_TTL` / `STUN_URLS` | 本地 coturn | WebRTC ICE 配置（与 `deploy/coturn/turnserver.conf` 对应） |
| `SUPERADMIN_USERNAME` / `SUPERADMIN_PASSWORD` | 空 | 启动时创建/提升平台超管 |

## 生产部署（一键 Compose）

```bash
cp deploy/.env.example deploy/.env   # 修改密码、TURN_SECRET、SITE_ADDRESS 等
./deploy/deploy.sh                   # 构建并启动 postgres / redis / coturn / server / web(Caddy)
```

设置 `SITE_ADDRESS=你的域名` 后 Caddy 自动申请并续期 Let's Encrypt 证书。完整说明（HTTPS、TURN/NAT、备份升级、排障）见 [`docs/DEPLOY.md`](docs/DEPLOY.md)。

## 测试与验证

| 命令 | 覆盖 |
|---|---|
| `cd apps/server && go test ./...` | 鉴权/密码、房间校验、实时 hub 缓冲与点对点转发、watch/listen/screen 状态机、ready 门控、relay、mediaproxy（SSRF/播放列表改写）、TURN 凭据、五子棋与你画我猜规则、活动私有投递、聊天附件/表情校验 |
| `npm run test:web` | i18n、房间事件 reducer（聊天/活动/回应/撤回/私有数据）、漂移校正阈值、媒体格式与代理 URL |
| `PW_CHANNEL=msedge npx playwright test`（本地复用 Edge）或 `npx playwright test`（CI Chromium） | 5 条双浏览器冒烟：账号/房间/聊天/回应/撤回/P2P 文件（含 70 KB 分片 SHA-256）/广场搜索；公开/私密密码策略；同步时间轴暂停与 seek（含暂停拖动后保持静止）+ 同步按钮 + 五子棋对局；你画我猜私有谜底/画布像素级同步/猜词结算/画手轮换；文件管理双分类目录树/空位置展示/播放中添加/一起听同时上传音频与歌词/播放切换（右侧文件行）/重复歌曲不重复入队/一体化歌词面板同步高亮/播放模式切换/ArtPlayer 内嵌同步与时钟偏差/暂停与 seek |
| `npm run typecheck:web`、`npm run build:web`、`cd apps/server && go vet ./... && go build ./...` | 类型与构建检查（GitHub Actions CI 全量执行含 E2E） |

## 常用命令

| 命令 | 说明 |
|---|---|
| `npm run infra:up` / `npm run infra:down` | 启动/停止开发基础设施（PostgreSQL、Redis、coturn） |
| `npm run dev:web` | 前端开发服务器 |
| `npm run build:web` / `npm run typecheck:web` / `npm run test:web` | 前端构建 / 类型检查 / 单测 |
| `npm run test:e2e` | Playwright 冒烟（需先启动基础设施；设置 `PW_CHANNEL=msedge` 可复用本机 Edge） |
| `npm run gen` | 由 `packages/shared/openapi.yaml` 重新生成 TS + Go 类型（Go 侧需 `oapi-codegen`） |
| `cd apps/server && sqlc generate` | 修改 SQL 后重新生成数据访问层 |
| `./deploy/deploy.sh` | 生产一键部署/更新 |

## 目录结构

```text
├── apps/
│   ├── web/                       # React + TS + Vite 前端
│   │   └── src/
│   │       ├── activities/        # 前端活动插件：watch / listen / screen / gomoku / draw
│   │       ├── components/        # UI 原语、房间组件（聊天/舞台/成员/语音/音频条）
│   │       ├── hooks/             # useRoomRealtime / useMediaMesh / useFileMesh / useMediaEngine
│   │       ├── lib/               # api、realtime、room-events reducer、sync-engine、媒体源
│   │       └── pages/             # Auth / Home / Room
│   └── server/                    # Go 模块化单体
│       ├── cmd/server/            # 入口（配置、迁移、依赖装配、优雅退出）
│       └── internal/
│           ├── activity/          # 活动框架与插件：watch/listen/screen/gomoku/draw
│           ├── api/               # OpenAPI 生成的 Go 模型
│           ├── auth/ config/ db/  # 密码与校验、配置、迁移与 sqlc 查询
│           ├── httpapi/           # Gin 路由、鉴权中间件、房间/聊天/WS/媒体/中继/ICE 处理器
│           ├── mediaproxy/ relay/ turn/ realtime/ room/ session/
├── packages/shared/               # openapi.yaml（唯一契约）+ 生成的 TS 类型
├── deploy/                        # 开发 Compose、生产 Compose、Dockerfile、Caddyfile、coturn、deploy.sh
├── docs/                          # DESIGN.md（设计共识）、PROTOCOL.md（HTTP/WS/活动/文件协议）、DEPLOY.md、DEMO.md、screenshots/
├── tests/e2e/                     # Playwright 冒烟用例与 fixtures
├── scripts/                       # 代码生成脚本
└── .github/workflows/ci.yml       # Server / Web / E2E 三作业 CI
```

## 文档

- [`docs/DESIGN.md`](docs/DESIGN.md) — 产品定位、范围边界与全部设计决策
- [`docs/PROTOCOL.md`](docs/PROTOCOL.md) — WebSocket 信封、事件、活动协议与游戏规则、媒体代理/中继、P2P 文件与 WebRTC mesh 信令
- [`docs/DEPLOY.md`](docs/DEPLOY.md) — 生产部署、HTTPS、TURN/NAT、备份升级与排障
- [`docs/DEMO.md`](docs/DEMO.md) — 5–8 分钟演示/录屏脚本
- [`packages/shared/openapi.yaml`](packages/shared/openapi.yaml) — HTTP 契约（唯一事实来源）

## 路线图

W1 脚手架与账号 → W2 房间/实时协议/文本聊天 → W3 同步引擎/活动协议/舞台与后台音乐 → W4 真实同步播放/中继/媒体代理/ready 门控 → W5 P2P 语音/屏幕共享/coturn → W6 P2P 文件/图片/语音消息/回应/撤回 → W7 五子棋/你画我猜/广场搜索 → **W8 冒烟测试/CI/一键部署/文档（MVP 完成）**。

> 2026-12-17 更新：成员面板支持左键成员弹出子菜单（转让房主、赋予/取消管理权限、踢出房间，服务端权限校验并实时广播角色变化；被踢成员收到 `room.kicked` 后返回大厅）。本地中继文件改为**持久存储且无过期时间**（元数据随文件落盘，重启后自动恢复；仅房间删除/文件删除时失效清理，启动时清理无房间的孤儿文件）。
>
> 2026-12-17 更新：开发环境支持 0.0.0.0 / 局域网访问——Vite 监听 `0.0.0.0:5173`（`allowedHosts: true`），Go 服务监听 `:8080` 全接口；开发模式 WebSocket Origin 允许 localhost / 127.0.0.1 / 0.0.0.0 / 局域网地址，并自动接受同 Host Origin（含生产反向代理域名与 IP）。
>
> 2026-12-17 修复：临时中继上传的媒体/歌词文件过期或被清理后，房间文件列表仍显示该条目并在播放时返回 `relay_not_found`；现在文件列表接口会自动检测并删除指向已失效中继文件的条目（保留文件夹与外部链接）。
>
> 2026-12-17 更新：音乐播放器底部控制栏改为左/中/右三等分等宽布局，保证切歌与播放暂停按钮居中；右侧新增播放队列列表按钮（默认隐藏播放列表，点击后展开/收起，激活态高亮）；歌词区逐句显示 LRC 时间戳并支持控制者点击歌词行跳转到对应时间。
>
> 2026-12-17 更新：一起听播放器按网易云桌面播放器参考图重构：左侧渐变封面黑胶唱片 + 唱臂，中部歌名与歌词（当前行高亮、其余弱化），右侧深色播放列表侧栏（封面缩略图、清空、移除、时钟偏差），底部保留约 80px 固定控制栏（歌名/上一首/圆形播放暂停/下一首/进度/音量/播放模式）；窄屏自动堆叠为歌词 + 列表。
>
> 2026-12-17 更新：一起听播放器重构为「歌词主体 + 底部固定控制栏（约 80px）」：左侧歌曲名（14px），中间上一首/圆形播放暂停/下一首与进度条，右侧音量图标+滑块与播放模式（列表循环 / 单曲循环 / 随机播放，后端 ListenActivity 新增 mode 状态与 `mode.set` 控制动作并按模式处理 `track.ended`），播放列表仍内嵌于控制栏上方并与主舞台框贴合。
>
> 2026-12-17 更新：一起看视频播放器与一起听音乐播放器直接契合主舞台容器框（移除嵌套卡片边框/外边距，视频铺满舞台内容区并在框内自适应显示与控制栏，音乐播放器与播放列表贴合舞台圆角边框铺满整个主舞台）。
>
> 2026-12-17 更新：主舞台移除「切换文件」按钮/选择弹窗（一起看与一起听均只通过右侧文件管理点击文件行播放或切换，空状态不再显示「从文件管理选择」）；一起看的「同步」按钮移入 ArtPlayer 控制栏、时钟偏差移入视频画面内，移除组件外的进度/时间与操作栏。
>
> 2026-12-17 更新：一起听文件管理新增眼睛图标按钮用于显示/隐藏 `.lrc` 歌词文件（默认隐藏，不影响歌词自动匹配播放）；「管理」标签的活动控制区域支持折叠/展开。
>
> 2026-12-17 更新：一起看视频播放器切换为 **ArtPlayer**（自定义 hls.js / mpegts.js 源加载，播放/暂停/进度/±10s 与服务器同步联动并保持非控制者只读）；一起听播放器与播放列表合并为同一张填满主舞台的一体化卡片，主区域水平垂直居中；点击文件管理「一起听」时若队列已存在同一首歌（相同 URL）则直接切换播放，不再重复添加；移除页面中无意义的日文装饰文案（登录页、创建/设置房间弹窗等）。
>
> 2026-12-17 更新：左侧主舞台移除所有添加入口（一起看/一起听），统一到右侧「管理」→ 文件管理「添加」；一起听添加歌曲对话框支持同时上传音频文件与 `.lrc` 歌词文件（链接模式同样支持音频链接 + 歌词链接同时添加）；一起听播放器卡片左右一体化，移除歌词标题与文件名标识，歌词区改为无边框渐隐滚动并限制高度；本地中继支持 `.lrc` 上传。
>
> 2026-12-17 更新：一起听播放器改为网易云风格布局（左侧旋转黑胶唱片 + 右侧同步滚动歌词面板）；支持从「一起听」文件管理自动匹配同名 `.lrc` 歌词（上传 `.lrc` 或歌词链接均可）；本地中继支持 `.lrc` 上传。
>
> 2026-12-17 修复：从左侧舞台「添加视频 / 添加歌曲」对话框添加的内容自动同步登记到右侧文件管理对应分类；一起看新增「同步」按钮（所有观众可手动对齐本地播放）；修复暂停状态点击快进/拖动进度后进度条不再保持暂停的 bug（后端暂停 seek 锚点保持 rate=0，一起听同步修复）。
>
> 2026-12-17 更新：文件管理区分「一起看 / 一起听」两个独立目录树（添加、目录、文件列表、播放与切换选择器均按分类隔离）；一起看空状态按钮「设置视频」改为「添加视频」，图标与「添加歌曲」统一为加号。
>
> 2026-12-17 更新：管理标签新增「文件管理」（目录、添加按钮、播放中可继续添加，一起看/一起听从文件管理切换文件）；房间大厅卡片移除封面图改为紧凑文字卡片；「我的房间」列表增加「拥有者 / 历史记录」徽章；管理标签活动按钮改为 2×2 网格，编辑/删除房间按钮移至管理标题右侧，语音控制移至聊天面板顶部，密码标签去掉“选填”。
>
> 2026-12-17 改版：布局参考 SyncTV（宽屏剧场 + 右侧「聊天 / 成员 / 管理」标签栏 + 顶栏语音胶囊 + 移动端底部标签），风格为二次元冷色调（夜空深蓝底、晴空蓝主色、冰青 / 薰衣草紫 / 樱粉点缀），移除看板娘与漫画装饰；管理标签内游戏合并为「一起玩」入口，弹出选择框后再选五子棋或你画我猜；一起听改为舞台活动（切换即停）；公开房间禁止设置密码、私密房间必须设置密码；媒体输入统一为点击触发弹窗；通知全部主题化。

后续可演进方向：第三方插件沙箱与动态加载、更多内置活动（白板、UNO、谁是卧底）、房间空闲回收与多实例水平扩展、P2P 多源种子下载、可选接入 LiveKit SFU 支持更大房间、AI 字幕/总结。

## 开源协议

[Apache-2.0](LICENSE)
