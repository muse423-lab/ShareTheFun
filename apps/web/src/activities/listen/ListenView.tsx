import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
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
import { useMediaSourceUrl } from "@/hooks/useMediaSourceUrl";
import { useRoomFiles } from "@/hooks/useRoomFiles";
import { useServerNowTicker } from "@/hooks/useServerNow";
import { t, type MessageKey } from "@/i18n";
import { api } from "@/lib/api";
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

const LISTEN_PARTICLES: {
  left: string;
  top: string;
  size: number;
  color: string;
  blur: number;
  delay: string;
  duration: string;
  dx: string;
  dy: string;
  opacity: number;
}[] = [
  { left: "6%", top: "18%", size: 4, color: "#6ea8ff", blur: 0.4, delay: "0s", duration: "9s", dx: "12px", dy: "-26px", opacity: 0.7 },
  { left: "13%", top: "62%", size: 3, color: "#00d4ff", blur: 0.2, delay: "1.4s", duration: "11s", dx: "-10px", dy: "-22px", opacity: 0.65 },
  { left: "21%", top: "30%", size: 5, color: "#ff70d8", blur: 1.2, delay: "2.2s", duration: "13s", dx: "8px", dy: "-32px", opacity: 0.45 },
  { left: "29%", top: "76%", size: 3, color: "#9be7ff", blur: 0.4, delay: "0.8s", duration: "10s", dx: "14px", dy: "-20px", opacity: 0.6 },
  { left: "36%", top: "12%", size: 2, color: "#ffffff", blur: 0, delay: "3.1s", duration: "8s", dx: "-6px", dy: "-18px", opacity: 0.55 },
  { left: "42%", top: "46%", size: 4, color: "#c4b5fd", blur: 1, delay: "1.9s", duration: "12s", dx: "10px", dy: "-28px", opacity: 0.42 },
  { left: "49%", top: "70%", size: 2, color: "#00d4ff", blur: 0.2, delay: "4.2s", duration: "9s", dx: "-8px", dy: "-24px", opacity: 0.55 },
  { left: "56%", top: "20%", size: 5, color: "#ff70d8", blur: 1.4, delay: "0.5s", duration: "14s", dx: "12px", dy: "-30px", opacity: 0.4 },
  { left: "63%", top: "58%", size: 3, color: "#9be7ff", blur: 0.5, delay: "2.8s", duration: "11s", dx: "-12px", dy: "-22px", opacity: 0.55 },
  { left: "70%", top: "14%", size: 4, color: "#6ea8ff", blur: 0.8, delay: "3.7s", duration: "10s", dx: "8px", dy: "-26px", opacity: 0.5 },
  { left: "77%", top: "66%", size: 2, color: "#ffffff", blur: 0, delay: "1.1s", duration: "8s", dx: "10px", dy: "-18px", opacity: 0.5 },
  { left: "84%", top: "32%", size: 5, color: "#ff9ed2", blur: 1.6, delay: "2.4s", duration: "15s", dx: "-10px", dy: "-34px", opacity: 0.38 },
  { left: "91%", top: "74%", size: 3, color: "#00d4ff", blur: 0.4, delay: "0.3s", duration: "12s", dx: "8px", dy: "-24px", opacity: 0.6 },
  { left: "95%", top: "22%", size: 3, color: "#9be7ff", blur: 0.6, delay: "3.4s", duration: "10s", dx: "-10px", dy: "-20px", opacity: 0.5 },
  { left: "17%", top: "86%", size: 4, color: "#ff70d8", blur: 1.2, delay: "4.6s", duration: "13s", dx: "8px", dy: "-28px", opacity: 0.4 },
  { left: "58%", top: "88%", size: 2, color: "#9be7ff", blur: 0.2, delay: "2.0s", duration: "9s", dx: "-6px", dy: "-20px", opacity: 0.55 },
];

