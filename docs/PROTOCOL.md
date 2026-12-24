# ShareTheFun 实时协议（WebSocket）

入口：`GET /api/v1/ws?room=<房间码>&afterSeq=<可选>&token=<JWT>`（JWT 认证；浏览器 WebSocket 无法设置请求头时也可用 `Authorization: Bearer <token>`，必须是房间成员）。

- 消息统一为 UTF-8 JSON 文本帧，信封格式：

```json
{
  "v": 1,
  "type": "chat.send",
  "seq": 12,
  "ackId": "uuid-可选",
  "roomId": "uuid-可选",
  "ts": 1765000000000,
  "payload": {}
}
```

- `seq`：仅服务端事件携带，房间内单调递增，从 1 开始。
- `ackId`：客户端意图可选携带；服务端用同 `ackId` 的 `ack` 帧应答。
- `ts`：Unix 毫秒时间戳。

## 连接与重连

1. **首次连接**（不带 `afterSeq`）：服务端在加入在线集合后直接下发 `room.snapshot`（含成员、在线列表、当前 `seq`、服务器时间）。
2. **重连**（带 `afterSeq=<上次收到的 seq>`）：
   - 若缺口仍在房间事件环形缓冲（最近 200 条）内：下发 `resume.events`（`seq > afterSeq` 的全部事件）。
   - 否则：回退为下发完整 `room.snapshot`。
3. 客户端对事件必须按 `seq` 去重：`seq <= 本地已应用 seq` 的事件直接忽略（重连瞬间快照与实时事件可能重叠）。
4. 所有事件（聊天、在线状态、成员变化、房间设置、后续活动事件）共用同一 `seq` 序列；未知事件类型也要推进 `seq`。
5. 服务端每 30 秒发送 WebSocket Ping；发送缓冲满（慢消费者）或超时会断开连接，客户端用指数退避（0.5s → 8s，最多 8 次）重连并带 `afterSeq` 补发。

## 客户端 → 服务端（意图）

| type | payload | 说明 |
|---|---|---|
| `chat.send` | `{ clientId, kind, text?, file? }` | 发送消息。`kind = "text"` 时 `text` 为 1–2000 字符；`kind ∈ image/file/voice` 时 `file = { id, name, size, mime, sha256, durationMs? }` 为附件元数据（文件字节只走 P2P，服务端只落库元数据）。落库后广播 `chat.new` 并回 `ack` |
| `chat.react` | `{ messageId, emoji }` | 切换当前用户对消息的 emoji 回应（已有则移除、无则添加）。广播 `chat.reaction` 并回 `ack` |
| `chat.recall` | `{ messageId }` | 撤回自己 2 分钟内的消息（服务端校验发送者与时间窗口）。广播 `chat.recalled` 并回 `ack` |
| `clock.ping` | `{ t0 }` | 时钟同步探测，`t0` 为客户端发送时刻（Unix ms） |
| `resume` | `{ afterSeq }` | 主动请求补发事件；缺口过大时返回 `error{code:"resume_unavailable"}` |
| `activity.action` | `{ channel: "stage" \| "audio", action, data, clientId? }` | 活动控制/交互意图。服务端校验成员与控制者权限，应用状态机后广播 `activity.state`，并回 `ack` |
| `activity.action`（`action: "media.ready"`） | `{ channel: "stage" \| "audio" }` | 任意成员：本端媒体已可播放，用于起播门控（见下文） |
| `rtc.signal` | `{ toUserId, signal }` | WebRTC 信令（offer / answer / candidate / bye），服务端点对点转发给目标用户的全部连接，不进入 `seq` 事件日志 |

## 服务端 → 客户端（事件与应答）

