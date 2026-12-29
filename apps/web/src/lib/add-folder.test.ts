import { describe, expect, it, vi } from "vitest";

import type { RoomFile } from "@/lib/api";
import {
  addFolderCacheKey,
  currentTargetFolderId,
  findTargetFolderId,
  normalizeFolderName,
  pickFolderName,
  resolveTargetFolder,
} from "./add-folder";

function folder(
  id: string,
  name: string,
  parentId: string | null = null,
  category: "watch" | "listen" = "watch",
): RoomFile {
  return {
    id,
    roomId: "room-1",
    parentId,
    kind: "folder",
    name,
    category,
    mediaType: "",
    url: "",
    duration: 0,
    direct: false,
    source: "url",
    createdAt: "2026-12-25T00:00:00Z",
  };
}

function item(
  id: string,
  name: string,
  parentId: string | null = null,
  category: "watch" | "listen" = "watch",
): RoomFile {
  return {
    id,
    roomId: "room-1",
    parentId,
    kind: "item",
    name,
    category,
    mediaType: "vod",
    url: "https://example.com/a.mp4",
    duration: 10,
    direct: false,
    source: "url",
    createdAt: "2026-12-25T00:00:00Z",
  };
}

describe("normalizeFolderName", () => {
  it("trims surrounding whitespace and keeps normal spacing", () => {
    expect(normalizeFolderName("  我的 歌单  ", "回退")).toBe("我的 歌单");
  });

  it("replaces control whitespace with a single space before trimming", () => {
    expect(normalizeFolderName(" \t歌\n单\r ", "回退")).toBe("歌 单");
    expect(normalizeFolderName("\n\t", "回退")).toBe("回退");
  });

  it("falls back for empty or missing names", () => {
    expect(normalizeFolderName("", "Bilibili")).toBe("Bilibili");
    expect(normalizeFolderName("   ", "网易云歌单")).toBe("网易云歌单");
    expect(normalizeFolderName(null, "红果短剧")).toBe("红果短剧");
    expect(normalizeFolderName(undefined, "云存储")).toBe("云存储");
  });

  it("truncates to 80 Unicode code points without splitting surrogate pairs", () => {
    expect(normalizeFolderName("长".repeat(90), "回退")).toBe("长".repeat(80));
    const emoji = normalizeFolderName("😀".repeat(100), "回退");
    expect(Array.from(emoji)).toHaveLength(80);
    expect(emoji).toBe("😀".repeat(80));
  });
});

describe("pickFolderName", () => {
  it("uses the first non-empty candidate after cleaning", () => {
    expect(pickFolderName(["  ", "  合集标题 ", "其它"], "Bilibili")).toBe("合集标题");
    expect(pickFolderName(["\n\t", "视频标题"], "Bilibili")).toBe("视频标题");
    expect(pickFolderName([null, "", " "], "Bilibili")).toBe("Bilibili");
  });
});

describe("folder matching helpers", () => {
  it("builds cache keys scoped by parent, category and name", () => {
    expect(addFolderCacheKey(null, "watch", "X")).not.toBe(
      addFolderCacheKey("p1", "watch", "X"),
    );
    expect(addFolderCacheKey(null, "watch", "X")).not.toBe(
      addFolderCacheKey(null, "listen", "X"),
    );
    expect(addFolderCacheKey(null, "watch", "X")).not.toBe(
      addFolderCacheKey(null, "watch", "Y"),
    );
  });

  it("reuses the current directory only when parent exists and names match after trim", () => {
    expect(currentTargetFolderId("p1", " 剧名 ", "剧名")).toBe("p1");
    expect(currentTargetFolderId(null, "剧名", "剧名")).toBeNull();
    expect(currentTargetFolderId("p1", "其它", "剧名")).toBeNull();
    expect(currentTargetFolderId("p1", undefined, "剧名")).toBeNull();
  });

  it("matches kind=folder, category, parent and trimmed name exactly", () => {
    const files = [
      item("i-1", "同名", "p1"),
      folder("f-listen", "同名", "p1", "listen"),
      folder("f-other-parent", "同名", "p2"),
      folder("f-match", " 同名 ", "p1"),
      folder("f-second", "同名", "p1"),
    ];
    expect(findTargetFolderId(files, "p1", "watch", "同名")).toBe("f-match");
    expect(findTargetFolderId(files, null, "watch", "同名")).toBeNull();
    expect(findTargetFolderId(files, "p1", "listen", "同名")).toBe("f-listen");
  });

  it("does not match differently cased folder names", () => {
    const files = [folder("f-1", "abc", "p1")];
    expect(findTargetFolderId(files, "p1", "watch", "ABC")).toBeNull();
  });
});

