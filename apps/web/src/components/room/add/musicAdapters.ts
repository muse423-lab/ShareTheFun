import { api, type NeteaseResolveResponse, type NeteaseSearchItem, type NeteaseSong, type QqResolveResponse, type QqSearchItem, type QqSong, type RoomItemCreateRequest } from "@/lib/api";
import { normalizeFolderName } from "@/lib/add-folder";
import { isNeteaseParseInput, isQqParseInput } from "@/lib/add-source-input";
import { MAX_LISTEN_DIRECTORY_ENTRIES } from "@/lib/room-file-play";
import {
  MAX_QQ_PLAYLIST_SELECTION,
  qqMusicSelectionKey,
} from "../QQMusicParsePanel";
import { neteaseSelectionKey } from "../NeteaseParsePanel";
import type { MusicSearchType } from "../SearchResultPanels";

export interface MusicSongCommon {
  name: string;
  artists: string;
}

export interface MusicInfoCommon {
  name: string;
}

export interface MusicSourceAdapter<
  TSong extends MusicSongCommon,
  TInfo extends MusicInfoCommon,
  TSearchItem,
> {
  id: "netease" | "qq";
  /** Source-level selection cap preserved from the existing UI behavior. */
  maxSelection: number;
  /** QQ Music limits toggle/select-all to its playlist queue cap. */
  limitToggleSelection: boolean;
  searchFolderFallback: string;
  playlistFolderFallback: string;
  noneSelectedKey: "netease.parse.noneSelected" | "qqmusic.parse.noneSelected";
  isParseInput(raw: string): boolean;
  selectionKey(song: TSong): string;
  songFromSearchItem(item: TSearchItem): TSong | null;
  songsFromInfo(info: TInfo): TSong[];
  isPlayable(song: TSong): boolean;
  defaultSelectedInfoSong(info: TInfo): TSong | null;
  resolve(input: string, roomCode: string): Promise<TInfo>;
  search(
    q: string,
    type: MusicSearchType,
    page: number,
  ): Promise<{ items?: TSearchItem[]; hasMore?: boolean }>;
  buildItem(
    song: TSong,
    options: { name: string; parentId: string | null; direct: boolean },
  ): RoomItemCreateRequest;
}

export function musicItemBaseTitle(song: MusicSongCommon): string {
  return song.artists ? `${song.name} - ${song.artists}` : song.name;
}

/** Folder naming rule shared by search batches (query) and resolved playlists (name). */
export function musicBatchFolderName<TInfo extends MusicInfoCommon>(
  adapter: {
    searchFolderFallback: string;
    playlistFolderFallback: string;
  },
  source: { info: TInfo | null; searchQuery?: string | null },
): string {
  if (source.info) {
    return normalizeFolderName(source.info.name, adapter.playlistFolderFallback);
  }
  return normalizeFolderName(source.searchQuery, adapter.searchFolderFallback);
}

function buildAudioItem(
  song: { artists: string; cover: string; duration: number },
  options: { name: string; parentId: string | null; direct: boolean },
  extra: Pick<RoomItemCreateRequest, "url" | "source" | "neteaseId" | "qqMid">,
): RoomItemCreateRequest {
  return {
    name: options.name.slice(0, 80),
    url: extra.url ?? "",
    mediaType: "audio",
    duration: song.duration > 0 ? song.duration : 0,
    direct: options.direct,
    parentId: options.parentId,
    source: extra.source,
    neteaseId: extra.neteaseId,
    qqMid: extra.qqMid,
    artist: song.artists || null,
    cover: song.cover || null,
  };
}

export const neteaseMusicAdapter: MusicSourceAdapter<
  NeteaseSong,
  NeteaseResolveResponse,
  NeteaseSearchItem
> = {
  id: "netease",
  maxSelection: MAX_LISTEN_DIRECTORY_ENTRIES,
  limitToggleSelection: false,
  searchFolderFallback: "网易云搜索",
  playlistFolderFallback: "网易云歌单",
  noneSelectedKey: "netease.parse.noneSelected",
  isParseInput: isNeteaseParseInput,
  selectionKey: (song) => neteaseSelectionKey(song.id),
  songFromSearchItem: (item) =>
    item.kind === "song" && item.song ? item.song : null,
  songsFromInfo: (info) => info.songs ?? [],
  isPlayable: (song) => song.playable,
  defaultSelectedInfoSong: (info) => (info.songs ?? []).find((song) => song.playable) ?? null,
  resolve: (input, roomCode) => api.netease.resolve(input, roomCode),
  search: (q, type, page) => api.netease.search(q, type, page),
  buildItem: (song, options) =>
    buildAudioItem(song, options, {
      url: `https://music.163.com/song?id=${song.id}`,
      source: "netease",
      neteaseId: song.id,
    }),
};

export const qqMusicAdapter: MusicSourceAdapter<QqSong, QqResolveResponse, QqSearchItem> = {
  id: "qq",
  maxSelection: MAX_QQ_PLAYLIST_SELECTION,
  limitToggleSelection: true,
  searchFolderFallback: "QQ 音乐搜索",
  playlistFolderFallback: "QQ 音乐歌单",
  noneSelectedKey: "qqmusic.parse.noneSelected",
  isParseInput: isQqParseInput,
  selectionKey: (song) => qqMusicSelectionKey(song.mid),
  songFromSearchItem: (item) =>
    item.kind === "song" && item.song ? item.song : null,
  songsFromInfo: (info) => info.songs ?? [],
  isPlayable: () => true,
  defaultSelectedInfoSong: (info) => info.songs?.[0] ?? null,
  resolve: (input) => api.qqmusic.resolve(input),
  search: (q, type, page) => api.qqmusic.search(q, type, page),
  buildItem: (song, options) =>
    buildAudioItem(song, options, {
      url: `https://y.qq.com/n/ryqq_v2/songDetail/${song.mid}`,
      source: "qq",
      qqMid: song.mid,
    }),
};
