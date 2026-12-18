import { describe, expect, it } from "vitest";
import {
  detectMediaFormat,
  isRelayUrl,
  playbackMediaUrl,
  proxiedMediaUrl,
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

  it("falls back to HLS for extension-less live URLs", () => {
    expect(detectMediaFormat("https://live.example.com/channel/1", { live: true })).toBe("hls");
    expect(detectMediaFormat("https://live.example.com/channel/1", { live: false })).toBe("native");
    expect(detectMediaFormat("https://live.example.com/channel/1.flv", { live: true })).toBe("flv");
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

  it("returns the raw URL for direct playback", () => {
    const raw = "http://192.168.1.138:9000/pic/movie.mp4";
    expect(playbackMediaUrl(raw, true)).toBe(raw);
    expect(playbackMediaUrl(raw, false)).toBe(
      `/api/v1/proxy/media?url=${encodeURIComponent(raw)}`,
    );
    expect(playbackMediaUrl("/api/v1/relay/abc.mp3")).toBe("/api/v1/relay/abc.mp3");
  });
});
