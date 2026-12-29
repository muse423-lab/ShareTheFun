import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  AlertCircle,
  Check,
  Cloud,
  Disc3,
  Film,
  Globe,
  Link2,
  Loader2,
  Music2,
  Tv,
  Upload,
  X,
  type LucideIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { t, type MessageKey } from "@/i18n";
import { api, type RoomFile } from "@/lib/api";
import { normalizeFolderName } from "@/lib/add-folder";
import {
  looksLikeBilibili,
  looksLikeNetease,
  looksLikeQQMusic,
} from "@/lib/add-source-input";
import { listenRemainingFor, planListenTarget } from "@/lib/listen-capacity";
import { createRequestSequence } from "@/lib/request-sequence";
import {
  categoryLabelKey,
  MAX_LISTEN_DIRECTORY_ENTRIES,
  type FileCategory,
} from "@/lib/room-file-play";
import { cn } from "@/lib/utils";
import { CloudStoragePicker } from "./CloudStoragePicker";
import { BilibiliTab } from "./add/BilibiliTab";
import { HongguoTab } from "./add/HongguoTab";
import { IptvTab } from "./add/IptvTab";
import { LinkTab } from "./add/LinkTab";
import { NeteaseTab } from "./add/NeteaseTab";
import { QqMusicTab } from "./add/QqMusicTab";
import { UploadTab } from "./add/UploadTab";
import { neteaseMusicAdapter, qqMusicAdapter } from "./add/musicAdapters";
import type { AddMode, AddSourceContext } from "./add/types";
import { useBilibiliSource } from "./add/useBilibiliSource";
import { useCloudSource } from "./add/useCloudSource";
import { useHongguoSource } from "./add/useHongguoSource";
import { useIptvSource } from "./add/useIptvSource";
import { useLinkFolderSource } from "./add/useLinkFolderSource";
import { useMusicSource } from "./add/useMusicSource";
import { useUploadSource } from "./add/useUploadSource";

interface RoomFileAddDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  code: string;
  /** Which file-management tree ("一起看" / "一起听") the content is added to. */
  category: FileCategory;
  /** Folder the new node is created in; null means the category root. */
  parentId: string | null;
  parentName?: string;
  /** Remaining direct children allowed in a music (listen) directory. */
  listenRemaining?: number;
  /** Mode selected when the dialog opens (link / upload / folder). */
  initialMode?: AddMode;
  onCreated: () => void;
  /** Optional add-and-play callback for single search results. */
  onPlayCreated?: (file: RoomFile) => void | Promise<void>;
}

/**
 * "添加到文件管理" dialog. The dialog shell owns the mode tabs, shared form
 * name, global error area and fixed footer; each source is handled by its own
 * hook/panel so state survives tab switches within one dialog session.
 */
