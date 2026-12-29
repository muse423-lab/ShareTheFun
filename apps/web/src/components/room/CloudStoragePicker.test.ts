import { describe, expect, it } from "vitest";

import {
  DEFAULT_CLOUD_PICKER_BATCH_MODE,
  entryTypeLabel,
  isFnosStorageType,
  isMediaServerStorageType,
  isProxyOnlyMediaServerStorageType,
  resolvePickerDirect,
  shouldShowPickerBatchMode,
  storageEntriesQueryKey,
  toPickerFile,
} from "./CloudStoragePicker";
import type { CloudStorageEntry } from "@/lib/api";

function entry(overrides: Partial<CloudStorageEntry>): CloudStorageEntry {
  return {
    name: "示例条目",
    path: "mtrack/track-1",
    isDir: false,
    size: 0,
    ...overrides,
  };
}

describe("fnos storage type detection", () => {
  it("treats fnos as a media server connection but not proxy-only", () => {
    expect(isMediaServerStorageType("fnos")).toBe(true);
    expect(isMediaServerStorageType("emby")).toBe(true);
    expect(isMediaServerStorageType("jellyfin")).toBe(true);
    expect(isFnosStorageType("fnos")).toBe(true);
    expect(isFnosStorageType("emby")).toBe(false);
    expect(isProxyOnlyMediaServerStorageType("fnos")).toBe(false);
    expect(isProxyOnlyMediaServerStorageType("emby")).toBe(true);
    expect(isProxyOnlyMediaServerStorageType("jellyfin")).toBe(true);
  });

  it("keeps object stores and webdav out of the media-server branch", () => {
    expect(isMediaServerStorageType("minio")).toBe(false);
    expect(isMediaServerStorageType("webdav")).toBe(false);
    expect(isMediaServerStorageType("openlist")).toBe(false);
    expect(isMediaServerStorageType(null)).toBe(false);
  });
});

describe("picker batch mode", () => {
  it("shows the direct/proxy switch for fnos and non-media stores but hides it for emby/jellyfin", () => {
    expect(shouldShowPickerBatchMode("fnos")).toBe(true);
    expect(shouldShowPickerBatchMode("webdav")).toBe(true);
    expect(shouldShowPickerBatchMode("openlist")).toBe(true);
    expect(shouldShowPickerBatchMode("minio")).toBe(true);
    expect(shouldShowPickerBatchMode("emby")).toBe(false);
    expect(shouldShowPickerBatchMode("jellyfin")).toBe(false);
  });

  it("defaults to proxy", () => {
    expect(DEFAULT_CLOUD_PICKER_BATCH_MODE).toBe("proxy");
    expect(resolvePickerDirect("fnos", DEFAULT_CLOUD_PICKER_BATCH_MODE)).toBe(false);
  });

  it("passes batchMode through for fnos selections and forces proxy for emby/jellyfin", () => {
    expect(resolvePickerDirect("fnos", "proxy")).toBe(false);
    expect(resolvePickerDirect("fnos", "direct")).toBe(true);
    expect(resolvePickerDirect("emby", "direct")).toBe(false);
    expect(resolvePickerDirect("jellyfin", "direct")).toBe(false);
    expect(resolvePickerDirect("webdav", "direct")).toBe(true);
    expect(resolvePickerDirect("minio", "direct")).toBe(true);
  });
});

describe("storageEntriesQueryKey", () => {
  it("includes the category so watch and listen caches never collide", () => {
    const watchKey = storageEntriesQueryKey("storage-1", "", "watch");
    const listenKey = storageEntriesQueryKey("storage-1", "", "listen");
    expect(watchKey).toEqual(["storage-entries", "storage-1", "", "watch"]);
    expect(listenKey).toEqual(["storage-entries", "storage-1", "", "listen"]);
    expect(watchKey).not.toEqual(listenKey);
  });
});