| type | 带 seq | payload | 说明 |
|---|---|---|---|
| `room.snapshot` | 否（payload 内 `seq`） | `{ seq, roomId, serverTime, onlineUserIds, room, members, stage, audio }` | 全量快照（`stage`/`audio` 为活动通道状态） |
| `resume.events` | 否（payload 内 `seq`） | `{ events: [{seq,type,roomId,ts,payload}], seq }` | 增量补发 |
| `chat.new` | 是 | `{ message }` | 新消息（含发送者本人；`message.reactions` 初始为 `[]`） |
| `chat.reaction` | 是 | `{ messageId, reactions: [{ emoji, userIds }] }` | 该消息最新的完整回应集合 |
| `chat.recalled` | 是 | `{ messageId }` | 消息已撤回（客户端从列表移除） |
| `activity.state` | 是 | `{ channel, kind, state, updatedBy, updatedAt }` | 某个活动通道的完整新状态 |
| `activity.private` | 否 | `{ channel, kind, data }` | 点对点下发的活动私有数据（如画手专属的候选词/谜底），无 `seq`，连接快照/续传后服务端会自动重发 |
| `rtc.signal` | 否 | `{ fromUserId, signal }` | 点对点转发的 WebRTC 信令（仅目标用户的连接会收到） |
| `presence.joined` | 是 | `{ userId }` | 用户首个连接上线 |
| `presence.left` | 是 | `{ userId }` | 用户最后一个连接断开 |
| `room.member.joined` | 是 | `{ member }` | 成员通过 REST 加入房间 |
| `room.member.left` | 是 | `{ userId }` | 成员离开 |
| `room.member.updated` | 是 | `{ userId, role }` | 成员角色变化（管理员任免、房主转让） |
| `room.kicked` | 否 | `{ roomId }` | 当前用户被移出房间，仅通知目标用户的连接 |
| `notification.new` | 否 | `{ notification }` | 站内新通知，投递给目标用户当前在所有房间的全部连接；客户端也可通过 REST 轮询兜底 |
| `room.updated` | 是 | `{ room }` | 房间设置/房主变更（不含个人 `myRole`） |
| `room.deleted` | 是 | `{ roomId }` | 房间被删除/解散 |
| `ack` | 否 | `{ ok, clientId?, code?, message? }` | 对应 `ackId` 的意图结果 |
| `clock.pong` | 否 | `{ t0, t1, t2, serverTime }` | `t1` 服务端收到时刻，`t2` 服务端发出时刻 |
| `error` | 否 | `{ code, message }` | 协议级错误（如 `unknown_type`、`invalid_json`） |

## 活动协议（W3）

协议层保留两条活动通道：**stage**（主舞台，同一时间一个活动）与 **audio**（早期常驻后台音频通道）。**2026-12-17 前端改版后，所有内置活动（`watch` / `listen` / `screen` / `draw` / `gomoku`）均运行在 `stage` 上：`listen` 作为独立舞台活动运行，切换到其他舞台活动或结束活动时旧状态被丢弃——音乐立即停止、队列清空；`audio` 通道保留在快照与事件协议中仅作兼容，前端不再渲染后台音乐。** 活动实现 `Activity` 接口（`Kind / NewState / ControlActions / Apply`），内置插件在 `apps/server/internal/activity` 编译期注册，前端插件在 `apps/web/src/activities` 注册，共享同一状态结构。

通道信封：`{ channel, kind, state, updatedBy, updatedAt }`。`stage.kind == ""` 表示空闲舞台，`state` 为 `null`。

### 时间轴锚点

`playback = { status: "idle" | "playing" | "paused", anchor: { pos, serverTime, rate } }`
- `pos`：锚点时刻的媒体位置（秒）；`serverTime`：锚点对应的服务器时间（Unix ms）；`rate`：每秒推进的媒体秒数。
- 播放中 `rate = 1`；暂停/空闲 `rate = 0`（锚点冻结，任意时刻求值都得到 `pos`）。
- 任意客户端在服务器时间 `now` 的目标位置：`target = pos + max(0, now - serverTime) / 1000 × rate`。
- 客户端漂移校正（`apps/web/src/lib/sync-engine.ts`，由 `hooks/useMediaEngine.ts` 每 400ms 执行）：`|当前 - 目标| ≤ 80ms` 不管；`80–300ms` 用 `playbackRate ±3%`（最长 5 秒，偏差回落死区后提前恢复 1.0）；`> 300ms` 硬跳转对齐。
- 锚点 `serverTime` 可以位于未来（起播门控）：在 `now < serverTime` 期间 `target` 恒为 `pos`，客户端把媒体暂停停在该位置，等到服务器时间到达后再开始播放。

### 起播门控（ready gate，W4）

当某通道**从 idle 开始播放**或**切换到不同内容**（watch 的 `kind|url` 变化、listen 的当前曲目 ID 变化）时：

