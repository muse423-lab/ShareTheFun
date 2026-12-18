import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import type { Playback } from "@/lib/activity-types";
import { SYNC_DEADBAND_MS, decideDriftCorrection, targetPosition } from "@/lib/sync-engine";

export interface UseArtPlayerSyncOptions {
  /** The video element owned by the ArtPlayer instance (null until created). */
  video: HTMLVideoElement | null;
  live: boolean;
  playback: Playback | undefined;
  serverNow: () => number;
  onReady: () => void;
  onEnded: () => void;
  /** While true (local control action awaiting server state) drift correction pauses. */
  holdRef?: RefObject<boolean>;
}

export interface ArtPlayerSyncControls {
  /** True when the browser blocked autoplay; call activate() from a click. */
  needsGesture: boolean;
  activate: () => void;
  /** Hard-seek and play/pause the element to match the server timeline now. */
  syncNow: () => void;
}

const SYNC_TICK_MS = 400;

/**
 * Sync half of the media engine, bound to an external HTMLVideoElement (the
 * one rendered by ArtPlayer). Source loading is handled by ArtPlayer's
 * customType handlers. Applies the same server timeline, ready gate and drift
 * correction rules as useMediaEngine.
 */
export function useArtPlayerSync({
  video,
  live,
  playback,
  serverNow,
  onReady,
  onEnded,
  holdRef,
}: UseArtPlayerSyncOptions): ArtPlayerSyncControls {
  const [needsGesture, setNeedsGesture] = useState(false);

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

  const clearAdjustTimer = useCallback(() => {
    if (adjustTimerRef.current !== null) {
      window.clearTimeout(adjustTimerRef.current);
      adjustTimerRef.current = null;
    }
  }, []);

  const restoreRate = useCallback(() => {
    clearAdjustTimer();
    adjustingRef.current = false;
    if (video && video.playbackRate !== 1) {
      try {
        video.playbackRate = 1;
      } catch {
        // ignore
      }
    }
  }, [video, clearAdjustTimer]);

  const tryPlay = useCallback(async () => {
    if (!video) return;
    try {
      await video.play();
      setNeedsGesture(false);
    } catch (err) {
      const name = (err as { name?: string } | null)?.name;
      if (name === "NotAllowedError") setNeedsGesture(true);
    }
  }, [video]);

  const applySeek = useCallback((position: number) => {
    if (!video) return;
    const safe = Number.isFinite(position) ? Math.max(0, position) : 0;
    if (video.readyState >= 1) {
      try {
        video.currentTime = safe;
        pendingSeekRef.current = null;
        return;
      } catch {
        // fall through to pending seek
      }
    }
    pendingSeekRef.current = safe;
  }, [video]);

  // Reset per-element state whenever ArtPlayer swaps the video element.
  useEffect(() => {
    setNeedsGesture(false);
    lastAnchorRef.current = "";
    pendingSeekRef.current = null;
    adjustingRef.current = false;
    if (adjustTimerRef.current !== null) {
      window.clearTimeout(adjustTimerRef.current);
      adjustTimerRef.current = null;
    }
    if (!video) return;
    return () => {
      if (adjustTimerRef.current !== null) window.clearTimeout(adjustTimerRef.current);
      adjustTimerRef.current = null;
    };
  }, [video]);

  // ---- Media element events ----
  useEffect(() => {
    if (!video) return;
    const handleCanPlay = () => onReadyRef.current();
    const handleEnded = () => onEndedRef.current();
    const handleMeta = () => {
      if (pendingSeekRef.current !== null) {
        const pos = pendingSeekRef.current;
        pendingSeekRef.current = null;
        try {
          video.currentTime = pos;
        } catch {
          // ignore
        }
      }
    };
    video.addEventListener("canplay", handleCanPlay);
    video.addEventListener("ended", handleEnded);
    video.addEventListener("loadedmetadata", handleMeta);
    return () => {
      video.removeEventListener("canplay", handleCanPlay);
      video.removeEventListener("ended", handleEnded);
      video.removeEventListener("loadedmetadata", handleMeta);
    };
  }, [video]);

  const status = playback?.status ?? "idle";
  const anchor = playback?.anchor;
  const anchorSig = anchor ? `${anchor.serverTime}:${anchor.pos}:${anchor.rate}` : "";

  // ---- React to playback state changes (VOD) ----
  useEffect(() => {
    if (!video) return;
    if (!playback) {
      video.pause();
      restoreRate();
      lastAnchorRef.current = "";
      return;
    }
    if (live) {
      // Live streams only play while the server state says "playing".
      if (playback.status !== "playing") {
        video.pause();
        restoreRate();
      }
      return;
    }
    if (playback.status === "paused") {
      video.pause();
      restoreRate();
      applySeek(playback.anchor.pos);
      return;
    }
    if (playback.status === "idle") {
      video.pause();
      restoreRate();
      lastAnchorRef.current = "";
      return;
    }
    if (lastAnchorRef.current !== anchorSig) {
      lastAnchorRef.current = anchorSig;
      restoreRate();
      const now = serverNowRef.current();
      if (now >= playback.anchor.serverTime) {
        applySeek(targetPosition(playback.anchor, now));
        void tryPlay();
      } else {
        applySeek(playback.anchor.pos);
      }
    }
  }, [video, playback, anchorSig, live, applySeek, restoreRate, tryPlay]);

  // ---- Ready-gate reporting ----
  useEffect(() => {
    if (!video || live || status !== "playing" || !anchor) return;
    if (anchor.serverTime <= serverNowRef.current() + 100) return;
    const report = () => onReadyRef.current();
    if (video.readyState >= 2) {
      report();
      return;
    }
    const handler = () => {
      video.removeEventListener("canplay", handler);
      report();
    };
    video.addEventListener("canplay", handler);
    return () => video.removeEventListener("canplay", handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video, status, anchorSig, live]);

  // ---- Drift correction loop while playing ----
  useEffect(() => {
    if (!video || live || status !== "playing") return;
    const tick = () => {
      if (holdRef?.current) return;
      const el = video;
      const pb = playbackRef.current;
      if (!el || !pb || pb.status !== "playing") return;
      const now = serverNowRef.current();
      const a = pb.anchor;
      const target = targetPosition(a, now);

      if (now < a.serverTime) {
        if (!el.paused) el.pause();
        if (el.readyState >= 1 && Math.abs(el.currentTime - a.pos) > 0.05) {
          applySeek(a.pos);
        }
        return;
      }
      if (el.paused) {
        applySeek(target);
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
        clearAdjustTimer();
        adjustTimerRef.current = window.setTimeout(() => {
          adjustingRef.current = false;
          adjustTimerRef.current = null;
          if (video && video.playbackRate !== 1) {
            try {
              video.playbackRate = 1;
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
    return () => window.clearInterval(id);
  }, [video, status, anchorSig, live, applySeek, restoreRate, tryPlay, clearAdjustTimer, holdRef]);

  // ---- Live streams ----
  useEffect(() => {
    if (!video || !live) return;
    if (!playback || !anchor || playback.status !== "playing") {
      video.pause();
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
  }, [video, live, status, anchorSig, tryPlay]);

  const activate = useCallback(() => {
    void tryPlay();
  }, [tryPlay]);

  const syncNow = useCallback(() => {
    const pb = playbackRef.current;
    if (!video || !pb) return;
    restoreRate();
    if (live) {
      if (pb.status === "playing") void tryPlay();
      else video.pause();
      return;
    }
    if (pb.status === "paused") {
      video.pause();
      applySeek(pb.anchor.pos);
      return;
    }
    if (pb.status === "playing") {
      const now = serverNowRef.current();
      const a = pb.anchor;
      if (now >= a.serverTime) {
        applySeek(targetPosition(a, now));
        void tryPlay();
      } else {
        video.pause();
        applySeek(a.pos);
      }
      return;
    }
    video.pause();
  }, [video, live, restoreRate, applySeek, tryPlay]);

  return { needsGesture, activate, syncNow };
}
