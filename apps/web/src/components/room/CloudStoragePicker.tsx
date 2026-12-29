import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  CheckSquare,
  ChevronRight,
  Cloud,
  FileAudio,
  FileText,
  FileVideo,
  Folder,
  FolderInput,
  Loader2,
  RefreshCw,
  Search,
  Square,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import {
  api,
  ApiError,
  type CloudStorage,
  type CloudStorageEntry,
} from "@/lib/api";
import { compatibilityWarning } from "@/lib/media-compat";
import { withAuthToken } from "@/lib/media-source";
import { createRequestSequence } from "@/lib/request-sequence";
import type { FileCategory } from "@/lib/room-file-play";
import { cn } from "@/lib/utils";
import type { LinkPlaybackMode } from "./BilibiliParsePanel";

export const MAX_CLOUD_PICKER_FILES = 200;

const EMPTY_PATH_SET: ReadonlySet<string> = new Set();

export function isMediaServerStorageType(
  kind: string | null | undefined,
): kind is "emby" | "jellyfin" | "fnos" {
  return kind === "emby" || kind === "jellyfin" || kind === "fnos";
}

export function isFnosStorageType(kind: string | null | undefined): boolean {
  return kind === "fnos";
}

/** Emby/Jellyfin remain proxy-only and never expose the direct/proxy switch. */
export function isProxyOnlyMediaServerStorageType(
  kind: string | null | undefined,
): kind is "emby" | "jellyfin" {
  return kind === "emby" || kind === "jellyfin";
}

export function shouldShowPickerBatchMode(
  kind: string | null | undefined,
): boolean {
  return !isMediaServerStorageType(kind) || isFnosStorageType(kind);
}

export function resolvePickerDirect(
  storageType: string | null | undefined,
  batchMode: LinkPlaybackMode,
): boolean {
  if (isProxyOnlyMediaServerStorageType(storageType)) return false;
  return batchMode === "direct";
}

export const DEFAULT_CLOUD_PICKER_BATCH_MODE: LinkPlaybackMode = "proxy";

export function storageEntriesQueryKey(
  storageId: string,
  path: string,
  category: FileCategory,
) {
  return ["storage-entries", storageId, path, category] as const;
}

export interface CloudPickerFile {
  remotePath: string;
  name: string;
  mediaType: "vod" | "audio" | "lyric";
  artist?: string;
  album?: string;
  duration?: number;
  container?: string;
  direct: boolean;
}

export interface CloudPickerSelection {
  storageId: string;
  storageName: string;
  kind: "files" | "folder";
  folderName?: string;
  files: CloudPickerFile[];
}

export interface CloudPickerSelectionRemoval {
  token: number;
  paths: string[];
}

interface CloudStoragePickerProps {
  category: FileCategory;
  onSelectionChange: (selection: CloudPickerSelection | null) => void;
  /** Keep the picker mounted while another add tab is active. */
  hidden?: boolean;
  /** Remove successfully added paths from the active selection after a partial batch. */
  removal?: CloudPickerSelectionRemoval;
}

interface ScanPreview {
  folderName: string;
  path: string;
  items: CloudStorageEntry[];
  truncated: boolean;
}

function truncateRunes(value: string, max: number): string {
  return Array.from(value).slice(0, max).join("");
}

function stripExtension(name: string): string {
  return name.replace(/\.[a-z0-9]{1,8}$/i, "") || name;
}

function guessMediaType(entry: CloudStorageEntry): "vod" | "audio" | "lyric" | "" {
  if (entry.mediaType === "vod" || entry.mediaType === "audio" || entry.mediaType === "lyric") {
    return entry.mediaType;
  }
  const lower = entry.name.toLowerCase();
  if (/\.(mp3|flac|wav|m4a|ogg|aac|opus)$/.test(lower)) return "audio";
  if (/\.lrc$/.test(lower)) return "lyric";
  if (/\.(mp4|webm|mkv|mov|m4v|flv)$/.test(lower)) return "vod";
  return "";
}

