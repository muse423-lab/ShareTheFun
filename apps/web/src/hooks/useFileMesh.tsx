import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { t } from "@/i18n";
import { api } from "@/lib/api";
import {
  WS_EVENT_TYPES,
  type FileMeta,
  type RTCSignalRelay,
  type WsEnvelope,
} from "@/lib/realtime-types";

const CHUNK_SIZE = 64 * 1024;
const MAX_BUFFERED = 4 * 1024 * 1024;
const BUFFER_LOW = 1 * 1024 * 1024;
const CONNECT_TIMEOUT_MS = 12000;
const REQUEST_TIMEOUT_MS = 12000;
const SIGNAL_NS = "data";

export type DownloadStatus = "idle" | "requesting" | "downloading" | "done" | "error";

export interface FileTransferState {
  status: DownloadStatus;
  received: number;
  total: number;
  error?: string;
}

export interface FileMeshContextValue {
  /** Hash + register a local File for seeding over DataChannel; returns its metadata. */
  seedFile: (file: File, opts?: { durationMs?: number }) => Promise<FileMeta>;
  /** Start (or resume) downloading a file from its owner. */
  requestFile: (meta: FileMeta, ownerUserId: string | null) => void;
  getTransfer: (fileId: string) => FileTransferState;
  /** Local object URL for seeded files and completed downloads. */
  getFileUrl: (fileId: string) => string | null;
  hasLocalFile: (fileId: string) => boolean;
}

const FileMeshContext = createContext<FileMeshContextValue | null>(null);

export function useFileMesh(): FileMeshContextValue {
  const ctx = useContext(FileMeshContext);
  if (!ctx) throw new Error("useFileMesh must be used inside FileMeshProvider");
  return ctx;
}

async function sha256Hex(data: BufferSource): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

interface PeerEntry {
  peerId: string;
  pc: RTCPeerConnection;
  role: "initiator" | "answerer";
  channel: RTCDataChannel | null;
  opened: boolean;
  remoteSet: boolean;
  pendingCandidates: RTCIceCandidateInit[];
  openPromise: Promise<RTCDataChannel>;
  resolveOpen: (ch: RTCDataChannel) => void;
  rejectOpen: (err: Error) => void;
  timer: number | null;
}

interface LocalFile {
  file: File;
  meta: FileMeta;
  url: string;
}

interface PartialState {
  chunks: Uint8Array[];
  received: number;
  meta: FileMeta;
  ownerId: string;
}

interface IncomingState {
  transferId: string;
  meta: FileMeta;
  ownerId: string;
  chunks: Uint8Array[];
  received: number;
  total: number;
}

interface OutgoingJob {
  transferId: string;
  fileId: string;
  meta: FileMeta;
  file: File;
  offset: number;
  cancelled: boolean;
}

interface PendingStart {
  fileId: string;
  meta: FileMeta;
  ownerId: string;
  offset: number;
  timeout: number;
}

type DataSignal =
  | { ns: "data"; type: "request" }
  | { ns: "data"; type: "offer"; sdp: RTCSessionDescriptionInit }
  | { ns: "data"; type: "answer"; sdp: RTCSessionDescriptionInit }
  | { ns: "data"; type: "candidate"; candidate: RTCIceCandidateInit }
  | { ns: "data"; type: "bye" };

/**
 * Data-channel file mesh: every pair of users can lazily open a dedicated
 * ordered RTCDataChannel (separate from the media mesh) to stream files
 * P2P. Chunks are 64 KiB, SHA-256 verified on completion, and partial
 * downloads are kept in memory (keyed by file id) so a retry resumes from
 * the last received byte. Nothing goes to the server.
 */
class FileMeshEngine {
  private iceServers: RTCServer[] = [];
  private myId: string;
  private readonly peers = new Map<string, PeerEntry>();
  private readonly localFiles = new Map<string, LocalFile>();
  private readonly urls = new Map<string, string>();
  private readonly partials = new Map<string, PartialState>();
  private readonly incoming = new Map<string, IncomingState>();
  private readonly outgoingQueue = new Map<string, OutgoingJob[]>();
  private readonly activeOutgoing = new Map<string, OutgoingJob | null>();
  private readonly pending = new Map<string, PendingStart>();
  private transfers: Record<string, FileTransferState> = {};

  constructor(
    myId: string,
    private readonly sendSignal: (toUserId: string, signal: unknown) => void,
    private readonly onChange: (transfers: Record<string, FileTransferState>) => void,
  ) {
    this.myId = myId;
  }

