import { describe, expect, it } from "vitest";

import type { RoomFile } from "@/lib/api";
import {
  clampUploadFiles,
  countDirectChildren,
  listenDirectoryChildren,
  listenRemainingFor,
  planListenTarget,
} from "./listen-capacity";

function entry(
  id: string,
  name: string,
  options: {
    kind?: "folder" | "item";
    category?: "watch" | "listen";
    parentId?: string | null;
    mediaType?: string;
  } = {},
): RoomFile {
  return {
    id,
    roomId: "room-1",
    parentId: options.parentId ?? null,
    kind: options.kind ?? "item",
    name,
    category: options.category ?? "listen",
    mediaType: options.mediaType ?? (options.kind === "folder" ? "" : "audio"),
    url: options.kind === "folder" ? "" : "https://example.com/a.mp3",
    duration: 0,
    direct: false,
    source: "url",
    createdAt: "2026-12-25T00:00:00Z",
  };
}

function folder(id: string, name: string, parentId: string | null = null): RoomFile {
  return entry(id, name, { kind: "folder", parentId });
}

function fillDirectory(prefix: string, count: number, parentId: string | null = null): RoomFile[] {
  return Array.from({ length: count }, (_, i) =>
    entry(`${prefix}-${i}`, `${prefix} ${i}`, { parentId, mediaType: i % 5 === 0 ? "lyric" : "audio" }),
  );
}

describe("listen capacity counting", () => {
  it("counts files, folders and hidden lyrics in direct children only", () => {
    const files = [
      ...fillDirectory("root", 3),
      folder("f1", "歌单"),
      entry("nested", "嵌套", { parentId: "f1" }),
      entry("watch", "一起看", { category: "watch" }),
    ];
    expect(countDirectChildren(files, "listen", null)).toBe(4);
    expect(listenDirectoryChildren(files, null)).toBe(4);
    expect(listenRemainingFor(files, null)).toBe(496);
    expect(listenRemainingFor(files, "f1")).toBe(499);
  });
});

describe("planListenTarget", () => {
  it("truncates a direct-to-current-directory selection using remaining slots", () => {
    const files = fillDirectory("root", 498);
    const plan = planListenTarget({ files, parentId: null, selectedCount: 5 });
    expect(plan).toMatchObject({
      target: "current",
      folderName: null,
      createsFolder: false,
      currentRemaining: 2,
      targetRemaining: 2,
      allowedCount: 2,
      truncated: true,
      targetFull: false,
      currentFull: false,
    });
  });

  it("marks a full current directory", () => {
    const files = fillDirectory("root", 500);
    const plan = planListenTarget({ files, parentId: null, selectedCount: 1 });
    expect(plan.currentFull).toBe(true);
    expect(plan.allowedCount).toBe(0);
  });

  it("reuses the current directory when it has the target folder name", () => {
    const files = fillDirectory("root", 10);
    const plan = planListenTarget({
      files,
      parentId: "p1",
      parentName: " 歌单 ",
      folderName: "歌单",
      selectedCount: 3,
    });
    expect(plan).toMatchObject({
      target: "folder",
      folderName: "歌单",
      folderId: "p1",
      createsFolder: false,
      targetRemaining: 500,
      allowedCount: 3,
      truncated: false,
    });
  });

  it("counts direct children of an existing target folder (including lyrics/folders)", () => {
    const files = [
      ...fillDirectory("root", 1),
      folder("target", "歌单"),
      ...fillDirectory("t", 497, "target"),
      folder("nested", "子文件夹", "target"),
      entry("lyric", "歌词.lrc", { parentId: "target", mediaType: "lyric" }),
    ];
    const plan = planListenTarget({
      files,
      parentId: null,
      folderName: "歌单",
      selectedCount: 5,
    });
    expect(plan).toMatchObject({
      target: "folder",
      folderId: "target",
      createsFolder: false,
      targetRemaining: 1,
      allowedCount: 1,
      truncated: true,
      targetFull: false,
    });
  });

  it("reports a full reused target folder without creating a folder", () => {
    const files = [
      ...fillDirectory("root", 1),
      folder("target", "歌单"),
      ...fillDirectory("t", 500, "target"),
    ];
    const plan = planListenTarget({
      files,
      parentId: null,
      folderName: "歌单",
      selectedCount: 2,
    });
    expect(plan).toMatchObject({
      target: "folder",
      folderId: "target",
      createsFolder: false,
      targetRemaining: 0,
      allowedCount: 0,
      truncated: true,
      targetFull: true,
      currentFull: false,
    });
  });

  it("allows up to 500 entries in a new folder and normalizes fallback-able names", () => {
    const files = fillDirectory("root", 1);
    const plan = planListenTarget({
      files,
      parentId: null,
      folderName: " \t ",
      fallbackFolderName: "云存储",
      selectedCount: 520,
    });
    expect(plan).toMatchObject({
      target: "folder",
      folderName: "云存储",
      folderId: null,
      createsFolder: true,
      targetRemaining: 500,
      allowedCount: 500,
      truncated: true,
      targetFull: false,
    });
  });

  it("requires a current-directory slot for a new folder (current full blocks)", () => {
    const files = fillDirectory("root", 500);
    const plan = planListenTarget({
      files,
      parentId: null,
      folderName: "新歌单",
      selectedCount: 2,
    });
    expect(plan.currentFull).toBe(true);
    expect(plan.createsFolder).toBe(true);
  });
});

describe("clampUploadFiles", () => {
  it("allocates remaining capacity to audio first, then lyrics", () => {
    const audio = ["a1", "a2"];
    const lyrics = ["l1", "l2"];
    expect(clampUploadFiles(audio, lyrics, 3)).toEqual({
      audio: ["a1", "a2"],
      lyrics: ["l1"],
      selectedCount: 4,
      truncated: true,
    });
    expect(clampUploadFiles(audio, lyrics, 1)).toEqual({
      audio: ["a1"],
      lyrics: [],
      selectedCount: 4,
      truncated: true,
    });
    expect(clampUploadFiles(audio, lyrics, 0)).toEqual({
      audio: [],
      lyrics: [],
      selectedCount: 4,
      truncated: true,
    });
  });

  it("keeps everything when remaining is undefined or sufficient", () => {
    expect(clampUploadFiles(["a"], ["l"], undefined)).toEqual({
      audio: ["a"],
      lyrics: ["l"],
      selectedCount: 2,
      truncated: false,
    });
    expect(clampUploadFiles(["a"], ["l"], 10)).toEqual({
      audio: ["a"],
      lyrics: ["l"],
      selectedCount: 2,
      truncated: false,
    });
  });
});
