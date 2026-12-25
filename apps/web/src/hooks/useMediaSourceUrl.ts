import { useCallback, useEffect, useState } from "react";

import { t } from "@/i18n";
import { api, ApiError } from "@/lib/api";
import {
  detectMediaFormat,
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
  /** Hongguo short-drama id when source is "hongguo". */
  dramaId?: string;
  /** Hongguo episode id when source is "hongguo". */
  episodeId?: string;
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
  dramaId,
  episodeId,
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
  const isHongguo = source === "hongguo" && Boolean(dramaId) && Boolean(episodeId);
  const [nonce, setNonce] = useState(0);
  // Identity of the current resolver request; errors are tagged with it so a
  // source switch never surfaces the previous source's error.
  const resolverKey = [
    isHongguo ? `hongguo:${dramaId ?? ""}:${episodeId ?? ""}` : "",
    isBilibiliLive ? `biliLive:${liveRoomId ?? ""}` : "",
    isBilibili ? `bili:${bvid ?? ""}:${cid ?? ""}` : "",
    isQQMusic ? `qq:${qqMid ?? ""}` : "",
    isNetease ? `netease:${neteaseId ?? ""}` : "",
    direct ? "direct" : "proxy",
    String(nonce),
    roomCode ?? "",
  ].join("|");
  const [cdnUrl, setCdnUrl] = useState("");
  const [formatHint, setFormatHint] = useState<MediaFormat | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorState, setErrorState] = useState<{ key: string; message: string } | null>(null);
  const error = errorState && errorState.key === resolverKey ? errorState.message : null;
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
    if (!isBilibili && !isNetease && !isBilibiliLive && !isQQMusic && !isHongguo) return;
    let cancelled = false;
    setLoading(true);
    setErrorState(null);
    setCdnUrl("");
    setFormatHint(null);
    const load = async () => {
      const res = isHongguo
        ? await api.hongguo.play(dramaId!, episodeId!, roomCode)
        : isBilibiliLive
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
        } else if (isHongguo) {
          const detected = detectMediaFormat(res.url);
          if (detected === "hls" || detected === "flv") setFormatHint(detected);
        }
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setErrorState({
          key: resolverKey,
          message: err instanceof ApiError ? err.message : t("media.error.load"),
        });
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [resolverKey]);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  if (!isBilibili && !isNetease && !isBilibiliLive && !isQQMusic && !isHongguo) {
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
    // Hongguo stream URLs are always served through the server proxy.
    mediaUrl: cdnUrl ? playbackMediaUrl(cdnUrl, isHongguo ? false : direct) : "",
    loading,
    error,
    refresh,
    formatHint,
  };
}