  setMyId(id: string): void {
    this.myId = id;
  }

  setIceServers(servers: RTCIceServer[]): void {
    this.iceServers = servers;
  }

  private setTransfer(fileId: string, state: FileTransferState): void {
    this.transfers = { ...this.transfers, [fileId]: state };
    this.onChange(this.transfers);
  }

  getFileUrl(fileId: string): string | null {
    return this.urls.get(fileId) ?? null;
  }

  hasLocalFile(fileId: string): boolean {
    return this.localFiles.has(fileId);
  }

  async seedFile(file: File, opts?: { durationMs?: number }): Promise<FileMeta> {
    const sha256 = await sha256Hex(await file.arrayBuffer());
    const meta: FileMeta = {
      id: crypto.randomUUID(),
      name: file.name || "file",
      size: file.size,
      mime: file.type || "application/octet-stream",
      sha256,
      ...(opts?.durationMs ? { durationMs: opts.durationMs } : {}),
    };
    const url = URL.createObjectURL(file);
    this.localFiles.set(meta.id, { file, meta, url });
    this.urls.set(meta.id, url);
    this.setTransfer(meta.id, { status: "done", received: file.size, total: file.size });
    return meta;
  }

  requestFile(meta: FileMeta, ownerUserId: string | null): void {
    if (this.urls.has(meta.id)) {
      this.setTransfer(meta.id, { status: "done", received: meta.size, total: meta.size });
      return;
    }
    if (!ownerUserId || ownerUserId === this.myId) {
      this.setTransfer(meta.id, {
        status: "error",
        received: 0,
        total: meta.size,
        error: t("file.error.unavailable"),
      });
      return;
    }
    const partial = this.partials.get(meta.id);
    const offset = partial ? Math.min(partial.received, meta.size) : 0;
    this.setTransfer(meta.id, { status: "requesting", received: offset, total: meta.size });

    this.ensureChannel(ownerUserId)
      .then((ch) => {
        const transferId = crypto.randomUUID();
        const timeout = window.setTimeout(() => {
          if (!this.pending.delete(transferId)) return;
          this.setTransfer(meta.id, {
            status: "error",
            received: offset,
            total: meta.size,
            error: t("file.error.unavailable"),
          });
        }, REQUEST_TIMEOUT_MS);
        this.pending.set(transferId, { fileId: meta.id, meta, ownerId: ownerUserId, offset, timeout });
        this.sendJSON(ch, { t: "request", transferId, fileId: meta.id, offset });
      })
      .catch(() => {
        this.setTransfer(meta.id, {
          status: "error",
          received: offset,
          total: meta.size,
          error: t("file.error.connect"),
        });
      });
  }

  // ---- Signaling ----
  handleSignal(fromUserId: string, raw: unknown): void {
    if (!raw || typeof raw !== "object") return;
    const sig = raw as {
      ns?: string;
      type?: string;
      sdp?: RTCSessionDescriptionInit;
      candidate?: RTCIceCandidateInit;
    };
    if (sig.ns !== SIGNAL_NS) return;

    if (sig.type === "request") {
      // Deterministic initiator: the lexicographically smaller user id offers.
      if (this.myId < fromUserId) void this.initiate(fromUserId);
      return;
    }
    if (sig.type === "bye") {
      const entry = this.peers.get(fromUserId);
      if (entry) this.destroyEntry(fromUserId, entry, false);
      return;
    }
    if (sig.type === "offer" && sig.sdp) {
      const offerSdp = sig.sdp;
      const existing = this.peers.get(fromUserId);
      if (existing?.opened && existing.channel?.readyState === "open") return;
      // Reuse a waiting answerer placeholder created by ensureChannel.
      const entry =
        existing && existing.role === "answerer" && !existing.remoteSet
          ? existing
          : this.createEntry(fromUserId, "answerer");
      void (async () => {
        try {
          await entry.pc.setRemoteDescription(new RTCSessionDescription(offerSdp));
          entry.remoteSet = true;
          await this.flushCandidates(entry);
          const answer = await entry.pc.createAnswer();
          await entry.pc.setLocalDescription(answer);
          const local = entry.pc.localDescription;
          if (local) {
            this.sendSignal(fromUserId, {
              ns: SIGNAL_NS,
              type: "answer",
              sdp: { type: local.type, sdp: local.sdp },
            } satisfies DataSignal);
          }
        } catch {
          this.destroyEntry(fromUserId, entry, false);
        }
      })();
      return;
    }
    if (sig.type === "answer" && sig.sdp) {
      const answerSdp = sig.sdp;
      const entry = this.peers.get(fromUserId);
      if (!entry) return;
      void (async () => {
        try {
          await entry.pc.setRemoteDescription(new RTCSessionDescription(answerSdp));
          entry.remoteSet = true;
          await this.flushCandidates(entry);
        } catch {
          // ignore
        }
      })();
      return;
    }
    if (sig.type === "candidate" && sig.candidate) {
      const entry = this.peers.get(fromUserId);
      if (!entry) return;
      if (!entry.remoteSet) {
        entry.pendingCandidates.push(sig.candidate);
        return;
      }
      void entry.pc.addIceCandidate(sig.candidate).catch(() => {});
    }
  }

