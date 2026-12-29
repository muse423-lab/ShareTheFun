import type { BilibiliSearchItem } from "@/lib/api";

export function stripExt(fileName: string): string {
  return fileName.replace(/\.[a-z0-9]{1,8}$/i, "") || fileName;
}

export function looksLikeBilibili(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/^(https?:\/\/)?(www\.|m\.)?bilibili\.com\//i.test(trimmed)) return true;
  if (/^(https?:\/\/)?(b23\.tv|bili2233\.cn)\//i.test(trimmed)) return true;
  if (/^BV[0-9A-Za-z]{10}$/.test(trimmed)) return true;
  if (/^(?:ep|ss)\d{1,12}$/i.test(trimmed)) return true;
  if (/(?:^|[^0-9a-z])(?:ep|ss)\d{1,12}(?:[^0-9a-z]|$)/i.test(trimmed)) return true;
  return /^https?:\/\//i.test(trimmed) && /BV[0-9A-Za-z]{10}/.test(trimmed);
}

export function looksLikeNetease(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/^\d{3,}$/.test(trimmed)) return true;
  if (/music\.163\.com/i.test(trimmed)) return true;
  return /(?:^|[?#&/])(?:song|playlist)\?(?:[^#]*?&)?id=\d+/i.test(trimmed);
}

export function looksLikeQQMusic(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/y\.qq\.com|qqmusic\.qq\.com/i.test(trimmed)) return true;
  return /^[0-9A-Za-z]{8,24}$/.test(trimmed) && /[A-Za-z]/.test(trimmed);
}

export function isBilibiliParseInput(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (looksLikeBilibili(trimmed)) return true;
  if (/^https?:\/\//i.test(trimmed)) return true;
  if (/^(?:av|BV|ep|ss)[0-9A-Za-z]+$/i.test(trimmed)) return true;
  return false;
}

export function isNeteaseParseInput(raw: string): boolean {
  const trimmed = raw.trim();
  return looksLikeNetease(trimmed) || /^https?:\/\//i.test(trimmed);
}

export function isQqParseInput(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/^https?:\/\//i.test(trimmed)) return true;
  if (/(?:y\.qq\.com|qqmusic\.qq\.com)/i.test(trimmed)) return true;
  if (/^\d{5,20}$/.test(trimmed)) return true;
  // QQ Music song mids are short alphanumeric ids containing digits; plain
  // English words should stay keyword searches.
  return /^[0-9A-Za-z]{10,20}$/.test(trimmed) && /\d/.test(trimmed);
}

export function biliSearchKey(item: BilibiliSearchItem): string {
  if (item.kind === "video") return `video:${item.bvid ?? ""}`;
  if (item.kind === "live") return `live:${item.liveRoomId ?? ""}`;
  return `bangumi:${item.seasonId ?? ""}`;
}

export function pageHint(raw: string): number {
  const m = raw.match(/[?&]p=(\d+)/i);
  const n = m ? Number(m[1]) : 1;
  return Number.isFinite(n) && n > 0 ? n : 1;
}

export function isHongguoUrlInput(value: string): boolean {
  return /https?:\/\//i.test(value);
}
