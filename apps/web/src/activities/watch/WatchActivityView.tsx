import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Clock,
  Loader2,
  Pause,
  Play,
  Radio,
  Settings2,
  Tv,
  Upload,
} from "lucide-react";

import { SeekSlider } from "@/components/room/SeekSlider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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

  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const tick = useServerNowTicker(serverNow, 200);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const activeUrl = hasSource && !showForm ? (source?.url ?? "") : "";
  const format = activeUrl ? detectMediaFormat(activeUrl, { live: isLive }) : "native";

  useEffect(() => {
    if (hasSource) setShowForm(false);
  }, [hasSource]);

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

  async function send(action: string, data?: Record<string, unknown>): Promise<boolean> {
    setPending(true);
    setError(null);
    const res = await sendAction("stage", action, data);
    setPending(false);
    if (!res.ok) setError(res.error ?? t("activity.error.generic"));
    return res.ok;
  }

  if (!hasSource || showForm) {
    return (
      <div className="relative flex-1 p-5 sm:p-7">
        <div aria-hidden className="dot-grid pointer-events-none absolute inset-0 opacity-40" />
        {canControl ? (
          <div className="relative rounded-2xl border-2 border-ink bg-white/95 p-4 shadow-pop-sm sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-black">
                <Tv className="h-4 w-4 text-primary" />
                {t("activity.watch.noSource")}
              </div>
              {hasSource && (
                <Button variant="ghost" size="sm" onClick={() => setShowForm(false)}>
                  {t("activity.watch.change")}
                </Button>
              )}
            </div>
            <SourceForm
              roomCode={roomCode}
              pending={pending}
              onSubmit={async (data) => {
                const ok = await send("source.set", data);
                return ok;
              }}
            />
            {error && <ErrorMessage message={error} />}
          </div>
        ) : (
          <div className="relative flex min-h-40 flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-ink/25 p-6 text-center">
            <Tv className="h-8 w-8 text-primary/70" />
            <p className="text-sm font-bold text-muted-foreground">
              {t("activity.watch.waiting")}
            </p>
          </div>
        )}
      </div>
    );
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
    <div className="relative flex-1 p-5 sm:p-7">
      <div className="relative aspect-video w-full overflow-hidden rounded-2xl border-2 border-ink bg-[#140d10] shadow-pop-sm">
        <video
          ref={videoRef}
          className="absolute inset-0 h-full w-full bg-black object-contain"
          playsInline
          preload="auto"
        />

        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-start justify-between gap-2 p-3">
          <span className="inline-flex items-center gap-1.5 rounded-full border-2 border-ink bg-honey px-2.5 py-0.5 text-[10px] font-black text-ink">
            {isLive ? <Radio className="h-3 w-3" /> : <Tv className="h-3 w-3" />}
            {statusLabel}
          </span>
          <span className="max-w-[55%] truncate rounded-full border-2 border-ink bg-card/95 px-2.5 py-0.5 text-[11px] font-black text-ink">
            {source?.title || t("feature.watch")}
          </span>
        </div>

        {showOverlay && (
          <div
            className={cn(
              "absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 p-4 pt-10 text-center text-white",
              isPlaying
                ? "bg-black/55"
                : "bg-gradient-to-br from-[#2a161c]/95 via-[#231418]/92 to-[#33202a]/95",
            )}
          >
            {!isPlaying && (
              <>
                <p className="max-w-[90%] truncate text-lg font-black sm:text-xl">
                  {source?.title || t("feature.watch")}
                </p>
                {isLive ? (
                  <p className="text-3xl font-black tracking-[0.2em] text-honey">
                    LIVE <span className="animate-pulse">●</span>
                  </p>
                ) : (
                  <p className="font-mono text-4xl font-black tracking-wider sm:text-5xl">
                    {formatClock(pos)}
                    {dur > 0 && (
                      <span className="text-lg font-bold text-white/60">
                        {" "}
                        / {formatClock(dur)}
                      </span>
                    )}
                  </p>
                )}
              </>
            )}
            {gated && (
              <p className="rounded-full border-2 border-ink bg-honey px-3 py-1 text-[11px] font-black text-ink">
                {t("media.preparing")}
              </p>
            )}
            <p className="max-w-md truncate text-[10px] font-semibold text-white/55">
              {source?.url}
            </p>
            {engine.needsGesture && (
              <Button
                type="button"
                variant="secondary"
                onClick={engine.activate}
                className="mt-1"
              >
                <Play className="h-4 w-4" />
                {t("media.activate")}
              </Button>
            )}
            {engine.error && (
              <p
                role="alert"
                className="mt-1 flex max-w-md items-center gap-1.5 text-xs font-bold text-[#ffb3b3]"
              >
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                {engine.error}
              </p>
            )}
          </div>
        )}

        {/* Progress strip */}
        <div className="absolute inset-x-0 bottom-0 h-2 border-t-2 border-ink bg-white/20">
          <div
            className="h-full bg-gradient-to-r from-primary to-honey transition-[width] duration-200"
            style={{ width: isLive ? "100%" : dur > 0 ? `${progress}%` : "0%" }}
          />
        </div>
      </div>

      <div className="relative mt-3 flex flex-wrap items-center gap-2">
        {canControl ? (
          <>
            {!isLive && (
              <Button
                size="sm"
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
                  className="h-9 w-9"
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
                  className="h-9 w-9"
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
            <Button
              variant="outline"
              size="sm"
              className={cn(!isLive && dur > 0 ? "" : "ml-auto")}
              onClick={() => setShowForm(true)}
              disabled={pending}
            >
              <Settings2 className="h-3.5 w-3.5" />
              {t("activity.watch.change")}
            </Button>
          </>
        ) : (
          <span className="text-[11px] font-bold text-muted-foreground">
            {t("activity.controlHint")}
          </span>
        )}
        {dur > 0 && (
          <span className="ml-auto hidden font-mono text-[11px] font-black text-muted-foreground sm:inline">
            {formatClock(pos)} / {formatClock(dur)}
          </span>
        )}
      </div>

      {error && <ErrorMessage message={error} />}

      <p className="relative mt-2 flex items-center gap-1.5 text-[10px] font-bold text-muted-foreground">
        <Clock className="h-3 w-3" />
        {clockSynced
          ? t("activity.clock", { offset: Math.round(clockOffset) })
          : t("activity.clock.unsynced")}
      </p>
    </div>
  );
}

function ErrorMessage({ message }: { message: string }) {
  return (
    <p
      role="alert"
      className="relative mt-2 flex items-center gap-1.5 text-[11px] font-bold text-destructive"
    >
      <AlertCircle className="h-3.5 w-3.5" />
      {message}
    </p>
  );
}

interface SourceFormProps {
  roomCode: string;
  pending: boolean;
  onSubmit: (data: Record<string, unknown>) => Promise<boolean>;
}

function SourceForm({ roomCode, pending, onSubmit }: SourceFormProps) {
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<"vod" | "live">("vod");
  const [duration, setDuration] = useState("");
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [uploadMsg, setUploadMsg] = useState<string | null>(null);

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

  return (
    <form onSubmit={handleSubmit} className="mt-3 flex flex-col gap-3" noValidate>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5 sm:col-span-2">
          <Label htmlFor="watch-url">
            <span className="text-primary">✦</span>
            {t("activity.watch.url")}
          </Label>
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
          <Label htmlFor="watch-title">
            <span className="text-primary">✦</span>
            {t("activity.watch.title")}
          </Label>
          <Input
            id="watch-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t("activity.watch.title.placeholder")}
            maxLength={100}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="watch-duration">
            <span className="text-primary">✦</span>
            {t("activity.watch.duration")}
          </Label>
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

      <div className="flex flex-wrap items-center gap-2 rounded-xl border-2 border-dashed border-ink/25 bg-secondary/30 px-3 py-2">
        <label
          className={cn(
            "inline-flex cursor-pointer items-center gap-1.5 rounded-xl border-2 border-ink bg-card px-3 py-1.5 text-xs font-black shadow-pop-sm transition-colors hover:bg-secondary",
            uploading && "pointer-events-none opacity-70",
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
        <span className="text-[10px] font-semibold text-muted-foreground">
          {uploadMsg ?? t("media.upload.hint")}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-black text-ink/80">{t("activity.watch.kind")}</span>
        {(["vod", "live"] as const).map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={kind === k}
            onClick={() => setKind(k)}
            className={cn(
              "h-9 cursor-pointer rounded-xl border-2 px-3 text-xs font-black transition-all duration-150",
              kind === k
                ? "border-ink bg-honey text-ink shadow-pop-sm"
                : "border-ink/15 bg-white text-muted-foreground hover:border-ink/40 hover:text-ink",
            )}
          >
            {k === "vod" ? t("activity.watch.kind.vod") : t("activity.watch.kind.live")}
          </button>
        ))}
        <span className="hidden text-[10px] font-semibold text-muted-foreground md:inline">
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
    </form>
  );
}
