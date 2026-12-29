import { Globe, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { IPTV_DEFAULT_URL, type useIptvSource } from "./useIptvSource";

type IptvSource = ReturnType<typeof useIptvSource>;

export function IptvTab({
  source,
  busy,
}: {
  source: IptvSource;
  busy: boolean;
}) {
  return (
    <div className="flex flex-col gap-3" data-stf-iptv-panel>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="iptv-playlist-url">{t("iptv.sourceLabel")}</Label>
        <div className="flex items-center gap-2">
          <Input
            id="iptv-playlist-url"
            value={source.source}
            onChange={(e) => source.setSource(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                source.loadIptvSource();
              }
            }}
            placeholder={IPTV_DEFAULT_URL}
            inputMode="url"
            maxLength={2048}
            className="flex-1 text-xs"
          />
          <Button
            type="button"
            variant="secondary"
            className="shrink-0"
            disabled={busy || source.loading}
            onClick={source.loadIptvSource}
          >
            {source.loading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Globe className="h-4 w-4" />
            )}
            {t("iptv.load")}
          </Button>
        </div>
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          {t("iptv.hint")}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={source.query}
          onChange={(e) => source.setQuery(e.target.value)}
          placeholder={t("iptv.search")}
          className="h-9 min-w-[160px] flex-1 text-[13px]"
        />
        <select
          value={source.group}
          onChange={(e) => source.setGroup(e.target.value)}
          aria-label={t("iptv.groupLabel")}
          className="h-9 max-w-[180px] cursor-pointer rounded-lg border border-white/10 bg-white/[0.03] px-2.5 text-[13px] text-foreground outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30"
        >
          <option value="">{t("iptv.allGroups")}</option>
          {source.groups.map((g) => (
            <option key={g} value={g}>
              {g}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-muted-foreground">
          {t("iptv.batchMode")}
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
            aria-pressed={source.batchMode === value}
            disabled={busy}
            onClick={() => source.setBatchMode(value)}
            className={cn(
              "h-7 cursor-pointer rounded-lg border px-2.5 text-[11px] font-semibold transition-colors",
              source.batchMode === value
                ? "border-primary/60 bg-primary/20 text-primary"
                : "border-white/10 bg-white/[0.03] text-muted-foreground hover:border-white/25 hover:text-foreground",
            )}
          >
            {t(key)}
          </button>
        ))}
      </div>

      {source.loading ? (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-white/8 bg-white/[0.02] px-4 py-6 text-xs text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin text-primary" />
          {t("iptv.loading")}
        </div>
      ) : source.error ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-5 text-center">
          <p className="text-xs font-medium text-danger-ink">{source.error}</p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={source.loadIptvSource}
          >
            {t("iptv.retry")}
          </Button>
        </div>
      ) : source.items.length === 0 ? (
        <p className="rounded-xl border border-white/8 bg-white/[0.02] px-4 py-5 text-center text-xs text-muted-foreground">
          {t("iptv.empty")}
        </p>
      ) : (
        <>
          <div
            className="max-h-[min(46vh,480px)] overflow-y-auto rounded-xl border border-white/8 bg-white/[0.02]"
            data-stf-iptv-list
          >
            {source.items.map((channel, idx) => (
              <label
                key={`${channel.url}-${idx}`}
                data-stf-iptv-row="true"
                className="flex cursor-pointer items-center gap-2 border-b border-white/5 px-3 py-2 last:border-b-0"
              >
                <input
                  type="checkbox"
                  checked={Boolean(source.selected[channel.url])}
                  disabled={busy}
                  onChange={() => source.toggle(channel)}
                  className="h-4 w-4 shrink-0 accent-primary"
                />
                <span
                  className="min-w-0 flex-1 truncate text-[13px] text-foreground"
                  title={channel.name}
                >
                  {channel.name}
                </span>
                {channel.group && (
                  <span className="shrink-0 rounded bg-white/[0.06] px-1 py-px text-[9px] text-muted-foreground">
                    {channel.group}
                  </span>
                )}
              </label>
            ))}
          </div>
          <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <span className="tabular">
              {t("iptv.count", { shown: source.items.length, total: source.total })}
            </span>
            {source.items.length < source.total && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7"
                disabled={source.loadingMore || busy}
                onClick={source.loadMore}
              >
                {source.loadingMore && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                {t("iptv.loadMore")}
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
