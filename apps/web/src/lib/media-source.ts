import { getAuthToken } from "@/lib/auth-token";

export type MediaFormat = "native" | "hls" | "flv";

/** Append the JWT as a query param so media elements can authenticate. */
export function withAuthToken(url: string): string {
  const token = getAuthToken();
  if (!token) return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}token=${encodeURIComponent(token)}`;
}

/**
 * Pick the playback engine for a media URL.
 * - .m3u8 -> hls.js (or native HLS on Safari)
 * - .flv  -> mpegts.js
 * - live streams without a recognised extension default to HLS
 * - everything else (mp4/webm/mp3/m4a/flac/relay uploads) uses the native element
 */
export function detectMediaFormat(rawUrl: string, opts: { live?: boolean } = {}): MediaFormat {
  let pathname = rawUrl;
  let cloudName = "";
  try {
    const parsed = new URL(rawUrl, "http://localhost");
    pathname = parsed.pathname;
    if (pathname.endsWith("/stream")) {
      cloudName = parsed.searchParams.get("name") ?? "";
    }
  } catch {
    // keep raw string
  }
  try {
    const parsed = new URL(rawUrl, "http://localhost");
    if (parsed.searchParams.get("hls") === "1") return "hls";
  } catch {
    // keep raw string
  }
  const lower = (cloudName || pathname).toLowerCase();
  if (lower.endsWith(".m3u8")) return "hls";
  if (lower.endsWith(".flv")) return "flv";
  if (opts.live) return "hls";
  return "native";
}

/** Server-relayed uploads are already same-origin and do not need the proxy. */
export function isRelayUrl(rawUrl: string): boolean {
  return rawUrl.startsWith("/api/v1/relay/");
}

/** Cloud-backed room files stream from a same-origin room file endpoint. */
export function isCloudStreamUrl(rawUrl: string): boolean {
  return /^\/api\/v1\/rooms\/[^/]+\/files\/[^/\s]+\/stream(?:\?|$)/.test(rawUrl);
}

/** Prepared Hongguo episodes stream from a same-origin server endpoint. */
export function isHongguoMediaUrl(rawUrl: string): boolean {
  return /^\/api\/v1\/hongguo\/media\/[0-9a-f]{32,64}$/.test(rawUrl.split("?")[0]);
}

/** Append a query parameter to a relative or absolute URL. */
export function appendQueryParam(rawUrl: string, key: string, value: string): string {
  const sep = rawUrl.includes("?") ? "&" : "?";
  return `${rawUrl}${sep}${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
}

/** Attach the JWT to same-origin API media/cover URLs when rendered by <img>. */
export function withMediaAuth(rawUrl: string): string {
  if (!rawUrl) return rawUrl;
  if (rawUrl.startsWith("/api/v1/")) {
    try {
      const parsed = new URL(rawUrl, "http://localhost");
      if (parsed.searchParams.has("token")) return rawUrl;
    } catch {
      // fall through to append
    }
    return withAuthToken(rawUrl);
  }
  return rawUrl;
}

/** URLs served by this server itself (relay uploads and cloud file streams). */
export function isLocalMediaUrl(rawUrl: string): boolean {
  return isRelayUrl(rawUrl) || isCloudStreamUrl(rawUrl) || isHongguoMediaUrl(rawUrl);
}

/**
 * Remote media is streamed through the server proxy (CORS, mixed-content,
 * Range and HLS playlist rewriting are all handled there). Relayed uploads are
 * served directly.
 */
export function proxiedMediaUrl(rawUrl: string): string {
  if (isLocalMediaUrl(rawUrl)) return withAuthToken(rawUrl);
  return withAuthToken(`/api/v1/proxy/media?url=${encodeURIComponent(rawUrl)}`);
}

/**
 * Resolve the URL actually handed to the player: direct links connect to the
 * original remote URL from the browser, everything else streams through the
 * same-origin server proxy.
 */
export function playbackMediaUrl(rawUrl: string, direct?: boolean): string {
  // Cloud stream links decide proxy vs. direct on the server (302 for direct),
  // so they always keep the auth token on the same-origin stream endpoint.
  if (isCloudStreamUrl(rawUrl)) return withAuthToken(rawUrl);
  if (direct) return rawUrl;
  return proxiedMediaUrl(rawUrl);
}
