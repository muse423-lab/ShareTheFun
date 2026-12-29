import { describe, expect, it } from "vitest";

import { listenTrackFromFile } from "@/lib/room-file-play";
import type { RoomFile } from "@/lib/api";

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