1. 服务端在应用动作时把锚点暂存在 `serverTime = now + 3000ms`（`status` 仍为 `playing`，`rate = 1`，位置为起播位置），并建立门控。
2. 客户端看到未来锚点后加载媒体；可播放时（原生 `canplay` / HLS `MANIFEST_PARSED` / FLV `MEDIA_INFO`，或元素已处于可播放状态）发送 `activity.action { channel, action: "media.ready" }`。
3. 当**所有当前在线成员**都已上报 ready，服务端把 `anchor.serverTime` 提前到 `now + 150ms`，广播新的 `activity.state`，客户端随之一起开始。
4. 若 3 秒内未集齐，锚点到点自然开始播放（无需再广播）。
5. 从 `paused` 恢复播放、seek、暂停等控制动作不新建门控；新的控制动作会取消旧门控。重复/过期的 `media.ready` 会被忽略。

### watch（stage）

状态：`{ source: { kind: "vod"|"live", url, title?, duration? }, playback }`

| action | 控制者 | data | 说明 |
|---|---|---|---|
| `source.set` | 是 | `{ url, kind?, title?, duration? }` | 设置视频源并从头开始播放；`url` 仅允许 http/https 或 `/api/v1/relay/`（本地临时中继） |
| `play` | 是 | — | 从暂停位置继续 / 重新开始 |
| `pause` | 是 | — | 记录当前位置并暂停（直播不支持） |
| `seek` | 是 | `{ position }` | 秒；超过时长时钳制（直播不支持） |
| `ended` | 否（任何成员） | — | 点播结束后回到 idle（直播忽略） |

### listen（audio，亦作为 stage 活动运行）

状态：`{ queue: Track[], currentIndex, playback }`。当前前端以 `activity.action { channel: "stage", action: "set", data: { kind: "listen" } }` 启动「一起听」，其余动作同样发往 `stage` 通道；切换舞台活动即重置状态并停止播放。，`Track = { id, title, artist?, url, duration?, addedBy? }`

| action | 控制者 | data | 说明 |
|---|---|---|---|
| `queue.add` | 是 | `{ title, artist?, url, duration? }` | 入队；队列原本为空时自动从第一首开始播放 |
| `queue.remove` | 是 | `{ trackId }` | 移除；若移除当前曲目自动切到下一首或回到 idle |
| `queue.clear` | 是 | — | 清空并停止 |
| `play` | 是 | `{ index? }` | 指定索引从头播放；不指定时从暂停/空闲恢复 |
| `pause` | 是 | — | 冻结当前位置 |
| `seek` | 是 | `{ position }` | 秒；按歌曲时长钳制 |
| `next` / `prev` | 是 | — | 切歌；`prev` 播放超过 3 秒时重播当前曲 |
| `track.ended` | 否（任何成员） | `{ trackId }` | 当前曲目自然结束：前进到下一首或回到 idle；重复/过期上报被忽略 |

### screen（stage，W5）

状态：`{ presenterId, presenterName, title?, startedAt }`；`presenterId == ""` 表示已挂载但尚无人共享。媒体流本身走 WebRTC P2P mesh，服务端只做单演示者约束与掉线清理。

| action | 控制者 | data | 说明 |
|---|---|---|---|
| `start` | 是 | `{ title? }` | 登记当前控制者为演示者；已有演示者时返回 `screen_busy` |
| `stop` | 是 | — | 清空演示者（无演示者时为 no-op）；前端停止共享时通常直接 `stage.set { kind: "" }` 结束该活动 |

- 当演示者的最后一个 WebSocket 连接断开（`presence.left` 触发）时，服务端自动把舞台重置为空闲并广播 `activity.state`。
- 切换舞台到其他活动（`stage.set`）会同时丢弃 screen 状态。

### gomoku（stage，W7）

状态：`{ board[15][15] (0 空/1 黑/2 白), turn, players: { black?, white? }, status: "waiting"|"playing"|"won"|"draw", winner?, winningLine?, lastMove?, moveCount, startedAt? }`。所有动作对成员开放（`ControlActions` 全部为 false），由插件内部校验身份与轮次。

| action | data | 规则 |
|---|---|---|
| `seat` | `{ color: "black"\|"white" }` | 抢占座位（已被他人占据返回 `seat_taken`）；可换座；两座坐满自动进入 `playing`，黑先 |
| `move` | `{ r, c }` | 必须是当前回合的入座玩家、落点为空且在 15×15 内；五连（横/竖/斜，≥5）即胜并记录 `winningLine`，棋盘满则平局，否则轮换 |
| `resign` | — | 入座玩家认输，对方获胜 |
| `restart` | — | 控制者或入座玩家清空棋盘重新开始（保留座位） |

### draw（stage，W7 · 你画我猜）

