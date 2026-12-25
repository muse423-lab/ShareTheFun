import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AlertCircle,
  Clock,
  ListMusic,
  Loader2,
  Music2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from "lucide-react";

import { SeekSlider } from "@/components/room/SeekSlider";
import { Button } from "@/components/ui/button";
import { useMediaEngine } from "@/hooks/useMediaEngine";
import { useMediaSourceUrl } from "@/hooks/useMediaSourceUrl";
import { useRoomFiles } from "@/hooks/useRoomFiles";
import { useServerNowTicker } from "@/hooks/useServerNow";
import { t, type MessageKey } from "@/i18n";
import { api } from "@/lib/api";
import { compatibilityWarning } from "@/lib/media-compat";
import type { ListenPlayMode, ListenState } from "@/lib/activity-types";
import {
  DEMO_LYRICS,
  fetchLyricText,
  findActiveLyricIndex,
  findLyricFile,
  parseLrc,
  parseLrcWithTranslation,
  type LyricLine,
} from "@/lib/lrc";
import { appendQueryParam, detectMediaFormat, withMediaAuth } from "@/lib/media-source";
import { isListenFile, listenTrackFromFile } from "@/lib/room-file-play";
import { formatClock, playbackPosition } from "@/lib/sync-engine";
import { cn } from "@/lib/utils";
import type { ActivityViewProps } from "@/activities/types";

const MODE_ORDER: ListenPlayMode[] = ["list", "one", "shuffle"];

function trackSignature(track: {
  fileId?: string;
  title: string;
  artist?: string;
  album?: string;
  cover?: string;
  url: string;
  duration?: number;
  direct?: boolean;
  source?: string;
  bvid?: string;
  cid?: number;
  neteaseId?: number;
  qqMid?: string;
  storageType?: string;
}): string {
  return [
    track.fileId ?? "",
    track.title,
    track.artist ?? "",
    track.album ?? "",
    track.cover ?? "",
    track.url,
    track.duration ?? 0,
    track.direct ? 1 : 0,
    track.source ?? "",
    track.bvid ?? "",
    track.cid ?? 0,
    track.neteaseId ?? 0,
    track.qqMid ?? "",
    track.storageType ?? "",
  ].join("\u001f");
}

