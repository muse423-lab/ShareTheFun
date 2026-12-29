import type { RoomFile } from "@/lib/api";
import {
  currentTargetFolderId,
  findTargetFolderId,
  normalizeFolderName,
} from "@/lib/add-folder";

export const HONGGUO_FALLBACK_FOLDER_NAME = "红果短剧";
export const MAX_HONGGUO_FOLDER_NAME_LENGTH = 80;

/** Normalize a Hongguo drama title into a watch folder name (≤80 Unicode code points). */
export function hongguoFolderName(title: string | null | undefined): string {
  return normalizeFolderName(title, HONGGUO_FALLBACK_FOLDER_NAME);
}

/** Session cache key scoped by destination directory and drama id. */
export function hongguoFolderCacheKey(parentId: string | null, dramaId: string): string {
  return `${parentId ?? "root"}:${dramaId}`;
}

/**
 * If the dialog's current directory is itself already a folder with the same
 * name as the drama, reuse it as the target to avoid nesting same-name folders.
 */
export function currentHongguoFolderId(
  parentId: string | null,
  currentParentName: string | null | undefined,
  folderName: string,
): string | null {
  return currentTargetFolderId(parentId, currentParentName, folderName);
}

/** Find an existing watch folder with the given name directly under parentId. */
export function findHongguoFolderId(
  files: readonly RoomFile[],
  parentId: string | null,
  folderName: string,
): string | null {
  return findTargetFolderId(files, parentId, "watch", folderName);
}
