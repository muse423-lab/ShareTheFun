import type { ReactNode } from "react";
import {
  Disc3,
  FileVideo,
  Headphones,
  ListMusic,
  Loader2,
  Play,
  Radio,
  RefreshCw,
  Search,
  Tv,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import type {
  BilibiliSearchItem,
  NeteaseSearchItem,
  NeteaseSong,
  QqSearchItem,
  QqSong,
} from "@/lib/api";
import { formatClock } from "@/lib/sync-engine";
import { cn } from "@/lib/utils";
import type { BilibiliSelection, LinkPlaybackMode } from "./BilibiliParsePanel";

export type BilibiliSearchType = "all" | "video" | "bangumi" | "live";
export type MusicSearchType = "song" | "playlist";

function SearchTabs<T extends string>({
  value,
  options,
  onChange,
  disabled,
}: {
  value: T;
  options: readonly [T, string][];
  onChange: (next: T) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map(([key, label]) => (
        <button
          key={key}
          type="button"
          disabled={disabled}
          aria-pressed={value === key}
          onClick={() => onChange(key)}
          className={cn(
            "h-7 cursor-pointer rounded-lg border px-2.5 text-[11px] font-semibold transition-colors disabled:cursor-default disabled:opacity-60",
            value === key
              ? "border-primary/60 bg-primary/20 text-primary"
              : "border-white/10 bg-white/[0.03] text-muted-foreground hover:border-white/25 hover:text-foreground",
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function SearchStateMessage({
  loading,
  error,
  empty,
  busy = false,
  onRetry,
}: {
  loading?: boolean;
  error?: string | null;
  empty?: boolean;
  busy?: boolean;
  onRetry?: () => void;
}) {
  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 rounded-xl border border-white/8 bg-white/[0.02] px-4 py-6 text-xs text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin text-primary" />
        {t("search.loading")}
      </div>
    );
  }
  if (error) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-5 text-center">
        <p className="text-xs font-medium text-danger-ink">{error}</p>
        {onRetry && (
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onRetry}>
            <RefreshCw className="h-3.5 w-3.5" />
            {t("qqmusic.parse.retry")}
          </Button>
        )}
      </div>
    );
  }
  if (empty) {
    return (
      <p className="rounded-xl border border-white/8 bg-white/[0.02] px-4 py-5 text-center text-xs text-muted-foreground">
        {t("search.empty")}
      </p>
    );
  }
  return null;
}

function LoadMoreButton({
  loading,
  busy = false,
  onClick,
}: {
  loading: boolean;
  busy?: boolean;
  onClick: () => void;
}) {
  return (
    <div className="flex justify-center">
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-8 gap-1.5"
        disabled={loading || busy}
        onClick={onClick}
      >
        {loading ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <Search className="h-3.5 w-3.5" />
        )}
        {loading ? t("search.loadingMore") : t("search.loadMore")}
      </Button>
    </div>
  );
}

function DefaultPlaybackModeSelector({
  value,
  disabled = false,
  onChange,
}: {
  value: LinkPlaybackMode;
  disabled?: boolean;
  onChange: (next: LinkPlaybackMode) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2" data-stf-search-batch-mode>
      <span className="text-[11px] font-medium text-muted-foreground">
        {t("search.batchMode")}
      </span>
      {(
        [
          ["proxy", "room.files.linkMode.proxy"],
          ["direct", "room.files.linkMode.direct"],
        ] as const
      ).map(([mode, key]) => (
        <button
          key={mode}
          type="button"
          aria-pressed={value === mode}
          disabled={disabled}
          onClick={() => onChange(mode)}
          className={cn(
            "h-7 cursor-pointer rounded-lg border px-2.5 text-[11px] font-semibold transition-colors",
            value === mode
              ? "border-primary/60 bg-primary/20 text-primary"
              : "border-white/10 bg-white/[0.03] text-muted-foreground hover:border-white/25 hover:text-foreground",
          )}
        >
          {t(key)}
        </button>
      ))}
    </div>
  );
}

function ActionButton({
  pending,
  disabled = false,
  label,
  onClick,
}: {
  pending?: boolean;
  disabled?: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={pending || disabled}
      onClick={onClick}
      title={label}
      className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-primary/35 bg-primary/10 px-1.5 text-[10px] font-semibold text-primary transition-colors hover:bg-primary/20 disabled:cursor-default disabled:opacity-50"
    >
      {pending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
      {label}
    </button>
  );
}

export interface BilibiliSearchPanelProps {
  query: string;
  type: BilibiliSearchType;
  items: BilibiliSearchItem[];
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  busy?: boolean;
  selected: Record<string, BilibiliSelection>;
  batchMode: LinkPlaybackMode;
  addingKey: string | null;
  onTypeChange: (next: BilibiliSearchType) => void;
  onBatchModeChange: (mode: LinkPlaybackMode) => void;
  onToggle: (item: BilibiliSearchItem) => void;
  onToggleMode: (item: BilibiliSearchItem) => void;
  onAddPlay: (item: BilibiliSearchItem) => void;
  onOpenBangumi: (item: BilibiliSearchItem) => void;
  onLoadMore: () => void;
  onRetry: () => void;
}

function biliItemKey(item: BilibiliSearchItem): string {
  if (item.kind === "video") return `video:${item.bvid ?? ""}`;
  if (item.kind === "live") return `live:${item.liveRoomId ?? ""}`;
  return `bangumi:${item.seasonId ?? ""}`;
}

/** Search result list for Bilibili inside the add-media dialog. */
export function BilibiliSearchPanel({
  query,
  type,
  items,
  hasMore,
  loading,
  loadingMore,
  error,
  busy = false,
  selected,
  batchMode,
  addingKey,
  onTypeChange,
  onBatchModeChange,
  onToggle,
  onToggleMode,
  onAddPlay,
  onOpenBangumi,
  onLoadMore,
  onRetry,
}: BilibiliSearchPanelProps) {
  const selectableCount = items.filter(
    (item) => item.kind !== "bangumi" && selected[biliItemKey(item)]?.selected,
  ).length;
  const hasSelectable = items.some((item) => item.kind !== "bangumi");
  return (
    <div className="flex flex-col gap-3" data-stf-bili-search>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SearchTabs
          value={type}
          options={[
            ["all", t("search.filter.all")],
            ["video", t("search.filter.video")],
            ["bangumi", t("search.filter.bangumi")],
            ["live", t("search.filter.live")],
          ]}
          onChange={onTypeChange}
          disabled={loading || busy}
        />
        <span className="text-[11px] text-muted-foreground">
          {t("search.selectedCount", { count: selectableCount })}
        </span>
      </div>

      <SearchStateMessage loading={loading} error={error} busy={busy} onRetry={onRetry} />
      {!loading && !error && items.length > 0 && (
        <>
          {hasSelectable && (
            <DefaultPlaybackModeSelector
              value={batchMode}
              disabled={busy}
              onChange={onBatchModeChange}
            />
          )}
          <div
            className="max-h-64 overflow-y-auto rounded-xl border border-white/8 bg-white/[0.02]"
            data-stf-search-list
          >
            {items.map((item) => {
              const key = biliItemKey(item);
              const isBangumi = item.kind === "bangumi";
              const sel = selected[key];
              const isSelected = Boolean(sel?.selected);
              const effective: LinkPlaybackMode = sel?.mode ?? batchMode;
              const typeLabel =
                item.kind === "video"
                  ? t("search.filter.video")
                  : item.kind === "bangumi"
                    ? t("search.filter.bangumi")
                    : t("search.filter.live");
              const TypeIcon =
                item.kind === "video" ? FileVideo : item.kind === "bangumi" ? Tv : Radio;
              return (
                <div
                  key={key}
                  data-stf-search-row={key}
                  className="flex items-center gap-2 border-b border-white/5 px-2.5 py-1.5 last:border-b-0"
                >
                  {!isBangumi && (
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => onToggle(item)}
                      className="h-3.5 w-3.5 shrink-0 accent-primary"
                    />
                  )}
                  {item.cover ? (
                    <img
                      src={item.cover.replace(/^http:\/\//i, "https://")}
                      alt=""
                      referrerPolicy="no-referrer"
                      loading="lazy"
                      className="h-8 w-8 shrink-0 rounded border border-white/10 object-cover"
                    />
                  ) : (
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded border border-white/10 bg-white/[0.03] text-muted-foreground">
                      <TypeIcon className="h-3.5 w-3.5" />
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <p
                      className="truncate text-xs font-medium text-foreground"
                      title={item.title}
                    >
                      {item.title}
                    </p>
                    <p className="truncate text-[10px] text-muted-foreground">
                      {typeLabel}
                      {item.author ? ` · ${item.author}` : ""}
                      {item.kind === "video" && item.duration
                        ? ` · ${formatClock(item.duration)}`
                        : ""}
                      {item.kind === "live" && item.online
                        ? ` · ${t("search.liveOnline", { count: item.online })}`
                        : ""}
                      {item.kind === "bangumi" && item.indexShow
                        ? ` · ${item.indexShow}`
                        : ""}
                    </p>
                  </div>
                  {isBangumi ? (
                    <button
                      type="button"
                      onClick={() => onOpenBangumi(item)}
                      className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-primary/35 bg-primary/10 px-1.5 text-[10px] font-semibold text-primary transition-colors hover:bg-primary/20"
                    >
                      {t("search.openEpisodes")}
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        data-stf-bili-search-mode={key}
                        onClick={() => onToggleMode(item)}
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
                      <ActionButton
                        pending={addingKey === `bili:${key}`}
                        disabled={busy}
                        label={t("search.addAndPlay")}
                        onClick={() => onAddPlay(item)}
                      />
                    </>
                  )}
                </div>
              );
            })}
          </div>
          {hasMore && (
            <LoadMoreButton loading={loadingMore} busy={busy} onClick={onLoadMore} />
          )}
        </>
      )}
      {!loading && !error && items.length === 0 && (
        <SearchStateMessage empty />
      )}
      <p className="sr-only">{query}</p>
    </div>
  );
}

function SongRow({
  title,
  subtitle,
  cover,
  vip,
  duration,
  selected,
  direct,
  pending,
  disabled = false,
  onToggle,
  onToggleMode,
  onAddPlay,
  icon,
}: {
  title: string;
  subtitle: string;
  cover?: string;
  vip?: boolean;
  duration?: number;
  selected: boolean;
  direct: boolean;
  pending: boolean;
  disabled?: boolean;
  onToggle: () => void;
  onToggleMode: () => void;
  onAddPlay: () => void;
  icon?: ReactNode;
}) {
  return (
    <div
      data-stf-search-row={title}
      className="flex items-center gap-2 border-b border-white/5 px-2.5 py-1.5 last:border-b-0"
    >
      <input
        type="checkbox"
        checked={selected}
        disabled={disabled}
        onChange={onToggle}
        className="h-3.5 w-3.5 shrink-0 accent-primary"
      />
      {cover ? (
        <img
          src={cover.replace(/^http:\/\//i, "https://")}
          alt=""
          referrerPolicy="no-referrer"
          loading="lazy"
          className="h-8 w-8 shrink-0 rounded border border-white/10 object-cover"
        />
      ) : (
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded border border-white/10 bg-white/[0.03] text-muted-foreground">
          {icon ?? <Headphones className="h-3.5 w-3.5" />}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 truncate text-xs font-medium text-foreground">
          <span className="truncate">{title}</span>
          {vip && (
            <span
              title={t("qqmusic.parse.vipHint")}
              className="shrink-0 rounded border border-honey/40 bg-honey/15 px-1 py-px text-[9px] font-bold text-honey"
            >
              {t("qqmusic.parse.vip")}
            </span>
          )}
        </p>
        <p className="truncate text-[10px] text-muted-foreground">{subtitle}</p>
      </div>
      {typeof duration === "number" && duration > 0 && (
        <span className="tabular shrink-0 font-mono text-[10px] text-muted-foreground">
          {formatClock(duration)}
        </span>
      )}
      <button
        type="button"
        disabled={disabled}
        onClick={onToggleMode}
        title={t(direct ? "room.files.linkMode.directHint" : "room.files.linkMode.proxyHint")}
        className={cn(
          "h-6 shrink-0 cursor-pointer rounded-md border px-1.5 text-[10px] font-semibold transition-colors",
          direct
            ? "border-sakura/50 bg-sakura/15 text-sakura"
            : "border-white/10 bg-white/[0.04] text-muted-foreground hover:border-primary/40 hover:text-primary",
        )}
      >
        {t(direct ? "room.files.linkMode.directShort" : "room.files.linkMode.proxyShort")}
      </button>
      <ActionButton
        pending={pending}
        disabled={disabled}
        label={t("search.addAndPlay")}
        onClick={onAddPlay}
      />
    </div>
  );
}

export function NeteaseSearchPanel({
  query,
  type,
  items,
  hasMore,
  loading,
  loadingMore,
  error,
  busy = false,
  selections,
  batchMode,
  addingKey,
  onTypeChange,
  onBatchModeChange,
  onToggleSong,
  onToggleMode,
  onOpenPlaylist,
  onAddPlay,
  onLoadMore,
  onRetry,
}: {
  query: string;
  type: MusicSearchType;
  items: NeteaseSearchItem[];
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  busy?: boolean;
  selections: Record<string, { selected: boolean; mode?: LinkPlaybackMode }>;
  batchMode: LinkPlaybackMode;
  addingKey: string | null;
  onTypeChange: (next: MusicSearchType) => void;
  onBatchModeChange: (mode: LinkPlaybackMode) => void;
  onToggleSong: (song: NeteaseSong) => void;
  onToggleMode: (song: NeteaseSong) => void;
  onOpenPlaylist: (id: number) => void;
  onAddPlay: (song: NeteaseSong) => void;
  onLoadMore: () => void;
  onRetry: () => void;
}) {
  const selectedCount = items.filter(
    (item) =>
      item.kind === "song" &&
      item.song &&
      selections[String(item.song.id)]?.selected,
  ).length;
  const hasSongs = items.some((item) => item.kind === "song" && item.song);
  return (
    <div className="flex flex-col gap-3" data-stf-netease-search>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SearchTabs
          value={type}
          options={[
            ["song", t("search.tab.songs")],
            ["playlist", t("search.tab.playlists")],
          ]}
          onChange={onTypeChange}
          disabled={loading || busy}
        />
        <span className="text-[11px] text-muted-foreground">
          {t("search.selectedCount", { count: selectedCount })}
        </span>
      </div>
      <SearchStateMessage loading={loading} error={error} busy={busy} onRetry={onRetry} />
      {!loading && !error && items.length > 0 && (
        <>
          {hasSongs && (
            <DefaultPlaybackModeSelector
              value={batchMode}
              disabled={busy}
              onChange={onBatchModeChange}
            />
          )}
          <div
            className="max-h-64 overflow-y-auto rounded-xl border border-white/8 bg-white/[0.02]"
            data-stf-search-list
          >
            {items.map((item) => {
              if (item.kind === "song" && item.song) {
                const song = item.song;
                const key = String(song.id);
                const sel = selections[key];
                const direct = (sel?.mode ?? batchMode) === "direct";
                return (
                  <SongRow
                    key={`s:${key}`}
                    title={song.name}
                    subtitle={song.artists}
                    cover={song.cover}
                    vip={song.vip}
                    duration={song.duration}
                    selected={Boolean(sel?.selected)}
                    direct={direct}
                    pending={addingKey === `netease:${key}`}
                    disabled={busy}
                    onToggle={() => onToggleSong(song)}
                    onToggleMode={() => onToggleMode(song)}
                    onAddPlay={() => onAddPlay(song)}
                  />
                );
              }
              if (item.kind === "playlist" && item.playlist) {
                const pl = item.playlist;
                return (
                  <div
                    key={`p:${pl.id}`}
                    data-stf-search-row={`playlist:${pl.id}`}
                    className="flex items-center gap-2 border-b border-white/5 px-2.5 py-1.5 last:border-b-0"
                  >
                    {pl.cover ? (
                      <img
                        src={pl.cover.replace(/^http:\/\//i, "https://")}
                        alt=""
                        referrerPolicy="no-referrer"
                        loading="lazy"
                        className="h-8 w-8 shrink-0 rounded border border-white/10 object-cover"
                      />
                    ) : (
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded border border-white/10 bg-white/[0.03] text-muted-foreground">
                        <ListMusic className="h-3.5 w-3.5" />
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-foreground" title={pl.name}>
                        {pl.name}
                      </p>
                      <p className="truncate text-[10px] text-muted-foreground">
                        {pl.creator ? `${pl.creator} · ` : ""}
                        {t("search.songCount", { count: pl.trackCount })}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenPlaylist(pl.id)}
                      className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-primary/35 bg-primary/10 px-1.5 text-[10px] font-semibold text-primary transition-colors hover:bg-primary/20"
                    >
                      {t("search.openSongs")}
                    </button>
                  </div>
                );
              }
              return null;
            })}
          </div>
          {hasMore && (
            <LoadMoreButton loading={loadingMore} busy={busy} onClick={onLoadMore} />
          )}
        </>
      )}
      {!loading && !error && items.length === 0 && <SearchStateMessage empty />}
      <p className="sr-only">{query}</p>
    </div>
  );
}

export function QqSearchPanel({
  query,
  type,
  items,
  hasMore,
  loading,
  loadingMore,
  error,
  busy = false,
  selections,
  batchMode,
  addingKey,
  onTypeChange,
  onBatchModeChange,
  onToggleSong,
  onToggleMode,
  onOpenPlaylist,
  onAddPlay,
  onLoadMore,
  onRetry,
}: {
  query: string;
  type: MusicSearchType;
  items: QqSearchItem[];
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  busy?: boolean;
  selections: Record<string, { selected: boolean; mode?: LinkPlaybackMode }>;
  batchMode: LinkPlaybackMode;
  addingKey: string | null;
  onTypeChange: (next: MusicSearchType) => void;
  onBatchModeChange: (mode: LinkPlaybackMode) => void;
  onToggleSong: (song: QqSong) => void;
  onToggleMode: (song: QqSong) => void;
  onOpenPlaylist: (id: string) => void;
  onAddPlay: (song: QqSong) => void;
  onLoadMore: () => void;
  onRetry: () => void;
}) {
  const selectedCount = items.filter(
    (item) =>
      item.kind === "song" &&
      item.song &&
      selections[item.song.mid]?.selected,
  ).length;
  const hasSongs = items.some((item) => item.kind === "song" && item.song);
  return (
    <div className="flex flex-col gap-3" data-stf-qqmusic-search>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SearchTabs
          value={type}
          options={[
            ["song", t("search.tab.songs")],
            ["playlist", t("search.tab.playlists")],
          ]}
          onChange={onTypeChange}
          disabled={loading || busy}
        />
        <span className="text-[11px] text-muted-foreground">
          {t("search.selectedCount", { count: selectedCount })}
        </span>
      </div>
      <SearchStateMessage loading={loading} error={error} busy={busy} onRetry={onRetry} />
      {!loading && !error && items.length > 0 && (
        <>
          {hasSongs && (
            <DefaultPlaybackModeSelector
              value={batchMode}
              disabled={busy}
              onChange={onBatchModeChange}
            />
          )}
          <div
            className="max-h-64 overflow-y-auto rounded-xl border border-white/8 bg-white/[0.02]"
            data-stf-search-list
          >
            {items.map((item) => {
              if (item.kind === "song" && item.song) {
                const song = item.song;
                const key = song.mid;
                const sel = selections[key];
                const direct = (sel?.mode ?? batchMode) === "direct";
                return (
                  <SongRow
                    key={`s:${key}`}
                    title={song.name}
                    subtitle={song.artists}
                    cover={song.cover}
                    vip={song.vip}
                    duration={song.duration}
                    selected={Boolean(sel?.selected)}
                    direct={direct}
                    pending={addingKey === `qq:${key}`}
                    disabled={busy}
                    onToggle={() => onToggleSong(song)}
                    onToggleMode={() => onToggleMode(song)}
                    onAddPlay={() => onAddPlay(song)}
                    icon={<Disc3 className="h-3.5 w-3.5" />}
                  />
                );
              }
              if (item.kind === "playlist" && item.playlist) {
                const pl = item.playlist;
                return (
                  <div
                    key={`p:${pl.id}`}
                    data-stf-search-row={`playlist:${pl.id}`}
                    className="flex items-center gap-2 border-b border-white/5 px-2.5 py-1.5 last:border-b-0"
                  >
                    {pl.cover ? (
                      <img
                        src={pl.cover.replace(/^http:\/\//i, "https://")}
                        alt=""
                        referrerPolicy="no-referrer"
                        loading="lazy"
                        className="h-8 w-8 shrink-0 rounded border border-white/10 object-cover"
                      />
                    ) : (
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded border border-white/10 bg-white/[0.03] text-muted-foreground">
                        <ListMusic className="h-3.5 w-3.5" />
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-foreground" title={pl.name}>
                        {pl.name}
                      </p>
                      <p className="truncate text-[10px] text-muted-foreground">
                        {pl.creator ? `${pl.creator} · ` : ""}
                        {t("search.songCount", { count: pl.songCount })}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenPlaylist(pl.id)}
                      className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-primary/35 bg-primary/10 px-1.5 text-[10px] font-semibold text-primary transition-colors hover:bg-primary/20"
                    >
                      {t("search.openSongs")}
                    </button>
                  </div>
                );
              }
              return null;
            })}
          </div>
          {hasMore && (
            <LoadMoreButton loading={loadingMore} busy={busy} onClick={onLoadMore} />
          )}
        </>
      )}
      {!loading && !error && items.length === 0 && <SearchStateMessage empty />}
      <p className="sr-only">{query}</p>
    </div>
  );
}
