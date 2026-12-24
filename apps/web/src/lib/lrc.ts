import type { RoomFile } from "@/lib/api";
import { proxiedMediaUrl } from "@/lib/media-source";

export interface LyricLine {
  /** Start time in seconds from the beginning of the song. */
  time: number;
  text: string;
  /** Optional Chinese translation aligned to this line (for foreign songs). */
  translation?: string;
}

/**
 * Parse an LRC text into sorted timestamped lines. Supports multiple time
 * tags per line, centisecond/millisecond fractions, an `[offset:ms]` tag and
 * ignores metadata tags (`[ar:...]`, `[ti:...]`, ...) and empty lines.
 */
export function parseLrc(raw: string): LyricLine[] {
  if (!raw) return [];
  let offsetMs = 0;
  const out: LyricLine[] = [];
  const lines = raw.replace(/^﻿/, "").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const offset = line.match(/^\[offset:\s*([+-]?\d+)\s*\]$/i);
    if (offset) {
      offsetMs = Number(offset[1]) || 0;
      continue;
    }
    const match = line.match(/^((?:\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\])+)(.*)$/);
    if (!match) continue;
    const text = match[2].trim();
    if (!text) continue;
    const tags = match[1].match(/\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/g) ?? [];
    for (const tag of tags) {
      const parts = tag
        .slice(1, -1)
        .match(/^(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?$/);
      if (!parts) continue;
      const minutes = Number(parts[1]);
      const seconds = Number(parts[2]);
      const fracRaw = parts[3] ?? "";
      const frac = fracRaw ? Number(fracRaw.padEnd(3, "0")) / 1000 : 0;
      const time = Math.max(0, minutes * 60 + seconds + frac + offsetMs / 1000);
      out.push({ time, text });
    }
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

/**
 * Parse an original LRC and its translated LRC, aligning translations to the
 * original lines by timestamp (centisecond precision). Translation markers
 * like `//` and empty lines are ignored.
 */
export function parseLrcWithTranslation(
  raw: string,
  translationRaw: string,
): LyricLine[] {
  const lines = parseLrc(raw);
  if (lines.length === 0) return lines;
  const translated = parseLrc(translationRaw);
  if (translated.length === 0) return lines;
  const byTime = new Map<number, string>();
  for (const item of translated) {
    const text = item.text.trim();
    if (!text || /^\/{2,}$/.test(text)) continue;
    const key = Math.round(item.time * 100);
    const existing = byTime.get(key);
    byTime.set(key, existing ? `${existing} / ${text}` : text);
  }
  if (byTime.size === 0) return lines;
  return lines.map((line) => {
    const translation = byTime.get(Math.round(line.time * 100));
    return translation ? { ...line, translation } : line;
  });
}

/** Index of the last lyric line whose timestamp is <= position, or -1. */
export function findActiveLyricIndex(lines: LyricLine[], position: number): number {
  let active = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].time <= position + 0.0001) active = i;
    else break;
  }
  return active;
}

/**
 * Normalize a song/lyric name for matching: lowercase, drop a file extension,
 * strip a leading track number and collapse separators.
 */
export function normalizeTrackKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/\.[a-z0-9]{2,5}$/i, "")
    .replace(/^\d{1,3}[\s._-]+/, "")
    .replace(/[\s._-]+/g, " ")
    .trim();
}

function fileNameFromUrl(url: string): string {
  try {
    const u = new URL(url, "http://localhost");
    if (u.pathname.endsWith("/stream")) {
      const cloudName = u.searchParams.get("name");
      if (cloudName) return cloudName;
    }
    const seg = u.pathname.split("/").pop() ?? "";
    return decodeURIComponent(seg);
  } catch {
    return "";
  }
}

/**
 * Find a lyric entry in the room file library matching the playing track:
 * compares the normalized track title and the audio URL basename with the
 * normalized lyric item name (".lrc" / audio extensions are stripped).
 */
export function findLyricFile(
  files: RoomFile[],
  title: string,
  url: string,
): RoomFile | null {
  const keys = new Set<string>();
  const titleKey = normalizeTrackKey(title);
  if (titleKey) keys.add(titleKey);
  const urlKey = normalizeTrackKey(fileNameFromUrl(url));
  if (urlKey) keys.add(urlKey);
  if (keys.size === 0) return null;
  return (
    files.find(
      (f) =>
        f.kind === "item" &&
        f.mediaType === "lyric" &&
        Boolean(f.url) &&
        keys.has(normalizeTrackKey(f.name)),
    ) ?? null
  );
}

/** Fetch LRC text from a relay upload or an external link via the media proxy. */
export async function fetchLyricText(url: string): Promise<string> {
  const res = await fetch(proxiedMediaUrl(url), { credentials: "same-origin" });
  if (!res.ok) throw new Error("lyric fetch failed");
  return res.text();
}

/** Built-in sample lyric used as a visual fallback when a song has no LRC. */
export const DEMO_LYRICS_RAW = [
  "[ti:Demo Song]",
  "[ar:ShareTheFun]",
  "[00:00.00]晚风吹过窗台",
  "[00:04.00]城市的灯慢慢亮起来",
  "[00:08.00]耳机里循环着同一段节拍",
  "[00:12.00]把此刻的心事写进对白",
  "[00:16.00]我们一起听 这一首旋律",
  "[00:20.00]让时间停在温柔的夜里",
  "[00:24.00]星光落在你眼睛里",
  "[00:28.00]所有喧嚣都渐渐远去",
  "[00:32.00]下一句歌词 唱给你听",
  "[00:36.00]把未说完的话藏在歌声里",
  "[00:40.00]等到天亮 也不会忘记",
  "[00:44.00]这一晚属于我们的回忆",
].join("\n");

export const DEMO_LYRICS: LyricLine[] = parseLrc(DEMO_LYRICS_RAW);

