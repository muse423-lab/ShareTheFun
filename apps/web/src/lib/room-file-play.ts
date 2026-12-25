import type { ActivityActionSender, ActionResult } from "@/activities";
import type { RoomFile } from "@/lib/api";

export type FileCategory = "watch" | "listen";

/** Maximum direct children (files + folders) allowed in a music directory. */
export const MAX_LISTEN_DIRECTORY_ENTRIES = 500;

/** Remaining entry slots in a music directory given its current child count. */
export function listenDirectoryRemaining(
  used: number,
  max = MAX_LISTEN_DIRECTORY_ENTRIES,
): number {
  const safeUsed = Number.isFinite(used) ? Math.max(0, Math.floor(used)) : 0;
  return Math.max(0, max - safeUsed);
}

/**
 * Limit a pending selection to the remaining capacity of a music directory.
 * `remaining === undefined` means the directory has no capacity limit.
 */
export function clampToListenCapacity<T>(
  items: readonly T[],
  remaining: number | undefined,
): T[] {
  if (remaining === undefined) return [...items];
  return items.slice(0, Math.max(0, remaining));
}

export function categoryLabelKey(category: FileCategory): "feature.watch" | "feature.listen" {
  return category === "watch" ? "feature.watch" : "feature.listen";
}


/** Whether a library item can be played in the "watch" stage activity. */
export function isWatchFile(file: RoomFile): boolean {
  if (
    file.kind !== "item" ||
    file.mediaType === "audio" ||
    file.mediaType === "" ||
    !file.url
  ) {
    return false;
  }
  // Hongguo items are resolved on demand from their drama/episode ids.
  if (file.source === "hongguo") {
    return Boolean(file.hongguoDramaId && file.hongguoEpisodeId);
  }
  return true;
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
      : file.source === "hongguo" && file.hongguoDramaId && file.hongguoEpisodeId
        ? {
            source: "hongguo",
            dramaId: file.hongguoDramaId,
            episodeId: file.hongguoEpisodeId,
          }
        : {};
  const storageMeta =
    file.source === "storage" &&
    (file.storageType === "emby" || file.storageType === "jellyfin")
      ? { storageType: file.storageType }
      : {};
  return sendAction("stage", "source.set", {
    fileId: file.id,
    url: file.url,
    kind: isLive ? "live" : "vod",
    title: file.name,
    duration: isLive ? 0 : file.duration || 0,
    direct: file.source === "hongguo" ? false : Boolean(file.direct),
    ...sourceMeta,
    ...storageMeta,
  });
}

export interface ListenTrackInput {
  fileId: string;
  title: string;
  artist?: string;
  album?: string;
  cover?: string;
  url: string;
  duration: number;
  direct: boolean;
  source?: string;
  bvid?: string;
  cid?: number;
  neteaseId?: number;
  qqMid?: string;
  storageType?: string;
}

/** Build the server playlist-track payload from a room library audio item. */
export function listenTrackFromFile(file: RoomFile): ListenTrackInput {
  let title = file.name;
  let artist = file.artist ?? "";
  const cover = file.cover ?? "";
  if (file.source === "netease") {
    const base = file.name.replace(/^\d+\s+/, "");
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
        : file.source === "qq"
          ? { source: "qq", qqMid: file.qqMid ?? "" }
          : {};
  const storageMeta =
    file.source === "storage" &&
    (file.storageType === "emby" || file.storageType === "jellyfin")
      ? { storageType: file.storageType }
      : {};
  return {
    fileId: file.id,
    title: title || file.name,
    artist,
    album: file.album ?? undefined,
    cover,
    url: file.url,
    duration: file.duration || 0,
    direct: Boolean(file.direct),
    ...sourceMeta,
    ...storageMeta,
  };
}

export interface ListenPlaylistContext {
  /** "root" for the category root, otherwise the folder's id. */
  folderId: string;
  folderName: string;
  /** Audio items directly inside the folder, in display order. */
  files: RoomFile[];
}

/**
 * Play a library audio item in "listen". When folder context is supplied the
 * folder itself becomes the playlist (replacing any previous queue) and the
 * clicked file starts playing inside it.
 */
export async function playFileInListen(
  sendAction: ActivityActionSender,
  currentStageKind: string,
  file: RoomFile,
  playlist?: ListenPlaylistContext,
): Promise<ActionResult> {
  if (currentStageKind !== "listen") {
    const started = await sendAction("stage", "set", { kind: "listen" });
    if (!started.ok) return started;
  }
  if (playlist && playlist.files.length > 0) {
    const files = playlist.files.some((f) => f.id === file.id)
      ? playlist.files
      : [...playlist.files, file];
    return sendAction("stage", "playFolder", {
      folderId: playlist.folderId,
      folderName: playlist.folderName,
      startFileId: file.id,
      tracks: files.map(listenTrackFromFile),
    });
  }
  return sendAction("stage", "playNow", { ...listenTrackFromFile(file) });
}
