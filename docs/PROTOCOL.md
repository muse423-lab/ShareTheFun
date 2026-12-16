# ShareTheFun 实时协议（WebSocket）

入口：`GET /api/v1/ws?room=<房间码>&afterSeq=<可选>`（同源 Cookie 会话认证，必须是房间成员）。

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
| `chat.send` | `{ clientId, kind: "text", text }` | 发送文本消息（1–2000 字符）。服务端落库后广播 `chat.new`，并回 `ack` |
| `clock.ping` | `{ t0 }` | 时钟同步探测，`t0` 为客户端发送时刻（Unix ms） |
| `resume` | `{ afterSeq }` | 主动请求补发事件；缺口过大时返回 `error{code:"resume_unavailable"}` |
| `activity.action` | `{ channel: "stage" \| "audio", action, data, clientId? }` | 活动控制/交互意图。服务端校验成员与控制者权限，应用状态机后广播 `activity.state`，并回 `ack` |

## 服务端 → 客户端（事件与应答）

| type | 带 seq | payload | 说明 |
|---|---|---|---|
| `room.snapshot` | 否（payload 内 `seq`） | `{ seq, roomId, serverTime, onlineUserIds, room, members, stage, audio }` | 全量快照（`stage`/`audio` 为活动通道状态） |
| `resume.events` | 否（payload 内 `seq`） | `{ events: [{seq,type,roomId,ts,payload}], seq }` | 增量补发 |
| `chat.new` | 是 | `{ message }` | 新消息（含发送者本人） |
| `activity.state` | 是 | `{ channel, kind, state, updatedBy, updatedAt }` | 某个活动通道的完整新状态 |
| `presence.joined` | 是 | `{ userId }` | 用户首个连接上线 |
| `presence.left` | 是 | `{ userId }` | 用户最后一个连接断开 |
| `room.member.joined` | 是 | `{ member }` | 成员通过 REST 加入房间 |
| `room.member.left` | 是 | `{ userId }` | 成员离开 |
| `room.updated` | 是 | `{ room }` | 房间设置/房主变更（不含个人 `myRole`） |
| `room.deleted` | 是 | `{ roomId }` | 房间被删除/解散 |
| `ack` | 否 | `{ ok, clientId?, code?, message? }` | 对应 `ackId` 的意图结果 |
| `clock.pong` | 否 | `{ t0, t1, t2, serverTime }` | `t1` 服务端收到时刻，`t2` 服务端发出时刻 |
| `error` | 否 | `{ code, message }` | 协议级错误（如 `unknown_type`、`invalid_json`） |

## 活动协议（W3）

房间有两条活动通道：前台 **stage**（主舞台，同一时间一个活动）与常驻后台 **audio**（`listen`，切舞台不中断）。活动实现 `Activity` 接口（`Kind / NewState / ControlActions / Apply`），内置插件在 `apps/server/internal/activity` 编译期注册，前端插件在 `apps/web/src/activities` 注册，共享同一状态结构。

通道信封：`{ channel, kind, state, updatedBy, updatedAt }`。`stage.kind == ""` 表示空闲舞台，`state` 为 `null`。

### 时间轴锚点

`playback = { status: "idle" | "playing" | "paused", anchor: { pos, serverTime, rate } }`
- `pos`：锚点时刻的媒体位置（秒）；`serverTime`：锚点对应的服务器时间（Unix ms）；`rate`：每秒推进的媒体秒数。
- 播放中 `rate = 1`；暂停/空闲 `rate = 0`（锚点冻结，任意时刻求值都得到 `pos`）。
- 任意客户端在服务器时间 `now` 的目标位置：`target = pos + max(0, now - serverTime) / 1000 × rate`。
- 客户端漂移校正（`apps/web/src/lib/sync-engine.ts`）：`|当前 - 目标| ≤ 80ms` 不管；`80–300ms` 用 `playbackRate ±3%`（最长 5 秒）追平；`> 300ms` 硬跳转对齐。媒体真正播放时的 `ready` 门控（全员就绪或最多 3 秒）随 W4 播放器接入。

### watch（stage）

状态：`{ source: { kind: "vod"|"live", url, title?, duration? }, playback }`

| action | 控制者 | data | 说明 |
|---|---|---|---|
| `source.set` | 是 | `{ url, kind?, title?, duration? }` | 设置视频源并从头开始播放；`url` 仅允许 http/https 或 `/api/v1/relay/` |
| `play` | 是 | — | 从暂停位置继续 / 重新开始 |
| `pause` | 是 | — | 记录当前位置并暂停（直播不支持） |
| `seek` | 是 | `{ position }` | 秒；超过时长时钳制（直播不支持） |
| `ended` | 否（任何成员） | — | 点播结束后回到 idle（直播忽略） |

### listen（audio）

状态：`{ queue: Track[], currentIndex, playback }`，`Track = { id, title, artist?, url, duration?, addedBy? }`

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

### 舞台切换

`activity.action` 且 `channel = "stage"`、`action = "set"`、`data = { kind: "" | "watch" | ... }`（仅控制者）：为空字符串时清空舞台；切换到新活动时由插件 `NewState()` 初始化状态。

### 持久化

每次成功应用动作后，服务端将 `{ stage, audio }` 快照写入 `room_snapshots`（含当时 `seq`）；服务重启或房间首次被访问时自动恢复。连接时 `room.snapshot` 总是携带当前 `stage` 与 `audio`。

## 时钟同步算法

客户端每次探测记录 `t0`，收到 `clock.pong` 时记录本地 `t3`：

```text
offset = ((t1 - t0) + (t2 - t3)) / 2      // 服务器时间 - 本地时间（ms）
rtt    = (t3 - t0) - (t2 - t1)
```

多次采样取 RTT 最小的一组作为当前 `offset`（W3 起用于播放时间轴锚点）。

## 错误码（ack / error）

`invalid_payload`、`unsupported_kind`、`empty_message`、`message_too_long`、`internal_error`、`unknown_type`、`resume_unavailable`、`invalid_json`。HTTP 层错误（未登录 401、非成员 403、房间不存在 404）在握手阶段直接返回对应 HTTP 状态码。
