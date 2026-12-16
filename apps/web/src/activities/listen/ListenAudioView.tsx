import { useRef, useState, type ChangeEvent, type FormEvent } from "react";
import {
  AlertCircle,
  ChevronDown,
  Clock,
  ListMusic,
  Loader2,
  Music2,
  Pause,
  Play,
  Plus,
  SkipBack,
  SkipForward,
  Trash2,
  Upload,
} from "lucide-react";

import { SeekSlider } from "@/components/room/SeekSlider";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useMediaEngine } from "@/hooks/useMediaEngine";
import { useServerNowTicker } from "@/hooks/useServerNow";
import { t } from "@/i18n";
import type { ListenState } from "@/lib/activity-types";
import { api, ApiError } from "@/lib/api";
import { detectMediaFormat } from "@/lib/media-source";
import { readMediaDuration } from "@/lib/media-meta";
import { formatClock, playbackPosition } from "@/lib/sync-engine";
import { cn } from "@/lib/utils";
import type { ActivityViewProps } from "@/activities/types";

interface NewTrack {
  title: string;
  artist: string;
  url: string;
  duration: number;
}

export function ListenAudioView({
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

  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(true);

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
      if (activeUrl) void sendAction("audio", "media.ready");
    },
    onEnded: () => {
      if (current) void sendAction("audio", "track.ended", { trackId: current.id });
    },
  });

  async function send(action: string, data?: Record<string, unknown>): Promise<boolean> {
    setPending(true);
    setError(null);
    const res = await sendAction("audio", action, data);
    setPending(false);
    if (!res.ok) setError(res.error ?? t("activity.error.generic"));
    return res.ok;
  }

  async function handleAdd(track: NewTrack): Promise<boolean> {
    const ok = await send("queue.add", { ...track });
    if (ok) setFormOpen(false);
    return ok;
  }

  const shownError = engine.error ?? error;

  return (
    <Card className="relative overflow-hidden p-0">
      <audio ref={audioRef} preload="auto" />

      <div className="flex items-center justify-between gap-2 border-b-[2.5px] border-ink bg-secondary/60 px-4 py-2.5">
        <h3 className="flex min-w-0 items-center gap-1.5 text-sm font-black">
          <Music2 className="h-4 w-4 shrink-0 text-primary" />
          {t("activity.audio.title")}
          <span className="hidden truncate text-[10px] font-bold text-muted-foreground sm:inline">
            · {t("activity.audio.keepPlaying")}
          </span>
        </h3>
        <span className="inline-flex shrink-0 items-center gap-1 text-[10px] font-bold text-muted-foreground">
          <Clock className="h-3 w-3" />
          {clockSynced ? `${Math.round(clockOffset)}ms` : "…"}
        </span>
      </div>

      <div className="relative flex flex-col gap-3 p-4">
        <div
          aria-hidden
          className="halftone pointer-events-none absolute -right-4 -top-4 h-16 w-16 rounded-full opacity-20"
        />

        {!current ? (
          <div className="relative flex flex-col gap-3">
            <p className="text-xs font-bold text-muted-foreground">
              {canControl ? t("activity.audio.empty") : t("activity.audio.waiting")}
            </p>
            {canControl && (
              <AddTrackForm roomCode={roomCode} pending={pending} onAdd={handleAdd} />
            )}
          </div>
        ) : (
          <div className="relative flex flex-col gap-2.5">
            <div className="flex items-center gap-3">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border-2 border-ink bg-gradient-to-br from-sakura to-honey text-ink shadow-pop-sm">
                <Music2 className={cn("h-5 w-5", isPlaying && "animate-pulse")} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-black">{current.title}</p>
                <p className="truncate text-[11px] font-semibold text-muted-foreground">
                  {current.artist || t("activity.audio.nowPlaying")}
                </p>
              </div>
              <span className="shrink-0 font-mono text-[11px] font-black text-muted-foreground">
                {formatClock(pos)}
                {dur > 0 ? ` / ${formatClock(dur)}` : ""}
              </span>
            </div>

            <div className="h-2.5 w-full overflow-hidden rounded-full border-2 border-ink bg-white">
              <div
                className="h-full rounded-full bg-gradient-to-r from-primary to-sakura transition-[width] duration-200"
                style={{
                  width: dur > 0 ? `${Math.min(100, (pos / dur) * 100)}%` : isPlaying ? "100%" : "0%",
                  opacity: dur > 0 ? 1 : 0.5,
                }}
              />
            </div>

            {engine.needsGesture && (
              <Button
                size="sm"
                variant="secondary"
                onClick={engine.activate}
                className="w-fit"
              >
                <Play className="h-3.5 w-3.5" />
                {t("media.activate.audio")}
              </Button>
            )}

            <div className="flex flex-wrap items-center gap-2">
              {canControl ? (
                <>
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-9 w-9"
                    onClick={() => void send("prev")}
                    disabled={pending}
                    title={t("activity.control.prev")}
                    aria-label={t("activity.control.prev")}
                  >
                    <SkipBack className="h-4 w-4" />
                  </Button>
                  <Button
                    size="icon"
                    className="h-9 w-9"
                    onClick={() => void send(isPlaying ? "pause" : "play")}
                    disabled={pending}
                    title={
                      isPlaying ? t("activity.control.pause") : t("activity.control.play")
                    }
                    aria-label={
                      isPlaying ? t("activity.control.pause") : t("activity.control.play")
                    }
                  >
                    {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                  </Button>
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-9 w-9"
                    onClick={() => void send("next")}
                    disabled={pending || currentIndex >= queue.length - 1}
                    title={t("activity.control.next")}
                    aria-label={t("activity.control.next")}
                  >
                    <SkipForward className="h-4 w-4" />
                  </Button>
                  {dur > 0 && (
                    <SeekSlider
                      duration={dur}
                      position={pos}
                      disabled={pending}
                      onCommit={(v) => void send("seek", { position: v })}
                    />
                  )}
                </>
              ) : (
                <span className="text-[11px] font-bold text-muted-foreground">
                  {t("activity.controlHint")}
                </span>
              )}
            </div>
          </div>
        )}

        {canControl && current && (
          <div className="relative">
            <Button variant="outline" size="sm" onClick={() => setFormOpen((v) => !v)}>
              <Plus className="h-3.5 w-3.5" />
              {t("activity.audio.add")}
            </Button>
            {formOpen && (
              <div className="mt-2">
                <AddTrackForm roomCode={roomCode} pending={pending} onAdd={handleAdd} />
              </div>
            )}
          </div>
        )}

        {queue.length > 0 && (
          <div className="relative rounded-2xl border-2 border-ink/70 bg-secondary/30">
            <button
              type="button"
              onClick={() => setQueueOpen((v) => !v)}
              className="flex w-full cursor-pointer items-center justify-between px-3 py-2 text-left text-[11px] font-black"
            >
              <span className="flex items-center gap-1.5">
                <ListMusic className="h-3.5 w-3.5 text-primary" />
                {t("activity.audio.queue")} · {queue.length}
              </span>
              <ChevronDown
                className={cn("h-3.5 w-3.5 transition-transform", queueOpen && "rotate-180")}
              />
            </button>
            {queueOpen && (
              <ul className="max-h-36 space-y-1 overflow-y-auto px-2 pb-2">
                {queue.map((track, idx) => (
                  <li
                    key={track.id}
                    className={cn(
                      "flex items-center gap-2 rounded-xl px-2 py-1 text-xs",
                      idx === currentIndex && "border border-ink/20 bg-white/80",
                    )}
                  >
                    <button
                      type="button"
                      disabled={!canControl || pending}
                      onClick={() => void send("play", { index: idx })}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left disabled:cursor-default"
                    >
                      <span className="w-4 shrink-0 text-center font-mono text-[10px] font-black text-muted-foreground">
                        {idx === currentIndex && isPlaying ? "♪" : idx + 1}
                      </span>
                      <span className="truncate font-bold">
                        {track.title}
                        {track.artist && (
                          <span className="ml-1 text-[10px] font-semibold text-muted-foreground">
                            {track.artist}
                          </span>
                        )}
                      </span>
                    </button>
                    {track.duration ? (
                      <span className="font-mono text-[10px] text-muted-foreground">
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
                        className="cursor-pointer rounded-md p-1 text-muted-foreground hover:bg-white hover:text-destructive disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {shownError && (
          <p
            role="alert"
            className="relative flex items-center gap-1.5 text-[11px] font-bold text-destructive"
          >
            <AlertCircle className="h-3.5 w-3.5" />
            {shownError}
          </p>
        )}
      </div>
    </Card>
  );
}

interface AddTrackFormProps {
  roomCode: string;
  pending: boolean;
  onAdd: (track: NewTrack) => Promise<boolean>;
}

function AddTrackForm({ roomCode, pending, onAdd }: AddTrackFormProps) {
  const [title, setTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [url, setUrl] = useState("");
  const [duration, setDuration] = useState("");
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [uploadMsg, setUploadMsg] = useState<string | null>(null);

  async function handleFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setProgress(0);
    setUploadMsg(null);
    try {
      const res = await api.rooms.uploadRelay(roomCode, file, setProgress);
      const durationSec = await readMediaDuration(res.url, "audio");
      setUrl(res.url);
      setTitle((prev) => prev.trim() || res.name);
      setDuration(durationSec > 0 ? String(durationSec) : "");
      setUploadMsg(t("media.upload.done", { name: res.name }));
    } catch (err) {
      setUploadMsg(err instanceof ApiError ? err.message : t("activity.error.generic"));
    }
    setUploading(false);
    e.target.value = "";
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const dur = Number(duration);
    const ok = await onAdd({
      title: title.trim(),
      artist: artist.trim(),
      url: url.trim(),
      duration: Number.isFinite(dur) && dur > 0 ? dur : 0,
    });
    if (ok) {
      setTitle("");
      setArtist("");
      setUrl("");
      setDuration("");
      setUploadMsg(null);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="grid gap-2 rounded-2xl border-2 border-ink/80 bg-white/90 p-3 shadow-pop-sm sm:grid-cols-2"
    >
      <Input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder={t("activity.audio.add.title.placeholder")}
        aria-label={t("activity.audio.add.title")}
        maxLength={80}
        required
        className="h-10"
      />
      <Input
        value={artist}
        onChange={(e) => setArtist(e.target.value)}
        placeholder={t("activity.audio.add.artist.placeholder")}
        aria-label={t("activity.audio.add.artist")}
        maxLength={60}
        className="h-10"
      />
      <Input
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        placeholder={t("activity.audio.add.url.placeholder")}
        aria-label={t("activity.audio.add.url")}
        inputMode="url"
        maxLength={2048}
        required
        className="h-10 sm:col-span-2"
      />
      <div className="flex items-center gap-2 sm:col-span-2">
        <Input
          type="number"
          min={0}
          step={1}
          value={duration}
          onChange={(e) => setDuration(e.target.value)}
          placeholder={t("activity.audio.add.duration")}
          aria-label={t("activity.audio.add.duration")}
          className="h-10 w-40"
        />
        <Button type="submit" size="sm" disabled={pending || uploading} className="ml-auto">
          {pending ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Plus className="h-3.5 w-3.5" />
          )}
          {t("activity.audio.add.submit")}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2 rounded-xl border-2 border-dashed border-ink/25 bg-secondary/30 px-3 py-2 sm:col-span-2">
        <label
          className={cn(
            "inline-flex cursor-pointer items-center gap-1.5 rounded-xl border-2 border-ink bg-card px-3 py-1.5 text-xs font-black shadow-pop-sm transition-colors hover:bg-secondary",
            uploading && "pointer-events-none opacity-70",
          )}
        >
          {uploading ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Upload className="h-3.5 w-3.5" />
          )}
          {uploading
            ? t("media.upload.uploading", { percent: progress })
            : t("media.upload.audio")}
          <input
            type="file"
            accept="audio/*,.mp3,.flac,.wav,.m4a,.ogg,.aac"
            className="sr-only"
            onChange={(e) => void handleFile(e)}
            disabled={uploading}
          />
        </label>
        <span className="text-[10px] font-semibold text-muted-foreground">
          {uploadMsg ?? t("media.upload.hint")}
        </span>
      </div>
    </form>
  );
}
