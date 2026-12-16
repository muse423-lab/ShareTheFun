import { useEffect, useState, type FormEvent } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Clock,
  Loader2,
  Pause,
  Play,
  Radio,
  Settings2,
  Tv,
} from "lucide-react";

import { SeekSlider } from "@/components/room/SeekSlider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useServerNowTicker } from "@/hooks/useServerNow";
import { t } from "@/i18n";
import type { WatchState } from "@/lib/activity-types";
import { formatClock, playbackPosition } from "@/lib/sync-engine";
import { cn } from "@/lib/utils";
import type { ActivityViewProps } from "@/activities/types";

export function WatchActivityView({
  envelope,
  canControl,
  serverNow,
  clockOffset,
  clockSynced,
  sendAction,
}: ActivityViewProps) {
  const state = envelope.state as WatchState | null;
  const source = state?.source;
  const playback = state?.playback;
  const hasSource = Boolean(source?.url);

  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const tick = useServerNowTicker(serverNow, 200);

  useEffect(() => {
    if (hasSource) setShowForm(false);
  }, [hasSource]);

  async function send(action: string, data?: Record<string, unknown>): Promise<boolean> {
    setPending(true);
    setError(null);
    const res = await sendAction("stage", action, data);
    setPending(false);
    if (!res.ok) setError(res.error ?? t("activity.error.generic"));
    return res.ok;
  }

  if (!hasSource || showForm) {
    return (
      <div className="relative flex-1 p-5 sm:p-7">
        <div aria-hidden className="dot-grid pointer-events-none absolute inset-0 opacity-40" />
        {canControl ? (
          <div className="relative rounded-2xl border-2 border-ink bg-white/95 p-4 shadow-pop-sm sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-black">
                <Tv className="h-4 w-4 text-primary" />
                {t("activity.watch.noSource")}
              </div>
              {hasSource && (
                <Button variant="ghost" size="sm" onClick={() => setShowForm(false)}>
                  {t("activity.watch.change")}
                </Button>
              )}
            </div>
            <SourceForm
              pending={pending}
              onSubmit={async (data) => {
                const ok = await send("source.set", data);
                return ok;
              }}
            />
            {error && <ErrorMessage message={error} />}
          </div>
        ) : (
          <div className="relative flex min-h-40 flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-ink/25 p-6 text-center">
            <Tv className="h-8 w-8 text-primary/70" />
            <p className="text-sm font-bold text-muted-foreground">
              {t("activity.watch.waiting")}
            </p>
          </div>
        )}
      </div>
    );
  }

  const isLive = source?.kind === "live";
  const status = playback?.status ?? "idle";
  const isPlaying = status === "playing";
  const pos = isLive ? 0 : playbackPosition(playback, tick);
  const dur = source?.duration ?? 0;
  const progress = dur > 0 ? Math.min(100, (pos / dur) * 100) : 0;
  const statusLabel = isLive
    ? t("activity.watch.status.live")
    : t(`activity.watch.status.${status}`);

  return (
    <div className="relative flex-1 p-5 sm:p-7">
      <div className="relative aspect-video w-full overflow-hidden rounded-2xl border-2 border-ink bg-[#231418] shadow-pop-sm">
        <div
          aria-hidden
          className="absolute inset-0 opacity-80"
          style={{
            background:
              "radial-gradient(circle at 28% 18%, rgba(255,122,89,.5), transparent 55%), radial-gradient(circle at 78% 82%, rgba(255,143,163,.45), transparent 52%)",
          }}
        />
        <div aria-hidden className="speed-lines absolute inset-0 opacity-15" />
        <div className="relative flex h-full flex-col items-center justify-center gap-2 p-4 text-center text-white">
          <span className="inline-flex items-center gap-1.5 rounded-full border-2 border-ink bg-honey px-2.5 py-0.5 text-[10px] font-black text-ink">
            {isLive ? <Radio className="h-3 w-3" /> : <Tv className="h-3 w-3" />}
            {statusLabel}
          </span>
          <p className="max-w-[90%] truncate text-lg font-black sm:text-xl">
            {source?.title || t("feature.watch")}
          </p>
          {isLive ? (
            <p className="text-3xl font-black tracking-[0.2em] text-honey">
              LIVE <span className="animate-pulse">●</span>
            </p>
          ) : (
            <p className="font-mono text-4xl font-black tracking-wider sm:text-5xl">
              {formatClock(pos)}
              {dur > 0 && (
                <span className="text-lg font-bold text-white/60"> / {formatClock(dur)}</span>
              )}
            </p>
          )}
          <p className="max-w-md truncate text-[10px] font-semibold text-white/55">
            {source?.url}
          </p>
          <p className="text-[10px] font-bold text-white/45">
            {t("activity.watch.placeholder")}
          </p>
        </div>

        {/* Progress strip */}
        <div className="absolute inset-x-0 bottom-0 h-2 border-t-2 border-ink bg-white/20">
          <div
            className="h-full bg-gradient-to-r from-primary to-honey transition-[width] duration-200"
            style={{ width: isLive ? "100%" : dur > 0 ? `${progress}%` : "0%" }}
          />
        </div>
      </div>

      <div className="relative mt-3 flex flex-wrap items-center gap-2">
        {canControl ? (
          <>
            {!isLive && (
              <Button
                size="sm"
                onClick={() => void send(isPlaying ? "pause" : "play")}
                disabled={pending || status === "idle"}
              >
                {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                {isPlaying ? t("activity.control.pause") : t("activity.control.play")}
              </Button>
            )}
            {!isLive && (
              <>
                <Button
                  variant="outline"
                  size="icon"
                  className="h-9 w-9"
                  onClick={() => void send("seek", { position: Math.max(0, pos - 10) })}
                  disabled={pending}
                  title={t("activity.control.back10")}
                  aria-label={t("activity.control.back10")}
                >
                  <ArrowLeft className="h-4 w-4" />
                </Button>
                <Button
                  variant="outline"
                  size="icon"
                  className="h-9 w-9"
                  onClick={() =>
                    void send("seek", {
                      position: dur > 0 ? Math.min(dur, pos + 10) : pos + 10,
                    })
                  }
                  disabled={pending}
                  title={t("activity.control.forward10")}
                  aria-label={t("activity.control.forward10")}
                >
                  <ArrowRight className="h-4 w-4" />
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
            )}
            <Button
              variant="outline"
              size="sm"
              className={cn(!isLive && dur > 0 ? "" : "ml-auto")}
              onClick={() => setShowForm(true)}
              disabled={pending}
            >
              <Settings2 className="h-3.5 w-3.5" />
              {t("activity.watch.change")}
            </Button>
          </>
        ) : (
          <span className="text-[11px] font-bold text-muted-foreground">
            {t("activity.controlHint")}
          </span>
        )}
        {dur > 0 && (
          <span className="ml-auto hidden font-mono text-[11px] font-black text-muted-foreground sm:inline">
            {formatClock(pos)} / {formatClock(dur)}
          </span>
        )}
      </div>

      {error && <ErrorMessage message={error} />}

      <p className="relative mt-2 flex items-center gap-1.5 text-[10px] font-bold text-muted-foreground">
        <Clock className="h-3 w-3" />
        {clockSynced
          ? t("activity.clock", { offset: Math.round(clockOffset) })
          : t("activity.clock.unsynced")}
      </p>
    </div>
  );
}

function ErrorMessage({ message }: { message: string }) {
  return (
    <p
      role="alert"
      className="relative mt-2 flex items-center gap-1.5 text-[11px] font-bold text-destructive"
    >
      <AlertCircle className="h-3.5 w-3.5" />
      {message}
    </p>
  );
}

interface SourceFormProps {
  pending: boolean;
  onSubmit: (data: Record<string, unknown>) => Promise<boolean>;
}

function SourceForm({ pending, onSubmit }: SourceFormProps) {
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<"vod" | "live">("vod");
  const [duration, setDuration] = useState("");

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const dur = Number(duration);
    const ok = await onSubmit({
      url: url.trim(),
      kind,
      title: title.trim(),
      duration: kind === "vod" && Number.isFinite(dur) && dur > 0 ? dur : 0,
    });
    if (ok) {
      setUrl("");
      setTitle("");
      setDuration("");
      setKind("vod");
    }
  }

  return (
    <form onSubmit={handleSubmit} className="mt-3 flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5 sm:col-span-2">
          <Label htmlFor="watch-url">
            <span className="text-primary">✦</span>
            {t("activity.watch.url")}
          </Label>
          <Input
            id="watch-url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder={t("activity.watch.url.placeholder")}
            maxLength={2048}
            required
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="watch-title">
            <span className="text-primary">✦</span>
            {t("activity.watch.title")}
          </Label>
          <Input
            id="watch-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t("activity.watch.title.placeholder")}
            maxLength={100}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="watch-duration">
            <span className="text-primary">✦</span>
            {t("activity.watch.duration")}
          </Label>
          <Input
            id="watch-duration"
            type="number"
            min={0}
            step={1}
            value={duration}
            onChange={(e) => setDuration(e.target.value)}
            disabled={kind === "live"}
            placeholder="0"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-black text-ink/80">{t("activity.watch.kind")}</span>
        {(["vod", "live"] as const).map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={kind === k}
            onClick={() => setKind(k)}
            className={cn(
              "h-9 cursor-pointer rounded-xl border-2 px-3 text-xs font-black transition-all duration-150",
              kind === k
                ? "border-ink bg-honey text-ink shadow-pop-sm"
                : "border-ink/15 bg-white text-muted-foreground hover:border-ink/40 hover:text-ink",
            )}
          >
            {k === "vod" ? t("activity.watch.kind.vod") : t("activity.watch.kind.live")}
          </button>
        ))}
        <Button type="submit" className="ml-auto" disabled={pending}>
          {pending ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Play className="h-4 w-4" />
          )}
          {t("activity.watch.start")}
        </Button>
      </div>
    </form>
  );
}