function TrackCover({
  src,
  className,
  fallbackClassName,
}: {
  src?: string;
  className: string;
  fallbackClassName: string;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [src]);
  if (!src || failed) {
    return (
      <img
        src="/icons/vinyl-player.svg"
        alt=""
        draggable={false}
        className={fallbackClassName}
      />
    );
  }
  return (
    <img
      src={withMediaAuth(src)}
      alt=""
      draggable={false}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}

function modeLabelKey(mode: ListenPlayMode): MessageKey {
  if (mode === "one") return "activity.listen.mode.one";
  if (mode === "shuffle") return "activity.listen.mode.shuffle";
  return "activity.listen.mode.list";
}

/**
 * "Listen together" stage activity styled after the NetEase Cloud Music
 * desktop player: a large rotating vinyl with tonearm on the left, the track
 * title and scrolling synced lyrics in the middle, a playlist panel on the
 * right (stacked below the lyrics under xl), and a fixed ~80px bottom control
 * bar (title / prev-play-next + progress / volume + play mode).
 */
export function ListenView({
  envelope,
  roomCode,
  canControl,
  serverNow,
  clockOffset,
  clockSynced,
  sendAction,
}: ActivityViewProps) {
  const state = envelope.state as ListenState | null;
  const queue = state?.queue ?? [];
  const currentIndex = state?.currentIndex ?? -1;
  const current =
    currentIndex >= 0 && currentIndex < queue.length ? queue[currentIndex] : null;
  const playback = state?.playback;
  const status = playback?.status ?? "idle";
  const isPlaying = status === "playing";
  const mode: ListenPlayMode = state?.mode ?? "list";
  const now = useServerNowTicker(serverNow, 250);
  const pos = current ? playbackPosition(playback, now) : 0;
  const dur = current?.duration ?? 0;

  const {
    items: libraryFiles,
    isLoading: libraryLoading,
    error: libraryError,
  } = useRoomFiles(roomCode);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [volume, setVolume] = useState(0.3);
  const [muted, setMuted] = useState(false);
  const [playlistOpen, setPlaylistOpen] = useState(false);

  // ---- Playlist is the 一起听 file-management folder backing this queue ----
  const folderId = state?.folderId ?? "";
  const folderName = state?.folderName ?? "";
  const folderAudioFiles = useMemo(() => {
    if (!folderId) return null;
    const parentId = folderId === "root" ? null : folderId;
    return libraryFiles.filter(
      (f) =>
        f.category === "listen" &&
        isListenFile(f) &&
        (f.parentId ?? null) === parentId,
    );
  }, [libraryFiles, folderId]);
  const expectedFolderName = useMemo(() => {
    if (!folderId) return "";
    if (folderId === "root") return t("room.files.root");
    return (
      libraryFiles.find(
        (f) => f.id === folderId && f.category === "listen" && f.kind === "folder",
      )?.name ?? folderName
    );
  }, [folderId, folderName, libraryFiles]);
  const desiredTracks = useMemo(
    () => (folderAudioFiles ? folderAudioFiles.map(listenTrackFromFile) : null),
    [folderAudioFiles],
  );
  const syncSigRef = useRef("");
  useEffect(() => {
    if (!canControl || !folderId || !desiredTracks || libraryLoading || libraryError) {
      return;
    }
    const desiredSig = desiredTracks.map(trackSignature).join("\n");
    const queueSig = queue.map(trackSignature).join("\n");
    const targetFolderName = expectedFolderName || folderName;
    if (desiredSig === queueSig && targetFolderName === folderName) {
      syncSigRef.current = "";
      return;
    }
    const sig = `${folderId}\u001f${targetFolderName}\u001f${desiredSig}`;
    if (syncSigRef.current === sig) return;
    syncSigRef.current = sig;
    void sendAction("stage", "queue.sync", {
      folderId,
      folderName: targetFolderName,
      tracks: desiredTracks,
    }).then((res) => {
      if (!res.ok) syncSigRef.current = "";
    });
  }, [
    canControl,
    folderId,
    folderName,
    expectedFolderName,
    desiredTracks,
    libraryLoading,
    libraryError,
    queue,
    sendAction,
  ]);

  // ---- Lyrics: find a matching .lrc in the 一起听 file library ----
  const lyricFile = useMemo(
    () => (current ? findLyricFile(libraryFiles, current.title, current.url) : null),
    [libraryFiles, current],
  );
  const neteaseId =
    current?.source === "netease" && current.neteaseId && current.neteaseId > 0
      ? current.neteaseId
      : 0;
  const qqMid = current?.source === "qq" ? (current.qqMid ?? "") : "";
  const mediaServerFileId =
    (current?.storageType === "emby" || current?.storageType === "jellyfin") &&
    current?.fileId
      ? current.fileId
      : "";
  const lyricUrl = lyricFile?.url ?? "";
  const lyricKey =
    lyricFile?.id ??
    (neteaseId
      ? `netease:${neteaseId}`
      : qqMid
        ? `qq:${qqMid}`
        : mediaServerFileId
          ? `media:${mediaServerFileId}`
          : "");
  const trackId = current?.id ?? "";
  const [lyrics, setLyrics] = useState<LyricLine[]>([]);
  const [lyricsStatus, setLyricsStatus] = useState<"idle" | "loading" | "ready" | "empty">(
    "idle",
  );

  useEffect(() => {
    let cancelled = false;
    if (!trackId) {
      setLyrics([]);
      setLyricsStatus("idle");
      return;
    }
    if (neteaseId > 0 || qqMid) {
      setLyricsStatus("loading");
      (neteaseId > 0
        ? api.netease.lyric(neteaseId)
        : api.qqmusic.lyric(qqMid)
      )
        .then((res) => {
          if (cancelled) return;
          const parsed = parseLrcWithTranslation(
            "lyric" in res ? (res.lyric ?? "") : "",
            "translation" in res ? (res.translation ?? "") : "",
          );
          setLyrics(parsed);
          setLyricsStatus(parsed.length > 0 ? "ready" : "empty");
        })
        .catch(() => {
          if (cancelled) return;
          setLyrics([]);
          setLyricsStatus("empty");
        });
      return () => {
        cancelled = true;
      };
    }
    if (mediaServerFileId) {
      setLyricsStatus("loading");
      api.rooms
        .lyric(roomCode, mediaServerFileId)
        .then((res) => {
          if (cancelled) return;
          const parsed = parseLrc(res.lyric ?? "");
          setLyrics(parsed);
          setLyricsStatus(parsed.length > 0 ? "ready" : "empty");
        })
        .catch(() => {
          if (cancelled) return;
          setLyrics([]);
          setLyricsStatus("empty");
        });
      return () => {
        cancelled = true;
      };
    }
    if (!lyricUrl) {
      setLyrics([]);
      setLyricsStatus("empty");
      return;
    }
    setLyricsStatus("loading");
    fetchLyricText(lyricUrl)
      .then((text) => {
        if (cancelled) return;
        const parsed = parseLrc(text);
        setLyrics(parsed);
        setLyricsStatus(parsed.length > 0 ? "ready" : "empty");
      })
      .catch(() => {
        if (cancelled) return;
        setLyrics([]);
        setLyricsStatus("empty");
      });
    return () => {
      cancelled = true;
    };
  }, [trackId, lyricUrl, lyricKey, neteaseId, qqMid, mediaServerFileId, roomCode]);

  const [scrubPos, setScrubPos] = useState<number | null>(null);
  const effectivePosition = scrubPos ?? pos;
  const displayLyrics = lyrics.length > 0 ? lyrics : DEMO_LYRICS;
  const activeLyricIndex = useMemo(
    () => findActiveLyricIndex(displayLyrics, effectivePosition),
    [displayLyrics, effectivePosition],
  );
  const centerLyricIndex = activeLyricIndex >= 0 ? activeLyricIndex : 0;
  const lyricsBoxRef = useRef<HTMLDivElement | null>(null);
  const activeLineRef = useRef<HTMLButtonElement | null>(null);
  const [lyricTranslateY, setLyricTranslateY] = useState(0);
  const [instantScroll, setInstantScroll] = useState(false);
  const instantTimerRef = useRef<number | null>(null);

  const triggerInstantScroll = useCallback(() => {
    setInstantScroll(true);
    if (instantTimerRef.current !== null) {
      window.clearTimeout(instantTimerRef.current);
    }
    instantTimerRef.current = window.setTimeout(() => {
      setInstantScroll(false);
      instantTimerRef.current = null;
    }, 420);
  }, []);
  useEffect(
    () => () => {
      if (instantTimerRef.current !== null) {
        window.clearTimeout(instantTimerRef.current);
      }
    },
    [],
  );

  const recomputeLyricTranslate = useCallback(() => {
    const box = lyricsBoxRef.current;
    const line = activeLineRef.current;
    if (!box || !line) {
      setLyricTranslateY(0);
      return;
    }
    setLyricTranslateY(
      box.clientHeight / 2 - (line.offsetTop + line.offsetHeight / 2),
    );
  }, []);

  const lyricTrackKey = `${trackId}|${lyricKey}`;
  const prevLyricTrackKeyRef = useRef(lyricTrackKey);
  useLayoutEffect(() => {
    if (prevLyricTrackKeyRef.current !== lyricTrackKey) {
      prevLyricTrackKeyRef.current = lyricTrackKey;
      triggerInstantScroll();
    }
    recomputeLyricTranslate();
  }, [
    activeLyricIndex,
    displayLyrics,
    lyricTrackKey,
    recomputeLyricTranslate,
    triggerInstantScroll,
  ]);

  useEffect(() => {
    const onResize = () => recomputeLyricTranslate();
    window.addEventListener("resize", onResize);
    const box = lyricsBoxRef.current;
    const observer =
      box && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(onResize)
        : null;
    if (box && observer) observer.observe(box);
    return () => {
      window.removeEventListener("resize", onResize);
      observer?.disconnect();
    };
  }, [recomputeLyricTranslate, lyricKey, trackId, displayLyrics.length]);

  const audioRef = useRef<HTMLAudioElement | null>(null);

  // Stop playback when the activity goes idle or unmounts (empty stage).
  useEffect(() => {
    if (status === "idle") audioRef.current?.pause();
  }, [status]);
  useEffect(
    () => () => {
      audioRef.current?.pause();
    },
    [],
  );

  const canAudioFallback =
    (current?.storageType === "emby" || current?.storageType === "jellyfin") &&
    Boolean(current?.url?.includes("/stream"));
  const [audioFallback, setAudioFallback] = useState(false);
  const [audioElementError, setAudioElementError] = useState<string | null>(null);
  useEffect(() => {
    setAudioFallback(false);
    setAudioElementError(null);
  }, [current?.id, current?.fileId]);
  const baseUrl = current?.url ?? "";
  const activeUrl =
    audioFallback && canAudioFallback
      ? appendQueryParam(baseUrl, "transcode", "1")
      : baseUrl;
  const format = activeUrl ? detectMediaFormat(activeUrl, { live: false }) : "native";
  const { mediaUrl, error: resolveError } = useMediaSourceUrl({
    url: activeUrl,
    direct: Boolean(current?.direct),
    source: current?.source,
    bvid: current?.bvid,
    cid: current?.cid,
    neteaseId: current?.neteaseId,
    qqMid: current?.qqMid,
    roomCode,
  });
  function handleAudioMediaError() {
    if (canAudioFallback && !audioFallback) {
      setAudioElementError(null);
      setAudioFallback(true);
      return;
    }
    setAudioElementError(t("media.error.load"));
  }

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.volume = volume;
    el.muted = muted;
  }, [volume, muted]);

  const engine = useMediaEngine<HTMLAudioElement>({
    mediaRef: audioRef,
    url: mediaUrl,
    format,
    live: false,
    direct: true,
    playback: current ? playback : undefined,
    serverNow,
    onReady: () => {
      if (activeUrl) void sendAction("stage", "media.ready");
    },
    onEnded: () => {
      if (current) void sendAction("stage", "track.ended", { trackId: current.id });
    },
  });

  async function send(action: string, data?: Record<string, unknown>): Promise<boolean> {
    setPending(true);
    setError(null);
    const res = await sendAction("stage", action, data);
    setPending(false);
    if (!res.ok) {
      setError(res.error ?? t("activity.error.generic"));
      return false;
    }
    return true;
  }

  async function cycleMode() {
    if (!canControl || pending) return;
    const idx = MODE_ORDER.indexOf(mode);
    const next = MODE_ORDER[(idx + 1) % MODE_ORDER.length];
    await send("mode.set", { mode: next });
  }

  function handleLyricSeek(time: number) {
    if (!canControl || pending) return;
    triggerInstantScroll();
    const target = Math.max(0, dur > 0 ? Math.min(dur, time) : time);
    void send("seek", { position: target });
  }

  const shownError = audioElementError ?? engine.error ?? error ?? resolveError;
  const compatHint =
    activeUrl && compatibilityWarning(activeUrl) ? t("media.compat.playbackHint") : "";
  const displayError = shownError
    ? compatHint && !shownError.includes(compatHint)
      ? `${shownError} · ${compatHint}`
      : shownError
    : null;
  const percent = dur > 0 ? Math.min(100, (pos / dur) * 100) : 0;
  const showPlaylist = playlistOpen && queue.length > 0;
  const modeLabel = t(modeLabelKey(mode));
  const ModeIcon = mode === "one" ? Repeat1 : mode === "shuffle" ? Shuffle : Repeat;

  return (
    <div className="relative flex h-full min-h-0 flex-col overflow-hidden">
      <audio ref={audioRef} preload="auto" onError={handleAudioMediaError} />

      {!current ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4 py-12 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-white/8 bg-white/[0.04] text-primary">
            <Music2 className="h-6 w-6" />
          </span>
          <p className="stage-empty-title text-sm font-semibold text-foreground">
            {canControl ? t("activity.audio.empty") : t("activity.audio.waiting")}
          </p>
          <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
            {t("activity.listen.emptyDesc")}
          </p>
          {displayError && (
            <p role="alert" className="text-xs font-medium text-danger-ink">
              {displayError}
            </p>
          )}
        </div>
      ) : (
        <div className="listen-stage-bg relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {current.source === "netease" && (
            <span className="acrylic-soft pointer-events-none absolute left-3 top-3 z-20 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-semibold text-primary">
              <Music2 className="h-3 w-3" />
              {t("activity.listen.vipShared")}
            </span>
          )}
          <div className="listen-stage-grid listen-no-playlist relative z-10">
            <div className="listen-pair relative flex min-h-0 min-w-0">
            {/* Left: rotating vinyl disc */}
            <div className="force-dark relative hidden min-h-0 w-[360px] shrink-0 items-center justify-center p-5 xl:flex">
              <div className="listen-vinyl-ring relative flex aspect-square w-full max-w-[480px] items-center justify-center rounded-full p-[3px]">
                <div
                  data-stf-vinyl
                  data-playing={isPlaying ? "true" : "false"}
                  className={cn(
                    "animate-vinyl-spin relative flex h-full w-full items-center justify-center rounded-full border border-white/10 bg-stage-dark",
                    !isPlaying && "vinyl-paused",
                  )}
                >
                  <div aria-hidden className="absolute inset-[12%] rounded-full border border-white/[0.08]" />
                  <div aria-hidden className="absolute inset-[23%] rounded-full border border-white/[0.06]" />
                  <div
                    data-stf-vinyl-icon
                    className="relative flex aspect-square h-[52%] w-[52%] items-center justify-center overflow-hidden rounded-full border-2 border-white/65 bg-sleeve"
                  >
                    <TrackCover
                      src={current.cover}
                      className="h-full w-full select-none object-cover"
                      fallbackClassName="h-[82%] w-[82%] select-none object-contain"
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Middle: floating synced lyrics */}
            <div className="relative flex min-h-0 min-w-0 flex-col px-4 py-4 sm:pl-2 sm:pr-6 sm:py-5 xl:flex-1 xl:max-w-[560px]">
              <div className="relative flex min-h-0 flex-col">
                <div
                  ref={lyricsBoxRef}
                  data-stf-lyrics
                  aria-label={t("activity.listen.lyrics")}
                  className="lyrics-fade lyrics-panel relative overflow-hidden px-2 sm:px-3"
                >
                  {lyricsStatus === "loading" ? (
                    <div className="flex h-full items-center justify-center text-muted-foreground">
                      <Loader2 className="h-5 w-5 animate-spin" />
                    </div>
                  ) : (
                    <div
                      data-stf-lyrics-demo={lyrics.length === 0 ? "true" : undefined}
                      className={cn(
                        "lyrics-track relative flex flex-col items-start gap-1 py-3 text-left",
                        (instantScroll || scrubPos !== null) && "lyrics-instant",
                      )}
                      style={{ transform: `translate3d(0, ${lyricTranslateY}px, 0)` }}
                    >
                      {displayLyrics.map((line, idx) => {
                        const active = idx === activeLyricIndex;
                        return (
                          <button
                            key={`${line.time}-${idx}`}
                            ref={idx === centerLyricIndex ? activeLineRef : undefined}
                            type="button"
                            disabled={!canControl}
                            onClick={() => handleLyricSeek(line.time)}
                            data-stf-lyric-line={idx}
                            data-time={line.time}
                            data-active={active ? "true" : undefined}
                            title={canControl ? t("activity.listen.seekLine") : undefined}
                            className="lyric-line group flex w-fit max-w-full cursor-pointer flex-col items-start justify-center rounded-xl px-3 py-1 text-left disabled:cursor-default"
                          >
                            <span className="max-w-full whitespace-pre-wrap">
                              {line.text}
                            </span>
                            {line.translation && (
                              <span
                                data-stf-lyric-translation
                                className="lyric-translation max-w-full whitespace-pre-wrap"
                              >
                                {line.translation}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {engine.needsGesture && (
                <div className="pointer-events-none absolute inset-x-0 top-16 z-10 flex justify-center">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    className="pointer-events-auto shadow-float"
                    onClick={engine.activate}
                  >
                    <Play className="h-3.5 w-3.5" />
                    {t("media.activate.audio")}
                  </Button>
                </div>
              )}
            </div>
            </div>

            {/* Right (desktop): playlist panel, shown after clicking the queue toggle */}
            {showPlaylist && (
              <aside
                data-stf-playlist
                className="acrylic absolute bottom-0 right-0 top-0 z-30 flex w-[280px] max-w-[85%] flex-col overflow-hidden border-l border-white/10 shadow-float"
              >
                <div className="flex shrink-0 items-center justify-between gap-2 px-3 pb-2.5 pt-3.5 sm:px-4">
                  <h4 className="flex min-w-0 items-center gap-2 text-sm font-bold text-foreground">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">
                      <ListMusic className="h-4 w-4" />
                    </span>
                    <span className="truncate">
                      {state?.folderName || t("activity.listen.queueTitle")}
                    </span>
                    <span className="tabular shrink-0 rounded-full bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                      {queue.length}
                    </span>
                  </h4>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span className="hidden items-center gap-1 text-[10px] text-muted-foreground/70 2xl:inline-flex">
                      <Clock className="h-3 w-3" />
                      {clockSynced
                        ? t("activity.clock", { offset: Math.round(clockOffset) })
                        : t("activity.clock.unsynced")}
                    </span>
                  </div>
                </div>
                <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-2">
                  {queue.map((track, idx) => {
                    const active = idx === currentIndex;
                    return (
                      <li
                        key={track.id}
                        className={cn(
                          "group flex items-center gap-1.5 rounded-xl px-2 py-1.5 transition-colors",
                          active
                            ? "listen-queue-active ring-1 ring-inset ring-primary/25"
                            : "hover:bg-white/[0.05]",
                        )}
                      >
                        <button
                          type="button"
                          disabled={!canControl || pending}
                          onClick={() => void send("play", { index: idx })}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left disabled:cursor-default"
                        >
                          <span
                            className={cn(
                              "relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-sleeve shadow-card",
                              active ? "border-primary/50" : "border-white/10",
                            )}
                          >
                            <TrackCover
                              src={track.cover}
                              className="h-full w-full select-none object-cover"
                              fallbackClassName="h-[82%] w-[82%] select-none object-contain"
                            />
                            {active && isPlaying && (
                              <span className="absolute bottom-1 right-1 h-1.5 w-1.5 rounded-full bg-primary ring-1 ring-night" />
                            )}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span
                              className={cn(
                                "block truncate text-xs font-medium",
                                active ? "text-primary" : "text-foreground/90",
                              )}
                            >
                              {track.title}
                            </span>
                            <span className="mt-0.5 block truncate text-[10px] text-muted-foreground">
                              {track.artist || "—"}
                            </span>
                          </span>
                        </button>
                        {track.duration ? (
                          <span className="tabular shrink-0 font-mono text-[10px] text-muted-foreground">
                            {formatClock(track.duration)}
                          </span>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </aside>
            )}
          </div>

          {displayError && (
            <p
              role="alert"
              className="relative flex shrink-0 items-center justify-center gap-1.5 border-t border-white/8 px-4 py-2 text-xs font-medium text-danger-ink"
            >
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              {displayError}
            </p>
          )}

          {/* Fixed bottom playback bar (~80px) */}
          <div
            data-stf-listen-controls
            className="acrylic-soft relative flex h-20 shrink-0 items-center gap-2 border-t border-white/10 px-3 sm:gap-4 sm:px-6"
          >
            {/* Left: song title (14px) + artist */}
            <div className="flex min-w-0 flex-1 basis-0 flex-col justify-center">
              <p
                data-stf-listen-title
                className="truncate text-sm font-semibold text-foreground"
                title={current.title}
              >
                {current.title}
              </p>
              <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                {current.artist || "—"}
                {current.album ? ` · ${current.album}` : ""}
              </p>
            </div>

            {/* Middle: prev / play-pause / next + progress bar */}
            <div className="flex min-w-0 flex-1 basis-0 flex-col items-center justify-center gap-1">
              <div className="flex items-center gap-1.5 sm:gap-2">
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-9 w-9 rounded-full text-muted-foreground hover:text-foreground"
                  onClick={() => void send("prev")}
                  disabled={!canControl || pending}
                  title={canControl ? t("activity.control.prev") : t("activity.controlHint")}
                  aria-label={t("activity.control.prev")}
                >
                  <SkipBack className="h-4 w-4" />
                </Button>
                <Button
                  size="icon"
                  className="h-10 w-10 rounded-full"
                  onClick={() => void send(isPlaying ? "pause" : "play")}
                  disabled={!canControl || pending}
                  title={
                    !canControl
                      ? t("activity.controlHint")
                      : isPlaying
                        ? t("activity.control.pause")
                        : t("activity.control.play")
                  }
                  aria-label={
                    isPlaying ? t("activity.control.pause") : t("activity.control.play")
                  }
                >
                  {isPlaying ? (
                    <Pause className="h-4 w-4" />
                  ) : (
                    <Play className="h-4 w-4 translate-x-[1px]" />
                  )}
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-9 w-9 rounded-full text-muted-foreground hover:text-foreground"
                  onClick={() => void send("next")}
                  disabled={!canControl || pending || currentIndex >= queue.length - 1}
                  title={t("activity.control.next")}
                  aria-label={t("activity.control.next")}
                >
                  <SkipForward className="h-4 w-4" />
                </Button>
              </div>
              <div className="flex w-full max-w-[420px] items-center gap-2">
                <span className="tabular hidden w-9 shrink-0 text-right font-mono text-[10px] text-muted-foreground sm:block">
                  {formatClock(pos)}
                </span>
                {canControl ? (
                  <SeekSlider
                    duration={Math.max(dur, 1)}
                    position={pos}
                    disabled={pending || dur <= 0}
                    onCommit={(v) => {
                      triggerInstantScroll();
                      void send("seek", { position: v });
                    }}
                    onScrub={setScrubPos}
                    className="min-w-0 w-full"
                  />
                ) : (
                  <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-white/10">
                    <div
                      className="h-full rounded-full bg-primary"
                      style={{ width: dur > 0 ? `${percent}%` : isPlaying ? "100%" : "0%" }}
                    />
                  </div>
                )}
                <span className="tabular hidden w-9 shrink-0 font-mono text-[10px] text-muted-foreground sm:block">
                  {formatClock(dur)}
                </span>
              </div>
            </div>

            {/* Right: volume + play mode + playlist toggle */}
            <div className="flex min-w-0 flex-1 basis-0 items-center justify-end gap-0.5 sm:gap-1.5">
              <button
                type="button"
                onClick={() => setMuted((v) => !v)}
                title={muted ? t("activity.listen.unmute") : t("activity.listen.mute")}
                aria-label={muted ? t("activity.listen.unmute") : t("activity.listen.mute")}
                className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground"
              >
                {muted || volume === 0 ? (
                  <VolumeX className="h-4 w-4" />
                ) : (
                  <Volume2 className="h-4 w-4" />
                )}
              </button>
              <input
                data-stf-volume-slider
                type="range"
                min={0}
                max={100}
                step={1}
                value={muted ? 0 : Math.round(volume * 100)}
                onChange={(e) => {
                  const next = Number(e.target.value) / 100;
                  setVolume(next);
                  if (next > 0) setMuted(false);
                }}
                aria-label={t("activity.listen.volume")}
                style={{ accentColor: "var(--color-primary)" }}
                className="hidden h-1.5 w-16 cursor-pointer sm:block lg:w-24"
              />
              <button
                type="button"
                onClick={() => void cycleMode()}
                disabled={!canControl || pending}
                title={`${t("activity.listen.mode")}：${modeLabel}`}
                aria-label={`${t("activity.listen.mode")}：${modeLabel}`}
                className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
              >
                <ModeIcon className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setPlaylistOpen((v) => !v)}
                disabled={queue.length === 0}
                aria-pressed={showPlaylist}
                aria-label={t("activity.listen.playlistToggle")}
                title={t("activity.listen.playlistToggle")}
                className={cn(
                  "inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors disabled:cursor-default disabled:opacity-40",
                  showPlaylist
                    ? "bg-primary/15 text-primary"
                    : "text-muted-foreground hover:bg-white/[0.06] hover:text-foreground",
                )}
              >
                <ListMusic className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
