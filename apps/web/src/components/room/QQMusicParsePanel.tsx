import { useMemo, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import type { QqResolveResponse, QqSong } from "@/lib/api";
import { formatClock } from "@/lib/sync-engine";
import { cn } from "@/lib/utils";
import type { LinkPlaybackMode } from "./BilibiliParsePanel";

/** Backend listen queue hard limit (`activity/listen.go`). */
export const MAX_QQ_PLAYLIST_SELECTION = 200;

export interface QQMusicSelection {
  selected: boolean;
  /** Per-item override; omitted means inherit the panel's batch mode. */
  mode?: LinkPlaybackMode;
}

export function qqMusicSelectionKey(mid: string): string {
  return mid;
}

interface QQMusicParsePanelProps {
  info: QqResolveResponse | null;
  loading: boolean;
  error: string | null;
  busy?: boolean;
  batchMode: LinkPlaybackMode;
  onBatchModeChange: (mode: LinkPlaybackMode) => void;
  selections: Record<string, QQMusicSelection>;
  songs: QqSong[];
  onToggle: (key: string) => void;
  onToggleAll: (keys: string[], select: boolean) => void;
  onToggleMode: (key: string) => void;
  onRetry: () => void;
}

/** QQ Music parse result panel inside the add-audio dialog. */
export function QQMusicParsePanel({
  info,
  loading,
  error,
  busy = false,
  batchMode,
  onBatchModeChange,
  selections,
  songs,
  onToggle,
  onToggleAll,
  onToggleMode,
  onRetry,
}: QQMusicParsePanelProps) {
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return songs;
    return songs.filter((s) =>
      `${s.name} ${s.artists} ${s.album ?? ""}`.toLowerCase().includes(q),
    );
  }, [songs, query]);
  const selectedCount = songs.filter(
    (s) => selections[qqMusicSelectionKey(s.mid)]?.selected,
  ).length;
  const selectableFiltered = filtered.slice(0, MAX_QQ_PLAYLIST_SELECTION);
  const allFilteredSelected =
    selectableFiltered.length > 0 &&
    selectableFiltered.every(
      (s) => selections[qqMusicSelectionKey(s.mid)]?.selected,
    );
  const limitReached = selectedCount >= MAX_QQ_PLAYLIST_SELECTION;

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
        <p className="text-xs font-medium text-danger-ink">{error}</p>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onRetry}>
          <RefreshCw className="h-3.5 w-3.5" />
          {t("qqmusic.parse.retry")}
        </Button>
      </div>
    );
  }

  if (!info) return null;
  const song = info.songs[0];
  if (!song) return null;

  const isPlaylist = info.kind === "playlist";

  if (!isPlaylist) {
    return (
      <div className="flex flex-col gap-3" data-stf-qqmusic-panel>
        <div className="flex items-start gap-3 rounded-xl border border-white/8 bg-white/[0.03] p-3">
          {song.cover && (
            <img
              src={song.cover.replace(/^http:\/\//i, "https://")}
              alt=""
              referrerPolicy="no-referrer"
              loading="eager"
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
              {song.album ? `（${song.album}）` : ""}
              {song.duration > 0 ? `（${formatClock(song.duration)}）` : ""}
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
              disabled={busy}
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

  const cover = info.cover || song.cover;
  return (
    <div className="flex flex-col gap-3" data-stf-qqmusic-panel>
      <div className="flex items-start gap-3 rounded-xl border border-white/8 bg-white/[0.03] p-3">
        {cover && (
          <img
            src={cover.replace(/^http:\/\//i, "https://")}
            alt=""
            referrerPolicy="no-referrer"
            loading="lazy"
            className="h-14 w-14 shrink-0 rounded-lg border border-white/10 object-cover"
          />
        )}
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-xs font-semibold leading-snug text-foreground">
            {t("qqmusic.parse.playlist", { name: info.name, count: info.total })}
          </p>
          <p className="mt-1 truncate text-[11px] text-muted-foreground">
            {info.creator ? t("qqmusic.parse.creator", { name: info.creator }) : ""}
            {info.creator ? " " : ""}
            {t("qqmusic.parse.songCount", { count: info.songs.length })}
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
            disabled={busy}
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

      <div className="flex items-center gap-2">
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("qqmusic.parse.search")}
          className="h-8 flex-1 text-xs"
        />
        <button
          type="button"
          onClick={() =>
            onToggleAll(
              selectableFiltered.map((s) => qqMusicSelectionKey(s.mid)),
              !allFilteredSelected,
            )
          }
          className="h-8 shrink-0 cursor-pointer rounded-lg border border-white/10 bg-white/[0.03] px-2.5 text-[11px] font-semibold text-muted-foreground transition-colors hover:border-white/25 hover:text-foreground"
        >
          {allFilteredSelected
            ? t("qqmusic.parse.clearAll")
            : t("qqmusic.parse.selectAll")}
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="tabular">
          {t("qqmusic.parse.selectedCount", {
            selected: selectedCount,
            max: MAX_QQ_PLAYLIST_SELECTION,
          })}
        </span>
        {songs.length > MAX_QQ_PLAYLIST_SELECTION && (
          <span>
            {t("qqmusic.parse.limitHint", { count: MAX_QQ_PLAYLIST_SELECTION })}
          </span>
        )}
      </div>

      <div
        className="max-h-[min(46vh,480px)] overflow-y-auto rounded-xl border border-white/8 bg-white/[0.02]"
        data-stf-qqmusic-list
      >
        {filtered.length === 0 ? (
          <p className="px-3 py-4 text-center text-[11px] text-muted-foreground">
            {t("qqmusic.parse.noMatch")}
          </p>
        ) : (
          filtered.map((item) => {
            const key = qqMusicSelectionKey(item.mid);
            const sel = selections[key];
            const effective: LinkPlaybackMode = sel?.mode ?? batchMode;
            return (
              <div
                key={item.mid}
                data-stf-qqmusic-row={item.mid}
                className="flex items-center gap-2 border-b border-white/5 px-2.5 py-1.5 last:border-b-0"
              >
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={Boolean(sel?.selected)}
                    disabled={busy || (!sel?.selected && limitReached)}
                    onChange={() => onToggle(key)}
                    className="h-3.5 w-3.5 shrink-0 accent-primary disabled:cursor-not-allowed disabled:opacity-40"
                  />
                  <span className="min-w-0 flex-1">
                    <span
                      className="block truncate text-xs text-foreground"
                      title={`${item.name}${item.artists ? ` - ${item.artists}` : ""}`}
                    >
                      {item.name}
                      {item.artists && (
                        <span className="text-muted-foreground"> - {item.artists}</span>
                      )}
                    </span>
                  </span>
                  {item.vip && (
                    <span
                      data-stf-qqmusic-vip
                      title={t("qqmusic.parse.vipHint")}
                      className="shrink-0 rounded border border-honey/40 bg-honey/15 px-1 py-px text-[9px] font-bold text-honey"
                    >
                      {t("qqmusic.parse.vip")}
                    </span>
                  )}
                  {item.duration > 0 && (
                    <span className="tabular shrink-0 font-mono text-[10px] text-muted-foreground">
                      {formatClock(item.duration)}
                    </span>
                  )}
                </label>
                <button
                  type="button"
                  data-stf-qqmusic-mode={item.mid}
                  disabled={busy}
                  onClick={() => onToggleMode(key)}
                  title={t(
                    effective === "direct"
                      ? "room.files.linkMode.directHint"
                      : "room.files.linkMode.proxyHint",
                  )}
                  className={cn(
                    "h-6 shrink-0 cursor-pointer rounded-md border px-1.5 text-[10px] font-semibold transition-colors",
                    effective === "direct"
                      ? "border-sakura/50 bg-sakura/15 text-sakura"
                      : "border-white/10 bg-white/[0.04] text-muted-foreground hover:border-primary/40 hover:text-primary",
                  )}
                >
                  {t(
                    effective === "direct"
                      ? "room.files.linkMode.directShort"
                      : "room.files.linkMode.proxyShort",
                  )}
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
