import { describe, expect, it } from "vitest";
import {
  SYNC_RATE_ADJUST_MAX_MS,
  decideDriftCorrection,
  formatClock,
  playbackPosition,
  targetPosition,
} from "@/lib/sync-engine";

describe("targetPosition", () => {
  const anchor = { pos: 10, serverTime: 100_000, rate: 1 };

  it("projects forward linearly while playing", () => {
    expect(targetPosition(anchor, 100_000)).toBe(10);
    expect(targetPosition(anchor, 102_500)).toBe(12.5);
  });

  it("never projects backwards before the anchor time", () => {
    expect(targetPosition(anchor, 99_000)).toBe(10);
  });

  it("freezes paused/idle anchors (rate 0)", () => {
    expect(targetPosition({ pos: 42, serverTime: 100_000, rate: 0 }, 999_999)).toBe(42);
  });

  it("returns 0 for missing anchors", () => {
    expect(targetPosition(null, 1000)).toBe(0);
    expect(targetPosition(undefined, 1000)).toBe(0);
  });

  it("playbackPosition returns 0 when idle", () => {
    const playback = {
      status: "idle" as const,
      anchor: { pos: 30, serverTime: 0, rate: 0 },
    };
    expect(playbackPosition(playback, 1000)).toBe(0);
    expect(
      playbackPosition(
        { status: "playing", anchor: { pos: 5, serverTime: 1_000, rate: 1 } },
        3_000,
      ),
    ).toBe(7);
  });
});

describe("decideDriftCorrection", () => {
  it("does nothing inside the 80ms deadband", () => {
    expect(decideDriftCorrection(10, 10).action).toBe("none");
    expect(decideDriftCorrection(10.08, 10).action).toBe("none");
    expect(decideDriftCorrection(9.92, 10).action).toBe("none");
  });

  it("nudges playbackRate within the 80–300ms band", () => {
    // Behind target (current < target) -> speed up.
    const behind = decideDriftCorrection(9.9, 10);
    expect(behind).toEqual({ action: "rate", rate: 1.03, restoreAfterMs: SYNC_RATE_ADJUST_MAX_MS });

    // Ahead of target -> slow down.
    const ahead = decideDriftCorrection(10.1, 10);
    expect(ahead).toEqual({ action: "rate", rate: 0.97, restoreAfterMs: SYNC_RATE_ADJUST_MAX_MS });

    // Upper edge of soft band still uses a rate nudge.
    expect(decideDriftCorrection(9.7, 10).action).toBe("rate");
    expect(decideDriftCorrection(10.3, 10).action).toBe("rate");
  });

  it("hard seeks beyond 300ms", () => {
    expect(decideDriftCorrection(9.699, 10)).toEqual({ action: "seek", position: 10 });
    expect(decideDriftCorrection(10.301, 10)).toEqual({ action: "seek", position: 10 });
  });

  it("does not stack a second nudge while already adjusting", () => {
    expect(decideDriftCorrection(9.9, 10, true).action).toBe("none");
    // Hard seek is still allowed while adjusting if drift is large.
    expect(decideDriftCorrection(5, 10, true)).toEqual({ action: "seek", position: 10 });
  });
});

describe("formatClock", () => {
  it("formats mm:ss and h:mm:ss", () => {
    expect(formatClock(0)).toBe("00:00");
    expect(formatClock(65.9)).toBe("01:05");
    expect(formatClock(3725)).toBe("1:02:05");
    expect(formatClock(-5)).toBe("00:00");
    expect(formatClock(Number.NaN)).toBe("00:00");
  });
});