export function RoomFileAddDialog({
  open,
  onOpenChange,
  code,
  category,
  parentId,
  parentName,
  listenRemaining,
  initialMode = "link",
  onCreated,
  onPlayCreated,
}: RoomFileAddDialogProps) {
  const [mode, setMode] = useState<AddMode>(initialMode);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [cloudVisited, setCloudVisited] = useState(initialMode === "cloud");
  const [hongguoEnabled, setHongguoEnabled] = useState(false);
  const [snapshotFiles, setSnapshotFiles] = useState<RoomFile[] | null>(null);

  const busyRef = useRef(false);
  const folderCacheRef = useRef<Map<string, string>>(new Map());
  const snapshotSeqRef = useRef(createRequestSequence());
  const snapshotSeq = snapshotSeqRef.current;
  const hongguoConfigReqRef = useRef(0);

  const beginBusy = useCallback((options?: { uploading?: boolean }) => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setPending(true);
    if (options?.uploading) setUploading(true);
    return true;
  }, []);

  const endBusy = useCallback(() => {
    busyRef.current = false;
    setPending(false);
    setUploading(false);
  }, []);

  const isBusy = useCallback(() => busyRef.current, []);

  const fetchLatestFiles = useCallback(async () => {
    const res = await api.rooms.files(code);
    return res.items ?? [];
  }, [code]);

  const refreshSnapshot = useCallback(() => {
    if (category !== "listen" || !code) return;
    const token = snapshotSeq.next();
    api.rooms
      .files(code)
      .then((res) => {
        if (snapshotSeq.isCurrent(token)) setSnapshotFiles(res.items ?? []);
      })
      .catch(() => {
        // Capacity hints stay on the prop value; submission re-fetches anyway.
      });
  }, [category, code, snapshotSeq]);

  const notifyCreated = useCallback(() => {
    onCreated();
    refreshSnapshot();
  }, [onCreated, refreshSnapshot]);

  const ctx: AddSourceContext = useMemo(
    () => ({
      open,
      initialMode,
      code,
      category,
      parentId,
      parentName,
      folderCache: folderCacheRef.current,
      onCreated: notifyCreated,
      onOpenChange,
      onPlayCreated,
      setError,
      beginBusy,
      endBusy,
      isBusy,
      setProgress,
      fetchLatestFiles,
    }),
    [
      open,
      initialMode,
      code,
      category,
      parentId,
      parentName,
      notifyCreated,
      onOpenChange,
      onPlayCreated,
      beginBusy,
      endBusy,
      isBusy,
      fetchLatestFiles,
    ],
  );

  // Reset the dialog to its entry mode and a blank form on every open; close
  // clears the global error and invalidates background capacity snapshots.
  useEffect(() => {
    if (open) {
      setMode(initialMode);
      setName("");
      setError(null);
      setPending(false);
      setUploading(false);
      setProgress(0);
      busyRef.current = false;
      folderCacheRef.current.clear();
      setCloudVisited(initialMode === "cloud");
      setSnapshotFiles(null);
      snapshotSeq.invalidate();
      if (category === "listen" && code) {
        const token = snapshotSeq.next();
        api.rooms
          .files(code)
          .then((res) => {
            if (snapshotSeq.isCurrent(token)) setSnapshotFiles(res.items ?? []);
          })
          .catch(() => {
            // Hints stay hidden; submission-time validation still applies.
          });
      }
    } else {
      snapshotSeq.invalidate();
      setSnapshotFiles(null);
      setError(null);
      setCloudVisited(false);
    }
  }, [open, category, initialMode, code, snapshotSeq]);

  // Query Hongguo availability each time the dialog opens or enters 一起看.
  // A failed check keeps the tab hidden without affecting other tabs.
  useEffect(() => {
    if (!open || category !== "watch") {
      hongguoConfigReqRef.current += 1;
      setHongguoEnabled(false);
      return;
    }
    const reqId = ++hongguoConfigReqRef.current;
    api.hongguo
      .config()
      .then((res) => {
        if (reqId !== hongguoConfigReqRef.current) return;
        setHongguoEnabled(Boolean(res.enabled));
      })
      .catch(() => {
        if (reqId !== hongguoConfigReqRef.current) return;
        setHongguoEnabled(false);
      });
  }, [open, category]);

  useEffect(() => {
    if (mode === "hongguo" && (category !== "watch" || !hongguoEnabled)) {
      setMode("link");
    }
  }, [mode, category, hongguoEnabled]);

  useEffect(() => {
    if (open && mode === "cloud") setCloudVisited(true);
  }, [open, mode]);

  const bili = useBilibiliSource(ctx);
  const netease = useMusicSource(neteaseMusicAdapter, ctx);
  const qq = useMusicSource(qqMusicAdapter, ctx);
  const iptv = useIptvSource(ctx, mode === "iptv");
  const hongguo = useHongguoSource(ctx);
  const upload = useUploadSource(ctx, name, setName);
  const linkFolder = useLinkFolderSource(ctx, name);
  const cloud = useCloudSource(ctx);

  const busy = pending || uploading;
  const effectiveListenRemaining =
    category === "listen"
      ? snapshotFiles !== null
        ? listenRemainingFor(snapshotFiles, parentId)
        : listenRemaining
      : undefined;
  const listenDirFull =
    category === "listen" &&
    effectiveListenRemaining !== undefined &&
    effectiveListenRemaining <= 0;

  const detectedLinkTarget: "bilibili" | "netease" | "qqmusic" | null =
    mode === "link"
      ? category === "watch" && looksLikeBilibili(linkFolder.url)
        ? "bilibili"
        : category === "listen" && looksLikeNetease(linkFolder.url)
          ? "netease"
          : category === "listen" && looksLikeQQMusic(linkFolder.url)
            ? "qqmusic"
            : null
      : null;

  function goToParse(target: "bilibili" | "netease" | "qqmusic") {
    const value = linkFolder.url.trim();
    setError(null);
    if (target === "bilibili") {
      setMode("bilibili");
      bili.setInput(value);
      void bili.parse(value);
    } else if (target === "qqmusic") {
      setMode("qqmusic");
      qq.setInput(value);
      void qq.parse(value);
    } else {
      setMode("netease");
      netease.setInput(value);
      void netease.parse(value);
    }
    linkFolder.setUrl("");
  }

  // ---- Listen capacity hints (current directory and target folder) ----
  const pendingListenAddCount =
    category === "listen"
      ? mode === "upload"
        ? upload.audioFiles.length + upload.lyricFiles.length
        : mode === "cloud" && cloud.selection?.kind === "files"
          ? cloud.selection.files.length
          : 0
      : 0;
  const listenCapacityExceeded =
    effectiveListenRemaining !== undefined &&
    pendingListenAddCount > effectiveListenRemaining;

  let targetListen: { name: string; selected: number } | null = null;
  if (category === "listen") {
    if (mode === "netease" && netease.targetFolderName) {
      targetListen = { name: netease.targetFolderName, selected: netease.selectedCount };
    } else if (mode === "qqmusic" && qq.targetFolderName) {
      targetListen = { name: qq.targetFolderName, selected: qq.selectedCount };
    } else if (mode === "cloud" && cloud.selection?.kind === "folder") {
      targetListen = {
        name: normalizeFolderName(cloud.selection.folderName, "云存储"),
        selected: cloud.selection.files.length,
      };
    }
  }
  const targetPlan = targetListen
    ? planListenTarget({
        files: snapshotFiles ?? [],
        parentId,
        parentName,
        folderName: targetListen.name,
        selectedCount: targetListen.selected,
      })
    : null;

  let truncationText: string | null = null;
  if (
    category === "listen" &&
    effectiveListenRemaining !== undefined &&
    !listenDirFull
  ) {
    if (targetListen && targetPlan && targetPlan.truncated) {
      truncationText =
        targetPlan.targetRemaining <= 0
          ? t("room.files.capacityFull")
          : t("room.files.capacityTruncatedTarget", {
              selected: targetListen.selected,
              remaining: targetPlan.targetRemaining,
            });
    } else if (listenCapacityExceeded) {
      truncationText = t("room.files.capacityTruncated", {
        selected: pendingListenAddCount,
        remaining: effectiveListenRemaining,
      });
    }
  }

  const modeTabs: [AddMode, MessageKey, LucideIcon][] =
    category === "watch"
      ? [
          ["link", "room.files.add.mode.link", Link2],
          ["upload", "room.files.add.mode.uploadVideo", Upload],
          ["bilibili", "room.files.add.mode.bilibili", Tv],
          ...(hongguoEnabled
            ? ([
                ["hongguo", "room.files.add.mode.hongguo", Film],
              ] as [AddMode, MessageKey, LucideIcon][])
            : []),
          ["iptv", "room.files.add.mode.iptv", Globe],
          ["cloud", "room.files.add.mode.cloud", Cloud],
        ]
      : [
          ["link", "room.files.add.mode.link", Link2],
          ["upload", "room.files.add.mode.uploadAudio", Upload],
          ["netease", "room.files.add.mode.netease", Music2],
          ["qqmusic", "room.files.add.mode.qqmusic", Disc3],
          ["cloud", "room.files.add.mode.cloud", Cloud],
        ];

  let submitLabel = t("room.files.add.submit.link");
  let submitDisabled = busy || listenDirFull;
  if (mode === "folder") {
    submitLabel = t("room.files.add.submit.folder");
  } else if (mode === "upload") {
    submitLabel = t("room.files.add.submit.upload");
  } else if (mode === "bilibili") {
    const count = bili.selectedCount;
    submitLabel = t("bilibili.parse.addSelected", { count });
    submitDisabled =
      busy || bili.loading || count === 0 || (!bili.info && !bili.search);
  } else if (mode === "netease") {
    const count = netease.selectedCount;
    submitLabel = t("netease.parse.addSelected", { count });
    submitDisabled =
      busy ||
      netease.loading ||
      count === 0 ||
      (!netease.info && !netease.search);
  } else if (mode === "iptv") {
    const count = iptv.selectedChannels.length;
    submitLabel = t("iptv.addSelected", { count });
    submitDisabled = busy || iptv.loading || count === 0;
  } else if (mode === "qqmusic") {
    if (!qq.info && qq.search) {
      submitLabel = t("qqmusic.parse.addSelected", { count: qq.selectedCount });
      submitDisabled = busy || qq.loading || qq.selectedCount === 0;
    } else {
      submitLabel =
        qq.info?.kind === "playlist"
          ? t("qqmusic.parse.addSelected", { count: qq.selectedCount })
          : t("qqmusic.parse.add");
      submitDisabled =
        busy || qq.loading || !qq.info || qq.selectedCount === 0;
    }
  } else if (mode === "hongguo") {
    const count = hongguo.selectedCount;
    submitLabel = t("hongguo.parse.addSelected", { count });
    submitDisabled = busy || hongguo.loading || count === 0;
  } else if (mode === "cloud") {
    const count = cloud.selection?.files.length ?? 0;
    submitLabel =
      cloud.selection?.kind === "folder"
        ? t("cloud.picker.importFolderCount", { count })
        : t("cloud.picker.addSelected", { count });
    submitDisabled = busy || count === 0;
  } else if (mode === "link" && detectedLinkTarget) {
    submitDisabled = true;
  }
  // A full music directory blocks every add mode, including tabs that
  // otherwise manage their own disabled state.
  submitDisabled = submitDisabled || listenDirFull;

  const multiUpload =
    mode === "upload" &&
    (category === "watch"
      ? upload.watchFiles.length > 1
      : upload.audioFiles.length > 1 || upload.lyricFiles.length > 1);

  const showSelectedCount =
    (mode === "bilibili" && (bili.info || bili.search)) ||
    (mode === "netease" && (netease.info || netease.search)) ||
    (mode === "qqmusic" &&
      (qq.info?.kind === "playlist" || (!qq.info && qq.search))) ||
    (mode === "hongguo" && Boolean(hongguo.search)) ||
    (mode === "cloud" && Boolean(cloud.selection)) ||
    mode === "iptv";
  const selectedCount =
    mode === "bilibili"
      ? bili.selectedCount
      : mode === "iptv"
        ? iptv.selectedChannels.length
        : mode === "qqmusic"
          ? qq.selectedCount
          : mode === "hongguo"
            ? hongguo.selectedCount
            : mode === "cloud"
              ? (cloud.selection?.files.length ?? 0)
              : netease.selectedCount;

  const cloudMode = mode === "cloud";

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (busyRef.current) return;
    setError(null);
    if (
      category === "listen" &&
      effectiveListenRemaining !== undefined &&
      effectiveListenRemaining <= 0
    ) {
      setError(t("room.files.capacityFull"));
      return;
    }
    if (mode === "bilibili") {
      void bili.addSelected();
      return;
    }
    if (mode === "netease") {
      void netease.addSelected();
      return;
    }
    if (mode === "cloud") {
      void cloud.submit();
      return;
    }
    if (mode === "iptv") {
      void iptv.addSelected();
      return;
    }
    if (mode === "qqmusic") {
      void qq.addSelected();
      return;
    }
    if (mode === "hongguo") {
      void hongguo.addSelected();
      return;
    }
    if (mode === "folder") {
      void linkFolder.submitFolder();
      return;
    }
    if (mode === "link") {
      if (detectedLinkTarget) return;
      void linkFolder.submitLink();
      return;
    }
    void upload.submitUpload();
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!busy && !busyRef.current) onOpenChange(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="stf-overlay fixed inset-0 z-50 bg-black/55" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex h-[86dvh] max-h-[880px] w-[90vw] max-w-5xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden acrylic rounded-2xl focus:outline-none max-sm:inset-x-0 max-sm:bottom-0 max-sm:top-auto max-sm:h-[88dvh] max-sm:max-h-none max-sm:w-full max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-b-none max-sm:rounded-t-xl">
          {/* Fixed header */}
          <div className="flex shrink-0 items-start justify-between gap-3 border-b border-white/8 px-6 pb-4 pt-6">
            <div className="min-w-0">
              <Dialog.Title className="text-xl font-bold tracking-tight">
                {t("room.files.add.title")}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {t("room.files.add.desc")}
              </Dialog.Description>
              <p className="mt-2 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                <span className="shrink-0">{t("room.files.add.location")}</span>
                <span className="truncate font-semibold text-foreground">
                  {parentName || t("room.files.root")}
                </span>
                <span className="shrink-0 font-semibold text-primary">
                  {t(categoryLabelKey(category))}
                </span>
              </p>
            </div>
            <Dialog.Close asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("common.close")}
                disabled={busy}
                className="shrink-0"
              >
                <X className="h-4 w-4" />
              </Button>
            </Dialog.Close>
          </div>

          <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col" noValidate>
            {/* Scrollable body */}
            <div
              className={cn(
                "flex min-h-0 flex-1 flex-col gap-4 px-6 py-4",
                cloudMode ? "overflow-hidden" : "overflow-y-auto",
              )}
            >
              {category === "listen" && listenRemaining !== undefined && (
                <p
                  data-stf-listen-capacity
                  role={listenDirFull ? "alert" : undefined}
                  className={cn(
                    "rounded-lg border px-3 py-2 text-[11px] leading-relaxed",
                    listenDirFull
                      ? "border-destructive/35 bg-destructive/10 font-medium text-danger-ink"
                      : "border-primary/25 bg-primary/[0.06] text-muted-foreground",
                  )}
                >
                  {listenDirFull
                    ? t("room.files.capacityFull")
                    : t("room.files.capacityRemaining", {
                        remaining: effectiveListenRemaining ?? listenRemaining ?? 0,
                        max: MAX_LISTEN_DIRECTORY_ENTRIES,
                      })}
                  {truncationText && (
                    <span
                      data-stf-listen-truncated
                      className="mt-1 block font-medium text-honey"
                    >
                      {truncationText}
                    </span>
                  )}
                </p>
              )}
              {initialMode !== "folder" && (
                <div className="flex flex-wrap items-center gap-2">
                  {modeTabs.map(([value, key, Icon]) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={mode === value}
                      disabled={busy}
                      onClick={() => {
                        setMode(value);
                        setError(null);
                      }}
                      className={cn(
                        "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition-colors disabled:cursor-default disabled:opacity-60",
                        mode === value
                          ? "border-primary/60 bg-primary/20 text-primary"
                          : "border-white/10 bg-white/[0.03] text-muted-foreground hover:border-white/25 hover:text-foreground",
                      )}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      {t(key)}
                    </button>
                  ))}
                </div>
              )}

              {mode !== "bilibili" && mode !== "netease" && mode !== "iptv" && mode !== "qqmusic" && mode !== "hongguo" && mode !== "cloud" && !multiUpload && (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="file-add-name">
                    {mode === "folder"
                      ? t("room.files.field.folderName")
                      : t("room.files.field.name")}
                  </Label>
                  <Input
                    id="file-add-name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={
                      mode === "folder"
                        ? t("room.files.field.folderName.placeholder")
                        : t("room.files.field.name.placeholder")
                    }
                    maxLength={80}
                  />
                </div>
              )}

              {mode === "link" && (
                <LinkTab
                  category={category}
                  busy={busy}
                  url={linkFolder.url}
                  setUrl={linkFolder.setUrl}
                  linkType={linkFolder.linkType}
                  setLinkType={linkFolder.setLinkType}
                  direct={linkFolder.direct}
                  setDirect={linkFolder.setDirect}
                  duration={linkFolder.duration}
                  setDuration={linkFolder.setDuration}
                  detectedLinkTarget={detectedLinkTarget}
                  onGoParse={goToParse}
                />
              )}

              {mode === "upload" && (
                <UploadTab
                  category={category}
                  busy={busy}
                  uploading={uploading}
                  progress={progress}
                  watchFiles={upload.watchFiles}
                  audioFiles={upload.audioFiles}
                  lyricFiles={upload.lyricFiles}
                  onWatchFile={upload.handleWatchFile}
                  onAudioFile={upload.handleAudioFile}
                  onLyricFile={upload.handleLyricFile}
                />
              )}

              {mode === "bilibili" && <BilibiliTab source={bili} busy={busy} />}

              {mode === "hongguo" && <HongguoTab source={hongguo} busy={busy} />}

              {mode === "iptv" && <IptvTab source={iptv} busy={busy} />}

              {(cloudVisited || mode === "cloud") && (
                <CloudStoragePicker
                  category={category}
                  hidden={mode !== "cloud"}
                  removal={cloud.removal}
                  onSelectionChange={cloud.handleSelectionChange}
                />
              )}

              {mode === "qqmusic" && <QqMusicTab source={qq} busy={busy} />}

              {mode === "netease" && <NeteaseTab source={netease} busy={busy} />}
            </div>

            {error && (
              <div className="flex shrink-0 px-6 pb-2">
                <p
                  role="alert"
                  className="flex w-full items-center gap-1.5 rounded-xl border border-destructive/35 bg-destructive/10 px-3.5 py-2.5 text-xs font-medium text-danger-ink"
                >
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  {error}
                </p>
              </div>
            )}

            {/* Fixed footer */}
            <div className="flex shrink-0 items-center justify-end gap-2.5 border-t border-white/8 px-6 py-4">
              {showSelectedCount && (
                <span className="mr-auto text-[11px] text-muted-foreground">
                  {t("room.files.selectedCount", { count: selectedCount })}
                </span>
              )}
              <Dialog.Close asChild>
                <Button type="button" variant="outline" disabled={busy}>
                  {t("common.cancel")}
                </Button>
              </Dialog.Close>
              <Button type="submit" disabled={submitDisabled}>
                {busy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Check className="h-4 w-4" />
                )}
                {submitLabel}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
