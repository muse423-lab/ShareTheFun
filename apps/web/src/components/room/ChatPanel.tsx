import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { motion, useReducedMotion } from "motion/react";
import {
  AlertCircle,
  Angry,
  Download,
  File as FileIcon,
  HandHeart,
  Heart,
  Image as ImageIcon,
  ImagePlus,
  Laugh,
  Loader2,
  Mic,
  Paperclip,
  PartyPopper,
  Send,
  SmilePlus,
  ThumbsUp,
} from "lucide-react";

import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { UserAvatar } from "@/components/UserAvatar";
import { VoiceControl } from "@/components/room/VoiceControl";
import { useFileMesh } from "@/hooks/useFileMesh";
import { t } from "@/i18n";
import type { Message } from "@/lib/api";
import type { ConnectionStatus } from "@/lib/realtime-client";
import type { FileMeta, OutgoingChatMessage } from "@/lib/realtime-types";
import { cn } from "@/lib/utils";

// Protocol reaction glyphs (code points); the picker renders lucide icons.
const REACTION_EMOJIS = ["\u{1F44D}", "\u2764\uFE0F", "\u{1F602}", "\u{1F389}", "\u{1F62E}", "\u{1F64F}"];
const REACTION_ICONS: Record<string, typeof ThumbsUp> = {
  "\u{1F44D}": ThumbsUp,
  "\u2764\uFE0F": Heart,
  "\u{1F602}": Laugh,
  "\u{1F389}": PartyPopper,
  "\u{1F62E}": Angry,
  "\u{1F64F}": HandHeart,
};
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
        : "animate-soft-pulse bg-primary";
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[10px] font-medium text-muted-foreground">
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
  loading,
  onSend,
  onReact,
  onRecall,
}: ChatPanelProps) {
  const { seedFile } = useFileMesh();
  const reduceMotion = useReducedMotion();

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
        preferred.find(
          (m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m),
        ) ?? "";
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
    <div className="animate-panel-in flex h-full min-h-0 flex-col">
      {/* Voice channel controls live inside the chat panel. */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/8 bg-white/[0.02] px-4 py-2">
        <span className="text-[11px] font-medium text-muted-foreground">{t("voice.title")}</span>
        <VoiceControl />
      </div>
      <div ref={scrollRef} className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-4 py-4">
        {loading && messages.length === 0 ? (
          <p className="py-8 text-center text-xs text-muted-foreground">
            {t("room.chat.loading")}
          </p>
        ) : messages.length === 0 ? (
          <div className="flex h-full items-center justify-center">
            <p className="px-4 py-3 text-center text-xs text-muted-foreground">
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
                className={cn("animate-fade-up flex items-end gap-2", mine && "flex-row-reverse")}
              >
                {!mine && (
                  <UserAvatar name={name} avatarUrl={msg.avatarUrl} size="sm" />
                )}
                <div className={cn("max-w-[85%]", mine && "text-right")}>
                  {!mine && (
                    <p className="mb-1 text-[11px] font-medium text-muted-foreground">{name}</p>
                  )}

                  {isFileBubble && fileMeta ? (
                    <div
                      className={cn(
                        "inline-block max-w-full rounded-2xl border border-white/10 bg-white/[0.06] p-1.5 text-left shadow-card",
                        mine ? "rounded-br-md" : "rounded-bl-md",
                      )}
                    >
                      <AttachmentContent
                        kind={msg.kind}
                        meta={fileMeta}
                        ownerUserId={msg.userId ?? null}
                        mine={mine}
                      />
                    </div>
                  ) : (
                    <div
                      className={cn(
                        "inline-block whitespace-pre-wrap break-words rounded-2xl px-3 py-2 text-left text-[13px] font-medium leading-relaxed",
                        mine
                          ? "rounded-br-md bg-primary text-primary-foreground"
                          : "rounded-bl-md border border-white/10 bg-white/[0.07] text-foreground",
                      )}
                    >
                      {body}
                    </div>
                  )}

                  <p className="tabular mt-1 text-[10px] text-muted-foreground/75">
                    {formatTime(msg.createdAt)}
                  </p>

                  {/* Reactions & actions */}
                  <div className={cn("mt-1 flex flex-wrap items-center gap-1", mine && "justify-end")}>
                    {(msg.reactions ?? []).map((reaction) => {
                      const reactedByMe = reaction.userIds.includes(currentUserId);
                      return (
                        <motion.button
                          key={reaction.emoji}
                          type="button"
                          onClick={() => void handleReact(msg.id, reaction.emoji)}
                          aria-pressed={reactedByMe}
                          whileTap={reduceMotion ? undefined : { scale: 0.88 }}
                          className={cn(
                            "inline-flex cursor-pointer items-center gap-1 rounded-full border px-1.5 text-[11px] font-medium leading-5 transition-colors",
                            reactedByMe
                              ? "border-primary/50 bg-primary/15 text-primary"
                              : "border-white/10 bg-white/[0.04] text-muted-foreground hover:border-primary/40 hover:text-foreground",
                          )}
                        >
                          <motion.span
                            key={reaction.userIds.length}
                            initial={reduceMotion ? false : { scale: 0.6 }}
                            animate={{ scale: 1 }}
                            transition={{ type: "spring", stiffness: 420, damping: 16 }}
                          >
                            {reaction.emoji}
                          </motion.span>
                          <span className="tabular text-[10px]">{reaction.userIds.length}</span>
                        </motion.button>
                      );
                    })}
                    <button
                      type="button"
                      onClick={() => setPickerFor(pickerFor === msg.id ? null : msg.id)}
                      aria-label={t("chat.react")}
                      title={t("chat.react")}
                      className="reveal flex h-5 w-5 cursor-pointer items-center justify-center rounded-full border border-white/10 bg-white/[0.03] text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
                    >
                      <SmilePlus className="h-3 w-3" />
                    </button>
                    {mine && canRecall(msg) && (
                      <button
                        type="button"
                        onClick={() => void handleRecall(msg.id)}
                        className="cursor-pointer rounded-full border border-white/10 bg-white/[0.03] px-2 text-[10px] font-medium leading-5 text-muted-foreground transition-colors hover:border-destructive/40 hover:text-destructive"
                      >
                        {t("chat.recall")}
                      </button>
                    )}
                  </div>
                  {pickerFor === msg.id && (
                    <div
                      className={cn(
                        "mt-1.5 flex w-fit items-center gap-0.5 rounded-xl border border-white/10 bg-elevated p-1 shadow-float",
                        mine && "ml-auto",
                      )}
                    >
                      {REACTION_EMOJIS.map((emoji) => {
                        const Icon = REACTION_ICONS[emoji] ?? ThumbsUp;
                        return (
                          <button
                            key={emoji}
                            type="button"
                            aria-label={emoji}
                            onClick={() => {
                              setPickerFor(null);
                              void handleReact(msg.id, emoji);
                            }}
                            className="cursor-pointer rounded-lg p-1.5 leading-none text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                          >
                            <Icon className="h-4 w-4" aria-hidden />
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {sendError && (
        <p role="alert" className="shrink-0 px-4 pb-1.5 text-xs font-medium text-danger-ink">
          {sendError}
        </p>
      )}

      <form
        onSubmit={handleSubmit}
        className="flex shrink-0 items-center gap-1.5 border-t border-white/8 bg-white/[0.02] p-3"
      >
        {recording ? (
          <>
            <div className="flex h-10 flex-1 items-center gap-2 rounded-xl border border-destructive/35 bg-destructive/10 px-3">
              <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-destructive" />
              <span className="tabular text-xs font-semibold text-danger-ink">
                {t("chat.recording")} {formatDuration(recordMs)}
              </span>
            </div>
            <Button type="button" size="sm" onClick={stopRecording} className="h-10 shrink-0">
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
              variant="ghost"
              size="icon"
              className="h-9 w-9 shrink-0"
              onClick={() => imageInputRef.current?.click()}
              disabled={busy}
              title={t("chat.attachImage")}
              aria-label={t("chat.attachImage")}
            >
              <ImagePlus className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-9 w-9 shrink-0"
              onClick={() => fileInputRef.current?.click()}
              disabled={busy}
              title={t("chat.attachFile")}
              aria-label={t("chat.attachFile")}
            >
              <Paperclip className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-9 w-9 shrink-0"
              onClick={() => void startRecording()}
              disabled={busy}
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
              className="h-10 min-w-0 flex-1"
            />
            <Button
              type="submit"
              size="icon"
              disabled={busy || !text.trim()}
              aria-label={t("room.chat.send")}
              className="h-9 w-9 shrink-0 rounded-lg"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            </Button>
          </>
        )}
      </form>
    </div>
  );
}

interface AttachmentContentProps {
  kind: Message["kind"];
  meta: FileMeta;
  ownerUserId: string | null;
  mine: boolean;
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
            className="max-h-64 max-w-full rounded-xl object-contain"
            data-stf-image
          />
        </a>
      );
    }
    if (kind === "voice") {
      return (
        <div className="flex flex-col gap-1 px-0.5 py-0.5">
          <audio controls src={url} className="h-9 w-56 max-w-full" data-stf-voice-audio />
          <span className="text-[10px] text-muted-foreground">
            {formatBytes(meta.size)}
            {meta.durationMs ? `（${formatDuration(meta.durationMs)}）` : ""}
          </span>
        </div>
      );
    }
    return (
      <a
        href={url}
        download={meta.name}
        className="flex items-center gap-2.5 rounded-xl border border-white/8 bg-white/[0.04] px-3 py-2 text-foreground transition-colors hover:border-primary/40 hover:bg-white/[0.06]"
      >
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">
          <FileIcon className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <p className="max-w-[180px] truncate text-xs font-semibold">{meta.name}</p>
          <p className="text-[10px] text-muted-foreground">
            {formatBytes(meta.size)}（{t("file.clickDownload")}）
          </p>
        </div>
      </a>
    );
  }

  // Own file whose local cache is gone (e.g. after a page reload): cannot be re-seeded.
  if (mine && !mesh.hasLocalFile(meta.id) && transfer.status === "idle") {
    return (
      <div className="flex items-center gap-2 px-1.5 py-1 text-xs text-muted-foreground">
        <FileIcon className="h-4 w-4" />
        <span>{t("file.error.localLost")}</span>
      </div>
    );
  }

  const downloading = transfer.status === "requesting" || transfer.status === "downloading";
  const error = localError ?? (transfer.status === "error" ? transfer.error : null);
  const percent =
    transfer.total > 0 ? Math.min(100, Math.round((transfer.received / transfer.total) * 100)) : 0;

  return (
    <div className="flex min-w-[210px] flex-col gap-2 px-0.5 py-0.5">
      <div className="flex items-center gap-2.5">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">
          {kind === "image" ? (
            <ImageIcon className="h-4 w-4" />
          ) : kind === "voice" ? (
            <Mic className="h-4 w-4" />
          ) : (
            <FileIcon className="h-4 w-4" />
          )}
        </span>
        <div className="min-w-0">
          <p className="max-w-[170px] truncate text-xs font-semibold text-foreground">
            {kind === "voice" ? t("file.voiceMessage") : meta.name}
          </p>
          <p className="text-[10px] text-muted-foreground">
            {formatBytes(meta.size)}
            {meta.durationMs ? `（${formatDuration(meta.durationMs)}）` : ""}
          </p>
        </div>
      </div>

      {downloading ? (
        <div className="flex items-center gap-2">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full w-full origin-left rounded-full bg-primary transition-transform duration-150"
              style={{ transform: `scaleX(${Math.max(0, Math.min(100, percent)) / 100})` }}
            />
          </div>
          <span className="tabular text-[10px] font-semibold text-muted-foreground">{percent}%</span>
        </div>
      ) : error ? (
        <div className="flex flex-col gap-1.5">
          <p
            role="alert"
            className="flex items-center gap-1 text-[10px] font-medium text-danger-ink"
          >
            <AlertCircle className="h-3 w-3 shrink-0" />
            {error}
          </p>
          <button
            type="button"
            onClick={requestDownload}
            className="w-fit cursor-pointer rounded-lg border border-white/12 px-2 py-0.5 text-[10px] font-semibold text-foreground transition-colors hover:bg-white/[0.06]"
          >
            {t("file.retry")}
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={requestDownload}
          data-stf-download={meta.id}
          className="inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/15 px-2.5 py-1 text-[11px] font-semibold text-primary transition-colors hover:bg-primary/25"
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