describe("resolveTargetFolder", () => {
  it("reuses the current same-name folder without creating or loading files", async () => {
    const loadFiles = vi.fn();
    const createFolder = vi.fn();
    const cache = new Map<string, string>();
    const resolved = await resolveTargetFolder(
      {
        parentId: "p1",
        parentName: " 剧名 ",
        category: "watch",
        cache,
        loadFiles,
        createFolder,
      },
      "剧名",
      "红果短剧",
    );
    expect(resolved).toMatchObject({ folderId: "p1", created: false, reusedCurrent: true });
    expect(loadFiles).not.toHaveBeenCalled();
    expect(createFolder).not.toHaveBeenCalled();
    expect(cache.get(addFolderCacheKey("p1", "watch", "剧名"))).toBe("p1");
  });

  it("reuses an existing folder and does not create or duplicate a cached lookup", async () => {
    const files = [
      folder("f-other", "剧名", "other"),
      folder("f-listen", "剧名", "p1", "listen"),
      folder("f-one", "剧名", "p1"),
      folder("f-two", "剧名", "p1"),
    ];
    const loadFiles = vi.fn(async () => files);
    const createFolder = vi.fn();
    const cache = new Map<string, string>();
    const deps = {
      parentId: "p1",
      parentName: "其它",
      category: "watch" as const,
      cache,
      loadFiles,
      createFolder,
    };
    const first = await resolveTargetFolder(deps, " 剧名 ", "红果短剧");
    expect(first).toMatchObject({ folderId: "f-one", created: false, reusedCurrent: false });
    expect(loadFiles).toHaveBeenCalledTimes(1);
    expect(createFolder).not.toHaveBeenCalled();

    const second = await resolveTargetFolder(deps, "剧名", "红果短剧");
    expect(second).toMatchObject({ folderId: "f-one", created: false });
    expect(loadFiles).toHaveBeenCalledTimes(1);
  });

  it("creates a normalized folder once and caches it; control chars and long names are cleaned", async () => {
    const loadFiles = vi.fn(async () => [] as RoomFile[]);
    const createFolder = vi.fn(async (body) => ({
      ...folder("f-new", body.name, body.parentId, body.category),
    }));
    const cache = new Map<string, string>();
    const deps = {
      parentId: null,
      parentName: undefined,
      category: "watch" as const,
      cache,
      loadFiles,
      createFolder,
    };
    const raw = ` ${"😀".repeat(90)}\n第二行 `;
    const first = await resolveTargetFolder(deps, raw, "回退");
    expect(first.created).toBe(true);
    expect(first.folderId).toBe("f-new");
    expect(Array.from(first.name)).toHaveLength(80);
    expect(first.name).not.toMatch(/[\n\t\r]/);
    expect(createFolder).toHaveBeenCalledWith({
      name: first.name,
      parentId: null,
      category: "watch",
    });
    expect(cache.has(addFolderCacheKey(null, "watch", first.name))).toBe(true);

    const second = await resolveTargetFolder(deps, raw, "回退");
    expect(second).toMatchObject({ folderId: "f-new", created: false });
    expect(createFolder).toHaveBeenCalledTimes(1);
    expect(loadFiles).toHaveBeenCalledTimes(1);
  });

  it("uses the fallback name when raw text is empty", async () => {
    const createFolder = vi.fn(async (body) => ({
      ...folder("f-new", body.name, body.parentId, body.category),
    }));
    const resolved = await resolveTargetFolder(
      {
        parentId: null,
        parentName: undefined,
        category: "listen",
        cache: new Map(),
        loadFiles: async () => [],
        createFolder,
      },
      " \t ",
      "云存储",
    );
    expect(resolved.name).toBe("云存储");
    expect(createFolder).toHaveBeenCalledWith({
      name: "云存储",
      parentId: null,
      category: "listen",
    });
  });

  it("does not cache a folder when creation fails", async () => {
    const cache = new Map<string, string>();
    const createFolder = vi
      .fn()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(folder("f-new", "剧名"));
    const deps = {
      parentId: "p1",
      parentName: "其它",
      category: "watch" as const,
      cache,
      loadFiles: async () => [],
      createFolder,
    };
    await expect(resolveTargetFolder(deps, "剧名", "回退")).rejects.toThrow("boom");
    expect(cache.size).toBe(0);

    const retry = await resolveTargetFolder(deps, "剧名", "回退");
    expect(retry).toMatchObject({ folderId: "f-new", created: true });
    expect(createFolder).toHaveBeenCalledTimes(2);
  });
});
