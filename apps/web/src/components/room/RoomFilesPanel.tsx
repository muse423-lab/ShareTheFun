import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronRight,
  Eye,
  EyeOff,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Headphones,
  Loader2,
  MonitorPlay,
  Music2,
  Pencil,
  Plus,
  Radio,
  Trash2,
  Tv,
  X,
} from "lucide-react";

import type { ActivityActionSender } from "@/activities";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { useRoomFiles } from "@/hooks/useRoomFiles";
import { t } from "@/i18n";
import { api, ApiError, type RoomFile } from "@/lib/api";
import type { ChannelEnvelope, ListenState, WatchState } from "@/lib/activity-types";
import {
  categoryLabelKey,
  isListenFile,
  isWatchFile,
  listenDirectoryRemaining,
  playFileInListen,
  playFileInWatch,
  MAX_LISTEN_DIRECTORY_ENTRIES,
  type FileCategory,
} from "@/lib/room-file-play";
import { compatibilityWarning } from "@/lib/media-compat";
import { formatClock } from "@/lib/sync-engine";
import { cn } from "@/lib/utils";
import { RoomFileAddDialog } from "@/components/room/RoomFileAddDialog";

interface RoomFilesPanelProps {
  code: string;
  canControl: boolean;
  stage: ChannelEnvelope;
  sendAction: ActivityActionSender;
}

function FileIcon({ file }: { file: RoomFile }) {
  if (file.mediaType === "lyric") return <FileText className="h-4 w-4 shrink-0 text-honey" />;
  if (file.mediaType === "live") return <Radio className="h-4 w-4 shrink-0 text-sakura" />;
  if (file.mediaType === "audio") return <Music2 className="h-4 w-4 shrink-0 text-mint" />;
  return <Tv className="h-4 w-4 shrink-0 text-primary" />;
}

const iconButtonClass =
  "inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground disabled:cursor-default disabled:opacity-50";

const CATEGORIES: FileCategory[] = ["watch", "listen"];

/**
 * "文件管理" section of the manage tab: two independent directory trees,
 * "一起看" (video / live) and "一起听" (audio). Supports adding folders / links /
 * uploads at any time (including while watch/listen is playing) and starting
 * or switching the watch / listen content from any media file.
 */
