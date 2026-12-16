export type MediaFormat = "native" | "hls" | "flv";

/**
 * Pick the playback engine for a media URL.
 * - .m3u8 -> hls.js (or native HLS on Safari)
 * - .flv  -> mpegts.js
 * - live streams without a recognised extension default to HLS
 * - everything else (mp4/webm/mp3/m4a/flac/relay uploads) uses the native element
 */
export function detectMediaFormat(rawUrl: string, opts: { live?: boolean } = {}): MediaFormat {
  let pathname = rawUrl;
  try {
    pathname = new URL(rawUrl, "http://localhost").pathname;
  } catch {
    // keep raw string
  }
  const lower = pathname.toLowerCase();
  if (lower.endsWith(".m3u8")) return "hls";
  if (lower.endsWith(".flv")) return "flv";
  if (opts.live) return "hls";
  return "native";
}

/** Server-relayed uploads are already same-origin and do not need the proxy. */
export function isRelayUrl(rawUrl: string): boolean {
  return rawUrl.startsWith("/api/v1/relay/");
}

/**
 * Remote media is streamed through the server proxy (CORS, mixed-content,
 * Range and HLS playlist rewriting are all handled there). Relayed uploads are
 * served directly.
 */
export function proxiedMediaUrl(rawUrl: string): string {
  if (isRelayUrl(rawUrl)) return rawUrl;
  return `/api/v1/proxy/media?url=${encodeURIComponent(rawUrl)}`;
}
