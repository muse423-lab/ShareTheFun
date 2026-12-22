import { useCallback, useEffect, useState } from "react";

import { t } from "@/i18n";
import { api, ApiError } from "@/lib/api";
import {
  isCloudStreamUrl,
  playbackMediaUrl,
  withAuthToken,
  type MediaFormat,
} from "@/lib/media-source";

export interface MediaSourceDescriptor {
  url: string;
  direct?: boolean;
  source?: string;
  bvid?: string;
  cid?: number;
  liveRoomId?: number;
  neteaseId?: number;
  qqMid?: string;
  /** Room code used to share the room owner's NetEase binding (VIP tracks). */
  roomCode?: string;
}

export interface ResolvedMediaSource {
  /** Final URL handed to the player (already proxied or direct as chosen). */
  mediaUrl: string;
  loading: boolean;
  error: string | null;
  refresh: () => void;
  /** Format reported by the resolver (currently Bilibili live: flv/hls). */
  formatHint: MediaFormat | null;
}

/**
 * Resolve the URL a player should load. Normal items are resolved
 * synchronously from their url + direct flag; Bilibili/NetEase items ask the
 * server for a fresh signed stream URL (they expire) and then either pass it
 * straight to the browser or wrap it in the server proxy.
 */
export function useMediaSourceUrl({
  url,
  direct = false,
  source,
  bvid,
  cid,
  liveRoomId,
  neteaseId,
  qqMid,
  roomCode,
}: MediaSourceDescriptor): ResolvedMediaSource {
  const isBilibiliLive =
    source === "bilibili" && typeof liveRoomId === "number" && liveRoomId > 0;
  const isBilibili =
    !isBilibiliLive &&
    source === "bilibili" &&
    Boolean(bvid) &&
    typeof cid === "number" &&
    cid > 0;
  const isNetease = source === "netease" && typeof neteaseId === "number" && neteaseId > 0;
  const isQQMusic = source === "qq" && Boolean(qqMid);
  const [cdnUrl, setCdnUrl] = useState("");
  const [formatHint, setFormatHint] = useState<MediaFormat | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const isCloudStream = Boolean(url) && isCloudStreamUrl(url);
  const [cloudLoading, setCloudLoading] = useState(false);
  const [cloudError, setCloudError] = useState<string | null>(null);

  // Cloud-backed room files report missing files, expired connections and
  // upstream permissions as HTTP errors on the stream endpoint. Probe with a
  // cheap HEAD so the player can show the backend's specific message instead
  // of a generic media error.
  useEffect(() => {
    if (!isCloudStream) {
      setCloudLoading(false);
      setCloudError(null);
      return;
    }
    let cancelled = false;
    setCloudLoading(true);
    setCloudError(null);
    fetch(withAuthToken(url), {
      method: "HEAD",
      redirect: "manual",
      credentials: "same-origin",
    })
      .then(async (res) => {
        if (cancelled) return;
        if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) return;
        if (res.ok || res.status === 206) return;
        let message = "";
        try {
          const data = (await res.json()) as { error?: { message?: string } };
          message = data.error?.message ?? "";
        } catch {
          // non-JSON error body
        }
        setCloudError(message || t("media.error.load"));
      })
      .catch(() => {
        // Let the media element try; transient probe failures are not fatal.
      })
      .finally(() => {
        if (!cancelled) setCloudLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isCloudStream, url, nonce]);

  useEffect(() => {
    if (!isBilibili && !isNetease && !isBilibiliLive && !isQQMusic) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setCdnUrl("");
    setFormatHint(null);
    const load = async () => {
      const res = isBilibiliLive
        ? await api.bilibili.livePlay(liveRoomId!, direct)
        : isBilibili && bvid && cid
          ? await api.bilibili.play(bvid, cid, roomCode)
          : isQQMusic
            ? await api.qqmusic.play(qqMid!, roomCode)
            : await api.netease.play(neteaseId!, roomCode);
      return res;
    };
    load()
      .then((res) => {
        if (cancelled) return;
        setCdnUrl(res.url);
        if (isBilibiliLive && "format" in res) {
          setFormatHint(res.format === "hls" ? "hls" : "flv");
        }
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof ApiError ? err.message : t("media.error.load"));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isBilibili, isNetease, isBilibiliLive, isQQMusic, bvid, cid, liveRoomId, neteaseId, qqMid, direct, nonce, roomCode]);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  if (!isBilibili && !isNetease && !isBilibiliLive && !isQQMusic) {
    if (cloudError) {
      return {
        mediaUrl: "",
        loading: false,
        error: cloudError,
        refresh,
        formatHint: null,
      };
    }
    return {
      mediaUrl: url && !cloudLoading ? playbackMediaUrl(url, direct) : "",
      loading: cloudLoading,
      error: null,
      refresh,
      formatHint: null,
    };
  }
  return {
    mediaUrl: cdnUrl ? playbackMediaUrl(cdnUrl, direct) : "",
    loading,
    error,
    refresh,
    formatHint,
  };
}
