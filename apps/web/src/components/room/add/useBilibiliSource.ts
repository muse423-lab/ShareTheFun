import { useEffect, useMemo, useRef, useState } from "react";

import { t } from "@/i18n";
import {
  api,
  type BilibiliResolveResponse,
  type BilibiliSearchItem,
  type RoomFile,
} from "@/lib/api";
import {
  batchNumberFor,
  createBatchNumbering,
  formatBatchFailureFeedback,
  numberedItemName,
  runBatchBestEffort,
  addErrorMessage,
  type BatchNumbering,
} from "@/lib/add-batch";
import {
  normalizeFolderName,
  pickFolderName,
  resolveTargetFolder,
} from "@/lib/add-folder";
import {
  biliSearchKey,
  isBilibiliParseInput,
  pageHint,
} from "@/lib/add-source-input";
import { createRequestSequence } from "@/lib/request-sequence";
import {
  removeSelectionKeys,
  setSelectableModeAll,
  toggleSelectableMode,
  toggleSelectableModeOverride,
  withoutModeOverrides,
} from "@/lib/selection";
import {
  bilibiliCandidatesFromResolve,
  type BilibiliCandidate,
  type BilibiliSelection,
  type LinkPlaybackMode,
} from "../BilibiliParsePanel";
import type { BilibiliSearchType } from "../SearchResultPanels";
import type { AddSourceContext } from "./types";

export interface BilibiliSearchState {
  query: string;
  type: BilibiliSearchType;
  page: number;
  items: BilibiliSearchItem[];
  hasMore: boolean;
}

interface BilibiliBatchMemory {
  folderName: string;
  numbering: BatchNumbering;
}

type BilibiliWorkItem =
  | { kind: "resolve"; key: string; candidate: BilibiliCandidate }
  | { kind: "search"; key: string; item: BilibiliSearchItem };

