import type { Message, Room, RoomMember } from "@/lib/api";
import {
  emptyAudioEnvelope,
  emptyStageEnvelope,
  type ChannelEnvelope,
} from "@/lib/activity-types";
import {
  WS_EVENT_TYPES,
  type ChatNewPayload,
  type ActivityPrivatePayload,
  type ChatReactionPayload,
  type ChatRecalledPayload,
  type MemberLeftPayload,
  type MemberPayload,
  type MemberRolePayload,
  type PresencePayload,
  type RealtimeEvent,
  type ResumeEventsPayload,
  type RoomUpdatedPayload,
  type SnapshotPayload,
} from "@/lib/realtime-types";

/**
 * Live room state reconstructed from snapshots and sequenced events.
 * Chat messages are kept separate from the snapshot so a reconnect never
 * loses already-loaded history.
 */
export interface RoomLiveState {
  seq: number;
  room: Room | null;
  members: RoomMember[];
  online: Record<string, true>;
  messages: Message[];
  /** Foreground stage activity state (empty kind = idle stage). */
  stage: ChannelEnvelope;
  /** Background audio channel state (always "listen"). */
  audio: ChannelEnvelope;
  /** Per-channel secret payloads delivered only to this user (no seq). */
  privateData: Partial<Record<"stage" | "audio", { kind: string; data: unknown }>>;
  deleted: boolean;
  hydrated: boolean;
}

export const initialRoomLiveState: RoomLiveState = {
  seq: 0,
  room: null,
  members: [],
  online: {},
  messages: [],
  stage: emptyStageEnvelope,
  audio: emptyAudioEnvelope,
  privateData: {},
  deleted: false,
  hydrated: false,
};

export type RoomLiveAction =
  | { type: "init"; room: Room; members: RoomMember[] }
  | { type: "snapshot"; payload: SnapshotPayload }
  | { type: "resume"; payload: ResumeEventsPayload }
  | { type: "event"; event: RealtimeEvent; advanceSeq?: boolean }
  | { type: "messages.loaded"; messages: Message[] }
  | { type: "private"; payload: ActivityPrivatePayload }
  | { type: "reset" };