describe("entryTypeLabel", () => {
  it("labels fnos music playlists and albums", () => {
    expect(entryTypeLabel(entry({ itemType: "musicPlaylist" }), "")).toBe("歌单");
    expect(entryTypeLabel(entry({ itemType: "musicAlbum" }), "")).toBe("专辑");
    expect(entryTypeLabel(entry({ itemType: "audio" }), "audio")).toBe("歌曲");
  });

  it("labels fnos video entity types", () => {
    expect(entryTypeLabel(entry({ itemType: "library" }), "")).toBe("媒体库");
    expect(entryTypeLabel(entry({ itemType: "movie" }), "vod")).toBe("电影");
    expect(entryTypeLabel(entry({ itemType: "series" }), "")).toBe("剧集");
    expect(entryTypeLabel(entry({ itemType: "season" }), "")).toBe("季");
    expect(entryTypeLabel(entry({ itemType: "episode" }), "vod")).toBe("单集");
    expect(entryTypeLabel(entry({ itemType: "video" }), "vod")).toBe("视频");
  });
});

describe("toPickerFile", () => {
  it("keeps structured fnos music metadata and forwards direct=true", () => {
    const direct = resolvePickerDirect("fnos", "direct");
    const file = toPickerFile(
      entry({
        name: " 示例歌曲 ",
        path: "mtrack/track-1",
        mediaType: "audio",
        itemType: "audio",
        artist: "歌手 A / 歌手 B",
        album: "示例专辑",
        duration: 215.5,
        container: "flac",
        hasThumbnail: true,
      }),
      "audio",
      direct,
    );
    expect(file).toEqual({
      remotePath: "mtrack/track-1",
      name: " 示例歌曲 ",
      mediaType: "audio",
      artist: "歌手 A / 歌手 B",
      album: "示例专辑",
      duration: 215.5,
      container: "flac",
      direct: true,
    });
  });

  it("forwards direct=false for fnos selections in proxy mode", () => {
    const direct = resolvePickerDirect("fnos", "proxy");
    const audio = toPickerFile(
      entry({
        name: "示例歌曲",
        path: "mtrack/track-2",
        mediaType: "audio",
        itemType: "audio",
        artist: "示例歌手",
        album: "示例专辑",
        duration: 180,
      }),
      "audio",
      direct,
    );
    const video = toPickerFile(
      entry({
        name: "示例电影",
        path: "vplay/movie-1",
        mediaType: "vod",
        itemType: "movie",
        duration: 5400,
        container: "mkv",
      }),
      "vod",
      direct,
    );
    expect(audio.direct).toBe(false);
    expect(video.direct).toBe(false);
  });

  it("forwards direct=true for fnos video selections in direct mode", () => {
    const direct = resolvePickerDirect("fnos", "direct");
    const file = toPickerFile(
      entry({
        name: "示例电影",
        path: "vplay/movie-1",
        mediaType: "vod",
        itemType: "movie",
        duration: 5400,
        container: "mkv",
      }),
      "vod",
      direct,
    );
    expect(file.mediaType).toBe("vod");
    expect(file.duration).toBe(5400);
    expect(file.direct).toBe(true);
  });

  it("still forces direct=false for emby/jellyfin structured entries", () => {
    for (const kind of ["emby", "jellyfin"] as const) {
      const direct = resolvePickerDirect(kind, "direct");
      const file = toPickerFile(
        entry({
          name: "示例歌曲",
          path: "item~audio-1",
          mediaType: "audio",
          itemType: "audio",
          artist: "示例歌手",
          album: "示例专辑",
          duration: 200,
        }),
        "audio",
        direct,
      );
      expect(file.direct).toBe(false);
    }
  });

  it("keeps the legacy filename-based behavior for non itemType entries", () => {
    const file = toPickerFile(
      entry({
        name: "歌手 - 歌曲.mp3",
        path: "Music/歌手 - 歌曲.mp3",
      }),
      "audio",
      true,
    );
    expect(file.name).toBe("歌曲");
    expect(file.artist).toBe("歌手");
    expect(file.direct).toBe(true);
  });
});
