import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import Hls from "hls.js";
import mpegts from "mpegts.js";

import { t } from "@/i18n";
import type { Playback } from "@/lib/activity-types";
import { proxiedMediaUrl, type MediaFormat } from "@/lib/media-source";
import { SYNC_DEADBAND_MS, decideDriftCorrection, targetPosition } from "@/lib/sync-engine";

export interface UseMediaEngineOptions<T extends HTMLMediaElement> {
  mediaRef: RefObject<T | null>;
  url: string;
  format: MediaFormat;
  live: boolean;
  /** true = connect to `url` directly instead of through the server proxy. */
  direct?: boolean;
  playback: Playback | undefined;
  serverNow: () => number;
  /** Called when the media can start playing (and for each pending start gate). */
  onReady: () => void;
  /** Called when the media element fires `ended`. */
  onEnded: () => void;
}

export interface MediaEngineControls {
  /** True when the browser blocked autoplay; call activate() from a click. */
  needsGesture: boolean;
  activate: () => void;
  /** Manually hard-seek the local element to the server timeline now. */
  syncNow: () => void;
  error: string | null;
}

const SYNC_TICK_MS = 400;

/**
 * Binds a media element to a server-driven playback timeline.
 *
 * - Attaches hls.js / mpegts.js / native source through the same-origin proxy.
 * - Reports `media.ready` for ready-gated starts and `ended` when finished.
 * - Applies drift correction: <=80ms ignore, 80–300ms ±3% rate for <=5s,
 *   >300ms hard seek. Anchors with a future serverTime keep the media paused
 *   at anchor.pos until the scheduled start.
 */
