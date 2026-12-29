import { useEffect, useMemo, useRef, useState } from "react";

import { t } from "@/i18n";
import { api } from "@/lib/api";
import {
  addErrorMessage,
  batchNumberFor,
  createBatchNumbering,
  formatBatchFailureFeedback,
  numberedItemName,
  runBatchBestEffort,
  type BatchNumbering,
} from "@/lib/add-batch";
import { resolveTargetFolder } from "@/lib/add-folder";
import { planListenTarget } from "@/lib/listen-capacity";
import { createRequestSequence } from "@/lib/request-sequence";
import {
  removeSelectionKeys,
  setSelectableModeAll,
  setSelectableModeAllLimited,
  toggleSelectableMode,
  toggleSelectableModeLimited,
  toggleSelectableModeOverride,
  withoutModeOverrides,
  type SelectableMode,
} from "@/lib/selection";
import type { LinkPlaybackMode } from "../BilibiliParsePanel";
import type { MusicSearchType } from "../SearchResultPanels";
import {
  musicBatchFolderName,
  musicItemBaseTitle,
  type MusicInfoCommon,
  type MusicSongCommon,
  type MusicSourceAdapter,
} from "./musicAdapters";
import type { AddSourceContext } from "./types";

export interface MusicSearchState<TSearchItem> {
  query: string;
  type: MusicSearchType;
  page: number;
  items: TSearchItem[];
  hasMore: boolean;
}

interface MusicBatchMemory {
  folderName: string;
  numbering: BatchNumbering;
}

export function useMusicSource<
  TSong extends MusicSongCommon,
  TInfo extends MusicInfoCommon,
  TSearchItem,