  private async flushCandidates(entry: PeerEntry): Promise<void> {
    const list = entry.pendingCandidates;
    entry.pendingCandidates = [];
    for (const c of list) {
      try {
        await entry.pc.addIceCandidate(c);
      } catch {
        // ignore stale candidates
      }
    }
  }

  private ensureChannel(peerId: string): Promise<RTCDataChannel> {
    const existing = this.peers.get(peerId);
    if (existing) {
      if (existing.channel && existing.channel.readyState === "open") {
        return Promise.resolve(existing.channel);
      }
      return existing.openPromise;
    }
    if (this.myId < peerId) {
      return this.initiate(peerId);
    }
    // Wait for the lower-id peer to offer.
    const entry = this.createEntry(peerId, "answerer");
    this.sendSignal(peerId, { ns: SIGNAL_NS, type: "request" } satisfies DataSignal);
    return entry.openPromise;
  }

  private initiate(peerId: string): Promise<RTCDataChannel> {
    const existing = this.peers.get(peerId);
    if (existing) {
      if (existing.channel && existing.channel.readyState === "open") {
        return Promise.resolve(existing.channel);
      }
      if (existing.role === "initiator") return existing.openPromise;
    }
    const entry = this.createEntry(peerId, "initiator");
    void (async () => {
      try {
        const offer = await entry.pc.createOffer();
        await entry.pc.setLocalDescription(offer);
        const local = entry.pc.localDescription;
        if (local) {
          this.sendSignal(peerId, {
            ns: SIGNAL_NS,
            type: "offer",
            sdp: { type: local.type, sdp: local.sdp },
          } satisfies DataSignal);
        }
      } catch {
        this.destroyEntry(peerId, entry, false);
      }
    })();
    return entry.openPromise;
  }

