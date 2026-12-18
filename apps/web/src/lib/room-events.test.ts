import { describe, expect, it } from "vitest";
import type { Message, Room, RoomMember } from "@/lib/api";
import {
  initialRoomLiveState,
  mergeMessages,
  roomLiveReducer,
  type RoomLiveState,
} from "@/lib/room-events";
import type { RealtimeEvent } from "@/lib/realtime-types";

const room: Room = {
  id: "room-1",
  code: "ABC234",
  name: "测试房间",
  description: "",
  visibility: "public",
  ownerId: "u1",
  ownerName: "alice",
  hasPassword: false,
  maxMembers: 8,
  memberCount: 2,
  onlineCount: 1,
  tags: [],
  themeColor: "#c4b5fd",
  createdAt: "2026-01-01T00:00:00Z",
  lastActiveAt: "2026-01-01T00:00:00Z",
  myRole: "member",
};

function member(userId: string, displayName: string, online = false): RoomMember {
  return {
    userId,
    username: displayName,
    displayName,
    avatarUrl: null,
    role: "member",
    isController: false,
    online,
    joinedAt: "2026-01-01T00:00:00Z",
  };
}

function message(id: number, text: string, userId = "u1"): Message {
  return {
    id,
    roomId: room.id,
    userId,
    username: "alice",
    displayName: "alice",
    avatarUrl: null,
    kind: "text",
    content: { text },
    createdAt: "2026-01-01T00:00:00Z",
    reactions: [],
  };
}

function event(seq: number, type: string, payload: unknown): RealtimeEvent {
  return { seq, type, roomId: room.id, ts: 0, payload };
}

function baseState(): RoomLiveState {
  return roomLiveReducer(initialRoomLiveState, {
    type: "init",
    room,
    members: [member("u1", "alice", true), member("u2", "bob")],
  });
}

