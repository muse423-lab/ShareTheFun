import { describe, expect, it } from "vitest";

import type { RoomFile } from "@/lib/api";
import {
  DEMO_LYRICS,
  fetchLyricText,
  findActiveLyricIndex,
  findLyricFile,
  normalizeTrackKey,
  parseLrc,
} from "@/lib/lrc";

describe("parseLrc", () => {
  it("parses timestamps, fractions, multi-tag lines and ignores metadata", () => {
    const raw = [
      "﻿[ti:Song A]",
      "[ar:Artist]",
      "[00:01.50]First line",
      "[00:03.25][00:10.5]Chorus",
      "[00:05]No fraction",
      "[00:06.00]",
      "[00:07.123]Milliseconds",
      "plain text without timestamp",
    ].join("\r\n");
    expect(parseLrc(raw)).toEqual([
      { time: 1.5, text: "First line" },
      { time: 3.25, text: "Chorus" },
      { time: 5, text: "No fraction" },
      { time: 7.123, text: "Milliseconds" },
      { time: 10.5, text: "Chorus" },
    ]);
  });

  it("applies offset and sorts lines", () => {
    const raw = [
      "[offset:500]",
      "[00:02.00]Two",
      "[00:01.00]One",
    ].join("\n");
    expect(parseLrc(raw)).toEqual([
      { time: 1.5, text: "One" },
      { time: 2.5, text: "Two" },
    ]);
  });

  it("returns an empty list for garbage or empty input", () => {
    expect(parseLrc("")).toEqual([]);
    expect(parseLrc("not lyrics at all")).toEqual([]);
  });

  it("ships at least 10 built-in demo lyric lines", () => {
    expect(DEMO_LYRICS.length).toBeGreaterThanOrEqual(10);
    expect(DEMO_LYRICS[0]).toMatchObject({ time: 0 });
  });
});

describe("findActiveLyricIndex", () => {
  const lines = parseLrc("[00:01.00]A\n[00:03.00]B\n[00:05.00]C");
  it("returns -1 before the first line and advances with position", () => {
    expect(findActiveLyricIndex(lines, 0.5)).toBe(-1);
    expect(findActiveLyricIndex(lines, 1)).toBe(0);
    expect(findActiveLyricIndex(lines, 4.9)).toBe(1);
    expect(findActiveLyricIndex(lines, 12)).toBe(2);
  });
});

function roomFile(partial: Partial<RoomFile>): RoomFile {
  return {
    id: "id",
    roomId: "room",
    parentId: null,
    kind: "item",
    name: "x",
    category: "listen",
    mediaType: "lyric",
    url: "https://example.com/x.lrc",
    duration: 0,
    direct: false,
    source: "url",
    createdAt: "2026-01-01T00:00:00Z",
    ...partial,
  };
}

describe("findLyricFile and normalizeTrackKey", () => {
  it("normalizes extensions, track numbers and separators", () => {
    expect(normalizeTrackKey("01. Song_A.mp3")).toBe("song a");
    expect(normalizeTrackKey("Song A.lrc")).toBe("song a");
    expect(normalizeTrackKey("song-a")).toBe("song a");
  });

  it("matches by song title or audio URL basename", () => {
    const lyric = roomFile({ id: "lyric", name: "Song A.lrc", mediaType: "lyric" });
    const folder = roomFile({ id: "folder", kind: "folder", mediaType: "", name: "Song A" });
    const audio = roomFile({ id: "audio", name: "Song A", mediaType: "audio" });
    const files = [folder, audio, lyric];
    expect(findLyricFile(files, "Song A", "https://cdn.example.com/a/track-9.mp3")?.id).toBe("lyric");
    expect(findLyricFile(files, "Other", "https://cdn.example.com/music/Song%20A.mp3")?.id).toBe("lyric");
    expect(findLyricFile(files, "Other", "https://cdn.example.com/other.mp3")).toBeNull();
  });
});

describe("fetchLyricText", () => {
  it("uses relay paths directly and proxies remote links", async () => {
    const calls: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return new Response("[00:00.00]Hi", { status: 200 });
    }) as typeof fetch;
    try {
      expect(await fetchLyricText("/api/v1/relay/abc.lrc")).toBe("[00:00.00]Hi");
      expect(await fetchLyricText("https://example.com/a.lrc")).toBe("[00:00.00]Hi");
      expect(calls).toEqual([
        "/api/v1/relay/abc.lrc",
        `/api/v1/proxy/media?url=${encodeURIComponent("https://example.com/a.lrc")}`,
      ]);
    } finally {
      globalThis.fetch = original;
    }
  });
});