export function toPickerFile(
  entry: CloudStorageEntry,
  mediaType: "vod" | "audio" | "lyric",
  direct: boolean,
): CloudPickerFile {
  if (entry.itemType) {
    // Emby/Jellyfin/fnos entries already carry structured media metadata.
    return {
      remotePath: entry.path,
      name: truncateRunes(entry.name, 80) || entry.name,
      mediaType,
      artist: entry.artist ? truncateRunes(entry.artist, 120) : undefined,
      album: entry.album ? truncateRunes(entry.album, 120) : undefined,
      duration: entry.duration ?? 0,
      container: entry.container,
      direct,
    };
  }
  const base = stripExtension(entry.name);
  let name = truncateRunes(base, 80);
  let artist: string | undefined;
  if (mediaType === "audio") {
    const sep = base.indexOf(" - ");
    if (sep > 0 && sep + 3 < base.length) {
      artist = truncateRunes(base.slice(0, sep).trim(), 60) || undefined;
      name = truncateRunes(base.slice(sep + 3).trim(), 80) || name;
    }
  }
  return {
    remotePath: entry.path,
    name,
    mediaType,
    artist,
    direct,
  };
}

function storageImageURL(storageId: string, path: string): string {
  const raw = `/api/v1/auth/me/storages/${encodeURIComponent(storageId)}/image?path=${encodeURIComponent(path)}`;
  return withAuthToken(raw);
}

export function entryTypeLabel(entry: CloudStorageEntry, mediaType: "vod" | "audio" | "lyric" | ""): string {
  switch (entry.itemType) {
    case "library":
      return t("cloud.picker.itemType.library");
    case "movie":
      return t("cloud.picker.itemType.movie");
    case "series":
      return t("cloud.picker.itemType.series");
    case "season":
      return t("cloud.picker.itemType.season");
    case "episode":
      return t("cloud.picker.itemType.episode");
    case "musicArtist":
      return t("cloud.picker.itemType.musicArtist");
    case "musicAlbum":
      return t("cloud.picker.itemType.musicAlbum");
    case "musicPlaylist":
      return t("cloud.picker.itemType.musicPlaylist");
    case "audio":
      return t("cloud.picker.itemType.audio");
    case "video":
      return t("cloud.picker.itemType.video");
    case "musicVideo":
      return t("cloud.picker.itemType.musicVideo");
    case "folder":
      return t("cloud.picker.itemType.folder");
    default:
      if (mediaType === "lyric") return t("cloud.picker.kindLyric");
      if (mediaType === "audio") return t("cloud.picker.kindAudio");
      if (mediaType === "vod") return t("cloud.picker.kindVideo");
      return "";
  }
}

function compatSource(entry: CloudStorageEntry): string {
  if (entry.container) return `file.${entry.container}`;
  return entry.name;
}

