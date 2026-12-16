# ShareTheFun 设计共识（v1 / 8 周 MVP）

本文档记录已确认的产品与技术决策，作为后续实现与评审的依据。

## 1. 定位

- **一句话**：自部署的多人实时共享房间，把“一起看、一起听、一起玩、一起聊”抽象为**同步引擎 + 插件化活动**，文件默认 P2P 直传不落盘。
- **性质**：个人作品/开源展示为主，兼顾朋友小圈子真实使用；单人 + AI 协作，8 周 MVP，不做商业化。
- **协议**：Apache-2.0。前端视觉（2026-12-17 改版为**二次元冷色调**，布局保持 SyncTV 式宽屏剧场）：夜空深蓝底 `#0B1020`、面板 `#151D3A`、浮层 `#1D2950`，晴空蓝 `#6EA8FF` 为主色、冰青 `#9BE7FF` / 薰衣草紫 `#C4B5FD` / 樱粉 `#FF9ED2` / 薄荷青 `#7CE8D5` 点缀；左侧主舞台 + 右侧「聊天 / 成员 / 管理」标签侧栏 + 顶栏语音胶囊 + 移动端底部标签栏（舞台 / 聊天 / 成员 / 管理）；移除看板娘与漫画装饰，仅保留三叶草图标与冷色光晕；管理标签内活动按钮为 一起看 / 一起听 / 一起玩（弹出小游戏选择框：五子棋 / 你画我猜）/ 共享屏幕 / 结束活动；所有通知使用主题化 Toast / 确认弹窗，禁用浏览器原生弹窗与原生校验气泡。

### 相对 ShareRoom 的差异

| 维度 | ShareRoom | ShareTheFun |
|---|---|---|
| 同步 | 功能各自同步 | 统一同步引擎：服务器权威状态机 + `seq` 事件日志 + 快照 + NTP 式时钟 offset + 时间轴锚点 + 漂移校正 |
| 活动 | 功能内聚在页面 | 活动插件协议（协议先行、内置插件编译期注册），主舞台 + 后台音频通道 |
| 身份 | 匿名房间 | 账号体系（Argon2id + Redis 会话）、公开/私密房间、房间广场、房主/管理员/成员 + 控制者授权 |
| 文件 | 服务端上传存储 | WebRTC DataChannel P2P 直传，不落盘；媒体代理只转发不缓存 |
| 后端 | Node 单进程（Express + Socket.IO） | Go 模块化单体（Gin + coder/websocket + pgx/sqlc + go-redis） |
| 工程 | 前后端同仓无契约 | Monorepo + OpenAPI 唯一事实来源，生成 TS/Go 类型，分层测试 + CI |

## 2. 范围

**v1 做**：账号注册登录；我的房间/房间广场；文本/图片/文件/语音消息/表情回应/2 分钟内撤回；常开语音频道；屏幕共享；一起看（直链 + 本地文件中继 + 直播 HLS/FLV 代理）；一起听歌（后台音频 + 队列点歌 + 控制者）；五子棋、你画我猜；超管极简 `/admin`。

**v1 不做**：抖音/B 站/咪咕流逆向解析；音乐平台 API；好友/私信/关注；AI；Tauri/小程序/原生 App；第三方插件动态加载；>8 人房间；SFU/LiveKit；白板；OAuth（预留接口）。

## 3. 技术栈

- **前端**：React 19 + TypeScript + Vite、Tailwind CSS v4 + shadcn/ui 风格组件（Radix 原语）+ lucide-react + Motion、Zustand + TanStack Query、hls.js、mpegts.js。中文优先 + 轻量 i18n 结构（`src/i18n/zh-CN.ts`）。
- **后端**：Go 1.26（go.mod 声明兼容版本）、Gin、coder/websocket、pgx/v5 + sqlc、go-redis/v9、slog、golang.org/x/crypto/argon2。
- **数据**：PostgreSQL（users / rooms / room_members / messages / room_snapshots / files）、Redis（会话、限流、断线重连、事件总线）。
- **实时媒体**：WebRTC P2P Mesh（≤8 人）+ coturn；信令协议与 SFU 解耦，二期可接 LiveKit。
- **契约**：`packages/shared/openapi.yaml` 生成 `packages/shared/src/api.d.ts` 与 `apps/server/internal/api/types.gen.go`。
- **部署**：Docker Compose（server / web / postgres / redis / coturn / Caddy 自动 HTTPS）；开发期 Windows 本机 Go + Vite，PostgreSQL/Redis 由 Docker 提供。
- **质量**：go test、Vitest、Playwright 双上下文冒烟（W8）、GitHub Actions。

## 4. 核心机制