状态：`{ phase: "lobby"|"choosing"|"drawing"|"roundEnd"|"ended", round, totalRounds(3), drawerId?, drawerName?, players[], scores{userId:points}, guessedUserIds[], category?, wordLength?, wordMask?, revealedWord?, startsAt?, endsAt?, strokes[{id, points[[x,y]...], color, width}], notices[{id,text,at}] }`。画布坐标系 `1000×750`，`#RRGGBB` 颜色，笔画宽度 ≤40，单笔 1–200 点、整轮最多 600 笔。

**谜底保密**：谜底与候选词保存在服务端插件的未导出字段中，**不会**出现在 `activity.state` / 快照里；`choosing` 阶段仅向画手点对点发送 `activity.private { data: { candidates } }`，`drawing` 阶段向画手发送 `{ word, category }`。前端只有在当前阶段结束时才通过 `revealedWord` 公开答案。

| action | 规则 |
|---|---|
| `join` | 任意成员加入玩家列表并初始化积分（幂等，上限 12 人） |
| `start` | 仅控制者；`lobby`/`ended` 阶段且玩家 ≥2 时重置积分并开始第 1 轮；画手按 `players[(round-1) % n]` 轮换，随机选一个分类与 3 个候选词（阶段 `choosing`） |
| `choose` `{ word }` | 仅当前画手且 `word` 必须在候选词中；进入 `drawing`，设置 `wordMask`（每个字一个 `＿`）、`endsAt = now + 90s` |
| `stroke` `{ points, color, width }` | 仅画手且在 `drawing` 阶段；客户端在抬笔时提交整笔（低延迟本地预览 + 待确认缓存，服务端状态回包后对齐） |
| `undo` / `clear` | 仅画手，撤销最后一笔 / 清空画布 |
| `guess` `{ text }` | 已加入且非画手的玩家；大小写不敏感完全匹配才算正确（错误返回 `wrong_guess`，不广播）。猜中得分 `100 + 剩余秒数`，画手 `+50`；全部非画手玩家都猜中则立即 `roundEnd` 并公开 `revealedWord` |
| `timeout` | 任意成员；仅在 `now >= endsAt` 且处于 `drawing` 时把阶段置为 `roundEnd` 并公开答案（客户端定时器到点触发，服务端做幂等校验） |
| `next` | 仅控制者；`roundEnd` 时进入下一轮或（最后一轮后）`ended`，并写入最高分总结 |

### 舞台切换

`activity.action` 且 `channel = "stage"`、`action = "set"`、`data = { kind: "" | "watch" | ... }`（仅控制者）：为空字符串时清空舞台；切换到新活动时由插件 `NewState()` 初始化状态。

### 持久化

每次成功应用动作后，服务端将 `{ stage, audio }` 快照写入 `room_snapshots`（含当时 `seq`）；服务重启或房间首次被访问时自动恢复。连接时 `room.snapshot` 总是携带当前 `stage` 与 `audio`。

## 媒体代理与房间本地文件中继（W4）

### 媒体代理 `GET /api/v1/proxy/media?url=<绝对地址>`

- 需要登录会话；仅允许 `http` / `https`，拒绝携带凭据（userinfo）的 URL。
- SSRF 防护：校验阶段解析域名，拒绝回环、私网、链路本地、未指定、组播、CGNAT（100.64.0.0/10）、基准测试网段（198.18.0.0/15）与 IPv4 映射地址；拨号器按校验过的 IP 直连以防 DNS rebinding；重定向最多 5 次且逐跳重新校验；上游只走直连（不走环境代理）。
- `Range` 请求头透传上游；响应状态与 `Content-Length`、`Content-Range`、`Accept-Ranges`、`Last-Modified`、`ETag` 透传；响应带 `Cache-Control: no-store` 与 `X-Content-Type-Options: nosniff`；HTML 响应（`text/html` / `application/xhtml`）一律拒绝（502 `unsupported_content`）。
- 流式转发：32 KiB 缓冲边读边 flush，不缓存、不落盘，适合 FLV 直播长连接。
- HLS/M3U 播放列表（`Content-Type` 含 `mpegurl`/`m3u8`，或最终 URL 路径以 `.m3u8`/`.m3u` 结尾）：读取整份播放列表（上限 4 MiB），把每个 URI 行以及注释行中的 `URI="..."` 属性解析为绝对地址（相对于重定向后的最终 URL）并改写为 `/api/v1/proxy/media?url=<url-encoded 绝对地址>`；`data:`、`skd:` 等非 http(s) 引用保持不变；返回 `Content-Type: application/vnd.apple.mpegurl; charset=utf-8`。由于 m3u8 内所有分片/密钥/子列表都已被改写，播放器后续请求会继续经过代理。

