import { useEffect, useMemo, useRef, useState } from "react";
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
  Trash2,
  Volume2,
  VolumeX,
} from "lucide-react";

import { SeekSlider } from "@/components/room/SeekSlider";
import { Button } from "@/components/ui/button";
import { useMediaEngine } from "@/hooks/useMediaEngine";
import { useRoomFiles } from "@/hooks/useRoomFiles";
import { useServerNowTicker } from "@/hooks/useServerNow";
import { t, type MessageKey } from "@/i18n";
import type { ListenPlayMode, ListenState } from "@/lib/activity-types";
import {
  fetchLyricText,
  findActiveLyricIndex,
  findLyricFile,
  parseLrc,
  type LyricLine,
} from "@/lib/lrc";
import { detectMediaFormat } from "@/lib/media-source";
import { formatClock, playbackPosition } from "@/lib/sync-engine";
import { cn } from "@/lib/utils";
import type { ActivityViewProps } from "@/activities/types";

const MODE_ORDER: ListenPlayMode[] = ["list", "one", "shuffle"];

function modeLabelKey(mode: ListenPlayMode): MessageKey {
  if (mode === "one") return "activity.listen.mode.one";
  if (mode === "shuffle") return "activity.listen.mode.shuffle";
  return "activity.listen.mode.list";
}

const COVERS = [
  "from-[#3b6fe0] via-[#5b8cff] to-[#9be7ff]",
  "from-[#7b6cf6] via-[#a78bfa] to-[#ff9ed2]",
  "from-[#1e88e5] via-[#4cc9f0] to-[#7ce8d5]",
  "from-[#5b8cff] via-[#7dd3fc] to-[#c4b5fd]",
  "from-[#6d5efc] via-[#9b7bff] to-[#6ea8ff]",
  "from-[#ff9ed2] via-[#c4b5fd] to-[#7dd3fc]",
];

