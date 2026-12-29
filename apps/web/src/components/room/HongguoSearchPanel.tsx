import { useState } from "react";
import { Link } from "react-router-dom";
import {
  ChevronDown,
  ChevronRight,
  Film,
  Loader2,
  Lock,
  Play,
  RefreshCw,
  Search,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { t } from "@/i18n";
import type {
  HongguoDrama,
  HongguoEpisode,
  HongguoEpisodesResponse,
} from "@/lib/api";
import { formatClock } from "@/lib/sync-engine";
import { cn } from "@/lib/utils";

export interface HongguoEpisodeSelection {
  selected: boolean;
}

export interface HongguoDetailState {
  loading: boolean;
  error: string | null;
  data: HongguoEpisodesResponse | null;
}

export function hongguoEpisodeKey(dramaId: string, episodeId: string): string {
  return `${dramaId}:${episodeId}`;
}

/** Build "剧名 第N集" within the 80-character name limit, keeping the episode suffix. */
export function hongguoItemName(dramaTitle: string, episodeNumber: number): string {
  const suffix = ` 第${episodeNumber}集`;
  const cleaned = (dramaTitle || "").trim() || "红果短剧";
  const maxBase = Math.max(1, 80 - Array.from(suffix).length);
  const base = Array.from(cleaned).slice(0, maxBase).join("");
  return `${base}${suffix}`;
}

/** Normalized page address stored in room files for Hongguo items. */
export function hongguoPageUrl(dramaId: string, episodeId: string): string {
  return `https://www.hongguo.com/drama/${encodeURIComponent(dramaId)}?episode=${encodeURIComponent(episodeId)}`;
}

function coverSrc(cover?: string | null): string {
  if (!cover) return "";
  return cover.replace(/^http:\/\//i, "https://");
}

function DramaCover({ cover }: { cover?: string | null }) {
  const [failed, setFailed] = useState(false);
  const src = failed ? "" : coverSrc(cover);
  if (!src) {
    return (
      <span className="flex h-14 w-10 shrink-0 items-center justify-center rounded border border-white/10 bg-white/[0.03] text-muted-foreground">
        <Film className="h-4 w-4" />
      </span>
    );
  }
  return (
    <img
      src={src}
      alt=""
      referrerPolicy="no-referrer"
      loading="lazy"
      onError={() => setFailed(true)}
      className="h-14 w-10 shrink-0 rounded border border-white/10 object-cover"
    />
  );
}

function SearchStateMessage({
  loading,
  error,
  empty,
  onRetry,
}: {
  loading?: boolean;
  error?: string | null;
  empty?: boolean;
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
          <Button type="button" size="sm" variant="outline" onClick={onRetry}>
            <RefreshCw className="h-3.5 w-3.5" />
            {t("hongguo.parse.retry")}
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
  onClick,
}: {
  loading: boolean;
  onClick: () => void;
}) {
  return (
    <div className="flex justify-center">
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-8 gap-1.5"
        disabled={loading}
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

function EpisodeActionButton({
  pending,
  disabled,
  label,
  title,
  testId,
  onClick,
}: {
  pending: boolean;
  disabled: boolean;
  label: string;
  title: string;
  testId?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={pending || disabled}
      onClick={onClick}
      title={title}
      aria-label={label}
      data-stf-hongguo-add-play={testId}
      className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-primary/35 bg-primary/10 px-1.5 text-[10px] font-semibold text-primary transition-colors hover:bg-primary/20 disabled:cursor-default disabled:opacity-45"
    >
      {pending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
      {label}
    </button>
  );
}

function EpisodeRow({
  dramaId,
  episode,
  selected,
  addingKey,
  busy,
  onToggleEpisode,
  onAddPlay,
}: {
  dramaId: string;
  episode: HongguoEpisode;
  selected: boolean;
  addingKey: string | null;
  busy: boolean;
  onToggleEpisode: (dramaId: string, episode: HongguoEpisode) => void;
  onAddPlay: (dramaId: string, episode: HongguoEpisode) => void;
}) {
  const key = hongguoEpisodeKey(dramaId, episode.id);
  const locked = episode.locked;
  const pending = addingKey === `hongguo:${key}`;
  return (
    <div
      data-stf-hongguo-episode={key}
      data-stf-search-row={`hongguo-episode:${key}`}
      className={cn(
        "flex items-center gap-2 border-b border-white/5 px-2.5 py-1.5 last:border-b-0",
        locked && "opacity-55",
      )}
    >
      <input
        type="checkbox"
        checked={!locked && selected}
        disabled={locked || busy}
        onChange={() => onToggleEpisode(dramaId, episode)}
        aria-label={t("hongguo.parse.episode", { number: episode.number })}
        className="h-3.5 w-3.5 shrink-0 accent-primary disabled:cursor-default"
      />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 truncate text-xs font-medium text-foreground">
          <span className="truncate">
            {t("hongguo.parse.episode", { number: episode.number })}
            {episode.title ? ` · ${episode.title}` : ""}
          </span>
          {locked && (
            <span
              title={t("hongguo.parse.lockedHint")}
              className="inline-flex shrink-0 items-center gap-0.5 rounded border border-white/15 bg-white/[0.06] px-1 py-px text-[9px] font-semibold text-muted-foreground"
            >
              <Lock className="h-2.5 w-2.5" />
              {t("hongguo.parse.locked")}
            </span>
          )}
        </p>
      </div>
      {episode.duration > 0 && (
        <span className="tabular shrink-0 font-mono text-[10px] text-muted-foreground">
          {formatClock(episode.duration)}
        </span>
      )}
      <EpisodeActionButton
        pending={pending}
        disabled={locked || busy}
        label={t("search.addAndPlay")}
        title={locked ? t("hongguo.parse.lockedHint") : t("search.addAndPlay")}
        testId={key}
        onClick={() => onAddPlay(dramaId, episode)}
      />
    </div>
  );
}

function EpisodeList({
  dramaId,
  detail,
  selections,
  addingKey,
  busy,
  onRetryEpisodes,
  onToggleEpisode,
  onToggleAllEpisodes,
  onAddPlay,
}: {
  dramaId: string;
  detail: HongguoDetailState | undefined;
  selections: Record<string, HongguoEpisodeSelection>;
  addingKey: string | null;
  busy: boolean;
  onRetryEpisodes: (dramaId: string) => void;
  onToggleEpisode: (dramaId: string, episode: HongguoEpisode) => void;
  onToggleAllEpisodes: (dramaId: string, episodes: HongguoEpisode[], select: boolean) => void;
  onAddPlay: (dramaId: string, episode: HongguoEpisode) => void;
}) {
  if (!detail || detail.loading) {
    return (
      <div className="flex items-center justify-center gap-2 px-3 py-4 text-[11px] text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
        {t("hongguo.parse.loadingEpisodes")}
      </div>
    );
  }
  if (detail.error) {
    return (
      <div className="flex flex-col items-center gap-2 px-3 py-4 text-center">
        <p className="text-[11px] font-medium text-danger-ink">{detail.error}</p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => onRetryEpisodes(dramaId)}
        >
          <RefreshCw className="h-3.5 w-3.5" />
          {t("hongguo.parse.retry")}
        </Button>
      </div>
    );
  }
  const episodes = detail.data?.episodes ?? [];
  if (episodes.length === 0) {
    return (
      <p className="px-3 py-4 text-center text-[11px] text-muted-foreground">
        {t("hongguo.parse.episodesEmpty")}
      </p>
    );
  }
  const playable = episodes.filter((episode) => !episode.locked);
  const allSelected =
    playable.length > 0 &&
    playable.every((episode) => selections[hongguoEpisodeKey(dramaId, episode.id)]?.selected);
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 pb-1.5">
        <span className="text-[11px] font-semibold text-muted-foreground">
          {t("hongguo.parse.episodesList", { count: episodes.length })}
        </span>
        {playable.length > 0 && (
          <button
            type="button"
            data-stf-hongguo-select-all={dramaId}
            onClick={() => onToggleAllEpisodes(dramaId, playable, !allSelected)}
            title={t("hongguo.parse.selectAllHint")}
            className="h-6 shrink-0 cursor-pointer rounded-md border border-white/10 bg-white/[0.03] px-2 text-[10px] font-semibold text-muted-foreground transition-colors hover:border-white/25 hover:text-foreground"
          >
            {allSelected ? t("hongguo.parse.clearAll") : t("hongguo.parse.selectAll")}
          </button>
        )}
      </div>
      <div
        className="max-h-56 overflow-y-auto rounded-lg border border-white/8 bg-white/[0.02]"
        data-stf-hongguo-episodes={dramaId}
      >
        {episodes.map((episode) => {
          const key = hongguoEpisodeKey(dramaId, episode.id);
          return (
            <EpisodeRow
              key={episode.id}
              dramaId={dramaId}
              episode={episode}
              selected={Boolean(selections[key]?.selected)}
              addingKey={addingKey}
              busy={busy}
              onToggleEpisode={onToggleEpisode}
              onAddPlay={onAddPlay}
            />
          );
        })}
      </div>
    </>
  );
}

export interface HongguoSearchPanelProps {
  input: string;
  query: string;
  urlUnsupported: boolean;
  items: HongguoDrama[];
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  loadMoreError: string | null;
  busy: boolean;
  details: Record<string, HongguoDetailState>;
  expandedDramaId: string | null;
  selections: Record<string, HongguoEpisodeSelection>;
  addingKey: string | null;
  onInputChange: (value: string) => void;
  onSearch: () => void;
  onToggleDrama: (drama: HongguoDrama) => void;
  onRetryEpisodes: (dramaId: string) => void;
  onToggleEpisode: (dramaId: string, episode: HongguoEpisode) => void;
  onToggleAllEpisodes: (dramaId: string, episodes: HongguoEpisode[], select: boolean) => void;
  onAddPlay: (dramaId: string, episode: HongguoEpisode) => void;
  onLoadMore: () => void;
  onRetryLoadMore: () => void;
  onRetry: () => void;
}

/** Hongguo short-drama keyword search panel inside the add-media dialog. */
export function HongguoSearchPanel({
  input,
  query,
  urlUnsupported,
  items,
  hasMore,
  loading,
  loadingMore,
  error,
  loadMoreError,
  busy,
  details,
  expandedDramaId,
  selections,
  addingKey,
  onInputChange,
  onSearch,
  onToggleDrama,
  onRetryEpisodes,
  onToggleEpisode,
  onToggleAllEpisodes,
  onAddPlay,
  onLoadMore,
  onRetryLoadMore,
  onRetry,
}: HongguoSearchPanelProps) {
  const selectedCount = items.reduce((count, drama) => {
    const episodes = details[drama.id]?.data?.episodes ?? [];
    return (
      count +
      episodes.filter(
        (episode) =>
          !episode.locked &&
          selections[hongguoEpisodeKey(drama.id, episode.id)]?.selected,
      ).length
    );
  }, 0);
  return (
    <div className="flex flex-col gap-3" data-stf-hongguo-search>
      <p
        data-stf-hongguo-bind-hint
        className="flex flex-wrap items-center gap-x-1 rounded-lg border border-primary/20 bg-primary/[0.06] px-2.5 py-1.5 text-[11px] leading-relaxed text-muted-foreground"
      >
        <span>{t("hongguo.parse.bindHintPrefix")}</span>
        <Link
          to="/settings?tab=bindings"
          className="font-semibold text-primary underline-offset-2 hover:underline"
        >
          {t("hongguo.parse.bindHintLink")}
        </Link>
        <span>{t("hongguo.parse.bindHintSuffix")}</span>
      </p>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="file-add-hongguo-query">{t("hongguo.parse.inputLabel")}</Label>
        <div className="flex items-center gap-2">
          <Input
            id="file-add-hongguo-query"
            data-stf-hongguo-query-input
            value={input}
            onChange={(e) => onInputChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                onSearch();
              }
            }}
            placeholder={t("hongguo.parse.placeholder")}
            className="flex-1"
          />
          <Button
            type="button"
            variant="secondary"
            className="shrink-0"
            disabled={busy || loading}
            onClick={onSearch}
          >
            {loading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Search className="h-4 w-4" />
            )}
            {t("hongguo.parse.button")}
          </Button>
        </div>
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          {t("hongguo.parse.hint")}
        </p>
      </div>

      {urlUnsupported && (
        <p
          data-stf-hongguo-url-hint
          role="alert"
          className="flex items-start gap-1.5 rounded-lg border border-honey/30 bg-honey/10 px-2.5 py-1.5 text-[11px] leading-relaxed text-honey"
        >
          {t("hongguo.parse.urlUnsupported")}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className="text-[11px] text-muted-foreground">
          {t("search.selectedCount", { count: selectedCount })}
        </span>
      </div>

      <SearchStateMessage loading={loading} error={error} onRetry={onRetry} />

      {!loading && !error && items.length > 0 && (
        <>
          <div
            className="max-h-64 overflow-y-auto rounded-xl border border-white/8 bg-white/[0.02]"
            data-stf-search-list
            data-stf-hongguo-list
          >
            {items.map((drama) => {
              const expanded = expandedDramaId === drama.id;
              return (
                <div
                  key={drama.id}
                  data-stf-search-row={`hongguo:${drama.id}`}
                  data-stf-hongguo-drama={drama.id}
                  className="border-b border-white/5 last:border-b-0"
                >
                  <button
                    type="button"
                    onClick={() => onToggleDrama(drama)}
                    aria-expanded={expanded}
                    className="flex w-full cursor-pointer items-start gap-2 px-2.5 py-2 text-left transition-colors hover:bg-white/[0.03]"
                  >
                    <DramaCover cover={drama.cover} />
                    <span className="min-w-0 flex-1">
                      <span
                        className="block truncate text-xs font-medium text-foreground"
                        title={drama.title}
                      >
                        {drama.title}
                      </span>
                      <span className="mt-0.5 block text-[10px] text-muted-foreground">
                        {t("hongguo.parse.totalEpisodes", {
                          count: drama.totalEpisodes ?? 0,
                        })}
                      </span>
                      {drama.description && (
                        <span className="mt-1 line-clamp-2 block text-[10px] leading-relaxed text-muted-foreground">
                          {drama.description}
                        </span>
                      )}
                      {drama.tags && drama.tags.length > 0 && (
                        <span className="mt-1 flex flex-wrap gap-1">
                          {drama.tags.map((tag) => (
                            <span
                              key={tag}
                              className="rounded border border-primary/20 bg-primary/[0.08] px-1 py-px text-[9px] font-medium text-primary"
                            >
                              {tag}
                            </span>
                          ))}
                        </span>
                      )}
                    </span>
                    <span className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-primary/35 bg-primary/10 px-1.5 text-[10px] font-semibold text-primary transition-colors hover:bg-primary/20">
                      {expanded ? (
                        <ChevronDown className="h-3 w-3" />
                      ) : (
                        <ChevronRight className="h-3 w-3" />
                      )}
                      {expanded
                        ? t("hongguo.parse.closeEpisodes")
                        : t("hongguo.parse.openEpisodes")}
                    </span>
                  </button>
                  {expanded && (
                    <div className="border-t border-white/5 bg-black/10 px-2.5 py-1.5">
                      <EpisodeList
                        dramaId={drama.id}
                        detail={details[drama.id]}
                        selections={selections}
                        addingKey={addingKey}
                        busy={busy}
                        onRetryEpisodes={onRetryEpisodes}
                        onToggleEpisode={onToggleEpisode}
                        onToggleAllEpisodes={onToggleAllEpisodes}
                        onAddPlay={onAddPlay}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {loadMoreError ? (
            <div
              data-stf-hongguo-loadmore-error
              className="flex flex-col items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-center"
            >
              <p className="text-xs font-medium text-danger-ink">{loadMoreError}</p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={loadingMore}
                onClick={onRetryLoadMore}
              >
                {loadingMore ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                {t("hongguo.parse.retry")}
              </Button>
            </div>
          ) : (
            hasMore && <LoadMoreButton loading={loadingMore} onClick={onLoadMore} />
          )}
        </>
      )}

      {!loading && !error && query && items.length === 0 && <SearchStateMessage empty />}
      <p className="sr-only">{query}</p>
    </div>
  );
}
