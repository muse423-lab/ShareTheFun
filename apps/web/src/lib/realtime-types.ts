import type { Message, Room, RoomMember } from "@/lib/api";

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
  ack: "ack",
  clockPong: "clock.pong",
  error: "error",
} as const;

export const WS_INTENT_TYPES = {
  chatSend: "chat.send",
  clockPing: "clock.ping",
  resume: "resume",
} as const;