export function useBilibiliSource(ctx: AddSourceContext) {
  const [input, setInput] = useState("");
  const [info, setInfo] = useState<BilibiliResolveResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selections, setSelections] = useState<Record<string, BilibiliSelection>>({});
  const [batchMode, setBatchMode] = useState<LinkPlaybackMode>("proxy");
  const [searchResult, setSearchResult] = useState<BilibiliSearchState | null>(null);
  const [searchSelections, setSearchSelections] = useState<Record<string, BilibiliSelection>>({});
  const [searchLoadingMore, setSearchLoadingMore] = useState(false);
  const [addingKey, setAddingKey] = useState<string | null>(null);

  const reqSeq = useRef(createRequestSequence()).current;
  const loadingMoreLockRef = useRef(false);
  const batchMemoryRef = useRef<BilibiliBatchMemory | null>(null);

  useEffect(() => {
    reqSeq.invalidate();
    loadingMoreLockRef.current = false;
    if (!ctx.open) return;
    setInput("");
    setInfo(null);
    setLoading(false);
    setError(null);
    setSelections({});
    setBatchMode("proxy");
    setSearchResult(null);
    setSearchSelections({});
    setSearchLoadingMore(false);
    setAddingKey(null);
    batchMemoryRef.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.open, ctx.category, ctx.initialMode]);

  async function searchBilibili(
    query: string,
    type: BilibiliSearchType,
    page: number,
    append = false,
  ) {
    const q = query.trim();
    if (!q) {
      setError(t("room.files.parse.empty"));
      return;
    }
    const reqId = reqSeq.next();
    if (append) {
      setSearchLoadingMore(true);
    } else {
      setLoading(true);
      setInfo(null);
      setSelections({});
      setSearchResult(null);
      setSearchSelections({});
      batchMemoryRef.current = null;
    }
    setError(null);
    try {
      const res = await api.bilibili.search(q, type, page);
      if (!reqSeq.isCurrent(reqId)) return;
      setSearchResult((prev) => ({
        query: q,
        type,
        page,
        items:
          append && prev ? [...prev.items, ...(res.items ?? [])] : (res.items ?? []),
        hasMore: Boolean(res.hasMore),
      }));
    } catch (err) {
      if (!reqSeq.isCurrent(reqId)) return;
      setError(addErrorMessage(err, t("common.error")));
    } finally {
      if (reqSeq.isCurrent(reqId)) {
        setLoading(false);
        setSearchLoadingMore(false);
      }
    }
  }

  async function parseBilibili(raw?: string, keepSearch = false) {
    const value = (raw ?? input).trim();
    if (!value) {
      setLoading(false);
      setError(t("room.files.parse.empty"));
      return;
    }
    if (!keepSearch && !isBilibiliParseInput(value)) {
      await searchBilibili(value, "all", 1, false);
      return;
    }
    const reqId = reqSeq.next();
    if (!keepSearch) {
      setSearchResult(null);
      setSearchSelections({});
    }
    batchMemoryRef.current = null;
    setInfo(null);
    setSelections({});
    setError(null);
    setLoading(true);
    try {
      const resolved = await api.bilibili.resolve(value);
      if (!reqSeq.isCurrent(reqId)) return;
      setInfo(resolved);
      const { current } = bilibiliCandidatesFromResolve(resolved);
      const hint = pageHint(value);
      const def =
        current.find((c) => c.page === hint) ??
        current.find((c) => c.bvid === resolved.bvid) ??
        current[0];
      setSelections(def ? { [def.key]: { selected: true } } : {});
    } catch (err) {
      if (!reqSeq.isCurrent(reqId)) return;
      setError(addErrorMessage(err, t("common.error")));
    } finally {
      if (reqSeq.isCurrent(reqId)) setLoading(false);
    }
  }

  function updateInput(value: string) {
    setInput(value);
    reqSeq.invalidate();
    loadingMoreLockRef.current = false;
    setLoading(false);
    setSearchLoadingMore(false);
    setError(null);
    setInfo(null);
    setSelections({});
    setSearchResult(null);
    setSearchSelections({});
    batchMemoryRef.current = null;
  }

  function changeSearchType(next: BilibiliSearchType) {
    if (!searchResult) return;
    void searchBilibili(searchResult.query, next, 1, false);
  }

  function loadMore() {
    if (!searchResult || searchLoadingMore || loadingMoreLockRef.current) return;
    loadingMoreLockRef.current = true;
    void searchBilibili(
      searchResult.query,
      searchResult.type,
      searchResult.page + 1,
      true,
    ).finally(() => {
      loadingMoreLockRef.current = false;
    });
  }

  function openBangumi(item: BilibiliSearchItem) {
    if (!item.seasonId) return;
    const value = `ss${item.seasonId}`;
    setInput(value);
    void parseBilibili(value, true);
  }

  function backToSearch() {
    setInfo(null);
    setSelections({});
    setError(null);
    batchMemoryRef.current = null;
    if (searchResult) setInput(searchResult.query);
  }

  const lists = useMemo(
    () =>
      info
        ? bilibiliCandidatesFromResolve(info)
        : { current: [] as BilibiliCandidate[], season: [] as BilibiliCandidate[] },
    [info],
  );

  const selectedCandidates = useMemo(() => {
    const map = new Map<string, BilibiliCandidate>();
    for (const candidate of [...lists.current, ...lists.season]) {
      map.set(candidate.key, candidate);
    }
    return [...map.values()].filter((candidate) => selections[candidate.key]?.selected);
  }, [lists, selections]);

  const searchSelectedItems = useMemo(
    () =>
      (searchResult?.items ?? []).filter(
        (item) =>
          item.kind !== "bangumi" && searchSelections[biliSearchKey(item)]?.selected,
      ),
    [searchResult, searchSelections],
  );

  const selectedCount = info ? selectedCandidates.length : searchSelectedItems.length;

  const targetFolderName = useMemo(() => {
    if (ctx.category !== "watch") return null;
    const memory = batchMemoryRef.current;
    if (info) {
      if (selectedCandidates.length > 1 || (memory && selectedCandidates.length > 0)) {
        return (
          memory?.folderName ??
          pickFolderName([info.season?.title, info.title], "Bilibili")
        );
      }
      return null;
    }
    if (searchResult) {
      if (
        searchSelectedItems.length > 1 ||
        (memory && searchSelectedItems.length > 0)
      ) {
        return (
          memory?.folderName ??
          normalizeFolderName(searchResult.query, "B站搜索")
        );
      }
    }
    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.category, info, searchResult, selectedCandidates.length, searchSelectedItems.length]);

  function toggle(key: string) {
    setSelections((prev) => toggleSelectableMode(prev, key));
  }

  function toggleAll(keys: string[], select: boolean) {
    setSelections((prev) => setSelectableModeAll(prev, keys, select));
  }

  function toggleMode(key: string) {
    setSelections((prev) => toggleSelectableModeOverride(prev, key, batchMode));
  }

  function changeBatchMode(next: LinkPlaybackMode) {
    setBatchMode(next);
    setSelections((prev) => withoutModeOverrides(prev));
    setSearchSelections((prev) => withoutModeOverrides(prev));
  }

  function toggleSearch(item: BilibiliSearchItem) {
    const key = biliSearchKey(item);
    setSearchSelections((prev) => toggleSelectableMode(prev, key));
  }

  function toggleSearchMode(item: BilibiliSearchItem) {
    const key = biliSearchKey(item);
    setSearchSelections((prev) => toggleSelectableModeOverride(prev, key, batchMode));
  }

  async function createSearchItem(
    item: BilibiliSearchItem,
    targetParent: string | null,
    mode: LinkPlaybackMode,
    number: string | null,
  ): Promise<RoomFile> {
    const direct = mode === "direct";
    if (item.kind === "live" && item.liveRoomId) {
      const base = item.title || "Bilibili 直播";
      const name = (number ? numberedItemName(number, base) : base).slice(0, 80);
      return api.rooms.createItem(ctx.code, {
        name,
        url: `https://live.bilibili.com/${item.liveRoomId}`,
        mediaType: "live",
        duration: 0,
        direct,
        parentId: targetParent,
        source: "bilibili",
        liveRoomId: item.liveRoomId,
      });
    }
    if (item.kind !== "video" || !item.bvid) {
      throw new Error(t("search.error.add"));
    }
    const resolved = await api.bilibili.resolve(item.bvid);
    const page = resolved.pages?.[0];
    if (!page) throw new Error(t("search.error.add"));
    const base = item.title || resolved.title || "Bilibili";
    const name = (number ? numberedItemName(number, base) : base).slice(0, 80);
    return api.rooms.createItem(ctx.code, {
      name,
      url: `https://www.bilibili.com/video/${resolved.bvid}`,
      mediaType: "vod",
      duration: resolved.duration > 0 ? resolved.duration : 0,
      direct,
      parentId: targetParent,
      source: "bilibili",
      bvid: resolved.bvid,
      cid: page.cid,
    });
  }

  async function createResolveItem(
    candidate: BilibiliCandidate,
    targetParent: string | null,
    mode: LinkPlaybackMode,
    number: string | null,
  ): Promise<RoomFile> {
    const baseTitle = candidate.title || info?.title || "Bilibili";
    const name = (
      number ? numberedItemName(number, baseTitle) : baseTitle
    ).slice(0, 80);
    const direct = mode === "direct";
    if (candidate.isLive && candidate.liveRoomId) {
      return api.rooms.createItem(ctx.code, {
        name,
        url: `https://live.bilibili.com/${candidate.liveRoomId}`,
        mediaType: "live",
        duration: 0,
        direct,
        parentId: targetParent,
        source: "bilibili",
        liveRoomId: candidate.liveRoomId,
      });
    }
    const pageSuffix = candidate.page > 1 ? `?p=${candidate.page}` : "";
    return api.rooms.createItem(ctx.code, {
      name,
      url: `https://www.bilibili.com/video/${candidate.bvid}${pageSuffix}`,
      mediaType: "vod",
      duration: candidate.duration > 0 ? candidate.duration : 0,
      direct,
      parentId: targetParent,
      source: "bilibili",
      bvid: candidate.bvid,
      cid: candidate.cid,
    });
  }

  async function addSelected() {
    if (!ctx.beginBusy()) return;
    try {
      ctx.setError(null);
      if (!info && !searchResult) return;
      const workItems: BilibiliWorkItem[] = info
        ? selectedCandidates.map((candidate) => ({
            kind: "resolve" as const,
            key: candidate.key,
            candidate,
          }))
        : searchSelectedItems.map((item) => ({
            kind: "search" as const,
            key: biliSearchKey(item),
            item,
          }));
      if (workItems.length === 0) {
        ctx.setError(t("bilibili.parse.noneSelected"));
        return;
      }
      const resolving = Boolean(info);
      const memory = batchMemoryRef.current;
      const needsFolder = workItems.length > 1 || Boolean(memory);
      let folderName: string | null = null;
      if (needsFolder) {
        folderName =
          memory?.folderName ??
          (info
            ? pickFolderName([info.season?.title, info.title], "Bilibili")
            : normalizeFolderName(searchResult?.query, "B站搜索"));
        if (!memory || memory.folderName !== folderName) {
          batchMemoryRef.current = {
            folderName,
            numbering: createBatchNumbering(
              folderName,
              workItems.map((item) => item.key),
            ),
          };
        }
      } else {
        batchMemoryRef.current = null;
      }

      let targetParentId = ctx.parentId;
      let folderCreated = false;
      if (needsFolder && folderName) {
        const files = await ctx.fetchLatestFiles();
        const resolved = await resolveTargetFolder(
          {
            parentId: ctx.parentId,
            parentName: ctx.parentName,
            category: "watch",
            cache: ctx.folderCache,
            loadFiles: async () => files,
            createFolder: (body) => api.rooms.createFolder(ctx.code, body),
          },
          folderName,
          "Bilibili",
        );
        targetParentId = resolved.folderId;
        folderCreated = resolved.created;
      }

      const numbering = batchMemoryRef.current?.numbering ?? null;
      const results = await runBatchBestEffort({
        items: workItems,
        createdBefore: folderCreated,
        errorFallback: resolving ? t("common.error") : t("search.error.add"),
        addItem: async (work) => {
          const number = numbering ? batchNumberFor(numbering, work.key) : null;
          if (work.kind === "resolve") {
            const mode = selections[work.key]?.mode ?? batchMode;
            await createResolveItem(work.candidate, targetParentId, mode, number);
          } else {
            const mode = searchSelections[work.key]?.mode ?? batchMode;
            await createSearchItem(work.item, targetParentId, mode, number);
          }
        },
        onSuccess: (work) => {
          if (work.kind === "resolve") {
            setSelections((prev) => removeSelectionKeys(prev, [work.key]));
          } else {
            setSearchSelections((prev) => removeSelectionKeys(prev, [work.key]));
          }
        },
      });
      if (results.createdAny) ctx.onCreated();
      const feedback = formatBatchFailureFeedback({
        attemptedCount: workItems.length,
        successCount: results.successCount,
        failureReasons: results.failureReasons,
        unit: "item",
      });
      if (feedback) ctx.setError(feedback);
      else ctx.onOpenChange(false);
    } catch (err) {
      ctx.setError(
        addErrorMessage(err, info ? t("common.error") : t("search.error.add")),
      );
    } finally {
      ctx.endBusy();
    }
  }

  async function addPlaySearchItem(item: BilibiliSearchItem) {
    if (!ctx.beginBusy()) return;
    const key = `bili:${biliSearchKey(item)}`;
    try {
      ctx.setError(null);
      setAddingKey(key);
      const sel = searchSelections[biliSearchKey(item)];
      const mode = sel?.mode ?? batchMode;
      const created = await createSearchItem(item, ctx.parentId, mode, null);
      ctx.onCreated();
      if (ctx.onPlayCreated) {
        try {
          await ctx.onPlayCreated(created);
        } catch {
          // Playback start failures are reported by the caller and never re-create.
        }
      }
      ctx.onOpenChange(false);
    } catch (err) {
      ctx.setError(addErrorMessage(err, t("search.error.add")));
    } finally {
      setAddingKey(null);
      ctx.endBusy();
    }
  }

  return {
    input,
    setInput,
    updateInput,
    info,
    loading,
    error,
    selections,
    batchMode,
    search: searchResult,
    searchSelections,
    searchLoadingMore,
    addingKey,
    lists,
    selectedCount,
    targetFolderName,
    parse: parseBilibili,
    runSearch: searchBilibili,
    changeSearchType,
    loadMore,
    openBangumi,
    backToSearch,
    toggle,
    toggleAll,
    toggleMode,
    changeBatchMode,
    toggleSearch,
    toggleSearchMode,
    addSelected,
    addPlaySearchItem,
  };
}