>(
  adapter: MusicSourceAdapter<TSong, TInfo, TSearchItem>,
  ctx: AddSourceContext,
) {
  const [input, setInput] = useState("");
  const [info, setInfo] = useState<TInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selections, setSelections] = useState<Record<string, SelectableMode>>({});
  const [batchMode, setBatchMode] = useState<LinkPlaybackMode>("proxy");
  const [searchResult, setSearchResult] = useState<MusicSearchState<TSearchItem> | null>(null);
  const [searchType, setSearchType] = useState<MusicSearchType>("song");
  const [searchLoadingMore, setSearchLoadingMore] = useState(false);
  const [addingKey, setAddingKey] = useState<string | null>(null);

  const reqSeq = useRef(createRequestSequence()).current;
  const loadingMoreLockRef = useRef(false);
  const batchMemoryRef = useRef<MusicBatchMemory | null>(null);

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
    setSearchType("song");
    setSearchLoadingMore(false);
    setAddingKey(null);
    batchMemoryRef.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.open, ctx.category, ctx.initialMode]);

  async function runSearch(
    query: string,
    type: MusicSearchType,
    page: number,
    append = false,
  ) {
    const q = query.trim();
    if (!q) {
      setError(t("room.files.parse.empty"));
      return;
    }
    const reqId = reqSeq.next();
    setSearchType(type);
    if (append) {
      setSearchLoadingMore(true);
    } else {
      setLoading(true);
      setInfo(null);
      setSelections({});
      setSearchResult(null);
      batchMemoryRef.current = null;
    }
    setError(null);
    try {
      const res = await adapter.search(q, type, page);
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

  async function parse(raw?: string, keepSearch = false) {
    const value = (raw ?? input).trim();
    if (!value) {
      setLoading(false);
      setError(t("room.files.parse.empty"));
      return;
    }
    if (!keepSearch && !adapter.isParseInput(value)) {
      await runSearch(value, searchType, 1, false);
      return;
    }
    const reqId = reqSeq.next();
    if (!keepSearch) setSearchResult(null);
    batchMemoryRef.current = null;
    setInfo(null);
    setSelections({});
    setError(null);
    setLoading(true);
    try {
      const resolved = await adapter.resolve(value, ctx.code);
      if (!reqSeq.isCurrent(reqId)) return;
      setInfo(resolved);
      const def = adapter.defaultSelectedInfoSong(resolved);
      setSelections(
        def ? { [adapter.selectionKey(def)]: { selected: true } } : {},
      );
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
    batchMemoryRef.current = null;
  }

  function changeSearchType(next: MusicSearchType) {
    setSearchType(next);
    if (searchResult) {
      void runSearch(searchResult.query || input, next, 1, false);
    }
  }

  function loadMore() {
    if (!searchResult || searchLoadingMore || loadingMoreLockRef.current) return;
    loadingMoreLockRef.current = true;
    void runSearch(
      searchResult.query,
      searchResult.type,
      searchResult.page + 1,
      true,
    ).finally(() => {
      loadingMoreLockRef.current = false;
    });
  }

  function openPlaylist(id: string) {
    setInput(id);
    void parse(id, true);
  }

  function backToSearch() {
    setInfo(null);
    setSelections({});
    setError(null);
    batchMemoryRef.current = null;
    if (searchResult) setInput(searchResult.query);
  }

  const songs = useMemo(
    () => (info ? adapter.songsFromInfo(info) : []),
    [info, adapter],
  );
  const selectedSongs = useMemo(
    () =>
      songs.filter(
        (song) =>
          adapter.isPlayable(song) &&
          selections[adapter.selectionKey(song)]?.selected,
      ),
    [songs, selections, adapter],
  );
  const searchSongs = useMemo(
    () =>
      (searchResult?.items ?? []).flatMap((item) => {
        const song = adapter.songFromSearchItem(item);
        return song ? [song] : [];
      }),
    [searchResult, adapter],
  );
  const selectedSearchSongs = useMemo(
    () =>
      searchSongs.filter(
        (song) => selections[adapter.selectionKey(song)]?.selected,
      ),
    [searchSongs, selections, adapter],
  );
  const selectedCount = info ? selectedSongs.length : selectedSearchSongs.length;

  const targetFolderName = useMemo(() => {
    if (ctx.category !== "listen") return null;
    if (!info && !searchResult) return null;
    const memory = batchMemoryRef.current;
    if (selectedCount > 1 || (memory && selectedCount > 0)) {
      return (
        memory?.folderName ??
        musicBatchFolderName(adapter, {
          info,
          searchQuery: searchResult?.query,
        })
      );
    }
    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.category, adapter, info, searchResult, selectedCount]);

  function toggle(key: string) {
    setSelections((prev) =>
      adapter.limitToggleSelection
        ? toggleSelectableModeLimited(prev, key, adapter.maxSelection)
        : toggleSelectableMode(prev, key),
    );
  }

  function toggleAll(keys: string[], select: boolean) {
    setSelections((prev) =>
      adapter.limitToggleSelection
        ? setSelectableModeAllLimited(prev, keys, select, adapter.maxSelection)
        : setSelectableModeAll(prev, keys, select),
    );
  }

  function toggleMode(key: string) {
    setSelections((prev) => toggleSelectableModeOverride(prev, key, batchMode));
  }

  function changeBatchMode(next: LinkPlaybackMode) {
    setBatchMode(next);
    setSelections((prev) => withoutModeOverrides(prev));
  }

  async function addSelected() {
    if (!ctx.beginBusy()) return;
    try {
      ctx.setError(null);
      if (!info && !searchResult) return;
      const resolving = Boolean(info);
      const sourceSongs = info ? selectedSongs : selectedSearchSongs;
      if (sourceSongs.length === 0) {
        ctx.setError(t(adapter.noneSelectedKey));
        return;
      }
      const songsSnapshot = [...sourceSongs];
      const memory = batchMemoryRef.current;
      const needsFolder = songsSnapshot.length > 1 || Boolean(memory);
      let folderName: string | null = null;
      if (needsFolder) {
        folderName =
          memory?.folderName ??
          musicBatchFolderName(adapter, {
            info,
            searchQuery: searchResult?.query,
          });
        if (!memory || memory.folderName !== folderName) {
          batchMemoryRef.current = {
            folderName,
            numbering: createBatchNumbering(
              folderName,
              songsSnapshot.map((song) => adapter.selectionKey(song)),
            ),
          };
        }
      } else {
        batchMemoryRef.current = null;
      }

      const files = await ctx.fetchLatestFiles();
      const plan = planListenTarget({
        files,
        parentId: ctx.parentId,
        parentName: ctx.parentName,
        folderName,
        fallbackFolderName: adapter.playlistFolderFallback,
        selectedCount: songsSnapshot.length,
      });
      if (plan.currentFull) {
        ctx.setError(t("room.files.capacityFull"));
        return;
      }
      if (needsFolder && plan.targetFull) {
        ctx.setError(t("room.files.capacityFull"));
        return;
      }
      const allowedSongs = songsSnapshot.slice(
        0,
        Math.min(plan.allowedCount, adapter.maxSelection),
      );
      if (allowedSongs.length === 0) {
        ctx.setError(t("room.files.capacityFull"));
        return;
      }

      let targetParentId = ctx.parentId;
      let folderCreated = false;
      if (needsFolder && folderName) {
        const resolved = await resolveTargetFolder(
          {
            parentId: ctx.parentId,
            parentName: ctx.parentName,
            category: "listen",
            cache: ctx.folderCache,
            loadFiles: async () => files,
            createFolder: (body) => api.rooms.createFolder(ctx.code, body),
          },
          folderName,
          adapter.playlistFolderFallback,
        );
        targetParentId = resolved.folderId;
        folderCreated = resolved.created;
      }

      const numbering = batchMemoryRef.current?.numbering ?? null;
      const results = await runBatchBestEffort({
        items: allowedSongs,
        createdBefore: folderCreated,
        errorFallback: resolving ? t("common.error") : t("search.error.add"),
        addItem: async (song) => {
          const key = adapter.selectionKey(song);
          const baseTitle = musicItemBaseTitle(song);
          const name = numbering
            ? numberedItemName(batchNumberFor(numbering, key), baseTitle)
            : baseTitle.slice(0, 80);
          const mode = selections[key]?.mode ?? batchMode;
          await api.rooms.createItem(
            ctx.code,
            adapter.buildItem(song, {
              name,
              parentId: targetParentId,
              direct: mode === "direct",
            }),
          );
        },
        onSuccess: (song) => {
          setSelections((prev) =>
            removeSelectionKeys(prev, [adapter.selectionKey(song)]),
          );
        },
      });
      if (results.createdAny) ctx.onCreated();
      const feedback = formatBatchFailureFeedback({
        attemptedCount: allowedSongs.length,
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

  async function addPlaySearchSong(song: TSong) {
    if (!ctx.beginBusy()) return;
    const key = `${adapter.id}:${adapter.selectionKey(song)}`;
    try {
      ctx.setError(null);
      setAddingKey(key);
      if (ctx.category === "listen") {
        const files = await ctx.fetchLatestFiles();
        const plan = planListenTarget({
          files,
          parentId: ctx.parentId,
          parentName: ctx.parentName,
          folderName: null,
          selectedCount: 1,
        });
        if (plan.currentFull || plan.allowedCount < 1) {
          ctx.setError(t("room.files.capacityFull"));
          return;
        }
      }
      const songKey = adapter.selectionKey(song);
      const mode = selections[songKey]?.mode ?? batchMode;
      const baseTitle = musicItemBaseTitle(song);
      const created = await api.rooms.createItem(
        ctx.code,
        adapter.buildItem(song, {
          name: baseTitle.slice(0, 80),
          parentId: ctx.parentId,
          direct: mode === "direct",
        }),
      );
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
    id: adapter.id,
    input,
    setInput,
    updateInput,
    info,
    loading,
    error,
    selections,
    batchMode,
    search: searchResult,
    searchType,
    searchLoadingMore,
    addingKey,
    selectedCount,
    targetFolderName,
    parse,
    runSearch,
    changeSearchType,
    loadMore,
    openPlaylist,
    backToSearch,
    toggle,
    toggleAll,
    toggleMode,
    changeBatchMode,
    addSelected,
    addPlaySearchSong,
  };
}