function coverGradient(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return COVERS[hash % COVERS.length];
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

  const { items: libraryFiles } = useRoomFiles(roomCode);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [volume, setVolume] = useState(0.8);
  const [muted, setMuted] = useState(false);
  const [playlistOpen, setPlaylistOpen] = useState(false);

  // ---- Lyrics: find a matching .lrc in the 一起听 file library ----
  const lyricFile = useMemo(
    () => (current ? findLyricFile(libraryFiles, current.title, current.url) : null),
    [libraryFiles, current],
  );
  const lyricUrl = lyricFile?.url ?? "";
  const lyricKey = lyricFile?.id ?? "";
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
  }, [trackId, lyricUrl, lyricKey]);

  const activeLyricIndex = useMemo(
    () => findActiveLyricIndex(lyrics, pos),
    [lyrics, pos],
  );
  const lyricsBoxRef = useRef<HTMLDivElement | null>(null);
  const activeLineRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const box = lyricsBoxRef.current;
    const line = activeLineRef.current;
    if (!box || !line || typeof box.scrollTo !== "function") return;
    const top = Math.max(0, line.offsetTop - box.clientHeight / 2 + line.clientHeight / 2);
    box.scrollTo({ top, behavior: "smooth" });
  }, [activeLyricIndex, lyricKey, trackId]);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const activeUrl = current?.url ?? "";
  const format = activeUrl ? detectMediaFormat(activeUrl, { live: false }) : "native";

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.volume = volume;
    el.muted = muted;
  }, [volume, muted]);

  const engine = useMediaEngine<HTMLAudioElement>({
    mediaRef: audioRef,
    url: activeUrl,
    format,
    live: false,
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
    const target = Math.max(0, dur > 0 ? Math.min(dur, time) : time);
    void send("seek", { position: target });
  }

  const shownError = engine.error ?? error;
  const percent = dur > 0 ? Math.min(100, (pos / dur) * 100) : 0;
  const showPlaylist = playlistOpen && queue.length > 0;
  const modeLabel = t(modeLabelKey(mode));
  const ModeIcon = mode === "one" ? Repeat1 : mode === "shuffle" ? Shuffle : Repeat;
  const initial = (current?.title || "♪").trim().slice(0, 1).toUpperCase();
  const currentGradient = coverGradient((current?.title ?? "") + (current?.url ?? ""));

  return (
    <div className="relative flex h-full min-h-0 flex-col overflow-hidden">
      <audio ref={audioRef} preload="auto" />

      {!current ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4 py-12 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-white/8 bg-white/[0.04] text-primary">
            <Music2 className="h-6 w-6" />
          </span>
          <p className="text-sm font-semibold text-foreground">
            {canControl ? t("activity.audio.empty") : t("activity.audio.waiting")}
          </p>
          <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
            {t("activity.listen.emptyDesc")}
          </p>
          {shownError && (
            <p role="alert" className="text-xs font-medium text-[#ffc3d2]">
              {shownError}
            </p>
          )}
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-[linear-gradient(160deg,#11294d_0%,#0d2040_46%,#091831_100%)]">
          <div
            className={cn(
              "listen-stage-grid",
              !showPlaylist && "listen-no-playlist",
            )}
          >
            {/* Left: large rotating vinyl disc with tonearm */}
            <div className="relative hidden min-h-0 items-center justify-center p-4 xl:flex">
              <div
                aria-hidden
                className="pointer-events-none absolute left-1/2 top-1/2 h-64 w-64 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary/20 blur-3xl"
              />
              <div
                data-stf-vinyl
                data-playing={isPlaying ? "true" : "false"}
                className={cn(
                  "animate-vinyl-spin relative flex aspect-square w-[78%] max-w-[320px] items-center justify-center rounded-full border border-white/10 bg-[radial-gradient(circle_at_30%_24%,rgba(255,255,255,0.18),transparent_34%),repeating-radial-gradient(circle_at_center,#070c1a_0px,#070c1a_2px,#111b38_3px,#070c1a_4px)] shadow-float",
                  !isPlaying && "vinyl-paused",
                )}
              >
                <div
                  aria-hidden
                  className="absolute inset-0 rounded-full bg-[conic-gradient(from_140deg,transparent_0deg,rgba(155,231,255,0.16)_55deg,transparent_120deg,rgba(196,181,253,0.14)_230deg,transparent_300deg)]"
                />
                <div
                  className={cn(
                    "relative flex aspect-square h-[47%] w-[47%] items-center justify-center overflow-hidden rounded-full border border-white/30 bg-gradient-to-br text-2xl font-black text-[#081226] shadow-glow",
                    currentGradient,
                  )}
                >
                  {initial}
                </div>
              </div>
              {/* Tonearm */}
              <svg
                aria-hidden
                viewBox="0 0 120 150"
                className="pointer-events-none absolute right-[6%] top-[4%] h-[58%] w-[58%] drop-shadow-[0_6px_14px_rgba(0,0,0,0.45)]"
              >
                <circle cx="92" cy="18" r="11" fill="#dbe9ff" />
                <circle cx="92" cy="18" r="4" fill="#6ea8ff" />
                <path
                  d="M92 28 L72 86 Q68 98 56 106"
                  stroke="#dbe9ff"
                  strokeWidth="6"
                  fill="none"
                  strokeLinecap="round"
                />
                <rect
                  x="40"
                  y="100"
                  width="26"
                  height="13"
                  rx="4"
                  transform="rotate(-32 40 100)"
                  fill="#eef4ff"
                />
                <rect
                  x="48"
                  y="110"
                  width="7"
                  height="12"
                  rx="2"
                  transform="rotate(-32 48 110)"
                  fill="#9be7ff"
                />
              </svg>
            </div>

            {/* Middle: track heading + scrolling synced lyrics */}
            <div className="relative flex min-h-0 flex-col px-4 pb-3 pt-4 sm:px-6 sm:pt-5">
              <div className="shrink-0">
                <p className="truncate text-xl font-bold tracking-tight text-white">
                  {current.title}
                </p>
                <p className="mt-1 truncate text-xs text-white/50">
                  {current.artist || "—"}
                </p>
              </div>

              <div
                ref={lyricsBoxRef}
                data-stf-lyrics
                aria-label={t("activity.listen.lyrics")}
                className="lyrics-fade relative mt-2 min-h-0 flex-1 overflow-y-auto pr-1"
              >
                {lyricsStatus === "loading" ? (
                  <div className="flex h-full items-center justify-center text-white/50">
                    <Loader2 className="h-5 w-5 animate-spin" />
                  </div>
                ) : lyrics.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center gap-1.5 px-2 text-center">
                    <Music2 className="h-6 w-6 text-white/25" />
                    <p className="text-sm font-medium text-white/55">
                      {t("activity.listen.noLyrics")}
                    </p>
                    <p className="max-w-xs text-[11px] leading-relaxed text-white/35">
                      {t("activity.listen.noLyricsHint")}
                    </p>
                  </div>
                ) : (
                  <div className="flex min-h-full flex-col justify-center gap-1 py-6 text-left">
                    {lyrics.map((line, idx) => {
                      const active = idx === activeLyricIndex;
                      return (
                        <button
                          key={`${line.time}-${idx}`}
                          ref={active ? activeLineRef : undefined}
                          type="button"
                          disabled={!canControl}
                          onClick={() => handleLyricSeek(line.time)}
                          data-stf-lyric-line={idx}
                          data-time={line.time}
                          data-active={active ? "true" : undefined}
                          title={canControl ? t("activity.listen.seekLine") : undefined}
                          className={cn(
                            "flex w-full origin-left cursor-pointer items-baseline gap-3 rounded-lg px-2 py-1.5 text-left transition-all duration-300 disabled:cursor-default",
                            active
                              ? "scale-[1.02] font-bold text-primary drop-shadow-[0_0_12px_rgba(110,168,255,0.35)]"
                              : "text-white/35 hover:bg-white/[0.04] hover:text-white/60",
                          )}
                        >
                          <span
                            className={cn(
                              "tabular w-11 shrink-0 font-mono text-[11px] font-normal",
                              active ? "text-primary/75" : "text-white/25",
                            )}
                          >
                            {formatClock(line.time)}
                          </span>
                          <span className="min-w-0 flex-1 text-base leading-relaxed sm:text-[17px]">
                            {line.text}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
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

            {/* Right (desktop): playlist panel, shown after clicking the queue toggle */}
            {showPlaylist && (
              <aside
                data-stf-playlist
                className="flex min-h-0 max-h-[190px] flex-col overflow-hidden border-t border-white/8 bg-night/40 xl:max-h-none xl:border-l xl:border-t-0"
              >
                <div className="flex shrink-0 items-center justify-between gap-2 px-3 py-3 sm:px-4">
                  <h4 className="flex min-w-0 items-center gap-1.5 text-sm font-bold text-white">
                    <ListMusic className="h-4 w-4 shrink-0 text-primary" />
                    <span className="truncate">{t("activity.listen.queueTitle")}</span>
                    <span className="tabular shrink-0 text-xs font-medium text-white/45">
                      {queue.length}
                    </span>
                  </h4>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span className="hidden items-center gap-1 text-[10px] text-white/35 2xl:inline-flex">
                      <Clock className="h-3 w-3" />
                      {clockSynced
                        ? t("activity.clock", { offset: Math.round(clockOffset) })
                        : t("activity.clock.unsynced")}
                    </span>
                    {canControl && (
                      <button
                        type="button"
                        onClick={() => void send("queue.clear")}
                        disabled={pending}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-white/50 transition-colors hover:bg-white/[0.08] hover:text-white disabled:cursor-default disabled:opacity-50"
                      >
                        <Trash2 className="h-3 w-3" />
                        {t("activity.listen.clear")}
                      </button>
                    )}
                  </div>
                </div>
                <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-2">
                  {queue.map((track, idx) => {
                    const active = idx === currentIndex;
                    return (
                      <li
                        key={track.id}
                        className={cn(
                          "group flex items-center gap-1.5 rounded-lg px-1.5 py-1.5 transition-colors",
                          active ? "bg-white/[0.08]" : "hover:bg-white/[0.04]",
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
                              "relative flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-gradient-to-br text-sm font-black text-[#081226]",
                              coverGradient(track.title + track.url),
                            )}
                          >
                            {(track.title || "♪").trim().slice(0, 1).toUpperCase()}
                            {active && isPlaying && (
                              <span className="absolute bottom-1 right-1 h-1.5 w-1.5 rounded-full bg-night/80" />
                            )}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span
                              className={cn(
                                "block truncate text-xs font-medium",
                                active ? "text-primary" : "text-white/85",
                              )}
                            >
                              {track.title}
                            </span>
                            <span className="mt-0.5 block truncate text-[10px] text-white/40">
                              {track.artist || "—"}
                            </span>
                          </span>
                        </button>
                        {track.duration ? (
                          <span className="tabular shrink-0 font-mono text-[10px] text-white/40">
                            {formatClock(track.duration)}
                          </span>
                        ) : null}
                        {canControl && (
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() => void send("queue.remove", { trackId: track.id })}
                            aria-label={t("activity.audio.remove")}
                            title={t("activity.audio.remove")}
                            className="cursor-pointer rounded-md p-1 text-white/40 transition-colors hover:bg-white/[0.08] hover:text-destructive disabled:opacity-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </aside>
            )}
          </div>

          {shownError && (
            <p
              role="alert"
              className="relative flex shrink-0 items-center justify-center gap-1.5 border-t border-white/8 px-4 py-2 text-xs font-medium text-[#ffc3d2]"
            >
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              {shownError}
            </p>
          )}

          {/* Fixed bottom playback bar (~80px) */}
          <div
            data-stf-listen-controls
            className="relative flex h-20 shrink-0 items-center gap-2 border-t border-white/8 bg-night/60 px-3 backdrop-blur-sm sm:gap-4 sm:px-6"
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
                  className="h-10 w-10 rounded-full shadow-glow"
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
                    onCommit={(v) => void send("seek", { position: v })}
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
                className="hidden h-1.5 w-16 cursor-pointer accent-[#6ea8ff] sm:block lg:w-24"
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
