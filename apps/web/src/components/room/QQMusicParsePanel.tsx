import { Loader2, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import type { QqResolveResponse } from "@/lib/api";
import { formatClock } from "@/lib/sync-engine";
import { cn } from "@/lib/utils";
import type { LinkPlaybackMode } from "./BilibiliParsePanel";

interface QQMusicParsePanelProps {
  info: QqResolveResponse | null;
  loading: boolean;
  error: string | null;
  batchMode: LinkPlaybackMode;
  onBatchModeChange: (mode: LinkPlaybackMode) => void;
  onRetry: () => void;
}

/** QQ Music parse result panel inside the add-audio dialog. */
export function QQMusicParsePanel({
  info,
  loading,
  error,
  batchMode,
  onBatchModeChange,
  onRetry,
}: QQMusicParsePanelProps) {
  if (loading) {
    return (
      <div
        className="flex items-center justify-center gap-2 rounded-xl border border-white/8 bg-white/[0.02] px-4 py-6 text-xs text-muted-foreground"
        data-stf-qqmusic-panel
      >
        <Loader2 className="h-4 w-4 animate-spin text-primary" />
        {t("qqmusic.parse.loading")}
      </div>
    );
  }

  if (error) {
    return (
      <div
        className="flex flex-col items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-5 text-center"
        data-stf-qqmusic-panel
      >
        <p className="text-xs font-medium text-[#ffc3d2]">{error}</p>
        <Button type="button" size="sm" variant="outline" onClick={onRetry}>
          <RefreshCw className="h-3.5 w-3.5" />
          {t("qqmusic.parse.retry")}
        </Button>
      </div>
    );
  }

  if (!info) return null;
  const song = info.songs[0];
  if (!song) return null;

  return (
    <div className="flex flex-col gap-3" data-stf-qqmusic-panel>
      <div className="flex items-start gap-3 rounded-xl border border-white/8 bg-white/[0.03] p-3">
        {song.cover && (
          <img
            src={song.cover.replace(/^http:\/\//i, "https://")}
            alt=""
            referrerPolicy="no-referrer"
            loading="lazy"
            className="h-14 w-14 shrink-0 rounded-lg border border-white/10 object-cover"
          />
        )}
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-xs font-semibold leading-snug text-foreground">
            <span className="truncate">{song.name}</span>
            {song.vip && (
              <span
                data-stf-qqmusic-vip
                title={t("qqmusic.parse.vipHint")}
                className="shrink-0 rounded border border-honey/40 bg-honey/15 px-1 py-px text-[9px] font-bold text-honey"
              >
                {t("qqmusic.parse.vip")}
              </span>
            )}
          </p>
          <p className="mt-1 truncate text-[11px] text-muted-foreground">
            {song.artists || "—"}
            {song.album ? ` · ${song.album}` : ""}
            {song.duration > 0 ? ` · ${formatClock(song.duration)}` : ""}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-muted-foreground">
          {t("qqmusic.parse.batchMode")}
        </span>
        {(
          [
            ["proxy", "room.files.linkMode.proxy"],
            ["direct", "room.files.linkMode.direct"],
          ] as const
        ).map(([value, key]) => (
          <button
            key={value}
            type="button"
            aria-pressed={batchMode === value}
            onClick={() => onBatchModeChange(value)}
            className={cn(
              "h-7 cursor-pointer rounded-lg border px-2.5 text-[11px] font-semibold transition-colors",
              batchMode === value
                ? "border-primary/60 bg-primary/20 text-primary"
                : "border-white/10 bg-white/[0.03] text-muted-foreground hover:border-white/25 hover:text-foreground",
            )}
          >
            {t(key)}
          </button>
        ))}
      </div>
    </div>
  );
}
