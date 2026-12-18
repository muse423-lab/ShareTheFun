import type { ActivityActionSender, ActionResult } from "@/activities";
import { api, type RoomFile } from "@/lib/api";

export type FileCategory = "watch" | "listen";

export function categoryLabelKey(category: FileCategory): "feature.watch" | "feature.listen" {
  return category === "watch" ? "feature.watch" : "feature.listen";
}


/** Whether a library item can be played in the "watch" stage activity. */
export function isWatchFile(file: RoomFile): boolean {
  return (
    file.kind === "item" &&
    file.mediaType !== "audio" &&
    file.mediaType !== "" &&
    Boolean(file.url)
  );
}

/** Whether a library item can be played in the "listen" stage activity. */
export function isListenFile(file: RoomFile): boolean {
  return file.kind === "item" && file.mediaType === "audio" && Boolean(file.url);
}

export function fileMediaLabelKey(mediaType: string): string {
  if (mediaType === "live") return "room.files.type.live";
  if (mediaType === "audio") return "room.files.type.audio";
  return "room.files.type.vod";
}

/**
 * Switch the current "watch" content to a library item. Starts the watch
 * activity first when another activity (or nothing) is on stage.
 */
export async function playFileInWatch(
  sendAction: ActivityActionSender,
  currentStageKind: string,
  file: RoomFile,
): Promise<ActionResult> {
  if (currentStageKind !== "watch") {
    const started = await sendAction("stage", "set", { kind: "watch" });
    if (!started.ok) return started;
  }
  const isLive = file.mediaType === "live";
  const sourceMeta =
    file.source === "bilibili"
      ? isLive && file.liveRoomId
        ? { source: "bilibili", liveRoomId: file.liveRoomId }
        : { source: "bilibili", bvid: file.bvid ?? "", cid: file.cid ?? 0 }
      : {};
  return sendAction("stage", "source.set", {
    url: file.url,
    kind: isLive ? "live" : "vod",
    title: file.name,
    duration: isLive ? 0 : file.duration || 0,
    direct: Boolean(file.direct),
    ...sourceMeta,
  });
}

/**
 * Switch the current "listen" playback to a library item: appends it to the
 * queue and starts it immediately (starting the listen activity if needed).
 */
export async function playFileInListen(
  sendAction: ActivityActionSender,
  currentStageKind: string,
  file: RoomFile,
): Promise<ActionResult> {
  if (currentStageKind !== "listen") {
    const started = await sendAction("stage", "set", { kind: "listen" });
    if (!started.ok) return started;
  }
  let title = file.name;
  let artist = file.artist ?? "";
  let cover = file.cover ?? "";
  if (file.source === "netease") {
    const base = file.name.replace(/^\d+\s+/, "");
    if (!artist || !cover) {
      if (file.neteaseId) {
        try {
          const resolved = await api.netease.resolve(String(file.neteaseId));
          const song = resolved.songs?.[0];
          if (song) {
            title = song.name;
            artist = song.artists || artist;
            cover = song.cover || cover;
          }
        } catch {
          // fall back to parsing the stored display name below
        }
      }
    }
    if (title === file.name) {
      if (artist) {
        const suffix = ` - ${artist}`;
        title = base.endsWith(suffix) ? base.slice(0, -suffix.length) : base;
      } else {
        const idx = base.lastIndexOf(" - ");
        if (idx > 0) {
          title = base.slice(0, idx);
          artist = base.slice(idx + 3);
        } else {
          title = base;
        }
      }
    }
  }
  const sourceMeta =
    file.source === "bilibili"
      ? { source: "bilibili", bvid: file.bvid ?? "", cid: file.cid ?? 0 }
      : file.source === "netease"
        ? { source: "netease", neteaseId: file.neteaseId ?? 0 }
        : {};
  return sendAction("stage", "playNow", {
    title: title || file.name,
    artist,
    cover,
    url: file.url,
    duration: file.duration || 0,
    direct: Boolean(file.direct),
    ...sourceMeta,
  });
}