/** Builds a closed, organically wavy ring path (not a perfect circle). */
function wavyRingPath(radius: number, seed: number, samples = 120): string {
  const cx = 200;
  const cy = 200;
  const harmonics = [
    { k: 3, amp: 0.055, phase: seed * 1.7 },
    { k: 5, amp: 0.032, phase: seed * 0.9 + 1.3 },
    { k: 7, amp: 0.018, phase: seed * 2.3 + 2.1 },
    { k: 11, amp: 0.01, phase: seed * 0.4 + 0.7 },
  ];
  const pts = Array.from({ length: samples }, (_, i) => {
    const theta = (i / samples) * Math.PI * 2;
    const wobble = harmonics.reduce(
      (sum, h) => sum + Math.sin(theta * h.k + h.phase) * h.amp,
      0,
    );
    const r = radius * (1 + wobble);
    return [cx + Math.cos(theta) * r, cy + Math.sin(theta) * r] as const;
  });
  const at = (i: number) => pts[((i % samples) + samples) % samples];
  let d = `M ${at(0)[0].toFixed(1)} ${at(0)[1].toFixed(1)}`;
  for (let i = 0; i < samples; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }
  return `${d} Z`;
}

const SOUND_WAVES = [
  { radius: 168, seed: 1.1, width: 1.6, gradient: "listen-wave-grad-cyan", className: "listen-wave-drift-1", duration: "19s", delay: "-2s" },
  { radius: 186, seed: 2.7, width: 1.4, gradient: "listen-wave-grad-pink", className: "listen-wave-drift-2", duration: "27s", delay: "-9s" },
  { radius: 207, seed: 4.3, width: 1.2, gradient: "listen-wave-grad-ice", className: "listen-wave-drift-3", duration: "23s", delay: "-5s" },
  { radius: 224, seed: 5.9, width: 1, gradient: "listen-wave-grad-violet", className: "listen-wave-drift-4", duration: "33s", delay: "-14s" },
] as const;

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

  const { items: libraryFiles } = useRoomFiles(roomCode);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [volume, setVolume] = useState(0.3);
  const [muted, setMuted] = useState(false);
  const [playlistOpen, setPlaylistOpen] = useState(false);

  // ---- Lyrics: find a matching .lrc in the 一起听 file library ----
  const lyricFile = useMemo(
    () => (current ? findLyricFile(libraryFiles, current.title, current.url) : null),
    [libraryFiles, current],
  );
  const neteaseId =
    current?.source === "netease" && current.neteaseId && current.neteaseId > 0
      ? current.neteaseId
      : 0;
  const lyricUrl = lyricFile?.url ?? "";
  const lyricKey = lyricFile?.id ?? (neteaseId ? `netease:${neteaseId}` : "");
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
    if (neteaseId > 0) {
      setLyricsStatus("loading");
      api.netease
        .lyric(neteaseId)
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
  }, [trackId, lyricUrl, lyricKey, neteaseId]);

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

  const activeUrl = current?.url ?? "";
  const format = activeUrl ? detectMediaFormat(activeUrl, { live: false }) : "native";
  const { mediaUrl, error: resolveError } = useMediaSourceUrl({
    url: activeUrl,
    direct: Boolean(current?.direct),
    source: current?.source,
    bvid: current?.bvid,
    cid: current?.cid,
    neteaseId: current?.neteaseId,
    roomCode,
  });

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
    const target = Math.max(0, dur > 0 ? Math.min(dur, time) : time);
    void send("seek", { position: target });
  }

  const shownError = engine.error ?? error ?? resolveError;
  const percent = dur > 0 ? Math.min(100, (pos / dur) * 100) : 0;
  const showPlaylist = playlistOpen && queue.length > 0;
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
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-[#04070f]">
          {/* Dark studio backdrop with neon glow, mist, bokeh particles and depth of field */}
          <div aria-hidden className="pointer-events-none absolute inset-0 z-0 overflow-hidden">
            <div className="absolute inset-0 bg-[radial-gradient(120%_95%_at_14%_16%,#0d2650_0%,#09162f_38%,#040711_78%)]" />
            {current.cover && (
              <img
                src={current.cover}
                alt=""
                aria-hidden
                draggable={false}
                referrerPolicy="no-referrer"
                className="absolute -left-[10%] top-1/2 h-[125%] w-[52%] max-w-[540px] -translate-y-1/2 scale-125 object-cover opacity-[0.14] blur-[100px] saturate-150"
              />
            )}
            <div className="listen-mist absolute -left-28 top-[4%] h-[62%] w-[54%] rounded-full bg-[radial-gradient(circle,rgba(0,212,255,0.30),transparent_68%)] blur-3xl" />
            <div className="listen-mist listen-mist-2 absolute -right-24 -top-16 h-[72%] w-[58%] rounded-full bg-[radial-gradient(circle,rgba(255,79,216,0.28),transparent_68%)] blur-3xl" />
            <div
              className="listen-mist absolute -bottom-32 left-[20%] h-[62%] w-[58%] rounded-full bg-[radial-gradient(circle,rgba(155,231,255,0.20),transparent_70%)] blur-3xl"
              style={{ animationDelay: "-6s" }}
            />
            {/* Studio floor light pool + vignette for depth of field */}
            <div className="absolute bottom-[12%] left-[18%] h-16 w-[38%] -translate-x-1/2 rounded-[100%] bg-[#4f88ea]/20 blur-3xl" />
            <div className="absolute bottom-[11%] right-[10%] h-14 w-[32%] rounded-[100%] bg-[#ff4fd8]/12 blur-3xl" />
            <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_38%,rgba(2,4,12,0.58)_100%)]" />
            <div className="absolute inset-x-0 bottom-0 h-36 bg-[linear-gradient(180deg,transparent,rgba(3,6,14,0.75))]" />
            {LISTEN_PARTICLES.map((p, i) => (
              <span
                key={i}
                className="listen-particle absolute rounded-full"
                style={
                  {
                    left: p.left,
                    top: p.top,
                    width: p.size,
                    height: p.size,
                    backgroundColor: p.color,
                    boxShadow: `0 0 ${p.size * 3}px ${p.color}`,
                    filter: p.blur > 0 ? `blur(${p.blur}px)` : undefined,
                    "--p-delay": p.delay,
                    "--p-duration": p.duration,
                    "--p-dx": p.dx,
                    "--p-dy": p.dy,
                    "--p-opacity": p.opacity,
                  } as unknown as CSSProperties
                }
              />
            ))}
          </div>

          <div
            className={cn(
              "listen-stage-grid relative z-10",
              !showPlaylist && "listen-no-playlist",
            )}
          >
            <div className="listen-pair relative flex min-h-0 min-w-0">
            {/* Left: rotating vinyl disc, concentric sound waves and neon aura */}
            <div className="relative hidden min-h-0 w-[360px] shrink-0 items-center justify-center p-5 xl:flex">
              {/* Neon blue/magenta blooms */}
              <div
                aria-hidden
                className="pointer-events-none absolute left-[18%] top-[42%] h-56 w-56 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#00d4ff]/22 blur-3xl"
              />
              <div
                aria-hidden
                className="pointer-events-none absolute left-[82%] top-[58%] h-48 w-48 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#ff4fd8]/20 blur-3xl"
              />
              <div
                aria-hidden
                className={cn(
                  "pointer-events-none absolute left-1/2 top-1/2 aspect-square w-[102.5%] max-w-[500px] -translate-x-1/2 -translate-y-1/2",
                  !isPlaying && "listen-rings-paused",
                )}
              >
                {/* Organic, irregular sound wave rings */}
                <svg
                  aria-hidden
                  viewBox="0 0 400 400"
                  className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
                >
                  <defs>
                    <linearGradient id="listen-wave-grad-cyan" x1="0" y1="0" x2="1" y2="1">
                      <stop offset="0%" stopColor="#66e0ff" stopOpacity="0.85" />
                      <stop offset="55%" stopColor="#6ea8ff" stopOpacity="0.35" />
                      <stop offset="100%" stopColor="#ff6bd6" stopOpacity="0.7" />
                    </linearGradient>
                    <linearGradient id="listen-wave-grad-pink" x1="1" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#ff6bd6" stopOpacity="0.75" />
                      <stop offset="50%" stopColor="#ff9ed2" stopOpacity="0.3" />
                      <stop offset="100%" stopColor="#66e0ff" stopOpacity="0.65" />
                    </linearGradient>
                    <linearGradient id="listen-wave-grad-ice" x1="0" y1="1" x2="1" y2="0">
                      <stop offset="0%" stopColor="#9be7ff" stopOpacity="0.6" />
                      <stop offset="50%" stopColor="#c4b5fd" stopOpacity="0.3" />
                      <stop offset="100%" stopColor="#6ea8ff" stopOpacity="0.55" />
                    </linearGradient>
                    <linearGradient id="listen-wave-grad-violet" x1="1" y1="1" x2="0" y2="0">
                      <stop offset="0%" stopColor="#ff8fe0" stopOpacity="0.5" />
                      <stop offset="55%" stopColor="#9be7ff" stopOpacity="0.22" />
                      <stop offset="100%" stopColor="#c4b5fd" stopOpacity="0.5" />
                    </linearGradient>
                  </defs>
                  {SOUND_WAVES.map((wave, i) => (
                    <g
                      key={i}
                      className={cn("listen-wave-path", wave.className)}
                      style={{ animationDuration: wave.duration, animationDelay: wave.delay }}
                    >
                      <path
                        d={wavyRingPath(wave.radius, wave.seed)}
                        fill="none"
                        stroke={`url(#${wave.gradient})`}
                        strokeWidth={wave.width}
                        strokeLinecap="round"
                      />
                    </g>
                  ))}
                </svg>
              </div>
              {/* Slowly rotating neon aura ring */}
              <div
                aria-hidden
                className={cn(
                  "pointer-events-none absolute left-1/2 top-1/2 aspect-square w-[107%] max-w-[520px] -translate-x-1/2 -translate-y-1/2 rounded-full opacity-90",
                  !isPlaying && "listen-aura-spin-paused",
                )}
              >
                <div className="listen-aura-ring listen-aura-spin h-full w-full rounded-full" />
              </div>
              <div className="relative flex aspect-square w-full max-w-[480px] items-center justify-center rounded-full bg-[conic-gradient(from_120deg,rgba(0,212,255,0.75),rgba(110,168,255,0.35),rgba(255,79,216,0.72),rgba(255,158,210,0.35),rgba(0,212,255,0.75))] p-[3px] shadow-[0_0_55px_-12px_rgba(0,212,255,0.65),0_0_80px_-20px_rgba(255,79,216,0.55),0_28px_60px_-24px_rgba(0,0,0,0.9)]">
                <div
                  data-stf-vinyl
                  data-playing={isPlaying ? "true" : "false"}
                  className={cn(
                    "animate-vinyl-spin relative flex h-full w-full items-center justify-center rounded-full border border-black/60 bg-[radial-gradient(circle_at_30%_24%,rgba(255,255,255,0.24),transparent_32%),repeating-radial-gradient(circle_at_center,#040812_0px,#040812_2px,#0d1730_3px,#040812_4px)] shadow-[inset_0_0_28px_rgba(0,0,0,0.75)]",
                    !isPlaying && "vinyl-paused",
                  )}
                >
                  <div
                    aria-hidden
                    className="absolute inset-0 rounded-full bg-[conic-gradient(from_140deg,transparent_0deg,rgba(155,231,255,0.20)_55deg,transparent_120deg,rgba(196,181,253,0.18)_230deg,transparent_300deg)] mix-blend-screen"
                  />
                  <div aria-hidden className="absolute inset-[12%] rounded-full border border-white/[0.08]" />
                  <div aria-hidden className="absolute inset-[23%] rounded-full border border-white/[0.06]" />
                  <div
                    data-stf-vinyl-icon
                    className="relative flex aspect-square h-[52%] w-[52%] items-center justify-center overflow-hidden rounded-full border-2 border-white/65 bg-[#eef4ff] shadow-[0_0_0_6px_rgba(5,10,24,0.78),0_12px_30px_rgba(0,0,0,0.5)]"
                  >
                    {current.cover ? (
                      <img
                        src={current.cover}
                        alt=""
                        draggable={false}
                        referrerPolicy="no-referrer"
                        className="h-full w-full select-none object-cover"
                      />
                    ) : (
                      <img
                        src="/icons/vinyl-player.svg"
                        alt=""
                        draggable={false}
                        className="h-[82%] w-[82%] select-none object-contain"
                      />
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Middle: floating synced lyrics */}
            <div className="relative flex h-[352px] min-h-0 min-w-0 flex-col px-4 py-4 sm:h-[360px] sm:pl-2 sm:pr-6 sm:py-5 xl:flex-1 xl:max-w-[560px]">
              <div className="relative flex min-h-0 flex-1 flex-col">
                <div
                  ref={lyricsBoxRef}
                  data-stf-lyrics
                  aria-label={t("activity.listen.lyrics")}
                  className="lyrics-fade relative min-h-0 flex-1 overflow-y-auto px-2 py-2 sm:px-3"
                >
                  {lyricsStatus === "loading" ? (
                    <div className="flex h-full items-center justify-center text-white/50">
                      <Loader2 className="h-5 w-5 animate-spin" />
                    </div>
                  ) : lyrics.length === 0 ? (
                    <div className="flex h-full flex-col items-center justify-center gap-2 px-3 text-center">
                      <span className="flex h-11 w-11 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.04] text-white/35">
                        <Music2 className="h-5 w-5" />
                      </span>
                      <p className="text-sm font-semibold text-white/60">
                        {t("activity.listen.noLyrics")}
                      </p>
                      <p className="max-w-xs text-[11px] leading-relaxed text-white/35">
                        {t("activity.listen.noLyricsHint")}
                      </p>
                    </div>
                  ) : (
                    <div className="lyrics-wheel flex min-h-full flex-col items-start justify-center gap-0.5 py-[144px] text-left">
                      {lyrics.map((line, idx) => {
                        const active = idx === activeLyricIndex;
                        const focus = activeLyricIndex >= 0 ? activeLyricIndex : 0;
                        const offset = idx - focus;
                        // Gaussian falloff from the active line: peak bulges forward, neighbors recede.
                        const sigma = 1.25;
                        const weight = Math.exp(-(offset * offset) / (2 * sigma * sigma));
                        const translateZ = weight * 72;
                        const scale = 0.76 + 0.24 * weight;
                        const wheelOpacity = 0.16 + 0.84 * weight;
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
                            style={{
                              transform: `perspective(900px) translateZ(${translateZ.toFixed(1)}px) scale(${scale.toFixed(3)})`,
                              opacity: wheelOpacity,
                              transformOrigin: "center center",
                            }}
                            className={cn(
                              "group flex w-fit max-w-full cursor-pointer flex-col items-start justify-center rounded-2xl px-4 py-1 text-left transition-all duration-[650ms] ease-[cubic-bezier(0.22,0.61,0.36,1)] disabled:cursor-default will-change-transform",
                              active
                                ? "bg-[linear-gradient(90deg,transparent,rgba(0,212,255,0.22)_22%,rgba(255,79,216,0.14)_78%,transparent)] text-[#eaf7ff] shadow-[0_0_28px_-8px_rgba(110,168,255,0.85)] [text-shadow:0_0_18px_rgba(125,227,255,0.55),0_0_30px_rgba(255,79,216,0.28)]"
                                : "text-white/40 hover:bg-white/[0.05] hover:text-white/75",
                            )}
                          >
                            <span
                              className={cn(
                                "max-w-full text-left leading-snug transition-all duration-300",
                                active
                                  ? "text-base font-bold sm:text-[19px]"
                                  : "text-[15px] font-medium sm:text-base",
                              )}
                            >
                              {line.text}
                            </span>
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
                className="flex min-h-0 max-h-[190px] flex-col overflow-hidden border-t border-white/10 bg-[#060b1c]/55 backdrop-blur-2xl xl:max-h-none xl:border-l xl:border-t-0"
              >
                <div className="flex shrink-0 items-center justify-between gap-2 px-3 pb-2.5 pt-3.5 sm:px-4">
                  <h4 className="flex min-w-0 items-center gap-2 text-sm font-bold text-white">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">
                      <ListMusic className="h-4 w-4" />
                    </span>
                    <span className="truncate">{t("activity.listen.queueTitle")}</span>
                    <span className="tabular shrink-0 rounded-full bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-semibold text-white/55">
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
                <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-2">
                  {queue.map((track, idx) => {
                    const active = idx === currentIndex;
                    return (
                      <li
                        key={track.id}
                        className={cn(
                          "group flex items-center gap-1.5 rounded-xl px-2 py-1.5 transition-all",
                          active
                            ? "bg-[linear-gradient(90deg,rgba(0,212,255,0.20),rgba(255,79,216,0.08))] ring-1 ring-inset ring-primary/25 shadow-[0_0_22px_-10px_rgba(0,212,255,0.7)]"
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
                              "relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-[#eef4ff] shadow-card",
                              active ? "border-primary/50" : "border-white/10",
                            )}
                          >
                            {track.cover ? (
                              <img
                                src={track.cover}
                                alt=""
                                draggable={false}
                                referrerPolicy="no-referrer"
                                className="h-full w-full select-none object-cover"
                              />
                            ) : (
                              <img
                                src="/icons/vinyl-player.svg"
                                alt=""
                                draggable={false}
                                className="h-[82%] w-[82%] select-none object-contain"
                              />
                            )}
                            {active && isPlaying && (
                              <span className="absolute bottom-1 right-1 h-1.5 w-1.5 rounded-full bg-primary ring-1 ring-night" />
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
