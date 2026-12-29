import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Loader2, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import type { BilibiliResolveResponse } from "@/lib/api";
import { formatClock } from "@/lib/sync-engine";
import { cn } from "@/lib/utils";

export type LinkPlaybackMode = "proxy" | "direct";

export interface BilibiliCandidate {
  key: string;
  bvid: string;
  cid: number;
  title: string;
  duration: number;
  page: number;
  /** True for a VIP (大会员 / 付费) bangumi episode. */
  vip?: boolean;
  /** True for a Bilibili live room candidate. */
  isLive?: boolean;
  liveRoomId?: number;
}

export interface BilibiliSelection {
  selected: boolean;
  /** Per-item override; omitted means inherit the panel's batch mode. */
  mode?: LinkPlaybackMode;
}

export function bilibiliCandidateKey(bvid: string, cid: number): string {
  return `${bvid}:${cid}`;
}

/** Flatten a resolved video into "current video pages" and "collection episodes". */
export function bilibiliCandidatesFromResolve(info: BilibiliResolveResponse): {
  current: BilibiliCandidate[];
  season: BilibiliCandidate[];
} {
  if (info.kind === "live" && info.live) {
    const live = info.live;
    return {
      current: [
        {
          key: `live:${live.roomId}`,
          bvid: "",
          cid: 0,
          title: live.title || `直播间 ${live.roomId}`,
          duration: 0,
          page: 1,
          isLive: true,
          liveRoomId: live.roomId,
        },
      ],
      season: [],
    };
  }
  const current: BilibiliCandidate[] = (info.pages ?? [])
    .filter((p) => p.cid > 0)
    .map((p) => ({
      key: bilibiliCandidateKey(info.bvid, p.cid),
      bvid: info.bvid,
      cid: p.cid,
      title: p.title || info.title,
      duration: p.duration ?? 0,
      page: p.page || 1,
    }));

  if (info.kind === "bangumi") {
    // 番剧: every episode has its own bvid, so expose all of them in the main
    // list (the primary episode from pages is already included in season).
    const episodes: BilibiliCandidate[] = [];
    const seenEpisodes = new Set<string>();
    for (const ep of info.season?.episodes ?? []) {
      if (!ep.bvid || !ep.cid) continue;
      const key = bilibiliCandidateKey(ep.bvid, ep.cid);
      if (seenEpisodes.has(key)) continue;
      seenEpisodes.add(key);
      episodes.push({
        key,
        bvid: ep.bvid,
        cid: ep.cid,
        title: ep.title || info.title,
        duration: ep.duration ?? 0,
        page: ep.page || 1,
        vip: ep.vip,
      });
    }
    return { current: episodes.length > 0 ? episodes : current, season: [] };
  }

  const seen = new Set(current.map((c) => c.key));
  const season: BilibiliCandidate[] = [];
  for (const ep of info.season?.episodes ?? []) {
    if (!ep.bvid || !ep.cid) continue;
    const key = bilibiliCandidateKey(ep.bvid, ep.cid);
    if (seen.has(key)) continue;
    seen.add(key);
    season.push({
      key,
      bvid: ep.bvid,
      cid: ep.cid,
      title: ep.title || ep.bvid,
      duration: ep.duration ?? 0,
      page: ep.page || 1,
      vip: ep.vip,
    });
  }
  return { current, season };
}

interface CandidateListProps {
  candidates: BilibiliCandidate[];
  selections: Record<string, BilibiliSelection>;
  batchMode: LinkPlaybackMode;
  busy?: boolean;
  onToggle: (key: string) => void;
  onToggleAll: (keys: string[], select: boolean) => void;
  onToggleMode: (key: string) => void;
  testId?: string;
}

