import type { RoomFile } from "@/lib/api";
import {
  currentTargetFolderId,
  findTargetFolderId,
  normalizeFolderName,
} from "@/lib/add-folder";
import {
  listenDirectoryRemaining,
  MAX_LISTEN_DIRECTORY_ENTRIES,
  type FileCategory,
} from "@/lib/room-file-play";

/** Number of direct children (folders, items and hidden lyrics) in a directory. */
export function countDirectChildren(
  files: readonly RoomFile[],
  category: FileCategory,
  parentId: string | null,
): number {
  const targetParent = parentId ?? null;
  return files.filter(
    (file) =>
      file.category === category && (file.parentId ?? null) === targetParent,
  ).length;
}

export function listenDirectoryChildren(
  files: readonly RoomFile[],
  parentId: string | null,
): number {
  return countDirectChildren(files, "listen", parentId);
}

export function listenRemainingFor(
  files: readonly RoomFile[],
  parentId: string | null,
  max = MAX_LISTEN_DIRECTORY_ENTRIES,
): number {
  return listenDirectoryRemaining(listenDirectoryChildren(files, parentId), max);
}

export interface ListenTargetPlan {
  target: "current" | "folder";
  /** Normalized folder name when the batch writes into a subfolder. */
  folderName: string | null;
  /** Existing folder id (or current directory id when reusing it); null for a new folder. */
  folderId: string | null;
  /** True when a new folder still has to be created. */
  createsFolder: boolean;
  currentRemaining: number;
  targetRemaining: number;
  /** Number of selected entries allowed by the target directory capacity. */
  allowedCount: number;
  truncated: boolean;
  /** True when the target folder exists and has no free slots. */
  targetFull: boolean;
  /** True when the current directory has no free slots (blocks all listen adds). */
  currentFull: boolean;
}

/**
 * Compute listen capacity for a direct-to-current-directory add or a batch that
 * creates/reuses a target folder (current same-name reuse, existing child count,
 * or an empty new folder with up to 500 slots).
 */
export function planListenTarget(params: {
  files: readonly RoomFile[];
  parentId: string | null;
  parentName?: string | null;
  /** Target folder name; null/undefined writes directly into the current directory. */
  folderName?: string | null;
  fallbackFolderName?: string;
  selectedCount: number;
}): ListenTargetPlan {
  const selectedCount = Math.max(0, Math.floor(params.selectedCount));
  const currentRemaining = listenRemainingFor(params.files, params.parentId);
  const currentFull = currentRemaining <= 0;

  if (!params.folderName) {
    const allowedCount = Math.max(0, Math.min(selectedCount, currentRemaining));
    return {
      target: "current",
      folderName: null,
      folderId: params.parentId,
      createsFolder: false,
      currentRemaining,
      targetRemaining: currentRemaining,
      allowedCount,
      truncated: selectedCount > allowedCount,
      targetFull: currentFull,
      currentFull,
    };
  }

  const folderName = normalizeFolderName(
    params.folderName,
    params.fallbackFolderName ?? "未命名",
  );
  const currentId = currentTargetFolderId(
    params.parentId,
    params.parentName,
    folderName,
  );
  if (currentId) {
    const allowedCount = Math.max(0, Math.min(selectedCount, currentRemaining));
    return {
      target: "folder",
      folderName,
      folderId: currentId,
      createsFolder: false,
      currentRemaining,
      targetRemaining: currentRemaining,
      allowedCount,
      truncated: selectedCount > allowedCount,
      targetFull: currentRemaining <= 0,
      currentFull,
    };
  }

  const existingId = findTargetFolderId(
    params.files,
    params.parentId,
    "listen",
    folderName,
  );
  if (existingId) {
    const remaining = listenDirectoryRemaining(
      listenDirectoryChildren(params.files, existingId),
    );
    const allowedCount = Math.max(0, Math.min(selectedCount, remaining));
    return {
      target: "folder",
      folderName,
      folderId: existingId,
      createsFolder: false,
      currentRemaining,
      targetRemaining: remaining,
      allowedCount,
      truncated: selectedCount > allowedCount,
      targetFull: remaining <= 0,
      currentFull,
    };
  }

  const remaining = MAX_LISTEN_DIRECTORY_ENTRIES;
  const allowedCount = Math.max(0, Math.min(selectedCount, remaining));
  return {
    target: "folder",
    folderName,
    folderId: null,
    createsFolder: true,
    currentRemaining,
    targetRemaining: remaining,
    allowedCount,
    truncated: selectedCount > allowedCount,
    targetFull: false,
    currentFull,
  };
}

export interface UploadCapacityPlan<TA, TL> {
  audio: TA[];
  lyrics: TL[];
  selectedCount: number;
  truncated: boolean;
}

/**
 * Truncate upload files for the current listen directory: audio files take
 * slots first, then lyric files use whatever capacity remains.
 */
export function clampUploadFiles<TA, TL>(
  audio: readonly TA[],
  lyrics: readonly TL[],
  remaining: number | undefined,
): UploadCapacityPlan<TA, TL> {
  const selectedCount = audio.length + lyrics.length;
  if (remaining === undefined) {
    return {
      audio: [...audio],
      lyrics: [...lyrics],
      selectedCount,
      truncated: false,
    };
  }
  const safe = Math.max(0, Math.floor(remaining));
  const allowedAudio = audio.slice(0, safe);
  const lyricSlots = Math.max(0, safe - allowedAudio.length);
  const allowedLyrics = lyrics.slice(0, lyricSlots);
  return {
    audio: allowedAudio,
    lyrics: allowedLyrics,
    selectedCount,
    truncated: selectedCount > allowedAudio.length + allowedLyrics.length,
  };
}
