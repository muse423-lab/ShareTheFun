# ShareTheFun · 一起玩

> 和喜欢的人，在同一个房间里——一起看、一起听、一起玩、一起聊。

ShareTheFun 是一个自部署的多人实时共享房间：把“一起做任何事”抽象为**同步引擎 + 插件化活动**，文件默认 P2P 直传不落盘，前后端分离，Go 后端 + React 前端。

![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)
![Go](https://img.shields.io/badge/Go-1.26-00ADD8.svg)
![React](https://img.shields.io/badge/React-19-61dafb.svg)
![Status](https://img.shields.io/badge/status-W7%20games%20%2B%20plaza-ff7a59.svg)

## 与 ShareRoom 的差异

| 维度 | ShareRoom | ShareTheFun |
|---|---|---|
| 同步 | 功能各自同步 | 统一同步引擎：服务器权威状态机 + `seq` 事件日志 + 快照 + NTP 式时钟 offset + 时间轴锚点 + 漂移校正 |
| 活动 | 功能写死在页面 | 活动插件协议（协议先行、编译期注册），主舞台 + 后台音频通道 |
| 身份 | 匿名房间 | 账号体系、公开/私密房间、房间广场、三级角色 + 控制者授权 |
| 文件 | 服务端上传存储 | WebRTC DataChannel P2P 直传不落盘；媒体代理只转发不缓存 |
| 后端 | Node 单进程（Express + Socket.IO） | Go 模块化单体（Gin + coder/websocket + pgx/sqlc + go-redis） |
| 工程 | 前后端同仓无契约 | Monorepo + OpenAPI 唯一事实来源，生成 TS/Go 类型，分层测试 + CI |

完整设计决策见 [`docs/DESIGN.md`](docs/DESIGN.md)。

## 当前进度

**W1 已完成**

- [x] Monorepo 脚手架（npm workspaces + Go module）
- [x] PostgreSQL / Redis Docker Compose 开发基础设施
- [x] 账号系统：注册、登录（用户名或邮箱）、退出、`/auth/me`
  - Argon2id 密码哈希、Redis 不透明会话（httpOnly Cookie + 7 天滑动续期）、登录限流、封禁拦截、超管种子账号
- [x] OpenAPI 契约 → 生成 TS 类型与 Go 模型（`npm run gen`）
- [x] 前端：日漫二次元设计系统（墨色粗描边、漫画分镜、网点纸、速度线、原创看板娘）、登录注册页、轻量 i18n 结构
- [x] 单元测试 + GitHub Actions CI

**W2 已完成**

- [x] 房间 REST API：创建（6 位房间码 / 公开或私密 / 密码 / 人数上限 2–8 / 标签）、公开房间广场、我的房间、详情预览、加入、退出（房主离开自动转让，唯一成员离开解散房间）、修改设置、删除
- [x] 实时通道 `/api/v1/ws`（coder/websocket）：房间内单调 `seq` 事件日志、200 条环形缓冲、断线按 `afterSeq` 增量补发或回退快照、`ackId` 应答、`clock.ping/pong` 时钟探测、在线状态、慢消费者踢出、30s Ping
- [x] 聊天：文本消息通过 WebSocket 发送与广播、落库 PostgreSQL、历史分页接口、失败回滚提示
- [x] 前端：房间广场 / 我的房间 / 创建房间弹窗 / 房间码加入 / 房间页（主舞台 + 成员在线状态 + 实时聊天 + 重连状态 + 私密房与公开房加入页）
- [x] 单元测试：Go（auth、room、realtime hub）+ Vitest（i18n、room 事件 reducer）+ 双浏览器 Playwright 手动 E2E 验证

**W3 已完成**

- [x] 同步引擎：WS 时钟探测（四时间戳 NTP 式估计 offset + 最小 RTT 采样）、服务端权威时间轴锚点 `{ pos, serverTime, rate }`（暂停 rate=0 冻结）、客户端漂移校正算法（≤80ms 忽略 / 80–300ms ±3% 调速最多 5s / >300ms 硬跳转）
- [x] 活动协议：`activity.action` 意图 → 控制者校验 → `Apply(state, action)` 状态机 → 带 `seq` 的 `activity.state` 广播 → PG 快照持久化/重启恢复；内置插件编译期注册（服务端 `internal/activity`，前端 `src/activities`）
- [x] 主舞台 + 后台音频通道：`stage`（watch 插件：设置点播/直播源、播放/暂停/±10s/进度条/直播模式、双端同步时间轴读数）与常驻 `audio`（listen 插件：队列增删清、播放/暂停/切歌/seek、空队列自动起播、`track.ended` 自动切歌）
- [x] 权限：房主/管理员/被授权控制者可操作，普通成员只读；`ended`/`track.ended` 允许任意成员上报
- [x] 前端插件注册表（`ActivityPlugin`）、共享 `anchor` 投影函数与漂移决策库、`useRoomRealtime` 暴露 `sendAction / getServerNow / clockOffset`
- [x] 测试：Go（watch/listen 状态机、service 权限/持久化/事件序号）、Vitest（漂移阈值边界、reducer 活动通道）、双浏览器 Playwright E2E（双端读数同步、暂停冻结、seek +10s、重连恢复）

**W4 已完成**

- [x] 真实媒体播放：watch 插件接入 `<video>` + hls.js（HLS/VOD/直播）/ mpegts.js（FLV 直播）/ 原生元素；listen 插件接入 `<audio>`；支持直链 URL 与本地文件上传临时中继
- [x] 本地媒体临时中继：`POST /api/v1/rooms/{code}/relay` 流式落盘到临时目录（类型/大小校验、上传进度），`GET/HEAD /api/v1/relay/{file}` 成员鉴权 + Range/206；TTL 6h 定时清理、房间删除/最后成员离开立即删除
- [x] 媒体代理 `/api/v1/proxy/media`：SSRF 防护（解析 + 拨号双重校验、禁内网/CGNAT/链路本地/组播、逐跳重定向校验、不带凭据）、Range 透传、流式 flush、拒绝 HTML、HLS m3u8 内相对/绝对 URI 与 `URI="..."` 属性全量改写走代理
- [x] 起播门控（ready gate）：起播/切源/切歌时锚点暂存 `now+3000ms`，客户端 `media.ready` 上报，全员就绪提前到 `now+150ms` 并广播，3 秒兜底自然开播；暂停/恢复不重建门控
- [x] 客户端媒体引擎 `hooks/useMediaEngine.ts`：未来锚点暂停等待、`canplay` 上报 ready、400ms 漂移校正循环（死区/±3% 调速/硬跳转）、自动播放被拦截时的点击开启提示、`ended`/`track.ended` 上报
- [x] 测试：Go（relay 保存/过期/清理、mediaproxy IP 封禁/URL 校验/播放列表改写、ready 门控时序）、Vitest（格式识别/代理 URL 构造）、Playwright 双浏览器真实 WAV 播放 E2E（双端偏差 ≤0.02s、暂停冻结、seek +10s、后台音乐与主舞台并行、重连恢复）

**W5 已完成**

- [x] WebRTC P2P mesh（≤8 人）：信令复用房间 WebSocket（`rtc.signal` 点对点转发，无 `seq` 事件日志），全互联、本地媒体变化时发起方重协商（无 glare），支持 bye 清理；被动成员无需麦克风也能接收画面
- [x] 语音频道：加入后默认静音、开麦/静音、关闭/恢复所有人声音、退出语音、麦克风权限/设备错误提示；WebAudio RMS 语音活动检测（本地 + 远端），成员列表“说话中”高亮
- [x] 屏幕共享：`screen` 舞台活动（服务端单演示者约束 + 演示者掉线自动清理）、主持人本地预览与远端观看、浏览器停止共享栏联动结束活动、上行不足（<1.2 Mbps）自动降级 720p/15fps
- [x] ICE 配置 `GET /api/v1/rtc/ice`：STUN/TURN 列表 + coturn REST API 短期 HMAC-SHA1 凭据；`deploy/docker-compose.yml` 加入 coturn 服务与 `deploy/coturn/turnserver.conf`
- [x] 测试：Go（screen 单演示者/掉线清理、turn 凭据、hub 点对点转发）、Playwright 双浏览器 E2E（假麦克风加入静音、双端远端音轨建立、静音/闭麦联动、共享屏幕远端收到 640×360 视频、非控制者无操作权限、停止共享回到空闲舞台、演示者离线自动清场、远端音频清理）

**W6 已完成**

- [x] P2P 文件传输：独立的 `stf-data` DataChannel 文件网格（`ns:"data"` 信令与媒体网格隔离）、按用户 ID 决定发起方避免 glare、64 KiB 分片、背压控制、SHA-256 校验、内存分片断点续传、发送者离线/超时错误与重试；文件字节不落服务端
- [x] 聊天扩展：图片消息（内联预览）、任意文件（下载卡片）、语音消息（`MediaRecorder` 录制 → P2P 内联 `<audio>` 播放）、附件元数据校验（类型/大小/哈希/时长）与落库（`kind ∈ image/file/voice`）
- [x] 表情回应：`message_reactions` 表 + `chat.react` 切换 + `chat.reaction` 广播 + 历史聚合，消息下表情胶囊（自己回应高亮、可点击切换）
- [x] 撤回：`chat.recall`（本人 2 分钟内，软删除 `deleted_at`）+ `chat.recalled` 广播 + 历史过滤；前端仅对自己 2 分钟内的消息显示撤回按钮
- [x] 测试：Go（文件元数据/表情校验、reaction 聚合）、Vitest（reaction/recall reducer）、Playwright 双浏览器 E2E（表情增加/取消、307 KB 多分片文件传输 SHA-256 完全一致、图片远端预览 1440×1000、语音录制与远端内联播放、撤回双端消失）

**W7 已完成**

- [x] 五子棋插件（服务端状态机 + 前端 SVG 棋盘视图）：选座/换座、回合校验、15×15 五连判胜与高亮、平局、认输、重新开局（控制者或对局玩家），观战只读
- [x] 你画我猜插件（服务端状态机 + 前端 Canvas 视图）：加入/积分榜、3 轮轮换画手、服务端随机分类与三选一词、**私有消息 `activity.private` 仅向画手下发候选词/谜底**（公开状态与快照零泄露）、90 秒倒计时与任意成员触发 `timeout`、笔画同步（整笔提交，撤销/清空/画笔颜色粗细/橡皮）、猜词校验与计分（猜中 100+剩余秒数、画手+50）、全员猜中提前结束、轮次切换与结算
- [x] 活动框架扩展：`PrivateStateProvider` 接口 + 点对点私有数据投递，快照/续传后自动重发；`ControlActions` 全关闭以支持游戏内自定义规则（落座/回合/猜词）
- [x] 广场完善：公开房间接口支持 `q` 搜索（名称/简介/标签，ILIKE 转义通配符，OpenAPI 参数 + 前端 250ms 防抖搜索框、清除按钮与搜索空态）
- [x] 测试：Go（五子棋规则/胜负/认输/重开、你画我猜完整 3 轮/计分/超时/私有消息不泄露、service 私有投递隔离）、Playwright 双浏览器 E2E（五子棋双端落子判胜与重开、画手候选词仅画手可见、远端页面不含谜底、画布像素级一致、错误猜测提示、猜中结算与下一轮画手轮换、广场按标签/简介搜索与空态）

**下一步（W8）**：Playwright 冒烟固化、CI、生产部署（Dockerfile / Compose 全栈 / Caddy）、文档与演示。

## 技术栈

| 层 | 选型 |
|---|---|
| 前端 | React 19 · TypeScript · Vite · Tailwind CSS v4 · Radix 原语 · lucide-react · Motion · Zustand · TanStack Query |
| 后端 | Go · Gin · coder/websocket · pgx/v5 + sqlc · go-redis · slog |
| 数据 | PostgreSQL 17 · Redis 7 |
| 实时媒体（W5） | WebRTC P2P Mesh + coturn；信令与 SFU 解耦 |
| 部署（W8） | Docker Compose + Caddy 自动 HTTPS |

## 快速开始

**环境要求**：Go 1.26+、Node.js 24+、Docker Desktop（或任意 Docker + Compose）。

```bash
# 1. 安装前端依赖并生成类型
npm install
npm run gen:ts

# 2. 启动 PostgreSQL + Redis
docker compose -f deploy/docker-compose.yml up -d

# 3. 启动 Go API（:8080，自动执行数据库迁移）
cd apps/server && go run ./cmd/server

# 4. 另开终端启动前端（:5173）
npm run dev:web
```

打开 <http://localhost:5173> 注册账号即可进入。

可选环境变量（完整列表见 `apps/server/.env.example`）：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `8080` | API 端口 |
| `DATABASE_URL` | `postgres://sharethefun:sharethefun@localhost:5432/sharethefun?sslmode=disable` | PostgreSQL 连接串 |
| `REDIS_ADDR` | `localhost:6379` | Redis 地址 |
| `WEB_ORIGIN` | `http://localhost:5173` | CORS / Cookie 允许的前端来源 |
| `COOKIE_SECURE` | `false` | HTTPS 部署时设为 `true` |
| `SUPERADMIN_USERNAME` / `SUPERADMIN_PASSWORD` | 空 | 启动时创建或提升平台超管 |

## 常用命令

| 命令 | 说明 |
|---|---|
| `npm run infra:up` / `npm run infra:down` | 启动 / 停止开发基础设施 |
| `npm run dev:web` | 启动前端开发服务器 |
| `npm run build:web` / `npm run typecheck:web` / `npm run test:web` | 前端构建 / 类型检查 / 单测 |
| `npm run gen` | 重新生成 TS + Go 类型（Go 侧需要 `oapi-codegen`） |
| `cd apps/server && go test ./...` | 后端单测 |
| `cd apps/server && sqlc generate` | 改动 SQL 查询后重新生成数据访问层 |

实时协议细节见 [`docs/PROTOCOL.md`](docs/PROTOCOL.md)。

## 目录结构

```text
├── apps/
│   ├── web/                 # React + TS + Vite 前端
│   └── server/              # Go 后端（模块化单体）
│       ├── cmd/server/      # 入口
│       └── internal/
│           ├── api/         # OpenAPI 生成的 Go 模型
│           ├── auth/        # Argon2id、校验规则
│           ├── config/      # 环境变量配置
│           ├── db/          # pgx/sqlc、迁移
│           ├── httpapi/     # Gin 路由、中间件、处理器
│           └── session/     # Redis 会话
├── packages/shared/         # openapi.yaml（唯一契约）+ 生成的 TS 类型
├── deploy/                  # docker-compose.yml 等部署文件
├── docs/                    # 设计文档
├── scripts/                 # 代码生成脚本
├── tests/e2e/               # Playwright 冒烟（W8）
└── .github/workflows/       # CI
```

## 开源协议

[Apache-2.0](LICENSE)
