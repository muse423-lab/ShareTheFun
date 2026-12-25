import { describe, expect, it } from "vitest";
import {
  appendQueryParam,
  detectMediaFormat,
  isCloudStreamUrl,
  isHongguoMediaUrl,
  isLocalMediaUrl,
  isRelayUrl,
  playbackMediaUrl,
  proxiedMediaUrl,
  withMediaAuth,
} from "@/lib/media-source";

describe("detectMediaFormat", () => {
  it("detects HLS and FLV by extension regardless of query string", () => {
    expect(detectMediaFormat("https://example.com/live/index.m3u8?token=1")).toBe("hls");
    expect(detectMediaFormat("https://example.com/live/stream.flv?key=abc")).toBe("flv");
  });

  it("uses native playback for mp4/webm/mp3/relay uploads", () => {
    expect(detectMediaFormat("https://example.com/movie.mp4")).toBe("native");
    expect(detectMediaFormat("https://example.com/song.mp3?x=1")).toBe("native");
    expect(detectMediaFormat("/api/v1/relay/abc.mp4")).toBe("native");
  });

  it("detects cloud stream extensions from the name query parameter", () => {
    expect(
      detectMediaFormat(
        "/api/v1/rooms/ABC123/files/0b3b0f0e-8b2a-4a6f-9a5d-9f0c1c2d3e4f/stream?name=clip.flv",
      ),
    ).toBe("flv");
    expect(
      detectMediaFormat(
        "/api/v1/rooms/ABC123/files/0b3b0f0e-8b2a-4a6f-9a5d-9f0c1c2d3e4f/stream?name=Movie.mp4",
      ),
    ).toBe("native");
  });

  it("detects media-server HLS fallback query on cloud streams", () => {
    expect(
      detectMediaFormat(
        "/api/v1/rooms/ABC123/files/0b3b0f0e-8b2a-4a6f-9a5d-9f0c1c2d3e4f/stream?name=item~v&hls=1&token=t",
      ),
    ).toBe("hls");
    expect(
      detectMediaFormat(
        "/api/v1/rooms/ABC123/files/0b3b0f0e-8b2a-4a6f-9a5d-9f0c1c2d3e4f/stream?name=item~a&transcode=1&token=t",
      ),
    ).toBe("native");
  });

  it("falls back to HLS for extension-less live URLs", () => {
    expect(detectMediaFormat("https://live.example.com/channel/1", { live: true })).toBe("hls");
    expect(detectMediaFormat("https://live.example.com/channel/1", { live: false })).toBe("native");
    expect(detectMediaFormat("https://live.example.com/channel/1.flv", { live: true })).toBe("flv");
  });
});

describe("media URL helpers", () => {
  it("appends query params and authenticates only same-origin API URLs", () => {
    expect(appendQueryParam("/stream?name=a", "hls", "1")).toBe("/stream?name=a&hls=1");
    expect(appendQueryParam("/stream", "transcode", "1")).toBe("/stream?transcode=1");
    expect(withMediaAuth("/api/v1/rooms/ABC/files/id/cover?token=x")).toBe(
      "/api/v1/rooms/ABC/files/id/cover?token=x",
    );
    expect(withMediaAuth("/api/v1/rooms/ABC/files/id/cover")).toBe(
      "/api/v1/rooms/ABC/files/id/cover",
    );
    expect(withMediaAuth("https://cdn.example/cover.jpg")).toBe("https://cdn.example/cover.jpg");
  });
});

describe("proxiedMediaUrl", () => {
  it("wraps remote URLs in the same-origin proxy", () => {
    expect(proxiedMediaUrl("https://cdn.example.com/a b.mp4")).toBe(
      `/api/v1/proxy/media?url=${encodeURIComponent("https://cdn.example.com/a b.mp4")}`,
    );
    expect(isRelayUrl("/api/v1/relay/x.mp4")).toBe(true);
  });

  it("keeps relayed upload URLs untouched", () => {
    expect(proxiedMediaUrl("/api/v1/relay/abc.mp3")).toBe("/api/v1/relay/abc.mp3");
  });

  it("keeps cloud-backed room stream URLs on the same-origin endpoint", () => {
    const cloud =
      "/api/v1/rooms/ABC123/files/0b3b0f0e-8b2a-4a6f-9a5d-9f0c1c2d3e4f/stream?name=Song.mp3";
    expect(isCloudStreamUrl(cloud)).toBe(true);
    expect(isLocalMediaUrl(cloud)).toBe(true);
    expect(proxiedMediaUrl(cloud)).toBe(cloud);
    expect(playbackMediaUrl(cloud, true)).toBe(cloud);
    expect(playbackMediaUrl(cloud, false)).toBe(cloud);
    expect(new URL(proxiedMediaUrl(cloud), "http://localhost").searchParams.get("token")).toBeNull();
  });

  it("keeps prepared Hongguo media URLs on the same-origin endpoint", () => {
    const media = "/api/v1/hongguo/media/2a4f6a5fec23f57d5b035368695a413d";
    expect(isHongguoMediaUrl(media)).toBe(true);
    expect(isHongguoMediaUrl(`${media}?token=abc`)).toBe(true);
    expect(isHongguoMediaUrl("/api/v1/hongguo/media/not-a-token")).toBe(false);
    expect(isLocalMediaUrl(media)).toBe(true);
    expect(proxiedMediaUrl(media)).toBe(media);
    expect(playbackMediaUrl(media, false)).toBe(media);
  });

  it("returns the raw URL for direct playback", () => {
    const raw = "http://192.168.1.138:9000/pic/movie.mp4";
    expect(playbackMediaUrl(raw, true)).toBe(raw);
    expect(playbackMediaUrl(raw, false)).toBe(
      `/api/v1/proxy/media?url=${encodeURIComponent(raw)}`,
    );
    expect(playbackMediaUrl("/api/v1/relay/abc.mp3")).toBe("/api/v1/relay/abc.mp3");
  });
});