  private createEntry(peerId: string, role: "initiator" | "answerer"): PeerEntry {
    const old = this.peers.get(peerId);
    if (old) this.destroyEntry(peerId, old, false);

    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const entry: PeerEntry = {
      peerId,
      pc,
      role,
      channel: null,
      opened: false,
      remoteSet: false,
      pendingCandidates: [],
      openPromise: Promise.resolve(null as unknown as RTCDataChannel),
      resolveOpen: () => {},
      rejectOpen: () => {},
      timer: null,
    };
    entry.openPromise = new Promise<RTCDataChannel>((resolve, reject) => {
      let settled = false;
      entry.resolveOpen = (ch) => {
        if (!settled) {
          settled = true;
          resolve(ch);
        }
      };
      entry.rejectOpen = (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      };
    });
    // Avoid unhandled rejection noise; callers attach handlers separately.
    entry.openPromise.catch(() => {});

    entry.timer = window.setTimeout(() => {
      if (entry.opened) return;
      entry.rejectOpen(new Error("connect_timeout"));
      this.failPeerPending(peerId, t("file.error.connect"));
      this.destroyEntry(peerId, entry, false);
    }, CONNECT_TIMEOUT_MS);

    this.peers.set(peerId, entry);

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        this.sendSignal(peerId, {
          ns: SIGNAL_NS,
          type: "candidate",
          candidate: e.candidate.toJSON(),
        } satisfies DataSignal);
      }
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" || pc.connectionState === "closed") {
        this.destroyEntry(peerId, entry, false);
      }
    };

    const wire = (ch: RTCDataChannel) => {
      entry.channel = ch;
      ch.binaryType = "arraybuffer";
      ch.bufferedAmountLowThreshold = BUFFER_LOW;
      ch.onopen = () => {
        entry.opened = true;
        if (entry.timer !== null) {
          window.clearTimeout(entry.timer);
          entry.timer = null;
        }
        entry.resolveOpen(ch);
        void this.pumpQueue(peerId);
      };
      ch.onclose = () => this.handleChannelClosed(peerId, entry);
      ch.onmessage = (ev) => {
        void this.handleMessage(peerId, entry, ev.data as string | ArrayBuffer | Blob);
      };
    };
    if (role === "initiator") {
      wire(pc.createDataChannel("stf-data", { ordered: true }));
    } else {
      pc.ondatachannel = (ev) => wire(ev.channel);
    }
    return entry;
  }

  private destroyEntry(peerId: string, entry: PeerEntry | undefined, notifyPeer: boolean): void {
    const target = entry ?? this.peers.get(peerId);
    if (!target) return;
    if (this.peers.get(peerId) === target) this.peers.delete(peerId);
    if (target.timer !== null) {
      window.clearTimeout(target.timer);
      target.timer = null;
    }
    try {
      target.channel?.close();
    } catch {
      // ignore
    }
    try {
      target.pc.close();
    } catch {
      // ignore
    }
    target.rejectOpen(new Error("closed"));
    const job = this.activeOutgoing.get(peerId);
    if (job) {
      job.cancelled = true;
      this.activeOutgoing.set(peerId, null);
    }
    this.outgoingQueue.delete(peerId);
    if (notifyPeer) {
      this.sendSignal(peerId, { ns: SIGNAL_NS, type: "bye" } satisfies DataSignal);
    }
  }

  private failPeerPending(peerId: string, message: string): void {
    for (const [transferId, p] of [...this.pending.entries()]) {
      if (p.ownerId !== peerId) continue;
      window.clearTimeout(p.timeout);
      this.pending.delete(transferId);
      this.setTransfer(p.fileId, {
        status: "error",
        received: p.offset,
        total: p.meta.size,
        error: message,
      });
    }
  }

  private handleChannelClosed(peerId: string, entry: PeerEntry): void {
    if (this.peers.get(peerId) === entry) this.peers.delete(peerId);
    if (entry.timer !== null) {
      window.clearTimeout(entry.timer);
      entry.timer = null;
    }
    const inc = this.incoming.get(peerId);
    if (inc) {
      this.incoming.delete(peerId);
      this.partials.set(inc.meta.id, {
        chunks: inc.chunks,
        received: inc.received,
        meta: inc.meta,
        ownerId: inc.ownerId,
      });
      this.setTransfer(inc.meta.id, {
        status: "error",
        received: inc.received,
        total: inc.total,
        error: t("file.error.interrupted"),
      });
    }
    const job = this.activeOutgoing.get(peerId);
    if (job) {
      job.cancelled = true;
      this.activeOutgoing.set(peerId, null);
    }
    this.outgoingQueue.delete(peerId);
    this.failPeerPending(peerId, t("file.error.connect"));
  }

  private sendJSON(ch: RTCDataChannel, payload: Record<string, unknown>): void {
    if (ch.readyState !== "open") return;
    try {
      ch.send(JSON.stringify(payload));
    } catch {
      // ignore
    }
  }

  // ---- Channel protocol ----
  private async handleMessage(peerId: string, entry: PeerEntry, data: string | ArrayBuffer | Blob): Promise<void> {
    if (typeof data === "string") {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data) as Record<string, unknown>;
      } catch {
        return;
      }
      await this.handleControl(peerId, entry, msg);
      return;
    }
    let bytes: Uint8Array;
    if (data instanceof ArrayBuffer) {
      bytes = new Uint8Array(data);
    } else if (ArrayBuffer.isView(data)) {
      const view = data as ArrayBufferView;
      bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    } else {
      bytes = new Uint8Array(await (data as Blob).arrayBuffer());
    }
    this.handleChunk(peerId, bytes);
  }

  private handleChunk(peerId: string, chunk: Uint8Array): void {
    const inc = this.incoming.get(peerId);
    if (!inc) return;
    inc.chunks.push(chunk);
    inc.received += chunk.byteLength;
    this.setTransfer(inc.meta.id, {
      status: "downloading",
      received: Math.min(inc.received, inc.total),
      total: inc.total,
    });
    if (inc.received >= inc.total) {
      void this.finalizeIncoming(peerId, inc);
    }
  }

  private async finalizeIncoming(peerId: string, inc: IncomingState): Promise<void> {
    this.incoming.delete(peerId);
    try {
      const total = inc.chunks.reduce((sum, c) => sum + c.byteLength, 0);
      const full = new Uint8Array(total);
      let off = 0;
      for (const c of inc.chunks) {
        full.set(c, off);
        off += c.byteLength;
      }
      if (inc.meta.sha256) {
        const hash = await sha256Hex(full);
        if (hash !== inc.meta.sha256) throw new Error("hash_mismatch");
      }
      const blob = new Blob([full], { type: inc.meta.mime });
      const url = URL.createObjectURL(blob);
      this.urls.set(inc.meta.id, url);
      this.partials.delete(inc.meta.id);
      this.setTransfer(inc.meta.id, { status: "done", received: total, total });
      const entry = this.peers.get(peerId);
      if (entry?.channel) this.sendJSON(entry.channel, { t: "done", transferId: inc.transferId });
    } catch (err) {
      this.partials.delete(inc.meta.id);
      const message =
        err instanceof Error && err.message === "hash_mismatch"
          ? t("file.error.hash")
          : t("file.error.generic");
      this.setTransfer(inc.meta.id, { status: "error", received: 0, total: inc.total, error: message });
    }
  }

  private async handleControl(peerId: string, entry: PeerEntry, msg: Record<string, unknown>): Promise<void> {
    const type = msg.t;
    const transferId = typeof msg.transferId === "string" ? msg.transferId : "";
    if (type === "request") {
      const fileId = typeof msg.fileId === "string" ? msg.fileId : "";
      const offset = Math.max(0, Math.floor(Number(msg.offset) || 0));
      const local = this.localFiles.get(fileId);
      if (!transferId || !local || offset > local.file.size || !entry.channel) {
        if (entry.channel) this.sendJSON(entry.channel, { t: "deny", transferId });
        return;
      }
      const queue = this.outgoingQueue.get(peerId) ?? [];
      queue.push({
        transferId,
        fileId,
        meta: local.meta,
        file: local.file,
        offset,
        cancelled: false,
      });
      this.outgoingQueue.set(peerId, queue);
      await this.pumpQueue(peerId);
      return;
    }
    if (type === "deny") {
      const p = this.pending.get(transferId);
      if (!p) return;
      window.clearTimeout(p.timeout);
      this.pending.delete(transferId);
      this.setTransfer(p.fileId, {
        status: "error",
        received: p.offset,
        total: p.meta.size,
        error: t("file.error.unavailable"),
      });
      return;
    }
    if (type === "start") {
      const p = this.pending.get(transferId);
      if (!p) return;
      window.clearTimeout(p.timeout);
      this.pending.delete(transferId);
      const offset = Math.max(0, Math.floor(Number(msg.offset) || 0));
      const meta: FileMeta = {
        ...p.meta,
        name: typeof msg.name === "string" && msg.name ? msg.name : p.meta.name,
        size: typeof msg.size === "number" && msg.size > 0 ? msg.size : p.meta.size,
        mime: typeof msg.mime === "string" && msg.mime ? msg.mime : p.meta.mime,
        sha256: typeof msg.sha256 === "string" && msg.sha256 ? msg.sha256 : p.meta.sha256,
      };
      let partial = this.partials.get(meta.id);
      if (!partial || partial.received !== offset) {
        partial = { chunks: [], received: 0, meta, ownerId: p.ownerId };
        this.partials.set(meta.id, partial);
      }
      this.incoming.set(peerId, {
        transferId,
        meta,
        ownerId: p.ownerId,
        chunks: partial.chunks,
        received: partial.received,
        total: meta.size,
      });
      this.setTransfer(meta.id, {
        status: "downloading",
        received: partial.received,
        total: meta.size,
      });
      return;
    }
    // "done" / "end" carry no additional state on this side.
  }

  private async pumpQueue(peerId: string): Promise<void> {
    if (this.activeOutgoing.get(peerId)) return;
    const entry = this.peers.get(peerId);
    const ch = entry?.channel;
    if (!ch || ch.readyState !== "open") return;
    const queue = this.outgoingQueue.get(peerId);
    if (!queue || queue.length === 0) return;
    const job = queue.shift() as OutgoingJob;
    this.outgoingQueue.set(peerId, queue);
    this.activeOutgoing.set(peerId, job);
    try {
      const size = job.file.size;
      this.sendJSON(ch, {
        t: "start",
        transferId: job.transferId,
        fileId: job.fileId,
        name: job.meta.name,
        size,
        mime: job.meta.mime,
        sha256: job.meta.sha256,
        offset: job.offset,
      });
      let pos = job.offset;
      while (pos < size) {
        if (job.cancelled || ch.readyState !== "open") break;
        const end = Math.min(size, pos + CHUNK_SIZE);
        const buf = await job.file.slice(pos, end).arrayBuffer();
        if (job.cancelled || ch.readyState !== "open") break;
        if (ch.bufferedAmount > MAX_BUFFERED) {
          await this.waitDrain(ch);
        }
        if (job.cancelled || ch.readyState !== "open") break;
        ch.send(buf);
        pos = end;
      }
      if (!job.cancelled && ch.readyState === "open" && pos >= size) {
        this.sendJSON(ch, { t: "end", transferId: job.transferId });
      }
    } catch {
      // channel closed mid-stream; receiver keeps its partial
    } finally {
      if (this.activeOutgoing.get(peerId) === job) this.activeOutgoing.set(peerId, null);
      const rest = this.outgoingQueue.get(peerId);
      if (rest && rest.length > 0 && this.peers.get(peerId)?.channel?.readyState === "open") {
        void this.pumpQueue(peerId);
      }
    }
  }

  private waitDrain(ch: RTCDataChannel): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        ch.removeEventListener("bufferedamountlow", done);
        window.clearTimeout(timer);
        resolve();
      };
      const timer = window.setTimeout(done, 1500);
      ch.addEventListener("bufferedamountlow", done);
    });
  }

  destroy(): void {
    for (const [peerId, entry] of [...this.peers.entries()]) {
      this.destroyEntry(peerId, entry, true);
    }
    for (const p of this.pending.values()) window.clearTimeout(p.timeout);
    this.pending.clear();
    for (const url of this.urls.values()) URL.revokeObjectURL(url);
    this.urls.clear();
  }
}