### 4.1 实时协议
- JSON over WebSocket，信封 `{ v, type, seq, ackId, roomId, ts, payload }`。
- 每房间单调递增 `seq`；客户端发 intent，服务端校验后生成事件广播；服务端保留最近 N 条事件 + 最新快照。
- 重连按 `seq` 增量补发，缺口过大下发完整快照；聊天记录存 PG，默认保留 30 天，用户可清空。
- 房间空闲 15 分钟回收内存态（保留房间记录与聊天）；房主离线满 2 分钟自动转让；成员断线 60 秒宽限。

### 4.2 同步引擎
- 四时间戳 ping-pong 估计客户端与服务器 `offset`。
- 时间轴锚点 `{ pos, serverTime, rate }`；目标位置 `pos + (serverNow - anchor.time) × rate`。
- 偏差 ≤80ms 不管；80–300ms 用 `playbackRate ±3%`（最多 5 秒）追平；>300ms 或 seek/切歌后硬跳转对齐。
- 起播等全员 `ready` 或最多 3 秒。
- 控制者集合（房主、管理员、被授权成员）控制播放/暂停/seek/切歌/切活动；普通成员可点歌入队、发“下一首”提示。

### 4.3 活动与舞台
- 主舞台同一时间一个前台活动；后台音频通道（听歌）不随切活动中断；语音频道独立。
- 内置活动：一起看、一起听、五子棋（回合制状态机）、你画我猜（高频 op 同步 + canvas + 计时计分）。
- 插件协议公开（事件 schema、生命周期、快照/恢复），内置插件在 monorepo 内独立包编译期注册。

### 4.4 媒体
- 语音：入房自动入语音、默认静音、全局静音/闭麦、VAD 高亮；Opus 48kHz 单声道；语音与音乐音量分别可调，不自动 ducking。
- 屏幕共享：1080p/30fps/约 2.5Mbps，上行不足自动降 720p/15fps；系统音频独立音轨；同一时间一位演示者；摄像头 480p/15fps；移动端仅观看/聊天/语音收听。
- 代理 `/proxy/media`：仅 http/https，SSRF 防护（禁内网 IP、限制重定向与 content-type），透传 Range，改写 m3u8 分片，只流式转发不缓存。

### 4.5 文件与聊天
- 文件：DataChannel 分片（约 64KB）、哈希校验、进度、断点续传、TURN 兜底中继；发送者离线后失效，聊天只保留元信息。
- 本地音视频一起看/听：HTTP Range 临时流式中继，房间结束即删；二期可选 P2P 分片种子模式。
- 聊天：文本+emoji、图片、文件、语音消息（MediaRecorder → P2P 内联播放）、系统消息、表情回应、2 分钟内撤回。

### 4.6 账号与权限
- 用户名（3–24 位字母/数字/下划线，大小写不敏感）+ 可选取填邮箱 + 密码（8–72 位），Argon2id，httpOnly Cookie 会话（Redis，7 天滑动续期）。
- 邮箱验证默认关闭、可配 SMTP 开启；OAuth 预留接口。
- 创建与加入房间都必须登录；无游客态。
- 角色：房主 / 管理员 / 成员 + 控制者授权；房主可转让、踢人、禁言、设管理员。
- 平台超管：环境变量种子账号 + 仅超管可见的极简 `/admin`。
- 房间可设公开/私密；公开房间进入房间广场（标签、在线人数、一键加入），私密房间靠房间码/邀请链接。

## 5. 仓库结构

```text
ShareTheFun/
├── apps/
│   ├── web/                # React + TS + Vite
│   └── server/             # Go 模块化单体
│       ├── cmd/server/
│       └── internal/{api,auth,config,db,httpapi,session}
├── packages/shared/        # openapi.yaml + 生成物
├── deploy/                 # docker-compose.yml（后续加入 server/web/caddy/coturn）
├── docs/                   # 设计文档、协议规范、差异对照
├── scripts/                # 代码生成脚本
├── tests/e2e/              # Playwright（W8）
└── .github/workflows/      # CI
```

## 6. 里程碑

| 周 | 交付 |
|---|---|
| W1 | monorepo 脚手架、Compose 基础设施、注册登录、PG 表结构、暖色二次元前端骨架 |
| W2 | 房间创建/加入/广场、WebSocket 协议层（seq/ack/重连）、文本聊天 |
| W3 | 同步引擎（时钟 offset、锚点、事件日志+快照）、活动协议、主舞台+后台音频 |
| W4 | 一起听/一起看（直链 + 临时中继）、HLS/FLV 代理、漂移校正 |
| W5 | P2P mesh 语音、屏幕共享、coturn、控制者权限 |
| W6 | P2P 文件、图片、语音消息、表情回应、撤回 |
| W7 | 五子棋、你画我猜插件、广场完善 |
| W8 | Playwright 冒烟、CI、部署脚本、文档、演示录屏与差异对照 |