describe("roomLiveReducer", () => {
  it("applies snapshot and drops stale events", () => {
    let state = baseState();
    state = roomLiveReducer(state, {
      type: "snapshot",
      payload: { seq: 5, roomId: room.id, serverTime: 0, onlineUserIds: ["u1"], room, members: state.members },
    });
    expect(state.seq).toBe(5);

    // A queued live event with seq <= snapshot seq must be ignored.
    state = roomLiveReducer(state, {
      type: "event",
      event: event(4, "chat.new", { message: message(1, "stale") }),
    });
    expect(state.messages).toHaveLength(0);
    expect(state.seq).toBe(5);
  });

  it("appends chat messages once and keeps id order", () => {
    let state = baseState();
    state = roomLiveReducer(state, {
      type: "event",
      event: event(1, "chat.new", { message: message(2, "second") }),
    });
    state = roomLiveReducer(state, {
      type: "event",
      event: event(2, "chat.new", { message: message(1, "first") }),
    });
    state = roomLiveReducer(state, {
      type: "event",
      event: event(3, "chat.new", { message: message(2, "second") }),
    });
    expect(state.messages.map((m) => m.id)).toEqual([1, 2]);
    expect(state.seq).toBe(3);
  });

  it("tracks presence and membership changes", () => {
    let state = baseState();
    state = roomLiveReducer(state, { type: "event", event: event(1, "presence.joined", { userId: "u2" }) });
    expect(state.online.u2).toBe(true);
    expect(state.members.find((m) => m.userId === "u2")?.online).toBe(true);

    state = roomLiveReducer(state, { type: "event", event: event(2, "presence.left", { userId: "u2" }) });
    expect(state.online.u2).toBeUndefined();

    state = roomLiveReducer(state, {
      type: "event",
      event: event(3, "room.member.joined", { member: member("u3", "carol", true) }),
    });
    expect(state.members).toHaveLength(3);
    expect(state.room?.memberCount).toBe(3);

    state = roomLiveReducer(state, { type: "event", event: event(4, "room.member.left", { userId: "u2" }) });
    expect(state.members.map((m) => m.userId)).toEqual(["u1", "u3"]);
    expect(state.room?.memberCount).toBe(2);
  });

  it("merges room.updated while preserving myRole", () => {
    let state = baseState();
    state = roomLiveReducer(state, {
      type: "event",
      event: event(1, "room.updated", { room: { ...room, name: "新名字", myRole: null } }),
    });
    expect(state.room?.name).toBe("新名字");
    expect(state.room?.myRole).toBe("member");
  });

  it("replays resume events up to the reported seq", () => {
    let state = baseState();
    state = roomLiveReducer(state, {
      type: "resume",
      payload: {
        seq: 3,
        events: [
          event(1, "chat.new", { message: message(1, "hello") }),
          event(2, "presence.joined", { userId: "u2" }),
          event(3, "room.deleted", { roomId: room.id }),
        ],
      },
    });
    expect(state.seq).toBe(3);
    expect(state.messages).toHaveLength(1);
    expect(state.online.u2).toBe(true);
    expect(state.deleted).toBe(true);
  });

  it("marks room deleted and advances seq for unknown events", () => {
    let state = baseState();
    state = roomLiveReducer(state, {
      type: "event",
      event: event(7, "activity.started", { foo: 1 }),
      advanceSeq: true,
    });
    expect(state.seq).toBe(7);
    state = roomLiveReducer(state, { type: "event", event: event(8, "room.deleted", { roomId: room.id }) });
    expect(state.deleted).toBe(true);
  });

  it("applies activity.state events and snapshot activity channels", () => {
    let state = baseState();
    // Snapshot carries initial stage/audio state.
    state = roomLiveReducer(state, {
      type: "snapshot",
      payload: {
        seq: 2,
        roomId: room.id,
        serverTime: 0,
        onlineUserIds: ["u1"],
        room,
        members: state.members,
        stage: { channel: "stage", kind: "", state: null, updatedAt: 0 },
        audio: { channel: "audio", kind: "listen", state: { queue: [], currentIndex: -1 }, updatedAt: 0 },
      },
    });
    expect(state.audio.kind).toBe("listen");

    // Stage switches to watch.
    state = roomLiveReducer(state, {
      type: "event",
      event: event(3, "activity.state", {
        channel: "stage",
        kind: "watch",
        state: { source: { kind: "vod", url: "https://example.com/a.mp4" }, playback: { status: "playing", anchor: { pos: 0, serverTime: 1, rate: 1 } } },
        updatedBy: "alice",
        updatedAt: 1,
      }),
    });
    expect(state.stage.kind).toBe("watch");
    expect((state.stage.state as { source: { url: string } }).source.url).toBe("https://example.com/a.mp4");

    // Audio channel updates independently of the stage.
    state = roomLiveReducer(state, {
      type: "event",
      event: event(4, "activity.state", {
        channel: "audio",
        kind: "listen",
        state: { queue: [{ id: "t1", title: "Song", url: "https://example.com/a.mp3" }], currentIndex: 0 },
        updatedAt: 2,
      }),
    });
    expect(state.stage.kind).toBe("watch");
    expect((state.audio.state as { queue: unknown[] }).queue).toHaveLength(1);
  });

  it("updates reactions and removes recalled messages", () => {
    let state = baseState();
    state = roomLiveReducer(state, {
      type: "event",
      event: event(1, "chat.new", { message: message(1, "hello") }),
    });
    state = roomLiveReducer(state, {
      type: "event",
      event: event(2, "chat.reaction", {
        messageId: 1,
        reactions: [{ emoji: "👍", userIds: ["u1", "u2"] }],
      }),
    });
    expect(state.messages[0].reactions).toEqual([{ emoji: "👍", userIds: ["u1", "u2"] }]);
    // Toggling off sends an empty reaction list.
    state = roomLiveReducer(state, {
      type: "event",
      event: event(3, "chat.reaction", { messageId: 1, reactions: [] }),
    });
    expect(state.messages[0].reactions).toEqual([]);
    // Recall removes the message.
    state = roomLiveReducer(state, {
      type: "event",
      event: event(4, "chat.recalled", { messageId: 1 }),
    });
    expect(state.messages).toHaveLength(0);
  });

  it("merges fetched history without duplicating live messages", () => {
    const merged = mergeMessages([message(2, "b"), message(3, "c")], [message(1, "a"), message(3, "c")]);
    expect(merged.map((m) => m.id)).toEqual([1, 2, 3]);
  });
});
