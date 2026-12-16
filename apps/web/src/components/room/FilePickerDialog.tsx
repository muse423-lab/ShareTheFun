import { useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  AlertCircle,
  ArrowLeft,
  ChevronRight,
  Folder,
  FolderOpen,
  Loader2,
  MonitorPlay,
  Music2,
  Radio,
  Tv,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { useRoomFiles } from "@/hooks/useRoomFiles";
import { t } from "@/i18n";
import type { RoomFile } from "@/lib/api";
import { isListenFile, isWatchFile } from "@/lib/room-file-play";
import { formatClock } from "@/lib/sync-engine";
import { cn } from "@/lib/utils";

interface FilePickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  roomCode: string;
  /** "video" = watch activity (vod/live), "audio" = listen activity (audio). */
  filter: "video" | "audio";
  pending?: boolean;
  /** Returns true when the switch succeeded (dialog then closes). */
  onPick: (file: RoomFile) => Promise<boolean>;
}

function ItemIcon({ file }: { file: RoomFile }) {
  if (file.mediaType === "live") return <Radio className="h-4 w-4 text-sakura" />;
  if (file.mediaType === "audio") return <Music2 className="h-4 w-4 text-mint" />;
  return <Tv className="h-4 w-4 text-primary" />;
}

/**
 * Directory-aware picker over the room media library ("文件管理"), used by the
 * watch / listen stage views to switch the currently played file.
 */
