import { useEffect, useRef, useState, type ChangeEvent } from "react";

import { t } from "@/i18n";
import { api } from "@/lib/api";
import {
  addErrorMessage,
  formatBatchFailureFeedback,
  runBatchBestEffort,
} from "@/lib/add-batch";
import { stripExt } from "@/lib/add-source-input";
import { clampUploadFiles, listenRemainingFor } from "@/lib/listen-capacity";
import { readMediaDuration } from "@/lib/media-meta";
import type { AddSourceContext } from "./types";

export function useUploadSource(
  ctx: AddSourceContext,
  name: string,
  setName: (name: string) => void,
) {
  const [watchFiles, setWatchFiles] = useState<File[]>([]);
  const [audioFiles, setAudioFiles] = useState<File[]>([]);
  const [lyricFiles, setLyricFiles] = useState<File[]>([]);
  const uploadNamingRef = useRef<{ shared: boolean } | null>(null);

  useEffect(() => {
    if (!ctx.open) return;
    setWatchFiles([]);
    setAudioFiles([]);
    setLyricFiles([]);
    uploadNamingRef.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.open, ctx.category, ctx.initialMode]);

  function handleWatchFile(e: ChangeEvent<HTMLInputElement>) {
    const next = Array.from(e.target.files ?? []);
    if (next.length > 0) {
      setWatchFiles(next);
      uploadNamingRef.current = null;
      if (next.length === 1) {
        if (!name.trim()) setName(stripExt(next[0].name).slice(0, 80));
      } else {
        setName("");
      }
    }
    e.target.value = "";
  }

  function handleAudioFile(e: ChangeEvent<HTMLInputElement>) {
    const next = Array.from(e.target.files ?? []);
    if (next.length > 0) {
      setAudioFiles(next);
      uploadNamingRef.current = null;
      if (next.length === 1) {
        if (!name.trim()) setName(stripExt(next[0].name).slice(0, 80));
      } else {
        // Multiple files each keep their own filename as the item name.
        setName("");
      }
    }
    e.target.value = "";
  }

  function handleLyricFile(e: ChangeEvent<HTMLInputElement>) {
    const next = Array.from(e.target.files ?? []);
    if (next.length > 0) {
      setLyricFiles(next);
      uploadNamingRef.current = null;
      if (next.length === 1) {
        if (!name.trim()) setName(stripExt(next[0].name).slice(0, 80));
      } else {
        setName("");
      }
    }
    e.target.value = "";
  }

  async function submitUpload() {
    if (ctx.isBusy()) return;
    if (ctx.category === "watch") {
      if (watchFiles.length === 0) {
        ctx.setError(t("room.files.error.fileRequired"));
        return;
      }
    } else if (audioFiles.length === 0 && lyricFiles.length === 0) {
      ctx.setError(t("room.files.add.noUpload"));
      return;
    }
    if (!ctx.beginBusy({ uploading: true })) return;
    try {
      ctx.setError(null);
      ctx.setProgress(0);

      if (ctx.category === "watch") {
        const filesSnapshot = [...watchFiles];
        const singleName = name.trim();
        const results = await runBatchBestEffort({
          items: filesSnapshot,
          errorFallback: t("common.error"),
          addItem: async (watch) => {
            ctx.setProgress(0);
            const relay = await api.rooms.uploadRelay(ctx.code, watch, ctx.setProgress);
            const durationSec = await readMediaDuration(relay.url, "video");
            const itemName = (
              filesSnapshot.length === 1
                ? singleName || stripExt(watch.name)
                : stripExt(watch.name)
            ) || "未命名";
            await api.rooms.createItem(ctx.code, {
              name: itemName.slice(0, 80),
              url: relay.url,
              mediaType: "vod",
              duration: durationSec > 0 ? durationSec : 0,
              parentId: ctx.parentId,
            });
          },
          onSuccess: (watch) => {
            setWatchFiles((prev) => prev.filter((file) => file !== watch));
          },
        });
        if (results.createdAny) ctx.onCreated();
        const feedback = formatBatchFailureFeedback({
          attemptedCount: filesSnapshot.length,
          successCount: results.successCount,
          failureReasons: results.failureReasons,
          unit: "item",
        });
        if (feedback) ctx.setError(feedback);
        else ctx.onOpenChange(false);
        return;
      }

      const audioSnapshot = [...audioFiles];
      const lyricSnapshot = [...lyricFiles];
      const files = await ctx.fetchLatestFiles();
      const remaining = listenRemainingFor(files, ctx.parentId);
      if (remaining <= 0) {
        ctx.setError(t("room.files.capacityFull"));
        return;
      }
      const { audio: uploadAudio, lyrics: uploadLyrics } = clampUploadFiles(
        audioSnapshot,
        lyricSnapshot,
        remaining,
      );
      if (uploadAudio.length === 0 && uploadLyrics.length === 0) {
        ctx.setError(t("room.files.capacityFull"));
        return;
      }
      const audioCount = uploadAudio.length;
      const lyricCount = uploadLyrics.length;
      if (!uploadNamingRef.current) {
        uploadNamingRef.current = { shared: lyricCount === 1 && audioCount <= 1 };
      }
      const sharedNameRule = uploadNamingRef.current.shared;
      const singleName = name.trim();
      const displayName = (
        singleName ||
        (audioCount > 0
          ? stripExt(uploadAudio[0].name)
          : stripExt(uploadLyrics[0]?.name ?? ""))
      ).slice(0, 80);

      type UploadTask =
        | { kind: "audio"; file: File }
        | { kind: "lyric"; file: File };
      const tasks: UploadTask[] = [
        ...uploadAudio.map((file) => ({ kind: "audio" as const, file })),
        ...uploadLyrics.map((file) => ({ kind: "lyric" as const, file })),
      ];
      const results = await runBatchBestEffort({
        items: tasks,
        errorFallback: t("common.error"),
        addItem: async ({ kind, file }) => {
          ctx.setProgress(0);
          const relay = await api.rooms.uploadRelay(ctx.code, file, ctx.setProgress);
          if (kind === "audio") {
            const durationSec = await readMediaDuration(relay.url, "audio");
            const fallbackName = stripExt(file.name);
            const itemName = (
              audioCount === 1 ? singleName || fallbackName : fallbackName
            ) || "未命名";
            await api.rooms.createItem(ctx.code, {
              name: itemName.slice(0, 80),
              url: relay.url,
              mediaType: "audio",
              duration: durationSec > 0 ? durationSec : 0,
              parentId: ctx.parentId,
            });
          } else {
            const itemName = (
              sharedNameRule
                ? displayName || stripExt(file.name)
                : stripExt(file.name)
            ) || "未命名";
            await api.rooms.createItem(ctx.code, {
              name: itemName.slice(0, 80),
              url: relay.url,
              mediaType: "lyric",
              duration: 0,
              parentId: ctx.parentId,
            });
          }
        },
        onSuccess: ({ kind, file }) => {
          if (kind === "audio") {
            setAudioFiles((prev) => prev.filter((item) => item !== file));
          } else {
            setLyricFiles((prev) => prev.filter((item) => item !== file));
          }
        },
      });
      if (results.createdAny) ctx.onCreated();
      const feedback = formatBatchFailureFeedback({
        attemptedCount: tasks.length,
        successCount: results.successCount,
        failureReasons: results.failureReasons,
        unit: "item",
      });
      if (feedback) ctx.setError(feedback);
      else ctx.onOpenChange(false);
    } catch (err) {
      ctx.setError(addErrorMessage(err, t("common.error")));
    } finally {
      ctx.endBusy();
    }
  }

  return {
    watchFiles,
    audioFiles,
    lyricFiles,
    handleWatchFile,
    handleAudioFile,
    handleLyricFile,
    submitUpload,
  };
}