function CandidateList({
  candidates,
  selections,
  batchMode,
  busy = false,
  onToggle,
  onToggleAll,
  onToggleMode,
  testId,
}: CandidateListProps) {
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return candidates;
    return candidates.filter((c) => c.title.toLowerCase().includes(q));
  }, [candidates, query]);
  const allSelected = filtered.length > 0 && filtered.every((c) => selections[c.key]?.selected);

  if (candidates.length === 0) return null;

  return (
    <div className="flex flex-col gap-2" data-stf-bili-list={testId}>
      {candidates.length > 8 && (
        <div className="flex items-center gap-2">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("bilibili.parse.search")}
            className="h-8 flex-1 text-xs"
          />
          <button
            type="button"
            onClick={() =>
              onToggleAll(
                filtered.map((c) => c.key),
                !allSelected,
              )
            }
            className="h-8 shrink-0 cursor-pointer rounded-lg border border-white/10 bg-white/[0.03] px-2.5 text-[11px] font-semibold text-muted-foreground transition-colors hover:border-white/25 hover:text-foreground"
          >
            {allSelected ? t("bilibili.parse.clearAll") : t("bilibili.parse.selectAll")}
          </button>
        </div>
      )}
      <div className="max-h-[min(46vh,480px)] overflow-y-auto rounded-xl border border-white/8 bg-white/[0.02]">
        {filtered.length === 0 ? (
          <p className="px-3 py-4 text-center text-[11px] text-muted-foreground">
            {t("bilibili.parse.noMatch")}
          </p>
        ) : (
          filtered.map((c) => {
            const sel = selections[c.key];
            const effective: LinkPlaybackMode = sel?.mode ?? batchMode;
            return (
              <div
                key={c.key}
                data-stf-bili-row={c.key}
                className="flex items-center gap-2 border-b border-white/5 px-2.5 py-1.5 last:border-b-0"
              >
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={Boolean(sel?.selected)}
                    disabled={busy}
                    onChange={() => onToggle(c.key)}
                    className="h-3.5 w-3.5 shrink-0 accent-primary"
                  />
                  <span className="min-w-0 flex-1 truncate text-xs text-foreground" title={c.title}>
                    {c.title}
                  </span>
                  {c.vip && (
                    <span
                      data-stf-bili-vip
                      title={t("bilibili.parse.vipHint")}
                      className="shrink-0 rounded border border-honey/40 bg-honey/15 px-1 py-px text-[9px] font-bold text-honey"
                    >
                      {t("bilibili.parse.vip")}
                    </span>
                  )}
                  {c.duration > 0 && (
                    <span className="tabular shrink-0 font-mono text-[10px] text-muted-foreground">
                      {formatClock(c.duration)}
                    </span>
                  )}
                </label>
                <button
                  type="button"
                  data-stf-bili-mode={c.key}
                  disabled={busy}
                  onClick={() => onToggleMode(c.key)}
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

interface BilibiliParsePanelProps {
  info: BilibiliResolveResponse | null;
  loading: boolean;
  error: string | null;
  busy?: boolean;
  batchMode: LinkPlaybackMode;
  onBatchModeChange: (mode: LinkPlaybackMode) => void;
  selections: Record<string, BilibiliSelection>;
  current: BilibiliCandidate[];
  season: BilibiliCandidate[];
  onToggle: (key: string) => void;
  onToggleAll: (keys: string[], select: boolean) => void;
  onToggleMode: (key: string) => void;
  onRetry: () => void;
}

/** Bilibili parse result panel inside the add-media dialog. */
export function BilibiliParsePanel({
  info,
  loading,
  error,
  busy = false,
  batchMode,
  onBatchModeChange,
  selections,
  current,
  season,
  onToggle,
  onToggleAll,
  onToggleMode,
  onRetry,
}: BilibiliParsePanelProps) {
  const [seasonOpen, setSeasonOpen] = useState(false);

  if (loading) {
    return (
      <div
        className="flex items-center justify-center gap-2 rounded-xl border border-white/8 bg-white/[0.02] px-4 py-6 text-xs text-muted-foreground"
        data-stf-bili-panel
      >
        <Loader2 className="h-4 w-4 animate-spin text-primary" />
        {t("bilibili.parse.loading")}
      </div>
    );
  }

  if (error) {
    return (
      <div
        className="flex flex-col items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-5 text-center"
        data-stf-bili-panel
      >
        <p className="text-xs font-medium text-danger-ink">{error}</p>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onRetry}>
          <RefreshCw className="h-3.5 w-3.5" />
          {t("bilibili.parse.retry")}
        </Button>
      </div>
    );
  }

  if (!info) return null;

  return (
    <div className="flex flex-col gap-3" data-stf-bili-panel>
      <div className="flex items-start gap-3 rounded-xl border border-white/8 bg-white/[0.03] p-3">
        {info.cover && (
          <img
            src={info.cover.replace(/^http:\/\//i, "https://")}
            alt=""
            referrerPolicy="no-referrer"
            loading="eager"
            className="h-14 w-24 shrink-0 rounded-lg border border-white/10 object-cover"
          />
        )}
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-xs font-semibold leading-snug text-foreground">
            {info.title}
          </p>
          <p className="mt-1 flex flex-wrap items-center gap-x-1.5 truncate text-[11px] text-muted-foreground">
            <span>
              {info.kind === "bangumi"
                ? t("bilibili.parse.bangumiOwner", { name: info.owner || "—" })
                : t("bilibili.parse.owner", { name: info.owner || "—" })}
            </span>
            {info.kind === "live" && info.live ? (
              <>
                <span>
                  {info.live.liveStatus === 1
                    ? t("bilibili.parse.liveOn")
                    : t("bilibili.parse.liveOff")}
                </span>
                {info.live.online > 0 && (
                  <span>{t("bilibili.parse.online", { count: info.live.online })}</span>
                )}
                {info.live.areaName && <span>{info.live.areaName}</span>}
              </>
            ) : (
              <>
                {info.duration > 0 && <span>{formatClock(info.duration)}</span>}
                {info.season && (
                  <span>
                    {t(
                      info.kind === "bangumi"
                        ? "bilibili.parse.bangumiBadge"
                        : "bilibili.parse.seasonBadge",
                    )}
                  </span>
                )}
              </>
            )}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-muted-foreground">
          {t("bilibili.parse.batchMode")}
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

      {current.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <p className="text-[11px] font-semibold text-muted-foreground">
            {info.kind === "bangumi"
              ? current.length > 1
                ? t("bilibili.parse.episodesList", { count: current.length })
                : t("bilibili.parse.currentEpisode")
              : current.length > 1
                ? t("bilibili.parse.pages", { count: current.length })
                : info.kind === "live"
                  ? t("bilibili.parse.live")
                  : t("bilibili.parse.current")}
          </p>
          <CandidateList
            candidates={current}
            selections={selections}
            batchMode={batchMode}
            busy={busy}
            onToggle={onToggle}
            onToggleAll={onToggleAll}
            onToggleMode={onToggleMode}
            testId="current"
          />
        </div>
      )}

      {season.length > 0 && info.season && (
        <div className="flex flex-col gap-1.5">
          <button
            type="button"
            onClick={() => setSeasonOpen((v) => !v)}
            className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-white/8 bg-white/[0.03] px-2.5 py-2 text-left text-xs font-semibold text-foreground transition-colors hover:border-white/20"
          >
            {seasonOpen ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-primary" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-primary" />
            )}
            <span className="min-w-0 flex-1 truncate">
              {t("bilibili.parse.season", { title: info.season.title })}
            </span>
            <span className="tabular shrink-0 font-mono text-[10px] text-muted-foreground">
              {t("bilibili.parse.episodes", { count: info.season.total })}
            </span>
          </button>
          {seasonOpen && (
            <CandidateList
              candidates={season}
              selections={selections}
              batchMode={batchMode}
              busy={busy}
              onToggle={onToggle}
              onToggleAll={onToggleAll}
              onToggleMode={onToggleMode}
              testId="season"
            />
          )}
        </div>
      )}
    </div>
  );
}
