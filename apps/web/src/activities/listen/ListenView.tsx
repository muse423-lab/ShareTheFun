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

/**
 * "Listen together" stage activity: the main body is a centered, scrolling
 * synced lyric area and a fixed ~80px bottom control bar (song title on the
 * left, prev/play/next + progress in the middle, volume and play mode on the
 * right), with the playlist embedded above the bar. Songs and .lrc lyrics are
 * added from the right-side file panel; leaving this activity ends playback.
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
  const activeLineRef = useRef<HTMLParagraphElement | null>(null);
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

  const shownError = engine.error ?? error;
  const percent = dur > 0 ? Math.min(100, (pos / dur) * 100) : 0;
  const modeLabel = t(modeLabelKey(mode));
  const ModeIcon = mode === "one" ? Repeat1 : mode === "shuffle" ? Shuffle : Repeat;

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
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-gradient-to-br from-white/[0.03] to-transparent">
          {/* Main body: centered, scrolling synced lyrics */}
          <div
            ref={lyricsBoxRef}
            data-stf-lyrics
            aria-label={t("activity.listen.lyrics")}
            className="lyrics-fade relative min-h-0 flex-1 overflow-y-auto px-4 sm:px-6"
          >
            {lyricsStatus === "loading" ? (
              <div className="flex h-full items-center justify-center text-muted-foreground">
                <Loader2 className="h-5 w-5 animate-spin" />
              </div>
            ) : lyrics.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-1.5 px-2 text-center">
                <Music2 className="h-7 w-7 text-muted-foreground/40" />
                <p className="text-sm font-medium text-muted-foreground">
                  {t("activity.listen.noLyrics")}
                </p>
                <p className="max-w-xs text-[11px] leading-relaxed text-muted-foreground/70">
                  {t("activity.listen.noLyricsHint")}
                </p>
              </div>
            ) : (
              <div className="flex min-h-full flex-col justify-center gap-4 py-10 text-center">
                {lyrics.map((line, idx) => {
                  const active = idx === activeLyricIndex;
                  return (
                    <p
                      key={`${line.time}-${idx}`}
                      ref={active ? activeLineRef : undefined}
                      data-stf-lyric-line={idx}
                      data-active={active ? "true" : undefined}
                      className={cn(
                        "origin-center text-center text-base leading-relaxed transition-all duration-300 sm:text-lg",
                        active
                          ? "scale-[1.04] font-bold text-primary drop-shadow-[0_0_12px_rgba(110,168,255,0.35)]"
                          : "text-muted-foreground/45",
                      )}
                    >
                      {line.text}
                    </p>
                  );
                })}
              </div>
            )}
          </div>

          {engine.needsGesture && (
            <div className="pointer-events-none absolute inset-x-0 top-3 z-10 flex justify-center">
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

          {/* Embedded playlist */}
          {queue.length > 0 && (
            <section
              data-stf-playlist
              className="relative flex max-h-[28%] shrink-0 flex-col border-t border-white/8 bg-night/25 px-4 py-2.5 sm:px-6"
            >
              <div className="mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col">
                <div className="flex shrink-0 items-center justify-between gap-2">
                  <h4 className="flex items-center gap-2 text-xs font-semibold text-foreground">
                    <ListMusic className="h-3.5 w-3.5 text-primary" />
                    {t("activity.listen.queueTitle")}
                    <span className="tabular rounded-md bg-white/[0.06] px-1.5 text-[10px] text-muted-foreground">
                      {queue.length}
                    </span>
                  </h4>
                  <span className="hidden items-center gap-1.5 text-[10px] text-muted-foreground/70 sm:inline-flex">
                    <Clock className="h-3 w-3" />
                    {clockSynced
                      ? t("activity.clock", { offset: Math.round(clockOffset) })
                      : t("activity.clock.unsynced")}
                  </span>
                </div>
                <ul className="mt-1.5 min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-1">
                  {queue.map((track, idx) => (
                    <li
                      key={track.id}
                      className={cn(
                        "flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs transition-colors",
                        idx === currentIndex
                          ? "bg-primary/10 text-foreground"
                          : "hover:bg-white/[0.04]",
                      )}
                    >
                      <button
                        type="button"
                        disabled={!canControl || pending}
                        onClick={() => void send("play", { index: idx })}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left disabled:cursor-default"
                      >
                        <span
                          className={cn(
                            "tabular w-5 shrink-0 text-center font-mono text-[10px]",
                            idx === currentIndex ? "text-primary" : "text-muted-foreground",
                          )}
                        >
                          {idx === currentIndex && isPlaying ? "♪" : idx + 1}
                        </span>
                        <span className="truncate font-medium">
                          {track.title}
                          {track.artist && (
                            <span className="ml-1.5 text-[11px] text-muted-foreground">
                              {track.artist}
                            </span>
                          )}
                        </span>
                      </button>
                      {track.duration ? (
                        <span className="tabular font-mono text-[10px] text-muted-foreground">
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
                          className="cursor-pointer rounded-md p-1 text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-destructive disabled:opacity-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            </section>
          )}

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
            className="relative flex h-20 shrink-0 items-center gap-2 border-t border-white/8 bg-night/50 px-3 sm:gap-4 sm:px-6"
          >
            {/* Left: song title (14px) + artist */}
            <div className="min-w-0 flex-1">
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
            <div className="flex min-w-0 flex-[1.8] flex-col items-center justify-center gap-1">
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
              <div className="flex w-full max-w-[520px] items-center gap-2">
                <span className="tabular w-9 shrink-0 text-right font-mono text-[10px] text-muted-foreground">
                  {formatClock(pos)}
                </span>
                {canControl ? (
                  <SeekSlider
                    duration={Math.max(dur, 1)}
                    position={pos}
                    disabled={pending || dur <= 0}
                    onCommit={(v) => void send("seek", { position: v })}
                    className="min-w-0"
                  />
                ) : (
                  <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-white/10">
                    <div
                      className="h-full rounded-full bg-primary"
                      style={{ width: dur > 0 ? `${percent}%` : isPlaying ? "100%" : "0%" }}
                    />
                  </div>
                )}
                <span className="tabular w-9 shrink-0 font-mono text-[10px] text-muted-foreground">
                  {formatClock(dur)}
                </span>
              </div>
            </div>

            {/* Right: volume + play mode */}
            <div className="flex shrink-0 items-center justify-end gap-1 sm:gap-2">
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
                className="h-1.5 w-14 cursor-pointer accent-[#6ea8ff] sm:w-24"
              />
              <button
                type="button"
                onClick={() => void cycleMode()}
                disabled={!canControl || pending}
                title={`${t("activity.listen.mode")}：${modeLabel}`}
                aria-label={`${t("activity.listen.mode")}：${modeLabel}`}
                className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
              >
                <ModeIcon className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
