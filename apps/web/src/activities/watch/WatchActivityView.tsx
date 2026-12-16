import { useEffect, useRef, useState } from "react";
import Artplayer from "artplayer";
import Hls from "hls.js";
import mpegts from "mpegts.js";
import {
  AlertCircle,
  Clock,
  FolderOpen,
  Loader2,
  Play,
  Radio,
  RefreshCw,
  Tv,
} from "lucide-react";

import { FilePickerDialog } from "@/components/room/FilePickerDialog";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { useArtPlayerSync, type ArtPlayerSyncControls } from "@/hooks/useArtPlayerSync";
import { useServerNowTicker } from "@/hooks/useServerNow";
import { t } from "@/i18n";
import type { WatchState } from "@/lib/activity-types";
import { detectMediaFormat, proxiedMediaUrl } from "@/lib/media-source";
import { formatClock, playbackPosition } from "@/lib/sync-engine";
import { cn } from "@/lib/utils";
import type { ActivityViewProps } from "@/activities/types";

interface LocalControlHandlers {
  onPlay: () => void;
  onPause: () => void;
  onSeek: (time: number) => void;
  onSeekBy: (delta: number) => void;
}

/**
 * "Watch together" stage activity built on ArtPlayer. Media is added from the
 * right-side 一起看 file library; ArtPlayer renders the video and UI while
 * useArtPlayerSync keeps its HTMLVideoElement aligned with the shared server
 * timeline. Local play/pause/seek interactions are translated to server
 * actions (controllers only) and reverted for non-controllers.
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
  const activeUrl = hasSource ? (source?.url ?? "") : "";
  const isLive = source?.kind === "live";
  const format = activeUrl ? detectMediaFormat(activeUrl, { live: isLive }) : "native";

  const { toast } = useToast();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [playerError, setPlayerError] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);

  // Refs read by ArtPlayer event handlers / customType closures.
  const playbackRef = useRef(playback);
  playbackRef.current = playback;
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const canControlRef = useRef(canControl);
  canControlRef.current = canControl;
  const liveRef = useRef(isLive);
  liveRef.current = isLive;
  const serverNowRef = useRef(serverNow);
  serverNowRef.current = serverNow;

  // While a local control action awaits authoritative server state, the drift
  // correction loop pauses so it does not fight the user's action.
  const holdRef = useRef(false);
  const holdTimerRef = useRef<number | null>(null);
  const seekTimerRef = useRef<number | null>(null);
  const controlRef = useRef<LocalControlHandlers | null>(null);
  const syncRef = useRef<ArtPlayerSyncControls | null>(null);

  const sync = useArtPlayerSync({
    video,
    live: isLive,
    playback: activeUrl ? playback : undefined,
    serverNow,
    onReady: () => {
      void sendAction("stage", "media.ready");
    },
    onEnded: () => {
      void sendAction("stage", "ended");
    },
    holdRef,
  });
  syncRef.current = sync;

  const tick = useServerNowTicker(serverNow, 250);
  const status = playback?.status ?? "idle";
  const isPlaying = status === "playing";
  const dur = source?.duration ?? 0;
  const pos = isLive ? 0 : playbackPosition(playback, tick);
  const statusLabel = isLive
    ? t("activity.watch.status.live")
    : t(`activity.watch.status.${status}`);
  const gated =
    isPlaying && !isLive && Boolean(playback) && tick < (playback?.anchor.serverTime ?? 0);

  function clearHoldTimer() {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  }

  function releaseHold() {
    holdRef.current = false;
    clearHoldTimer();
  }

  function beginHold() {
    holdRef.current = true;
    clearHoldTimer();
    holdTimerRef.current = window.setTimeout(() => {
      holdRef.current = false;
      holdTimerRef.current = null;
    }, 1400);
  }

  // Authoritative state arrived (or the track changed): stop holding local playback.
  useEffect(() => {
    releaseHold();
  }, [playback, activeUrl]);

  useEffect(
    () => () => {
      clearHoldTimer();
      if (seekTimerRef.current !== null) {
        window.clearTimeout(seekTimerRef.current);
        seekTimerRef.current = null;
      }
      holdRef.current = false;
    },
    [],
  );

  async function sendControl(action: string, data?: Record<string, unknown>) {
    beginHold();
    setError(null);
    const res = await sendAction("stage", action, data);
    if (!res.ok) {
      setError(res.error ?? t("activity.error.generic"));
      releaseHold();
      syncRef.current?.syncNow();
      return;
    }
    // Wait briefly for the authoritative playback state; the effect above
    // releases the hold as soon as it arrives.
    clearHoldTimer();
    holdTimerRef.current = window.setTimeout(() => {
      holdRef.current = false;
      holdTimerRef.current = null;
    }, 1000);
  }

  function onLocalPlay() {
    const pb = playbackRef.current;
    if (!canControlRef.current || liveRef.current) {
      syncRef.current?.syncNow();
      return;
    }
    if (!pb || pb.status !== "playing") {
      void sendControl("play");
      return;
    }
    // Already playing on the server (e.g. unlocking autoplay): just align local playback.
    syncRef.current?.syncNow();
  }

  function onLocalPause() {
    const pb = playbackRef.current;
    if (!canControlRef.current || liveRef.current || !pb || pb.status !== "playing") {
      syncRef.current?.syncNow();
      return;
    }
    void sendControl("pause");
  }

  function onLocalSeek(time: number) {
    if (!canControlRef.current || liveRef.current) {
      syncRef.current?.syncNow();
      return;
    }
    if (!Number.isFinite(time)) return;
    // Keep the hold active immediately while dragging the progress bar.
    beginHold();
    if (seekTimerRef.current !== null) window.clearTimeout(seekTimerRef.current);
    const durNow = sourceRef.current?.duration ?? 0;
    const clamped = Math.max(0, durNow > 0 ? Math.min(durNow, time) : time);
    seekTimerRef.current = window.setTimeout(() => {
      seekTimerRef.current = null;
      void sendControl("seek", { position: clamped });
    }, 120);
  }

  function onSeekBy(delta: number) {
    if (!canControlRef.current || liveRef.current) return;
    const pb = playbackRef.current;
    const now = serverNowRef.current();
    const basePos = pb && pb.status !== "idle" ? playbackPosition(pb, now) : 0;
    const durNow = sourceRef.current?.duration ?? 0;
    const target = basePos + delta;
    const clamped = Math.max(0, durNow > 0 ? Math.min(durNow, target) : target);
    if (seekTimerRef.current !== null) {
      window.clearTimeout(seekTimerRef.current);
      seekTimerRef.current = null;
    }
    void sendControl("seek", { position: clamped });
  }

  controlRef.current = { onPlay: onLocalPlay, onPause: onLocalPause, onSeek: onLocalSeek, onSeekBy };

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

  function handleSync() {
    sync.syncNow();
    toast(t("activity.sync.done"), "success");
  }

  // ---- ArtPlayer instance (recreated when the source / live mode changes) ----
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !activeUrl) {
      setVideo(null);
      return;
    }
    setPlayerError(null);
    setVideo(null);
    let disposed = false;
    let hls: Hls | null = null;
    let flv: mpegts.Player | null = null;
    const fail = (message: string) => {
      if (!disposed) setPlayerError(message);
    };
    const proxied = proxiedMediaUrl(activeUrl);
    const type = format === "hls" ? "m3u8" : format === "flv" ? "flv" : "native";

    const art = new Artplayer({
      container,
      url: proxied,
      type,
      theme: "#6ea8ff",
      lang: "zh-cn",
      autoplay: false,
      muted: false,
      volume: 0.8,
      isLive,
      playsInline: true,
      autoSize: false,
      autoMini: false,
      setting: false,
      playbackRate: false,
      aspectRatio: false,
      flip: false,
      screenshot: false,
      hotkey: false,
      pip: true,
      airplay: false,
      fullscreen: true,
      fullscreenWeb: false,
      miniProgressBar: false,
      backdrop: true,
      lock: false,
      gesture: false,
      fastForward: false,
      autoPlayback: false,
      autoOrientation: false,
      customType: {
        m3u8: (media: HTMLVideoElement, url: string) => {
          if (disposed) return;
          if (Hls.isSupported()) {
            const instance = new Hls({
              enableWorker: true,
              lowLatencyMode: isLive,
              backBufferLength: isLive ? 10 : 90,
              maxBufferLength: isLive ? 20 : 30,
            });
            hls = instance;
            instance.on(Hls.Events.ERROR, (_event, data) => {
              if (!data.fatal) return;
              if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
                instance.startLoad();
              } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
                instance.recoverMediaError();
              } else {
                fail(t("media.error.load"));
              }
            });
            instance.loadSource(url);
            instance.attachMedia(media);
          } else if (media.canPlayType("application/vnd.apple.mpegurl")) {
            media.src = url;
            media.load();
          } else {
            fail(t("media.error.hls_unsupported"));
          }
        },
        flv: (media: HTMLVideoElement, url: string) => {
          if (disposed) return;
          if (mpegts.isSupported()) {
            const player = mpegts.createPlayer(
              { type: "flv", isLive, url, cors: true, hasAudio: true, hasVideo: true },
              {
                enableWorker: true,
                enableStashBuffer: false,
                liveBufferLatencyChasing: isLive,
                autoCleanupSourceBuffer: true,
              },
            );
            flv = player;
            player.on(mpegts.Events.ERROR, () => fail(t("media.error.load")));
            player.attachMediaElement(media);
            player.load();
          } else {
            fail(t("media.error.flv_unsupported"));
          }
        },
        native: (media: HTMLVideoElement, url: string) => {
          if (disposed) return;
          media.src = url;
          media.load();
        },
      },
      controls:
        canControl && !isLive
          ? [
              {
                name: "back10",
                position: "left",
                index: 15,
                html: '<span style="font-size:12px;font-weight:700;letter-spacing:-0.02em">-10s</span>',
                tooltip: t("activity.control.back10"),
                click: () => controlRef.current?.onSeekBy(-10),
              },
              {
                name: "forward10",
                position: "left",
                index: 16,
                html: '<span style="font-size:12px;font-weight:700;letter-spacing:-0.02em">+10s</span>',
                tooltip: t("activity.control.forward10"),
                click: () => controlRef.current?.onSeekBy(10),
              },
            ]
          : [],
    });

    art.on("play", () => controlRef.current?.onPlay());
    art.on("pause", () => controlRef.current?.onPause());
    art.on("seek", (currentTime: number) => controlRef.current?.onSeek(currentTime));
    art.on("error", () => fail(t("media.error.load")));

    setVideo(art.video);

    return () => {
      disposed = true;
      if (hls) {
        hls.destroy();
        hls = null;
      }
      if (flv) {
        try {
          flv.pause();
          flv.unload();
          flv.detachMediaElement();
          flv.destroy();
        } catch {
          // ignore
        }
        flv = null;
      }
      art.destroy(true);
      setVideo(null);
    };
  }, [activeUrl, format, isLive, canControl]);

  const shownError = playerError ?? error;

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
            <div
              ref={containerRef}
              data-stf-artplayer
              className={cn("absolute inset-0 h-full w-full", !canControl && "watch-player-locked")}
            />

            <div className="pointer-events-none absolute left-3 top-3 z-10 flex items-start gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-black/55 px-2 py-0.5 text-[11px] font-medium text-white/90 backdrop-blur-sm">
                {isLive ? <Radio className="h-3 w-3" /> : <Tv className="h-3 w-3" />}
                {statusLabel}
              </span>
            </div>
            <div className="pointer-events-none absolute right-3 top-3 z-10 max-w-[55%]">
              <span className="block truncate rounded-md border border-white/10 bg-black/55 px-2 py-0.5 text-[11px] font-medium text-white/90 backdrop-blur-sm">
                {source?.title || t("feature.watch")}
              </span>
            </div>

            {gated && !sync.needsGesture && (
              <div className="pointer-events-none absolute left-1/2 top-14 z-10 -translate-x-1/2">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/40 bg-black/65 px-3 py-1 text-[11px] font-medium text-primary backdrop-blur-sm">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {t("media.preparing")}
                </span>
              </div>
            )}

            {sync.needsGesture && isPlaying && (
              <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/55">
                <Button type="button" onClick={sync.activate}>
                  <Play className="h-4 w-4" />
                  {t("media.activate")}
                </Button>
              </div>
            )}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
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
            {canControl ? (
              <Button
                variant="outline"
                size="sm"
                className="h-9 gap-1.5"
                onClick={() => setPickerOpen(true)}
                disabled={pending}
              >
                <FolderOpen className="h-3.5 w-3.5" />
                {t("room.files.switch")}
              </Button>
            ) : (
              <span className="text-xs text-muted-foreground">{t("activity.controlHint")}</span>
            )}
            {dur > 0 && !isLive && (
              <span className="tabular ml-auto hidden font-mono text-xs text-muted-foreground sm:inline">
                {formatClock(pos)} <span>/ {formatClock(dur)}</span>
              </span>
            )}
          </div>

          {shownError && (
            <p
              role="alert"
              className="mt-2 flex items-center gap-1.5 text-xs font-medium text-[#ffc3d2]"
            >
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              {shownError}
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
