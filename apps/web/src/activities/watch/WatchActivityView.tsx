import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import * as Dialog from "@radix-ui/react-dialog";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Clock,
  FolderOpen,
  Loader2,
  Pause,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Settings2,
  Tv,
  Upload,
  X,
} from "lucide-react";

import { FilePickerDialog } from "@/components/room/FilePickerDialog";
import { SeekSlider } from "@/components/room/SeekSlider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/toast";
import { useMediaEngine } from "@/hooks/useMediaEngine";
import { useServerNowTicker } from "@/hooks/useServerNow";
import { t } from "@/i18n";
import type { WatchState } from "@/lib/activity-types";
import { api, ApiError } from "@/lib/api";
import { detectMediaFormat } from "@/lib/media-source";
import { readMediaDuration } from "@/lib/media-meta";
import { formatClock, playbackPosition } from "@/lib/sync-engine";
import { cn } from "@/lib/utils";
import type { ActivityViewProps } from "@/activities/types";

export function WatchActivityView({
  envelope,
  roomCode,
  canControl,
  serverNow,
  clockOffset,
  clockSynced,
  sendAction,
}: ActivityViewProps) {
  const state = envelope.state as WatchState | null;
  const source = state?.source;
  const playback = state?.playback;
  const hasSource = Boolean(source?.url);
  const isLive = source?.kind === "live";

  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const tick = useServerNowTicker(serverNow, 200);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const activeUrl = hasSource ? (source?.url ?? "") : "";
  const format = activeUrl ? detectMediaFormat(activeUrl, { live: isLive }) : "native";

  const engine = useMediaEngine<HTMLVideoElement>({
    mediaRef: videoRef,
    url: activeUrl,
    format,
    live: isLive,
    playback: activeUrl ? playback : undefined,
    serverNow,
    onReady: () => {
      void sendAction("stage", "media.ready");
    },
    onEnded: () => {
      void sendAction("stage", "ended");
    },
  });

  function handleSync() {
    engine.syncNow();
    toast(t("activity.sync.done"), "success");
  }

  async function send(action: string, data?: Record<string, unknown>): Promise<boolean> {
    setPending(true);
    setError(null);
    const res = await sendAction("stage", action, data);
    setPending(false);
    if (!res.ok) {
      setError(res.error ?? t("activity.error.generic"));
      return false;
    }
    return true;
  }

  /** Register a source added from the stage dialog in the room file library. */
  async function syncSourceToLibrary(data: Record<string, unknown>) {
    const url = typeof data.url === "string" ? data.url.trim() : "";
    if (!url) return;
    const kind = data.kind === "live" ? "live" : "vod";
    const rawTitle = typeof data.title === "string" ? data.title.trim() : "";
    const name = (rawTitle || t("feature.watch")).slice(0, 80);
    const rawDuration = typeof data.duration === "number" ? data.duration : 0;
    try {
      await api.rooms.createItem(roomCode, {
        name,
        url,
        mediaType: kind,
        duration: kind === "live" ? 0 : rawDuration > 0 ? rawDuration : 0,
        parentId: null,
      });
      await queryClient.invalidateQueries({ queryKey: ["room-files", roomCode] });
    } catch (err) {
      toast(err instanceof ApiError ? err.message : t("common.error"), "error");
    }
  }

  const status = playback?.status ?? "idle";
  const isPlaying = status === "playing";
  const pos = isLive ? 0 : playbackPosition(playback, tick);
  const dur = source?.duration ?? 0;
  const progress = dur > 0 ? Math.min(100, (pos / dur) * 100) : 0;
  const statusLabel = isLive
    ? t("activity.watch.status.live")
    : t(`activity.watch.status.${status}`);
  const gated =
    isPlaying && !isLive && Boolean(playback) && tick < (playback?.anchor.serverTime ?? 0);
  const showOverlay = !isPlaying || gated || engine.needsGesture || Boolean(engine.error);

  return (
    <div className="relative flex min-h-full flex-col p-4 sm:p-5">
      {!hasSource ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 py-12 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-white/8 bg-white/[0.04] text-primary">
            <Tv className="h-6 w-6" />
          </span>
          {canControl ? (
            <>
              <p className="text-sm font-semibold text-foreground">
                {t("activity.watch.noSource")}
              </p>
              <p className="max-w-sm text-xs text-muted-foreground">
                {t("activity.watch.noSourceDesc")}
              </p>
              <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                <Button onClick={() => setDialogOpen(true)}>
                  <Plus className="h-4 w-4" />
                  {t("activity.watch.set")}
                </Button>
                <Button variant="outline" onClick={() => setPickerOpen(true)} disabled={pending}>
                  <FolderOpen className="h-4 w-4" />
                  {t("room.files.pickFromLibrary")}
                </Button>
              </div>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">{t("activity.watch.waiting")}</p>
          )}
        </div>
      ) : (
        <>
          <div className="relative aspect-video w-full overflow-hidden rounded-xl border border-white/8 bg-black">
            <video
              ref={videoRef}
              className="absolute inset-0 h-full w-full object-contain"
              playsInline
              preload="auto"
            />

            <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-start justify-between gap-2 p-3">
              <span className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-black/55 px-2 py-0.5 text-[11px] font-medium text-white/90 backdrop-blur-sm">
                {isLive ? <Radio className="h-3 w-3" /> : <Tv className="h-3 w-3" />}
                {statusLabel}
              </span>
              <span className="max-w-[55%] truncate rounded-md border border-white/10 bg-black/55 px-2 py-0.5 text-[11px] font-medium text-white/90 backdrop-blur-sm">
                {source?.title || t("feature.watch")}
              </span>
            </div>

            {showOverlay && (
              <div
                className={cn(
                  "absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 p-4 pt-10 text-center text-white",
                  isPlaying ? "bg-black/60" : "bg-gradient-to-b from-[#0b1020]/85 to-black/85",
                )}
              >
                {!isPlaying && (
                  <>
                    <p className="max-w-[90%] truncate text-lg font-bold sm:text-xl">
                      {source?.title || t("feature.watch")}
                    </p>
                    {isLive ? (
                      <p className="text-3xl font-black tracking-[0.2em] text-primary">
                        LIVE <span className="animate-soft-pulse">●</span>
                      </p>
                    ) : (
                      <p className="tabular font-mono text-4xl font-bold tracking-wider sm:text-5xl">
                        {formatClock(pos)}
                        {dur > 0 && (
                          <span className="text-lg font-normal text-white/55">
                            {" "}
                            / {formatClock(dur)}
                          </span>
                        )}
                      </p>
                    )}
                  </>
                )}
                {gated && (
                  <p className="rounded-full border border-primary/40 bg-primary/15 px-3 py-1 text-[11px] font-medium text-primary">
                    {t("media.preparing")}
                  </p>
                )}
                <p className="max-w-md truncate text-[10px] text-white/50">{source?.url}</p>
                {engine.needsGesture && (
                  <Button type="button" className="mt-1" onClick={engine.activate}>
                    <Play className="h-4 w-4" />
                    {t("media.activate")}
                  </Button>
                )}
                {engine.error && (
                  <p
                    role="alert"
                    className="mt-1 flex max-w-md items-center gap-1.5 text-xs font-medium text-[#ffc3d2]"
                  >
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    {engine.error}
                  </p>
                )}
              </div>
            )}

            <div className="absolute inset-x-0 bottom-0 h-1 bg-white/15">
              <div
                className="h-full bg-primary transition-[width] duration-200"
                style={{ width: isLive ? "100%" : dur > 0 ? `${progress}%` : "0%" }}
              />
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {canControl ? (
              <>
                {!isLive && (
                  <Button
                    size="sm"
                    className="h-9"
                    onClick={() => void send(isPlaying ? "pause" : "play")}
                    disabled={pending}
                  >
                    {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                    {isPlaying ? t("activity.control.pause") : t("activity.control.play")}
                  </Button>
                )}
                {!isLive && (
                  <>
                    <Button
                      variant="outline"
                      size="icon"
                      onClick={() => void send("seek", { position: Math.max(0, pos - 10) })}
                      disabled={pending}
                      title={t("activity.control.back10")}
                      aria-label={t("activity.control.back10")}
                    >
                      <ArrowLeft className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="outline"
                      size="icon"
                      onClick={() =>
                        void send("seek", {
                          position: dur > 0 ? Math.min(dur, pos + 10) : pos + 10,
                        })
                      }
                      disabled={pending}
                      title={t("activity.control.forward10")}
                      aria-label={t("activity.control.forward10")}
                    >
                      <ArrowRight className="h-4 w-4" />
                    </Button>
                    {dur > 0 && (
                      <SeekSlider
                        duration={dur}
                        position={pos}
                        disabled={pending}
                        onCommit={(v) => void send("seek", { position: v })}
                      />
                    )}
                  </>
                )}
                {!isLive && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-9 gap-1.5"
                    onClick={handleSync}
                    title={t("activity.sync.hint")}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    {t("activity.sync.button")}
                  </Button>
                )}
                <div
                  className={cn(
                    "flex flex-wrap items-center gap-2",
                    isLive || dur === 0 ? "ml-auto" : "",
                  )}
                >
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-9"
                    onClick={() => setPickerOpen(true)}
                    disabled={pending}
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    {t("room.files.switch")}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-9"
                    onClick={() => setDialogOpen(true)}
                    disabled={pending}
                  >
                    <Settings2 className="h-3.5 w-3.5" />
                    {t("activity.watch.change")}
                  </Button>
                </div>
              </>
            ) : (
              <>
                <span className="text-xs text-muted-foreground">{t("activity.controlHint")}</span>
                {!isLive && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-9 gap-1.5"
                    onClick={handleSync}
                    title={t("activity.sync.hint")}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    {t("activity.sync.button")}
                  </Button>
                )}
              </>
            )}
            {dur > 0 && (
              <span className="tabular hidden font-mono text-xs text-muted-foreground sm:inline">
                {formatClock(pos)}{" "}
                <span>/ {formatClock(dur)}</span>
              </span>
            )}
          </div>

          {error && (
            <p role="alert" className="mt-2 flex items-center gap-1.5 text-xs font-medium text-[#ffc3d2]">
              <AlertCircle className="h-3.5 w-3.5" />
              {error}
            </p>
          )}

          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <Clock className="h-3 w-3" />
              {clockSynced
                ? t("activity.clock", { offset: Math.round(clockOffset) })
                : t("activity.clock.unsynced")}
            </span>
            <span className="lg:hidden">{t("common.desktopRecommended")}</span>
          </div>
        </>
      )}

      <FilePickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        roomCode={roomCode}
        filter="video"
        pending={pending}
        onPick={(file) =>
          send("source.set", {
            url: file.url,
            kind: file.mediaType === "live" ? "live" : "vod",
            title: file.name,
            duration: file.mediaType === "live" ? 0 : file.duration || 0,
          })
        }
      />

      <WatchSourceDialog
        open={dialogOpen}
        onOpenChange={(next) => {
          if (!pending) setDialogOpen(next);
        }}
        roomCode={roomCode}
        pending={pending}
        error={error}
        autoPlay={!hasSource}
        onSubmit={async (data) => {
          const ok = await send("source.set", data);
          if (ok) {
            setDialogOpen(false);
            void syncSourceToLibrary(data);
          }
          return ok;
        }}
      />
    </div>
  );
}

