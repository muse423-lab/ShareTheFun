import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import {
  AlertCircle,
  Download,
  File as FileIcon,
  Image as ImageIcon,
  ImagePlus,
  Loader2,
  MessageCircleHeart,
  Mic,
  Paperclip,
  Send,
} from "lucide-react";

import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { avatarGradient } from "@/components/room/MemberAvatar";
import { useFileMesh } from "@/hooks/useFileMesh";
import { t } from "@/i18n";
import type { Message } from "@/lib/api";
import type { ConnectionStatus } from "@/lib/realtime-client";
import type { FileMeta, OutgoingChatMessage } from "@/lib/realtime-types";
import { cn } from "@/lib/utils";

const REACTION_EMOJIS = ["👍", "❤️", "😂", "🎉", "😮", "🙏"];
const RECALL_WINDOW_MS = 120_000;

export interface ChatActionResult {
  ok: boolean;
  error?: string;
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function extractFileMeta(msg: Message): FileMeta | null {
  const raw = msg.content?.file;
  if (!raw || typeof raw !== "object") return null;
  const f = raw as Record<string, unknown>;
  if (
    typeof f.id !== "string" ||
    typeof f.name !== "string" ||
    typeof f.size !== "number" ||
    typeof f.mime !== "string"
  ) {
    return null;
  }
  return {
    id: f.id,
    name: f.name,
    size: f.size,
    mime: f.mime,
    sha256: typeof f.sha256 === "string" ? f.sha256 : "",
    durationMs: typeof f.durationMs === "number" ? f.durationMs : undefined,
  };
}

export function StatusPill({ status }: { status: ConnectionStatus }) {
  const effective = status === "idle" ? "connecting" : status;
  const color =
    effective === "open"
      ? "bg-mint"
      : effective === "closed"
        ? "bg-destructive"
        : "bg-honey animate-pulse";
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border-2 border-ink bg-white px-2.5 py-1 text-[10px] font-black text-ink shadow-pop-sm">
      <span className={cn("h-2 w-2 rounded-full", color)} />
      <span className="hidden sm:inline">{t(`room.status.${effective}`)}</span>
    </span>
  );
}

interface ChatPanelProps {
  messages: Message[];
  currentUserId: string;
  status: ConnectionStatus;
  loading: boolean;
  onSend: (msg: OutgoingChatMessage) => Promise<ChatActionResult>;
  onReact: (messageId: number, emoji: string) => Promise<ChatActionResult>;
  onRecall: (messageId: number) => Promise<ChatActionResult>;
}