### 房间本地文件中继

| 接口 | 说明 |
|---|---|
| `POST /api/v1/rooms/{code}/relay` | 房间成员上传本地音视频（multipart 字段 `file`）。仅接受 `audio/*`、`video/*`、`application/ogg`，或带音视频扩展名的 `application/octet-stream`；默认上限 1 GiB（`RELAY_MAX_BYTES`，可配）。流式写入 `RELAY_DIR`（默认 `<系统临时目录>/sharethefun-relay`），返回 `{ id, url, name, size, mime }`，`url` 形如 `/api/v1/relay/<uuid>.<ext>`（保留扩展名供播放器识别格式）。 |
| `GET` / `HEAD /api/v1/relay/{file}` | 仅该文件所属房间的成员可访问；基于 `http.ServeContent` 支持 `Range`（206 / Content-Range / Accept-Ranges）与条件请求；响应带 `Content-Type`、`Content-Disposition: inline`、`Cache-Control: private, max-age=3600`。 |

生命周期：文件**没有过期时间**；元数据以 `<id>.meta.json` 与文件一同持久化在 `RELAY_DIR`，服务重启后自动恢复；房间被删除或最后一名成员离开时立即删除该房间全部中继文件；启动时根据数据库清理已不存在房间的孤儿文件。

## WebRTC 语音与屏幕共享（W5）

- **拓扑**：房间内全互联 P2P mesh（上限 8 人），媒体不经过服务端，只有信令走既有 WebSocket 的 `rtc.signal` 点对点转发。上线成员列表来自 `room.snapshot` 的 `onlineUserIds` 与 `presence.joined/left` 事件。
- **发起方**：每当本地媒体集合变化（加入/退出语音、开始/停止屏幕共享），该客户端对当前在线其他成员**关闭旧连接并重新发起 offer**（携带本地麦克风音轨与/或屏幕视频轨+系统音频轨）。其余成员收到 offer 时新建连接、按需挂载自己的本地轨道（无麦克风时自动 recvonly），回 answer；不会产生 offer 冲突（glare）。
- **被动观看**：未加入语音的成员也会回应 offer，因此无需麦克风权限即可接收屏幕画面与语音；加入语音时重新作为发起方 renegotiate。
- **bye**：退出语音/停止共享且无剩余本地媒体时向各 peer 发送 `{type:"bye"}` 并关闭连接；对方关闭对应连接并清理远端音频元素与画面。
- **ICE**：客户端从 `GET /api/v1/rtc/ice` 获取 `iceServers`（见下），包含 STUN 列表（可选）和带短期凭据的 TURN；TURN 使用 coturn REST API 约定：`username = "<过期 Unix 秒>:<userId>"`，`credential = base64(HMAC-SHA1(static-auth-secret, username))`。
- **语音频道**：`getUserMedia({audio:{echoCancellation,noiseSuppression,autoGainControl,channelCount:1}})`；加入后默认静音（所有本地音轨 `enabled=false`，远端仍能收到静音轨），点击开麦/静音切换 `enabled`；“关闭所有人声音”将远端音频元素静音并停止语音活动检测；语音活动检测基于 WebAudio `AnalyserNode` RMS（本地与远端流各一个分析器，250ms 周期，阈值 0.03），用于成员列表“说话中”高亮。
- **屏幕共享**：`getDisplayMedia({video:{width:1920,height:1080,frameRate:30}, audio:true})`；同一时间仅一位演示者；如果任意 peer 的 `outbound-rtp` 视频 `availableOutgoingBitrate < 1.2 Mbps`，演示者自动 `applyConstraints` 降级到 720p/15fps；浏览器“停止共享”栏触发视频轨 `onended` 时自动结束舞台活动。

### ICE 配置 `GET /api/v1/rtc/ice`

需登录。返回 `{ iceServers: [{ urls, username?, credential? }] }`：STUN 条目来自 `STUN_URLS`（默认 `stun:localhost:3478`），TURN 条目来自 `TURN_URLS`（默认 `turn:localhost:3478?transport=udp,turn:localhost:3478?transport=tcp`），`TURN_SECRET` 默认 `sharethefun-dev-secret`（与 `deploy/coturn/turnserver.conf` 一致，生产环境务必修改），凭据有效期 `TURN_TTL`（默认 1h）。开发环境 coturn 已包含在 `deploy/docker-compose.yml` 中。

