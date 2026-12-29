import { describe, expect, it } from "vitest";

import type {
  NeteaseResolveResponse,
  NeteaseSearchItem,
  NeteaseSong,
  QqResolveResponse,
  QqSong,
} from "@/lib/api";
import { MAX_LISTEN_DIRECTORY_ENTRIES } from "@/lib/room-file-play";
import { MAX_QQ_PLAYLIST_SELECTION } from "../QQMusicParsePanel";
import {
  musicBatchFolderName,
  musicItemBaseTitle,
  neteaseMusicAdapter,
  qqMusicAdapter,
} from "./musicAdapters";

function neteaseSong(overrides: Partial<NeteaseSong> = {}): NeteaseSong {
  return {
    id: 101,
    name: "歌曲",
    artists: "歌手",
    album: "专辑",
    cover: "https://example.com/cover.jpg",
    duration: 200,
    fee: 0,
    vip: false,
    playable: true,
    ...overrides,
  };
}

function qqSong(overrides: Partial<QqSong> = {}): QqSong {
  return {
    mid: "0039MnYb0qxYhV",
    name: "QQ歌曲",
    artists: "QQ歌手",
    album: "QQ专辑",
    cover: "https://example.com/qq.jpg",
    duration: 180,
    vip: false,
    ...overrides,
  };
}

describe("music batch folder naming", () => {
  it("uses playlist/song names for resolve batches with fallbacks", () => {
    const info: NeteaseResolveResponse = {
      kind: "playlist",
      name: "  我的歌单  ",
      creator: "",
      cover: "",
      total: 1,
      songs: [],
    };
    expect(
      musicBatchFolderName(neteaseMusicAdapter, { info, searchQuery: "忽略" }),
    ).toBe("我的歌单");
    expect(
      musicBatchFolderName(neteaseMusicAdapter, {
        info: { ...info, name: " \t " },
      }),
    ).toBe("网易云歌单");

    const qqInfo: QqResolveResponse = {
      kind: "playlist",
      name: "QQ 歌单",
      creator: "",
      cover: "",
      total: 1,
      songs: [],
    };
    expect(musicBatchFolderName(qqMusicAdapter, { info: qqInfo })).toBe("QQ 歌单");
    expect(
      musicBatchFolderName(qqMusicAdapter, {
        info: { ...qqInfo, name: "" },
      }),
    ).toBe("QQ 音乐歌单");
  });

  it("uses search query keywords for search batches with source fallbacks", () => {
    expect(
      musicBatchFolderName(neteaseMusicAdapter, {
        info: null,
        searchQuery: " 周杰伦 ",
      }),
    ).toBe("周杰伦");
    expect(
      musicBatchFolderName(neteaseMusicAdapter, {
        info: null,
        searchQuery: "   ",
      }),
    ).toBe("网易云搜索");
    expect(
      musicBatchFolderName(qqMusicAdapter, { info: null, searchQuery: "林俊杰" }),
    ).toBe("林俊杰");
    expect(
      musicBatchFolderName(qqMusicAdapter, { info: null, searchQuery: "" }),
    ).toBe("QQ 音乐搜索");
  });

  it("truncates long names to 80 Unicode code points", () => {
    const name = musicBatchFolderName(qqMusicAdapter, {
      info: null,
      searchQuery: "😀".repeat(100),
    });
    expect(Array.from(name)).toHaveLength(80);
  });
});

describe("music item builders", () => {
  it("shares base title formatting", () => {
    expect(musicItemBaseTitle({ name: "歌", artists: "手" })).toBe("歌 - 手");
    expect(musicItemBaseTitle({ name: "歌", artists: "" })).toBe("歌");
  });

  it("builds NetEase item payloads with direct/proxy and metadata preserved", () => {
    const song = neteaseSong({ id: 555, artists: "", cover: "" });
    const item = neteaseMusicAdapter.buildItem(song, {
      name: "02 歌曲 - 歌手",
      parentId: "folder-1",
      direct: true,
    });
    expect(item).toEqual({
      name: "02 歌曲 - 歌手",
      url: "https://music.163.com/song?id=555",
      mediaType: "audio",
      duration: 200,
      direct: true,
      parentId: "folder-1",
      source: "netease",
      neteaseId: 555,
      qqMid: undefined,
      artist: null,
      cover: null,
    });
    expect(item.album).toBeUndefined();
  });

  it("builds QQ item payloads preserving mid/direct and metadata", () => {
    const song = qqSong({ mid: "mid123", duration: 0 });
    const item = qqMusicAdapter.buildItem(song, {
      name: "QQ歌曲 - QQ歌手",
      parentId: null,
      direct: false,
    });
    expect(item).toMatchObject({
      name: "QQ歌曲 - QQ歌手",
      url: "https://y.qq.com/n/ryqq_v2/songDetail/mid123",
      mediaType: "audio",
      duration: 0,
      direct: false,
      parentId: null,
      source: "qq",
      qqMid: "mid123",
      artist: "QQ歌手",
      cover: "https://example.com/qq.jpg",
    });
  });

  it("encodes source selection limits and defaults", () => {
    expect(neteaseMusicAdapter.maxSelection).toBe(MAX_LISTEN_DIRECTORY_ENTRIES);
    expect(qqMusicAdapter.maxSelection).toBe(MAX_QQ_PLAYLIST_SELECTION);
    expect(neteaseMusicAdapter.selectionKey(neteaseSong({ id: 9 }))).toBe("9");
    expect(qqMusicAdapter.selectionKey(qqSong({ mid: "abc" }))).toBe("abc");

    const info: NeteaseResolveResponse = {
      kind: "playlist",
      name: "p",
      creator: "",
      cover: "",
      total: 2,
      songs: [
        neteaseSong({ id: 1, playable: false }),
        neteaseSong({ id: 2, playable: true }),
      ],
    };
    expect(neteaseMusicAdapter.defaultSelectedInfoSong(info)?.id).toBe(2);

    const searchItem: NeteaseSearchItem = { kind: "song", song: neteaseSong() };
    expect(neteaseMusicAdapter.songFromSearchItem(searchItem)?.id).toBe(101);
    expect(
      neteaseMusicAdapter.songFromSearchItem({ kind: "playlist" }),
    ).toBeNull();

    const qqInfo: QqResolveResponse = {
      kind: "song",
      name: "s",
      creator: "",
      cover: "",
      total: 0,
      songs: [qqSong({ mid: "first" }), qqSong({ mid: "second" })],
    };
    expect(qqMusicAdapter.defaultSelectedInfoSong(qqInfo)?.mid).toBe("first");
  });
});
