import { describe, expect, it } from "vitest";

import { compatibilityWarning } from "@/lib/media-compat";

describe("compatibilityWarning", () => {
  it("does not warn for browser-friendly media", () => {
    expect(compatibilityWarning("movie.mp4")).toBeNull();
    expect(compatibilityWarning("https://cdn.example/movie.webm?token=1")).toBeNull();
    expect(compatibilityWarning("song.mp3")).toBeNull();
    expect(compatibilityWarning("lyrics.lrc")).toBeNull();
  });

  it("flags common incompatible video/audio extensions", () => {
    expect(compatibilityWarning("Movie.MKV")).toBe("video");
    expect(compatibilityWarning("https://cdn.example/a.avi?x=1")).toBe("video");
    expect(compatibilityWarning("album.wma")).toBe("audio");
    expect(compatibilityWarning("track.ape")).toBe("audio");
  });

  it("reads the cloud stream name query parameter", () => {
    expect(
      compatibilityWarning(
        "/api/v1/rooms/ABC123/files/0b3b0f0e-8b2a-4a6f-9a5d-9f0c1c2d3e4f/stream?name=Movie.mkv&token=x",
      ),
    ).toBe("video");
    expect(
      compatibilityWarning(
        "/api/v1/rooms/ABC123/files/0b3b0f0e-8b2a-4a6f-9a5d-9f0c1c2d3e4f/stream?name=Song.mp3",
      ),
    ).toBeNull();
  });
});