export function ChatPanel({
  messages,
  currentUserId,
  status,
  loading,
  onSend,
  onReact,
  onRecall,
}: ChatPanelProps) {
  const { seedFile } = useFileMesh();

  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [pickerFor, setPickerFor] = useState<number | null>(null);

  const [recording, setRecording] = useState(false);
  const [recordMs, setRecordMs] = useState(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordStreamRef = useRef<MediaStream | null>(null);
  const recordChunksRef = useRef<Blob[]>([]);
  const recordStartRef = useRef(0);
  const recordTimerRef = useRef<number | null>(null);

  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  useEffect(
    () => () => {
      if (recordTimerRef.current !== null) window.clearInterval(recordTimerRef.current);
      recordStreamRef.current?.getTracks().forEach((tr) => tr.stop());
      const rec = recorderRef.current;
      if (rec && rec.state !== "inactive") {
        rec.onstop = null;
        try {
          rec.stop();
        } catch {
          // ignore
        }
      }
    },
    [],
  );

  const connected = status === "open";
  const busy = sending || updating;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const value = text.trim();
    if (!value || busy) return;
    setSending(true);
    setSendError(null);
    const result = await onSend({ kind: "text", text });
    setSending(false);
    if (result.ok) {
      setText("");
    } else {
      setSendError(result.error ?? t("common.error"));
    }
  }

  async function sendAttachment(file: File, kind: "image" | "file") {
    if (busy) return;
    setUpdating(true);
    setSendError(null);
    try {
      const meta = await seedFile(file);
      const result = await onSend({ kind, file: meta });
      if (!result.ok) setSendError(result.error ?? t("common.error"));
    } catch {
      setSendError(t("file.error.generic"));
    } finally {
      setUpdating(false);
    }
  }

  function handleImageInput(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) void sendAttachment(file, "image");
  }

  function handleFileInput(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) void sendAttachment(file, "file");
  }

  async function startRecording() {
    if (busy || recording) return;
    setSendError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recordStreamRef.current = stream;
      const preferred = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];
      const mimeType =
        preferred.find((m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m)) ??
        "";
      const rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorderRef.current = rec;
      recordChunksRef.current = [];
      rec.ondataavailable = (event) => {
        if (event.data.size > 0) recordChunksRef.current.push(event.data);
      };
      rec.onstop = () => {
        void finishRecording(rec.mimeType || "audio/webm");
      };
      recordStartRef.current = Date.now();
      setRecordMs(0);
      setRecording(true);
      recordTimerRef.current = window.setInterval(
        () => setRecordMs(Date.now() - recordStartRef.current),
        200,
      );
      rec.start();
    } catch {
      setSendError(t("voice.error.permission"));
    }
  }

  function stopRecording() {
    const rec = recorderRef.current;
    if (rec && rec.state !== "inactive") rec.stop();
    if (recordTimerRef.current !== null) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    setRecording(false);
  }

  async function finishRecording(mime: string) {
    const stream = recordStreamRef.current;
    recordStreamRef.current = null;
    stream?.getTracks().forEach((tr) => tr.stop());
    const chunks = recordChunksRef.current;
    recordChunksRef.current = [];
    if (chunks.length === 0) return;
    const type = mime || "audio/webm";
    const blob = new Blob(chunks, { type });
    if (blob.size < 64) return;
    const durationMs = Math.max(1, Date.now() - recordStartRef.current);
    const ext = type.includes("ogg") ? "ogg" : "webm";
    const file = new File([blob], `voice-${Date.now()}.${ext}`, { type });
    setUpdating(true);
    try {
      const meta = await seedFile(file, { durationMs });
      const result = await onSend({ kind: "voice", file: meta });
      if (!result.ok) setSendError(result.error ?? t("common.error"));
    } catch {
      setSendError(t("file.error.generic"));
    } finally {
      setUpdating(false);
    }
  }

  async function handleReact(messageId: number, emoji: string) {
    setSendError(null);
    const res = await onReact(messageId, emoji);
    if (!res.ok) setSendError(res.error ?? t("common.error"));
  }

  async function handleRecall(messageId: number) {
    setSendError(null);
    const res = await onRecall(messageId);
    if (!res.ok) setSendError(res.error ?? t("common.error"));
  }

  function canRecall(msg: Message): boolean {
    if (msg.userId !== currentUserId) return false;
    const created = new Date(msg.createdAt).getTime();
    return Number.isFinite(created) && Date.now() - created < RECALL_WINDOW_MS;
  }

  return (
    <Card className="flex h-[520px] flex-col overflow-hidden p-0 lg:h-auto lg:min-h-0 lg:flex-1">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b-[2.5px] border-ink bg-secondary/50 px-4 py-2.5">
        <h3 className="flex items-center gap-1.5 text-sm font-black">
          <MessageCircleHeart className="h-4 w-4 text-primary" />
          {t("room.chat.title")}
        </h3>
        <StatusPill status={status} />
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
        {loading && messages.length === 0 ? (
          <p className="py-8 text-center text-xs font-bold text-muted-foreground">
            {t("room.chat.loading")}
          </p>
        ) : messages.length === 0 ? (
          <div className="flex h-full items-center justify-center">
            <p className="rounded-2xl border-2 border-dashed border-ink/20 px-4 py-3 text-center text-xs font-bold text-muted-foreground">
              {t("room.chat.empty")}
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            const mine = msg.userId === currentUserId;
            const body = typeof msg.content?.text === "string" ? msg.content.text : "";
            const name = msg.displayName ?? msg.username ?? "?";
            const fileMeta = msg.kind === "text" ? null : extractFileMeta(msg);
            const isFileBubble = msg.kind !== "text" && fileMeta !== null;
            return (
              <div
                key={msg.id}
                data-stf-message-id={msg.id}
                className={cn("flex items-end gap-2", mine && "flex-row-reverse")}
              >
                {!mine && (
                  <span
                    className={cn(
                      "flex h-7 w-7 shrink-0 items-center justify-center rounded-xl border-2 border-ink bg-gradient-to-br text-[11px] font-black text-ink",
                      avatarGradient(name),
                    )}
                  >
                    {name.slice(0, 1).toUpperCase()}
                  </span>
                )}
                <div className={cn("max-w-[82%]", mine && "text-right")}>
                  {!mine && (
                    <p className="mb-0.5 text-[10px] font-black text-muted-foreground">{name}</p>
                  )}

                  {isFileBubble && fileMeta ? (
                    <div
                      className={cn(
                        "inline-block max-w-full rounded-2xl border-2 border-ink text-left shadow-pop-sm",
                        msg.kind === "image" ? "p-1" : "p-1.5",
                        mine ? "rounded-br-md bg-primary text-white" : "rounded-bl-md bg-white text-ink",
                      )}
                    >
                      <AttachmentContent
                        kind={msg.kind}
                        meta={fileMeta}
                        ownerUserId={msg.userId ?? null}
                        mine={mine}
                        msgType={msg.kind}
                      />
                    </div>
                  ) : (
                    <div
                      className={cn(
                        "inline-block whitespace-pre-wrap break-words rounded-2xl border-2 border-ink px-3 py-1.5 text-left text-sm font-semibold shadow-pop-sm",
                        mine
                          ? "rounded-br-md bg-primary text-white"
                          : "rounded-bl-md bg-white text-ink",
                      )}
                    >
                      {body}
                    </div>
                  )}

                  <p className="mt-0.5 text-[9px] font-bold text-muted-foreground">
                    {formatTime(msg.createdAt)}
                  </p>

                  {/* Reactions & actions */}
                  <div
                    className={cn(
                      "mt-1 flex flex-wrap items-center gap-1",
                      mine && "justify-end",
                    )}
                  >
                    {(msg.reactions ?? []).map((reaction) => {
                      const reactedByMe = reaction.userIds.includes(currentUserId);
                      return (
                        <button
                          key={reaction.emoji}
                          type="button"
                          onClick={() => void handleReact(msg.id, reaction.emoji)}
                          aria-pressed={reactedByMe}
                          className={cn(
                            "inline-flex cursor-pointer items-center gap-1 rounded-full border-2 px-1.5 py-0 text-[11px] font-black leading-5 shadow-pop-sm transition-colors",
                            reactedByMe
                              ? "border-ink bg-honey text-ink"
                              : "border-ink/25 bg-white/85 text-ink hover:border-ink",
                          )}
                        >
                          <span>{reaction.emoji}</span>
                          <span className="text-[9px]">{reaction.userIds.length}</span>
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      onClick={() => setPickerFor(pickerFor === msg.id ? null : msg.id)}
                      aria-label={t("chat.react")}
                      title={t("chat.react")}
                      className="cursor-pointer rounded-full border-2 border-ink/25 bg-white/70 px-1.5 text-[11px] leading-5 hover:border-ink"
                    >
                      🙂+
                    </button>
                    {mine && canRecall(msg) && (
                      <button
                        type="button"
                        onClick={() => void handleRecall(msg.id)}
                        className="cursor-pointer rounded-full border-2 border-ink/25 bg-white/70 px-2 text-[10px] font-bold leading-5 text-muted-foreground hover:border-ink hover:text-destructive"
                      >
                        {t("chat.recall")}
                      </button>
                    )}
                  </div>
                  {pickerFor === msg.id && (
                    <div
                      className={cn(
                        "mt-1 flex w-fit items-center gap-1 rounded-xl border-2 border-ink bg-white p-1 shadow-pop-sm",
                        mine && "ml-auto",
                      )}
                    >
                      {REACTION_EMOJIS.map((emoji) => (
                        <button
                          key={emoji}
                          type="button"
                          onClick={() => {
                            setPickerFor(null);
                            void handleReact(msg.id, emoji);
                          }}
                          className="cursor-pointer rounded-lg px-1.5 py-0.5 text-base leading-none hover:bg-secondary"
                        >
                          {emoji}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {sendError && (
        <p
          role="alert"
          className="shrink-0 px-4 pb-1 text-[11px] font-bold text-destructive"
        >
          {sendError}
        </p>
      )}

      <form
        onSubmit={handleSubmit}
        className="flex shrink-0 items-center gap-1.5 border-t-[2.5px] border-ink bg-secondary/40 p-2.5"
      >
        {recording ? (
          <>
            <div className="flex h-10 flex-1 items-center gap-2 rounded-2xl border-2 border-ink bg-white px-3 shadow-[3px_3px_0_0_rgba(59,35,40,0.16)]">
              <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-destructive" />
              <span className="text-xs font-black">
                {t("chat.recording")} {formatDuration(recordMs)}
              </span>
            </div>
            <Button
              type="button"
              size="sm"
              onClick={stopRecording}
              className="h-10 shrink-0"
            >
              {t("chat.recording.stop")}
            </Button>
          </>
        ) : (
          <>
            <input
              ref={imageInputRef}
              type="file"
              accept="image/*"
              className="sr-only"
              onChange={handleImageInput}
              data-stf-image-input
            />
            <input
              ref={fileInputRef}
              type="file"
              className="sr-only"
              onChange={handleFileInput}
              data-stf-file-input
            />
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-10 w-10 shrink-0 rounded-xl"
              onClick={() => imageInputRef.current?.click()}
              disabled={busy || !connected}
              title={t("chat.attachImage")}
              aria-label={t("chat.attachImage")}
            >
              <ImagePlus className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-10 w-10 shrink-0 rounded-xl"
              onClick={() => fileInputRef.current?.click()}
              disabled={busy || !connected}
              title={t("chat.attachFile")}
              aria-label={t("chat.attachFile")}
            >
              <Paperclip className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-10 w-10 shrink-0 rounded-xl"
              onClick={() => void startRecording()}
              disabled={busy || !connected}
              title={t("chat.recordVoice")}
              aria-label={t("chat.recordVoice")}
            >
              <Mic className="h-4 w-4" />
            </Button>
            <Input
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={t("room.chat.placeholder")}
              maxLength={2000}
              autoComplete="off"
              disabled={busy || recording}
              className="h-10 min-w-0 flex-1 px-3"
            />
            <Button
              type="submit"
              size="icon"
              disabled={busy || !text.trim() || !connected}
              aria-label={t("room.chat.send")}
              className="h-10 w-10 shrink-0 rounded-xl"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            </Button>
          </>
        )}
      </form>
    </Card>
  );
}

interface AttachmentContentProps {
  kind: Message["kind"];
  meta: FileMeta;
  ownerUserId: string | null;
  mine: boolean;
  msgType: string;
}

/** Renders an image / voice / file message, downloading it P2P on demand. */
function AttachmentContent({ kind, meta, ownerUserId, mine }: AttachmentContentProps) {
  const mesh = useFileMesh();
  const transfer = mesh.getTransfer(meta.id);
  const url = mesh.getFileUrl(meta.id);
  const [localError, setLocalError] = useState<string | null>(null);

  const requestDownload = () => {
    setLocalError(null);
    mesh.requestFile(meta, ownerUserId);
  };

  if (url) {
    if (kind === "image") {
      return (
        <a href={url} target="_blank" rel="noreferrer" className="block">
          <img
            src={url}
            alt={meta.name}
            className="max-h-64 max-w-full rounded-xl border-2 border-ink object-contain"
            data-stf-image
          />
        </a>
      );
    }
    if (kind === "voice") {
      return (
        <div className="flex flex-col gap-1">
          <audio
            controls
            src={url}
            className="h-9 w-56 max-w-full"
            data-stf-voice-audio
          />
          <span className="text-[10px] font-bold opacity-75">
            {formatBytes(meta.size)}
            {meta.durationMs ? ` · ${formatDuration(meta.durationMs)}` : ""}
          </span>
        </div>
      );
    }
    return (
      <a
        href={url}
        download={meta.name}
        className="flex items-center gap-2.5 rounded-xl border-2 border-ink bg-white px-3 py-2 text-ink shadow-pop-sm transition-colors hover:bg-secondary"
      >
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border-2 border-ink bg-honey">
          <FileIcon className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <p className="max-w-[180px] truncate text-xs font-black">{meta.name}</p>
          <p className="text-[10px] font-semibold text-muted-foreground">
            {formatBytes(meta.size)} · {t("file.clickDownload")}
          </p>
        </div>
      </a>
    );
  }

  // Own file whose local cache is gone (e.g. after a page reload): cannot be re-seeded.
  if (mine && !mesh.hasLocalFile(meta.id) && transfer.status === "idle") {
    return (
      <div className="flex items-center gap-2 px-1 py-0.5 text-xs font-bold">
        <FileIcon className="h-4 w-4 opacity-75" />
        <span>{t("file.error.localLost")}</span>
      </div>
    );
  }

  const downloading = transfer.status === "requesting" || transfer.status === "downloading";
  const error = localError ?? (transfer.status === "error" ? transfer.error : null);
  const percent =
    transfer.total > 0 ? Math.min(100, Math.round((transfer.received / transfer.total) * 100)) : 0;

  return (
    <div className="flex min-w-[210px] flex-col gap-1.5">
      <div className="flex items-center gap-2.5">
        <span
          className={cn(
            "flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border-2 border-ink",
            mine ? "bg-white text-ink" : "bg-honey text-ink",
          )}
        >
          {kind === "image" ? (
            <ImageIcon className="h-4 w-4" />
          ) : kind === "voice" ? (
            <Mic className="h-4 w-4" />
          ) : (
            <FileIcon className="h-4 w-4" />
          )}
        </span>
        <div className="min-w-0">
          <p className="max-w-[170px] truncate text-xs font-black">
            {kind === "voice" ? t("file.voiceMessage") : meta.name}
          </p>
          <p className="text-[10px] font-semibold opacity-75">
            {formatBytes(meta.size)}
            {meta.durationMs ? ` · ${formatDuration(meta.durationMs)}` : ""}
          </p>
        </div>
      </div>

      {downloading ? (
        <div className="flex items-center gap-2">
          <div className="h-2 flex-1 overflow-hidden rounded-full border border-ink bg-white/80">
            <div
              className="h-full bg-current opacity-60 transition-[width] duration-150"
              style={{ width: `${percent}%` }}
            />
          </div>
          <span className="text-[10px] font-black">{percent}%</span>
        </div>
      ) : error ? (
        <div className="flex flex-col gap-1">
          <p
            role="alert"
            className="flex items-center gap-1 text-[10px] font-bold text-destructive"
          >
            <AlertCircle className="h-3 w-3 shrink-0" />
            {error}
          </p>
          <button
            type="button"
            onClick={requestDownload}
            className="w-fit cursor-pointer rounded-lg border-2 border-ink bg-white px-2 py-0.5 text-[10px] font-black text-ink shadow-pop-sm hover:bg-secondary"
          >
            {t("file.retry")}
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={requestDownload}
          data-stf-download={meta.id}
          className="inline-flex w-fit cursor-pointer items-center gap-1 rounded-lg border-2 border-ink bg-white px-2.5 py-1 text-[10px] font-black text-ink shadow-pop-sm hover:bg-secondary"
        >
          <Download className="h-3 w-3" />
          {kind === "image"
            ? t("file.loadImage")
            : kind === "voice"
              ? t("file.loadVoice")
              : t("file.download")}
        </button>
      )}
    </div>
  );
}
