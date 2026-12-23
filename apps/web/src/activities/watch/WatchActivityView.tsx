import { useEffect, useRef, useState } from "react";
import Artplayer, { type Option } from "artplayer";
import artplayerPluginDanmuku, { type Danmu } from "artplayer-plugin-danmuku";
import Hls from "hls.js";
import mpegts from "mpegts.js";
import {
  AlertCircle,
  Clock,
  Loader2,
  Play,
  Radio,
  Tv,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api";
import { useArtPlayerSync, type ArtPlayerSyncControls } from "@/hooks/useArtPlayerSync";
import { useMediaSourceUrl } from "@/hooks/useMediaSourceUrl";
import { useServerNowTicker } from "@/hooks/useServerNow";
import { t } from "@/i18n";
import type { WatchState } from "@/lib/activity-types";
import { compatibilityWarning } from "@/lib/media-compat";
import { detectMediaFormat } from "@/lib/media-source";
import { playbackPosition } from "@/lib/sync-engine";
import { cn } from "@/lib/utils";
import type { ActivityViewProps } from "@/activities/types";

interface LocalControlHandlers {
  onPlay: () => void;
  onPause: () => void;
  onSeek: (time: number) => void;
  onSeekBy: (delta: number) => void;
  onSync: () => void;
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
  const direct = Boolean(source?.direct);
  const detectedFormat = activeUrl ? detectMediaFormat(activeUrl, { live: isLive }) : "native";
  const {
    mediaUrl,
    loading: resolvingSource,
    error: resolveError,
    formatHint,
  } = useMediaSourceUrl({
    url: activeUrl,
    direct,
    source: source?.source,
    bvid: source?.bvid,
    cid: source?.cid,
    liveRoomId: source?.liveRoomId,
    roomCode,
  });
  const format = formatHint ?? detectedFormat;

  const { toast } = useToast();
  const [error, setError] = useState<string | null>(null);
  const [playerError, setPlayerError] = useState<string | null>(null);
  const bilibiliCid =
    source?.source === "bilibili" && typeof source?.cid === "number" && source.cid > 0
      ? source.cid
      : 0;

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

  function handleSync() {
    sync.syncNow();
    toast(t("activity.sync.done"), "success");
  }

  controlRef.current = {
    onPlay: onLocalPlay,
    onPause: onLocalPause,
    onSeek: onLocalSeek,
    onSeekBy: onSeekBy,
    onSync: handleSync,
  };

  // ---- ArtPlayer instance (recreated when the source / live mode changes) ----
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !mediaUrl) {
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
    const proxied = mediaUrl;
    const type = format === "hls" ? "m3u8" : format === "flv" ? "flv" : "native";
    const customControls: NonNullable<Option["controls"]> = [];
    if (canControl && !isLive) {
      customControls.push(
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
      );
    }
    if (!isLive) {
      customControls.push({
        name: "sync",
        position: "right",
        index: 5,
        html: `<span role="button" aria-label="${t("activity.sync.button")}" style="display:inline-flex;align-items:center;gap:4px;padding:0 8px;font-size:12px;font-weight:600">${t("activity.sync.button")}</span>`,
        tooltip: t("activity.sync.hint"),
        click: () => controlRef.current?.onSync(),
      });
    }

    const themeColor =
      typeof window !== "undefined"
        ? (getComputedStyle(document.documentElement).getPropertyValue("--color-primary").trim() ||
          "#c4b5fd")
        : "#c4b5fd";
    const art = new Artplayer({
      container,
      url: proxied,
      type,
      theme: themeColor,
      lang: "zh-cn",
      autoplay: false,
      muted: false,
      volume: 0.3,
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
      autoOrientation: true,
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
            let networkRetries = 0;
            let mediaRetries = 0;
            const fatal = (message: string) => {
              try {
                instance.stopLoad();
              } catch {
                // ignore
              }
              fail(message);
            };
            instance.on(Hls.Events.ERROR, (_event, data) => {
              if (!data.fatal) return;
              if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
                const responseCode = data.response?.code;
                const networkDetails = data.networkDetails as { status?: number } | null | undefined;
                const isCors =
                  responseCode === 0 ||
                  networkDetails?.status === 0 ||
                  /cors|cross-origin/i.test(data.error?.message ?? "");
                if (isCors) {
                  fatal(direct ? t("media.error.cors") : t("media.error.load"));
                  return;
                }
                if (networkRetries < 2) {
                  networkRetries += 1;
                  instance.startLoad();
                  return;
                }
                fatal(t("media.error.network"));
              } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
                if (mediaRetries < 1) {
                  mediaRetries += 1;
                  instance.recoverMediaError();
                  return;
                }
                fatal(t("media.error.load"));
              } else {
                fatal(t("media.error.load"));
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
            // mpegts.js fetches inside a Worker, where relative URLs cannot be
            // resolved; always pass an absolute URL (e.g. for the /api proxy).
            const flvUrl = new URL(url, window.location.href).toString();
            const player = mpegts.createPlayer(
              { type: "flv", isLive, url: flvUrl, cors: true, hasAudio: true, hasVideo: true },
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
      controls: customControls,
    });

    art.on("play", () => controlRef.current?.onPlay());
    art.on("pause", () => controlRef.current?.onPause());
    art.on("seek", (currentTime: number) => controlRef.current?.onSeek(currentTime));
    art.on("error", () => fail(t("media.error.load")));

    // Bilibili danmaku via ArtPlayer's official danmaku plugin.
    if (bilibiliCid > 0) {
      const pluginFactory = artplayerPluginDanmuku({
        danmuku: (): Promise<Danmu[]> =>
          api.bilibili
            .danmaku(bilibiliCid)
            .then((res) => {
              const list: Danmu[] = [];
              for (const it of res.items ?? []) {
                if (!it.text || it.mode < 1 || it.mode > 5) continue;
                const mode: 0 | 1 | 2 = it.mode === 4 ? 2 : it.mode === 5 ? 1 : 0;
                list.push({
                  text: it.text,
                  time: it.time,
                  mode,
                  color: `#${(it.color & 0xffffff).toString(16).padStart(6, "0")}`,
                });
              }
              return list;
            })
            .catch(() => []),
        speed: 7,
        opacity: 1,
        margin: [8, "16%"],
        fontSize: 18,
        color: "#ffffff",
        mode: 0,
        antiOverlap: true,
        synchronousPlayback: true,
        visible: true,
        emitter: false,
        theme: "dark",
      });
      art.plugins.add(pluginFactory);
    }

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
      const media = art.video;
      try {
        media.pause();
        media.removeAttribute("src");
        media.load();
      } catch {
        // ignore
      }
      art.destroy(true);
      setVideo(null);
    };
  }, [mediaUrl, format, isLive, canControl, bilibiliCid]);

  const shownError = playerError ?? error ?? resolveError;
  const compatHint =
    activeUrl && compatibilityWarning(activeUrl) ? t("media.compat.playbackHint") : "";
  const displayError = shownError
    ? compatHint && !shownError.includes(compatHint)
      ? `${shownError} · ${compatHint}`
      : shownError
    : null;

  return (
    <div className="relative flex h-full min-h-[360px] flex-col overflow-hidden max-sm:min-h-0">
      {!hasSource ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4 py-12 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-white/8 bg-white/[0.04] text-primary">
            <Tv className="h-6 w-6" />
          </span>
          {canControl ? (
            <>
              <p className="stage-empty-title text-sm font-semibold text-foreground">
                {t("activity.watch.noSource")}
              </p>
              <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
                {t("activity.watch.noSourceDesc")}
              </p>
            </>
          ) : (
            <p className="stage-empty-title text-sm text-muted-foreground">{t("activity.watch.waiting")}</p>
          )}
        </div>
      ) : (
        <div
          data-stf-watch-pos={pos.toFixed(3)}
          data-stf-watch-duration={dur}
          className="force-dark relative min-h-0 w-full flex-1 overflow-hidden bg-stage-dark"
        >
            <div
              ref={containerRef}
              data-stf-artplayer
              className={cn("absolute inset-0 h-full w-full", !canControl && "watch-player-locked")}
            />

            <div className="pointer-events-none absolute left-3 top-3 z-10 flex flex-wrap items-start gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-black/55 px-2 py-0.5 text-[11px] font-medium text-white/90">
                {isLive ? <Radio className="h-3 w-3" /> : <Tv className="h-3 w-3" />}
                {statusLabel}
              </span>
              <span
                data-stf-clock-offset
                className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-black/55 px-2 py-0.5 text-[11px] font-medium text-white/85"
              >
                <Clock className="h-3 w-3" />
                {clockSynced
                  ? t("activity.clock", { offset: Math.round(clockOffset) })
                  : t("activity.clock.unsynced")}
              </span>
            </div>
            <div className="pointer-events-none absolute right-3 top-3 z-10 max-w-[55%]">
              <span className="block truncate rounded-md border border-white/10 bg-black/55 px-2 py-0.5 text-[11px] font-medium text-white/90">
                {source?.title || t("feature.watch")}
              </span>
            </div>

            {resolvingSource && (
              <div className="pointer-events-none absolute left-1/2 top-14 z-10 -translate-x-1/2">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/40 bg-black/65 px-3 py-1 text-[11px] font-medium text-primary">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {t("media.preparing")}
                </span>
              </div>
            )}

            {gated && !sync.needsGesture && (
              <div className="pointer-events-none absolute left-1/2 top-14 z-10 -translate-x-1/2">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/40 bg-black/65 px-3 py-1 text-[11px] font-medium text-primary">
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

            {displayError && (
              <p
                role="alert"
                className="pointer-events-none absolute bottom-20 left-1/2 z-20 flex max-w-[90%] -translate-x-1/2 items-center gap-1.5 rounded-full border border-destructive/35 bg-black/70 px-3 py-1 text-xs font-medium text-danger-ink"
              >
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                {displayError}
              </p>
            )}
        </div>
      )}
    </div>
  );
}
