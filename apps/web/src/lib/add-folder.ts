import type { RoomFile } from "@/lib/api";
import type { FileCategory } from "@/lib/room-file-play";

export const MAX_ADD_FOLDER_NAME_LENGTH = 80;

const CONTROL_WHITESPACE_RE = /[\t\n\r\v\f\u0085\u2028\u2029]/g;

/**
 * Normalize a source-derived folder name: control whitespace becomes a half-width
 * space, surrounding whitespace is trimmed, empty text falls back, and the result
 * is truncated to at most 80 Unicode code points without splitting surrogate pairs.
 */
export function normalizeFolderName(
  raw: string | null | undefined,
  fallback: string,
): string {
  const cleaned = (raw ?? "").replace(CONTROL_WHITESPACE_RE, " ").trim();
  const base = cleaned || fallback;
  return Array.from(base).slice(0, MAX_ADD_FOLDER_NAME_LENGTH).join("");
}

/**
 * Pick the first candidate with meaningful text (control whitespace normalized
 * and trimmed) and normalize it as a folder name; otherwise use the fallback.
 */
export function pickFolderName(
  candidates: readonly (string | null | undefined)[],
  fallback: string,
): string {
  for (const candidate of candidates) {
    const cleaned = (candidate ?? "").replace(CONTROL_WHITESPACE_RE, " ").trim();
    if (cleaned) return normalizeFolderName(cleaned, fallback);
  }
  return normalizeFolderName("", fallback);
}

/** Session folder cache key scoped by parent directory, category and target name. */
export function addFolderCacheKey(
  parentId: string | null,
  category: FileCategory,
  folderName: string,
): string {
  return `${parentId ?? "root"}\u001f${category}\u001f${folderName}`;
}

/**
 * If the dialog's current directory is itself already a folder with the same
 * name, reuse it as the target to avoid nesting same-name folders.
 */
export function currentTargetFolderId(
  parentId: string | null,
  parentName: string | null | undefined,
  folderName: string,
): string | null {
  if (!parentId) return null;
  return (parentName ?? "").trim() === folderName ? parentId : null;
}

/** Find an existing folder directly under parentId (first match in list order). */
export function findTargetFolderId(
  files: readonly RoomFile[],
  parentId: string | null,
  category: FileCategory,
  folderName: string,
): string | null {
  const targetParent = parentId ?? null;
  const existing = files.find(
    (file) =>
      file.kind === "folder" &&
      file.category === category &&
      (file.parentId ?? null) === targetParent &&
      file.name.trim() === folderName,
  );
  return existing ? existing.id : null;
}

export interface ResolveTargetFolderDeps {
  parentId: string | null;
  parentName?: string | null;
  category: FileCategory;
  cache: Map<string, string>;
  loadFiles: () => Promise<readonly RoomFile[]>;
  createFolder: (body: {
    name: string;
    parentId: string | null;
    category: FileCategory;
  }) => Promise<RoomFile>;
}

export interface ResolvedTargetFolder {
  folderId: string;
  name: string;
  /** True only when this call created a new room folder. */
  created: boolean;
  reusedCurrent: boolean;
}

/**
 * Resolve the target folder for a batch add:
 * 1. reuse the current directory when it has the same name;
 * 2. reuse the first matching existing folder (room/category/parent/kind/trim);
 * 3. create one when missing.
 * Successful resolutions are cached for the dialog session; failures are not.
 */
export async function resolveTargetFolder(
  deps: ResolveTargetFolderDeps,
  rawName: string,
  fallback: string,
): Promise<ResolvedTargetFolder> {
  const name = normalizeFolderName(rawName, fallback);
  const key = addFolderCacheKey(deps.parentId, deps.category, name);
  const cached = deps.cache.get(key);
  if (cached) {
    return {
      folderId: cached,
      name,
      created: false,
      reusedCurrent: cached === deps.parentId,
    };
  }

  const currentId = currentTargetFolderId(deps.parentId, deps.parentName, name);
  if (currentId) {
    deps.cache.set(key, currentId);
    return { folderId: currentId, name, created: false, reusedCurrent: true };
  }

  const files = await deps.loadFiles();
  const existingId = findTargetFolderId(files, deps.parentId, deps.category, name);
  if (existingId) {
    deps.cache.set(key, existingId);
    return { folderId: existingId, name, created: false, reusedCurrent: false };
  }

  const created = await deps.createFolder({
    name,
    parentId: deps.parentId,
    category: deps.category,
  });
  deps.cache.set(key, created.id);
  return { folderId: created.id, name, created: true, reusedCurrent: false };
}