export function RoomFilesPanel({ code, canControl, stage, sendAction }: RoomFilesPanelProps) {
  const { toast } = useToast();
  const { items, isLoading, error: loadError, invalidate } = useRoomFiles(code);

  const [category, setCategory] = useState<FileCategory>("watch");
  const [paths, setPaths] = useState<Record<FileCategory, string[]>>({
    watch: [],
    listen: [],
  });
  const [addOpen, setAddOpen] = useState(false);
  const [addMode, setAddMode] = useState<"link" | "upload" | "folder">("link");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [renamePending, setRenamePending] = useState(false);
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [showLyrics, setShowLyrics] = useState(false);

  const isFileActivity = stage.kind === "" || stage.kind === "watch" || stage.kind === "listen";
  // Follow the activity selected above: 一起看 -> watch tree, 一起听 -> listen tree.
  useEffect(() => {
    if (stage.kind === "watch") setCategory("watch");
    else if (stage.kind === "listen") setCategory("listen");
  }, [stage.kind]);
  const [localError, setLocalError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<RoomFile | null>(null);
  const [deletePending, setDeletePending] = useState(false);

  // URL of the media currently loaded on the stage, used to highlight its row.
  const activeCategory: FileCategory | null =
    stage.kind === "watch" || stage.kind === "listen" ? stage.kind : null;
  const activeMediaUrl = useMemo(() => {
    if (stage.kind === "watch") {
      const watch = stage.state as WatchState | null;
      return watch?.source?.url ?? "";
    }
    if (stage.kind === "listen") {
      const listen = stage.state as ListenState | null;
      const idx = listen?.currentIndex ?? -1;
      return idx >= 0 ? (listen?.queue?.[idx]?.url ?? "") : "";
    }
    return "";
  }, [stage.kind, stage.state]);
  const isActiveFile = (entry: RoomFile) =>
    entry.kind === "item" &&
    activeCategory === category &&
    Boolean(entry.url) &&
    entry.url === activeMediaUrl;

  const pathIds = paths[category];
  function updatePath(ids: string[]) {
    setPaths((prev) => ({ ...prev, [category]: ids }));
  }

  const lastId = pathIds.length ? pathIds[pathIds.length - 1] : null;
  useEffect(() => {
    if (isLoading || !lastId) return;
    if (
      !items.some(
        (i) => i.id === lastId && i.kind === "folder" && i.category === category,
      )
    ) {
      setPaths((prev) => ({ ...prev, [category]: [] }));
    }
  }, [isLoading, items, lastId, category]);

  const path = useMemo(
    () =>
      pathIds
        .map((id) =>
          items.find((i) => i.id === id && i.kind === "folder" && i.category === category),
        )
        .filter((f): f is RoomFile => Boolean(f)),
    [pathIds, items, category],
  );
  const currentId = pathIds.length ? pathIds[pathIds.length - 1] : null;
  const currentFolder = path.length ? path[path.length - 1] : null;

  const allChildren = useMemo(
    () =>
      items.filter(
        (i) => i.category === category && (i.parentId ?? null) === currentId,
      ),
    [items, category, currentId],
  );
  const hiddenLyricsCount = useMemo(
    () =>
      category === "listen" && !showLyrics
        ? allChildren.filter((i) => i.mediaType === "lyric").length
        : 0,
    [allChildren, category, showLyrics],
  );
  const children = useMemo(
    () =>
      category === "listen" && !showLyrics
        ? allChildren.filter((i) => i.mediaType !== "lyric")
        : allChildren,
    [allChildren, category, showLyrics],
  );

  const listenRemaining =
    category === "listen"
      ? listenDirectoryRemaining(allChildren.length)
      : undefined;

  const counts = useMemo(() => {
    const result: Record<FileCategory, number> = { watch: 0, listen: 0 };
    for (const item of items) {
      if (item.kind !== "item") continue;
      if (item.category !== "watch" && item.category !== "listen") continue;
      if (item.category === "listen" && item.mediaType === "lyric" && !showLyrics) continue;
      result[item.category] += 1;
    }
    return result;
  }, [items, showLyrics]);

  async function handlePlay(file: RoomFile, target: "watch" | "listen") {
    if (playingKey) return false;
    setLocalError(null);
    setPlayingKey(`${file.id}:${target}`);
    const res =
      target === "watch"
        ? await playFileInWatch(sendAction, stage.kind, file)
        : await playFileInListen(sendAction, stage.kind, file, {
            folderId: currentId ?? "root",
            folderName: currentFolder?.name ?? t("room.files.root"),
            files: allChildren.filter(isListenFile),
          });
    setPlayingKey(null);
    if (!res.ok) {
      setLocalError(res.error ?? t("activity.error.generic"));
      return false;
    }
    toast(
      t(target === "watch" ? "room.files.playingWatch" : "room.files.playingListen", {
        name: file.name,
      }),
      "success",
    );
    return true;
  }

  async function handlePlayCreated(file: RoomFile) {
    const target = file.category === "watch" ? "watch" : "listen";
    const res =
      target === "watch"
        ? await playFileInWatch(sendAction, stage.kind, file)
        : await playFileInListen(sendAction, stage.kind, file);
    if (!res.ok) {
      const message = res.error ?? t("activity.error.generic");
      setLocalError(message);
      toast(message, "error");
      return;
    }
    toast(
      t(target === "watch" ? "room.files.playingWatch" : "room.files.playingListen", {
        name: file.name,
      }),
      "success",
    );
  }

  async function handleFolderListenPlay(folder: RoomFile) {
    if (playingKey) return;
    const files = items.filter(
      (item) =>
        item.category === "listen" &&
        item.kind === "item" &&
        isListenFile(item) &&
        (item.parentId ?? null) === folder.id,
    );
    if (files.length === 0) return;
    setLocalError(null);
    setPlayingKey(`folder:${folder.id}:listen`);
    const res = await playFileInListen(sendAction, stage.kind, files[0], {
      folderId: folder.id,
      folderName: folder.name,
      files,
    });
    setPlayingKey(null);
    if (!res.ok) {
      setLocalError(res.error ?? t("activity.error.generic"));
      return;
    }
    toast(t("room.files.playingListen", { name: folder.name }), "success");
  }

  function startRename(file: RoomFile) {
    setEditingId(file.id);
    setEditName(file.name);
    setLocalError(null);
  }

  async function handleRename(e: FormEvent, file: RoomFile) {
    e.preventDefault();
    const name = editName.trim();
    if (!name) {
      setLocalError(t("room.files.error.nameRequired"));
      return;
    }
    setRenamePending(true);
    setLocalError(null);
    try {
      await api.rooms.renameFile(code, file.id, { name });
      setEditingId(null);
      invalidate();
    } catch (err) {
      setLocalError(err instanceof ApiError ? err.message : t("common.error"));
    } finally {
      setRenamePending(false);
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    setDeletePending(true);
    setLocalError(null);
    try {
      await api.rooms.removeFile(code, deleteTarget.id);
      invalidate();
    } catch (err) {
      setLocalError(err instanceof ApiError ? err.message : t("common.error"));
    } finally {
      setDeletePending(false);
      setDeleteTarget(null);
    }
  }

  const shownError = localError;

  // 一起玩 / 共享屏幕 do not use the media library; hide it until a file activity is active.
  if (!isFileActivity) return null;

  return (
    <section className="flex flex-col gap-2" data-stf-files-section>
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] font-semibold text-muted-foreground">
          {t("room.files.title")}
        </p>
      </div>
      {/* Separate trees for 一起看 (video/live) and 一起听 (audio). */}
      <div
        data-stf-files-category
        className="grid grid-cols-2 gap-1 rounded-xl border border-white/8 bg-surface p-1"
      >
        {CATEGORIES.map((cat) => {
          const active = category === cat;
          const Icon = cat === "watch" ? MonitorPlay : Headphones;
          return (
            <button
              key={cat}
              type="button"
              aria-pressed={active}
              onClick={() => {
                setCategory(cat);
                setEditingId(null);
                setLocalError(null);
              }}
              className={cn(
                "flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-colors duration-150",
                active
                  ? "bg-elevated text-foreground shadow-card"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              {t(categoryLabelKey(cat))}
              <span
                className={cn(
                  "tabular rounded px-1 text-[10px] font-semibold",
                  active
                    ? "bg-primary/15 text-primary"
                    : "bg-white/[0.06] text-muted-foreground",
                )}
              >
                {counts[cat]}
              </span>
            </button>
          );
        })}
      </div>

      {/* Location breadcrumb is always rendered, even when the library is empty. */}
      <div
        data-stf-files-path
        className="flex flex-wrap items-center gap-0.5 rounded-xl border border-white/8 bg-white/[0.03] px-2 py-1.5 text-[11px]"
      >
        <FolderOpen className="mr-1 h-3.5 w-3.5 shrink-0 text-primary" />
        <button
          type="button"
          onClick={() => updatePath([])}
          className={cn(
            "cursor-pointer rounded-md px-1.5 py-0.5 font-medium transition-colors hover:bg-white/[0.06]",
            path.length === 0 ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {t("room.files.root")}
        </button>
        {path.map((folder, idx) => (
          <span key={folder.id} className="inline-flex items-center gap-0.5">
            <ChevronRight className="h-3 w-3 text-muted-foreground/60" />
            <button
              type="button"
              onClick={() => updatePath(pathIds.slice(0, idx + 1))}
              className={cn(
                "max-w-[130px] cursor-pointer truncate rounded-md px-1.5 py-0.5 font-medium transition-colors hover:bg-white/[0.06]",
                idx === path.length - 1 ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {folder.name}
            </button>
          </span>
        ))}
        <div className="ml-auto flex items-center gap-1">
          {listenRemaining !== undefined && (
            <span
              data-stf-listen-remaining={listenRemaining}
              className={cn(
                "mr-1 hidden text-[10px] tabular sm:inline",
                listenRemaining > 0 ? "text-muted-foreground" : "text-danger-ink",
              )}
            >
              {t("room.files.listenCapacityShort", {
                remaining: listenRemaining,
                max: MAX_LISTEN_DIRECTORY_ENTRIES,
              })}
            </span>
          )}
          {canControl && (
            <>
              <button
                type="button"
                onClick={() => {
                  setAddMode("folder");
                  setAddOpen(true);
                }}
                title={t("room.files.add.mode.folder")}
                aria-label={t("room.files.add.mode.folder")}
                className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md border border-white/10 bg-white/[0.03] text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary"
              >
                <FolderPlus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setAddMode("link");
                  setAddOpen(true);
                }}
                title={t("room.files.add")}
                aria-label={t("room.files.add")}
                className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md border border-primary/40 bg-primary/15 text-primary transition-colors hover:bg-primary/25"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </>
          )}
          {pathIds.length > 0 && (
            <button
              type="button"
              onClick={() => updatePath(pathIds.slice(0, -1))}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground"
            >
              <ArrowLeft className="h-3 w-3" />
              {t("room.files.up")}
            </button>
          )}
          {category === "listen" && (
            <button
              type="button"
              aria-pressed={showLyrics}
              aria-label={showLyrics ? t("room.files.hideLyrics") : t("room.files.showLyrics")}
              title={showLyrics ? t("room.files.hideLyrics") : t("room.files.showLyrics")}
              onClick={() => {
                setShowLyrics((v) => !v);
                setEditingId(null);
              }}
              className={cn(
                "inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md border transition-colors",
                showLyrics
                  ? "border-primary/40 bg-primary/15 text-primary"
                  : "border-white/10 bg-white/[0.03] text-muted-foreground hover:border-primary/40 hover:text-primary",
              )}
            >
              {showLyrics ? (
                <Eye className="h-3.5 w-3.5" />
              ) : (
                <EyeOff className="h-3.5 w-3.5" />
              )}
            </button>
          )}
        </div>
      </div>

      {/* File list area keeps its place with an empty-state hint when there are no files. */}
      <div
        data-stf-files-list
        className="rounded-lg p-1"
      >
        {isLoading ? (
          <div className="flex items-center justify-center py-4 text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
          </div>
        ) : loadError && items.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-3 py-3 text-center">
            <AlertCircle className="h-4 w-4 text-danger-ink" />
            <p className="text-[11px] text-muted-foreground">{t("room.files.loadError")}</p>
          </div>
        ) : children.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-1 px-3 py-3 text-center">
            <FolderOpen className="h-5 w-5 text-muted-foreground/60" />
            <p className="text-xs text-muted-foreground">{t("room.files.empty")}</p>
            {hiddenLyricsCount > 0 && (
              <p className="text-[10px] text-muted-foreground/70">
                {t("room.files.lyricsHidden", { count: hiddenLyricsCount })}
              </p>
            )}
            {canControl && (
              <p className="text-[10px] text-muted-foreground/70">
                {t("room.files.emptyHint")}
              </p>
            )}
          </div>
        ) : (
          <ul className="space-y-0.5">
            {children.map((entry) =>
              editingId === entry.id ? (
                <li key={entry.id} className="flex items-center gap-1.5 px-1.5 py-1">
                  <form
                    onSubmit={(e) => void handleRename(e, entry)}
                    className="flex min-w-0 flex-1 items-center gap-1.5"
                  >
                    <Input
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      maxLength={80}
                      autoFocus
                      aria-label={t("room.files.renameAria")}
                      className="h-7 px-2 text-xs"
                    />
                    <button
                      type="submit"
                      disabled={renamePending}
                      className={cn(iconButtonClass, "text-primary")}
                      title={t("common.confirm")}
                      aria-label={t("common.confirm")}
                    >
                      {renamePending ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Check className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={renamePending}
                      onClick={() => setEditingId(null)}
                      className={iconButtonClass}
                      title={t("common.cancel")}
                      aria-label={t("common.cancel")}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </form>
                </li>
              ) : (
                <li
                  key={entry.id}
                  data-stf-file-active={isActiveFile(entry) ? "true" : undefined}
                  className={cn(
                    "reveal group flex items-center gap-1.5 rounded-lg border px-1.5 py-1 transition-colors",
                    isActiveFile(entry)
                      ? "border-primary/45 bg-primary/15"
                      : "border-transparent hover:bg-white/[0.04]",
                  )}
                >
                  {entry.kind === "folder" ? (
                    <button
                      type="button"
                      onClick={() => updatePath([...pathIds, entry.id])}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md py-0.5 text-left"
                    >
                      <Folder className="h-4 w-4 shrink-0 text-honey" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-xs font-medium text-foreground">
                          {entry.name}
                        </span>
                        <span className="block text-[10px] text-muted-foreground">
                          {t("room.files.type.folder")}
                        </span>
                      </span>
                    </button>
                  ) : (
                    <div className="flex min-w-0 flex-1 items-center gap-2 py-0.5">
                      <FileIcon file={entry} />
                      <div className="min-w-0 flex-1">
                        <p
                          className={cn(
                            "truncate text-xs font-medium",
                            isActiveFile(entry) ? "text-primary" : "text-foreground",
                          )}
                        >
                          {entry.name}
                        </p>
                        <p className="truncate text-[10px] text-muted-foreground">
                          {t(
                            entry.mediaType === "lyric"
                              ? "room.files.type.lyric"
                              : entry.mediaType === "live"
                                ? "room.files.type.live"
                                : entry.mediaType === "audio"
                                  ? "room.files.type.audio"
                                  : "room.files.type.vod",
                          )}
                          {entry.duration > 0 ? `（${formatClock(entry.duration)}）` : ""}
                          {entry.source === "netease" && (
                            <span className="ml-1.5 rounded border border-mint/30 bg-mint/10 px-1 py-px text-[9px] font-semibold text-mint">
                              {t("room.files.source.netease")}
                            </span>
                          )}
                          {entry.source === "bilibili" && (
                            <span className="ml-1.5 rounded border border-sakura/30 bg-sakura/10 px-1 py-px text-[9px] font-semibold text-sakura">
                              {t("room.files.source.bilibili")}
                            </span>
                          )}
                          {entry.source === "qq" && (
                            <span className="ml-1.5 rounded border border-sky/30 bg-sky/10 px-1 py-px text-[9px] font-semibold text-sky">
                              {t("room.files.source.qq")}
                            </span>
                          )}
                          {entry.source === "hongguo" && (
                            <span className="ml-1.5 rounded border border-honey/30 bg-honey/10 px-1 py-px text-[9px] font-semibold text-honey">
                              {t("room.files.source.hongguo")}
                            </span>
                          )}
                          {entry.source === "storage" && (
                            <span
                              title={entry.storageName ?? undefined}
                              className={cn(
                                "ml-1.5 rounded border px-1 py-px text-[9px] font-semibold",
                                entry.storageId
                                  ? "border-primary/30 bg-primary/10 text-primary"
                                  : "border-destructive/40 bg-destructive/10 text-danger-ink",
                              )}
                            >
                              {t("room.files.source.storage")}
                              {entry.storageName ? ` ${entry.storageName}` : ""}
                            </span>
                          )}
                          {entry.direct && entry.mediaType !== "lyric" && (
                            <span className="ml-1.5 rounded border border-primary/30 bg-primary/10 px-1 py-px text-[9px] font-semibold text-primary">
                              {t("room.files.linkMode.direct")}
                            </span>
                          )}
                          {entry.kind === "item" &&
                            entry.source !== "hongguo" &&
                            compatibilityWarning(entry.name) && (
                            <span
                              data-stf-compat-warning
                              role="img"
                              aria-label={t("media.compat.warning")}
                              title={`${t("media.compat.warning")}；${t("media.compat.hint")}`}
                              className="ml-1.5 inline-flex align-middle text-honey"
                            >
                              <AlertTriangle className="h-3 w-3" />
                            </span>
                          )}
                        </p>
                      </div>
                    </div>
                  )}

                  {canControl && (
                    <div className="flex shrink-0 items-center gap-0.5">
                      {entry.kind === "folder" && category === "listen" && (
                        <button
                          type="button"
                          disabled={
                            Boolean(playingKey) ||
                            !items.some(
                              (item) =>
                                item.category === "listen" &&
                                isListenFile(item) &&
                                (item.parentId ?? null) === entry.id,
                            )
                          }
                          onClick={() => void handleFolderListenPlay(entry)}
                          title={t("room.files.playInListen")}
                          aria-label={t("room.files.playInListen")}
                          className={cn(iconButtonClass, "text-primary hover:bg-primary/15 hover:text-primary")}
                        >
                          {playingKey === `folder:${entry.id}:listen` ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Headphones className="h-3.5 w-3.5" />
                          )}
                        </button>
                      )}
                      {entry.kind === "item" && isWatchFile(entry) && (
                        <button
                          type="button"
                          disabled={Boolean(playingKey)}
                          onClick={() => void handlePlay(entry, "watch")}
                          title={t("room.files.playInWatch")}
                          aria-label={t("feature.watch")}
                          className={cn(iconButtonClass, "text-primary hover:bg-primary/15 hover:text-primary")}
                        >
                          {playingKey === `${entry.id}:watch` ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <MonitorPlay className="h-3.5 w-3.5" />
                          )}
                        </button>
                      )}
                      {entry.kind === "item" && isListenFile(entry) && (
                        <button
                          type="button"
                          disabled={Boolean(playingKey)}
                          onClick={() => void handlePlay(entry, "listen")}
                          title={t("room.files.playInListen")}
                          aria-label={t("feature.listen")}
                          className={cn(iconButtonClass, "text-primary hover:bg-primary/15 hover:text-primary")}
                        >
                          {playingKey === `${entry.id}:listen` ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Headphones className="h-3.5 w-3.5" />
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => startRename(entry)}
                        className={iconButtonClass}
                        title={t("room.files.rename")}
                        aria-label={t("room.files.rename")}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(entry)}
                        className={cn(iconButtonClass, "hover:text-destructive")}
                        title={t("room.files.delete")}
                        aria-label={t("room.files.delete")}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </li>
              ),
            )}
          </ul>
        )}
      </div>

      {shownError && (
        <p role="alert" className="text-xs font-medium text-danger-ink">
          {shownError}
        </p>
      )}
      {!canControl && (
        <p className="text-[11px] text-muted-foreground/75">{t("room.files.readonly")}</p>
      )}

      <RoomFileAddDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        initialMode={addMode}
        code={code}
        category={category}
        parentId={currentFolder?.id ?? null}
        parentName={currentFolder?.name}
        listenRemaining={listenRemaining}
        onCreated={invalidate}
        onPlayCreated={handlePlayCreated}
      />
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open && !deletePending) setDeleteTarget(null);
        }}
        title={
          deleteTarget?.kind === "folder"
            ? t("room.files.delete.folderTitle")
            : t("room.files.delete.fileTitle")
        }
        description={
          deleteTarget?.kind === "folder"
            ? t("room.files.delete.folderDesc", { name: deleteTarget?.name ?? "" })
            : t("room.files.delete.fileDesc", { name: deleteTarget?.name ?? "" })
        }
        confirmLabel={t("room.files.delete.confirm")}
        danger
        pending={deletePending}
        onConfirm={() => void handleDelete()}
      />
    </section>
  );
}