interface WatchSourceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  roomCode: string;
  pending: boolean;
  error: string | null;
  autoPlay?: boolean;
  onSubmit: (data: Record<string, unknown>) => Promise<boolean>;
}

function WatchSourceDialog({
  open,
  onOpenChange,
  roomCode,
  pending,
  error,
  onSubmit,
}: WatchSourceDialogProps) {
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<"vod" | "live">("vod");
  const [duration, setDuration] = useState("");
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [uploadMsg, setUploadMsg] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setLocalError(null);
      setUploadMsg(null);
    }
  }, [open]);

  async function handleFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setProgress(0);
    setUploadMsg(null);
    try {
      const res = await api.rooms.uploadRelay(roomCode, file, setProgress);
      const durationSec = await readMediaDuration(res.url, "video");
      setUrl(res.url);
      setTitle((prev) => prev.trim() || res.name);
      setKind("vod");
      setDuration(durationSec > 0 ? String(durationSec) : "");
      setUploadMsg(t("media.upload.done", { name: res.name }));
    } catch (err) {
      setUploadMsg(err instanceof ApiError ? err.message : t("activity.error.generic"));
    }
    setUploading(false);
    e.target.value = "";
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setLocalError(null);
    if (!url.trim()) {
      setLocalError(t("activity.watch.noSourceDesc"));
      return;
    }
    const dur = Number(duration);
    const ok = await onSubmit({
      url: url.trim(),
      kind,
      title: title.trim(),
      duration: kind === "vod" && Number.isFinite(dur) && dur > 0 ? dur : 0,
    });
    if (ok) {
      setUrl("");
      setTitle("");
      setDuration("");
      setKind("vod");
      setUploadMsg(null);
    }
  }

  const shownError = localError ?? error;

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!pending && !uploading) onOpenChange(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[92vh] w-[calc(100vw-2rem)] max-w-xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-white/10 bg-elevated p-6 shadow-float focus:outline-none sm:p-7">
          <div className="flex items-start justify-between gap-3">
            <div>
              <Dialog.Title className="text-xl font-bold tracking-tight">
                {t("activity.watch.dialogTitle")}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-muted-foreground">
                {t("activity.watch.noSourceDesc")}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button variant="ghost" size="icon" aria-label={t("common.close")}>
                <X className="h-4 w-4" />
              </Button>
            </Dialog.Close>
          </div>

          <form onSubmit={handleSubmit} className="mt-5 flex flex-col gap-4" noValidate>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5 sm:col-span-2">
                <Label htmlFor="watch-url">{t("activity.watch.url")}</Label>
                <Input
                  id="watch-url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder={t("activity.watch.url.placeholder")}
                  maxLength={2048}
                  required
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="watch-title">{t("activity.watch.title")}</Label>
                <Input
                  id="watch-title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t("activity.watch.title.placeholder")}
                  maxLength={100}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="watch-duration">{t("activity.watch.duration")}</Label>
                <Input
                  id="watch-duration"
                  type="number"
                  min={0}
                  step={1}
                  value={duration}
                  onChange={(e) => setDuration(e.target.value)}
                  disabled={kind === "live"}
                  placeholder="0"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-white/15 bg-white/[0.02] px-3 py-2">
              <label
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-white/12 px-3 py-1.5 text-xs font-semibold text-foreground transition-colors hover:bg-white/[0.06]",
                  uploading && "pointer-events-none opacity-60",
                )}
              >
                {uploading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                {uploading
                  ? t("media.upload.uploading", { percent: progress })
                  : t("media.upload.video")}
                <input
                  type="file"
                  accept="video/*,.mp4,.webm,.mkv,.mov,.m4v"
                  className="sr-only"
                  onChange={(e) => void handleFile(e)}
                  disabled={uploading}
                />
              </label>
              <span className="text-[11px] text-muted-foreground">
                {uploadMsg ?? t("media.upload.hint")}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-muted-foreground">
                {t("activity.watch.kind")}
              </span>
              {(["vod", "live"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={kind === k}
                  onClick={() => setKind(k)}
                  className={cn(
                    "h-8 cursor-pointer rounded-lg border px-3 text-xs font-semibold transition-colors",
                    kind === k
                      ? "border-primary/60 bg-primary/20 text-primary"
                      : "border-white/10 bg-white/[0.03] text-muted-foreground hover:border-white/25 hover:text-foreground",
                  )}
                >
                  {k === "vod" ? t("activity.watch.kind.vod") : t("activity.watch.kind.live")}
                </button>
              ))}
              <span className="hidden text-[11px] text-muted-foreground/70 md:inline">
                {t("media.formats")}
              </span>
              <Button type="submit" className="ml-auto" disabled={pending || uploading}>
                {pending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Play className="h-4 w-4" />
                )}
                {t("activity.watch.start")}
              </Button>
            </div>

            {shownError && (
              <p
                role="alert"
                className="flex items-center gap-1.5 rounded-xl border border-destructive/35 bg-destructive/10 px-3.5 py-2.5 text-xs font-medium text-[#ffc3d2]"
              >
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                {shownError}
              </p>
            )}
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
