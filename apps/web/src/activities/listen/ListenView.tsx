import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Clock,
  FolderOpen,
  ListMusic,
  Loader2,
  Music2,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Trash2,
} from "lucide-react";

import { FilePickerDialog } from "@/components/room/FilePickerDialog";
import { SeekSlider } from "@/components/room/SeekSlider";
import { Button } from "@/components/ui/button";
import { useMediaEngine } from "@/hooks/useMediaEngine";
import { useRoomFiles } from "@/hooks/useRoomFiles";
import { useServerNowTicker } from "@/hooks/useServerNow";
import { t } from "@/i18n";
import type { ListenState } from "@/lib/activity-types";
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

/**
 * "Listen together" stage activity in a NetEase Cloud Music style layout:
 * a rotating vinyl record with playback controls on the left and a scrolling
 * lyric area on the right, both living inside one seamless player card.
 * Songs and their .lrc lyrics are added from the right-side 管理 file panel;
 * leaving this activity ends playback.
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
  const now = useServerNowTicker(serverNow, 250);
  const pos = current ? playbackPosition(playback, now) : 0;
  const dur = current?.duration ?? 0;

  const { items: libraryFiles } = useRoomFiles(roomCode);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);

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

  const shownError = engine.error ?? error;
  const percent = dur > 0 ? Math.min(100, (pos / dur) * 100) : 0;

  return (
    <div className="relative flex h-full min-h-0 flex-col p-4 sm:p-5">
      <audio ref={audioRef} preload="auto" />

      {!current ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 py-12 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-white/8 bg-white/[0.04] text-primary">
            <Music2 className="h-6 w-6" />
          </span>
          <p className="text-sm font-semibold text-foreground">
            {canControl ? t("activity.audio.empty") : t("activity.audio.waiting")}
          </p>
          <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
            {t("activity.listen.emptyDesc")}
          </p>
          {canControl && (
            <Button
              variant="outline"
              className="mt-2"
              onClick={() => setPickerOpen(true)}
              disabled={pending}
            >
              <FolderOpen className="h-4 w-4" />
              {t("room.files.pickFromLibrary")}
            </Button>
          )}
          {shownError && (
            <p role="alert" className="text-xs font-medium text-[#ffc3d2]">
              {shownError}
            </p>
          )}
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-white/8 bg-gradient-to-br from-white/[0.07] to-white/[0.02] shadow-card">
          {/* Integrated NetEase-style player + playlist surface */}
          <div className="relative flex min-h-0 flex-1 flex-col">
            <div
              aria-hidden
              className="pointer-events-none absolute -left-16 top-1/2 h-64 w-64 -translate-y-1/2 rounded-full bg-primary/10 blur-3xl"
            />
            <div className="relative flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 pt-4 sm:px-6 sm:pt-5">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-primary">
                <span
                  className={cn(
                    "h-1.5 w-1.5 rounded-full bg-primary",
                    isPlaying && "animate-soft-pulse",
                  )}
                />
                {t("activity.audio.nowPlaying")}
              </span>
              {canControl && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 gap-1.5"
                  onClick={() => setPickerOpen(true)}
                  disabled={pending}
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  {t("room.files.switch")}
                </Button>
              )}
            </div>

            <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-4 py-4 sm:px-6">
              <div className="grid w-full max-w-4xl items-center justify-center gap-5 sm:gap-7 lg:grid-cols-[minmax(0,280px)_minmax(0,440px)]">
              {/* Left: rotating vinyl disc, track info, timeline and controls */}
              <div className="flex flex-col items-center gap-3.5">
                <div className="relative flex h-44 w-44 items-center justify-center sm:h-52 sm:w-52">
                  <div
                    aria-hidden
                    className="absolute inset-5 rounded-full bg-primary/25 blur-2xl"
                  />
                  <div
                    data-stf-vinyl
                    data-playing={isPlaying ? "true" : "false"}
                    className={cn(
                      "animate-vinyl-spin relative flex h-full w-full items-center justify-center rounded-full border border-white/10 bg-[radial-gradient(circle_at_30%_24%,rgba(255,255,255,0.2),transparent_34%),repeating-radial-gradient(circle_at_center,#080d1c_0px,#080d1c_2px,#121d40_3px,#080d1c_4px)] shadow-float",
                      !isPlaying && "vinyl-paused",
                    )}
                  >
                    <div
                      aria-hidden
                      className="absolute inset-0 rounded-full bg-[conic-gradient(from_140deg,transparent_0deg,rgba(155,231,255,0.18)_55deg,transparent_120deg,rgba(196,181,253,0.16)_230deg,transparent_300deg)]"
                    />
                    <div className="relative flex h-[46%] w-[46%] items-center justify-center rounded-full border border-white/30 bg-gradient-to-br from-primary via-[#9be7ff] to-sakura text-[#081226] shadow-glow">
                      <Music2 className="h-7 w-7" />
                      <span
                        aria-hidden
                        className="absolute h-2 w-2 rounded-full bg-night ring-2 ring-white/40"
                      />
                    </div>
                  </div>
                </div>

                <div className="w-full min-w-0 text-center">
                  <p
                    data-stf-listen-title
                    className="truncate text-lg font-bold text-foreground"
                    title={current.title}
                  >
                    {current.title}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {current.artist || "—"}
                  </p>
                </div>

                <div className="w-full">
                  <div className="flex items-center gap-3">
                    {canControl ? (
                      <SeekSlider
                        duration={Math.max(dur, 1)}
                        position={pos}
                        disabled={pending || dur <= 0}
                        onCommit={(v) => void send("seek", { position: v })}
                      />
                    ) : (
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
                        <div
                          className="h-full rounded-full bg-primary"
                          style={{
                            width: dur > 0 ? `${percent}%` : isPlaying ? "100%" : "0%",
                          }}
                        />
                      </div>
                    )}
                    <span className="tabular shrink-0 font-mono text-[11px] text-muted-foreground">
                      {formatClock(pos)}
                      {dur > 0 ? ` / ${formatClock(dur)}` : ""}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-center gap-2">
                  {canControl ? (
                    <>
                      <Button
                        variant="outline"
                        size="icon"
                        className="h-10 w-10 rounded-full"
                        onClick={() => void send("prev")}
                        disabled={pending}
                        title={t("activity.control.prev")}
                        aria-label={t("activity.control.prev")}
                      >
                        <SkipBack className="h-4 w-4" />
                      </Button>
                      <Button
                        size="icon"
                        className="h-12 w-12 rounded-full shadow-glow"
                        onClick={() => void send(isPlaying ? "pause" : "play")}
                        disabled={pending}
                        title={
                          isPlaying ? t("activity.control.pause") : t("activity.control.play")
                        }
                        aria-label={
                          isPlaying ? t("activity.control.pause") : t("activity.control.play")
                        }
                      >
                        {isPlaying ? (
                          <Pause className="h-5 w-5" />
                        ) : (
                          <Play className="h-5 w-5 translate-x-[1px]" />
                        )}
                      </Button>
                      <Button
                        variant="outline"
                        size="icon"
                        className="h-10 w-10 rounded-full"
                        onClick={() => void send("next")}
                        disabled={pending || currentIndex >= queue.length - 1}
                        title={t("activity.control.next")}
                        aria-label={t("activity.control.next")}
                      >
                        <SkipForward className="h-4 w-4" />
                      </Button>
                    </>
                  ) : (
                    <span className="text-xs text-muted-foreground">
                      {t("activity.controlHint")}
                    </span>
                  )}
                  {engine.needsGesture && (
                    <Button size="sm" variant="secondary" onClick={engine.activate}>
                      <Play className="h-3.5 w-3.5" />
                      {t("media.activate.audio")}
                    </Button>
                  )}
                </div>
              </div>

              {/* Right: borderless lyric lines fading into the same card surface */}
              <div
                ref={lyricsBoxRef}
                data-stf-lyrics
                aria-label={t("activity.listen.lyrics")}
                className="lyrics-fade relative h-[240px] min-w-0 overflow-y-auto px-1 sm:h-[260px] sm:px-2"
              >
                {lyricsStatus === "loading" ? (
                  <div className="flex h-full items-center justify-center text-muted-foreground">
                    <Loader2 className="h-5 w-5 animate-spin" />
                  </div>
                ) : lyrics.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center gap-1.5 px-2 text-center">
                    <Music2 className="h-6 w-6 text-muted-foreground/40" />
                    <p className="text-sm font-medium text-muted-foreground">
                      {t("activity.listen.noLyrics")}
                    </p>
                    <p className="max-w-xs text-[11px] leading-relaxed text-muted-foreground/70">
                      {t("activity.listen.noLyricsHint")}
                    </p>
                  </div>
                ) : (
                  <div className="flex min-h-full flex-col justify-center gap-3 py-6">
                    {lyrics.map((line, idx) => {
                      const active = idx === activeLyricIndex;
                      return (
                        <p
                          key={`${line.time}-${idx}`}
                          ref={active ? activeLineRef : undefined}
                          data-stf-lyric-line={idx}
                          data-active={active ? "true" : undefined}
                          className={cn(
                            "origin-center text-center text-sm leading-relaxed transition-all duration-300",
                            active
                              ? "scale-[1.04] font-bold text-primary drop-shadow-[0_0_12px_rgba(110,168,255,0.35)]"
                              : "text-muted-foreground/55",
                          )}
                        >
                          {line.text}
                        </p>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>

            {queue.length > 0 && (
              <section
                data-stf-playlist
                className="relative flex max-h-[38%] shrink-0 flex-col border-t border-white/8 bg-night/25 px-4 py-3 sm:px-6"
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
                  </div>
                  <ul className="mt-2 min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-1">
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
                className="relative flex shrink-0 items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-[#ffc3d2]"
              >
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                {shownError}
              </p>
            )}

            <div className="relative flex shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-1 border-t border-white/8 px-4 py-2.5 text-center text-[11px] text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <Clock className="h-3 w-3" />
                {clockSynced
                  ? t("activity.clock", { offset: Math.round(clockOffset) })
                  : t("activity.clock.unsynced")}
              </span>
              <span>· {t("activity.listen.hint")}</span>
              <span className="lg:hidden">· {t("common.desktopRecommended")}</span>
            </div>
          </div>
        </div>
      )}

      <FilePickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        roomCode={roomCode}
        filter="audio"
        pending={pending}
        onPick={(file) =>
          send("playNow", {
            title: file.name,
            url: file.url,
            duration: file.duration || 0,
          })
        }
      />
    </div>
  );
}
