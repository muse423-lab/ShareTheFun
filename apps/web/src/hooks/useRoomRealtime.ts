import { useCallback, useEffect, useRef, useState, useReducer } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import { uuid } from "@/lib/utils";
import { RealtimeClient, type ConnectionStatus } from "@/lib/realtime-client";
import { initialRoomLiveState, roomLiveReducer } from "@/lib/room-events";
import {
  WS_EVENT_TYPES,
  WS_INTENT_TYPES,
  type AckPayload,
  type ActivityActionPayload,
  type ActivityPrivatePayload,
  type ClockPongPayload,
  type OutgoingChatMessage,
  type RealtimeEvent,
  type ResumeEventsPayload,
  type SnapshotPayload,
  type WsEnvelope,
} from "@/lib/realtime-types";

export interface ActionResult {
  ok: boolean;
  error?: string;
}

export type SendChatResult = ActionResult;

interface ClockSample {
  offset: number;
  rtt: number;
  synced: boolean;
}

const CLOCK_PING_INTERVAL_MS = 5000;

/**
 * Loads a room's detail + chat history over REST and keeps them live over
 * the room WebSocket. The socket only connects once the viewer is a member.
 * Also estimates the server clock offset (NTP-style four timestamps) and
 * exposes a stable `getServerNow()` used by synced activity views.
 */
