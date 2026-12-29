import { useEffect, useMemo, useRef, useState } from "react";

import { t } from "@/i18n";
import {
  api,
  type HongguoDrama,
  type HongguoEpisode,
  type RoomFile,
} from "@/lib/api";
import {
  AddBatchError,
  addErrorMessage,
  formatBatchFailureFeedback,
  runBatchBestEffort,
} from "@/lib/add-batch";
import { resolveTargetFolder } from "@/lib/add-folder";
import { isHongguoUrlInput } from "@/lib/add-source-input";
import { HONGGUO_FALLBACK_FOLDER_NAME } from "@/lib/hongguo-folder";
import { createRequestSequence } from "@/lib/request-sequence";
import { removeSelectionKeys } from "@/lib/selection";
import {
  hongguoEpisodeKey,
  hongguoItemName,
  hongguoPageUrl,
  type HongguoDetailState,
  type HongguoEpisodeSelection,
} from "../HongguoSearchPanel";
import type { AddSourceContext } from "./types";

export interface HongguoSearchState {
  query: string;
  page: number;
  items: HongguoDrama[];
  hasMore: boolean;
}

export interface SelectedHongguoEpisode {
  drama: HongguoDrama;
  episode: HongguoEpisode;
  title: string;
}

export function useHongguoSource(ctx: AddSourceContext) {
  const [input, setInput] = useState("");
  const [search, setSearch] = useState<HongguoSearchState | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, HongguoDetailState>>({});
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [selections, setSelections] = useState<Record<string, HongguoEpisodeSelection>>({});
  const [addingKey, setAddingKey] = useState<string | null>(null);

  const reqSeq = useRef(createRequestSequence()).current;
  const episodeSeqRef = useRef(0);
  const detailTokensRef = useRef<Record<string, number>>({});

  useEffect(() => {
    reqSeq.invalidate();
    detailTokensRef.current = {};
    if (!ctx.open) return;
    setInput("");
    setSearch(null);
    setLoading(false);
    setLoadingMore(false);
    setError(null);
    setLoadMoreError(null);
    setDetails({});
    setExpandedId(null);
    setSelections({});
    setAddingKey(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.open, ctx.category, ctx.initialMode]);

  async function searchHongguo(query: string, page: number, append = false) {
    const q = query.trim();
    if (!append) {
      setError(null);
      setLoadMoreError(null);
    }
    if (!q) {
      setError(t("hongguo.parse.empty"));
      return;
    }
    if (isHongguoUrlInput(q)) return;
    if (Array.from(q).length > 80) {
      setError(t("hongguo.parse.tooLong"));
      return;
    }
    const reqId = reqSeq.next();
    if (append) {
      setLoadMoreError(null);
      setLoadingMore(true);
    } else {
      setLoading(true);
      setSearch(null);
      setDetails({});
      setExpandedId(null);
      setSelections({});
      detailTokensRef.current = {};
    }
    try {
      const res = await api.hongguo.search(q, page);
      if (!reqSeq.isCurrent(reqId)) return;
      setSearch((prev) => ({
        query: q,
        page,
        items:
          append && prev ? [...prev.items, ...(res.items ?? [])] : (res.items ?? []),
        hasMore: Boolean(res.hasMore),
      }));
    } catch (err) {
      if (!reqSeq.isCurrent(reqId)) return;
      const message = addErrorMessage(err, t("common.error"));
      if (append) setLoadMoreError(message);
      else setError(message);
    } finally {
      if (reqSeq.isCurrent(reqId)) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }

  function updateInput(value: string) {
    setInput(value);
    reqSeq.invalidate();
    setLoading(false);
    setLoadingMore(false);
    setError(null);
    setLoadMoreError(null);
    setSearch(null);
    setDetails({});
    setExpandedId(null);
    setSelections({});
    detailTokensRef.current = {};
  }

  function searchClick() {
    void searchHongguo(input, 1, false);
  }

  async function loadEpisodes(dramaId: string) {
    const token = ++episodeSeqRef.current;
    detailTokensRef.current[dramaId] = token;
    setDetails((prev) => ({
      ...prev,
      [dramaId]: { loading: true, error: null, data: prev[dramaId]?.data ?? null },
    }));
    try {
      const res = await api.hongguo.episodes(dramaId);
      if (detailTokensRef.current[dramaId] !== token) return;
      setDetails((prev) => ({
        ...prev,
        [dramaId]: { loading: false, error: null, data: res },
      }));
    } catch (err) {
      if (detailTokensRef.current[dramaId] !== token) return;
      setDetails((prev) => ({
        ...prev,
        [dramaId]: {
          loading: false,
          error: addErrorMessage(err, t("common.error")),
          data: null,
        },
      }));
    }
  }

  function toggleDrama(drama: HongguoDrama) {
    if (expandedId === drama.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(drama.id);
    if (!details[drama.id]) void loadEpisodes(drama.id);
  }

  function toggleEpisode(dramaId: string, episode: HongguoEpisode) {
    if (episode.locked) return;
    const key = hongguoEpisodeKey(dramaId, episode.id);
    setSelections((prev) => {
      const cur = prev[key];
      return { ...prev, [key]: { selected: !cur?.selected } };
    });
  }

  function toggleAllEpisodes(
    dramaId: string,
    episodes: HongguoEpisode[],
    select: boolean,
  ) {
    setSelections((prev) => {
      const next = { ...prev };
      for (const episode of episodes) {
        if (episode.locked) continue;
        next[hongguoEpisodeKey(dramaId, episode.id)] = { selected: select };
      }
      return next;
    });
  }

  const selectedEpisodes = useMemo(() => {
    const selected: SelectedHongguoEpisode[] = [];
    if (!search) return selected;
    for (const drama of search.items) {
      const detail = details[drama.id];
      if (!detail?.data) continue;
      for (const episode of detail.data.episodes ?? []) {
        if (episode.locked) continue;
        if (selections[hongguoEpisodeKey(drama.id, episode.id)]?.selected) {
          selected.push({
            drama,
            episode,
            title: detail.data.title || drama.title,
          });
        }
      }
    }
    return selected;
  }, [search, details, selections]);

  async function createItem(
    title: string,
    dramaId: string,
    episode: HongguoEpisode,
    targetParentId: string,
  ): Promise<RoomFile> {
    return api.rooms.createItem(ctx.code, {
      name: hongguoItemName(title, episode.number),
      url: hongguoPageUrl(dramaId, episode.id),
      mediaType: "vod",
      duration: episode.duration > 0 ? episode.duration : 0,
      direct: false,
      parentId: targetParentId,
      source: "hongguo",
      hongguoDramaId: dramaId,
      hongguoEpisodeId: episode.id,
    });
  }

  async function addPlay(dramaId: string, episode: HongguoEpisode) {
    if (episode.locked || ctx.isBusy()) return;
    const detail = details[dramaId];
    const drama = search?.items.find((item) => item.id === dramaId);
    if (!detail?.data && !drama) return;
    const title = detail?.data?.title || drama?.title || "";
    if (!ctx.beginBusy()) return;
    const key = `hongguo:${hongguoEpisodeKey(dramaId, episode.id)}`;
    let folderCreated = false;
    try {
      ctx.setError(null);
      setAddingKey(key);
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
        title,
        HONGGUO_FALLBACK_FOLDER_NAME,
      );
      folderCreated = resolved.created;
      const created = await createItem(title, dramaId, episode, resolved.folderId);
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
      if (folderCreated) ctx.onCreated();
      ctx.setError(addErrorMessage(err, t("search.error.add")));
    } finally {
      setAddingKey(null);
      ctx.endBusy();
    }
  }

  async function addSelected() {
    if (ctx.isBusy()) return;
    const toAdd = selectedEpisodes;
    if (!search || toAdd.length === 0) {
      ctx.setError(t("hongguo.parse.noneSelected"));
      return;
    }
    if (!ctx.beginBusy()) return;
    try {
      ctx.setError(null);
      const files = await ctx.fetchLatestFiles();
      const dramas: Array<{ dramaId: string; title: string }> = [];
      const seen = new Set<string>();
      for (const item of toAdd) {
        if (seen.has(item.drama.id)) continue;
        seen.add(item.drama.id);
        dramas.push({ dramaId: item.drama.id, title: item.title });
      }

      type FolderOutcome = { folderId: string | null; error: string | null };
      const folderOutcomes = new Map<string, FolderOutcome>();
      let anyFolderCreated = false;
      for (const entry of dramas) {
        try {
          const resolved = await resolveTargetFolder(
            {
              parentId: ctx.parentId,
              parentName: ctx.parentName,
              category: "watch",
              cache: ctx.folderCache,
              loadFiles: async () => files,
              createFolder: (body) => api.rooms.createFolder(ctx.code, body),
            },
            entry.title,
            HONGGUO_FALLBACK_FOLDER_NAME,
          );
          folderOutcomes.set(entry.dramaId, {
            folderId: resolved.folderId,
            error: null,
          });
          if (resolved.created) anyFolderCreated = true;
        } catch (err) {
          folderOutcomes.set(entry.dramaId, {
            folderId: null,
            error: addErrorMessage(err, t("search.error.add")),
          });
        }
      }

      const allFoldersFailed =
        dramas.length > 0 &&
        dramas.every((entry) => !folderOutcomes.get(entry.dramaId)?.folderId);
      if (allFoldersFailed) {
        const firstError =
          dramas
            .map((entry) => folderOutcomes.get(entry.dramaId)?.error)
            .find((message): message is string => Boolean(message)) ??
          t("common.error");
        ctx.setError(firstError);
        return;
      }

      type WorkItem = {
        item: SelectedHongguoEpisode;
        folderId: string | null;
        folderError: string | null;
      };
      const works: WorkItem[] = toAdd.map((item) => {
        const outcome = folderOutcomes.get(item.drama.id);
        return {
          item,
          folderId: outcome?.folderId ?? null,
          folderError: outcome?.error ?? null,
        };
      });

      const results = await runBatchBestEffort({
        items: works,
        createdBefore: anyFolderCreated,
        errorFallback: t("search.error.add"),
        addItem: async (work) => {
          if (!work.folderId) {
            throw new AddBatchError(work.folderError ?? t("search.error.add"));
          }
          await createItem(
            work.item.title,
            work.item.drama.id,
            work.item.episode,
            work.folderId,
          );
        },
        onSuccess: (work) => {
          setSelections((prev) =>
            removeSelectionKeys(prev, [
              hongguoEpisodeKey(work.item.drama.id, work.item.episode.id),
            ]),
          );
        },
      });
      if (results.createdAny) ctx.onCreated();
      const feedback = formatBatchFailureFeedback({
        attemptedCount: works.length,
        successCount: results.successCount,
        failureReasons: results.failureReasons,
        unit: "episode",
      });
      if (feedback) ctx.setError(feedback);
      else ctx.onOpenChange(false);
    } catch (err) {
      ctx.setError(addErrorMessage(err, t("search.error.add")));
    } finally {
      ctx.endBusy();
    }
  }

  function loadMore() {
    if (loadingMore || !search || search.page >= 50) return;
    void searchHongguo(search.query, search.page + 1, true);
  }

  function retrySearch() {
    const q = search?.query ?? input;
    void searchHongguo(q.trim() ? q : input, 1, false);
  }

  return {
    input,
    updateInput,
    search,
    loading,
    loadingMore,
    error,
    loadMoreError,
    details,
    expandedId,
    selections,
    addingKey,
    selectedCount: selectedEpisodes.length,
    selectedEpisodes,
    searchClick,
    loadEpisodes,
    toggleDrama,
    toggleEpisode,
    toggleAllEpisodes,
    addPlay,
    addSelected,
    loadMore,
    retryLoadMore: loadMore,
    retrySearch,
  };
}
