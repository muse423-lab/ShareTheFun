import { isHongguoUrlInput } from "@/lib/add-source-input";
import { HongguoSearchPanel } from "../HongguoSearchPanel";
import type { useHongguoSource } from "./useHongguoSource";

type HongguoSource = ReturnType<typeof useHongguoSource>;

export function HongguoTab({
  source,
  busy,
}: {
  source: HongguoSource;
  busy: boolean;
}) {
  return (
    <HongguoSearchPanel
      input={source.input}
      query={source.search?.query ?? ""}
      urlUnsupported={isHongguoUrlInput(source.input)}
      items={source.search?.items ?? []}
      hasMore={Boolean(source.search?.hasMore) && (source.search?.page ?? 0) < 50}
      loading={source.loading}
      loadingMore={source.loadingMore}
      error={source.error}
      loadMoreError={source.loadMoreError}
      busy={busy}
      details={source.details}
      expandedDramaId={source.expandedId}
      selections={source.selections}
      addingKey={source.addingKey}
      onInputChange={source.updateInput}
      onSearch={source.searchClick}
      onToggleDrama={source.toggleDrama}
      onRetryEpisodes={(dramaId) => void source.loadEpisodes(dramaId)}
      onToggleEpisode={source.toggleEpisode}
      onToggleAllEpisodes={source.toggleAllEpisodes}
      onAddPlay={(dramaId, episode) => void source.addPlay(dramaId, episode)}
      onLoadMore={source.loadMore}
      onRetryLoadMore={source.retryLoadMore}
      onRetry={source.retrySearch}
    />
  );
}