export function useRoomRealtime(code: string) {
  const queryClient = useQueryClient();
  const [state, dispatch] = useReducer(roomLiveReducer, initialRoomLiveState);
  const [status, setStatus] = useState<ConnectionStatus>("idle");
  const [clockOffset, setClockOffset] = useState(0);
  const [clockSynced, setClockSynced] = useState(false);
  const clientRef = useRef<RealtimeClient | null>(null);
  const openedOnceRef = useRef(false);
  const rawListenersRef = useRef(new Set<(env: WsEnvelope) => void>());
  const clockRef = useRef<ClockSample>({ offset: 0, rtt: Number.POSITIVE_INFINITY, synced: false });

  const detailQuery = useQuery({
    queryKey: ["room", code],
    queryFn: () => api.rooms.get(code),
    retry: false,
  });

  const detail = detailQuery.data;
  const isMember = Boolean(detail?.room.myRole);

  useEffect(() => {
    if (!detail) return;
    dispatch({ type: "init", room: detail.room, members: detail.members });
  }, [detail]);

  const messagesQuery = useQuery({
    queryKey: ["room-messages", code],
    queryFn: () => api.rooms.messages(code),
    enabled: isMember,
    retry: false,
  });

  useEffect(() => {
    if (messagesQuery.data) {
      dispatch({ type: "messages.loaded", messages: messagesQuery.data.items });
    }
  }, [messagesQuery.data]);

  const handleFrame = useCallback((env: WsEnvelope) => {
    for (const listener of rawListenersRef.current) {
      try {
        listener(env);
      } catch {
        // ignore listener errors
      }
    }
    switch (env.type) {
      case WS_EVENT_TYPES.roomSnapshot: {
        const payload = env.payload as SnapshotPayload;
        clientRef.current?.setLastSeq(payload.seq);
        dispatch({ type: "snapshot", payload });
        return;
      }
      case WS_EVENT_TYPES.resumeEvents: {
        const payload = env.payload as ResumeEventsPayload;
        clientRef.current?.setLastSeq(payload.seq);
        dispatch({ type: "resume", payload });
        return;
      }
      case WS_EVENT_TYPES.clockPong: {
        applyClockPong(env.payload as ClockPongPayload);
        return;
      }
      case WS_EVENT_TYPES.activityPrivate: {
        if (env.payload) {
          dispatch({ type: "private", payload: env.payload as ActivityPrivatePayload });
        }
        return;
      }
      case WS_EVENT_TYPES.notificationNew: {
        void queryClient.invalidateQueries({ queryKey: ["notifications"] });
        return;
      }
      case WS_EVENT_TYPES.ack:
      case WS_EVENT_TYPES.error:
        return;
      default: {
        if (typeof env.seq === "number" && env.seq > 0) {
          const event: RealtimeEvent = {
            seq: env.seq,
            type: env.type,
            roomId: env.roomId ?? "",
            ts: env.ts,
            payload: env.payload,
          };
          dispatch({ type: "event", event, advanceSeq: true });
          clientRef.current?.setLastSeq(env.seq);
        }
      }
    }
  }, [queryClient]);

  function applyClockPong(p: ClockPongPayload) {
    const t3 = Date.now();
    if (typeof p?.t0 !== "number" || typeof p?.t1 !== "number" || typeof p?.t2 !== "number") {
      return;
    }
    const offset = (p.t1 - p.t0 + (p.t2 - t3)) / 2;
    const rtt = t3 - p.t0 - (p.t2 - p.t1);
    const current = clockRef.current;
    // Keep the sample with the lowest round-trip time; accept the first
    // usable sample even if the RTT is odd so the UI syncs quickly.
    if (!current.synced || (rtt >= 0 && rtt < current.rtt)) {
      clockRef.current = { offset, rtt: Math.max(rtt, 0), synced: true };
      setClockOffset(offset);
      setClockSynced(true);
    }
  }

  useEffect(() => {
    if (!isMember) return;

    const client = new RealtimeClient({
      roomCode: code,
      onFrame: handleFrame,
      onStatus: (next) => {
        setStatus(next);
        if (next === "open") {
          if (openedOnceRef.current) {
            // Reconnected: refill any chat messages missed while offline.
            void queryClient.invalidateQueries({ queryKey: ["room-messages", code] });
          }
          openedOnceRef.current = true;
        }
      },
    });
    clientRef.current = client;
    openedOnceRef.current = false;
    client.connect();

    return () => {
      clientRef.current = null;
      client.close();
    };
  }, [code, isMember, handleFrame, queryClient]);

  // NTP-style clock probing: a quick burst after (re)connect, then every 5s.
  useEffect(() => {
    if (status !== "open") return;
    const client = clientRef.current;
    if (!client) return;
    const ping = () => {
      if (client.status === "open") {
        client.send(WS_INTENT_TYPES.clockPing, { t0: Date.now() });
      }
    };
    ping();
    const burst = [window.setTimeout(ping, 150), window.setTimeout(ping, 350)];
    const interval = window.setInterval(ping, CLOCK_PING_INTERVAL_MS);
    return () => {
      burst.forEach((id) => window.clearTimeout(id));
      window.clearInterval(interval);
    };
  }, [status]);

  const getServerNow = useCallback(() => Date.now() + clockRef.current.offset, []);

  const sendChatMessage = useCallback(async (input: OutgoingChatMessage): Promise<ActionResult> => {
    const client = clientRef.current;
    if (!client || client.status !== "open") {
      return { ok: false, error: "连接中，请稍候再试" };
    }
    try {
      const env = await client.sendWithAck(WS_INTENT_TYPES.chatSend, {
        clientId: uuid(),
        kind: input.kind,
        ...(input.text !== undefined ? { text: input.text } : {}),
        ...(input.file ? { file: input.file } : {}),
      });
      const ack = env.payload as AckPayload | undefined;
      if (ack?.ok) return { ok: true };
      return { ok: false, error: ack?.message ?? "发送失败，请重试" };
    } catch (err) {
      const reason = err instanceof Error ? err.message : "";
      return {
        ok: false,
        error: reason === "timeout" ? "发送超时，请重试" : "连接已断开，请稍候再试",
      };
    }
  }, []);

  const sendReaction = useCallback(async (messageId: number, emoji: string): Promise<ActionResult> => {
    const client = clientRef.current;
    if (!client || client.status !== "open") {
      return { ok: false, error: "连接中，请稍候再试" };
    }
    try {
      const env = await client.sendWithAck(WS_INTENT_TYPES.chatReact, { messageId, emoji });
      const ack = env.payload as AckPayload | undefined;
      if (ack?.ok) return { ok: true };
      return { ok: false, error: ack?.message ?? "操作失败，请重试" };
    } catch {
      return { ok: false, error: "连接已断开，请稍候再试" };
    }
  }, []);

  const sendRecall = useCallback(async (messageId: number): Promise<ActionResult> => {
    const client = clientRef.current;
    if (!client || client.status !== "open") {
      return { ok: false, error: "连接中，请稍候再试" };
    }
    try {
      const env = await client.sendWithAck(WS_INTENT_TYPES.chatRecall, { messageId });
      const ack = env.payload as AckPayload | undefined;
      if (ack?.ok) return { ok: true };
      return { ok: false, error: ack?.message ?? "操作失败，请重试" };
    } catch {
      return { ok: false, error: "连接已断开，请稍候再试" };
    }
  }, []);

  const sendAction = useCallback(
    async (
      channel: "stage" | "audio",
      action: string,
      data?: Record<string, unknown>,
    ): Promise<ActionResult> => {
      const client = clientRef.current;
      if (!client || client.status !== "open") {
        return { ok: false, error: "连接中，请稍候再试" };
      }
      const payload: ActivityActionPayload = {
        channel,
        action,
        data: data ?? {},
        clientId: uuid(),
      };
      try {
        const env = await client.sendWithAck(WS_INTENT_TYPES.activityAction, payload);
        const ack = env.payload as AckPayload | undefined;
        if (ack?.ok) return { ok: true };
        return { ok: false, error: ack?.message ?? "操作失败，请重试" };
      } catch (err) {
        const reason = err instanceof Error ? err.message : "";
        return {
          ok: false,
          error: reason === "timeout" ? "操作超时，请重试" : "连接已断开，请稍候再试",
        };
      }
    },
    [],
  );

  /** Subscribe to every raw WebSocket frame (used for WebRTC signaling). */
  const subscribe = useCallback((fn: (env: WsEnvelope) => void) => {
    rawListenersRef.current.add(fn);
    return () => {
      rawListenersRef.current.delete(fn);
    };
  }, []);

  const sendSignal = useCallback((toUserId: string, signal: unknown) => {
    clientRef.current?.send(WS_INTENT_TYPES.rtcSignal, { toUserId, signal });
  }, []);

  return {
    state,
    status,
    detail,
    detailLoading: detailQuery.isPending,
    detailError: detailQuery.error,
    isMember,
    messagesLoading: messagesQuery.isPending,
    refetchDetail: detailQuery.refetch,
    sendChatMessage,
    sendReaction,
    sendRecall,
    sendAction,
    getServerNow,
    clockOffset,
    clockSynced,
    subscribe,
    sendSignal,
  };
}
