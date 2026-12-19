import type { WsEnvelope } from "@/lib/realtime-types";
import { getAuthToken } from "@/lib/auth-token";
import { uuid } from "@/lib/utils";

export type ConnectionStatus = "idle" | "connecting" | "open" | "reconnecting" | "closed";

export interface RealtimeClientOptions {
  roomCode: string;
  onFrame: (env: WsEnvelope) => void;
  onStatus?: (status: ConnectionStatus) => void;
  /** Give up after this many consecutive failed reconnect attempts. */
  maxReconnectAttempts?: number;
}

const BASE_RECONNECT_DELAY_MS = 500;
const MAX_RECONNECT_DELAY_MS = 8000;

/**
 * Resilient WebSocket client for a room.
 *
 * - Reconnects with exponential backoff + jitter.
 * - Remembers the highest room `seq` it has seen and appends `afterSeq` on
 *   reconnect so the server can replay missed events (or send a snapshot when
 *   the gap is too large).
 * - Supports correlated request/ack calls via `sendWithAck`.
 */
export class RealtimeClient {
  private ws: WebSocket | null = null;
  private stopped = false;
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSeq: number | null = null;
  private currentStatus: ConnectionStatus = "idle";
  private pendingAcks = new Map<string, (env: WsEnvelope) => void>();
  private readonly maxAttempts: number;

  constructor(private readonly opts: RealtimeClientOptions) {
    this.maxAttempts = opts.maxReconnectAttempts ?? 8;
  }

  get status(): ConnectionStatus {
    return this.currentStatus;
  }

  get lastSeenSeq(): number | null {
    return this.lastSeq;
  }

  connect(): void {
    this.stopped = false;
    this.open();
  }

  close(): void {
    this.stopped = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.pendingAcks.clear();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      if (ws.readyState === WebSocket.CONNECTING) {
        // Closing a CONNECTING socket logs "WebSocket is closed before the
        // connection is established" in the console (and trips dev proxies).
        // Let the handshake settle, then close it cleanly.
        ws.onopen = () => {
          try {
            ws.close(1000, "client closed");
          } catch {
            // already closing
          }
        };
      } else {
        ws.onopen = null;
        try {
          ws.close(1000, "client closed");
        } catch {
          // already closing
        }
      }
    }
    this.setStatus("closed");
  }

  /** Raise the resume watermark; only forward progress is accepted. */
  setLastSeq(seq: number): void {
    if (this.lastSeq === null || seq > this.lastSeq) {
      this.lastSeq = seq;
    }
  }

  send(type: string, payload?: unknown, ackId?: string): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const env: WsEnvelope = {
      v: 1,
      type,
      ts: Date.now(),
      ...(ackId ? { ackId } : {}),
      ...(payload !== undefined ? { payload } : {}),
    };
    this.ws.send(JSON.stringify(env));
  }

  /** Send an intent and resolve with the server's correlated `ack` frame. */
  sendWithAck(type: string, payload: unknown, timeoutMs = 8000): Promise<WsEnvelope> {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error("not_connected"));
        return;
      }
      const ackId = uuid();
      const timer = setTimeout(() => {
        this.pendingAcks.delete(ackId);
        reject(new Error("timeout"));
      }, timeoutMs);
      this.pendingAcks.set(ackId, (env) => {
        clearTimeout(timer);
        resolve(env);
      });
      this.send(type, payload, ackId);
    });
  }

  private setStatus(status: ConnectionStatus): void {
    if (this.currentStatus === status) return;
    this.currentStatus = status;
    this.opts.onStatus?.(status);
  }

  private open(): void {
    if (this.stopped) return;
    this.setStatus(this.attempt === 0 ? "connecting" : "reconnecting");

    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    const params = new URLSearchParams({ room: this.opts.roomCode });
    const token = getAuthToken();
    if (token) {
      params.set("token", token);
    }
    if (this.lastSeq !== null) {
      params.set("afterSeq", String(this.lastSeq));
    }

    let ws: WebSocket;
    try {
      ws = new WebSocket(`${proto}://${window.location.host}/api/v1/ws?${params.toString()}`);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.attempt = 0;
      this.setStatus("open");
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      let env: WsEnvelope;
      try {
        env = JSON.parse(String(event.data)) as WsEnvelope;
      } catch {
        return;
      }
      if (typeof env.seq === "number" && env.seq > 0) {
        this.setLastSeq(env.seq);
      }
      if (env.ackId) {
        const resolve = this.pendingAcks.get(env.ackId);
        if (resolve) {
          this.pendingAcks.delete(env.ackId);
          resolve(env);
        }
      }
      this.opts.onFrame(env);
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.stopped) {
        this.setStatus("closed");
        return;
      }
      this.scheduleReconnect();
    };

    ws.onerror = () => {
      // The close event that always follows drives reconnection.
    };
  }

  private scheduleReconnect(): void {
    this.pendingAcks.clear();
    if (this.attempt >= this.maxAttempts) {
      this.setStatus("closed");
      return;
    }
    const backoff = Math.min(
      MAX_RECONNECT_DELAY_MS,
      BASE_RECONNECT_DELAY_MS * 2 ** this.attempt,
    );
    const delay = backoff + Math.floor(Math.random() * 250);
    this.attempt += 1;
    this.setStatus("reconnecting");
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.open();
    }, delay);
  }
}