/** Merge messages by id, keeping ascending id order. */
export function mergeMessages(existing: Message[], incoming: Message[]): Message[] {
  if (incoming.length === 0) return existing;
  const byId = new Map<number, Message>();
  for (const m of existing) byId.set(m.id, m);
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

function addOnline(online: Record<string, true>, userId: string): Record<string, true> {
  if (online[userId]) return online;
  return { ...online, [userId]: true };
}

function removeOnline(online: Record<string, true>, userId: string): Record<string, true> {
  if (!online[userId]) return online;
  const next = { ...online };
  delete next[userId];
  return next;
}

/** Apply one sequenced server event. Events at or below state.seq are ignored. */
export function applyEvent(state: RoomLiveState, event: RealtimeEvent): RoomLiveState {
  if (event.seq <= state.seq) return state;

  let next: RoomLiveState = { ...state, seq: event.seq };

  switch (event.type) {
    case WS_EVENT_TYPES.chatNew: {
      const { message } = event.payload as ChatNewPayload;
      next.messages = mergeMessages(state.messages, [message]);
      break;
    }
    case WS_EVENT_TYPES.chatReaction: {
      const { messageId, reactions } = event.payload as ChatReactionPayload;
      next.messages = state.messages.map((m) =>
        m.id === messageId ? { ...m, reactions: reactions ?? [] } : m,
      );
      break;
    }
    case WS_EVENT_TYPES.chatRecalled: {
      const { messageId } = event.payload as ChatRecalledPayload;
      next.messages = state.messages.filter((m) => m.id !== messageId);
      break;
    }
    case WS_EVENT_TYPES.presenceJoined: {
      const { userId } = event.payload as PresencePayload;
      next.online = addOnline(state.online, userId);
      next.members = state.members.map((m) =>
        m.userId === userId ? { ...m, online: true } : m,
      );
      break;
    }
    case WS_EVENT_TYPES.presenceLeft: {
      const { userId } = event.payload as PresencePayload;
      next.online = removeOnline(state.online, userId);
      next.members = state.members.map((m) =>
        m.userId === userId ? { ...m, online: false } : m,
      );
      break;
    }
    case WS_EVENT_TYPES.roomMemberJoined: {
      const { member } = event.payload as MemberPayload;
      if (!state.members.some((m) => m.userId === member.userId)) {
        next.members = [...state.members, member];
      }
      if (state.room) {
        next.room = { ...state.room, memberCount: next.members.length };
      }
      break;
    }
    case WS_EVENT_TYPES.roomMemberLeft: {
      const { userId } = event.payload as MemberLeftPayload;
      const wasMember = state.members.some((m) => m.userId === userId);
      if (wasMember) {
        next.members = state.members.filter((m) => m.userId !== userId);
        next.online = removeOnline(state.online, userId);
        if (state.room) {
          next.room = { ...state.room, memberCount: next.members.length };
        }
      }
      break;
    }
    case WS_EVENT_TYPES.roomMemberUpdated: {
      const { userId, role } = event.payload as MemberRolePayload;
      next.members = state.members.map((m) =>
        m.userId === userId ? { ...m, role } : m,
      );
      break;
    }
    case WS_EVENT_TYPES.roomUpdated: {
      const { room } = event.payload as RoomUpdatedPayload;
      if (state.room) {
        next.room = { ...state.room, ...room, myRole: state.room.myRole };
      } else {
        next.room = room;
      }
      break;
    }
    case WS_EVENT_TYPES.roomDeleted: {
      next.deleted = true;
      break;
    }
    case WS_EVENT_TYPES.activityState: {
      const envelope = event.payload as ChannelEnvelope;
      if (envelope.channel === "stage") {
        next.stage = envelope;
      } else if (envelope.channel === "audio") {
        next.audio = envelope;
      }
      break;
    }
    default:
      // Unknown/newer event types still advance seq so replay stays in sync.
      break;
  }
  return next;
}

function onlineFromMembers(members: RoomMember[]): Record<string, true> {
  const online: Record<string, true> = {};
  for (const m of members) {
    if (m.online) online[m.userId] = true;
  }
  return online;
}

export function roomLiveReducer(state: RoomLiveState, action: RoomLiveAction): RoomLiveState {
  switch (action.type) {
    case "reset":
      return initialRoomLiveState;
    case "init":
      return {
        ...state,
        room: action.room,
        members: action.members,
        online: onlineFromMembers(action.members),
        hydrated: true,
      };
    case "snapshot": {
      const p = action.payload;
      const online: Record<string, true> = {};
      for (const id of p.onlineUserIds) online[id] = true;
      return {
        ...state,
        seq: Math.max(state.seq, p.seq),
        room: p.room,
        members: p.members,
        online,
        stage: p.stage ?? state.stage,
        audio: p.audio ?? state.audio,
        privateData: {},
        deleted: false,
        hydrated: true,
      };
    }
    case "resume": {
      let next = state;
      for (const ev of action.payload.events) {
        next = applyEvent(next, ev);
      }
      return { ...next, seq: Math.max(next.seq, action.payload.seq) };
    }
    case "event": {
      const next = applyEvent(state, action.event);
      if (next === state && action.advanceSeq && action.event.seq > state.seq) {
        return { ...state, seq: action.event.seq };
      }
      return next;
    }
    case "messages.loaded":
      return { ...state, messages: mergeMessages(state.messages, action.messages) };
    case "private": {
      const { channel, kind, data } = action.payload;
      if (channel !== "stage" && channel !== "audio") return state;
      return {
        ...state,
        privateData: { ...state.privateData, [channel]: { kind, data } },
      };
    }
    default:
      return state;
  }
}

export function onlineMembers(state: RoomLiveState): RoomMember[] {
  return state.members.filter((m) => state.online[m.userId]);
}
