import { useCallback, useEffect, useRef, useState } from "react";

import { t } from "@/i18n";
import { api, type RoomFile } from "@/lib/api";
import {
  addErrorMessage,
  formatBatchFailureFeedback,
  runBatchBestEffort,
} from "@/lib/add-batch";
import { normalizeFolderName, resolveTargetFolder } from "@/lib/add-folder";
import { planListenTarget } from "@/lib/listen-capacity";
import {
  MAX_CLOUD_PICKER_FILES,
  type CloudPickerFile,
  type CloudPickerSelection,
  type CloudPickerSelectionRemoval,
} from "../CloudStoragePicker";
import type { AddSourceContext } from "./types";

export function useCloudSource(ctx: AddSourceContext) {
  const [selection, setSelection] = useState<CloudPickerSelection | null>(null);
  const [removal, setRemoval] = useState<CloudPickerSelectionRemoval>({
    token: 0,
    paths: [],
  });
  const removalTokenRef = useRef(0);

  useEffect(() => {
    if (!ctx.open) return;
    setSelection(null);
    removalTokenRef.current = 0;
    setRemoval({ token: 0, paths: [] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.open, ctx.category, ctx.initialMode]);

  const handleSelectionChange = useCallback(
    (next: CloudPickerSelection | null) => {
      setSelection(next);
    },
    [],
  );

  function removeSucceededPaths(paths: string[]) {
    const unique = Array.from(new Set(paths));
    if (unique.length === 0) return;
    removalTokenRef.current += 1;
    const drop = new Set(unique);
    setRemoval({ token: removalTokenRef.current, paths: unique });
    setSelection((prev) =>
      prev
        ? { ...prev, files: prev.files.filter((file) => !drop.has(file.remotePath)) }
        : prev,
    );
  }

  async function submit() {
    if (!ctx.beginBusy()) return;
    try {
      ctx.setError(null);
      const current = selection;
      if (!current || current.files.length === 0) {
        ctx.setError(t("cloud.picker.noneSelected"));
        return;
      }
      const baseFiles = current.files.slice(0, MAX_CLOUD_PICKER_FILES);
      let targetParentId = ctx.parentId;
      let folderCreated = false;
      let files: readonly RoomFile[] | null = null;

      if (ctx.category === "listen") {
        files = await ctx.fetchLatestFiles();
        const folderName =
          current.kind === "folder"
            ? normalizeFolderName(current.folderName, "云存储")
            : null;
        const plan = planListenTarget({
          files,
          parentId: ctx.parentId,
          parentName: ctx.parentName,
          folderName,
          fallbackFolderName: "云存储",
          selectedCount: baseFiles.length,
        });
        if (plan.currentFull) {
          ctx.setError(t("room.files.capacityFull"));
          return;
        }
        if (folderName && plan.targetFull) {
          ctx.setError(t("room.files.capacityFull"));
          return;
        }
        const allowed = baseFiles.slice(0, plan.allowedCount);
        if (allowed.length === 0) {
          ctx.setError(t("room.files.capacityFull"));
          return;
        }
        if (current.kind === "folder" && folderName) {
          const resolved = await resolveTargetFolder(
            {
              parentId: ctx.parentId,
              parentName: ctx.parentName,
              category: ctx.category,
              cache: ctx.folderCache,
              loadFiles: async () => files ?? [],
              createFolder: (body) => api.rooms.createFolder(ctx.code, body),
            },
            folderName,
            "云存储",
          );
          targetParentId = resolved.folderId;
          folderCreated = resolved.created;
        }
        await addBatch(current, allowed, targetParentId, folderCreated);
        return;
      }

      if (current.kind === "folder") {
        const folderName = normalizeFolderName(current.folderName, "云存储");
        const resolved = await resolveTargetFolder(
          {
            parentId: ctx.parentId,
            parentName: ctx.parentName,
            category: ctx.category,
            cache: ctx.folderCache,
            loadFiles: () => ctx.fetchLatestFiles(),
            createFolder: (body) => api.rooms.createFolder(ctx.code, body),
          },
          folderName,
          "云存储",
        );
        targetParentId = resolved.folderId;
        folderCreated = resolved.created;
      }
      await addBatch(current, baseFiles, targetParentId, folderCreated);
    } catch (err) {
      ctx.setError(addErrorMessage(err, t("common.error")));
    } finally {
      ctx.endBusy();
    }
  }

  async function addBatch(
    current: CloudPickerSelection,
    filesToAdd: readonly CloudPickerFile[],
    targetParentId: string | null,
    folderCreated: boolean,
  ) {
    const succeededPaths: string[] = [];
    const results = await runBatchBestEffort({
      items: filesToAdd,
      createdBefore: folderCreated,
      errorFallback: t("common.error"),
      addItem: async (file) => {
        await api.rooms.createItem(ctx.code, {
          name: file.name.slice(0, 80),
          url: "",
          mediaType: file.mediaType,
          duration: file.duration ?? 0,
          direct: file.direct,
          parentId: targetParentId,
          source: "storage",
          storageId: current.storageId,
          remotePath: file.remotePath,
          artist: file.artist || null,
          album: file.album || null,
          cover: null,
        });
      },
      onSuccess: (file) => {
        succeededPaths.push(file.remotePath);
      },
    });
    if (succeededPaths.length > 0) removeSucceededPaths(succeededPaths);
    if (results.createdAny) ctx.onCreated();
    const feedback = formatBatchFailureFeedback({
      attemptedCount: filesToAdd.length,
      successCount: results.successCount,
      failureReasons: results.failureReasons,
      unit: "item",
    });
    if (feedback) ctx.setError(feedback);
    else ctx.onOpenChange(false);
  }

  return {
    selection,
    removal,
    handleSelectionChange,
    submit,
  };
}