export function FilePickerDialog({
  open,
  onOpenChange,
  roomCode,
  filter,
  pending = false,
  onPick,
}: FilePickerDialogProps) {
  const { items, isLoading, error } = useRoomFiles(roomCode, open);
  const [pathIds, setPathIds] = useState<string[]>([]);
  const [pickingId, setPickingId] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setPathIds([]);
      setLocalError(null);
      setPickingId(null);
    }
  }, [open]);

  const lastId = pathIds.length ? pathIds[pathIds.length - 1] : null;
  useEffect(() => {
    if (!open || isLoading || !lastId) return;
    if (!items.some((i) => i.id === lastId && i.kind === "folder")) {
      setPathIds([]);
    }
  }, [open, isLoading, items, lastId]);

  const path = useMemo(
    () =>
      pathIds
        .map((id) => items.find((i) => i.id === id && i.kind === "folder"))
        .filter((f): f is RoomFile => Boolean(f)),
    [pathIds, items],
  );
  const currentId = pathIds.length ? pathIds[pathIds.length - 1] : null;

  const category = filter === "video" ? "watch" : "listen";
  const entries = useMemo(() => {
    const matcher = filter === "video" ? isWatchFile : isListenFile;
    return items.filter((i) => {
      if ((i.parentId ?? null) !== currentId) return false;
      if (i.kind === "folder") return i.category === category;
      return matcher(i);
    });
  }, [items, currentId, filter, category]);

  const busy = pending || pickingId !== null;

  async function handlePick(file: RoomFile) {
    if (busy) return;
    setLocalError(null);
    setPickingId(file.id);
    const ok = await onPick(file);
    setPickingId(null);
    if (ok) {
      onOpenChange(false);
    } else {
      setLocalError(t("common.error"));
    }
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[88vh] w-[calc(100vw-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl border border-white/10 bg-elevated p-6 shadow-float focus:outline-none sm:p-7">
          <div className="flex items-start justify-between gap-3">
            <div>
              <Dialog.Title className="text-lg font-bold tracking-tight">
                {t("room.files.pick.title")}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-xs text-muted-foreground">
                {filter === "video"
                  ? t("room.files.pick.descVideo")
                  : t("room.files.pick.descAudio")}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button variant="ghost" size="icon" aria-label={t("common.close")}>
                <X className="h-4 w-4" />
              </Button>
            </Dialog.Close>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-1 rounded-xl border border-white/8 bg-white/[0.03] px-2 py-1.5 text-xs">
            <FolderOpen className="h-3.5 w-3.5 shrink-0 text-primary" />
            <button
              type="button"
              onClick={() => setPathIds([])}
              className={cn(
                "cursor-pointer rounded-md px-1.5 py-0.5 font-medium transition-colors hover:bg-white/[0.06]",
                path.length === 0 ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {t("room.files.root")}
            </button>
            {path.map((folder, idx) => (
              <span key={folder.id} className="inline-flex items-center gap-1">
                <ChevronRight className="h-3 w-3 text-muted-foreground/60" />
                <button
                  type="button"
                  onClick={() => setPathIds(pathIds.slice(0, idx + 1))}
                  className={cn(
                    "max-w-[140px] cursor-pointer truncate rounded-md px-1.5 py-0.5 font-medium transition-colors hover:bg-white/[0.06]",
                    idx === path.length - 1 ? "text-foreground" : "text-muted-foreground",
                  )}
                >
                  {folder.name}
                </button>
              </span>
            ))}
            {pathIds.length > 0 && (
              <button
                type="button"
                onClick={() => setPathIds(pathIds.slice(0, -1))}
                className="ml-auto inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground"
              >
                <ArrowLeft className="h-3 w-3" />
                {t("room.files.up")}
              </button>
            )}
          </div>

          <div className="mt-3 min-h-[180px] flex-1 overflow-y-auto rounded-xl border border-white/8 bg-white/[0.02] p-1.5">
            {isLoading ? (
              <div className="flex min-h-[168px] items-center justify-center text-muted-foreground">
                <Loader2 className="h-5 w-5 animate-spin" />
              </div>
            ) : error && items.length === 0 ? (
              <div className="flex min-h-[168px] flex-col items-center justify-center gap-2 px-4 text-center">
                <AlertCircle className="h-5 w-5 text-[#ffc3d2]" />
                <p className="text-xs text-muted-foreground">{t("common.error")}</p>
              </div>
            ) : entries.length === 0 ? (
              <div className="flex min-h-[168px] flex-col items-center justify-center gap-1.5 px-4 py-6 text-center">
                <FolderOpen className="h-6 w-6 text-muted-foreground/60" />
                <p className="text-xs font-medium text-muted-foreground">
                  {t("room.files.pick.empty")}
                </p>
                <p className="max-w-xs text-[11px] leading-relaxed text-muted-foreground/75">
                  {t("room.files.pick.emptyHint")}
                </p>
              </div>
            ) : (
              <ul className="space-y-0.5">
                {entries.map((entry) =>
                  entry.kind === "folder" ? (
                    <li key={entry.id}>
                      <button
                        type="button"
                        onClick={() => setPathIds([...pathIds, entry.id])}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-left text-xs transition-colors hover:bg-white/[0.05]"
                      >
                        <Folder className="h-4 w-4 text-honey" />
                        <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                          {entry.name}
                        </span>
                        <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
                      </button>
                    </li>
                  ) : (
                    <li key={entry.id}>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handlePick(entry)}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-left text-xs transition-colors hover:bg-primary/10 disabled:cursor-default disabled:opacity-60"
                      >
                        {pickingId === entry.id ? (
                          <Loader2 className="h-4 w-4 animate-spin text-primary" />
                        ) : (
                          <ItemIcon file={entry} />
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium text-foreground">
                            {entry.name}
                          </span>
                          <span className="block text-[10px] text-muted-foreground">
                            {t(
                              entry.mediaType === "live"
                                ? "room.files.type.live"
                                : entry.mediaType === "audio"
                                  ? "room.files.type.audio"
                                  : "room.files.type.vod",
                            )}
                            {entry.duration > 0 ? ` · ${formatClock(entry.duration)}` : ""}
                          </span>
                        </span>
                        <MonitorPlay className="h-3.5 w-3.5 shrink-0 text-primary" />
                      </button>
                    </li>
                  ),
                )}
              </ul>
            )}
          </div>

          {localError && (
            <p
              role="alert"
              className="mt-3 flex items-center gap-1.5 text-xs font-medium text-[#ffc3d2]"
            >
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              {localError}
            </p>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
