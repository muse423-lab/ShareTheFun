import { useEffect, useState } from "react";

import { t } from "@/i18n";
import { api } from "@/lib/api";
import { addErrorMessage } from "@/lib/add-batch";
import { listenRemainingFor } from "@/lib/listen-capacity";
import type { AddSourceContext, LinkMediaType } from "./types";

export function useLinkFolderSource(ctx: AddSourceContext, name: string) {
  const [url, setUrl] = useState("");
  const [linkType, setLinkType] = useState<LinkMediaType>(
    ctx.category === "listen" ? "audio" : "vod",
  );
  const [direct, setDirect] = useState(false);
  const [duration, setDuration] = useState("");

  useEffect(() => {
    if (!ctx.open) return;
    setUrl("");
    setLinkType(ctx.category === "listen" ? "audio" : "vod");
    setDirect(false);
    setDuration("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.open, ctx.category, ctx.initialMode]);

  async function ensureListenCapacity(): Promise<boolean> {
    if (ctx.category !== "listen") return true;
    const files = await ctx.fetchLatestFiles();
    if (listenRemainingFor(files, ctx.parentId) <= 0) {
      ctx.setError(t("room.files.capacityFull"));
      return false;
    }
    return true;
  }

  async function submitFolder() {
    if (ctx.isBusy()) return;
    const trimmed = name.trim();
    if (!trimmed) {
      ctx.setError(t("room.files.error.nameRequired"));
      return;
    }
    if (!ctx.beginBusy()) return;
    try {
      ctx.setError(null);
      if (!(await ensureListenCapacity())) return;
      await api.rooms.createFolder(ctx.code, {
        name: trimmed,
        parentId: ctx.parentId,
        category: ctx.category,
      });
      ctx.onCreated();
      ctx.onOpenChange(false);
    } catch (err) {
      ctx.setError(addErrorMessage(err, t("common.error")));
    } finally {
      ctx.endBusy();
    }
  }

  async function submitLink() {
    if (ctx.isBusy()) return;
    const displayName = name.trim();
    const mediaUrl = url.trim();
    if (!displayName) {
      ctx.setError(t("room.files.error.nameRequired"));
      return;
    }
    if (!mediaUrl) {
      ctx.setError(t("room.files.error.urlRequired"));
      return;
    }
    if (!ctx.beginBusy()) return;
    try {
      ctx.setError(null);
      if (!(await ensureListenCapacity())) return;
      const dur = Number(duration);
      if (ctx.category === "watch") {
        await api.rooms.createItem(ctx.code, {
          name: displayName,
          url: mediaUrl,
          mediaType: linkType === "live" ? "live" : "vod",
          duration:
            linkType === "live" || !Number.isFinite(dur) || dur <= 0 ? 0 : dur,
          direct,
          parentId: ctx.parentId,
        });
      } else {
        await api.rooms.createItem(ctx.code, {
          name: displayName,
          url: mediaUrl,
          mediaType: "audio",
          duration: !Number.isFinite(dur) || dur <= 0 ? 0 : dur,
          direct,
          parentId: ctx.parentId,
        });
      }
      ctx.onCreated();
      ctx.onOpenChange(false);
    } catch (err) {
      ctx.setError(addErrorMessage(err, t("common.error")));
    } finally {
      ctx.endBusy();
    }
  }

  return {
    url,
    setUrl,
    linkType,
    setLinkType,
    direct,
    setDirect,
    duration,
    setDuration,
    submitFolder,
    submitLink,
  };
}
