import { useMemo, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import type { NeteaseResolveResponse, NeteaseSong } from "@/lib/api";
import { formatClock } from "@/lib/sync-engine";
import { cn } from "@/lib/utils";
import type { LinkPlaybackMode } from "./BilibiliParsePanel";

export interface NeteaseSelection {
  selected: boolean;
  /** Per-item override; omitted means inherit the panel's batch mode. */
  mode?: LinkPlaybackMode;
}

export function neteaseSelectionKey(id: number): string {
  return String(id);
}

interface NeteaseParsePanelProps {
  info: NeteaseResolveResponse | null;
  loading: boolean;
  error: string | null;
  busy?: boolean;
  batchMode: LinkPlaybackMode;
  onBatchModeChange: (mode: LinkPlaybackMode) => void;
  selections: Record<string, NeteaseSelection>;
  songs: NeteaseSong[];
  onToggle: (key: string) => void;
  onToggleAll: (keys: string[], select: boolean) => void;
  onToggleMode: (key: string) => void;
  onRetry: () => void;
}

/** NetEase Cloud Music parse result panel inside the add-audio dialog. */
export function NeteaseParsePanel({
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
}: NeteaseParsePanelProps) {
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return songs;
    return songs.filter((s) =>
      `${s.name} ${s.artists} ${s.album ?? ""}`.toLowerCase().includes(q),
    );
  }, [songs, query]);
  const playableFiltered = filtered.filter((s) => s.playable);
  const allSelected =
    playableFiltered.length > 0 &&
    playableFiltered.every((s) => selections[neteaseSelectionKey(s.id)]?.selected);

  if (loading) {
    return (
      <div
        className="flex items-center justify-center gap-2 rounded-xl border border-white/8 bg-white/[0.02] px-4 py-6 text-xs text-muted-foreground"
        data-stf-netease-panel
      >
        <Loader2 className="h-4 w-4 animate-spin text-primary" />
        {t("netease.parse.loading")}
      </div>
    );
  }

  if (error) {
    return (
      <div
        className="flex flex-col items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-5 text-center"
        data-stf-netease-panel
      >
        <p className="text-xs font-medium text-danger-ink">{error}</p>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onRetry}>
          <RefreshCw className="h-3.5 w-3.5" />
          {t("netease.parse.retry")}
        </Button>
      </div>
    );
  }

  if (!info) return null;

  return (
    <div className="flex flex-col gap-3" data-stf-netease-panel>
      <div className="flex items-start gap-3 rounded-xl border border-white/8 bg-white/[0.03] p-3">
        {info.cover && (
          <img
            src={info.cover.replace(/^http:\/\//i, "https://")}
            alt=""
            referrerPolicy="no-referrer"
            loading="eager"
            className="h-14 w-14 shrink-0 rounded-lg border border-white/10 object-cover"
          />
        )}
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-xs font-semibold leading-snug text-foreground">
            {info.kind === "playlist"
              ? t("netease.parse.playlist", { name: info.name, count: info.total })
              : info.name}
          </p>
          <p className="mt-1 truncate text-[11px] text-muted-foreground">
            {info.creator ? t("netease.parse.creator", { name: info.creator }) : ""}
            {info.kind === "playlist" ? `（${info.songs.length}）` : ""}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-muted-foreground">
          {t("netease.parse.batchMode")}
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

      {songs.length > 8 && (
        <div className="flex items-center gap-2">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("netease.parse.search")}
            className="h-8 flex-1 text-xs"
          />
          <button
            type="button"
            onClick={() =>
              onToggleAll(
                playableFiltered.map((s) => neteaseSelectionKey(s.id)),
                !allSelected,
              )
            }
            className="h-8 shrink-0 cursor-pointer rounded-lg border border-white/10 bg-white/[0.03] px-2.5 text-[11px] font-semibold text-muted-foreground transition-colors hover:border-white/25 hover:text-foreground"
          >
            {allSelected ? t("netease.parse.clearAll") : t("netease.parse.selectAll")}
          </button>
        </div>
      )}

      <div
        className="max-h-[min(46vh,480px)] overflow-y-auto rounded-xl border border-white/8 bg-white/[0.02]"
        data-stf-netease-list
      >
        {filtered.length === 0 ? (
          <p className="px-3 py-4 text-center text-[11px] text-muted-foreground">
            {t("netease.parse.noMatch")}
          </p>
        ) : (
          filtered.map((song) => {
            const key = neteaseSelectionKey(song.id);
            const sel = selections[key];
            const effective: LinkPlaybackMode = sel?.mode ?? batchMode;
            return (
              <div
                key={song.id}
                data-stf-netease-row={song.id}
                className={cn(
                  "flex items-center gap-2 border-b border-white/5 px-2.5 py-1.5 last:border-b-0",
                  !song.playable && "opacity-55",
                )}
              >
                <label
                  className={cn(
                    "flex min-w-0 flex-1 items-center gap-2",
                    song.playable ? "cursor-pointer" : "cursor-default",
                  )}
                >
                  <input
                    type="checkbox"
                    checked={song.playable && Boolean(sel?.selected)}
                    disabled={!song.playable || busy}
                    onChange={() => onToggle(key)}
                    className="h-3.5 w-3.5 shrink-0 accent-primary"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs text-foreground" title={`${song.name} - ${song.artists}`}>
                      {song.name}
                      {song.artists && (
                        <span className="text-muted-foreground"> - {song.artists}</span>
                      )}
                    </span>
                  </span>
                  {song.vip && (
                    <span
                      data-stf-netease-vip
                      title={t("netease.parse.vipHint")}
                      className="shrink-0 rounded border border-honey/40 bg-honey/15 px-1 py-px text-[9px] font-bold text-honey"
                    >
                      {t("netease.parse.vip")}
                    </span>
                  )}
                  {song.duration > 0 && (
                    <span className="tabular shrink-0 font-mono text-[10px] text-muted-foreground">
                      {formatClock(song.duration)}
                    </span>
                  )}
                </label>
                {song.playable && (
                  <button
                    type="button"
                    data-stf-netease-mode={song.id}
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
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
