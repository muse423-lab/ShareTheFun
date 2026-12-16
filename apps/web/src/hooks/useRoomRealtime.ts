import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import { RealtimeClient, type ConnectionStatus } from "@/lib/realtime-client";
import { initialRoomLiveState, roomLiveReducer } from "@/lib/room-events";
import {
  WS_EVENT_TYPES,
  WS_INTENT_TYPES,
  type AckPayload,
  type RealtimeEvent,
  type ResumeEventsPayload,
  type SnapshotPayload,
  type WsEnvelope,
} from "@/lib/realtime-types";

export interface SendChatResult {
  ok: boolean;
  error?: string;
}

/**
 * Loads a room's detail + chat history over REST and keeps them live over
 * the room WebSocket. The socket only connects once the viewer is a member.
 */
export function useRoomRealtime(code: string) {
  const queryClient = useQueryClient();
  const [state, dispatch] = useReducer(roomLiveReducer, initialRoomLiveState);
  const [status, setStatus] = useState<ConnectionStatus>("idle");
  const clientRef = useRef<RealtimeClient | null>(null);
  const openedOnceRef = useRef(false);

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
      case WS_EVENT_TYPES.ack:
      case WS_EVENT_TYPES.error:
      case WS_EVENT_TYPES.clockPong:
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
  }, []);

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

  const sendChat = useCallback(
    async (text: string): Promise<SendChatResult> => {
      const client = clientRef.current;
      if (!client || client.status !== "open") {
        return { ok: false, error: "连接中，请稍候再试" };
      }
      try {
        const env = await client.sendWithAck(WS_INTENT_TYPES.chatSend, {
          clientId: crypto.randomUUID(),
          kind: "text",
          text,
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
    },
    [],
  );

  return {
    state,
    status,
    detail,
    detailLoading: detailQuery.isPending,
    detailError: detailQuery.error,
    isMember,
    messagesLoading: messagesQuery.isPending,
    refetchDetail: detailQuery.refetch,
    sendChat,
  };
}
