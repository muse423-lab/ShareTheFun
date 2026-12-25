import { describe, expect, it } from "vitest";

import type { RoomFile } from "@/lib/api";
import {
  currentHongguoFolderId,
  findHongguoFolderId,
  hongguoFolderCacheKey,
  hongguoFolderName,
} from "./hongguo-folder";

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

function item(id: string, name: string, parentId: string | null = null): RoomFile {
  return {
    id,
    roomId: "room-1",
    parentId,
    kind: "item",
    name,
    category: "watch",
    mediaType: "vod",
    url: "https://www.hongguo.com/drama/hg-1001?episode=ep-1",
    duration: 90,
    direct: false,
    source: "hongguo",
    hongguoDramaId: "hg-1001",
    hongguoEpisodeId: "ep-1",
    createdAt: "2026-12-25T00:00:00Z",
  };
}

describe("hongguoFolderName", () => {
  it("trims the drama title and keeps it when within the limit", () => {
    expect(hongguoFolderName("  重生之都市神医  ")).toBe("重生之都市神医");
  });

  it("falls back to 红果短剧 for empty or missing titles", () => {
    expect(hongguoFolderName("")).toBe("红果短剧");
    expect(hongguoFolderName("   ")).toBe("红果短剧");
    expect(hongguoFolderName(null)).toBe("红果短剧");
    expect(hongguoFolderName(undefined)).toBe("红果短剧");
  });

  it("truncates to 80 Unicode code points", () => {
    expect(hongguoFolderName("长".repeat(90))).toBe("长".repeat(80));
    const emoji = hongguoFolderName("😀".repeat(100));
    expect(Array.from(emoji)).toHaveLength(80);
    expect(emoji).toBe("😀".repeat(80));
  });
});

describe("hongguoFolderCacheKey", () => {
  it("scopes the cache by destination folder and drama id", () => {
    expect(hongguoFolderCacheKey(null, "hg-1001")).toBe("root:hg-1001");
    expect(hongguoFolderCacheKey("folder-1", "hg-1001")).toBe("folder-1:hg-1001");
    expect(hongguoFolderCacheKey("folder-1", "hg-1001")).not.toBe(
      hongguoFolderCacheKey("folder-2", "hg-1001"),
    );
  });
});

describe("currentHongguoFolderId", () => {
  it("reuses the current directory when its name already matches the drama", () => {
    expect(currentHongguoFolderId("folder-1", " 重生之都市神医 ", "重生之都市神医")).toBe(
      "folder-1",
    );
  });

  it("does not reuse root or differently named directories", () => {
    expect(currentHongguoFolderId(null, "重生之都市神医", "重生之都市神医")).toBeNull();
    expect(currentHongguoFolderId("folder-1", "其它目录", "重生之都市神医")).toBeNull();
    expect(currentHongguoFolderId("folder-1", undefined, "重生之都市神医")).toBeNull();
  });
});

describe("findHongguoFolderId", () => {
  const folderName = "重生之都市神医";

  it("reuses an existing same-name watch folder directly under parentId", () => {
    const files = [
      folder("f-other", folderName, "other-parent"),
      folder("f-listen", folderName, "parent-1", "listen"),
      item("i-1", folderName, "parent-1"),
      folder("f-match", folderName, "parent-1"),
    ];
    expect(findHongguoFolderId(files, "parent-1", folderName)).toBe("f-match");
  });

  it("finds same-name folders in the root directory", () => {
    const files = [folder("f-root", folderName, null), folder("f-child", folderName, "f-root")];
    expect(findHongguoFolderId(files, null, folderName)).toBe("f-root");
  });

  it("returns null when no matching folder exists", () => {
    const files = [folder("f-other", "别的剧", "parent-1")];
    expect(findHongguoFolderId(files, "parent-1", folderName)).toBeNull();
    expect(findHongguoFolderId([], null, folderName)).toBeNull();
  });

  it("has no matching folder when an existing folder is only an item or different category", () => {
    const files = [
      item("i-1", folderName, "parent-1"),
      folder("f-listen", folderName, "parent-1", "listen"),
    ];
    expect(findHongguoFolderId(files, "parent-1", folderName)).toBeNull();
  });

  it("matches folder names after trimming surrounding whitespace", () => {
    const files = [folder("f-match", `  ${folderName}  `, "parent-1")];
    expect(findHongguoFolderId(files, "parent-1", folderName)).toBe("f-match");
  });
});
