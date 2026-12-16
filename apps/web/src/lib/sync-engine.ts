import type { Anchor, Playback } from "@/lib/activity-types";

/**
 * Client-side synchronization rules agreed for ShareTheFun:
 *   0 – 80 ms     : do nothing (inside the deadband)
 *   80 – 300 ms   : nudge playbackRate by ±3% for at most 5 s
 *   > 300 ms      : hard seek to the target position
 */
export const SYNC_DEADBAND_MS = 80;
export const SYNC_HARD_SEEK_MS = 300;
export const SYNC_RATE_NUDGE = 0.03;
export const SYNC_RATE_ADJUST_MAX_MS = 5000;

/** Project the shared timeline position (seconds) at server time serverNow (ms). */
export function targetPosition(anchor: Anchor | null | undefined, serverNow: number): number {
  if (!anchor) return 0;
  if (!anchor.serverTime || !anchor.rate) {
    return Math.max(0, anchor.pos ?? 0);
  }
  const elapsedMs = Math.max(0, serverNow - anchor.serverTime);
  return Math.max(0, anchor.pos + (elapsedMs / 1000) * anchor.rate);
}

/** Project the position of an activity playback state at serverNow. */
export function playbackPosition(
  playback: Playback | null | undefined,
  serverNow: number,
): number {
  if (!playback || playback.status === "idle") return 0;
  return targetPosition(playback.anchor, serverNow);
}

export type DriftDecision =
  | { action: "none" }
  | { action: "rate"; rate: number; restoreAfterMs: number }
  | { action: "seek"; position: number };

/**
 * Decide how a playhead at currentPos should be corrected toward targetPos.
 * When a rate nudge is already active, no new decision is returned inside the
 * soft band (the caller restores the rate when its timer expires).
 */
export function decideDriftCorrection(
  currentPos: number,
  targetPos: number,
  currentlyAdjusting = false,
): DriftDecision {
  const driftMs = (currentPos - targetPos) * 1000;
  // Epsilon absorbs binary floating point error at the exact thresholds.
  const absDrift = Math.abs(driftMs);
  const EPS = 1e-6;

  if (absDrift <= SYNC_DEADBAND_MS + EPS) {
    return { action: "none" };
  }
  if (absDrift > SYNC_HARD_SEEK_MS + EPS) {
    return { action: "seek", position: targetPos };
  }
  if (currentlyAdjusting) {
    return { action: "none" };
  }
  // Behind the target -> speed up; ahead -> slow down.
  const rate = driftMs < 0 ? 1 + SYNC_RATE_NUDGE : 1 - SYNC_RATE_NUDGE;
  return { action: "rate", rate, restoreAfterMs: SYNC_RATE_ADJUST_MAX_MS };
}

/** Format seconds as mm:ss or h:mm:ss. */
export function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
