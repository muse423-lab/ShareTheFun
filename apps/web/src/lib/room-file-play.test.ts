import { describe, expect, it } from "vitest";

import {
  clampToListenCapacity,
  listenDirectoryRemaining,
  MAX_LISTEN_DIRECTORY_ENTRIES,
} from "@/lib/room-file-play";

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