export function useMediaEngine<T extends HTMLMediaElement>({
  mediaRef,
  url,
  format,
  live,
  direct = false,
  playback,
  serverNow,
  onReady,
  onEnded,
}: UseMediaEngineOptions<T>): MediaEngineControls {
  const [needsGesture, setNeedsGesture] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const playbackRef = useRef(playback);
  playbackRef.current = playback;
  const serverNowRef = useRef(serverNow);
  serverNowRef.current = serverNow;
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;

  const adjustingRef = useRef(false);
  const adjustTimerRef = useRef<number | null>(null);
  const pendingSeekRef = useRef<number | null>(null);
  const lastAnchorRef = useRef("");

  const restoreRate = useCallback(() => {
    if (adjustTimerRef.current !== null) {
      window.clearTimeout(adjustTimerRef.current);
      adjustTimerRef.current = null;
    }
    adjustingRef.current = false;
    const el = mediaRef.current;
    if (el && el.playbackRate !== 1) {
      try {
        el.playbackRate = 1;
      } catch {
        // ignore
      }
    }
  }, [mediaRef]);

  const tryPlay = useCallback(async () => {
    const el = mediaRef.current;
    if (!el) return;
    try {
      await el.play();
      setNeedsGesture(false);
    } catch (err) {
      const name = (err as { name?: string } | null)?.name;
      if (name === "NotAllowedError") setNeedsGesture(true);
    }
  }, [mediaRef]);

  const applySeek = useCallback((el: HTMLMediaElement, position: number) => {
    const safe = Number.isFinite(position) ? Math.max(0, position) : 0;
    if (el.readyState >= 1) {
      try {
        el.currentTime = safe;
        pendingSeekRef.current = null;
        return;
      } catch {
        // fall through to pending seek
      }
    }
    pendingSeekRef.current = safe;
  }, []);

  // ---- Source attachment (hls.js / mpegts.js / native) ----
  useEffect(() => {
    const el = mediaRef.current;
    if (!el || !url) return;
    setError(null);
    setNeedsGesture(false);
    lastAnchorRef.current = "";
    pendingSeekRef.current = null;

    let hls: Hls | null = null;
    let flv: mpegts.Player | null = null;
    let disposed = false;
    const proxied = direct ? url : proxiedMediaUrl(url);
    const reportReady = () => {
      if (!disposed) onReadyRef.current();
    };

    if (format === "hls") {
      if (Hls.isSupported()) {
        hls = new Hls({
          enableWorker: true,
          lowLatencyMode: live,
          backBufferLength: live ? 10 : 90,
          maxBufferLength: live ? 20 : 30,
        });
        hls.on(Hls.Events.MANIFEST_PARSED, () => reportReady());
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!data.fatal) return;
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            hls?.startLoad();
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            hls?.recoverMediaError();
          } else {
            setError(t("media.error.load"));
          }
        });
        hls.loadSource(proxied);
        hls.attachMedia(el);
      } else if (el.canPlayType("application/vnd.apple.mpegurl")) {
        el.src = proxied;
        el.load();
      } else {
        setError(t("media.error.hls_unsupported"));
      }
    } else if (format === "flv") {
      if (mpegts.isSupported()) {
        flv = mpegts.createPlayer(
          { type: "flv", isLive: live, url: proxied, cors: true, hasAudio: true, hasVideo: true },
          {
            enableWorker: true,
            enableStashBuffer: false,
            liveBufferLatencyChasing: live,
            autoCleanupSourceBuffer: true,
          },
        );
        flv.on(mpegts.Events.ERROR, () => setError(t("media.error.load")));
        flv.on(mpegts.Events.MEDIA_INFO, () => reportReady());
        flv.attachMediaElement(el);
        flv.load();
      } else {
        setError(t("media.error.flv_unsupported"));
      }
    } else {
      el.src = proxied;
      el.load();
    }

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
      el.pause();
      el.removeAttribute("src");
      try {
        el.load();
      } catch {
        // ignore
      }
    };
  }, [url, format, live, direct, mediaRef]);

  // ---- Media element events ----
  useEffect(() => {
    const el = mediaRef.current;
    if (!el) return;
    const handleCanPlay = () => onReadyRef.current();
    const handleEnded = () => onEndedRef.current();
    const handleMeta = () => {
      if (pendingSeekRef.current !== null) {
        const pos = pendingSeekRef.current;
        pendingSeekRef.current = null;
        try {
          el.currentTime = pos;
        } catch {
          // ignore
        }
      }
    };
    el.addEventListener("canplay", handleCanPlay);
    el.addEventListener("ended", handleEnded);
    el.addEventListener("loadedmetadata", handleMeta);
    return () => {
      el.removeEventListener("canplay", handleCanPlay);
      el.removeEventListener("ended", handleEnded);
      el.removeEventListener("loadedmetadata", handleMeta);
    };
  }, [mediaRef]);

  const status = playback?.status ?? "idle";
  const anchor = playback?.anchor;
  const anchorSig = anchor ? `${anchor.serverTime}:${anchor.pos}:${anchor.rate}` : "";

  // ---- React to playback state changes (VOD / audio) ----
  useEffect(() => {
    const el = mediaRef.current;
    if (!el) return;
    if (!playback) {
      el.pause();
      restoreRate();
      lastAnchorRef.current = "";
      return;
    }
    if (live) {
      // Live streams only play while the server state says "playing".
      if (playback.status !== "playing") {
        el.pause();
        restoreRate();
      }
      return;
    }

    if (playback.status === "paused") {
      el.pause();
      restoreRate();
      applySeek(el, playback.anchor.pos);
      return;
    }
    if (playback.status === "idle") {
      el.pause();
      restoreRate();
      lastAnchorRef.current = "";
      return;
    }
    if (lastAnchorRef.current !== anchorSig) {
      lastAnchorRef.current = anchorSig;
      restoreRate();
      const now = serverNowRef.current();
      if (now >= playback.anchor.serverTime) {
        applySeek(el, targetPosition(playback.anchor, now));
        void tryPlay();
      } else {
        applySeek(el, playback.anchor.pos);
      }
    }
  }, [playback, anchorSig, live, mediaRef, applySeek, restoreRate, tryPlay]);

  // ---- Ready-gate reporting: when a start is parked in the future, report
  // ready as soon as the media is actually playable ----
  useEffect(() => {
    const el = mediaRef.current;
    if (!el || live || status !== "playing" || !anchor) return;
    if (anchor.serverTime <= serverNowRef.current() + 100) return;
    const report = () => onReadyRef.current();
    if (el.readyState >= 2) {
      report();
      return;
    }
    const handler = () => {
      el.removeEventListener("canplay", handler);
      report();
    };
    el.addEventListener("canplay", handler);
    return () => el.removeEventListener("canplay", handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, anchorSig, live, mediaRef]);

  // ---- Drift correction loop while playing (VOD / audio) ----
  useEffect(() => {
    if (live || status !== "playing") return;
    const tick = () => {
      const el = mediaRef.current;
      const pb = playbackRef.current;
      if (!el || !pb || pb.status !== "playing") return;
      const now = serverNowRef.current();
      const a = pb.anchor;
      const target = targetPosition(a, now);

      if (now < a.serverTime) {
        // Parked start: keep paused at the anchor position.
        if (!el.paused) el.pause();
        if (el.readyState >= 1 && Math.abs(el.currentTime - a.pos) > 0.05) {
          applySeek(el, a.pos);
        }
        return;
      }
      if (el.paused) {
        applySeek(el, target);
        void tryPlay();
        return;
      }

      const decision = decideDriftCorrection(el.currentTime, target, adjustingRef.current);
      if (decision.action === "seek") {
        restoreRate();
        try {
          el.currentTime = decision.position;
        } catch {
          // ignore
        }
      } else if (decision.action === "rate") {
        adjustingRef.current = true;
        try {
          el.playbackRate = decision.rate;
        } catch {
          // ignore
        }
        if (adjustTimerRef.current !== null) window.clearTimeout(adjustTimerRef.current);
        adjustTimerRef.current = window.setTimeout(() => {
          adjustingRef.current = false;
          adjustTimerRef.current = null;
          const cur = mediaRef.current;
          if (cur && cur.playbackRate !== 1) {
            try {
              cur.playbackRate = 1;
            } catch {
              // ignore
            }
          }
        }, decision.restoreAfterMs);
      } else if (
        adjustingRef.current &&
        Math.abs(el.currentTime - target) * 1000 <= SYNC_DEADBAND_MS
      ) {
        restoreRate();
      }
    };

    tick();
    const id = window.setInterval(tick, SYNC_TICK_MS);
    const resync = () => tick();
    const onVisibility = () => {
      if (!document.hidden) resync();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", resync);
    window.addEventListener("focus", resync);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", resync);
      window.removeEventListener("focus", resync);
    };
  }, [status, anchorSig, live, mediaRef, applySeek, restoreRate, tryPlay]);

  // ---- Live streams: just start at the scheduled time and keep playing ----
  useEffect(() => {
    const el = mediaRef.current;
    if (!el || !live) return;
    if (!playback || !anchor || playback.status !== "playing") {
      el.pause();
      return;
    }
    let cancelled = false;
    const start = () => {
      if (!cancelled) void tryPlay();
    };
    const wait = anchor.serverTime - serverNowRef.current();
    let timer: number | null = null;
    if (wait > 0) {
      timer = window.setTimeout(start, wait);
    } else {
      start();
    }
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, status, anchorSig, mediaRef, tryPlay]);

  // Clear any pending rate-restore timer on unmount.
  useEffect(
    () => () => {
      if (adjustTimerRef.current !== null) window.clearTimeout(adjustTimerRef.current);
    },
    [],
  );

  const activate = useCallback(() => {
    void tryPlay();
  }, [tryPlay]);

  const syncNow = useCallback(() => {
    const el = mediaRef.current;
    const pb = playbackRef.current;
    if (!el || !pb) return;
    restoreRate();
    if (live) {
      if (pb.status === "playing") void tryPlay();
      return;
    }
    if (pb.status === "paused") {
      el.pause();
      applySeek(el, pb.anchor.pos);
      return;
    }
    if (pb.status === "playing") {
      const now = serverNowRef.current();
      const a = pb.anchor;
      if (now >= a.serverTime) {
        applySeek(el, targetPosition(a, now));
        void tryPlay();
      } else {
        el.pause();
        applySeek(el, a.pos);
      }
      return;
    }
    el.pause();
  }, [live, mediaRef, restoreRate, applySeek, tryPlay]);

  return { needsGesture, activate, syncNow, error };
}