## 消息扩展：附件、回应与撤回（W6）

### 消息类型与附件元数据

- `kind`: `text` | `image` | `file` | `voice` | `system`。附件消息的 `content.file` 字段：
  `{ id, name, size, mime, sha256, durationMs? }`。
- 校验规则：`id` 为 8–64 位 `[A-Za-z0-9_-]`（客户端生成 UUID）；`name` 1–200 字符；`size` 1 B–512 MiB；`mime` 非空且不含换行，`image` 必须以 `image/` 开头、`voice` 必须以 `audio/` 开头；`sha256` 为 64 位小写十六进制；`durationMs` 0–10 分钟（语音）。
- 撤回：`messages.deleted_at` 软删除；仅发送者本人且 `created_at` 在 2 分钟内；历史接口与 `chat.new` 均不返回已撤回消息；`chat.recall` 返回 `recall_expired` / `forbidden` 等错误码。
- 表情回应：`message_reactions(message_id, user_id, emoji)`，主键 `(message_id, user_id, emoji)`，同用户同表情再次点击即取消；emoji 去空白后 1–16 个字符且不超过 64 字节。历史消息接口按消息聚合返回 `reactions: [{ emoji, userIds }]`。

### P2P 文件传输（WebRTC DataChannel）

文件字节**从不经过服务端**，仅在成员浏览器之间通过独立的 DataChannel 传输（与语音/屏幕共享的媒体连接分开，信令复用 `rtc.signal`，但所有消息带 `ns: "data"`，媒体侧消息带 `ns: "media"`，互不干扰）：

1. **按需建连**：需要向某成员发送或拉取文件时才建立数据连接。为避免 offer 冲突，按用户 ID 字典序决定发起方：较小 ID 的一方创建 `RTCPeerConnection`（ICE 配置来自 `/api/v1/rtc/ice`，TURN 兜底中继）与有序 DataChannel `stf-data` 并发送 `offer`；较大 ID 的一方若需要连接则发送 `{type:"request"}` 请对方发起，并等待 `ondatachannel`。连接/应答超时 12 秒。不再需要时发送 `{type:"bye"}` 关闭。
2. **通道帧格式**：文本帧为 JSON 控制消息；二进制帧为文件分片（64 KiB）。每个 peer 同一方向同一时刻只传输一个文件，控制消息与分片按序发送；发送端 `bufferedAmount > 4 MiB` 时等待 `bufferedamountlow`（阈值 1 MiB）实现背压。
3. **拉取流程**（接收方驱动，天然支持断点续传）：
   - 接收方：`{t:"request", transferId, fileId, offset}` — `offset` 为本地已缓存的分片字节数；
   - 发送方校验本地仍持有该文件（`localFiles`，页面刷新或离开后丢失）：成功回 `{t:"start", transferId, fileId, name, size, mime, sha256, offset}` 随后从 `offset` 开始顺序发送分片，结束发 `{t:"end", transferId}`；找不到文件回 `{t:"deny", transferId}`（对方显示“发送者不在线或文件已失效”）。
   - 接收方按 `total = meta.size` 累计字节，达到后拼接、计算 SHA-256 与元数据比对，通过才生成 Blob URL（图片内联预览、语音内联播放、文件提供下载链接），并回 `{t:"done", transferId}`；校验失败报 `file.error.hash`。
   - 连接中断时接收方按 `fileId` 保留已收分片；用户再次点击下载/重试会携带当前 `offset` 续传。
4. **离线语义**：发送者离线、刷新或关闭页面后文件不可再下载；聊天记录仅保留元数据用于展示。接收方请求 12 秒无响应超时报错。
5. 本地发送文件在发送前计算 SHA-256 并注册到内存 `localFiles`，发送者自己的消息直接使用本地 Blob URL 预览。

## 时钟同步算法

客户端每次探测记录 `t0`，收到 `clock.pong` 时记录本地 `t3`：

```text
offset = ((t1 - t0) + (t2 - t3)) / 2      // 服务器时间 - 本地时间（ms）
rtt    = (t3 - t0) - (t2 - t1)
```

多次采样取 RTT 最小的一组作为当前 `offset`（W3 起用于播放时间轴锚点）。

## 错误码（ack / error）

`invalid_payload`、`unsupported_kind`、`empty_message`、`message_too_long`、`internal_error`、`unknown_type`、`resume_unavailable`、`invalid_json`。HTTP 层错误（未登录 401、非成员 403、房间不存在 404）在握手阶段直接返回对应 HTTP 状态码。
