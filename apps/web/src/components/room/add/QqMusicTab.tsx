import { AlertTriangle, Loader2, Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { t } from "@/i18n";
import type { QqResolveResponse, QqSearchItem, QqSong } from "@/lib/api";
import { compatibilityWarning } from "@/lib/media-compat";
import {
  QQMusicParsePanel,
  qqMusicSelectionKey,
} from "../QQMusicParsePanel";
import { QqSearchPanel } from "../SearchResultPanels";
import type { useMusicSource } from "./useMusicSource";

type QqSource = ReturnType<
  typeof useMusicSource<QqSong, QqResolveResponse, QqSearchItem>
>;

export function QqMusicTab({
  source,
  busy,
}: {
  source: QqSource;
  busy: boolean;
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="file-add-qq">{t("qqmusic.parse.inputLabel")}</Label>
        <div className="flex items-center gap-2">
          <Input
            id="file-add-qq"
            value={source.input}
            onChange={(e) => source.updateInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void source.parse();
              }
            }}
            placeholder={t("qqmusic.parse.placeholder")}
            inputMode="url"
            maxLength={2048}
            className="flex-1"
          />
          <Button
            type="button"
            variant="secondary"
            className="shrink-0"
            disabled={busy || source.loading}
            onClick={() => void source.parse()}
          >
            {source.loading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Search className="h-4 w-4" />
            )}
            {t("qqmusic.parse.button")}
          </Button>
        </div>
      </div>
      {compatibilityWarning(source.input) && (
        <p data-stf-compat-warning className="flex items-start gap-1.5 rounded-lg border border-honey/30 bg-honey/10 px-2.5 py-1.5 text-[11px] leading-relaxed text-honey">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{t("media.compat.warning")}；{t("media.compat.hint")}</span>
        </p>
      )}
      {source.info ? (
        <>
          {source.search && (
            <div className="flex justify-start">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 gap-1.5"
                onClick={source.backToSearch}
              >
                {t("search.backToResults")}
              </Button>
            </div>
          )}
          <QQMusicParsePanel
            info={source.info}
            loading={source.loading}
            error={source.error}
            busy={busy}
            batchMode={source.batchMode}
            onBatchModeChange={source.changeBatchMode}
            selections={source.selections}
            songs={source.info.songs ?? []}
            onToggle={source.toggle}
            onToggleAll={source.toggleAll}
            onToggleMode={source.toggleMode}
            onRetry={() => void source.parse()}
          />
        </>
      ) : source.search ? (
        <QqSearchPanel
          query={source.search.query}
          type={source.search.type}
          items={source.search.items}
          hasMore={source.search.hasMore}
          loading={source.loading}
          loadingMore={source.searchLoadingMore}
          error={source.error}
          busy={busy}
          selections={source.selections}
          batchMode={source.batchMode}
          addingKey={source.addingKey}
          onTypeChange={source.changeSearchType}
          onBatchModeChange={source.changeBatchMode}
          onToggleSong={(song) => source.toggle(qqMusicSelectionKey(song.mid))}
          onToggleMode={(song) => source.toggleMode(qqMusicSelectionKey(song.mid))}
          onOpenPlaylist={(id) => source.openPlaylist(id)}
          onAddPlay={(song) => void source.addPlaySearchSong(song)}
          onLoadMore={source.loadMore}
          onRetry={() => void source.parse()}
        />
      ) : (
        <QQMusicParsePanel
          info={null}
          loading={source.loading}
          error={source.error}
          busy={busy}
          batchMode={source.batchMode}
          onBatchModeChange={source.changeBatchMode}
          selections={source.selections}
          songs={[]}
          onToggle={source.toggle}
          onToggleAll={source.toggleAll}
          onToggleMode={source.toggleMode}
          onRetry={() => void source.parse()}
        />
      )}
    </div>
  );
}