type RTCServer = RTCIceServer;

interface FileMeshProviderProps {
  myUserId: string;
  sendSignal: (toUserId: string, signal: unknown) => void;
  subscribe: (fn: (env: WsEnvelope) => void) => () => void;
  children: ReactNode;
}

export function FileMeshProvider({
  myUserId,
  sendSignal,
  subscribe,
  children,
}: FileMeshProviderProps) {
  const [transfers, setTransfers] = useState<Record<string, FileTransferState>>({});
  const sendSignalRef = useRef(sendSignal);
  sendSignalRef.current = sendSignal;
  const engineRef = useRef<FileMeshEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new FileMeshEngine(
      myUserId,
      (to, signal) => sendSignalRef.current(to, signal),
      (next) => setTransfers(next),
    );
  }
  engineRef.current.setMyId(myUserId);

  useEffect(() => {
    let cancelled = false;
    api.rtc
      .ice()
      .then((cfg) => {
        if (cancelled) return;
        engineRef.current?.setIceServers(
          cfg.iceServers.map((srv) => ({
            urls: srv.urls,
            ...(srv.username ? { username: srv.username } : {}),
            ...(srv.credential ? { credential: srv.credential } : {}),
          })),
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    return subscribe((env) => {
      if (env.type !== WS_EVENT_TYPES.rtcSignal || !env.payload) return;
      const payload = env.payload as Partial<RTCSignalRelay>;
      if (!payload.fromUserId || payload.fromUserId === myUserId) return;
      engineRef.current?.handleSignal(payload.fromUserId, payload.signal);
    });
  }, [subscribe, myUserId]);

  useEffect(
    () => () => {
      engineRef.current?.destroy();
    },
    [],
  );

  const value: FileMeshContextValue = {
    seedFile: (file, opts) => engineRef.current!.seedFile(file, opts),
    requestFile: (meta, ownerUserId) => engineRef.current!.requestFile(meta, ownerUserId),
    getTransfer: (fileId) => transfers[fileId] ?? { status: "idle", received: 0, total: 0 },
    getFileUrl: (fileId) => engineRef.current?.getFileUrl(fileId) ?? null,
    hasLocalFile: (fileId) => engineRef.current?.hasLocalFile(fileId) ?? false,
  };

  return <FileMeshContext.Provider value={value}>{children}</FileMeshContext.Provider>;
}
