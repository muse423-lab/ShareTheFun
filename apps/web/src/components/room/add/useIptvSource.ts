import { useEffect, useMemo, useRef, useState } from "react";

import { t } from "@/i18n";
import { api, type IptvChannel } from "@/lib/api";
import {
  addErrorMessage,
  formatBatchFailureFeedback,
  runBatchBestEffort,
} from "@/lib/add-batch";
import { createRequestSequence } from "@/lib/request-sequence";
import { removeSelectionKeys, toggleSelectionMap } from "@/lib/selection";
import type { LinkPlaybackMode } from "../BilibiliParsePanel";
import type { AddSourceContext } from "./types";

export const IPTV_DEFAULT_URL = "https://iptv-org.github.io/iptv/index.m3u";
export const IPTV_PAGE_SIZE = 100;

export function useIptvSource(ctx: AddSourceContext, active: boolean) {
  const [source, setSource] = useState(IPTV_DEFAULT_URL);
  const [loadedUrl, setLoadedUrl] = useState(IPTV_DEFAULT_URL);
  const [query, setQuery] = useState("");
  const [queryDebounced, setQueryDebounced] = useState("");
  const [group, setGroup] = useState("");
  const [items, setItems] = useState<IptvChannel[]>([]);
  const [groups, setGroups] = useState<string[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Record<string, IptvChannel>>({});
  const [batchMode, setBatchMode] = useState<LinkPlaybackMode>("proxy");
  const [reload, setReload] = useState(0);

  const reqSeq = useRef(createRequestSequence()).current;
  const loadingMoreLockRef = useRef(false);

  useEffect(() => {
    reqSeq.invalidate();
    loadingMoreLockRef.current = false;
    if (!ctx.open) return;
    setSource(IPTV_DEFAULT_URL);
    setLoadedUrl(IPTV_DEFAULT_URL);
    setQuery("");
    setQueryDebounced("");
    setGroup("");
    setItems([]);
    setGroups([]);
    setTotal(0);
    setLoading(false);
    setLoadingMore(false);
    setError(null);
    setSelected({});
    setBatchMode("proxy");
    setReload(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.open, ctx.category, ctx.initialMode]);

  useEffect(() => {
    const timer = window.setTimeout(() => setQueryDebounced(query.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (!ctx.open || ctx.category !== "watch" || !active || !loadedUrl) return;
    const reqId = reqSeq.next();
    loadingMoreLockRef.current = false;
    setLoadingMore(false);
    setLoading(true);
    setError(null);
    api.iptv
      .channels({
        url: loadedUrl,
        q: queryDebounced || undefined,
        group: group || undefined,
        limit: IPTV_PAGE_SIZE,
        offset: 0,
      })
      .then((res) => {
        if (!reqSeq.isCurrent(reqId)) return;
        setItems(res.items ?? []);
        setGroups(res.groups ?? []);
        setTotal(res.total ?? 0);
      })
      .catch((err) => {
        if (!reqSeq.isCurrent(reqId)) return;
        setItems([]);
        setTotal(0);
        setError(addErrorMessage(err, t("common.error")));
      })
      .finally(() => {
        if (reqSeq.isCurrent(reqId)) setLoading(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.open, ctx.category, active, loadedUrl, queryDebounced, group, reload]);

  function loadIptvSource() {
    const next = source.trim() || IPTV_DEFAULT_URL;
    setSource(next);
    setLoadedUrl(next);
    setReload((value) => value + 1);
  }

  function loadMore() {
    if (
      !ctx.open ||
      ctx.category !== "watch" ||
      loading ||
      loadingMore ||
      loadingMoreLockRef.current ||
      items.length >= total
    ) {
      return;
    }
    const reqId = reqSeq.next();
    loadingMoreLockRef.current = true;
    setLoadingMore(true);
    api.iptv
      .channels({
        url: loadedUrl,
        q: queryDebounced || undefined,
        group: group || undefined,
        limit: IPTV_PAGE_SIZE,
        offset: items.length,
      })
      .then((res) => {
        if (!reqSeq.isCurrent(reqId)) return;
        setItems((prev) => [...prev, ...(res.items ?? [])]);
        setTotal(res.total ?? 0);
      })
      .catch((err) => {
        if (!reqSeq.isCurrent(reqId)) return;
        setError(addErrorMessage(err, t("common.error")));
      })
      .finally(() => {
        if (!reqSeq.isCurrent(reqId)) return;
        loadingMoreLockRef.current = false;
        setLoadingMore(false);
      });
  }

  const selectedChannels = useMemo(() => Object.values(selected), [selected]);

  function toggle(channel: IptvChannel) {
    setSelected((prev) => toggleSelectionMap(prev, channel.url, channel));
  }

  async function addSelected() {
    if (ctx.isBusy()) return;
    const channels = Object.values(selected);
    if (channels.length === 0) {
      ctx.setError(t("iptv.noneSelected"));
      return;
    }
    if (!ctx.beginBusy()) return;
    try {
      ctx.setError(null);
      const results = await runBatchBestEffort({
        items: channels,
        errorFallback: t("common.error"),
        addItem: async (channel) => {
          await api.rooms.createItem(ctx.code, {
            name: channel.name.slice(0, 80),
            url: channel.url,
            mediaType: "live",
            duration: 0,
            direct: batchMode === "direct",
            parentId: ctx.parentId,
          });
        },
        onSuccess: (channel) => {
          setSelected((prev) => removeSelectionKeys(prev, [channel.url]));
        },
      });
      if (results.createdAny) ctx.onCreated();
      const feedback = formatBatchFailureFeedback({
        attemptedCount: channels.length,
        successCount: results.successCount,
        failureReasons: results.failureReasons,
        unit: "item",
      });
      if (feedback) ctx.setError(feedback);
      else ctx.onOpenChange(false);
    } finally {
      ctx.endBusy();
    }
  }

  return {
    source,
    setSource,
    query,
    setQuery,
    group,
    setGroup,
    items,
    groups,
    total,
    loading,
    loadingMore,
    error,
    selected,
    selectedChannels,
    batchMode,
    setBatchMode,
    loadIptvSource,
    loadMore,
    toggle,
    addSelected,
  };
}