function CloudEntryThumb({
  storageId,
  entry,
  mediaType,
}: {
  storageId: string;
  entry: CloudStorageEntry;
  mediaType: "vod" | "audio" | "lyric" | "";
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [entry.path]);
  if (entry.hasThumbnail && !failed) {
    return (
      <img
        src={storageImageURL(storageId, entry.path)}
        alt=""
        loading="lazy"
        draggable={false}
        onError={() => setFailed(true)}
        className="h-10 w-8 shrink-0 rounded object-cover"
      />
    );
  }
  if (entry.isDir) return <Folder className="h-4 w-4 shrink-0 text-primary" />;
  const MediaIcon = mediaType === "audio" ? FileAudio : mediaType === "lyric" ? FileText : FileVideo;
  return <MediaIcon className="h-4 w-4 shrink-0 text-muted-foreground" />;
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function storageKindLabel(storage: CloudStorage): string {
  if (storage.type === "minio") return "MinIO / S3";
  if (storage.type === "webdav") return "WebDAV";
  if (storage.type === "emby") return "Emby";
  if (storage.type === "jellyfin") return "Jellyfin";
  if (storage.type === "fnos") return "飞牛 fnOS";
  return "OpenList";
}

/** Browser for the current user's cloud storage connections inside the add-media dialog. */
export function CloudStoragePicker({
  category,
  onSelectionChange,
  hidden = false,
  removal,
}: CloudStoragePickerProps) {
  const storagesQuery = useQuery({
    queryKey: ["storages"],
    queryFn: () => api.storage.list(),
  });
  const storages = storagesQuery.data?.items ?? [];
  const [storageId, setStorageId] = useState("");
  const [path, setPath] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchItems, setSearchItems] = useState<CloudStorageEntry[]>([]);
  const [searchHasMore, setSearchHasMore] = useState(false);
  const [searchNextOffset, setSearchNextOffset] = useState(0);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchLoadingMore, setSearchLoadingMore] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Record<string, CloudStorageEntry>>({});
  const [folderPreview, setFolderPreview] = useState<ScanPreview | null>(null);
  const [batchMode, setBatchMode] = useState<LinkPlaybackMode>(
    DEFAULT_CLOUD_PICKER_BATCH_MODE,
  );
  const [scanning, setScanning] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const searchSeq = useRef(createRequestSequence()).current;
  const scanSeq = useRef(createRequestSequence()).current;
  const appliedRemovalTokenRef = useRef(0);

  const pendingRemovalSet: ReadonlySet<string> =
    removal && removal.token !== appliedRemovalTokenRef.current
      ? new Set(removal.paths)
      : EMPTY_PATH_SET;

  useEffect(() => {
    if (!removal || removal.token === appliedRemovalTokenRef.current) return;
    appliedRemovalTokenRef.current = removal.token;
    const drop = new Set(removal.paths);
    setSelected((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const path of drop) {
        if (path in next) {
          delete next[path];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    setFolderPreview((prev) => {
      if (!prev) return prev;
      const items = prev.items.filter((item) => !drop.has(item.path));
      return items.length === prev.items.length ? prev : { ...prev, items };
    });
  }, [removal]);

  const activeStorage = useMemo(
    () => storages.find((s) => s.id === storageId) ?? null,
    [storages, storageId],
  );
  const activeIsMediaServer = isMediaServerStorageType(activeStorage?.type);
  const activeIsFnos = isFnosStorageType(activeStorage?.type);
  const showBatchMode = shouldShowPickerBatchMode(activeStorage?.type);

  useEffect(() => {
    if (storages.length === 0) {
      if (storageId) setStorageId("");
      return;
    }
    if (!storages.some((s) => s.id === storageId)) {
      const preferred = storages.find((s) => s.status === "valid") ?? storages[0];
      searchSeq.invalidate();
      scanSeq.invalidate();
      setStorageId(preferred.id);
      setPath("");
      setSelected({});
      setFolderPreview(null);
      setScanning(null);
      setSearchInput("");
      setSearchQuery("");
      setSearchItems([]);
      setSearchHasMore(false);
      setSearchNextOffset(0);
      setSearchError(null);
    }
  }, [storages, storageId]);

  // Switching between watch/listen must not leak the previous category's path,
  // selection, search results or folder preview into the new category.
  useEffect(() => {
    searchSeq.invalidate();
    scanSeq.invalidate();
    setPath("");
    setSelected({});
    setFolderPreview(null);
    setScanning(null);
    setLocalError(null);
    setSearchInput("");
    setSearchQuery("");
    setSearchItems([]);
    setSearchHasMore(false);
    setSearchNextOffset(0);
    setSearchError(null);
    setSearchLoading(false);
    setSearchLoadingMore(false);
  }, [category, scanSeq, searchSeq]);

  const entriesQuery = useQuery({
    queryKey: storageEntriesQueryKey(storageId, path, category),
    queryFn: () => api.storage.entries(storageId, path, category),
    enabled: Boolean(storageId),
    retry: false,
  });

  const visibleEntries = useMemo(() => {
    const q = searchQuery ? "" : searchInput.trim().toLowerCase();
    const raw = entriesQuery.data?.items ?? [];
    return raw
      .map((entry) => ({ entry, mediaType: guessMediaType(entry) }))
      .filter(({ entry, mediaType }) => {
        if (entry.isDir) return true;
        if (category === "watch") return mediaType === "vod";
        return mediaType === "audio" || mediaType === "lyric";
      })
      .filter(({ entry }) => !q || entry.name.toLowerCase().includes(q))
      .sort((a, b) => {
        if (a.entry.isDir !== b.entry.isDir) return a.entry.isDir ? -1 : 1;
        return a.entry.name.localeCompare(b.entry.name, undefined, { sensitivity: "base" });
      });
  }, [entriesQuery.data, searchInput, searchQuery, category]);

  const selectedEntries = useMemo(
    () => Object.values(selected).filter((entry) => !pendingRemovalSet.has(entry.path)),
    [selected, pendingRemovalSet],
  );
  const effectiveFolderPreview = useMemo(() => {
    if (!folderPreview) return null;
    if (pendingRemovalSet.size === 0) return folderPreview;
    const items = folderPreview.items.filter((item) => !pendingRemovalSet.has(item.path));
    return items.length === folderPreview.items.length
      ? folderPreview
      : { ...folderPreview, items };
  }, [folderPreview, pendingRemovalSet]);
  const selectedCount = selectedEntries.length;
  const limitReached = selectedCount >= MAX_CLOUD_PICKER_FILES;

  useEffect(() => {
    if (!activeStorage) {
      onSelectionChange(null);
      return;
    }
    const direct = resolvePickerDirect(activeStorage.type, batchMode);
    if (effectiveFolderPreview) {
      onSelectionChange({
        storageId: activeStorage.id,
        storageName: activeStorage.name,
        kind: "folder",
        folderName: effectiveFolderPreview.folderName,
        files: effectiveFolderPreview.items
          .map((entry) => ({
            entry,
            mediaType: guessMediaType(entry),
          }))
          .filter(
            (x): x is { entry: CloudStorageEntry; mediaType: "vod" | "audio" | "lyric" } =>
              x.mediaType === "vod" || x.mediaType === "audio" || x.mediaType === "lyric",
          )
          .map(({ entry, mediaType }) => toPickerFile(entry, mediaType, direct)),
      });
      return;
    }
    onSelectionChange({
      storageId: activeStorage.id,
      storageName: activeStorage.name,
      kind: "files",
      files: selectedEntries
        .map((entry) => ({ entry, mediaType: guessMediaType(entry) }))
        .filter(
          (x): x is { entry: CloudStorageEntry; mediaType: "vod" | "audio" | "lyric" } =>
            x.mediaType === "vod" || x.mediaType === "audio" || x.mediaType === "lyric",
        )
        .map(({ entry, mediaType }) => toPickerFile(entry, mediaType, direct)),
    });
  }, [activeStorage, activeIsMediaServer, batchMode, effectiveFolderPreview, onSelectionChange, selectedEntries]);

  function clearSearch() {
    searchSeq.invalidate();
    setSearchQuery("");
    setSearchInput("");
    setSearchItems([]);
    setSearchHasMore(false);
    setSearchNextOffset(0);
    setSearchError(null);
    setSearchLoading(false);
    setSearchLoadingMore(false);
  }

  function changeStorage(nextId: string) {
    searchSeq.invalidate();
    scanSeq.invalidate();
    setStorageId(nextId);
    setPath("");
    setSelected({});
    setFolderPreview(null);
    setScanning(null);
    setLocalError(null);
    clearSearch();
  }

  function navigate(nextPath: string) {
    setPath(nextPath);
    setLocalError(null);
    if (searchQuery || searchInput) clearSearch();
  }

  async function runCloudSearch(
    rawQuery: string,
    offset: number,
    append: boolean,
  ) {
    if (!activeStorage) return;
    const q = rawQuery.trim();
    if (!q) {
      clearSearch();
      return;
    }
    const reqId = searchSeq.next();
    if (!append) {
      setSearchQuery(q);
      setSearchItems([]);
      setSearchHasMore(false);
      setSearchNextOffset(0);
      setFolderPreview(null);
      setSearchLoading(true);
      setSearchLoadingMore(false);
    } else {
      setSearchLoadingMore(true);
    }
    setSearchError(null);
    try {
      const res = await api.storage.search(activeStorage.id, {
        q,
        category,
        limit: 50,
        offset,
      });
      if (!searchSeq.isCurrent(reqId)) return;
      setSearchItems((prev) =>
        append ? [...prev, ...(res.items ?? [])] : (res.items ?? []),
      );
      setSearchHasMore(Boolean(res.hasMore));
      setSearchNextOffset(res.nextOffset ?? offset + (res.items?.length ?? 0));
    } catch (err) {
      if (!searchSeq.isCurrent(reqId)) return;
      setSearchError(err instanceof ApiError ? err.message : t("common.error"));
    } finally {
      if (searchSeq.isCurrent(reqId)) {
        setSearchLoading(false);
        setSearchLoadingMore(false);
      }
    }
  }

  function toggleFile(entry: CloudStorageEntry) {
    setLocalError(null);
    setFolderPreview(null);
    if (selected[entry.path]) {
      setSelected((prev) => {
        const next = { ...prev };
        delete next[entry.path];
        return next;
      });
      return;
    }
    if (Object.keys(selected).length >= MAX_CLOUD_PICKER_FILES) {
      setLocalError(
        t("cloud.picker.limitReached", { count: MAX_CLOUD_PICKER_FILES }),
      );
      return;
    }
    setSelected((prev) => ({ ...prev, [entry.path]: entry }));
  }

  function clearSelection() {
    setSelected({});
    setFolderPreview(null);
    setLocalError(null);
  }

  async function importFolder(entry: CloudStorageEntry) {
    if (!activeStorage || scanning) return;
    const reqId = scanSeq.next();
    setScanning(entry.path);
    setLocalError(null);
    try {
      const res = await api.storage.scan(activeStorage.id, {
        path: entry.path,
        category,
        limit: MAX_CLOUD_PICKER_FILES,
      });
      if (!scanSeq.isCurrent(reqId)) return;
      const files = res.items.filter((item) => !item.isDir && guessMediaType(item));
      if (files.length === 0) {
        setLocalError(t("cloud.picker.folderEmpty"));
        return;
      }
      setSelected({});
      setFolderPreview({
        folderName: truncateRunes(entry.name, 80) || entry.name,
        path: entry.path,
        items: files,
        truncated: res.truncated || files.length >= MAX_CLOUD_PICKER_FILES,
      });
    } catch (err) {
      if (!scanSeq.isCurrent(reqId)) return;
      setLocalError(err instanceof ApiError ? err.message : t("common.error"));
    } finally {
      if (scanSeq.isCurrent(reqId)) setScanning(null);
    }
  }

  const segments = path ? path.split("/").filter(Boolean) : [];
  const apiBreadcrumbs = entriesQuery.data?.breadcrumbs ?? [];
  const hiddenStyle = hidden ? { display: "none" } : undefined;

  if (storagesQuery.isLoading) {
    return (
      <div
        className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-white/8 bg-white/[0.02] px-4 py-10 text-xs text-muted-foreground"
        data-stf-cloud-picker
        style={hiddenStyle}
      >
        <Loader2 className="h-4 w-4 animate-spin text-primary" />
        {t("cloud.picker.loadingStorages")}
      </div>
    );
  }

  if (storagesQuery.isError) {
    return (
      <div
        className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-10 text-center"
        data-stf-cloud-picker
        style={hiddenStyle}
      >
        <p className="text-xs font-medium text-danger-ink">
          {storagesQuery.error instanceof ApiError
            ? storagesQuery.error.message
            : t("cloud.picker.loadError")}
        </p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void storagesQuery.refetch()}
        >
          <RefreshCw className="h-3.5 w-3.5" />
          {t("cloud.picker.retry")}
        </Button>
      </div>
    );
  }

  if (storages.length === 0) {
    return (
      <div
        className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-white/12 bg-white/[0.02] px-4 py-10 text-center"
        data-stf-cloud-picker
        style={hiddenStyle}
      >
        <Cloud className="h-6 w-6 text-muted-foreground/60" />
        <p className="text-xs font-medium text-muted-foreground">
          {t("cloud.picker.noStorages")}
        </p>
        <a
          href="/settings?tab=storages"
          target="_blank"
          rel="noreferrer"
          className="text-[11px] font-semibold text-primary underline-offset-2 hover:underline"
        >
          {t("cloud.picker.goSettings")}
        </a>
      </div>
    );
  }

  const storage = activeStorage;
  const entriesError =
    entriesQuery.error instanceof ApiError
      ? entriesQuery.error.message
      : entriesQuery.isError
        ? t("cloud.picker.loadError")
        : null;

  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-3"
      data-stf-cloud-picker
      style={hiddenStyle}
    >
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={storageId}
          onChange={(e) => changeStorage(e.target.value)}
          aria-label={t("cloud.picker.connection")}
          className="h-9 min-w-0 max-w-full flex-1 cursor-pointer rounded-lg border border-white/10 bg-white/[0.03] px-2.5 text-[13px] text-foreground outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30"
        >
          {storages.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}（{storageKindLabel(item)}）
            </option>
          ))}
        </select>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-9 gap-1.5"
          disabled={entriesQuery.isFetching}
          onClick={() => void entriesQuery.refetch()}
        >
          <RefreshCw
            className={cn("h-3.5 w-3.5", entriesQuery.isFetching && "animate-spin")}
          />
          {t("cloud.picker.refresh")}
        </Button>
      </div>

      {storage && storage.status !== "valid" && (
        <p className="flex items-center gap-1.5 rounded-lg border border-honey/30 bg-honey/10 px-2.5 py-1.5 text-[11px] text-honey">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          {storage.statusMessage || t("cloud.picker.connectionNotVerified")}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-white/8 bg-white/[0.03] px-3 py-2 text-xs">
        <Folder className="mr-1 h-3.5 w-3.5 shrink-0 text-primary" />
        <button
          type="button"
          onClick={() => navigate("")}
          className={cn(
            "cursor-pointer rounded px-1.5 py-0.5 font-medium hover:bg-white/[0.06]",
            segments.length === 0 ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {t("cloud.picker.root")}
        </button>
        {apiBreadcrumbs.length > 0
          ? apiBreadcrumbs.map((crumb, idx) => {
              const isLast = idx === apiBreadcrumbs.length - 1;
              return (
                <span key={crumb.path} className="inline-flex min-w-0 items-center gap-0.5">
                  <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground/60" />
                  <button
                    type="button"
                    onClick={() => navigate(crumb.path)}
                    className={cn(
                      "max-w-[200px] cursor-pointer truncate rounded px-1.5 py-0.5 font-medium hover:bg-white/[0.06]",
                      isLast ? "text-foreground" : "text-muted-foreground",
                    )}
                  >
                    {crumb.name}
                  </button>
                </span>
              );
            })
          : segments.map((seg, idx) => {
              const next = segments.slice(0, idx + 1).join("/");
              const isLast = idx === segments.length - 1;
              return (
                <span key={next} className="inline-flex min-w-0 items-center gap-0.5">
                  <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground/60" />
                  <button
                    type="button"
                    onClick={() => navigate(next)}
                    className={cn(
                      "max-w-[200px] cursor-pointer truncate rounded px-1.5 py-0.5 font-medium hover:bg-white/[0.06]",
                      isLast ? "text-foreground" : "text-muted-foreground",
                    )}
                  >
                    {seg}
                  </button>
                </span>
              );
            })}
        <div className="ml-auto flex items-center gap-1">
          {path && (
            <button
              type="button"
              onClick={() => {
                const parent = segments.slice(0, -1).join("/");
                navigate(parent);
              }}
              className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-white/[0.06] hover:text-foreground"
            >
              <ArrowLeft className="h-3 w-3" />
              {t("cloud.picker.up")}
            </button>
          )}
          {(selectedCount > 0 || effectiveFolderPreview) && (
            <button
              type="button"
              onClick={clearSelection}
              className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-semibold text-primary hover:bg-primary/10"
            >
              {t("cloud.picker.clearSelection")}
            </button>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2">
        <div className="relative min-w-[160px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={searchInput}
            onChange={(e) => {
              const next = e.target.value;
              setSearchInput(next);
              if (searchQuery) {
                // Editing the shared box returns to live directory filtering;
                // pressing Enter/Search starts a new cross-directory search.
                searchSeq.invalidate();
                setSearchQuery("");
                setSearchItems([]);
                setSearchHasMore(false);
                setSearchNextOffset(0);
                setSearchError(null);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void runCloudSearch(searchInput, 0, false);
              }
            }}
            placeholder={t("cloud.picker.searchPlaceholder")}
            className="h-9 pl-9 text-[13px]"
            maxLength={80}
            data-stf-cloud-search-input
          />
        </div>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="h-9 shrink-0 gap-1.5"
          disabled={searchLoading || !searchInput.trim()}
          onClick={() => void runCloudSearch(searchInput, 0, false)}
        >
          {searchLoading ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Search className="h-3.5 w-3.5" />
          )}
          {t("cloud.picker.search")}
        </Button>
        {(searchQuery || searchInput) && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-9 shrink-0"
            onClick={clearSearch}
          >
            {t("cloud.picker.clearSearch")}
          </Button>
        )}
      </div>

      {activeIsMediaServer && !activeIsFnos ? (
        <p className="rounded-lg border border-primary/20 bg-primary/[0.05] px-2.5 py-1.5 text-[11px] leading-relaxed text-muted-foreground">
          {t("cloud.picker.mediaServerProxyHint")}
        </p>
      ) : null}

      {showBatchMode && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            {t("cloud.picker.batchMode")}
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
              onClick={() => setBatchMode(value)}
              className={cn(
                "h-8 cursor-pointer rounded-lg border px-3 text-xs font-semibold transition-colors",
                batchMode === value
                  ? "border-primary/60 bg-primary/20 text-primary"
                  : "border-white/10 bg-white/[0.03] text-muted-foreground hover:border-white/25 hover:text-foreground",
              )}
            >
              {t(key)}
            </button>
          ))}
        </div>
      )}

      {effectiveFolderPreview && (
        <div
          className="flex flex-wrap items-center gap-2 rounded-xl border border-primary/30 bg-primary/[0.06] px-3 py-2.5 text-xs"
          data-stf-cloud-folder-preview
        >
          <FolderInput className="h-4 w-4 shrink-0 text-primary" />
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold text-foreground">
              {t("cloud.picker.folderPreview", {
                name: effectiveFolderPreview.folderName,
                count: effectiveFolderPreview.items.length,
              })}
            </p>
            {effectiveFolderPreview.truncated && (
              <p className="mt-0.5 text-[10px] text-honey">
                {t("cloud.picker.folderTruncated", { count: MAX_CLOUD_PICKER_FILES })}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => setFolderPreview(null)}
            className="shrink-0 cursor-pointer rounded px-2 py-0.5 text-[11px] font-semibold text-muted-foreground hover:bg-white/[0.06] hover:text-foreground"
          >
            {t("cloud.picker.cancelFolder")}
          </button>
        </div>
      )}

      {localError && (
        <p
          role="alert"
          className="flex items-center gap-1.5 rounded-xl border border-destructive/35 bg-destructive/10 px-3.5 py-2 text-xs font-medium text-danger-ink"
        >
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          {localError}
        </p>
      )}

      <div
        className="min-h-0 flex-1 overflow-y-auto rounded-xl border border-white/8 bg-white/[0.02]"
        data-stf-cloud-list
      >
        {searchQuery ? (
          searchLoading ? (
            <div className="flex items-center justify-center gap-2 px-3 py-10 text-xs text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin text-primary" />
              {t("cloud.picker.searching")}
            </div>
          ) : searchError ? (
            <div className="flex flex-col items-center gap-2 px-3 py-10 text-center">
              <p className="text-xs font-medium text-danger-ink">{searchError}</p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void runCloudSearch(searchQuery, 0, false)}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                {t("cloud.picker.retry")}
              </Button>
            </div>
          ) : searchItems.length === 0 ? (
            <p className="px-3 py-10 text-center text-xs text-muted-foreground">
              {t("cloud.picker.searchEmpty", { query: searchQuery })}
            </p>
          ) : (
            <>
              {searchItems.map((entry) => {
                const mediaType = guessMediaType(entry);
                if (!mediaType) return null;
                const isSelected = Boolean(selected[entry.path]) && !pendingRemovalSet.has(entry.path);
                const isDisabled = !isSelected && (limitReached || Boolean(effectiveFolderPreview));
                const typeLabel = entryTypeLabel(entry, mediaType);
                return (
                  <label
                    key={entry.path}
                    data-stf-cloud-row={entry.path}
                    className={cn(
                      "flex items-center gap-2 border-b border-white/5 px-3 py-2 last:border-b-0",
                      isDisabled
                        ? "cursor-not-allowed opacity-55"
                        : "cursor-pointer hover:bg-white/[0.025]",
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={isSelected}
                      disabled={isDisabled}
                      onChange={() => toggleFile(entry)}
                      className="h-4 w-4 shrink-0 accent-primary"
                    />
                    <CloudEntryThumb storageId={storageId} entry={entry} mediaType={mediaType} />
                    <span className="min-w-0 flex-1">
                      <span
                        className="block truncate text-[13px] text-foreground"
                        title={entry.name}
                      >
                        {entry.name}
                      </span>
                      <span
                        className="block truncate text-[10px] text-muted-foreground"
                        title={entry.displayPath || entry.path}
                      >
                        {entry.displayPath ||
                          (entry.itemType ? entryTypeLabel(entry, mediaType) : entry.path)}
                      </span>
                    </span>
                    {compatibilityWarning(compatSource(entry)) && (
                      <span
                        data-stf-compat-warning
                        title={`${t("media.compat.warning")}；${t("media.compat.hint")}`}
                        className="inline-flex shrink-0 items-center text-honey"
                      >
                        <AlertTriangle className="h-3.5 w-3.5" />
                      </span>
                    )}
                    {typeLabel && (
                      <span className="shrink-0 text-[11px] text-muted-foreground">
                        {typeLabel}
                      </span>
                    )}
                  </label>
                );
              })}
              {searchHasMore && searchNextOffset < 200 && (
                <div className="flex justify-center p-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 gap-1.5"
                    disabled={searchLoadingMore}
                    onClick={() =>
                      void runCloudSearch(searchQuery, searchNextOffset, true)
                    }
                  >
                    {searchLoadingMore && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    )}
                    {t("search.loadMore")}
                  </Button>
                </div>
              )}
            </>
          )
        ) : entriesQuery.isLoading ? (
          <div className="flex items-center justify-center gap-2 px-3 py-10 text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin text-primary" />
            {t("cloud.picker.loadingEntries")}
          </div>
        ) : entriesError ? (
          <div className="flex flex-col items-center gap-2 px-3 py-10 text-center">
            <p className="text-xs font-medium text-danger-ink">{entriesError}</p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void entriesQuery.refetch()}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t("cloud.picker.retry")}
            </Button>
          </div>
        ) : visibleEntries.length === 0 ? (
          <p className="px-3 py-10 text-center text-xs text-muted-foreground">
            {t("cloud.picker.emptyDir")}
          </p>
        ) : (
          visibleEntries.map(({ entry, mediaType }) => {
            if (entry.isDir) {
              const isScanning = scanning === entry.path;
              const dirTypeLabel = entryTypeLabel(entry, "");
              return (
                <div
                  key={entry.path}
                  data-stf-cloud-row={entry.path}
                  className="flex items-center gap-2 border-b border-white/5 px-3 py-2 transition-colors last:border-b-0 hover:bg-white/[0.025]"
                >
                  <button
                    type="button"
                    onClick={() => navigate(entry.path)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                  >
                    <CloudEntryThumb storageId={storageId} entry={entry} mediaType="" />
                    <span className="truncate text-[13px] text-foreground" title={entry.name}>
                      {entry.name}
                    </span>
                    {dirTypeLabel && (
                      <span className="shrink-0 text-[11px] text-muted-foreground">
                        {dirTypeLabel}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(scanning)}
                    onClick={() => void importFolder(entry)}
                    title={t("cloud.picker.importFolderHint")}
                    className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-2 text-[11px] font-semibold text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary disabled:cursor-default disabled:opacity-50"
                  >
                    {isScanning ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <FolderInput className="h-3 w-3" />
                    )}
                    {isScanning
                      ? t("cloud.picker.scanning")
                      : t("cloud.picker.importFolder")}
                  </button>
                </div>
              );
            }
            const isSelected = Boolean(selected[entry.path]) && !pendingRemovalSet.has(entry.path);
            const isDisabled = !isSelected && (limitReached || Boolean(effectiveFolderPreview));
            const mediaServerItem = Boolean(entry.itemType);
            const displayName = mediaServerItem ? entry.name : stripExtension(entry.name);
            const typeLabel = entryTypeLabel(entry, mediaType);
            return (
              <label
                key={entry.path}
                data-stf-cloud-row={entry.path}
                className={cn(
                  "flex items-center gap-2 border-b border-white/5 px-3 py-2 last:border-b-0",
                  isDisabled ? "cursor-not-allowed opacity-55" : "cursor-pointer hover:bg-white/[0.025]",
                )}
              >
                <input
                  type="checkbox"
                  checked={isSelected}
                  disabled={isDisabled}
                  onChange={() => toggleFile(entry)}
                  className="h-4 w-4 shrink-0 accent-primary"
                />
                <CloudEntryThumb storageId={storageId} entry={entry} mediaType={mediaType} />
                <span className="min-w-0 flex-1">
                  <span
                    className="block truncate text-[13px] text-foreground"
                    title={entry.name}
                  >
                    {displayName}
                  </span>
                  {entry.displayPath && (
                    <span
                      className="block truncate text-[10px] text-muted-foreground"
                      title={entry.displayPath}
                    >
                      {entry.displayPath}
                    </span>
                  )}
                </span>
                {compatibilityWarning(compatSource(entry)) && (
                  <span
                    data-stf-compat-warning
                    title={`${t("media.compat.warning")}；${t("media.compat.hint")}`}
                    className="inline-flex shrink-0 items-center text-honey"
                  >
                    <AlertTriangle className="h-3.5 w-3.5" />
                  </span>
                )}
                {typeLabel && (
                  <span className="shrink-0 text-[11px] text-muted-foreground">
                    {typeLabel}
                  </span>
                )}
                {entry.size > 0 && (
                  <span className="tabular shrink-0 font-mono text-[11px] text-muted-foreground">
                    {formatSize(entry.size)}
                  </span>
                )}
              </label>
            );
          })
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          {selectedCount > 0 ? (
            <CheckSquare className="h-3.5 w-3.5 text-primary" />
          ) : (
            <Square className="h-3.5 w-3.5" />
          )}
          {t("cloud.picker.selectedCount", {
            selected: selectedCount,
            max: MAX_CLOUD_PICKER_FILES,
          })}
        </span>
        {storage && storage.publicBaseUrl === "" && storage.type !== "minio" && !activeIsMediaServer && (
          <span className="text-[10px] text-muted-foreground/70">
            {t("cloud.picker.directUnavailableHint")}
          </span>
        )}
      </div>
    </div>
  );
}
