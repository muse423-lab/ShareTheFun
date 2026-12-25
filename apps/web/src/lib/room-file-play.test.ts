import { describe, expect, it } from "vitest";

import {
  clampToListenCapacity,
  listenDirectoryRemaining,
  listenTrackFromFile,
  MAX_LISTEN_DIRECTORY_ENTRIES,
} from "@/lib/room-file-play";
import type { RoomFile } from "@/lib/api";

describe("listenDirectoryRemaining", () => {
  it("counts files and folders against the 500-entry limit", () => {
    expect(MAX_LISTEN_DIRECTORY_ENTRIES).toBe(500);
    expect(listenDirectoryRemaining(0)).toBe(500);
    expect(listenDirectoryRemaining(499)).toBe(1);
    expect(listenDirectoryRemaining(500)).toBe(0);
    expect(listenDirectoryRemaining(501)).toBe(0);
  });

  it("treats negative or invalid counts as empty", () => {
    expect(listenDirectoryRemaining(-3)).toBe(500);
    expect(listenDirectoryRemaining(Number.NaN)).toBe(500);
  });
});

describe("clampToListenCapacity", () => {
  it("keeps the selection when the directory has no limit", () => {
    const items = ["a", "b", "c"];
    expect(clampToListenCapacity(items, undefined)).toEqual(items);
  });

  it("truncates the selection to the remaining slots", () => {
    expect(clampToListenCapacity(["a", "b", "c"], 2)).toEqual(["a", "b"]);
    expect(clampToListenCapacity(["a", "b"], 0)).toEqual([]);
    expect(clampToListenCapacity(["a", "b"], 10)).toEqual(["a", "b"]);
  });
});

describe("listenTrackFromFile", () => {
  it("carries media-server storage type and album metadata", () => {
    const file: RoomFile = {
      id: "f1",
      roomId: "r1",
      kind: "item",
      name: "Test Song",
      category: "listen",
      mediaType: "audio",
      url: "/api/v1/rooms/ABC/files/f1/stream?name=song1~a",
      duration: 120,
      direct: false,
      source: "storage",
      storageId: "s1",
      storageName: "Emby",
      storageType: "emby",
      remotePath: "lib/album/song1~a~bXNz",
      artist: "Test Artist",
      album: "Test Album",
      createdAt: "2026-12-24T00:00:00Z",
    };
    const track = listenTrackFromFile(file);
    expect(track.storageType).toBe("emby");
    expect(track.artist).toBe("Test Artist");
    expect(track.album).toBe("Test Album");
    expect(track.source).toBeUndefined();
    expect(track.direct).toBe(false);
  });
});
