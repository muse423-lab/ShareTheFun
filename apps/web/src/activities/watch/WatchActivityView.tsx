import { useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Clock,
  FolderOpen,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Tv,
} from "lucide-react";

import { FilePickerDialog } from "@/components/room/FilePickerDialog";
import { SeekSlider } from "@/components/room/SeekSlider";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { useMediaEngine } from "@/hooks/useMediaEngine";
import { useServerNowTicker } from "@/hooks/useServerNow";
import { t } from "@/i18n";
import type { WatchState } from "@/lib/activity-types";
import { detectMediaFormat } from "@/lib/media-source";
import { formatClock, playbackPosition } from "@/lib/sync-engine";
import { cn } from "@/lib/utils";
import type { ActivityViewProps } from "@/activities/types";

/**
 * "Watch together" stage activity. Media is added exclusively from the right
 * side file management panel ("一起看" file library); the stage only plays and
 * switches between those library files, plus manual sync and pause/seek.
 */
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

  const { toast } = useToast();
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
              <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
                {t("activity.watch.noSourceDesc")}
              </p>
              <Button
                variant="outline"
                className="mt-2"
                onClick={() => setPickerOpen(true)}
                disabled={pending}
              >
                <FolderOpen className="h-4 w-4" />
                {t("room.files.pickFromLibrary")}
              </Button>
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
                <Button
                  variant="outline"
                  size="sm"
                  className={cn("h-9 gap-1.5", (isLive || dur === 0) && "ml-auto")}
                  onClick={() => setPickerOpen(true)}
                  disabled={pending}
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  {t("room.files.switch")}
                </Button>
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
    </div>
  );
}
