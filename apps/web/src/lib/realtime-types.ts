import type { Message, Room, RoomMember } from "@/lib/api";
import type { ChannelEnvelope } from "@/lib/activity-types";

/** Wire envelope shared with apps/server/internal/realtime. */
export interface WsEnvelope {
  v: number;
  type: string;
  seq?: number;
  ackId?: string;
  roomId?: string;
  ts: number;
  payload?: unknown;
}

/** A sequenced, replayable room event. */
export interface RealtimeEvent {
  seq: number;
  type: string;
  roomId: string;
  ts: number;
  payload: unknown;
}

// ---- Server → client payloads ----

export interface SnapshotPayload {
  seq: number;
  roomId: string;
  serverTime: number;
  onlineUserIds: string[];
  room: Room;
  members: RoomMember[];
  stage?: ChannelEnvelope;
  audio?: ChannelEnvelope;
}

export interface ResumeEventsPayload {
  events: RealtimeEvent[];
  seq: number;
}

export interface PresencePayload {
  userId: string;
}

export interface ChatNewPayload {
  message: Message;
}

export interface MemberPayload {
  member: RoomMember;
}

export interface MemberLeftPayload {
  userId: string;
}

export interface RoomUpdatedPayload {
  room: Room;
}

export interface RoomDeletedPayload {
  roomId: string;
}

export interface AckPayload {
  ok: boolean;
  clientId?: string;
  code?: string;
  message?: string;
}

export interface ErrorPayload {
  code: string;
  message: string;
}

export interface ClockPongPayload {
  t0: number;
  t1: number;
  t2: number;
  serverTime: number;
}

// ---- Client → server payloads ----

export interface ChatSendPayload {
  clientId: string;
  kind: "text";
  text: string;
}

export interface ClockPingPayload {
  t0: number;
}

export interface ResumePayload {
  afterSeq: number;
}

export const WS_EVENT_TYPES = {
  roomSnapshot: "room.snapshot",
  resumeEvents: "resume.events",
  presenceJoined: "presence.joined",
  presenceLeft: "presence.left",
  roomMemberJoined: "room.member.joined",
  roomMemberLeft: "room.member.left",
  roomUpdated: "room.updated",
  roomDeleted: "room.deleted",
  chatNew: "chat.new",
  activityState: "activity.state",
  rtcSignal: "rtc.signal",
  ack: "ack",
  clockPong: "clock.pong",
  error: "error",
} as const;

export const WS_INTENT_TYPES = {
  chatSend: "chat.send",
  clockPing: "clock.ping",
  resume: "resume",
  activityAction: "activity.action",
  rtcSignal: "rtc.signal",
} as const;

export interface RTCSignalRelay {
  fromUserId: string;
  signal: unknown;
}

export interface ActivityActionPayload {
  channel: "stage" | "audio";
  action: string;
  data?: Record<string, unknown>;
  clientId?: string;
}
