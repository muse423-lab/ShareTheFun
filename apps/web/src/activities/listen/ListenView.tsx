import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import * as Dialog from "@radix-ui/react-dialog";
import {
  AlertCircle,
  Clock,
  FolderOpen,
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
  X,
} from "lucide-react";

import { FilePickerDialog } from "@/components/room/FilePickerDialog";
import { SeekSlider } from "@/components/room/SeekSlider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/toast";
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

/**
 * "Listen together" stage activity: a synced, server-timed music queue.
 * Leaving this activity (switching to another stage activity) ends playback.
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

  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);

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

  /** Register a track added from the stage dialog in the room file library. */
  async function syncTrackToLibrary(track: NewTrack) {
    const name = (track.title.trim() || t("feature.listen")).slice(0, 80);
    try {
      await api.rooms.createItem(roomCode, {
        name,
        url: track.url.trim(),
        mediaType: "audio",
        duration: track.duration > 0 ? track.duration : 0,
        parentId: null,
      });
      await queryClient.invalidateQueries({ queryKey: ["room-files", roomCode] });
    } catch (err) {
      toast(err instanceof ApiError ? err.message : t("common.error"), "error");
    }
  }

  async function handleAdd(track: NewTrack): Promise<boolean> {
    const ok = await send("queue.add", { ...track });
    if (ok) {
      setDialogOpen(false);
      void syncTrackToLibrary(track);
    }
    return ok;
  }

  const shownError = engine.error ?? error;
  const percent = dur > 0 ? Math.min(100, (pos / dur) * 100) : 0;

  return (
    <div className="relative flex min-h-full flex-col gap-4 p-4 sm:p-5">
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
            <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
              <Button onClick={() => setDialogOpen(true)}>
                <Plus className="h-4 w-4" />
                {t("activity.listen.add")}
              </Button>
              <Button variant="outline" onClick={() => setPickerOpen(true)} disabled={pending}>
                <FolderOpen className="h-4 w-4" />
                {t("room.files.pickFromLibrary")}
              </Button>
            </div>
          )}
          {shownError && (
            <p role="alert" className="text-xs font-medium text-[#ffc3d2]">
              {shownError}
            </p>
          )}
        </div>
      ) : (
        <>
          <div className="relative overflow-hidden rounded-2xl border border-white/8 bg-gradient-to-br from-white/[0.07] to-white/[0.02] p-4 sm:p-5">
            <div className="flex items-start gap-4">
              <span className="flex h-20 w-20 shrink-0 items-center justify-center rounded-2xl border border-white/10 bg-gradient-to-br from-primary via-[#9be7ff] to-sakura text-[#081226] shadow-glow">
                <Music2 className={cn("h-8 w-8", isPlaying && "animate-soft-pulse")} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-medium text-primary">
                  {t("activity.audio.nowPlaying")}
                </p>
                <p className="mt-0.5 truncate text-lg font-bold text-foreground">
                  {current.title}
                </p>
                <p className="mt-0.5 truncate text-xs text-muted-foreground">
                  {current.artist || "—"}
                </p>
              </div>
              {canControl && (
                <Button
                  variant="secondary"
                  size="sm"
                  className="shrink-0 gap-1.5"
                  onClick={() => setDialogOpen(true)}
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t("activity.listen.add")}
                </Button>
              )}
            </div>

            <div className="mt-4 flex items-center gap-3">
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
                    style={{ width: dur > 0 ? `${percent}%` : isPlaying ? "100%" : "0%" }}
                  />
                </div>
              )}
              <span className="tabular shrink-0 font-mono text-xs text-muted-foreground">
                {formatClock(pos)}
                {dur > 0 ? ` / ${formatClock(dur)}` : ""}
              </span>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              {canControl ? (
                <>
                  <Button
                    variant="outline"
                    size="icon"
                    onClick={() => void send("prev")}
                    disabled={pending}
                    title={t("activity.control.prev")}
                    aria-label={t("activity.control.prev")}
                  >
                    <SkipBack className="h-4 w-4" />
                  </Button>
                  <Button
                    size="icon"
                    onClick={() => void send(isPlaying ? "pause" : "play")}
                    disabled={pending}
                    title={isPlaying ? t("activity.control.pause") : t("activity.control.play")}
                    aria-label={isPlaying ? t("activity.control.pause") : t("activity.control.play")}
                  >
                    {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                  </Button>
                  <Button
                    variant="outline"
                    size="icon"
                    onClick={() => void send("next")}
                    disabled={pending || currentIndex >= queue.length - 1}
                    title={t("activity.control.next")}
                    aria-label={t("activity.control.next")}
                  >
                    <SkipForward className="h-4 w-4" />
                  </Button>
                </>
              ) : (
                <span className="text-xs text-muted-foreground">{t("activity.controlHint")}</span>
              )}
              {engine.needsGesture && (
                <Button size="sm" variant="secondary" onClick={engine.activate}>
                  <Play className="h-3.5 w-3.5" />
                  {t("media.activate.audio")}
                </Button>
              )}
              {canControl && (
                <Button
                  variant="outline"
                  size="sm"
                  className="ml-auto h-9 gap-1.5"
                  onClick={() => setPickerOpen(true)}
                  disabled={pending}
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  {t("room.files.switch")}
                </Button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <Clock className="h-3 w-3" />
              {clockSynced
                ? t("activity.clock", { offset: Math.round(clockOffset) })
                : t("activity.clock.unsynced")}
            </span>
            <span>· {t("activity.listen.hint")}</span>
            <span className="lg:hidden">· {t("common.desktopRecommended")}</span>
          </div>
        </>
      )}

      {queue.length > 0 && (
        <section className="rounded-2xl border border-white/8 bg-white/[0.02]">
          <div className="flex items-center justify-between border-b border-white/8 px-4 py-2.5">
            <h4 className="flex items-center gap-2 text-xs font-semibold text-foreground">
              <ListMusic className="h-3.5 w-3.5 text-primary" />
              {t("activity.listen.queueTitle")}
              <span className="tabular rounded-md bg-white/[0.06] px-1.5 text-[10px] text-muted-foreground">
                {queue.length}
              </span>
            </h4>
          </div>
          <ul className="max-h-64 space-y-0.5 overflow-y-auto p-2">
            {queue.map((track, idx) => (
              <li
                key={track.id}
                className={cn(
                  "flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs transition-colors",
                  idx === currentIndex ? "bg-primary/10 text-foreground" : "hover:bg-white/[0.04]",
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
        </section>
      )}

      {shownError && current && (
        <p role="alert" className="flex items-center gap-1.5 text-xs font-medium text-[#ffc3d2]">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          {shownError}
        </p>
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

      <AddTrackDialog
        open={dialogOpen}
        onOpenChange={(next) => {
          if (!pending) setDialogOpen(next);
        }}
        roomCode={roomCode}
        pending={pending}
        error={error}
        onAdd={handleAdd}
      />
    </div>
  );
}

interface AddTrackDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  roomCode: string;
  pending: boolean;
  error: string | null;
  onAdd: (track: NewTrack) => Promise<boolean>;
}

function AddTrackDialog({
  open,
  onOpenChange,
  roomCode,
  pending,
  error,
  onAdd,
}: AddTrackDialogProps) {
  const [title, setTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [url, setUrl] = useState("");
  const [duration, setDuration] = useState("");
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [uploadMsg, setUploadMsg] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setLocalError(null);
      setUploadMsg(null);
    }
  }, [open]);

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
    setLocalError(null);
    if (!title.trim() || !url.trim()) {
      setLocalError(t("activity.error.generic"));
      return;
    }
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

  const shownError = localError ?? error;

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!pending && !uploading) onOpenChange(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[92vh] w-[calc(100vw-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-white/10 bg-elevated p-6 shadow-float focus:outline-none sm:p-7">
          <div className="flex items-start justify-between gap-3">
            <div>
              <Dialog.Title className="text-xl font-bold tracking-tight">
                {t("activity.listen.add")}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-muted-foreground">
                {t("activity.listen.hint")}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button variant="ghost" size="icon" aria-label={t("common.close")}>
                <X className="h-4 w-4" />
              </Button>
            </Dialog.Close>
          </div>

          <form onSubmit={handleSubmit} className="mt-5 flex flex-col gap-4" noValidate>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="listen-title">{t("activity.audio.add.title")}</Label>
                <Input
                  id="listen-title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t("activity.audio.add.title.placeholder")}
                  aria-label={t("activity.audio.add.title")}
                  maxLength={80}
                  required
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="listen-artist">{t("activity.audio.add.artist")}</Label>
                <Input
                  id="listen-artist"
                  value={artist}
                  onChange={(e) => setArtist(e.target.value)}
                  placeholder={t("activity.audio.add.artist.placeholder")}
                  aria-label={t("activity.audio.add.artist")}
                  maxLength={60}
                />
              </div>
              <div className="flex flex-col gap-1.5 sm:col-span-2">
                <Label htmlFor="listen-url">{t("activity.audio.add.url")}</Label>
                <Input
                  id="listen-url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder={t("activity.audio.add.url.placeholder")}
                  aria-label={t("activity.audio.add.url")}
                  inputMode="url"
                  maxLength={2048}
                  required
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="listen-duration">{t("activity.audio.add.duration")}</Label>
                <Input
                  id="listen-duration"
                  type="number"
                  min={0}
                  step={1}
                  value={duration}
                  onChange={(e) => setDuration(e.target.value)}
                  placeholder="0"
                  aria-label={t("activity.audio.add.duration")}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-white/15 bg-white/[0.02] px-3 py-2">
              <label
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-white/12 px-3 py-1.5 text-xs font-semibold text-foreground transition-colors hover:bg-white/[0.06]",
                  uploading && "pointer-events-none opacity-60",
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
              <span className="text-[11px] text-muted-foreground">
                {uploadMsg ?? t("media.upload.hint")}
              </span>
            </div>

            {shownError && (
              <p
                role="alert"
                className="flex items-center gap-1.5 rounded-xl border border-destructive/35 bg-destructive/10 px-3.5 py-2.5 text-xs font-medium text-[#ffc3d2]"
              >
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                {shownError}
              </p>
            )}

            <div className="flex items-center justify-end gap-2.5">
              <Dialog.Close asChild>
                <Button type="button" variant="outline" disabled={pending}>
                  {t("common.cancel")}
                </Button>
              </Dialog.Close>
              <Button type="submit" disabled={pending || uploading}>
                {pending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Plus className="h-4 w-4" />
                )}
                {t("activity.audio.add.submit")}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
