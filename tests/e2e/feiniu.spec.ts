import { expect, test, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";

import {
  FIXTURES,
  cleanupTestRooms,
  createPublicRoom,
  newUserWithContext,
  trackRoom,
  uniqueName,
} from "./helpers";

// All upstream servers in this file are local loopback mocks. Credentials below
// are synthetic test values that do not correspond to any real deployment.
const BASE_URL = process.env.STF_E2E_BASE_URL ?? "http://localhost:5173";
const MOCK_USER = "mock-fnos-user";
const MOCK_PASS = "synthetic-fnos-pass-001";
const MOCK_PASS_2 = "synthetic-fnos-pass-002";
const UPSTREAM_SECRET = "SECRET-UPSTREAM-BODY";
const TONE_WAV = readFileSync(resolve(FIXTURES, "tone.wav"));
// Valid 1x1 transparent PNG so browser <img> elements can decode mocked covers.
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

const jsonResponse = (res: ServerResponse, status: number, body: unknown) => {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": String(data.length) });
  res.end(data);
};

const sha256Hex = (value: string) => createHash("sha256").update(value).digest("hex");

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

function parseRangeHeader(header: string, total: number): { start: number; end: number } | null {
  if (!header.startsWith("bytes=")) return null;
  const spec = header.slice("bytes=".length).split(",")[0]?.trim() ?? "";
  const parts = spec.split("-");
  if (parts.length !== 2 || total <= 0) return null;
  let start: number;
  let end: number;
  if (parts[0] === "") {
    const suffix = Number(parts[1]);
    if (!Number.isInteger(suffix) || suffix <= 0) return null;
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = Number(parts[0]);
    if (!Number.isInteger(start)) return null;
    end = parts[1] === "" ? total - 1 : Number(parts[1]);
    if (!Number.isInteger(end)) return null;
  }
  if (start < 0 || start >= total || end < start) return null;
  if (end >= total) end = total - 1;
  return { start, end };
}

interface RecordedRequest {
  method: string;
  path: string;
  query: string;
  authorization: string;
  cookie: string;
  range: string;
}

interface MockImage {
  contentType: string;
  data: Buffer;
}

interface MockFnosOptions {
  pathPrefix?: string;
}

/**
 * Local loopback mock of the fnOS 影视 (/v) and 音乐 (/music) upstream APIs.
 * It validates authx presence/format, SHA-256 login payloads and post-login
 * credentials, supports injectable failures/delays and records every request.
 */
class MockFnos {
  readonly server = createServer((req, res) => {
    void this.route(req, res).catch((err) => {
      if (!res.headersSent) jsonResponse(res, 500, { code: 500, msg: String(err) });
      else res.end();
    });
  });

  url = "";
  readonly pathPrefix: string;

  username = MOCK_USER;
  password = MOCK_PASS;
  videoToken: string | null = null;
  musicToken: string | null = null;

  videoLoginCount = 0;
  musicLoginCount = 0;
  videoBusinessCount = 0;
  musicBusinessCount = 0;
  requests: RecordedRequest[] = [];

  missingAuthxCount = 0;
  invalidAuthxFormatCount = 0;
  rejectedAuthCount = 0;
  sawPlainPassword = false;
  sawSha256Video = false;
  sawSha256Music = false;
  sawAppName = false;
  sawDeviceId = false;
  sawMusicCookie = false;
  lastVideoAuthHeader = "";
  lastMusicAuthHeader = "";
  videoQueryAuthCount = 0;
  imageWidthParams: string[] = [];
  coverSizeParams: string[] = [];

  videoRejectAll = false;
  musicRejectAll = false;
  videoRejectStatus: 401 | 403 = 401;
  musicRejectStatus: 401 | 403 = 401;
  videoBizAuthCode = false;
  musicBizAuthCode = false;
  videoUnavailable = false;
  musicUnavailable = false;
  videoDelayMs = 0;
  musicDelayMs = 0;
  omit416ContentRange = false;
  private readonly errors = new Map<string, number>();

  private readonly libraries: Record<string, unknown>[];
  private readonly libraryItems = new Map<string, Record<string, unknown>[]>();
  private readonly dirItems = new Map<string, Record<string, unknown>[]>();
  private readonly seasonItems = new Map<string, Record<string, unknown>[]>();
  private readonly episodeItems = new Map<string, Record<string, unknown>[]>();
  private readonly itemDetails = new Map<string, Record<string, unknown>>();
  private readonly playInfo = new Map<string, Record<string, unknown>>();
  private readonly mediaFiles = new Map<string, Buffer>();
  private readonly posters = new Map<string, MockImage>();
  private readonly videoSearchData: Record<string, unknown>[] = [];

  private readonly albums: Record<string, unknown>[];
  private readonly playlists: Record<string, unknown>[];
  private readonly tracks: Record<string, unknown>[];
  private readonly albumDetails = new Map<string, Record<string, unknown>>();
  private readonly playlistDetails = new Map<string, Record<string, unknown>>();
  private readonly albumTracks = new Map<string, Record<string, unknown>[]>();
  private readonly playlistTracks = new Map<string, Record<string, unknown>[]>();
  private readonly trackDetails = new Map<string, Record<string, unknown>>();
  private readonly covers = new Map<string, MockImage>();
  private readonly audioStreams = new Map<string, Buffer>();

  constructor(opts: MockFnosOptions = {}) {
    this.pathPrefix = (opts.pathPrefix ?? "").replace(/\/+$/, "");
    this.initFixtures();
  }

  async start(): Promise<void> {
    await new Promise<void>((resolveListen) => {
      this.server.listen(0, "127.0.0.1", () => {
        const addr = this.server.address() as AddressInfo;
        this.url = `http://127.0.0.1:${addr.port}`;
        resolveListen();
      });
    });
  }

  async close(): Promise<void> {
    await new Promise<void>((resolveClose) => {
      this.server.close(() => resolveClose());
      this.server.closeAllConnections();
    });
  }

  setUnavailable(side: "video" | "music", value: boolean): void {
    if (side === "video") this.videoUnavailable = value;
    else this.musicUnavailable = value;
  }

  setRejectAll(side: "video" | "music", value: boolean, status: 401 | 403 = 401): void {
    if (side === "video") {
      this.videoRejectAll = value;
      this.videoRejectStatus = status;
    } else {
      this.musicRejectAll = value;
      this.musicRejectStatus = status;
    }
  }

  setBizAuthCode(side: "video" | "music", value: boolean): void {
    if (side === "video") this.videoBizAuthCode = value;
    else this.musicBizAuthCode = value;
  }

  setDelay(side: "video" | "music", ms: number): void {
    if (side === "video") this.videoDelayMs = ms;
    else this.musicDelayMs = ms;
  }

  injectError(key: string, status: number | null): void {
    if (status === null) this.errors.delete(key);
    else this.errors.set(key, status);
  }

  expireToken(side: "video" | "music"): void {
    if (side === "video") this.videoToken = null;
    else this.musicToken = null;
  }

  changePassword(next: string): void {
    this.password = next;
    this.videoToken = null;
    this.musicToken = null;
  }

  resetCounts(): void {
    this.videoLoginCount = 0;
    this.musicLoginCount = 0;
    this.videoBusinessCount = 0;
    this.musicBusinessCount = 0;
    this.missingAuthxCount = 0;
    this.invalidAuthxFormatCount = 0;
    this.rejectedAuthCount = 0;
    this.videoQueryAuthCount = 0;
    this.imageWidthParams = [];
    this.coverSizeParams = [];
    this.requests = [];
  }

  requestPaths(): string[] {
    return this.requests.map((item) => `${item.method} ${item.path}`);
  }

  private initFixtures(): void {
    const movie1 = {
      guid: "movie1", type: "Movie", title: "示例电影", runtime: 120,
      poster: "/poster/movie1", path: "/movies/movie1.mp4", size: 12345,
    };
    const video1 = {
      guid: "video1", type: "Video", title: "示例视频", duration: 65,
      poster: "/poster/video1", path: "/videos/video1.webm", size: 500,
    };
    const dir1 = { guid: "dir1", type: "Directory", title: "目录A", poster: "/poster/dir1" };
    const series1 = { guid: "series-1", type: "TV", title: "示例剧", poster: "/poster/series1" };
    const seriesLong = { guid: "series-long", type: "TV", title: "长剧".repeat(50) };
    const seriesNested = { guid: "nested-series", type: "TV", title: "目录剧集" };
    const movie2 = {
      guid: "movie2", type: "Movie", title: "混合电影", runtime: 90,
      poster: "/poster/movie2", path: "/movies/movie2.mp4", size: 800,
    };
    const episodeDirect = {
      guid: "episode-direct", type: "Episode", title: "直接单集", tv_title: "示例剧",
      season_number: 1, episode_number: 5, duration: 1200,
      poster: "/poster/episode-direct", path: "/tv/ep5.mp4", size: 100,
    };

    this.libraries = [
      { guid: "lib-movies", title: "电影库", category: "Movie", poster: "/poster/lib-movies" },
      { guid: "lib-tv", title: "剧集库", category: "TV" },
      { guid: "lib-mixed", title: "混合库", category: "Mix" },
      { guid: "lib-empty", title: "", category: "Others" },
    ];
    this.libraryItems.set("lib-movies", [
      movie1, video1, dir1, series1, seriesLong,
      { guid: "ignored-type", type: "Unknown", title: "忽略条目" },
    ]);
    this.libraryItems.set("lib-tv", [series1, seriesLong]);
    this.libraryItems.set("lib-mixed", [dir1, movie2, episodeDirect, seriesNested]);
    this.libraryItems.set("lib-empty", []);

    const dirNested = { guid: "dir-nested", type: "Directory", title: "子目录" };
    const nestedMovie = {
      guid: "nested-movie", type: "Movie", title: "目录电影", runtime: 90,
      poster: "/poster/nested-movie", path: "/dir/nested.mkv", size: 700,
    };
    const nestedVideo = {
      guid: "nested-video", type: "Video", title: "目录视频", duration: 30,
      path: "/dir/nested-video.mp4", size: 300,
    };
    const nestedEpisode = {
      guid: "nested-episode", type: "Episode", title: "目录单集", episode_number: 1,
      duration: 10, tv_title: "目录剧集", path: "/dir/nested-ep1.mp4",
    };
    const deepMovie = {
      guid: "deep-movie", type: "Movie", title: "深层电影", runtime: 60,
      poster: "/poster/deep-movie", path: "/deep/deep-movie.mp4", size: 400,
    };
    this.dirItems.set("dir1", [
      dirNested, nestedMovie, seriesNested, nestedVideo, nestedEpisode,
      { guid: "dir-unknown", type: "Other", title: "忽略" },
    ]);
    this.dirItems.set("dir-nested", [deepMovie]);

    const season1 = { guid: "season-1", title: "第 1 季", season_number: 1, poster: "/poster/season1" };
    const season2 = { guid: "season-2", season_number: 2, poster: "/poster/season2" };
    const longSeason1 = { guid: "long-season-1", title: "第 1 季", season_number: 1 };
    const longSeason2 = { guid: "long-season-2", title: "第 2 季", season_number: 2 };
    const nestedSeason1 = { guid: "nested-season-1", title: "第 1 季", season_number: 1 };
    this.seasonItems.set("series-1", [season1, season2]);
    this.seasonItems.set("series-long", [longSeason1, longSeason2]);
    this.seasonItems.set("nested-series", [nestedSeason1]);

    const ep1 = {
      guid: "ep-1", title: "试播集", tv_title: "示例剧", season_number: 1, episode_number: 1,
      duration: 2700, poster: "/poster/ep1", path: "/tv/ep1.mkv", size: 1001,
    };
    const ep2 = {
      guid: "ep-2", title: "第二集", tv_title: "示例剧", season_number: 1, episode_number: 2,
      duration: 2600, path: "/tv/ep2.mp4", size: 1002,
    };
    const ep10 = {
      guid: "ep-10", title: "第十集", tv_title: "示例剧", season_number: 1, episode_number: 10,
      duration: 2500, path: "/tv/ep10.mp4", size: 1010,
    };
    const epNoSeason = {
      guid: "ep-noseason", title: "无季号单集", tv_title: "示例剧", episode_number: 3,
      duration: 100, path: "/tv/ep3.mp4", size: 1003,
    };
    const epS2 = {
      guid: "ep-s2-1", title: "回归", tv_title: "示例剧", episode_number: 1,
      duration: 2400, path: "/tv/s2e1.mp4", size: 2001,
    };
    const epLong2 = { guid: "ep-long-2", title: "长集", episode_number: 2, duration: 10 };
    const epLongS2 = { guid: "ep-long-s2", title: "长剧回归", episode_number: 1, duration: 10 };
    const epNested1 = { guid: "ep-nested-1", title: "子目录第一集", episode_number: 1, duration: 15 };
    this.episodeItems.set("season-1", [ep1, ep2, ep10, epNoSeason]);
    this.episodeItems.set("season-2", [epS2]);
    this.episodeItems.set("long-season-1", [epLong2]);
    this.episodeItems.set("long-season-2", [epLongS2]);
    this.episodeItems.set("nested-season-1", [epNested1]);

    const movieText = {
      guid: "movie-text", type: "Movie", title: "文字封面", runtime: 10,
      poster: "/poster/text", path: "/movies/text.mp4",
    };
    const details: Record<string, Record<string, unknown>> = {
      "movie1": movie1, "video1": video1, "movie2": movie2, "dir1": dir1,
      "dir-nested": dirNested, "series-1": series1, "series-long": seriesLong,
      "nested-series": seriesNested, "season-1": season1, "season-2": season2,
      "long-season-1": longSeason1, "long-season-2": longSeason2,
      "nested-season-1": nestedSeason1, "nested-movie": nestedMovie,
      "deep-movie": deepMovie, "episode-direct": episodeDirect, "ep-1": ep1,
      "ep-2": ep2, "ep-10": ep10, "ep-noseason": epNoSeason, "ep-s2-1": epS2,
      "ep-long-2": epLong2, "ep-long-s2": epLongS2, "ep-nested-1": epNested1,
      "movie-text": movieText,
    };
    for (const [guid, detail] of Object.entries(details)) this.itemDetails.set(guid, detail);

    const playables: Array<[string, string, string]> = [
      ["movie1", "media-movie1", "movie1.mp4"],
      ["video1", "media-video1", "video1.webm"],
      ["movie2", "media-movie2", "movie2.mp4"],
      ["nested-movie", "media-nested-movie", "nested.mkv"],
      ["deep-movie", "media-deep-movie", "deep.mp4"],
      ["ep-1", "media-ep1", "ep1.mkv"],
      ["ep-2", "media-ep2", "ep2.mp4"],
      ["ep-10", "media-ep10", "ep10.mp4"],
      ["ep-s2-1", "media-s2e1", "s2e1.mp4"],
      ["ep-noseason", "media-ep3", "ep3.mp4"],
      ["ep-long-2", "media-long2", "long2.mp4"],
      ["ep-long-s2", "media-longs2", "longs2.mp4"],
      ["ep-nested-1", "media-nested1", "nested1.mp4"],
      ["episode-direct", "media-ep5", "ep5.mp4"],
      ["movie-404", "media-missing", "missing.mp4"],
    ];
    for (const [itemGuid, mediaGuid, fileName] of playables) {
      this.playInfo.set(itemGuid, { media_guid: mediaGuid, file_name: fileName });
    }
    this.playInfo.set("movie-text", { media_guid: "media-movie-text", file_name: "text.mp4" });

    const media: Record<string, string> = {
      "media-movie1": "0123456789",
      "media-video1": "abcdefghij",
      "media-movie2": "MP4-MOVIE2",
      "media-nested-movie": "MKV-NESTED-123456",
      "media-deep-movie": "DEEP-MOVIE",
      "media-ep1": "MKV-EP1-0123456789",
      "media-ep2": "MP4-EP2-DATA",
      "media-ep10": "EP10",
      "media-s2e1": "S2E1",
      "media-ep3": "EP3",
      "media-long2": "LONG2",
      "media-longs2": "LONGS2",
      "media-nested1": "NESTED1",
      "media-ep5": "EP5",
      "media-movie-text": "TEXTVIDEO",
    };
    for (const [guid, data] of Object.entries(media)) this.mediaFiles.set(guid, Buffer.from(data));

    const posters: Record<string, MockImage> = {
      "/poster/lib-movies": { contentType: "image/webp", data: TINY_PNG },
      "/poster/movie1": { contentType: "image/webp", data: TINY_PNG },
      "/poster/video1": { contentType: "image/webp", data: TINY_PNG },
      "/poster/dir1": { contentType: "image/webp", data: TINY_PNG },
      "/poster/series1": { contentType: "image/webp", data: TINY_PNG },
      "/poster/season1": { contentType: "image/webp", data: TINY_PNG },
      "/poster/season2": { contentType: "image/webp", data: TINY_PNG },
      "/poster/ep1": { contentType: "image/webp", data: TINY_PNG },
      "/poster/movie2": { contentType: "image/webp", data: TINY_PNG },
      "/poster/nested-movie": { contentType: "image/webp", data: TINY_PNG },
      "/poster/deep-movie": { contentType: "image/webp", data: TINY_PNG },
      "/poster/episode-direct": { contentType: "image/webp", data: TINY_PNG },
      "/poster/text": { contentType: "text/plain; charset=utf-8", data: Buffer.from("not-an-image") },
    };
    for (const [posterPath, image] of Object.entries(posters)) this.posters.set(posterPath, image);

    this.videoSearchData.push(movie1, video1, series1, seriesLong, dir1, episodeDirect, movie2);

    const album1 = { guid: "album-1", name: "专辑一", coverId: "cover-album-1" };
    const albumEmpty = { guid: "album-empty", name: "空专辑" };
    const album2 = { guid: "album-2", name: "专辑二", coverId: "cover-album-2" };
    const playlist1 = { guid: "playlist-1", name: "我的歌单", coverId: "cover-playlist-1" };
    const playlistEmpty = { guid: "playlist-empty", name: "空歌单" };
    const playlist2 = { guid: "playlist-2", name: "重叠歌单", coverId: "cover-playlist-2" };
    this.albums = [album1, albumEmpty, album2];
    this.playlists = [playlist1, playlistEmpty, playlist2];
    this.albumDetails.set("album-1", album1);
    this.albumDetails.set("album-empty", albumEmpty);
    this.albumDetails.set("album-2", album2);
    this.playlistDetails.set("playlist-1", playlist1);
    this.playlistDetails.set("playlist-empty", playlistEmpty);
    this.playlistDetails.set("playlist-2", playlist2);

    const track1 = {
      guid: "track-1", title: "歌曲一", artists: ["艺人甲", "艺人乙"], album: album1,
      coverId: "cover-track-1", duration: 210000, path: "/music/track-1.mp3", size: 1234,
    };
    const track2 = {
      guid: "track-2", title: "", artist: "单人歌手", album: "专辑一", duration: 0,
      audioSpec: { size: "FLAC-TRACK-2-DATA".length, format: "flac" },
    };
    const track3 = {
      guid: "track-3", title: "长歌".repeat(50), artists: [{ name: "A" }, { name: "B" }],
      album: album2, coverId: "cover-track-3", duration: 300500, format: "wav",
      path: "/music/track-3.wav",
      audioSpec: { size: TONE_WAV.length, format: "wav" },
    };
    const track4 = {
      guid: "track-4", title: "歌曲四", artists: ["艺人丙"], album: "专辑二",
      duration: 1000, path: "/music/track-4.m4a", size: "M4A-TRACK-4-DATA".length,
    };
    const track5 = {
      guid: "track-5", title: "歌曲五", artists: ["艺人甲"], album: "专辑一",
      coverId: "cover-track-5", duration: 180000, path: "/music/track-5.ogg",
      size: "OGG-TRACK-5-DATA".length,
    };
    this.tracks = [track1, track2, track3, track4, track5];
    for (const track of this.tracks) {
      this.trackDetails.set(String(track.guid), track);
    }
    this.albumTracks.set("album-1", [track1, track2, track5]);
    this.albumTracks.set("album-empty", []);
    this.albumTracks.set("album-2", [track3, track5]);
    this.playlistTracks.set("playlist-1", [track1, track3]);
    this.playlistTracks.set("playlist-empty", []);
    this.playlistTracks.set("playlist-2", [track4, track5]);

    const covers: Record<string, MockImage> = {
      "cover-track-1": { contentType: "image/jpeg", data: TINY_PNG },
      "cover-album-1": { contentType: "image/png", data: TINY_PNG },
      "cover-album-2": { contentType: "image/png", data: TINY_PNG },
      "cover-track-3": { contentType: "image/jpeg", data: TINY_PNG },
      "cover-track-5": { contentType: "image/jpeg", data: TINY_PNG },
      "cover-playlist-1": { contentType: "image/webp", data: TINY_PNG },
      "cover-playlist-2": { contentType: "image/webp", data: TINY_PNG },
      "cover-bad": { contentType: "text/plain; charset=utf-8", data: Buffer.from("bad-cover") },
    };
    for (const [id, image] of Object.entries(covers)) this.covers.set(id, image);

    this.audioStreams.set("track-1", Buffer.from("AUDIO-TRACK-1-0123"));
    this.audioStreams.set("track-2", Buffer.from("FLAC-TRACK-2-DATA"));
    this.audioStreams.set("track-3", TONE_WAV);
    this.audioStreams.set("track-4", Buffer.from("M4A-TRACK-4-DATA"));
    this.audioStreams.set("track-5", Buffer.from("OGG-TRACK-5-DATA"));
  }

  private async readBody(req: IncomingMessage): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }

  private parseJsonBody(body: Buffer): Record<string, unknown> {
    try {
      const parsed = JSON.parse(body.toString("utf8"));
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }

  private bodyString(body: Record<string, unknown>, key: string): string {
    const value = body[key];
    return typeof value === "string" ? value : "";
  }

  private paginate<T>(items: T[], page: number, size: number): T[] {
    const start = (Math.max(1, page) - 1) * size;
    if (start >= items.length) return [];
    return items.slice(start, start + size);
  }

  private queryPage(url: URL): { page: number; size: number } {
    const page = Number(url.searchParams.get("page") ?? "1");
    const sizeRaw = Number(url.searchParams.get("size") ?? "2");
    return {
      page: Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1,
      size: Number.isFinite(sizeRaw) && sizeRaw >= 1 ? Math.min(Math.floor(sizeRaw), 2) : 2,
    };
  }

  private sendEnvelope(res: ServerResponse, data: unknown, status = 200): void {
    jsonResponse(res, status, { code: 0, data });
  }

  private sendError(res: ServerResponse, status: number, msg: string): void {
    jsonResponse(res, status, { code: status, msg });
  }

  private inject(res: ServerResponse, key: string): boolean {
    const status = this.errors.get(key);
    if (status === undefined) return false;
    this.sendError(res, status, `injected ${status} ${UPSTREAM_SECRET}`);
    return true;
  }

  private sendBytes(
    req: IncomingMessage,
    res: ServerResponse,
    data: Buffer,
    contentType: string,
  ): void {
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Type", contentType);
    const rangeHeader = req.headers.range;
    if (!rangeHeader) {
      res.setHeader("Content-Length", String(data.length));
      res.statusCode = 200;
      res.end(req.method === "HEAD" ? undefined : data);
      return;
    }
    const parsed = parseRangeHeader(rangeHeader, data.length);
    if (!parsed) {
      if (!this.omit416ContentRange) res.setHeader("Content-Range", `bytes */${data.length}`);
      res.setHeader("Content-Length", "0");
      res.statusCode = 416;
      res.end();
      return;
    }
    const chunk = data.subarray(parsed.start, parsed.end + 1);
    res.setHeader("Content-Range", `bytes ${parsed.start}-${parsed.end}/${data.length}`);
    res.setHeader("Content-Length", String(chunk.length));
    res.statusCode = 206;
    res.end(req.method === "HEAD" ? undefined : chunk);
  }

  private checkVideoAuth(req: IncomingMessage, res: ServerResponse, parsed: URL): boolean {
    if (this.videoRejectAll) {
      this.rejectedAuthCount++;
      if (this.videoBizAuthCode) {
        jsonResponse(res, 200, { code: 401, msg: `token expired ${UPSTREAM_SECRET}` });
      } else {
        this.sendError(res, this.videoRejectStatus, `rejected ${UPSTREAM_SECRET}`);
      }
      return false;
    }
    let auth = String(req.headers.authorization ?? "");
    if (auth) this.lastVideoAuthHeader = auth;
    if (!auth) {
      const queryAuth = parsed.searchParams.get("authorization") ?? "";
      if (queryAuth) {
        auth = queryAuth;
        this.videoQueryAuthCount++;
      }
    }
    if (!auth || !this.videoToken || auth !== this.videoToken) {
      this.rejectedAuthCount++;
      if (this.videoBizAuthCode) {
        jsonResponse(res, 200, { code: 401, msg: `token expired ${UPSTREAM_SECRET}` });
      } else {
        this.sendError(res, 401, `unauthorized ${UPSTREAM_SECRET}`);
      }
      return false;
    }
    return true;
  }

  private checkMusicAuth(req: IncomingMessage, res: ServerResponse): boolean {
    if (this.musicRejectAll) {
      this.rejectedAuthCount++;
      if (this.musicBizAuthCode) {
        jsonResponse(res, 200, { code: 401, msg: `token expired ${UPSTREAM_SECRET}` });
      } else {
        this.sendError(res, this.musicRejectStatus, `rejected ${UPSTREAM_SECRET}`);
      }
      return false;
    }
    let token = String(req.headers.authorization ?? "");
    if (token) this.lastMusicAuthHeader = token;
    const cookie = String(req.headers.cookie ?? "");
    if (cookie.includes("music-token=")) this.sawMusicCookie = true;
    if (!token && cookie.includes("music-token=")) {
      const raw = cookie.slice(cookie.indexOf("music-token=") + "music-token=".length);
      token = raw.split(/[; ]/)[0] ?? "";
    }
    if (!token || !this.musicToken || token !== this.musicToken) {
      this.rejectedAuthCount++;
      if (this.musicBizAuthCode) {
        jsonResponse(res, 200, { code: 401, msg: `token expired ${UPSTREAM_SECRET}` });
      } else {
        this.sendError(res, 401, `unauthorized ${UPSTREAM_SECRET}`);
      }
      return false;
    }
    return true;
  }

  private async route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const parsed = new URL(req.url ?? "/", "http://127.0.0.1");
    let path = parsed.pathname;
    if (this.pathPrefix && path.startsWith(this.pathPrefix)) {
      path = path.slice(this.pathPrefix.length) || "/";
    }
    const body = method === "GET" || method === "HEAD" ? Buffer.alloc(0) : await this.readBody(req);

    const record: RecordedRequest = {
      method,
      path,
      query: parsed.search,
      authorization: String(req.headers.authorization ?? ""),
      cookie: String(req.headers.cookie ?? ""),
      range: String(req.headers.range ?? ""),
    };
    this.requests.push(record);

    const isDirectMediaRequest =
      path.startsWith("/v/api/v1/media/range/") && parsed.searchParams.has("authorization");
    const authx = String(req.headers.authx ?? "");
    if (!isDirectMediaRequest) {
      if (!authx) {
        this.missingAuthxCount++;
        this.sendError(res, 401, `missing authx ${UPSTREAM_SECRET}`);
        return;
      }
      if (!/^nonce=\d{6}&timestamp=\d+&sign=[0-9a-f]{32}$/.test(authx)) {
        this.invalidAuthxFormatCount++;
        this.sendError(res, 401, `invalid authx ${UPSTREAM_SECRET}`);
        return;
      }
    }

    const isMusic = path.startsWith("/music/");
    const delayMs = isMusic ? this.musicDelayMs : this.videoDelayMs;
    if (delayMs > 0) {
      const aborted = await new Promise<boolean>((resolveDelay) => {
        let done = false;
        const finish = (value: boolean) => {
          if (done) return;
          done = true;
          resolveDelay(value);
        };
        const timer = setTimeout(() => finish(false), delayMs);
        res.once("close", () => {
          clearTimeout(timer);
          finish(!res.writableEnded);
        });
      });
      if (aborted || res.destroyed) return;
    }

    if (!isMusic) {
      if (path === "/v/api/v2/user/loginByPassword") {
        this.serveVideoLogin(method, body, res);
        return;
      }
      this.videoBusinessCount++;
      if (!this.checkVideoAuth(req, res, parsed)) return;
      this.serveVideo(method, path, parsed, body, req, res);
      return;
    }

    if (path === "/music/api/v1/user/password-login") {
      this.serveMusicLogin(method, body, res);
      return;
    }
    this.musicBusinessCount++;
    if (!this.checkMusicAuth(req, res)) return;
    this.serveMusic(method, path, parsed, req, res);
  }

  private serveVideoLogin(method: string, body: Buffer, res: ServerResponse): void {
    if (method !== "POST") {
      this.sendError(res, 405, "method not allowed");
      return;
    }
    const payload = this.parseJsonBody(body);
    const username = this.bodyString(payload, "username");
    const password = this.bodyString(payload, "password");
    const appName = this.bodyString(payload, "app_name");
    if (password.includes(this.password)) this.sawPlainPassword = true;
    const expected = sha256Hex(this.password);
    if (password === expected) this.sawSha256Video = true;
    if (appName === "trimemedia-web") this.sawAppName = true;
    if (username !== this.username || password !== expected || appName !== "trimemedia-web") {
      this.sendError(res, 401, `invalid username or password ${UPSTREAM_SECRET}`);
      return;
    }
    this.videoLoginCount++;
    this.videoToken = `v-token-${this.videoLoginCount}`;
    this.sendEnvelope(res, { token: this.videoToken });
  }

  private serveMusicLogin(method: string, body: Buffer, res: ServerResponse): void {
    if (method !== "POST") {
      this.sendError(res, 405, "method not allowed");
      return;
    }
    const payload = this.parseJsonBody(body);
    const username = this.bodyString(payload, "username");
    const password = this.bodyString(payload, "password");
    const deviceId = this.bodyString(payload, "deviceId");
    if (password.includes(this.password)) this.sawPlainPassword = true;
    const expected = sha256Hex(this.password);
    if (password === expected) this.sawSha256Music = true;
    if (deviceId !== "") this.sawDeviceId = true;
    if (username !== this.username || password !== expected || deviceId === "") {
      this.sendError(res, 401, `invalid username or password ${UPSTREAM_SECRET}`);
      return;
    }
    this.musicLoginCount++;
    this.musicToken = `m-token-${this.musicLoginCount}`;
    this.sendEnvelope(res, {
      userToken: this.musicToken,
      user: { id: "user-1", name: this.username },
    });
  }

  private serveVideo(
    method: string,
    path: string,
    parsed: URL,
    body: Buffer,
    req: IncomingMessage,
    res: ServerResponse,
  ): void {
    if (path === "/v/api/v1/mediadb/list" && method === "GET") {
      if (this.inject(res, "video:mediadb")) return;
      if (this.videoUnavailable) {
        this.sendError(res, 500, `video unavailable ${UPSTREAM_SECRET}`);
        return;
      }
      this.sendEnvelope(res, this.libraries);
      return;
    }
    if (path === "/v/api/v1/item/list" && method === "POST") {
      if (this.inject(res, "video:itemList")) return;
      const payload = this.parseJsonBody(body);
      const ancestor = this.bodyString(payload, "ancestor_guid");
      const parent = this.bodyString(payload, "parent_guid");
      let items: Record<string, unknown>[] | undefined;
      if (ancestor) {
        const tags = payload.tags as { type?: unknown } | undefined;
        if (!tags || !Array.isArray(tags.type) || tags.type.length === 0) {
          this.sendError(res, 400, "missing tags.type");
          return;
        }
        items = this.libraryItems.get(ancestor);
        if (!items && this.libraries.some((lib) => lib.guid === ancestor)) items = [];
      } else if (parent) {
        items = this.dirItems.get(parent);
      }
      if (!items) {
        this.sendError(res, 404, `container not found ${UPSTREAM_SECRET}`);
        return;
      }
      const rawPage = Number(payload.page ?? 1);
      const rawSize = Number(payload.page_size ?? 50);
      const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
      const size = Number.isFinite(rawSize) && rawSize >= 1 ? Math.min(Math.floor(rawSize), 2) : 2;
      this.sendEnvelope(res, { list: this.paginate(items, page, size), total: items.length });
      return;
    }
    if (path.startsWith("/v/api/v1/season/list/") && method === "GET") {
      if (this.inject(res, "video:seasonList")) return;
      const guid = decodeURIComponent(path.slice("/v/api/v1/season/list/".length));
      const items = this.seasonItems.get(guid);
      if (!items) {
        this.sendError(res, 404, `series not found ${UPSTREAM_SECRET}`);
        return;
      }
      this.sendEnvelope(res, items);
      return;
    }
    if (path.startsWith("/v/api/v1/episode/list/") && method === "GET") {
      if (this.inject(res, "video:episodeList")) return;
      const guid = decodeURIComponent(path.slice("/v/api/v1/episode/list/".length));
      const items = this.episodeItems.get(guid);
      if (!items) {
        this.sendError(res, 404, `season not found ${UPSTREAM_SECRET}`);
        return;
      }
      this.sendEnvelope(res, items);
      return;
    }
    if (path.startsWith("/v/api/v1/item/") && method === "GET") {
      const guid = decodeURIComponent(path.slice("/v/api/v1/item/".length));
      const detail = this.itemDetails.get(guid);
      if (!detail) {
        this.sendError(res, 404, `item not found ${UPSTREAM_SECRET}`);
        return;
      }
      this.sendEnvelope(res, detail);
      return;
    }
    if (path === "/v/api/v1/search/list" && method === "GET") {
      if (this.inject(res, "video:search")) return;
      const query = (parsed.searchParams.get("q") ?? "").trim().toLowerCase();
      const out = this.videoSearchData.filter((item) => {
        const title = String(item.title ?? "").toLowerCase();
        const tvTitle = String(item.tv_title ?? "").toLowerCase();
        return query !== "" && (title.includes(query) || tvTitle.includes(query));
      });
      this.sendEnvelope(res, out);
      return;
    }
    if (path === "/v/api/v1/play/info" && method === "POST") {
      if (this.inject(res, "video:playInfo")) return;
      const payload = this.parseJsonBody(body);
      const itemGuid = this.bodyString(payload, "item_guid");
      const info = this.playInfo.get(itemGuid);
      if (!info) {
        this.sendError(res, 404, `play info not found ${UPSTREAM_SECRET}`);
        return;
      }
      this.sendEnvelope(res, info);
      return;
    }
    if (path.startsWith("/v/api/v1/media/range/") && (method === "GET" || method === "HEAD")) {
      if (this.inject(res, "video:media")) return;
      const mediaGuid = decodeURIComponent(path.slice("/v/api/v1/media/range/".length));
      const data = this.mediaFiles.get(mediaGuid);
      if (!data) {
        this.sendError(res, 404, `media not found ${UPSTREAM_SECRET}`);
        return;
      }
      this.sendBytes(req, res, data, "application/octet-stream");
      return;
    }
    if (path.startsWith("/v/api/v1/sys/img") && method === "GET") {
      if (this.inject(res, "video:image")) return;
      const width = parsed.searchParams.get("w") ?? "";
      this.imageWidthParams.push(width);
      if (width !== "400") {
        this.sendError(res, 400, "missing w=400");
        return;
      }
      const posterPath = path.slice("/v/api/v1/sys/img".length);
      const image = this.posters.get(posterPath);
      if (!image) {
        this.sendError(res, 404, `poster not found ${UPSTREAM_SECRET}`);
        return;
      }
      res.writeHead(200, {
        "Content-Type": image.contentType,
        "Content-Length": String(image.data.length),
      });
      res.end(req.method === "HEAD" ? undefined : image.data);
      return;
    }
    this.sendError(res, 404, `not found ${method} ${path}`);
  }

  private serveMusic(
    method: string,
    path: string,
    parsed: URL,
    req: IncomingMessage,
    res: ServerResponse,
  ): void {
    const paged = (items: Record<string, unknown>[]) => {
      const { page, size } = this.queryPage(parsed);
      this.sendEnvelope(res, { list: this.paginate(items, page, size), total: items.length });
    };
    if (path === "/music/api/v1/track/list" && method === "GET") {
      if (this.inject(res, "music:trackList")) return;
      if (this.musicUnavailable) {
        this.sendError(res, 500, `music unavailable ${UPSTREAM_SECRET}`);
        return;
      }
      paged(this.tracks);
      return;
    }
    if (path === "/music/api/v1/album/list" && method === "GET") {
      if (this.inject(res, "music:albumList")) return;
      paged(this.albums);
      return;
    }
    if (path === "/music/api/v1/album/detail" && method === "GET") {
      const guid = parsed.searchParams.get("guid") ?? "";
      const detail = this.albumDetails.get(guid);
      if (!detail) {
        this.sendError(res, 404, `album not found ${UPSTREAM_SECRET}`);
        return;
      }
      this.sendEnvelope(res, detail);
      return;
    }
    if (path === "/music/api/v1/track/album-detail/list" && method === "GET") {
      if (this.inject(res, "music:albumTracks")) return;
      const guid = parsed.searchParams.get("albumGUID") ?? "";
      const items = this.albumTracks.get(guid);
      if (!items) {
        this.sendError(res, 404, `album tracks not found ${UPSTREAM_SECRET}`);
        return;
      }
      paged(items);
      return;
    }
    if (path === "/music/api/v1/playlist/list" && method === "GET") {
      if (this.inject(res, "music:playlistList")) return;
      paged(this.playlists);
      return;
    }
    if (path === "/music/api/v1/playlist/detail" && method === "GET") {
      const guid = parsed.searchParams.get("guid") ?? "";
      const detail = this.playlistDetails.get(guid);
      if (!detail) {
        this.sendError(res, 404, `playlist not found ${UPSTREAM_SECRET}`);
        return;
      }
      this.sendEnvelope(res, detail);
      return;
    }
    if (path === "/music/api/v1/track/playlist-detail/list" && method === "GET") {
      if (this.inject(res, "music:playlistTracks")) return;
      const guid = parsed.searchParams.get("playlistGUID") ?? "";
      const items = this.playlistTracks.get(guid);
      if (!items) {
        this.sendError(res, 404, `playlist tracks not found ${UPSTREAM_SECRET}`);
        return;
      }
      paged(items);
      return;
    }
    if (path === "/music/api/v1/track/detail" && method === "GET") {
      const guid = parsed.searchParams.get("guid") ?? "";
      const detail = this.trackDetails.get(guid);
      if (!detail) {
        this.sendError(res, 404, `track not found ${UPSTREAM_SECRET}`);
        return;
      }
      this.sendEnvelope(res, detail);
      return;
    }
    if (path === "/music/api/v1/search/track" && method === "GET") {
      if (this.inject(res, "music:search")) return;
      const query = (parsed.searchParams.get("q") ?? "").trim().toLowerCase();
      const out = this.tracks.filter((track) => {
        if (query === "*" || query === "全部") return true;
        const title = String(track.title ?? "").toLowerCase();
        return query !== "" && title.includes(query);
      });
      this.sendEnvelope(res, { list: out, total: out.length });
      return;
    }
    if (path === "/music/api/v1/static/cover" && method === "GET") {
      if (this.inject(res, "music:cover")) return;
      const coverId = parsed.searchParams.get("coverId") ?? "";
      const size = parsed.searchParams.get("size") ?? "";
      this.coverSizeParams.push(size);
      if (!coverId || !size) {
        this.sendError(res, 400, "missing coverId or size");
        return;
      }
      const image = this.covers.get(coverId);
      if (!image) {
        this.sendError(res, 404, `cover not found ${UPSTREAM_SECRET}`);
        return;
      }
      res.writeHead(200, {
        "Content-Type": image.contentType,
        "Content-Length": String(image.data.length),
      });
      res.end(method === "HEAD" ? undefined : image.data);
      return;
    }
    if (path === "/music/api/v1/track/stream" && (method === "GET" || method === "HEAD")) {
      if (this.inject(res, "music:stream")) return;
      const guid = parsed.searchParams.get("guid") ?? "";
      const data = this.audioStreams.get(guid);
      if (!data) {
        this.sendError(res, 404, `track stream not found ${UPSTREAM_SECRET}`);
        return;
      }
      this.sendBytes(req, res, data, "application/octet-stream");
      return;
    }
    this.sendError(res, 404, `not found ${method} ${path}`);
  }
}

// ---------------------------------------------------------------------------
// ShareTheFun API helpers (same-origin through the Vite dev proxy)
// ---------------------------------------------------------------------------

interface ApiResult<T = any> {
  status: number;
  headers: Headers;
  body: string;
  data: T;
}

async function api<T = any>(
  path: string,
  opts: {
    method?: string;
    token?: string;
    body?: unknown;
    headers?: Record<string, string>;
    redirect?: RequestRedirect;
  } = {},
): Promise<ApiResult<T>> {
  const res = await fetch(`${BASE_URL}/api/v1${path}`, {
    method: opts.method ?? "GET",
    headers: {
      Accept: "application/json",
      ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.headers ?? {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    redirect: opts.redirect ?? "follow",
  });
  const body = await res.text();
  let data: any = null;
  if (body) {
    try {
      data = JSON.parse(body);
    } catch {
      data = body;
    }
  }
  return { status: res.status, headers: res.headers, body, data: data as T };
}

async function apiBinary(
  path: string,
  opts: { method?: string; token?: string; headers?: Record<string, string>; redirect?: RequestRedirect } = {},
): Promise<{ status: number; headers: Headers; body: Buffer }> {
  const res = await fetch(`${BASE_URL}/api/v1${path}`, {
    method: opts.method ?? "GET",
    headers: {
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.headers ?? {}),
    },
    redirect: opts.redirect ?? "manual",
  });
  const body = Buffer.from(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, body };
}

async function pageToken(page: Page): Promise<string> {
  const token = await page.evaluate(() => localStorage.getItem("stf_auth_token"));
  expect(token).toBeTruthy();
  return token as string;
}

const trackedStorages: Array<{ token: string; id: string }> = [];

function trackStorage(token: string, id: string): void {
  trackedStorages.push({ token, id });
}

async function cleanupStorages(): Promise<void> {
  for (const entry of trackedStorages.splice(0)) {
    try {
      await api(`/auth/me/storages/${entry.id}`, { method: "DELETE", token: entry.token });
    } catch {
      // ignore cleanup errors
    }
  }
}

async function createFnosStorage(
  token: string,
  endpoint: string,
  overrides: Record<string, unknown> = {},
): Promise<any> {
  const res = await api("/auth/me/storages", {
    method: "POST",
    token,
    body: {
      name: uniqueName("fnos"),
      type: "fnos",
      endpoint,
      username: MOCK_USER,
      password: MOCK_PASS,
      ...overrides,
    },
  });
  expect(res.status).toBe(201);
  if (res.data?.id) trackStorage(token, res.data.id);
  return res.data;
}

async function createRoomApi(token: string, name = uniqueName("FnosRoom")): Promise<string> {
  const res = await api("/rooms", {
    method: "POST",
    token,
    body: { name, visibility: "public" },
  });
  expect(res.status).toBe(201);
  const code = (res.data?.room?.code ?? res.data?.code) as string;
  expect(code).toMatch(/^[A-Z0-9]{6}$/);
  trackRoom(code);
  return code;
}

async function addStorageItem(
  token: string,
  code: string,
  body: Record<string, unknown>,
): Promise<ApiResult> {
  return api(`/rooms/${code}/files/items`, {
    method: "POST",
    token,
    body: {
      url: "",
      source: "storage",
      ...body,
    },
  });
}

async function roomFiles(token: string, code: string): Promise<any[]> {
  const res = await api(`/rooms/${code}/files`, { token });
  expect(res.status).toBe(200);
  return res.data.items as any[];
}

async function getEntries(
  token: string,
  storageId: string,
  path = "",
  category?: string,
): Promise<ApiResult> {
  const qs = new URLSearchParams();
  if (path) qs.set("path", path);
  if (category !== undefined) qs.set("category", category);
  const query = qs.toString();
  return api(`/auth/me/storages/${storageId}/entries${query ? `?${query}` : ""}`, { token });
}

async function openSettingsStorages(page: Page): Promise<void> {
  await page.goto("/settings?tab=storages");
  await expect(page.locator("[data-stf-storages]")).toBeVisible();
  await expect(page.locator("[data-stf-storage-list], [data-stf-storages]")).toBeVisible();
}

async function openManageFiles(page: Page) {
  await page.getByRole("tab", { name: "管理" }).click();
  const files = page.locator("[data-stf-files-section]");
  await expect(files).toBeVisible();
  return files;
}

async function selectFilesCategory(page: Page, name: "一起看" | "一起听") {
  const files = page.locator("[data-stf-files-section]");
  await files
    .locator("[data-stf-files-category] button")
    .filter({ hasText: name })
    .click();
  return files;
}

async function openCloudPicker(page: Page) {
  const files = page.locator("[data-stf-files-section]");
  await files.getByRole("button", { name: "添加", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "云存储", exact: true }).click();
  const picker = dialog.locator("[data-stf-cloud-picker]");
  await expect(picker).toBeVisible();
  return { dialog, picker };
}

function assertNoWriteRequests(mock: MockFnos): void {
  const allowedPosts = new Set([
    "/v/api/v2/user/loginByPassword",
    "/music/api/v1/user/password-login",
    "/v/api/v1/item/list",
    "/v/api/v1/play/info",
  ]);
  for (const request of mock.requests) {
    expect(["GET", "POST", "HEAD"]).toContain(request.method);
    if (request.method === "POST") {
      expect(allowedPosts.has(request.path)).toBe(true);
    }
    expect(request.path).not.toMatch(/progress|favorite|fav|history|mark|rename|delete|remove|edit|update|playlist\/edit|user\/update/i);
  }
}

function assertNoCredentialLeak(text: string, extraSecrets: string[] = []): void {
  const secrets = [
    MOCK_PASS,
    MOCK_PASS_2,
    UPSTREAM_SECRET,
    "v-token",
    "m-token",
    "authx",
    "music-token=",
    "Authorization",
    "Cookie",
    ...extraSecrets,
  ];
  for (const secret of secrets) {
    expect(text).not.toContain(secret);
  }
}

async function closedPortUrl(): Promise<string> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
  const addr = server.address() as AddressInfo;
  const port = addr.port;
  await new Promise<void>((done) => {
    server.close(() => done());
    server.closeAllConnections();
  });
  return `http://127.0.0.1:${port}`;
}

test.afterEach(async () => {
  await cleanupTestRooms();
  await cleanupStorages();
});

// ---------------------------------------------------------------------------
// CFG / UI-01: settings form, validation, two-sided save failure, edit/delete
// ---------------------------------------------------------------------------

test("fnOS settings UI: fields, validation, failure status, edit and delete", async ({
  browser,
}) => {
  const mock = new MockFnos();
  await mock.start();
  try {
    const alice = await newUserWithContext(browser, "fnosui");
    const page = alice.page;
    await openSettingsStorages(page);

    await page.getByRole("button", { name: "添加连接", exact: true }).click();
    const form = page.locator("[data-stf-storage-form]");
    await expect(form).toBeVisible();

    const fnosButton = form.getByRole("button", { name: /飞牛 fnOS/ }).first();
    await expect(fnosButton).toBeVisible();
    await expect(fnosButton).toContainText("飞牛影视与飞牛音乐");
    await fnosButton.click();

    // Only the fnOS fields are shown: password inputs are real password fields.
    await expect(form.locator("#storage-name")).toBeVisible();
    await expect(form.locator("#storage-endpoint")).toBeVisible();
    await expect(form.locator("#storage-fnos-username")).toBeVisible();
    await expect(form.locator("#storage-fnos-password")).toBeVisible();
    await expect(form.locator("#storage-fnos-password")).toHaveAttribute("type", "password");
    await expect(form.locator("[data-stf-fnos-auth]")).toBeVisible();
    await expect(form.getByText("飞牛服务地址", { exact: true })).toBeVisible();
    await expect(form.locator("#storage-endpoint")).toHaveAttribute(
      "placeholder",
      "http://<fnos-host>:5666",
    );
    await expect(form.locator("#storage-endpoint")).toHaveAccessibleName("飞牛服务地址");
    await expect(form.getByText(/一个连接同时接入飞牛影视/)).toBeVisible();
    await expect(form.locator("#storage-bucket")).toHaveCount(0);
    await expect(form.locator("#storage-token")).toHaveCount(0);
    await expect(form.locator("#storage-root")).toHaveCount(0);
    await expect(form.locator("#storage-public")).toHaveCount(0);
    await expect(form.locator("#storage-access-key")).toHaveCount(0);
    await expect(form.locator("#storage-secret-key")).toHaveCount(0);
    await expect(form.locator("#storage-username")).toHaveCount(0);
    await expect(form.locator("#storage-media-token")).toHaveCount(0);
    await expect(form.locator("[data-stf-mediaserver-auth]")).toHaveCount(0);

    // Required-field validation keeps the form open with readable errors.
    await form.getByRole("button", { name: "保存并检测", exact: true }).click();
    await expect(form.getByRole("alert")).toContainText("请填写连接名称");
    await form.locator("#storage-name").fill("Mock 飞牛");
    await form.getByRole("button", { name: "保存并检测", exact: true }).click();
    await expect(form.getByRole("alert")).toContainText("请填写服务地址");
    await form.locator("#storage-endpoint").fill(mock.url);
    await form.getByRole("button", { name: "保存并检测", exact: true }).click();
    await expect(form.getByRole("alert")).toContainText("请填写飞牛 fnOS 用户名和密码");

    // Save with only the music side failing: status message names 飞牛音乐.
    mock.setUnavailable("music", true);
    await form.locator("#storage-name").fill("Mock 飞牛");
    await form.locator("#storage-endpoint").fill(`${mock.url}/`);
    await form.locator("#storage-fnos-username").fill(MOCK_USER);
    await form.locator("#storage-fnos-password").fill(MOCK_PASS);
    const saveResponse = page.waitForResponse(
      (res) => res.url().endsWith("/api/v1/auth/me/storages") && res.request().method() === "POST",
    );
    await form.getByRole("button", { name: "保存并检测", exact: true }).click();
    const savedRes = await saveResponse;
    expect(savedRes.status()).toBe(201);
    const savedBody = await savedRes.json();
    expect(savedBody.type).toBe("fnos");
    expect(savedBody.endpoint).toBe(mock.url);
    expect(savedBody.bucket).toBe("");
    expect(savedBody.rootPath).toBe("");
    expect(savedBody.publicBaseUrl).toBe("");
    expect(savedBody.status).toBe("invalid");
    expect(savedBody.statusMessage).toContain("飞牛音乐");
    expect(savedBody.statusMessage).not.toContain("飞牛影视");
    expect(savedBody.lastCheckedAt).toBeTruthy();
    expect(typeof savedBody.id).toBe("string");
    for (const key of ["password", "username", "token", "accessKey", "secretKey", "credential"]) {
      expect(Object.keys(savedBody)).not.toContain(key);
    }
    const savedText = JSON.stringify(savedBody);
    assertNoCredentialLeak(savedText);
    expect(savedText).not.toContain(MOCK_USER);
    trackStorage(await pageToken(page), savedBody.id);

    const card = page.locator(`[data-stf-storage="${savedBody.id}"]`);
    await expect(card).toHaveAttribute("data-stf-storage-status", "invalid");
    await expect(card).toContainText("Mock 飞牛");
    await expect(card).toContainText("飞牛 fnOS");
    await expect(card).toContainText(`飞牛 fnOS：${mock.url}`);
    await expect(card).not.toContainText(`${mock.url}/`);
    await expect(card).toContainText("飞牛音乐");
    await expect(page.getByRole("status").filter({ hasText: "连接已保存，但检测失败" })).toContainText(
      "飞牛音乐",
    );

    // Manual test reflects the recovered music side and reuses cached sessions.
    mock.setUnavailable("music", false);
    await card.getByRole("button", { name: "测试", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "连接检测通过" })).toBeVisible();
    await expect(card).toHaveAttribute("data-stf-storage-status", "valid");
    await expect(card).not.toContainText("飞牛音乐登录失败");

    // Editing keeps stored credentials when username/password are left empty.
    await card.getByRole("button", { name: "编辑", exact: true }).click();
    await expect(form).toBeVisible();
    await expect(form.locator("#storage-fnos-username")).toHaveAttribute("placeholder", "留空保持原值");
    await expect(form.locator("#storage-fnos-password")).toHaveAttribute("placeholder", "留空保持原值");
    await expect(form.locator("#storage-endpoint")).toHaveValue(mock.url);
    await form.locator("#storage-name").fill("Mock 飞牛改");
    const updateResponse = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/v1/auth/me/storages/${savedBody.id}`) &&
        res.request().method() === "PATCH",
    );
    await form.getByRole("button", { name: "保存并检测", exact: true }).click();
    const updatedRes = await updateResponse;
    expect(updatedRes.status()).toBe(200);
    const updatedBody = await updatedRes.json();
    expect(updatedBody.name).toBe("Mock 飞牛改");
    expect(updatedBody.status).toBe("valid");
    expect(updatedBody.statusMessage).toBe("连接成功");
    await expect(page.locator(`[data-stf-storage="${savedBody.id}"]`)).toContainText("Mock 飞牛改");
    expect(mock.videoLoginCount).toBe(1);
    expect(mock.musicLoginCount).toBe(1);

    // Delete via the themed confirm dialog.
    await page
      .locator(`[data-stf-storage="${savedBody.id}"]`)
      .getByRole("button", { name: "删除", exact: true })
      .click();
    const confirm = page.getByRole("dialog");
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText("删除云存储连接");
    await confirm.getByRole("button", { name: "删除", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "云存储连接已删除" })).toBeVisible();
    await expect(page.locator(`[data-stf-storage="${savedBody.id}"]`)).toHaveCount(0);
  } finally {
    await mock.close();
  }
});

// ---------------------------------------------------------------------------
// CFG-01..06 / SEC-01..02 / SES-04..05: API validation, two-sided messages,
// ownership isolation, retained/updated credentials and reverse-proxy prefix.
// ---------------------------------------------------------------------------

test("fnOS connection API: validation, two-sided test, ownership and credential update", async ({
  browser,
}) => {
  const mock = new MockFnos();
  await mock.start();
  try {
    const alice = await newUserWithContext(browser, "fnosapi");
    const bob = await newUserWithContext(browser, "fnosapi2");
    const aliceToken = await pageToken(alice.page);
    const bobToken = await pageToken(bob.page);

    const baseCreate = {
      name: "fnOS API",
      type: "fnos",
      endpoint: mock.url,
      username: MOCK_USER,
      password: MOCK_PASS,
    };
    const invalidCases: Array<{ label: string; body: Record<string, unknown>; secret?: string }> = [
      { label: "non-http scheme", body: { ...baseCreate, endpoint: "ftp://fnos.example" } },
      { label: "missing host", body: { ...baseCreate, endpoint: "http:///no-host" } },
      {
        label: "userinfo",
        body: { ...baseCreate, endpoint: "http://user:userinfo-secret@fnos.example:5666" },
        secret: "userinfo-secret",
      },
      { label: "query", body: { ...baseCreate, endpoint: `${mock.url}?a=1` } },
      { label: "fragment", body: { ...baseCreate, endpoint: `${mock.url}#frag` } },
      { label: "too long", body: { ...baseCreate, endpoint: `${mock.url}/${"a".repeat(2100)}` } },
      { label: "empty name", body: { ...baseCreate, name: "   " } },
      { label: "newline name", body: { ...baseCreate, name: "bad\nname" } },
      { label: "long name", body: { ...baseCreate, name: "名".repeat(81) } },
      { label: "missing username", body: { ...baseCreate, username: "" } },
      { label: "missing username field", body: { name: "x", type: "fnos", endpoint: mock.url, password: MOCK_PASS } },
      { label: "missing password", body: { ...baseCreate, password: "" } },
      { label: "missing password field", body: { name: "x", type: "fnos", endpoint: mock.url, username: MOCK_USER } },
    ];
    for (const tc of invalidCases) {
      const res = await api("/auth/me/storages", { method: "POST", token: aliceToken, body: tc.body });
      expect(res.status, tc.label).toBe(400);
      expect(res.data.error.code, tc.label).toBe("invalid_storage");
      expect(res.data.error.message, tc.label).toMatch(/[\u4e00-\u9fff]/);
      assertNoCredentialLeak(res.body, tc.secret ? [tc.secret, MOCK_PASS] : []);
    }

    // Valid create: trailing slash is normalized, unrelated fields are empty,
    // the response contains no credentials and auto-testing succeeds.
    const created = await api("/auth/me/storages", {
      method: "POST",
      token: aliceToken,
      body: {
        ...baseCreate,
        endpoint: `${mock.url}/`,
        bucket: "ignored-bucket",
        rootPath: "ignored/root",
        publicBaseUrl: "http://public.example",
        token: "ignored-token",
        accessKey: "ignored-ak",
        secretKey: "ignored-sk",
      },
    });
    expect(created.status).toBe(201);
    expect(created.headers.get("set-cookie")).toBeNull();
    const storage = created.data;
    trackStorage(aliceToken, storage.id);
    expect(storage.type).toBe("fnos");
    expect(storage.name).toBe("fnOS API");
    expect(storage.endpoint).toBe(mock.url);
    expect(storage.bucket).toBe("");
    expect(storage.rootPath).toBe("");
    expect(storage.publicBaseUrl).toBe("");
    expect(storage.status).toBe("valid");
    expect(storage.statusMessage).toBe("连接成功");
    expect(storage.referenceCount).toBe(0);
    expect(storage.lastCheckedAt).toBeTruthy();
    expect(Object.keys(created.data)).not.toContain("password");
    expect(Object.keys(created.data)).not.toContain("username");
    expect(Object.keys(created.data)).not.toContain("token");
    assertNoCredentialLeak(created.body);
    expect(created.body).not.toContain(MOCK_USER);
    expect(created.body).not.toContain("ignored-bucket");

    const list = await api("/auth/me/storages", { token: aliceToken });
    expect(list.status).toBe(200);
    expect(list.data.items).toHaveLength(1);
    expect(list.data.items[0].id).toBe(storage.id);
    assertNoCredentialLeak(list.body);
    expect(list.body).not.toContain(MOCK_USER);

    // Two-sided connection tests: each failure names only the failing side.
    mock.setUnavailable("video", true);
    const videoFail = await api("/auth/me/storages", {
      method: "POST",
      token: aliceToken,
      body: { ...baseCreate, name: "only video fails" },
    });
    expect(videoFail.status).toBe(201);
    trackStorage(aliceToken, videoFail.data.id);
    expect(videoFail.data.status).toBe("invalid");
    expect(videoFail.data.statusMessage).toContain("飞牛影视");
    expect(videoFail.data.statusMessage).not.toContain("飞牛音乐");
    assertNoCredentialLeak(videoFail.data.statusMessage);
    mock.setUnavailable("video", false);

    mock.setUnavailable("music", true);
    const musicFail = await api("/auth/me/storages", {
      method: "POST",
      token: aliceToken,
      body: { ...baseCreate, name: "only music fails" },
    });
    expect(musicFail.status).toBe(201);
    trackStorage(aliceToken, musicFail.data.id);
    expect(musicFail.data.status).toBe("invalid");
    expect(musicFail.data.statusMessage).toContain("飞牛音乐");
    expect(musicFail.data.statusMessage).not.toContain("飞牛影视");
    assertNoCredentialLeak(musicFail.data.statusMessage);
    mock.setUnavailable("music", false);

    // Manual test toggles persisted status & timestamp.
    const retest = await api(`/auth/me/storages/${videoFail.data.id}/test`, {
      method: "POST",
      token: aliceToken,
    });
    expect(retest.status).toBe(200);
    expect(retest.data.status).toBe("valid");
    expect(retest.data.statusMessage).toBe("连接成功");
    expect(retest.data.lastCheckedAt).toBeTruthy();

    // Wrong account/password message is explicit and never leaks the upstream body.
    const wrong = await api("/auth/me/storages", {
      method: "POST",
      token: aliceToken,
      body: { ...baseCreate, name: "wrong password", password: "synthetic-wrong-pass-999" },
    });
    expect(wrong.status).toBe(201);
    trackStorage(aliceToken, wrong.data.id);
    expect(wrong.data.status).toBe("invalid");
    expect(wrong.data.statusMessage).toContain("账号或密码不正确");
    expect(wrong.data.statusMessage).toContain("飞牛影视");
    expect(wrong.data.statusMessage).toContain("飞牛音乐");
    assertNoCredentialLeak(wrong.data.statusMessage, ["synthetic-wrong-pass-999"]);
    expect(wrong.data.statusMessage).not.toContain("账号或密码不正确**");
    expect(mock.sawPlainPassword).toBe(false);
    expect(mock.sawSha256Video).toBe(true);
    expect(mock.sawSha256Music).toBe(true);
    expect(mock.sawAppName).toBe(true);
    expect(mock.sawDeviceId).toBe(true);

    // Unreachable service.
    const unreachableUrl = await closedPortUrl();
    const unreachable = await api("/auth/me/storages", {
      method: "POST",
      token: aliceToken,
      body: { ...baseCreate, name: "unreachable", endpoint: unreachableUrl },
    });
    expect(unreachable.status).toBe(201);
    trackStorage(aliceToken, unreachable.data.id);
    expect(unreachable.data.status).toBe("invalid");
    expect(unreachable.data.statusMessage).toContain("无法连接飞牛服务");
    assertNoCredentialLeak(unreachable.data.statusMessage);

    // Tenant isolation: another user cannot see or operate on the connection.
    const bobList = await api("/auth/me/storages", { token: bobToken });
    expect(bobList.status).toBe(200);
    expect(bobList.data.items).toEqual([]);
    for (const [method, suffix] of [
      ["PATCH", ""],
      ["DELETE", ""],
      ["POST", "/test"],
      ["GET", "/entries"],
      ["GET", "/search?q=test"],
      ["GET", "/scan?path=vlib/lib-movies"],
      ["GET", "/image?path=vlib/lib-movies"],
    ] as const) {
      const res = await api(`/auth/me/storages/${storage.id}${suffix}`, {
        method,
        token: bobToken,
        body: method === "PATCH" ? { ...baseCreate } : undefined,
      });
      expect(res.status, `${method} ${suffix}`).toBe(404);
      expect(res.data.error.code, `${method} ${suffix}`).toBe("storage_not_found");
    }
    const bobRoom = await createRoomApi(bobToken, uniqueName("BobRoom"));
    const steal = await addStorageItem(bobToken, bobRoom, {
      name: "偷用连接",
      mediaType: "vod",
      duration: 10,
      storageId: storage.id,
      remotePath: "vplay/movie1",
    });
    expect(steal.status).toBe(400);
    expect(steal.data.error.code).toBe("invalid_storage");

    // Credential retention and rotation on a dedicated Mock instance.
    const rot = new MockFnos();
    await rot.start();
    try {
      const rotCreated = await api("/auth/me/storages", {
        method: "POST",
        token: aliceToken,
        body: { ...baseCreate, name: "rotating", endpoint: rot.url },
      });
      expect(rotCreated.status).toBe(201);
      expect(rotCreated.data.status).toBe("valid");
      trackStorage(aliceToken, rotCreated.data.id);
      expect(rot.videoLoginCount).toBe(1);
      expect(rot.musicLoginCount).toBe(1);

      // Blank credentials on update keep the stored values.
      const keep = await api(`/auth/me/storages/${rotCreated.data.id}`, {
        method: "PATCH",
        token: aliceToken,
        body: { name: "rotating kept", type: "fnos", endpoint: rot.url, username: "", password: "" },
      });
      expect(keep.status).toBe(200);
      expect(keep.data.name).toBe("rotating kept");
      expect(keep.data.status).toBe("valid");
      expect(rot.videoLoginCount).toBe(1);
      expect(rot.musicLoginCount).toBe(1);

      // Changing the upstream password invalidates the stored (old) password;
      // the old session token is rejected too and the connection test fails.
      rot.changePassword(MOCK_PASS_2);
      const staleTest = await api(`/auth/me/storages/${rotCreated.data.id}/test`, {
        method: "POST",
        token: aliceToken,
      });
      expect(staleTest.status).toBe(200);
      expect(staleTest.data.status).toBe("invalid");
      assertNoCredentialLeak(staleTest.data.statusMessage);

      const rotated = await api(`/auth/me/storages/${rotCreated.data.id}`, {
        method: "PATCH",
        token: aliceToken,
        body: {
          name: "rotating kept",
          type: "fnos",
          endpoint: rot.url,
          username: MOCK_USER,
          password: MOCK_PASS_2,
        },
      });
      expect(rotated.status).toBe(200);
      expect(rotated.data.status).toBe("valid");
      expect(rotated.data.statusMessage).toBe("连接成功");
      expect(rot.videoLoginCount).toBe(2);
      expect(rot.musicLoginCount).toBe(2);
      assertNoCredentialLeak(rotated.body, [MOCK_PASS_2]);
      expect(rotated.body).not.toContain(MOCK_USER);

      const entriesAfter = await getEntries(aliceToken, rotCreated.data.id, "", "watch");
      expect(entriesAfter.status).toBe(200);
      expect(entriesAfter.data.items.length).toBeGreaterThan(0);
      expect(rot.lastVideoAuthHeader).toBe("v-token-2");
      expect(rot.lastMusicAuthHeader).toBe("m-token-2");
      expect(rot.sawPlainPassword).toBe(false);
      expect(rot.sawSha256Video).toBe(true);
      expect(rot.sawSha256Music).toBe(true);
      expect(rot.sawAppName).toBe(true);
      expect(rot.sawDeviceId).toBe(true);
      expect(rot.sawMusicCookie).toBe(true);
      expect(rot.missingAuthxCount).toBe(0);
      expect(rot.invalidAuthxFormatCount).toBe(0);

      // The old password is no longer accepted upstream.
      const backToOld = await api(`/auth/me/storages/${rotCreated.data.id}`, {
        method: "PATCH",
        token: aliceToken,
        body: {
          name: "rotating kept",
          type: "fnos",
          endpoint: rot.url,
          username: MOCK_USER,
          password: MOCK_PASS,
        },
      });
      expect(backToOld.status).toBe(200);
      expect(backToOld.data.status).toBe("invalid");
      expect(backToOld.data.statusMessage).toContain("账号或密码不正确");

      // Changing the endpoint (keeping stored credentials via blank fields)
      // uses the new upstream and does not reuse the old session.
      const moved = new MockFnos();
      await moved.start();
      try {
        const rotRequestsBefore = rot.requests.length;
        const movedPatch = await api(`/auth/me/storages/${rotCreated.data.id}`, {
          method: "PATCH",
          token: aliceToken,
          body: {
            name: "rotating kept",
            type: "fnos",
            endpoint: moved.url,
            username: "",
            password: "",
          },
        });
        expect(movedPatch.status).toBe(200);
        expect(movedPatch.data.endpoint).toBe(moved.url);
        expect(movedPatch.data.status).toBe("valid");
        expect(moved.videoLoginCount).toBe(1);
        expect(moved.musicLoginCount).toBe(1);
        const movedEntries = await getEntries(aliceToken, rotCreated.data.id, "", "watch");
        expect(movedEntries.status).toBe(200);
        expect(moved.requests.length).toBeGreaterThan(0);
        expect(rot.requests.length).toBe(rotRequestsBefore);
      } finally {
        await moved.close();
      }
    } finally {
      await rot.close();
    }

    // Endpoint with a reverse-proxy path prefix is accepted and normalized.
    const prefixed = new MockFnos({ pathPrefix: "/proxy" });
    await prefixed.start();
    try {
      const prefCreated = await api("/auth/me/storages", {
        method: "POST",
        token: aliceToken,
        body: { ...baseCreate, name: "prefixed", endpoint: `${prefixed.url}/proxy/` },
      });
      expect(prefCreated.status).toBe(201);
      expect(prefCreated.data.endpoint).toBe(`${prefixed.url}/proxy`);
      expect(prefCreated.data.status).toBe("valid");
      trackStorage(aliceToken, prefCreated.data.id);
      const prefEntries = await getEntries(aliceToken, prefCreated.data.id, "", "watch");
      expect(prefEntries.status).toBe(200);
      expect(prefEntries.data.items.length).toBe(4);
      expect(prefixed.videoLoginCount).toBe(1);
      expect(prefixed.musicLoginCount).toBe(1);
      expect(prefixed.requestPaths()).toContain("GET /v/api/v1/mediadb/list");
      expect(prefixed.missingAuthxCount).toBe(0);
    } finally {
      await prefixed.close();
    }

    // Upstream requests without authx or without a valid session are rejected
    // by the mock itself (MK-02).
    const bare = await fetch(`${mock.url}/v/api/v1/mediadb/list`, {
      headers: { Authorization: "v-token-1" },
    });
    expect(bare.status).toBe(401);
    const noToken = await fetch(`${mock.url}/v/api/v1/mediadb/list`, {
      headers: { authx: "nonce=123456&timestamp=1700000000000&sign=" + "a".repeat(32) },
    });
    expect(noToken.status).toBe(401);
    const directWrongToken = await fetch(
      `${mock.url}/v/api/v1/media/range/media-movie1?authorization=wrong-token`,
    );
    expect(directWrongToken.status).toBe(401);
    const musicQueryOnly = await fetch(
      `${mock.url}/music/api/v1/track/stream?guid=track-1&authorization=m-token-1`,
      { headers: { authx: "nonce=123456&timestamp=1700000000000&sign=" + "b".repeat(32) } },
    );
    expect(musicQueryOnly.status).toBe(401);
  } finally {
    await mock.close();
  }
});

// ---------------------------------------------------------------------------
// CFG-03 / CFG-06: upstream password rotation while a cached session exists
// must still report wrong account/password (regression for message clarity).
// ---------------------------------------------------------------------------

test("fnOS cached-session credential failure reports wrong account or password", async ({
  browser,
}) => {
  const mock = new MockFnos();
  await mock.start();
  try {
    const alice = await newUserWithContext(browser, "fnoscred");
    const token = await pageToken(alice.page);

    // A never-before-seen wrong password (different fingerprint, no cached
    // session) reports the expected credential message.
    const fresh = await api("/auth/me/storages", {
      method: "POST",
      token,
      body: {
        name: "fresh wrong password",
        type: "fnos",
        endpoint: mock.url,
        username: MOCK_USER,
        password: "synthetic-wrong-pass-999",
      },
    });
    expect(fresh.status).toBe(201);
    trackStorage(token, fresh.data.id);
    expect(fresh.data.status).toBe("invalid");
    expect(fresh.data.statusMessage).toContain("账号或密码不正确");

    // After a valid session is cached, an upstream password change makes the
    // automatic re-login fail with 401; it should still report the credential
    // category (CFG-03 / CFG-06) instead of a generic side failure.
    const cached = await createFnosStorage(token, mock.url);
    expect(cached.status).toBe("valid");
    mock.changePassword(MOCK_PASS_2);

    const retest = await api(`/auth/me/storages/${cached.id}/test`, {
      method: "POST",
      token,
    });
    expect(retest.status).toBe(200);
    expect(retest.data.status).toBe("invalid");
    expect(retest.data.statusMessage).toContain("账号或密码不正确");
    assertNoCredentialLeak(retest.data.statusMessage);
  } finally {
    await mock.close();
  }
});

// ---------------------------------------------------------------------------
// CFG-06: connection test timeout message (15s server-side budget)
// ---------------------------------------------------------------------------

test("fnOS connection test reports timeout without leaking upstream details", async ({
  browser,
}) => {
  test.setTimeout(60_000);
  const mock = new MockFnos();
  await mock.start();
  try {
    const alice = await newUserWithContext(browser, "fnostimeout");
    const token = await pageToken(alice.page);
    mock.setDelay("video", 18_000);
    mock.setDelay("music", 18_000);
    const res = await api("/auth/me/storages", {
      method: "POST",
      token,
      body: {
        name: "timeout",
        type: "fnos",
        endpoint: mock.url,
        username: MOCK_USER,
        password: MOCK_PASS,
      },
    });
    expect(res.status).toBe(201);
    trackStorage(token, res.data.id);
    expect(res.data.status).toBe("invalid");
    expect(res.data.statusMessage).toContain("连接飞牛服务超时");
    assertNoCredentialLeak(res.data.statusMessage);
  } finally {
    await mock.close();
  }
});

// ---------------------------------------------------------------------------
// CAT-01/02/04, W-01..06, W-10, W-11, SES-01/05: watch entries/category,
// browsing, breadcrumbs, search, scan, video image proxy and read-only checks.
// ---------------------------------------------------------------------------

test("fnOS watch: entries category, libraries, episodes, breadcrumbs, search, scan and images", async ({
  browser,
}) => {
  const mock = new MockFnos();
  await mock.start();
  try {
    const alice = await newUserWithContext(browser, "fnoswatch");
    const token = await pageToken(alice.page);
    const storage = await createFnosStorage(token, mock.url);
    expect(storage.status).toBe("valid");
    mock.resetCounts();

    // entries category semantics.
    const root = await getEntries(token, storage.id);
    expect(root.status).toBe(200);
    expect(root.data.path).toBe("");
    expect(root.data.breadcrumbs ?? []).toEqual([]);
    expect(root.data.items).toHaveLength(4);
    for (const item of root.data.items) {
      expect(item.isDir).toBe(true);
      expect(item.itemType).toBe("library");
      expect(item.path).toMatch(/^vlib\/[A-Za-z0-9_-]+$/);
    }
    const libsByPath = new Map(root.data.items.map((item: any) => [item.path, item]));
    expect(libsByPath.get("vlib/lib-movies")).toMatchObject({
      name: "电影库", isDir: true, itemType: "library", hasThumbnail: true,
    });
    expect(libsByPath.get("vlib/lib-empty")).toMatchObject({
      name: "媒体库", isDir: true, itemType: "library",
    });
    expect(libsByPath.get("vlib/lib-tv")?.name).toBe("剧集库");
    expect(libsByPath.get("vlib/lib-mixed")?.name).toBe("混合库");

    const watchRoot = await getEntries(token, storage.id, "", "watch");
    expect(watchRoot.status).toBe(200);
    expect(watchRoot.data.items).toEqual(root.data.items);

    const listenRoot = await getEntries(token, storage.id, "", "listen");
    expect(listenRoot.status).toBe(200);
    expect(listenRoot.data.items).toHaveLength(3);
    expect(listenRoot.data.items.map((item: any) => item.name).sort()).toEqual(
      ["专辑", "歌单", "歌曲"].sort(),
    );
    for (const item of listenRoot.data.items) {
      expect(item).toMatchObject({ isDir: true, itemType: "folder" });
      expect(item.path).toMatch(/^mroot\/(songs|albums|playlists)$/);
    }

    const badCategory = await getEntries(token, storage.id, "", "other");
    expect(badCategory.status).toBe(400);
    expect(badCategory.data.error).toMatchObject({
      code: "invalid_category",
      message: "分类只能是 watch 或 listen",
    });
    expect((await getEntries(token, storage.id, "mroot/songs", "watch")).data.error.code).toBe(
      "invalid_path",
    );
    expect((await getEntries(token, storage.id, "vlib/lib-movies", "listen")).data.error.code).toBe(
      "invalid_path",
    );
    expect((await getEntries(token, storage.id, "../etc", "watch")).data.error.code).toBe(
      "invalid_path",
    );
    expect((await getEntries(token, storage.id, "bogus/path", "watch")).data.error.code).toBe(
      "invalid_path",
    );
    const missingLib = await getEntries(token, storage.id, "vlib/lib-missing", "watch");
    expect(missingLib.status).toBe(404);
    expect(missingLib.data.error.code).toBe("cloud_path_not_found");

    // Library root: folders first, case-insensitive name sort, unknown ignored.
    const movieLib = await getEntries(token, storage.id, "vlib/lib-movies", "watch");
    expect(movieLib.status).toBe(200);
    expect(movieLib.data.path).toBe("vlib/lib-movies");
    expect(movieLib.data.items).toHaveLength(5);
    const movieLibPaths = movieLib.data.items.map((item: any) => item.path);
    expect(movieLibPaths).not.toContain("vdir/lib-movies/ignored-type");
    let sawFile = false;
    for (const item of movieLib.data.items) {
      if (item.isDir) expect(sawFile).toBe(false);
      else sawFile = true;
    }
    for (const sameKind of [true, false]) {
      const names = movieLib.data.items
        .filter((item: any) => item.isDir === sameKind)
        .map((item: any) => String(item.name).toLowerCase());
      for (let i = 1; i < names.length; i++) {
        expect(names[i - 1] <= names[i]).toBe(true);
      }
    }
    const libByPath = new Map(movieLib.data.items.map((item: any) => [item.path, item]));
    expect(libByPath.get("vplay/movie1")).toMatchObject({
      name: "示例电影", isDir: false, mediaType: "vod", itemType: "movie",
      duration: 7200, hasThumbnail: true, size: 12345, container: "mp4",
    });
    expect(libByPath.get("vplay/video1")).toMatchObject({
      name: "示例视频", mediaType: "vod", itemType: "video", duration: 65,
      container: "webm", size: 500, hasThumbnail: true,
    });
    expect(libByPath.get("vdir/lib-movies/dir1")).toMatchObject({
      name: "目录A", isDir: true, itemType: "folder", hasThumbnail: true,
    });
    expect(libByPath.get("vdir/lib-movies/series-1")).toMatchObject({
      name: "示例剧", isDir: true, itemType: "series", hasThumbnail: true,
    });

    const emptyLib = await getEntries(token, storage.id, "vlib/lib-empty", "watch");
    expect(emptyLib.status).toBe(200);
    expect(emptyLib.data.items).toEqual([]);

    // Series -> seasons -> episodes, naming and metadata.
    const seasons = await getEntries(token, storage.id, "vdir/lib-movies/series-1", "watch");
    expect(seasons.status).toBe(200);
    const seasonByPath = new Map(seasons.data.items.map((item: any) => [item.path, item]));
    expect(seasonByPath.get("vdir/lib-movies/series-1/season-1")).toMatchObject({
      name: "第 1 季", isDir: true, itemType: "season", hasThumbnail: true,
    });
    expect(seasonByPath.get("vdir/lib-movies/series-1/season-2")).toMatchObject({
      name: "第2季", isDir: true, itemType: "season",
    });

    const s1 = await getEntries(
      token, storage.id, "vdir/lib-movies/series-1/season-1", "watch",
    );
    expect(s1.status).toBe(200);
    expect(s1.data.items).toHaveLength(4);
    const s1ByPath = new Map(s1.data.items.map((item: any) => [item.path, item]));
    expect(s1ByPath.get("vplay/ep-1")).toMatchObject({
      name: "示例剧 第1集", mediaType: "vod", itemType: "episode", duration: 2700,
      hasThumbnail: true, displayPath: "示例剧 · 第 1 季",
    });
    expect(s1ByPath.get("vplay/ep-2")).toMatchObject({ name: "示例剧 第2集", duration: 2600 });
    expect(s1ByPath.get("vplay/ep-10")).toMatchObject({ name: "示例剧 第10集" });
    expect(s1ByPath.get("vplay/ep-noseason")).toMatchObject({ name: "示例剧 第3集" });

    const s2 = await getEntries(
      token, storage.id, "vdir/lib-movies/series-1/season-2", "watch",
    );
    expect(s2.status).toBe(200);
    expect(s2.data.items[0]).toMatchObject({
      name: "示例剧 S02E01", path: "vplay/ep-s2-1", mediaType: "vod", itemType: "episode",
    });

    // Long series title is truncated while keeping the episode marker.
    const longSeasons = await getEntries(token, storage.id, "vdir/lib-movies/series-long", "watch");
    expect(longSeasons.status).toBe(200);
    const longSeason1 = longSeasons.data.items.find((e: any) => e.name === "第 1 季");
    const longSeason2 = longSeasons.data.items.find((e: any) => e.name === "第 2 季");
    expect(longSeason1 && longSeason2).toBeTruthy();
    const longEp1 = await getEntries(token, storage.id, longSeason1.path, "watch");
    const longEp2 = await getEntries(token, storage.id, longSeason2.path, "watch");
    const longName1 = longEp1.data.items[0].name as string;
    const longName2 = longEp2.data.items[0].name as string;
    expect(Array.from(longName1).length).toBeLessThanOrEqual(80);
    expect(Array.from(longName2).length).toBeLessThanOrEqual(80);
    expect(longName1.endsWith("第2集")).toBe(true);
    expect(longName2.endsWith("S02E01")).toBe(true);

    // Directory browsing recurses and ignores unknown types.
    const dir = await getEntries(token, storage.id, "vdir/lib-movies/dir1", "watch");
    expect(dir.status).toBe(200);
    expect(dir.data.items).toHaveLength(5);
    const dirByPath = new Map(dir.data.items.map((item: any) => [item.path, item]));
    expect(dirByPath.get("vdir/lib-movies/dir1/dir-nested")).toMatchObject({
      isDir: true, itemType: "folder", name: "子目录",
    });
    expect(dirByPath.get("vplay/nested-movie")).toMatchObject({
      itemType: "movie", mediaType: "vod", duration: 5400, container: "mkv",
    });
    expect(dirByPath.get("vplay/nested-video")).toMatchObject({
      itemType: "video", duration: 30,
    });
    expect(dirByPath.get("vplay/nested-episode")).toMatchObject({
      itemType: "episode", name: "目录剧集 第1集",
    });
    const deep = await getEntries(token, storage.id, "vdir/lib-movies/dir1/dir-nested", "watch");
    expect(deep.status).toBe(200);
    expect(deep.data.items.map((e: any) => e.path)).toContain("vplay/deep-movie");

    // Breadcrumbs: readable, every crumb path is navigable.
    const libCrumb = await getEntries(token, storage.id, "vlib/lib-movies", "watch");
    expect(libCrumb.data.breadcrumbs).toEqual([{ name: "电影库", path: "vlib/lib-movies" }]);
    const seasonCrumb = await getEntries(
      token, storage.id, "vdir/lib-movies/series-1/season-1", "watch",
    );
    expect(seasonCrumb.data.breadcrumbs).toEqual([
      { name: "电影库", path: "vlib/lib-movies" },
      { name: "示例剧", path: "vdir/lib-movies/series-1" },
      { name: "第 1 季", path: "vdir/lib-movies/series-1/season-1" },
    ]);
    for (const crumb of seasonCrumb.data.breadcrumbs) {
      const crumbRes = await getEntries(token, storage.id, crumb.path, "watch");
      expect(crumbRes.status, crumb.path).toBe(200);
    }

    // Watch keyword search validation, playable-only results and pagination.
    const qs = (params: Record<string, string | number>) =>
      new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
    expect(
      (await api(`/auth/me/storages/${storage.id}/search?category=watch`, { token })).data.error.code,
    ).toBe("invalid_input");
    expect(
      (await api(`/auth/me/storages/${storage.id}/search?q=${encodeURIComponent("长".repeat(81))}&category=watch`, { token })).data.error.code,
    ).toBe("invalid_input");
    expect(
      (await api(`/auth/me/storages/${storage.id}/search?${qs({ q: "示例", category: "watch", offset: "-1" })}`, { token })).data.error.code,
    ).toBe("invalid_offset");
    expect(
      (await api(`/auth/me/storages/${storage.id}/search?${qs({ q: "示例", category: "bad" })}`, { token })).data.error.code,
    ).toBe("invalid_category");

    const searchAll = await api(
      `/auth/me/storages/${storage.id}/search?${qs({ q: "示例", category: "watch", limit: 50 })}`,
      { token },
    );
    expect(searchAll.status).toBe(200);
    expect(searchAll.data).toMatchObject({
      query: "示例", category: "watch", offset: 0, hasMore: false, nextOffset: 8,
    });
    expect(searchAll.data.items).toHaveLength(8);
    for (const item of searchAll.data.items) {
      expect(item.isDir).toBe(false);
      expect(item.mediaType).toBe("vod");
      expect(item.path).toMatch(/^vplay\//);
    }
    const searchNames = searchAll.data.items.map((item: any) => item.name);
    expect(searchNames).toEqual(
      expect.arrayContaining([
        "示例电影",
        "示例视频",
        "示例剧 第1集",
        "示例剧 第2集",
        "示例剧 第10集",
        "示例剧 第3集",
        "示例剧 S02E01",
      ]),
    );

    const page1 = await api(
      `/auth/me/storages/${storage.id}/search?${qs({ q: "示例", category: "watch", limit: 2, offset: 0 })}`,
      { token },
    );
    expect(page1.data.items).toHaveLength(2);
    expect(page1.data.hasMore).toBe(true);
    expect(page1.data.nextOffset).toBe(2);
    const page2 = await api(
      `/auth/me/storages/${storage.id}/search?${qs({ q: "示例", category: "watch", limit: 2, offset: 2 })}`,
      { token },
    );
    expect(page2.data.items).toHaveLength(2);
    expect(page2.data.items[0].path).not.toBe(page1.data.items[0].path);
    const lastPage = await api(
      `/auth/me/storages/${storage.id}/search?${qs({ q: "示例", category: "watch", limit: 2, offset: 6 })}`,
      { token },
    );
    expect(lastPage.data.items).toHaveLength(2);
    expect(lastPage.data.hasMore).toBe(false);
    const offsetCapped = await api(
      `/auth/me/storages/${storage.id}/search?${qs({ q: "示例", category: "watch", offset: 200 })}`,
      { token },
    );
    expect(offsetCapped.data.items).toEqual([]);
    expect(offsetCapped.data.hasMore).toBe(false);
    const noResults = await api(
      `/auth/me/storages/${storage.id}/search?${qs({ q: "完全不存在", category: "watch" })}`,
      { token },
    );
    expect(noResults.data.items).toEqual([]);
    expect(noResults.data.hasMore).toBe(false);

    mock.injectError("video:search", 500);
    const searchUpstream = await api(
      `/auth/me/storages/${storage.id}/search?${qs({ q: "示例", category: "watch" })}`,
      { token },
    );
    expect(searchUpstream.status).toBe(502);
    expect(searchUpstream.data.error.code).toBe("cloud_storage_upstream");
    assertNoCredentialLeak(searchUpstream.body);
    mock.injectError("video:search", null);

    // Watch folder-import scan.
    const scanSeries = await api(
      `/auth/me/storages/${storage.id}/scan?${qs({ path: "vdir/lib-movies/series-1", category: "watch", limit: 200 })}`,
      { token },
    );
    expect(scanSeries.status).toBe(200);
    expect(scanSeries.data).toMatchObject({
      path: "vdir/lib-movies/series-1", category: "watch", truncated: false,
    });
    expect(scanSeries.data.items).toHaveLength(5);
    for (const item of scanSeries.data.items) {
      expect(item.mediaType).toBe("vod");
      expect(item.isDir).toBe(false);
    }
    expect(scanSeries.data.items.map((item: any) => item.name)).toEqual(
      expect.arrayContaining(["示例剧 第1集", "示例剧 第2集", "示例剧 第10集", "示例剧 第3集", "示例剧 S02E01"]),
    );

    const scanTruncated = await api(
      `/auth/me/storages/${storage.id}/scan?${qs({ path: "vdir/lib-movies/series-1", category: "watch", limit: 2 })}`,
      { token },
    );
    expect(scanTruncated.status).toBe(200);
    expect(scanTruncated.data.items).toHaveLength(2);
    expect(scanTruncated.data.truncated).toBe(true);

    for (const path of ["", "vplay/movie1", "mroot/songs", "vlib/lib-missing"]) {
      const res = await api(
        `/auth/me/storages/${storage.id}/scan?${qs({ path, category: "watch" })}`,
        { token },
      );
      if (path === "vlib/lib-missing") {
        expect(res.status).toBe(404);
        expect(res.data.error.code).toBe("cloud_path_not_found");
      } else {
        expect(res.status, path).toBe(400);
        expect(res.data.error.code, path).toBe("invalid_path");
      }
    }
    const scanBadCategory = await api(
      `/auth/me/storages/${storage.id}/scan?${qs({ path: "vdir/lib-movies/series-1", category: "bad" })}`,
      { token },
    );
    expect(scanBadCategory.status).toBe(400);
    expect(scanBadCategory.data.error.code).toBe("invalid_category");

    mock.injectError("video:episodeList", 500);
    const scanUpstream = await api(
      `/auth/me/storages/${storage.id}/scan?${qs({ path: "vdir/lib-movies/series-1", category: "watch" })}`,
      { token },
    );
    expect(scanUpstream.status).toBe(502);
    expect(scanUpstream.data.error.code).toBe("cloud_storage_upstream");
    assertNoCredentialLeak(scanUpstream.body);
    mock.injectError("video:episodeList", null);

    // Video images via the storage image endpoint (token query + headers).
    const imageCases: Array<[string, string, string]> = [
      ["vlib/lib-movies", "image/webp", "WEBP-LIB"],
      ["vplay/movie1", "image/webp", "WEBP-MOVIE1"],
      ["vdir/lib-movies/series-1/season-1", "image/webp", "WEBP-SEASON1"],
      ["vplay/ep-1", "image/webp", "WEBP-EP1"],
      ["vplay/video1", "image/webp", "WEBP-VIDEO1"],
      ["vdir/lib-movies/dir1", "image/webp", "WEBP-DIR1"],
    ];
    for (const [path, contentType, data] of imageCases) {
      const res = await apiBinary(
        `/auth/me/storages/${storage.id}/image?path=${encodeURIComponent(path)}&token=${encodeURIComponent(token)}`,
        { redirect: "manual" },
      );
      expect(res.status, path).toBe(200);
      expect(res.headers.get("content-type"), path).toContain(contentType);
      expect(res.headers.get("cache-control"), path).toBe("private, max-age=3600");
      expect(res.headers.get("x-content-type-options"), path).toBe("nosniff");
      expect(res.headers.get("location"), path).toBeNull();
      expect(res.headers.get("set-cookie"), path).toBeNull();
      expect(res.body.equals(TINY_PNG), path).toBe(true);
    }
    expect(mock.imageWidthParams.length).toBeGreaterThanOrEqual(imageCases.length);
    expect(mock.imageWidthParams.every((w) => w === "400")).toBe(true);

    for (const path of ["vplay/ep-2", "vplay/movie-text", "vplay/unknown-item"]) {
      const res = await apiBinary(
        `/auth/me/storages/${storage.id}/image?path=${encodeURIComponent(path)}`,
        { token, redirect: "manual" },
      );
      expect(res.status, path).toBe(404);
      const body = JSON.parse(res.body.toString("utf8"));
      expect(body.error.code, path).toBe("image_not_found");
      expect(res.body.toString("utf8")).not.toContain(UPSTREAM_SECRET);
    }
    const badImagePath = await api(
      `/auth/me/storages/${storage.id}/image?path=${encodeURIComponent("bogus/x")}`,
      { token },
    );
    expect(badImagePath.status).toBe(400);
    expect(badImagePath.data.error.code).toBe("invalid_path");
    const noImagePath = await api(`/auth/me/storages/${storage.id}/image`, { token });
    expect(noImagePath.status).toBe(400);
    expect(noImagePath.data.error.code).toBe("invalid_path");

    // Read-only assertions and auth headers on every upstream request.
    assertNoWriteRequests(mock);
    expect(mock.missingAuthxCount).toBe(0);
    expect(mock.invalidAuthxFormatCount).toBe(0);
    // SES-01: every request after the initial connection test reused the
    // cached per-side session without logging in again.
    expect(mock.videoLoginCount).toBe(0);
    expect(mock.musicLoginCount).toBe(0);
    for (const request of mock.requests) {
      if (request.path === "/v/api/v2/user/loginByPassword" ||
          request.path === "/music/api/v1/user/password-login") {
        continue;
      }
      if (request.path.startsWith("/v/")) {
        expect(request.authorization, request.path).toMatch(/^v-token-\d+$/);
      }
      if (request.path.startsWith("/music/")) {
        expect(request.authorization, request.path).toMatch(/^m-token-\d+$/);
        expect(request.cookie, request.path).toContain("music-token=m-token-");
      }
    }
  } finally {
    await mock.close();
  }
});

// ---------------------------------------------------------------------------
// M-01..05, M-09 (storage image), SES-01/05: music virtual root, tracks,
// albums, playlists, search, scan dedup and cover proxy.
// ---------------------------------------------------------------------------

test("fnOS music: virtual root, songs, albums, playlists, search, scan dedup and covers", async ({
  browser,
}) => {
  const mock = new MockFnos();
  await mock.start();
  try {
    const alice = await newUserWithContext(browser, "fnosmusic");
    const token = await pageToken(alice.page);
    const storage = await createFnosStorage(token, mock.url);
    mock.resetCounts();

    const root = await getEntries(token, storage.id, "", "listen");
    expect(root.status).toBe(200);
    expect(root.data.breadcrumbs ?? []).toEqual([]);
    const rootByPath = new Map(root.data.items.map((e: any) => [e.path, e.name]));
    expect(rootByPath.get("mroot/songs")).toBe("歌曲");
    expect(rootByPath.get("mroot/albums")).toBe("专辑");
    expect(rootByPath.get("mroot/playlists")).toBe("歌单");

    // Songs list aggregates multiple upstream pages (mock caps page size at 2).
    const songs = await getEntries(token, storage.id, "mroot/songs", "listen");
    expect(songs.status).toBe(200);
    expect(songs.data.breadcrumbs).toEqual([{ name: "歌曲", path: "mroot/songs" }]);
    expect(songs.data.items).toHaveLength(5);
    const songByPath = new Map(songs.data.items.map((e: any) => [e.path, e]));
    for (const entry of songs.data.items) {
      expect(entry.isDir).toBe(false);
      expect(entry.mediaType).toBe("audio");
      expect(entry.itemType).toBe("audio");
      expect(entry.path).toMatch(/^mtrack\/[A-Za-z0-9_-]+$/);
    }
    expect(songByPath.get("mtrack/track-1")).toMatchObject({
      name: "歌曲一", artist: "艺人甲 / 艺人乙", album: "专辑一", duration: 210,
      hasThumbnail: true, displayPath: "艺人甲 / 艺人乙 · 专辑一", container: "mp3", size: 1234,
    });
    expect(songByPath.get("mtrack/track-2")).toMatchObject({
      name: "未命名歌曲", artist: "单人歌手", album: "专辑一",
      hasThumbnail: false, container: "flac", size: 17,
    });
    expect(songByPath.get("mtrack/track-2").duration ?? 0).toBe(0);
    const longTrack = songByPath.get("mtrack/track-3");
    expect(Array.from(longTrack.name as string).length).toBe(80);
    expect(longTrack).toMatchObject({
      artist: "A / B", album: "专辑二", duration: 300.5, hasThumbnail: true, container: "wav",
    });
    expect(songByPath.get("mtrack/track-4")).toMatchObject({
      name: "歌曲四", artist: "艺人丙", album: "专辑二", duration: 1, container: "m4a",
      hasThumbnail: false,
    });
    expect(songByPath.get("mtrack/track-5")).toMatchObject({
      name: "歌曲五", artist: "艺人甲", album: "专辑一", duration: 180, hasThumbnail: true,
      container: "ogg",
    });

    // Albums and album detail.
    const albums = await getEntries(token, storage.id, "mroot/albums", "listen");
    expect(albums.status).toBe(200);
    expect(albums.data.items).toHaveLength(3);
    const albumByPath = new Map(albums.data.items.map((e: any) => [e.path, e]));
    expect(albumByPath.get("malbum/album-1")).toMatchObject({
      name: "专辑一", isDir: true, itemType: "musicAlbum", hasThumbnail: true,
    });
    expect(albumByPath.get("malbum/album-empty")).toMatchObject({
      name: "空专辑", isDir: true, itemType: "musicAlbum", hasThumbnail: false,
    });
    const album1Songs = await getEntries(token, storage.id, "malbum/album-1", "listen");
    expect(album1Songs.status).toBe(200);
    expect(album1Songs.data.breadcrumbs).toEqual([
      { name: "专辑", path: "mroot/albums" },
      { name: "专辑一", path: "malbum/album-1" },
    ]);
    expect(album1Songs.data.items.map((e: any) => e.path).sort()).toEqual([
      "mtrack/track-1", "mtrack/track-2", "mtrack/track-5",
    ]);
    const emptyAlbum = await getEntries(token, storage.id, "malbum/album-empty", "listen");
    expect(emptyAlbum.status).toBe(200);
    expect(emptyAlbum.data.items).toEqual([]);
    const missingAlbum = await getEntries(token, storage.id, "malbum/missing-album", "listen");
    expect(missingAlbum.status).toBe(404);
    expect(missingAlbum.data.error.code).toBe("cloud_path_not_found");

    // Playlists and playlist detail.
    const playlists = await getEntries(token, storage.id, "mroot/playlists", "listen");
    expect(playlists.status).toBe(200);
    expect(playlists.data.items).toHaveLength(3);
    const playlistByPath = new Map(playlists.data.items.map((e: any) => [e.path, e]));
    expect(playlistByPath.get("mplaylist/playlist-1")).toMatchObject({
      name: "我的歌单", isDir: true, itemType: "musicPlaylist", hasThumbnail: true,
    });
    expect(playlistByPath.get("mplaylist/playlist-empty")).toMatchObject({
      name: "空歌单", isDir: true, itemType: "musicPlaylist", hasThumbnail: false,
    });
    const playlist1 = await getEntries(token, storage.id, "mplaylist/playlist-1", "listen");
    expect(playlist1.status).toBe(200);
    expect(playlist1.data.breadcrumbs).toEqual([
      { name: "歌单", path: "mroot/playlists" },
      { name: "我的歌单", path: "mplaylist/playlist-1" },
    ]);
    expect(playlist1.data.items.map((e: any) => e.path).sort()).toEqual([
      "mtrack/track-1", "mtrack/track-3",
    ]);
    const emptyPlaylist = await getEntries(token, storage.id, "mplaylist/playlist-empty", "listen");
    expect(emptyPlaylist.status).toBe(200);
    expect(emptyPlaylist.data.items).toEqual([]);
    const missingPlaylist = await getEntries(token, storage.id, "mplaylist/missing-playlist", "listen");
    expect(missingPlaylist.status).toBe(404);
    expect(missingPlaylist.data.error.code).toBe("cloud_path_not_found");

    // Invalid / cross-category paths.
    for (const path of ["mroot/unknown", "mtrack/track-1", "vlib/lib-movies", "malbum/bad$id"]) {
      const res = await getEntries(token, storage.id, path, "listen");
      expect(res.status, path).toBe(400);
      expect(res.data.error.code, path).toBe("invalid_path");
    }
    const watchPathListen = await getEntries(token, storage.id, "vlib/lib-movies", "watch");
    expect(watchPathListen.status).toBe(200);
    const musicPathWatch = await getEntries(token, storage.id, "mroot/songs", "watch");
    expect(musicPathWatch.status).toBe(400);
    expect(musicPathWatch.data.error.code).toBe("invalid_path");

    // Music search validation, results and pagination.
    const qs = (params: Record<string, string | number>) =>
      new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
    expect(
      (await api(`/auth/me/storages/${storage.id}/search?category=listen`, { token })).data.error.code,
    ).toBe("invalid_input");
    expect(
      (await api(`/auth/me/storages/${storage.id}/search?q=${encodeURIComponent("歌".repeat(81))}&category=listen`, { token })).data.error.code,
    ).toBe("invalid_input");
    expect(
      (await api(`/auth/me/storages/${storage.id}/search?${qs({ q: "歌曲", category: "listen", offset: "abc" })}`, { token })).data.error.code,
    ).toBe("invalid_offset");
    expect(
      (await api(`/auth/me/storages/${storage.id}/search?${qs({ q: "歌曲", category: "bad" })}`, { token })).data.error.code,
    ).toBe("invalid_category");

    const searchSongs = await api(
      `/auth/me/storages/${storage.id}/search?${qs({ q: "歌曲", category: "listen", limit: 50 })}`,
      { token },
    );
    expect(searchSongs.status).toBe(200);
    expect(searchSongs.data).toMatchObject({
      query: "歌曲", category: "listen", offset: 0, hasMore: false, nextOffset: 3,
    });
    expect(searchSongs.data.items).toHaveLength(3);
    for (const item of searchSongs.data.items) {
      expect(item.isDir).toBe(false);
      expect(item.mediaType).toBe("audio");
      expect(item.path).toMatch(/^mtrack\//);
    }
    expect(searchSongs.data.items.map((e: any) => e.name).sort()).toEqual(
      ["歌曲一", "歌曲四", "歌曲五"].sort(),
    );
    const track1Search = searchSongs.data.items.find((e: any) => e.path === "mtrack/track-1");
    expect(track1Search).toMatchObject({
      artist: "艺人甲 / 艺人乙", album: "专辑一", duration: 210, hasThumbnail: true,
    });

    const allPage1 = await api(
      `/auth/me/storages/${storage.id}/search?${qs({ q: "全部", category: "listen", limit: 2, offset: 0 })}`,
      { token },
    );
    expect(allPage1.data.items).toHaveLength(2);
    expect(allPage1.data.hasMore).toBe(true);
    expect(allPage1.data.nextOffset).toBe(2);
    const allLast = await api(
      `/auth/me/storages/${storage.id}/search?${qs({ q: "全部", category: "listen", limit: 2, offset: 4 })}`,
      { token },
    );
    expect(allLast.data.items).toHaveLength(1);
    expect(allLast.data.hasMore).toBe(false);
    const allCapped = await api(
      `/auth/me/storages/${storage.id}/search?${qs({ q: "全部", category: "listen", offset: 200 })}`,
      { token },
    );
    expect(allCapped.data.items).toEqual([]);
    expect(allCapped.data.hasMore).toBe(false);
    const longSearch = await api(
      `/auth/me/storages/${storage.id}/search?${qs({ q: "长歌", category: "listen" })}`,
      { token },
    );
    expect(longSearch.data.items).toHaveLength(1);
    expect(Array.from(longSearch.data.items[0].name as string).length).toBe(80);
    const noSong = await api(
      `/auth/me/storages/${storage.id}/search?${qs({ q: "不存在的歌", category: "listen" })}`,
      { token },
    );
    expect(noSong.data.items).toEqual([]);
    expect(noSong.data.hasMore).toBe(false);

    mock.injectError("music:search", 500);
    const searchUpstream = await api(
      `/auth/me/storages/${storage.id}/search?${qs({ q: "歌曲", category: "listen" })}`,
      { token },
    );
    expect(searchUpstream.status).toBe(502);
    expect(searchUpstream.data.error.code).toBe("cloud_storage_upstream");
    assertNoCredentialLeak(searchUpstream.body);
    mock.injectError("music:search", null);

    // Folder-import scans: audio only and deduplicated by path.
    const scanAlbums = await api(
      `/auth/me/storages/${storage.id}/scan?${qs({ path: "mroot/albums", category: "listen", limit: 200 })}`,
      { token },
    );
    expect(scanAlbums.status).toBe(200);
    expect(scanAlbums.data).toMatchObject({ path: "mroot/albums", category: "listen", truncated: false });
    const albumScanPaths = scanAlbums.data.items.map((e: any) => e.path);
    expect(albumScanPaths.sort()).toEqual([
      "mtrack/track-1", "mtrack/track-2", "mtrack/track-3", "mtrack/track-5",
    ]);
    expect(new Set(albumScanPaths).size).toBe(4);
    for (const item of scanAlbums.data.items) {
      expect(item.mediaType).toBe("audio");
      expect(item.isDir).toBe(false);
    }

    const scanPlaylists = await api(
      `/auth/me/storages/${storage.id}/scan?${qs({ path: "mroot/playlists", category: "listen", limit: 200 })}`,
      { token },
    );
    expect(scanPlaylists.status).toBe(200);
    expect(scanPlaylists.data.items.map((e: any) => e.path).sort()).toEqual([
      "mtrack/track-1", "mtrack/track-3", "mtrack/track-4", "mtrack/track-5",
    ]);

    const scanSongs = await api(
      `/auth/me/storages/${storage.id}/scan?${qs({ path: "mroot/songs", category: "listen", limit: 200 })}`,
      { token },
    );
    expect(scanSongs.status).toBe(200);
    expect(scanSongs.data.items).toHaveLength(5);

    const scanEmptyAlbum = await api(
      `/auth/me/storages/${storage.id}/scan?${qs({ path: "malbum/album-empty", category: "listen" })}`,
      { token },
    );
    expect(scanEmptyAlbum.status).toBe(200);
    expect(scanEmptyAlbum.data.items).toEqual([]);
    expect(scanEmptyAlbum.data.truncated).toBe(false);

    const scanTruncated = await api(
      `/auth/me/storages/${storage.id}/scan?${qs({ path: "mroot/albums", category: "listen", limit: 2 })}`,
      { token },
    );
    expect(scanTruncated.status).toBe(200);
    expect(scanTruncated.data.items).toHaveLength(2);
    expect(scanTruncated.data.truncated).toBe(true);

    for (const path of ["", "mtrack/track-1", "vdir/lib-movies", "mroot/unknown"]) {
      const res = await api(
        `/auth/me/storages/${storage.id}/scan?${qs({ path, category: "listen" })}`,
        { token },
      );
      expect(res.status, path).toBe(400);
      expect(res.data.error.code, path).toBe("invalid_path");
    }
    const scanMissing = await api(
      `/auth/me/storages/${storage.id}/scan?${qs({ path: "malbum/missing-album", category: "listen" })}`,
      { token },
    );
    expect(scanMissing.status).toBe(404);
    expect(scanMissing.data.error.code).toBe("cloud_path_not_found");
    const scanBadCat = await api(
      `/auth/me/storages/${storage.id}/scan?${qs({ path: "mroot/songs", category: "unknown" })}`,
      { token },
    );
    expect(scanBadCat.status).toBe(400);
    expect(scanBadCat.data.error.code).toBe("invalid_category");

    mock.injectError("music:trackList", 500);
    const scanUpstream = await api(
      `/auth/me/storages/${storage.id}/scan?${qs({ path: "mroot/songs", category: "listen" })}`,
      { token },
    );
    expect(scanUpstream.status).toBe(502);
    expect(scanUpstream.data.error.code).toBe("cloud_storage_upstream");
    assertNoCredentialLeak(scanUpstream.body);
    mock.injectError("music:trackList", null);

    // Storage image proxy for music entries.
    const coverCases: Array<[string, string, string]> = [
      ["malbum/album-1", "image/png", "PNG-album-1"],
      ["mplaylist/playlist-1", "image/webp", "WEBP-playlist-1"],
      ["mtrack/track-1", "image/jpeg", "JPEG-track-1"],
      ["mtrack/track-5", "image/jpeg", "JPEG-track-5"],
    ];
    for (const [path, contentType, data] of coverCases) {
      const res = await apiBinary(
        `/auth/me/storages/${storage.id}/image?path=${encodeURIComponent(path)}&token=${encodeURIComponent(token)}`,
        { redirect: "manual" },
      );
      expect(res.status, path).toBe(200);
      expect(res.headers.get("content-type"), path).toContain(contentType);
      expect(res.headers.get("cache-control"), path).toBe("private, max-age=3600");
      expect(res.headers.get("x-content-type-options"), path).toBe("nosniff");
      expect(res.headers.get("location"), path).toBeNull();
      expect(res.headers.get("set-cookie"), path).toBeNull();
      expect(res.body.equals(TINY_PNG), path).toBe(true);
      for (const [name, value] of res.headers.entries()) {
        expect(value, `${path} header ${name}`).not.toContain(mock.url);
        expect(value, `${path} header ${name}`).not.toContain("m-token");
        expect(value, `${path} header ${name}`).not.toContain("coverId");
      }
    }
    expect(mock.coverSizeParams.length).toBeGreaterThanOrEqual(coverCases.length);
    expect(mock.coverSizeParams.every((s) => /^\d+$/.test(s))).toBe(true);

    for (const path of ["mtrack/track-2", "malbum/album-empty", "mroot/songs", "mtrack/missing"]) {
      const res = await apiBinary(
        `/auth/me/storages/${storage.id}/image?path=${encodeURIComponent(path)}`,
        { token, redirect: "manual" },
      );
      expect(res.status, path).toBe(404);
      expect(JSON.parse(res.body.toString("utf8")).error.code, path).toBe("image_not_found");
      expect(res.body.toString("utf8")).not.toContain(UPSTREAM_SECRET);
    }

    mock.injectError("music:cover", 500);
    const coverFailed = await apiBinary(
      `/auth/me/storages/${storage.id}/image?path=${encodeURIComponent("malbum/album-1")}`,
      { token, redirect: "manual" },
    );
    expect(coverFailed.status).toBe(502);
    expect(JSON.parse(coverFailed.body.toString("utf8")).error.code).toBe("cloud_storage_upstream");
    expect(coverFailed.body.toString("utf8")).not.toContain(UPSTREAM_SECRET);
    mock.injectError("music:cover", null);
    const afterCoverFailure = await getEntries(token, storage.id, "mroot/songs", "listen");
    expect(afterCoverFailure.status).toBe(200);
    expect(afterCoverFailure.data.items).toHaveLength(5);

    assertNoWriteRequests(mock);
    expect(mock.missingAuthxCount).toBe(0);
    expect(mock.invalidAuthxFormatCount).toBe(0);
    expect(mock.videoLoginCount).toBe(0);
    expect(mock.musicLoginCount).toBe(0);
    for (const request of mock.requests) {
      if (request.path === "/music/api/v1/user/password-login" ||
          request.path === "/v/api/v2/user/loginByPassword") {
        continue;
      }
      if (request.path.startsWith("/v/")) {
        expect(request.authorization, request.path).toMatch(/^v-token-\d+$/);
      }
      if (request.path.startsWith("/music/")) {
        expect(request.authorization, request.path).toMatch(/^m-token-\d+$/);
        expect(request.cookie, request.path).toContain("music-token=m-token-");
      }
    }
  } finally {
    await mock.close();
  }
});

// ---------------------------------------------------------------------------
// W-07..11, M-10 (lyric/unsupported), CFG-07, SES-02/03, SEC-02..04:
// watch room items, stream proxy Range/HEAD/416/Content-Type, errors,
// covers, empty lyrics, member isolation and connection deletion.
// ---------------------------------------------------------------------------

test("fnOS watch room files: add, stream proxy, covers, empty lyrics, errors and deletion", async ({
  browser,
}) => {
  const mock = new MockFnos();
  await mock.start();
  try {
    const alice = await newUserWithContext(browser, "fnosrw");
    const bob = await newUserWithContext(browser, "fnosrw2");
    const aliceToken = await pageToken(alice.page);
    const bobToken = await pageToken(bob.page);
    const storage = await createFnosStorage(aliceToken, mock.url);
    const code = await createRoomApi(aliceToken);
    const streamPath = (url: string) => url.replace(/^\/api\/v1/, "");

    const movieRes = await addStorageItem(aliceToken, code, {
      name: "示例电影",
      mediaType: "vod",
      duration: 7200,
      direct: false,
      storageId: storage.id,
      remotePath: "vplay/movie1",
      cover: null,
    });
    expect(movieRes.status).toBe(201);
    const movie = movieRes.data;
    expect(movie).toMatchObject({
      name: "示例电影",
      kind: "item",
      category: "watch",
      mediaType: "vod",
      duration: 7200,
      direct: false,
      source: "storage",
      storageType: "fnos",
      storageId: storage.id,
      storageName: storage.name,
      remotePath: "vplay/movie1",
    });
    expect(movie.url).toBe(`/api/v1/rooms/${code}/files/${movie.id}/stream?name=movie1`);
    expect(movie.url.startsWith("/api/v1/rooms/")).toBe(true);
    assertNoCredentialLeak(movieRes.body);
    expect(movieRes.body).not.toContain("http://127.0.0.1");

    // direct=true is preserved for fnOS video entries.
    const directMovieRes = await addStorageItem(aliceToken, code, {
      name: "直连电影",
      mediaType: "vod",
      duration: 5400,
      direct: true,
      storageId: storage.id,
      remotePath: "vplay/movie2",
      cover: null,
    });
    expect(directMovieRes.status).toBe(201);
    const directMovie = directMovieRes.data;
    expect(directMovie).toMatchObject({
      name: "直连电影",
      category: "watch",
      mediaType: "vod",
      duration: 5400,
      direct: true,
      source: "storage",
      storageType: "fnos",
      remotePath: "vplay/movie2",
    });

    const episodeRes = await addStorageItem(aliceToken, code, {
      name: "示例剧 第1集",
      mediaType: "vod",
      duration: 2700,
      storageId: storage.id,
      remotePath: "vplay/ep-1",
    });
    expect(episodeRes.status).toBe(201);
    const episode = episodeRes.data;
    expect(episode).toMatchObject({
      name: "示例剧 第1集", category: "watch", mediaType: "vod", direct: false,
      source: "storage", storageType: "fnos",
    });

    const videoRes = await addStorageItem(aliceToken, code, {
      name: "示例视频",
      mediaType: "vod",
      duration: 65,
      storageId: storage.id,
      remotePath: "vplay/video1",
    });
    expect(videoRes.status).toBe(201);
    const videoFile = videoRes.data;
    expect(videoFile).toMatchObject({ name: "示例视频", direct: false, storageType: "fnos" });

    // Duplicate entries are allowed.
    const duplicateMovie = await addStorageItem(aliceToken, code, {
      name: "示例电影",
      mediaType: "vod",
      duration: 7200,
      storageId: storage.id,
      remotePath: "vplay/movie1",
    });
    expect(duplicateMovie.status).toBe(201);
    expect(duplicateMovie.data.id).not.toBe(movie.id);

    // Invalid paths / mismatched media types / unsupported lyric.
    const badItems: Array<{ body: Record<string, unknown>; status: number; code: string }> = [
      {
        body: { name: "目录", mediaType: "vod", duration: 0, storageId: storage.id, remotePath: "vdir/lib-movies/dir1" },
        status: 400, code: "invalid_storage_path",
      },
      {
        body: { name: "错配", mediaType: "audio", duration: 0, storageId: storage.id, remotePath: "vplay/movie1" },
        status: 400, code: "invalid_media_type",
      },
      {
        body: { name: "错配2", mediaType: "vod", duration: 0, storageId: storage.id, remotePath: "mtrack/track-1" },
        status: 400, code: "invalid_media_type",
      },
      {
        body: { name: "歌词", mediaType: "lyric", duration: 0, storageId: storage.id, remotePath: "vplay/movie1" },
        status: 400, code: "invalid_media_type",
      },
      {
        body: { name: "空路径", mediaType: "vod", duration: 0, storageId: storage.id, remotePath: "" },
        status: 400, code: "invalid_storage_path",
      },
    ];
    for (const tc of badItems) {
      const res = await addStorageItem(aliceToken, code, tc.body);
      expect(res.status, tc.body.name as string).toBe(tc.status);
      expect(res.data.error.code, tc.body.name as string).toBe(tc.code);
    }

    const missingRes = await addStorageItem(aliceToken, code, {
      name: "缺失电影",
      mediaType: "vod",
      duration: 10,
      storageId: storage.id,
      remotePath: "vplay/movie-404",
    });
    expect(missingRes.status).toBe(201);
    const missingMovie = missingRes.data;

    const movieStreamPath = streamPath(movie.url);

    // Full GET.
    const full = await apiBinary(movieStreamPath, { token: aliceToken });
    expect(full.status).toBe(200);
    expect(full.body.toString("utf8")).toBe("0123456789");
    expect(full.headers.get("content-type")).toBe("video/mp4");
    expect(full.headers.get("content-length")).toBe("10");
    expect(full.headers.get("accept-ranges")).toBe("bytes");
    expect(full.headers.get("cache-control")).toBe("private, no-store");
    expect(full.headers.get("x-content-type-options")).toBe("nosniff");
    expect(full.headers.get("location")).toBeNull();
    expect(full.headers.get("set-cookie")).toBeNull();
    for (const [name, value] of full.headers.entries()) {
      expect(value, `header ${name}`).not.toContain("v-token");
      expect(value, `header ${name}`).not.toContain("m-token");
      expect(value, `header ${name}`).not.toContain("authx");
      expect(value, `header ${name}`).not.toContain(mock.url);
    }

    // Range -> 206 with exact bytes.
    const ranged = await apiBinary(movieStreamPath, {
      token: aliceToken,
      headers: { Range: "bytes=0-3" },
    });
    expect(ranged.status).toBe(206);
    expect(ranged.body.toString("utf8")).toBe("0123");
    expect(ranged.headers.get("content-range")).toBe("bytes 0-3/10");
    expect(ranged.headers.get("content-length")).toBe("4");
    expect(ranged.headers.get("accept-ranges")).toBe("bytes");
    expect(ranged.headers.get("content-type")).toBe("video/mp4");
    expect(ranged.headers.get("cache-control")).toBe("private, no-store");
    expect(ranged.headers.get("x-content-type-options")).toBe("nosniff");

    // Out-of-range -> 416 with Content-Range.
    const notSatisfiable = await apiBinary(movieStreamPath, {
      token: aliceToken,
      headers: { Range: "bytes=100-200" },
    });
    expect(notSatisfiable.status).toBe(416);
    expect(notSatisfiable.headers.get("content-range")).toBe("bytes */10");
    expect(notSatisfiable.body.length).toBe(0);
    expect(notSatisfiable.headers.get("cache-control")).toBe("private, no-store");
    expect(notSatisfiable.headers.get("x-content-type-options")).toBe("nosniff");

    // HEAD must not download the full file and must keep useful headers.
    const headStart = mock.requests.length;
    const head = await apiBinary(movieStreamPath, { method: "HEAD", token: aliceToken });
    expect([200, 206]).toContain(head.status);
    expect(head.body.length).toBe(0);
    expect(head.headers.get("content-type")).toBe("video/mp4");
    expect(head.headers.get("accept-ranges")).toBe("bytes");
    expect(head.headers.get("content-range") ?? "").toMatch(/^bytes 0-0\/10$/);
    expect(head.headers.get("content-length")).toBe("1");
    const headRequests = mock.requests
      .slice(headStart)
      .filter((r) => r.path.startsWith("/v/api/v1/media/range/"));
    expect(headRequests.length).toBeGreaterThan(0);
    for (const request of headRequests) {
      expect(request.range).toBe("bytes=0-0");
    }
    const headRanged = await apiBinary(movieStreamPath, {
      method: "HEAD",
      token: aliceToken,
      headers: { Range: "bytes=0-3" },
    });
    expect(headRanged.status).toBe(206);
    expect(headRanged.body.length).toBe(0);
    expect(headRanged.headers.get("content-range")).toBe("bytes 0-3/10");
    expect(headRanged.headers.get("content-length")).toBe("4");

    // Content-Type completion for webm/mkv and no HLS fallback for fnos.
    const videoStream = await apiBinary(streamPath(videoFile.url), { token: aliceToken });
    expect(videoStream.status).toBe(200);
    expect(videoStream.body.toString("utf8")).toBe("abcdefghij");
    expect(videoStream.headers.get("content-type")).toBe("video/webm");
    const episodeStream = await apiBinary(streamPath(episode.url), { token: aliceToken });
    expect(episodeStream.status).toBe(200);
    expect(episodeStream.body.toString("utf8")).toBe("MKV-EP1-0123456789");
    expect(episodeStream.headers.get("content-type")).toBe("video/x-matroska");
    const hlsAttempt = await apiBinary(`${movieStreamPath}&hls=1`, { token: aliceToken });
    expect(hlsAttempt.status).toBe(200);
    expect(hlsAttempt.headers.get("content-type")).toBe("video/mp4");
    expect(hlsAttempt.body.toString("utf8")).toBe("0123456789");
    expect(hlsAttempt.headers.get("location")).toBeNull();

    // direct=true video stream redirects to the fnOS media range URL with the
    // upstream authorization token, and that URL supports Range directly.
    const directMoviePath = streamPath(directMovie.url);
    const directGet = await apiBinary(directMoviePath, { token: aliceToken });
    expect(directGet.status).toBe(302);
    expect(directGet.body.length).toBe(0);
    const location = directGet.headers.get("location");
    expect(location).toBeTruthy();
    const loc = new URL(location as string);
    expect(`${loc.protocol}//${loc.host}`).toBe(mock.url);
    expect(loc.pathname).toBe("/v/api/v1/media/range/media-movie2");
    expect(Array.from(loc.searchParams.keys())).toEqual(["authorization"]);
    expect(loc.searchParams.get("authorization")).toMatch(/^v-token-\d+$/);
    expect(location).not.toContain(aliceToken);
    expect(location).not.toContain(MOCK_PASS);
    expect(directGet.headers.get("cache-control")).toBe("private, no-store");
    expect(directGet.headers.get("x-content-type-options")).toBe("nosniff");
    expect(directGet.headers.get("set-cookie")).toBeNull();

    const queryAuthBefore = mock.videoQueryAuthCount;
    const directRange = await fetch(location as string, { headers: { Range: "bytes=0-3" } });
    expect(directRange.status).toBe(206);
    expect(Buffer.from(await directRange.arrayBuffer()).toString("utf8")).toBe("MP4-");
    expect(mock.videoQueryAuthCount).toBeGreaterThan(queryAuthBefore);
    const directReq = [...mock.requests]
      .reverse()
      .find((r) => r.path === "/v/api/v1/media/range/media-movie2");
    expect(directReq?.authorization).toBe("");
    expect(directReq?.query).toContain("authorization=");

    const directHead = await apiBinary(directMoviePath, { method: "HEAD", token: aliceToken });
    expect(directHead.status).toBe(302);
    expect(directHead.body.length).toBe(0);
    expect(directHead.headers.get("location")).toBeTruthy();

    const bobDirect = await apiBinary(directMoviePath, { token: bobToken });
    expect(bobDirect.status).toBe(403);
    expect(bobDirect.headers.get("location")).toBeNull();

    // Stream error mapping.
    const missingStream = await apiBinary(streamPath(missingMovie.url), { token: aliceToken });
    expect(missingStream.status).toBe(404);
    expect(JSON.parse(missingStream.body.toString("utf8")).error.code).toBe("cloud_file_not_found");
    expect(missingStream.body.toString("utf8")).not.toContain(UPSTREAM_SECRET);

    mock.injectError("video:playInfo", 500);
    const upstreamFail = await apiBinary(movieStreamPath, { token: aliceToken });
    expect(upstreamFail.status).toBe(502);
    expect(JSON.parse(upstreamFail.body.toString("utf8")).error.code).toBe("cloud_storage_upstream");
    expect(upstreamFail.body.toString("utf8")).not.toContain(UPSTREAM_SECRET);
    mock.injectError("video:playInfo", null);

    // Persistent auth failure: exactly one re-login and two business requests.
    mock.resetCounts();
    mock.setRejectAll("video", true);
    const authFail = await apiBinary(movieStreamPath, {
      token: aliceToken,
      headers: { Range: "bytes=0-1" },
    });
    expect(authFail.status).toBe(502);
    expect(JSON.parse(authFail.body.toString("utf8")).error.code).toBe("cloud_storage_auth");
    expect(authFail.body.toString("utf8")).not.toContain(UPSTREAM_SECRET);
    expect(mock.videoLoginCount).toBe(1);
    expect(
      mock.requests.filter((r) => r.path === "/v/api/v1/play/info").length,
    ).toBe(2);
    expect(
      mock.requests.filter((r) => r.path.startsWith("/v/api/v1/media/range/")).length,
    ).toBe(0);

    // 403 variant also maps to cloud_storage_auth.
    mock.resetCounts();
    mock.setRejectAll("video", true, 403);
    const forbiddenFail = await apiBinary(movieStreamPath, { token: aliceToken });
    expect(forbiddenFail.status).toBe(502);
    expect(JSON.parse(forbiddenFail.body.toString("utf8")).error.code).toBe("cloud_storage_auth");
    mock.setRejectAll("video", false);

    // Token expiry or business auth code auto re-logins once and retries.
    mock.expireToken("video");
    mock.resetCounts();
    const afterExpiry = await apiBinary(movieStreamPath, {
      token: aliceToken,
      headers: { Range: "bytes=0-3" },
    });
    expect(afterExpiry.status).toBe(206);
    expect(afterExpiry.body.toString("utf8")).toBe("0123");
    expect(mock.videoLoginCount).toBe(1);
    const musicUnaffected = await getEntries(aliceToken, storage.id, "", "listen");
    expect(musicUnaffected.status).toBe(200);
    expect(mock.musicLoginCount).toBe(0);

    mock.setBizAuthCode("video", true);
    mock.expireToken("video");
    mock.resetCounts();
    const bizAuth = await getEntries(aliceToken, storage.id, "", "watch");
    expect(bizAuth.status).toBe(200);
    expect(mock.videoLoginCount).toBe(1);
    mock.setBizAuthCode("video", false);

    // Covers: room cover for a fnos video file and storage image endpoint.
    const coverRes = await apiBinary(`/rooms/${code}/files/${movie.id}/cover`, {
      token: aliceToken,
      redirect: "manual",
    });
    expect(coverRes.status).toBe(200);
    expect(coverRes.headers.get("content-type")).toContain("image/webp");
    expect(coverRes.headers.get("cache-control")).toBe("private, max-age=3600");
    expect(coverRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(coverRes.headers.get("location")).toBeNull();
    expect(coverRes.headers.get("set-cookie")).toBeNull();
    expect(coverRes.body.equals(TINY_PNG)).toBe(true);

    // Lyrics for fnos return empty without calling upstream.
    const requestsBeforeLyric = mock.requests.length;
    const lyric = await api(`/rooms/${code}/files/${movie.id}/lyric`, { token: aliceToken });
    expect(lyric.status).toBe(200);
    expect(lyric.data).toEqual({ lyric: "" });
    expect(mock.requests.length).toBe(requestsBeforeLyric);

    // Non-member and unauthenticated access.
    const bobStream = await apiBinary(movieStreamPath, { token: bobToken });
    expect(bobStream.status).toBe(403);
    expect(JSON.parse(bobStream.body.toString("utf8")).error.code).toBe("not_member");
    const anonStream = await apiBinary(movieStreamPath);
    expect(anonStream.status).toBe(401);
    expect(JSON.parse(anonStream.body.toString("utf8")).error.code).toBe("unauthenticated");
    const anonDirect = await apiBinary(directMoviePath, { redirect: "manual" });
    expect(anonDirect.status).toBe(401);
    expect(anonDirect.headers.get("location")).toBeNull();
    expect((await apiBinary(`/rooms/${code}/files/${movie.id}/cover`, { token: bobToken })).status).toBe(403);
    expect((await api(`/rooms/${code}/files/${movie.id}/lyric`, { token: bobToken })).status).toBe(403);
    expect((await getEntries(bobToken, storage.id, "", "watch")).status).toBe(404);
    expect((await apiBinary(`/auth/me/storages/${storage.id}/image?path=vplay/movie1`, { token: bobToken })).status).toBe(404);

    // A room member can play/render another user's fnos entry via the server
    // proxy without access to the connection itself.
    const join = await api(`/rooms/${code}/join`, { method: "POST", token: bobToken, body: {} });
    expect([200, 201]).toContain(join.status);
    const bobStreamOk = await apiBinary(movieStreamPath, {
      token: bobToken,
      headers: { Range: "bytes=0-1" },
    });
    expect(bobStreamOk.status).toBe(206);
    expect(bobStreamOk.body.toString("utf8")).toBe("01");

    // A non-owner member never receives the owner's direct URL/token: the
    // direct=true video item falls back to the server-side proxy stream.
    const bobDirectFallback = await apiBinary(directMoviePath, {
      token: bobToken,
      redirect: "manual",
      headers: { Range: "bytes=0-3" },
    });
    expect(bobDirectFallback.status).toBe(206);
    expect(bobDirectFallback.headers.get("location")).toBeNull();
    expect(bobDirectFallback.headers.get("content-type")).toBe("video/mp4");
    expect(bobDirectFallback.body.toString("utf8")).toBe("MP4-");
    for (const [name, value] of bobDirectFallback.headers.entries()) {
      expect(value, `header ${name}`).not.toContain("v-token");
      expect(value, `header ${name}`).not.toContain("authorization=");
    }
    const bobCoverOk = await apiBinary(`/rooms/${code}/files/${movie.id}/cover`, { token: bobToken });
    expect(bobCoverOk.status).toBe(200);
    expect(bobCoverOk.body.equals(TINY_PNG)).toBe(true);
    const bobLyricOk = await api(`/rooms/${code}/files/${movie.id}/lyric`, { token: bobToken });
    expect(bobLyricOk.status).toBe(200);
    expect(bobLyricOk.data).toEqual({ lyric: "" });
    expect((await getEntries(bobToken, storage.id, "", "watch")).status).toBe(404);

    // Room file responses never expose connection credentials or upstream data.
    const filesList = await api(`/rooms/${code}/files`, { token: bobToken });
    expect(filesList.status).toBe(200);
    expect(filesList.data.items).toHaveLength(6);
    expect(filesList.body).not.toContain(MOCK_PASS);
    expect(filesList.body).not.toContain("v-token");
    expect(filesList.body).not.toContain("authx");
    expect(filesList.body).not.toContain(mock.url);

    // Reference count and deletion semantics.
    const listBefore = await api("/auth/me/storages", { token: aliceToken });
    expect(listBefore.data.items[0].referenceCount).toBe(6);
    const del = await api(`/auth/me/storages/${storage.id}`, { method: "DELETE", token: aliceToken });
    expect(del.status).toBe(204);
    const listAfter = await api("/auth/me/storages", { token: aliceToken });
    expect(listAfter.data.items).toEqual([]);
    const filesAfter = await api(`/rooms/${code}/files`, { token: aliceToken });
    expect(filesAfter.status).toBe(200);
    expect(filesAfter.data.items).toHaveLength(6);
    expect(filesAfter.data.items.map((f: any) => f.name)).toContain("示例电影");
    const goneStream = await apiBinary(movieStreamPath, { token: aliceToken });
    expect(goneStream.status).toBe(410);
    expect(JSON.parse(goneStream.body.toString("utf8")).error.code).toBe("cloud_storage_gone");
    const goneDirect = await apiBinary(directMoviePath, { token: aliceToken });
    expect(goneDirect.status).toBe(410);
    expect(goneDirect.headers.get("location")).toBeNull();
    expect(JSON.parse(goneDirect.body.toString("utf8")).error.code).toBe("cloud_storage_gone");
    const goneCover = await apiBinary(`/rooms/${code}/files/${movie.id}/cover`, { token: aliceToken });
    expect(goneCover.status).toBe(410);
    expect(JSON.parse(goneCover.body.toString("utf8")).error.code).toBe("cloud_storage_gone");
    const goneLyric = await api(`/rooms/${code}/files/${movie.id}/lyric`, { token: aliceToken });
    expect(goneLyric.status).toBe(410);
    expect(goneLyric.data.error.code).toBe("cloud_storage_gone");
    expect(
      (await apiBinary(`/auth/me/storages/${storage.id}/image?path=vplay/movie1`, { token: aliceToken })).status,
    ).toBe(404);

    assertNoWriteRequests(mock);
    expect(mock.missingAuthxCount).toBe(0);
    expect(mock.invalidAuthxFormatCount).toBe(0);
  } finally {
    await mock.close();
  }
});

// ---------------------------------------------------------------------------
// M-06..10, CFG-07, SES-02/03, SEC-02..04: music room items, stream proxy,
// covers, empty lyrics, errors, duplicate add and connection deletion.
// ---------------------------------------------------------------------------

test("fnOS music room files: add, stream proxy, covers, empty lyrics, errors and deletion", async ({
  browser,
}) => {
  const mock = new MockFnos();
  await mock.start();
  try {
    const alice = await newUserWithContext(browser, "fnosrm");
    const bob = await newUserWithContext(browser, "fnosrm2");
    const aliceToken = await pageToken(alice.page);
    const bobToken = await pageToken(bob.page);
    const storage = await createFnosStorage(aliceToken, mock.url);
    const code = await createRoomApi(aliceToken);
    const streamPath = (url: string) => url.replace(/^\/api\/v1/, "");
    const longTrackName = Array.from("长歌".repeat(50)).slice(0, 80).join("");

    const track1Res = await addStorageItem(aliceToken, code, {
      name: "歌曲一",
      mediaType: "audio",
      duration: 210,
      direct: false,
      storageId: storage.id,
      remotePath: "mtrack/track-1",
      artist: "艺人甲 / 艺人乙",
      album: "专辑一",
      cover: null,
    });
    expect(track1Res.status).toBe(201);
    const track1 = track1Res.data;
    expect(track1).toMatchObject({
      name: "歌曲一",
      kind: "item",
      category: "listen",
      mediaType: "audio",
      duration: 210,
      direct: false,
      source: "storage",
      storageType: "fnos",
      storageId: storage.id,
      storageName: storage.name,
      remotePath: "mtrack/track-1",
      artist: "艺人甲 / 艺人乙",
      album: "专辑一",
    });
    expect(track1.cover).toBe(`/api/v1/rooms/${code}/files/${track1.id}/cover`);
    expect(track1.url).toBe(`/api/v1/rooms/${code}/files/${track1.id}/stream?name=track-1`);
    assertNoCredentialLeak(track1Res.body);
    expect(track1Res.body).not.toContain("http://127.0.0.1");

    const addTrack = async (body: Record<string, unknown>) => {
      const res = await addStorageItem(aliceToken, code, {
        mediaType: "audio",
        duration: 0,
        storageId: storage.id,
        cover: null,
        ...body,
      });
      expect(res.status, String(body.name)).toBe(201);
      return res.data;
    };
    const track2 = await addTrack({
      name: "未命名歌曲", duration: 0, remotePath: "mtrack/track-2",
      artist: "单人歌手", album: "专辑一",
    });
    expect(track2).toMatchObject({
      category: "listen", mediaType: "audio", direct: false, artist: "单人歌手", album: "专辑一",
    });
    expect(track2.duration).toBe(0);
    expect(track2.cover).toBe(`/api/v1/rooms/${code}/files/${track2.id}/cover`);

    const track3 = await addTrack({
      name: longTrackName, duration: 300.5, remotePath: "mtrack/track-3",
      artist: "A / B", album: "专辑二",
    });
    expect(track3.duration).toBe(300.5);
    const track4 = await addTrack({
      name: "歌曲四", duration: 1, remotePath: "mtrack/track-4",
      artist: "艺人丙", album: "专辑二",
    });
    const track5 = await addTrack({
      name: "歌曲五", duration: 180, remotePath: "mtrack/track-5",
      artist: "艺人甲", album: "专辑一",
    });

    // Duplicate songs are allowed; direct=true is saved for fnOS audio.
    const duplicateTrack1 = await addTrack({
      name: "歌曲一", duration: 210, remotePath: "mtrack/track-1",
      artist: "艺人甲 / 艺人乙", album: "专辑一", direct: true,
    });
    expect(duplicateTrack1.id).not.toBe(track1.id);
    expect(duplicateTrack1.direct).toBe(true);

    const badItems: Array<{ body: Record<string, unknown>; code: string }> = [
      {
        body: { name: "错配", mediaType: "audio", duration: 0, storageId: storage.id, remotePath: "vplay/movie1" },
        code: "invalid_media_type",
      },
      {
        body: { name: "错配2", mediaType: "vod", duration: 0, storageId: storage.id, remotePath: "mtrack/track-1" },
        code: "invalid_media_type",
      },
      {
        body: { name: "专辑目录", mediaType: "audio", duration: 0, storageId: storage.id, remotePath: "malbum/album-1" },
        code: "invalid_storage_path",
      },
      {
        body: { name: "歌词", mediaType: "lyric", duration: 0, storageId: storage.id, remotePath: "mtrack/track-1" },
        code: "invalid_media_type",
      },
      {
        body: { name: "空路径", mediaType: "audio", duration: 0, storageId: storage.id, remotePath: "" },
        code: "invalid_storage_path",
      },
    ];
    for (const tc of badItems) {
      const res = await addStorageItem(aliceToken, code, tc.body);
      expect(res.status, tc.body.name as string).toBe(400);
      expect(res.data.error.code, tc.body.name as string).toBe(tc.code);
    }

    const missingTrack = await addTrack({
      name: "缺失歌曲", duration: 0, remotePath: "mtrack/missing-track",
    });

    // Full track stream (upstream returns application/octet-stream).
    const track1Path = streamPath(track1.url);
    const full = await apiBinary(track1Path, { token: aliceToken });
    expect(full.status).toBe(200);
    expect(full.body.toString("utf8")).toBe("AUDIO-TRACK-1-0123");
    expect(full.headers.get("content-type")).toBe("audio/mpeg");
    expect(full.headers.get("content-length")).toBe("18");
    expect(full.headers.get("accept-ranges")).toBe("bytes");
    expect(full.headers.get("cache-control")).toBe("private, no-store");
    expect(full.headers.get("x-content-type-options")).toBe("nosniff");
    expect(full.headers.get("location")).toBeNull();
    expect(full.headers.get("set-cookie")).toBeNull();
    for (const [name, value] of full.headers.entries()) {
      expect(value, `header ${name}`).not.toContain("m-token");
      expect(value, `header ${name}`).not.toContain("v-token");
      expect(value, `header ${name}`).not.toContain("authx");
      expect(value, `header ${name}`).not.toContain(mock.url);
    }

    // Range / 416 / HEAD semantics.
    const ranged = await apiBinary(track1Path, {
      token: aliceToken,
      headers: { Range: "bytes=0-3" },
    });
    expect(ranged.status).toBe(206);
    expect(ranged.body.toString("utf8")).toBe("AUDI");
    expect(ranged.headers.get("content-range")).toBe("bytes 0-3/18");
    expect(ranged.headers.get("content-length")).toBe("4");
    expect(ranged.headers.get("accept-ranges")).toBe("bytes");
    expect(ranged.headers.get("content-type")).toBe("audio/mpeg");

    const notSatisfiable = await apiBinary(track1Path, {
      token: aliceToken,
      headers: { Range: "bytes=999-1000" },
    });
    expect(notSatisfiable.status).toBe(416);
    expect(notSatisfiable.headers.get("content-range")).toBe("bytes */18");
    expect(notSatisfiable.body.length).toBe(0);

    const head = await apiBinary(track1Path, { method: "HEAD", token: aliceToken });
    expect([200, 206]).toContain(head.status);
    expect(head.body.length).toBe(0);
    expect(head.headers.get("content-type")).toBe("audio/mpeg");
    expect(head.headers.get("accept-ranges")).toBe("bytes");
    expect(head.headers.get("content-range") ?? "").toMatch(/^bytes 0-0\/18$/);
    const headRanged = await apiBinary(track1Path, {
      method: "HEAD",
      token: aliceToken,
      headers: { Range: "bytes=0-3" },
    });
    expect(headRanged.status).toBe(206);
    expect(headRanged.body.length).toBe(0);
    expect(headRanged.headers.get("content-range")).toBe("bytes 0-3/18");

    // Content-Type completion for flac/wav/m4a/ogg; transcode flag stays raw.
    const t2 = await apiBinary(streamPath(track2.url), { token: aliceToken });
    expect(t2.status).toBe(200);
    expect(t2.body.toString("utf8")).toBe("FLAC-TRACK-2-DATA");
    expect(t2.headers.get("content-type")).toBe("audio/flac");
    const t3 = await apiBinary(streamPath(track3.url), { token: aliceToken });
    expect(t3.status).toBe(200);
    expect(t3.body.equals(TONE_WAV)).toBe(true);
    expect(t3.headers.get("content-type")).toBe("audio/wav");
    const t4 = await apiBinary(streamPath(track4.url), { token: aliceToken });
    expect(t4.status).toBe(200);
    expect(t4.headers.get("content-type")).toBe("audio/mp4");
    const t5 = await apiBinary(streamPath(track5.url), { token: aliceToken });
    expect(t5.status).toBe(200);
    expect(t5.headers.get("content-type")).toBe("audio/ogg");
    const transcodeFlag = await apiBinary(`${track1Path}&transcode=1`, { token: aliceToken });
    expect(transcodeFlag.status).toBe(200);
    expect(transcodeFlag.headers.get("content-type")).toBe("audio/mpeg");
    expect(transcodeFlag.body.toString("utf8")).toBe("AUDIO-TRACK-1-0123");

    // fnOS music does not support direct URLs: direct=true falls back to the
    // server-side proxy stream without redirecting or erroring.
    const duplicatePath = streamPath(duplicateTrack1.url);
    const directMusicRange = await apiBinary(duplicatePath, {
      token: aliceToken,
      headers: { Range: "bytes=0-3" },
    });
    expect(directMusicRange.status).toBe(206);
    expect(directMusicRange.headers.get("location")).toBeNull();
    expect(directMusicRange.headers.get("content-type")).toBe("audio/mpeg");
    expect(directMusicRange.headers.get("content-range")).toBe("bytes 0-3/18");
    expect(directMusicRange.body.toString("utf8")).toBe("AUDI");

    // Stream error mapping.
    const missingStream = await apiBinary(streamPath(missingTrack.url), { token: aliceToken });
    expect(missingStream.status).toBe(404);
    expect(JSON.parse(missingStream.body.toString("utf8")).error.code).toBe("cloud_file_not_found");
    expect(missingStream.body.toString("utf8")).not.toContain(UPSTREAM_SECRET);

    mock.injectError("music:stream", 500);
    const upstreamFail = await apiBinary(track1Path, { token: aliceToken });
    expect(upstreamFail.status).toBe(502);
    expect(JSON.parse(upstreamFail.body.toString("utf8")).error.code).toBe("cloud_storage_upstream");
    expect(upstreamFail.body.toString("utf8")).not.toContain(UPSTREAM_SECRET);
    mock.injectError("music:stream", null);

    mock.resetCounts();
    mock.setRejectAll("music", true);
    const authFail = await apiBinary(track1Path, {
      token: aliceToken,
      headers: { Range: "bytes=0-1" },
    });
    expect(authFail.status).toBe(502);
    expect(JSON.parse(authFail.body.toString("utf8")).error.code).toBe("cloud_storage_auth");
    expect(authFail.body.toString("utf8")).not.toContain(UPSTREAM_SECRET);
    expect(mock.musicLoginCount).toBe(1);
    expect(mock.musicBusinessCount).toBe(2);
    mock.setRejectAll("music", false);

    mock.expireToken("music");
    mock.resetCounts();
    const afterExpiry = await apiBinary(track1Path, {
      token: aliceToken,
      headers: { Range: "bytes=0-3" },
    });
    expect(afterExpiry.status).toBe(206);
    expect(afterExpiry.body.toString("utf8")).toBe("AUDI");
    expect(mock.musicLoginCount).toBe(1);
    const videoUnaffected = await getEntries(aliceToken, storage.id, "", "watch");
    expect(videoUnaffected.status).toBe(200);
    expect(mock.videoLoginCount).toBe(0);

    mock.setBizAuthCode("music", true);
    mock.expireToken("music");
    mock.resetCounts();
    const bizAuth = await getEntries(aliceToken, storage.id, "mroot/songs", "listen");
    expect(bizAuth.status).toBe(200);
    expect(mock.musicLoginCount).toBe(1);
    mock.setBizAuthCode("music", false);

    // Room cover proxy for music and missing-cover behavior.
    const cover1 = await apiBinary(`/rooms/${code}/files/${track1.id}/cover`, {
      token: aliceToken,
      redirect: "manual",
    });
    expect(cover1.status).toBe(200);
    expect(cover1.headers.get("content-type")).toContain("image/jpeg");
    expect(cover1.headers.get("cache-control")).toBe("private, max-age=3600");
    expect(cover1.headers.get("x-content-type-options")).toBe("nosniff");
    expect(cover1.headers.get("location")).toBeNull();
    expect(cover1.headers.get("set-cookie")).toBeNull();
    expect(cover1.body.equals(TINY_PNG)).toBe(true);
    const missingCover = await apiBinary(`/rooms/${code}/files/${track2.id}/cover`, {
      token: aliceToken,
      redirect: "manual",
    });
    expect(missingCover.status).toBe(404);
    expect(JSON.parse(missingCover.body.toString("utf8")).error.code).toBe("cover_not_found");

    // Cover upstream failure does not break listing or playback.
    mock.injectError("music:cover", 500);
    const coverFailed = await apiBinary(`/rooms/${code}/files/${track1.id}/cover`, {
      token: aliceToken,
      redirect: "manual",
    });
    expect(coverFailed.status).toBe(502);
    expect(JSON.parse(coverFailed.body.toString("utf8")).error.code).toBe("cloud_storage_upstream");
    expect(coverFailed.body.toString("utf8")).not.toContain(UPSTREAM_SECRET);
    mock.injectError("music:cover", null);
    const stillStream = await apiBinary(track1Path, {
      token: aliceToken,
      headers: { Range: "bytes=0-1" },
    });
    expect(stillStream.status).toBe(206);
    const entriesStillOk = await getEntries(aliceToken, storage.id, "mroot/songs", "listen");
    expect(entriesStillOk.status).toBe(200);
    expect(entriesStillOk.data.items).toHaveLength(5);

    // Lyrics are empty for fnos and never call upstream.
    const beforeLyric = mock.requests.length;
    const lyric = await api(`/rooms/${code}/files/${track1.id}/lyric`, { token: aliceToken });
    expect(lyric.status).toBe(200);
    expect(lyric.data).toEqual({ lyric: "" });
    expect(mock.requests.length).toBe(beforeLyric);

    // Non-member / anonymous access and member proxy playback.
    expect((await apiBinary(track1Path, { token: bobToken })).status).toBe(403);
    expect((await apiBinary(track1Path)).status).toBe(401);
    expect((await apiBinary(`/rooms/${code}/files/${track1.id}/cover`, { token: bobToken })).status).toBe(403);
    expect((await api(`/rooms/${code}/files/${track1.id}/lyric`, { token: bobToken })).status).toBe(403);
    expect((await getEntries(bobToken, storage.id, "mroot/songs", "listen")).status).toBe(404);
    const join = await api(`/rooms/${code}/join`, { method: "POST", token: bobToken, body: {} });
    expect([200, 201]).toContain(join.status);
    const bobPlay = await apiBinary(track1Path, {
      token: bobToken,
      headers: { Range: "bytes=0-1" },
    });
    expect(bobPlay.status).toBe(206);
    expect(bobPlay.body.toString("utf8")).toBe("AU");
    const bobCover = await apiBinary(`/rooms/${code}/files/${track1.id}/cover`, { token: bobToken });
    expect(bobCover.status).toBe(200);
    expect(bobCover.body.equals(TINY_PNG)).toBe(true);
    expect((await getEntries(bobToken, storage.id, "mroot/songs", "listen")).status).toBe(404);

    const filesList = await api(`/rooms/${code}/files`, { token: bobToken });
    expect(filesList.status).toBe(200);
    expect(filesList.data.items).toHaveLength(7);
    expect(filesList.body).not.toContain(MOCK_PASS);
    expect(filesList.body).not.toContain("m-token");
    expect(filesList.body).not.toContain("authx");
    expect(filesList.body).not.toContain(mock.url);
    for (const item of filesList.data.items) {
      expect(item.category).toBe("listen");
      expect(item.source).toBe("storage");
      expect(item.storageType).toBe("fnos");
      expect(item.direct).toBe(item.id === duplicateTrack1.id);
      expect(item.cover).toBe(`/api/v1/rooms/${code}/files/${item.id}/cover`);
      expect(["audio", "lyric"]).toContain(item.mediaType);
      expect(item.mediaType).not.toBe("lyric");
    }

    // Reference count and deletion semantics.
    const listBefore = await api("/auth/me/storages", { token: aliceToken });
    expect(listBefore.data.items[0].referenceCount).toBe(7);
    const del = await api(`/auth/me/storages/${storage.id}`, { method: "DELETE", token: aliceToken });
    expect(del.status).toBe(204);
    const filesAfter = await api(`/rooms/${code}/files`, { token: aliceToken });
    expect(filesAfter.status).toBe(200);
    expect(filesAfter.data.items).toHaveLength(7);
    const goneStream = await apiBinary(track1Path, { token: aliceToken });
    expect(goneStream.status).toBe(410);
    expect(JSON.parse(goneStream.body.toString("utf8")).error.code).toBe("cloud_storage_gone");
    const goneCover = await apiBinary(`/rooms/${code}/files/${track1.id}/cover`, { token: aliceToken });
    expect(goneCover.status).toBe(410);
    expect(JSON.parse(goneCover.body.toString("utf8")).error.code).toBe("cloud_storage_gone");
    const goneLyric = await api(`/rooms/${code}/files/${track1.id}/lyric`, { token: aliceToken });
    expect(goneLyric.status).toBe(410);
    expect(goneLyric.data.error.code).toBe("cloud_storage_gone");

    assertNoWriteRequests(mock);
    expect(mock.missingAuthxCount).toBe(0);
    expect(mock.invalidAuthxFormatCount).toBe(0);
  } finally {
    await mock.close();
  }
});

// ---------------------------------------------------------------------------
// CAT-03: other storage kinds ignore entries.category and stay backward
// compatible (old clients without category).
// ---------------------------------------------------------------------------

test("non-fnos storage entries ignore category and keep legacy responses", async ({
  browser,
}) => {
  const emby = createServer((req, res) => {
    const method = req.method ?? "GET";
    const parsed = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = parsed.pathname;
    if (path === "/Users/AuthenticateByName" && method === "POST") {
      let raw = "";
      req.on("data", (chunk) => (raw += chunk));
      req.on("end", () => {
        let body: { Username?: string; Pw?: string } = {};
        try {
          body = JSON.parse(raw) as { Username?: string; Pw?: string };
        } catch {
          // ignore
        }
        if (body.Username === "mock-emby-user" && body.Pw === "mock-emby-pass") {
          jsonResponse(res, 200, {
            AccessToken: "mock-emby-token",
            User: { Id: "user1", Name: "mock-emby-user" },
          });
        } else {
          jsonResponse(res, 401, { error: "bad credentials" });
        }
      });
      return;
    }
    if (req.headers["x-emby-token"] !== "mock-emby-token") {
      jsonResponse(res, 401, { error: "unauthorized" });
      return;
    }
    if (path === "/Users/user1/Views") {
      jsonResponse(res, 200, {
        Items: [{ Id: "lib-movies", Name: "Emby 电影库", CollectionType: "movies" }],
      });
      return;
    }
    if (path === "/Users/user1/Items") {
      const parent = parsed.searchParams.get("ParentId") ?? "";
      if (parent === "lib-movies") {
        jsonResponse(res, 200, {
          Items: [
            {
              Id: "emby-movie", Name: "Emby 电影", Type: "Movie",
              RunTimeTicks: 6000000000, ImageTags: { Primary: "tag" },
              MediaSources: [{ Id: "ms", Container: "mp4", Size: 100 }],
            },
          ],
          TotalRecordCount: 1,
        });
      } else {
        jsonResponse(res, 200, { Items: [], TotalRecordCount: 0 });
      }
      return;
    }
    if (path.includes("/Images/Primary")) {
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(TONE_WAV.subarray(0, 4));
      return;
    }
    jsonResponse(res, 404, { error: "not found", path });
  });
  await new Promise<void>((done) => emby.listen(0, "127.0.0.1", () => done()));
  const addr = emby.address() as AddressInfo;
  const embyUrl = `http://127.0.0.1:${addr.port}`;
  try {
    const alice = await newUserWithContext(browser, "fnoscat");
    const token = await pageToken(alice.page);
    const created = await api("/auth/me/storages", {
      method: "POST",
      token,
      body: {
        name: "Mock Emby",
        type: "emby",
        endpoint: embyUrl,
        username: "mock-emby-user",
        password: "mock-emby-pass",
      },
    });
    expect(created.status).toBe(201);
    expect(created.data.status).toBe("valid");
    trackStorage(token, created.data.id);

    const legacy = await getEntries(token, created.data.id);
    expect(legacy.status).toBe(200);
    expect(legacy.data.items).toHaveLength(1);
    expect(legacy.data.breadcrumbs ?? []).toEqual([]);
    const rootItem = legacy.data.items[0];
    expect(rootItem.name).toBe("Emby 电影库");

    const withWatch = await getEntries(token, created.data.id, "", "watch");
    const withListen = await getEntries(token, created.data.id, "", "listen");
    expect(withWatch.status).toBe(200);
    expect(withListen.status).toBe(200);
    expect(withWatch.data).toEqual(legacy.data);
    expect(withListen.data).toEqual(legacy.data);

    const legacyChild = await getEntries(token, created.data.id, rootItem.path);
    const childWatch = await getEntries(token, created.data.id, rootItem.path, "watch");
    const childListen = await getEntries(token, created.data.id, rootItem.path, "listen");
    expect(legacyChild.status).toBe(200);
    expect(legacyChild.data.items[0].name).toBe("Emby 电影");
    expect(childWatch.data).toEqual(legacyChild.data);
    expect(childListen.data).toEqual(legacyChild.data);

    const bad = await getEntries(token, created.data.id, "", "other");
    expect(bad.status).toBe(400);
    expect(bad.data.error.code).toBe("invalid_category");
  } finally {
    await new Promise<void>((done) => {
      emby.close(() => done());
      emby.closeAllConnections();
    });
  }
});

// ---------------------------------------------------------------------------
// UI-02..04, CAT-05, M-06/09: picker UI in watch/listen, category switching,
// proxy hints, multi-select add, folder import, search and capacity display.
// ---------------------------------------------------------------------------

test("fnOS picker UI: watch/listen categories, search, folder import, add and playback", async ({
  browser,
}) => {
  const mock = new MockFnos();
  await mock.start();
  try {
    const alice = await newUserWithContext(browser, "fnospick");
    const page = alice.page;
    const token = await pageToken(page);
    const storage = await createFnosStorage(token, mock.url, { name: "Mock 飞牛" });
    expect(storage.status).toBe("valid");
    const code = await createPublicRoom(page, uniqueName("FnosPick"));
    const files = await openManageFiles(page);

    const entriesRequests: URL[] = [];
    page.on("request", (req) => {
      try {
        const url = new URL(req.url());
        if (/\/storages\/[^/]+\/entries$/.test(url.pathname)) entriesRequests.push(url);
      } catch {
        // ignore
      }
    });

    // ---- Watch category ----
    await selectFilesCategory(page, "一起看");
    await files.getByRole("button", { name: "添加", exact: true }).click();
    let dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    for (const name of ["媒体链接", "上传视频", "B站视频", "云存储"]) {
      await expect(dialog.getByRole("button", { name, exact: true })).toBeVisible();
    }
    // No dedicated fnOS tab was added.
    await expect(dialog.getByRole("button", { name: /飞牛/ })).toHaveCount(0);
    await dialog.getByRole("button", { name: "云存储", exact: true }).click();
    let picker = dialog.locator("[data-stf-cloud-picker]");
    await expect(picker).toBeVisible();
    await expect(picker.locator("select")).toContainText("Mock 飞牛（飞牛 fnOS）");
    await expect(picker.getByText("默认经服务端代理；选择直连时飞牛影视将由浏览器直接访问飞牛", { exact: false })).toHaveCount(0);
    await expect(picker.getByText("默认播放方式", { exact: true })).toBeVisible();
    await expect(picker.getByRole("button", { name: "代理播放", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(picker.getByRole("button", { name: "直连播放", exact: true })).toHaveAttribute("aria-pressed", "false");
    await expect(picker.getByText("未配置公开访问 URL 时，直连会自动回退到服务端代理")).toHaveCount(0);
    await expect.poll(() =>
      entriesRequests.some((u) => u.searchParams.get("category") === "watch" && (u.searchParams.get("path") ?? "") === ""),
    ).toBe(true);

    // Root lists every library with readable labels; proxy/direct toggle defaults to proxy.
    const libraryRow = picker.locator('[data-stf-cloud-row="vlib/lib-movies"]');
    await expect(libraryRow).toBeVisible();
    await expect(libraryRow).toContainText("电影库");
    await expect(libraryRow).toContainText("媒体库");
    await expect(libraryRow.locator("img")).toBeVisible();
    await expect(picker.locator('[data-stf-cloud-row="vlib/lib-empty"]')).toContainText("媒体库");
    await expect(picker.locator('[data-stf-cloud-row="vlib/lib-tv"]')).toContainText("剧集库");
    await expect(picker.locator('[data-stf-cloud-row="vlib/lib-mixed"]')).toContainText("混合库");

    // Library -> series -> seasons -> episodes.
    await libraryRow.getByRole("button", { name: /电影库/ }).click();
    await expect(picker.locator('[data-stf-cloud-row="vplay/movie1"]')).toContainText("示例电影");
    await expect(picker.locator('[data-stf-cloud-row="vplay/movie1"]')).toContainText("电影");
    await expect(picker.locator('[data-stf-cloud-row="vplay/movie1"] img')).toBeVisible();
    await expect(picker.locator('[data-stf-cloud-row="vplay/video1"]')).toContainText("示例视频");
    await expect(picker.locator('[data-stf-cloud-row="vplay/video1"]')).toContainText("视频");
    await expect(picker.locator('[data-stf-cloud-row="vdir/lib-movies/dir1"]')).toContainText("文件夹");
    await expect(
      picker.locator('[data-stf-cloud-row="vdir/lib-movies/dir1"]').getByRole("button", { name: "导入文件夹" }),
    ).toBeVisible();

    const seriesRow = picker.locator('[data-stf-cloud-row="vdir/lib-movies/series-1"]');
    await expect(seriesRow).toContainText("示例剧");
    await expect(seriesRow).toContainText("剧集");
    await seriesRow.getByRole("button", { name: /示例剧/ }).click();
    await expect(picker.locator('[data-stf-cloud-row="vdir/lib-movies/series-1/season-1"]')).toContainText("季");
    await expect(picker.locator('[data-stf-cloud-row="vdir/lib-movies/series-1/season-2"]')).toContainText("第2季");
    await picker
      .locator('[data-stf-cloud-row="vdir/lib-movies/series-1/season-1"]')
      .getByRole("button", { name: /第 1 季/ })
      .click();
    const ep1Row = picker.locator('[data-stf-cloud-row="vplay/ep-1"]');
    const ep2Row = picker.locator('[data-stf-cloud-row="vplay/ep-2"]');
    const ep10Row = picker.locator('[data-stf-cloud-row="vplay/ep-10"]');
    await expect(ep1Row).toContainText("示例剧 第1集");
    await expect(ep1Row).toContainText("单集");
    await expect(ep2Row).toContainText("示例剧 第2集");
    await expect(ep10Row).toContainText("示例剧 第10集");
    await ep2Row.locator('input[type="checkbox"]').check();
    await expect(picker.getByText("已选 1 / 200 项")).toBeVisible();

    // Select a second item from another directory; selection survives navigation.
    await picker.getByRole("button", { name: "根目录", exact: true }).click();
    await expect(picker.locator('[data-stf-cloud-row="vlib/lib-movies"]')).toBeVisible();
    await picker.locator('[data-stf-cloud-row="vlib/lib-movies"]').getByRole("button", { name: /电影库/ }).click();
    await picker.locator('[data-stf-cloud-row="vplay/movie1"] input[type="checkbox"]').check();
    await expect(picker.getByText("已选 2 / 200 项")).toBeVisible();
    await dialog.getByRole("button", { name: "添加所选（2）", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(files.locator("li", { hasText: "示例电影" })).toBeVisible();
    await expect(files.locator("li", { hasText: "示例剧 第2集" })).toBeVisible();

    let items = await roomFiles(token, code);
    const uiMovie = items.find((f) => f.name === "示例电影");
    const uiEpisode = items.find((f) => f.name === "示例剧 第2集");
    expect(uiMovie).toMatchObject({
      category: "watch", mediaType: "vod", duration: 7200, direct: false,
      source: "storage", storageType: "fnos", storageId: storage.id,
      remotePath: "vplay/movie1",
    });
    expect(uiMovie.url).toMatch(new RegExp(`^/api/v1/rooms/${code}/files/${uiMovie.id}/stream`));
    expect(uiEpisode).toMatchObject({
      category: "watch", mediaType: "vod", duration: 2600, direct: false,
      storageType: "fnos", remotePath: "vplay/ep-2",
    });

    // Watch keyword search returns only playable entries.
    await files.getByRole("button", { name: "添加", exact: true }).click();
    dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "云存储", exact: true }).click();
    picker = dialog.locator("[data-stf-cloud-picker]");
    await picker.getByRole("button", { name: "直连播放", exact: true }).click();
    await expect(picker.getByRole("button", { name: "直连播放", exact: true })).toHaveAttribute("aria-pressed", "true");
    const searchInput = picker.locator("[data-stf-cloud-search-input]");
    await searchInput.fill("示例");
    await searchInput.press("Enter");
    await expect(picker.locator('[data-stf-cloud-row="vplay/ep-1"]')).toBeVisible();
    await expect(picker.locator('[data-stf-cloud-row="vplay/ep-1"]')).toContainText("示例剧 第1集");
    await expect(picker.locator('[data-stf-cloud-row="vplay/movie1"]')).toContainText("电影");
    await expect(picker.locator('[data-stf-cloud-row="vlib/lib-movies"]')).toHaveCount(0);
    await expect(picker.getByRole("button", { name: "导入文件夹" })).toHaveCount(0);
    await picker.locator('[data-stf-cloud-row="vplay/ep-1"] input[type="checkbox"]').check();
    await dialog.getByRole("button", { name: "添加所选（1）", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(files.locator("li", { hasText: "示例剧 第1集" })).toBeVisible();
    items = await roomFiles(token, code);
    const uiDirectEpisode = items.find(
      (f) => f.name === "示例剧 第1集" && f.parentId === null,
    );
    expect(uiDirectEpisode).toMatchObject({
      category: "watch", mediaType: "vod", direct: true,
      source: "storage", storageType: "fnos", remotePath: "vplay/ep-1",
    });
    const directEpRedirect = await apiBinary(
      uiDirectEpisode.url.replace(/^\/api\/v1/, ""),
      { token, redirect: "manual" },
    );
    expect(directEpRedirect.status).toBe(302);
    const directEpLocation = new URL(directEpRedirect.headers.get("location") as string);
    expect(`${directEpLocation.protocol}//${directEpLocation.host}`).toBe(mock.url);
    expect(directEpLocation.pathname).toBe("/v/api/v1/media/range/media-ep1");
    expect(directEpLocation.searchParams.get("authorization")).toMatch(/^v-token-\d+$/);

    // Folder import for a series creates a folder and refreshes the tree.
    await files.getByRole("button", { name: "添加", exact: true }).click();
    dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "云存储", exact: true }).click();
    picker = dialog.locator("[data-stf-cloud-picker]");
    await picker.locator('[data-stf-cloud-row="vlib/lib-movies"]').getByRole("button", { name: /电影库/ }).click();
    const seriesImportRow = picker.locator('[data-stf-cloud-row="vdir/lib-movies/series-1"]');
    await expect(seriesImportRow).toBeVisible();
    await seriesImportRow.getByRole("button", { name: "导入文件夹" }).click();
    const preview = picker.locator("[data-stf-cloud-folder-preview]");
    await expect(preview).toBeVisible();
    await expect(preview).toContainText("将导入文件夹「示例剧」中的 5 个媒体文件到新文件夹");
    await dialog.getByRole("button", { name: "导入文件夹（5 项）", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const folderRow = files.locator("li").filter({ hasText: "示例剧" }).filter({ hasText: "文件夹" });
    await expect(folderRow).toBeVisible();
    await folderRow.getByRole("button").first().click();
    await expect(files.locator("[data-stf-files-path]")).toContainText("示例剧");
    await expect(files.locator("li", { hasText: "示例剧 第2集" })).toBeVisible();
    await expect(files.locator("li", { hasText: "示例剧 S02E01" })).toBeVisible();

    items = await roomFiles(token, code);
    const watchFolder = items.find((f) => f.kind === "folder" && f.name === "示例剧");
    expect(watchFolder).toMatchObject({ category: "watch", parentId: null });
    const folderChildren = items.filter((f) => f.parentId === watchFolder.id);
    expect(folderChildren).toHaveLength(5);
    expect(folderChildren.map((f: any) => f.name).sort()).toEqual(
      ["示例剧 第1集", "示例剧 第10集", "示例剧 第2集", "示例剧 第3集", "示例剧 S02E01"].sort(),
    );
    for (const child of folderChildren) {
      expect(child).toMatchObject({
        category: "watch", mediaType: "vod", direct: false, source: "storage", storageType: "fnos",
      });
      expect(child.url).toMatch(new RegExp(`^/api/v1/rooms/${code}/files/${child.id}/stream`));
    }

    // Play a fnOS video from the room file manager: the stage uses the
    // same-origin stream URL and never requests HLS for fnos.
    await files.locator("[data-stf-files-path] button").first().click();
    const watchStreamRequests: string[] = [];
    const onWatchStream = (req: import("@playwright/test").Request) => {
      const url = req.url();
      if (url.includes(`/api/v1/rooms/${code}/files/${uiMovie.id}/stream`)) {
        watchStreamRequests.push(url);
      }
    };
    page.on("request", onWatchStream);
    const movieRow = files.locator("li").filter({ hasText: "示例电影" }).first();
    await expect(movieRow).toBeVisible();
    await movieRow.getByRole("button", { name: "一起看", exact: true }).click();
    await expect(page.locator("[data-stf-stage]")).toContainText("示例电影");
    await expect.poll(() => watchStreamRequests.length).toBeGreaterThan(0);
    expect(watchStreamRequests.some((url) => url.includes("hls=1") || url.includes("transcode=1"))).toBe(false);
    page.off("request", onWatchStream);

    // ---- Listen category ----
    await selectFilesCategory(page, "一起听");
    await files.getByRole("button", { name: "添加", exact: true }).click();
    dialog = page.getByRole("dialog");
    await expect(dialog.locator("[data-stf-listen-capacity]")).toHaveCount(0);
    await expect(dialog.locator("[data-stf-listen-truncated]")).toHaveCount(0);
    await expect(files.locator("[data-stf-listen-remaining]")).toHaveCount(0);
    for (const name of ["媒体链接", "上传音频", "网易云音乐", "QQ音乐", "云存储"]) {
      await expect(dialog.getByRole("button", { name, exact: true })).toBeVisible();
    }
    await expect(dialog.getByRole("button", { name: /飞牛/ })).toHaveCount(0);
    await dialog.getByRole("button", { name: "云存储", exact: true }).click();
    picker = dialog.locator("[data-stf-cloud-picker]");
    await expect(picker.getByText("默认经服务端代理；选择直连时飞牛影视将由浏览器直接访问飞牛", { exact: false })).toHaveCount(0);
    await expect(picker.getByText("默认播放方式", { exact: true })).toBeVisible();
    await expect(picker.getByRole("button", { name: "代理播放", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(picker.getByRole("button", { name: "直连播放", exact: true })).toHaveAttribute("aria-pressed", "false");
    await expect.poll(() =>
      entriesRequests.some((u) => u.searchParams.get("category") === "listen" && (u.searchParams.get("path") ?? "") === ""),
    ).toBe(true);
    await expect(picker.locator('[data-stf-cloud-row="mroot/songs"]')).toContainText("歌曲");
    await expect(picker.locator('[data-stf-cloud-row="mroot/albums"]')).toContainText("专辑");
    await expect(picker.locator('[data-stf-cloud-row="mroot/playlists"]')).toContainText("歌单");
    await expect(picker.locator('[data-stf-cloud-row="mroot/songs"]')).toContainText("文件夹");
    await expect(picker.locator('[data-stf-cloud-row="vlib/lib-movies"]')).toHaveCount(0);

    // Album -> songs.
    await picker.locator('[data-stf-cloud-row="mroot/albums"]').getByRole("button", { name: /专辑/ }).click();
    await expect(picker.locator('[data-stf-cloud-row="malbum/album-1"]')).toContainText("专辑一");
    await expect(picker.locator('[data-stf-cloud-row="malbum/album-1"]')).toContainText("专辑");
    await expect(picker.locator('[data-stf-cloud-row="malbum/album-1"] img')).toBeVisible();
    await expect(picker.locator('[data-stf-cloud-row="malbum/album-empty"]')).toContainText("空专辑");
    await picker.locator('[data-stf-cloud-row="malbum/album-1"]').getByRole("button", { name: /专辑一/ }).click();
    const track1Row = picker.locator('[data-stf-cloud-row="mtrack/track-1"]');
    await expect(track1Row).toContainText("歌曲一");
    await expect(track1Row).toContainText("歌曲");
    await expect(track1Row).toContainText("艺人甲 / 艺人乙 · 专辑一");
    await expect(track1Row.locator("img")).toBeVisible();
    await track1Row.locator('input[type="checkbox"]').check();
    await dialog.getByRole("button", { name: "添加所选（1）", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(files.locator("li", { hasText: "歌曲一" })).toBeVisible();

    items = await roomFiles(token, code);
    const uiTrack1 = items.find((f) => f.name === "歌曲一");
    expect(uiTrack1).toMatchObject({
      category: "listen", mediaType: "audio", duration: 210, direct: false,
      source: "storage", storageType: "fnos", storageId: storage.id,
      remotePath: "mtrack/track-1", artist: "艺人甲 / 艺人乙", album: "专辑一",
    });
    expect(uiTrack1.cover).toBe(`/api/v1/rooms/${code}/files/${uiTrack1.id}/cover`);
    expect(uiTrack1.url).toMatch(new RegExp(`^/api/v1/rooms/${code}/files/${uiTrack1.id}/stream`));

    // Music search and multi-select add.
    await files.getByRole("button", { name: "添加", exact: true }).click();
    dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "云存储", exact: true }).click();
    picker = dialog.locator("[data-stf-cloud-picker]");
    const musicSearch = picker.locator("[data-stf-cloud-search-input]");
    await musicSearch.fill("歌曲");
    await musicSearch.press("Enter");
    const track4Row = picker.locator('[data-stf-cloud-row="mtrack/track-4"]');
    const track5Row = picker.locator('[data-stf-cloud-row="mtrack/track-5"]');
    await expect(track4Row).toContainText("歌曲四");
    await expect(track4Row).toContainText("艺人丙 · 专辑二");
    await expect(track5Row).toContainText("歌曲五");
    await expect(picker.locator('[data-stf-cloud-row^="mroot/"]')).toHaveCount(0);
    await track4Row.locator('input[type="checkbox"]').check();
    await track5Row.locator('input[type="checkbox"]').check();
    await expect(picker.getByText("已选 2 / 200 项")).toBeVisible();
    await dialog.getByRole("button", { name: "添加所选（2）", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    items = await roomFiles(token, code);
    const uiTrack4 = items.find((f) => f.name === "歌曲四");
    const uiTrack5 = items.find((f) => f.name === "歌曲五");
    expect(uiTrack4).toMatchObject({
      artist: "艺人丙", album: "专辑二", duration: 1, direct: false,
      category: "listen", storageType: "fnos",
      cover: `/api/v1/rooms/${code}/files/${uiTrack4.id}/cover`,
    });
    expect(uiTrack5).toMatchObject({
      artist: "艺人甲", album: "专辑一", duration: 180, direct: false,
      category: "listen", storageType: "fnos",
      cover: `/api/v1/rooms/${code}/files/${uiTrack5.id}/cover`,
    });

    // Import the virtual album directory: deduplicated 4 tracks in a folder.
    await files.getByRole("button", { name: "添加", exact: true }).click();
    dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "云存储", exact: true }).click();
    picker = dialog.locator("[data-stf-cloud-picker]");
    const albumsImportRow = picker.locator('[data-stf-cloud-row="mroot/albums"]');
    await expect(albumsImportRow).toBeVisible();
    await albumsImportRow.getByRole("button", { name: "导入文件夹" }).click();
    const musicPreview = picker.locator("[data-stf-cloud-folder-preview]");
    await expect(musicPreview).toBeVisible();
    await expect(musicPreview).toContainText("将导入文件夹「专辑」中的 4 个媒体文件到新文件夹");
    await dialog.getByRole("button", { name: "导入文件夹（4 项）", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    items = await roomFiles(token, code);
    const musicFolder = items.find((f) => f.kind === "folder" && f.name === "专辑");
    expect(musicFolder).toMatchObject({ category: "listen", parentId: null });
    const musicFolderChildren = items.filter((f) => f.parentId === musicFolder.id);
    expect(musicFolderChildren).toHaveLength(4);
    expect(musicFolderChildren.map((f: any) => f.remotePath).sort()).toEqual([
      "mtrack/track-1", "mtrack/track-2", "mtrack/track-3", "mtrack/track-5",
    ]);
    for (const child of musicFolderChildren) {
      expect(child).toMatchObject({
        category: "listen", mediaType: "audio", direct: false,
        source: "storage", storageType: "fnos",
      });
      expect(child.cover).toBe(`/api/v1/rooms/${code}/files/${child.id}/cover`);
    }

    // No listen capacity indicator or remaining count is shown.
    await files.getByRole("button", { name: "添加", exact: true }).click();
    dialog = page.getByRole("dialog");
    await expect(dialog.locator("[data-stf-listen-capacity]")).toHaveCount(0);
    await expect(dialog.locator("[data-stf-listen-truncated]")).toHaveCount(0);
    await expect(files.locator("[data-stf-listen-remaining]")).toHaveCount(0);
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // Add the real WAV-backed track through search and play it in 一起听.
    await files.getByRole("button", { name: "添加", exact: true }).click();
    dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "云存储", exact: true }).click();
    picker = dialog.locator("[data-stf-cloud-picker]");
    await picker.getByRole("button", { name: "直连播放", exact: true }).click();
    await expect(picker.getByRole("button", { name: "直连播放", exact: true })).toHaveAttribute("aria-pressed", "true");
    const longSearchInput = picker.locator("[data-stf-cloud-search-input]");
    await longSearchInput.fill("长歌");
    await longSearchInput.press("Enter");
    const track3Row = picker.locator('[data-stf-cloud-row="mtrack/track-3"]');
    await expect(track3Row).toContainText("A / B · 专辑二");
    await expect(track3Row.locator("img")).toBeVisible();
    await track3Row.locator('input[type="checkbox"]').check();
    await dialog.getByRole("button", { name: "添加所选（1）", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    items = await roomFiles(token, code);
    const uiTrack3 = items.find((f) => f.remotePath === "mtrack/track-3" && f.parentId === null);
    expect(uiTrack3).toMatchObject({
      category: "listen", mediaType: "audio", direct: true,
      artist: "A / B", album: "专辑二", duration: 300.5, storageType: "fnos",
    });
    expect(Array.from(uiTrack3.name as string)).toHaveLength(80);
    // direct=true music falls back to the server proxy stream (no redirect).
    const directMusicFallback = await apiBinary(`/rooms/${code}/files/${uiTrack3.id}/stream`, {
      token,
      redirect: "manual",
      headers: { Range: "bytes=0-3" },
    });
    expect(directMusicFallback.status).toBe(206);
    expect(directMusicFallback.headers.get("location")).toBeNull();
    expect(directMusicFallback.headers.get("content-type")).toBe("audio/wav");
    expect(directMusicFallback.body.equals(TONE_WAV.subarray(0, 4))).toBe(true);

    const streamRequests: string[] = [];
    const onRequest = (req: import("@playwright/test").Request) => {
      const url = req.url();
      if (url.includes(`/api/v1/rooms/${code}/files/`) && url.includes("/stream")) {
        streamRequests.push(url);
      }
    };
    page.on("request", onRequest);
    const longItem = files.locator("li").filter({ hasText: "长歌" }).first();
    await expect(longItem).toBeVisible();
    await longItem.getByRole("button", { name: "一起听", exact: true }).click();
    await expect(page.locator("[data-stf-listen-title]")).toContainText("长歌");
    await expect(page.locator("[data-stf-listen-controls]")).toContainText("A / B");
    await expect(page.locator("[data-stf-listen-controls]")).toContainText("专辑二");
    await expect(page.locator('img[src*="/cover?"]').first()).toBeVisible();
    await expect(page.locator('[data-stf-lyrics] [data-stf-lyrics-demo="true"]')).toBeVisible();
    await expect.poll(() =>
      streamRequests.some((url) => url.includes(`/files/${uiTrack3.id}/stream`)),
    ).toBe(true);
    expect(streamRequests.some((url) => url.includes("hls=1") || url.includes("transcode=1"))).toBe(false);
    page.off("request", onRequest);

    // All fnOS entries stay proxied and no upstream write endpoint was called.
    assertNoWriteRequests(mock);
    expect(mock.missingAuthxCount).toBe(0);
    expect(mock.invalidAuthxFormatCount).toBe(0);
  } finally {
    await mock.close();
  }
});

// ---------------------------------------------------------------------------
// UI-05: proxy/direct switching keeps selection and applies to batch and
// folder-import submissions; switching back to proxy reverts direct flags.
// ---------------------------------------------------------------------------

test("fnOS picker proxy/direct switching keeps selection and applies to batch and folder imports", async ({
  browser,
}) => {
  const mock = new MockFnos();
  await mock.start();
  try {
    const alice = await newUserWithContext(browser, "fnosmode");
    const page = alice.page;
    const token = await pageToken(page);
    const storage = await createFnosStorage(token, mock.url);
    const code = await createPublicRoom(page, uniqueName("FnosMode"));
    const files = await openManageFiles(page);
    await selectFilesCategory(page, "一起看");

    await files.getByRole("button", { name: "添加", exact: true }).click();
    let dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "云存储", exact: true }).click();
    let picker = dialog.locator("[data-stf-cloud-picker]");
    const proxyBtn = picker.getByRole("button", { name: "代理播放", exact: true });
    const directBtn = picker.getByRole("button", { name: "直连播放", exact: true });
    await expect(proxyBtn).toHaveAttribute("aria-pressed", "true");
    await expect(directBtn).toHaveAttribute("aria-pressed", "false");

    await picker.locator('[data-stf-cloud-row="vlib/lib-movies"]').getByRole("button", { name: /电影库/ }).click();
    await expect(picker.locator('[data-stf-cloud-row="vplay/movie1"]')).toBeVisible();
    await picker.locator('[data-stf-cloud-row="vplay/movie1"] input[type="checkbox"]').check();
    await picker.locator('[data-stf-cloud-row="vplay/video1"] input[type="checkbox"]').check();
    await expect(picker.getByText("已选 2 / 200 项")).toBeVisible();

    // Toggling direct <-> proxy keeps the current selection and count.
    await directBtn.click();
    await expect(directBtn).toHaveAttribute("aria-pressed", "true");
    await expect(picker.getByText("已选 2 / 200 项")).toBeVisible();
    await proxyBtn.click();
    await expect(proxyBtn).toHaveAttribute("aria-pressed", "true");
    await expect(picker.getByText("已选 2 / 200 项")).toBeVisible();
    await directBtn.click();
    await expect(directBtn).toHaveAttribute("aria-pressed", "true");
    await expect(picker.getByText("已选 2 / 200 项")).toBeVisible();
    await dialog.getByRole("button", { name: "添加所选（2）", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    let items = await roomFiles(token, code);
    const batchMovie = items.find((f) => f.name === "示例电影");
    const batchVideo = items.find((f) => f.name === "示例视频");
    expect(batchMovie).toMatchObject({ direct: true, remotePath: "vplay/movie1" });
    expect(batchVideo).toMatchObject({ direct: true, remotePath: "vplay/video1" });

    // Folder import in direct mode marks all imported entries direct=true.
    await files.getByRole("button", { name: "添加", exact: true }).click();
    dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "云存储", exact: true }).click();
    picker = dialog.locator("[data-stf-cloud-picker]");
    await picker.getByRole("button", { name: "直连播放", exact: true }).click();
    await picker.locator('[data-stf-cloud-row="vlib/lib-movies"]').getByRole("button", { name: /电影库/ }).click();
    const seriesRow = picker.locator('[data-stf-cloud-row="vdir/lib-movies/series-1"]');
    await expect(seriesRow).toBeVisible();
    await seriesRow.getByRole("button", { name: "导入文件夹" }).click();
    await expect(picker.locator("[data-stf-cloud-folder-preview]")).toContainText(
      "将导入文件夹「示例剧」中的 5 个媒体文件到新文件夹",
    );
    await dialog.getByRole("button", { name: "导入文件夹（5 项）", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    items = await roomFiles(token, code);
    const folder = items.find((f) => f.kind === "folder" && f.name === "示例剧");
    const children = items.filter((f) => f.parentId === folder.id);
    expect(children).toHaveLength(5);
    for (const child of children) {
      expect(child.direct).toBe(true);
    }

    // Switching back from direct to proxy applies to a subsequent single add.
    const beforeIds = new Set(items.map((f) => f.id));
    await files.getByRole("button", { name: "添加", exact: true }).click();
    dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "云存储", exact: true }).click();
    picker = dialog.locator("[data-stf-cloud-picker]");
    await picker.getByRole("button", { name: "直连播放", exact: true }).click();
    await picker.getByRole("button", { name: "代理播放", exact: true }).click();
    await expect(picker.getByRole("button", { name: "代理播放", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await picker.locator('[data-stf-cloud-row="vlib/lib-movies"]').getByRole("button", { name: /电影库/ }).click();
    await picker.locator('[data-stf-cloud-row="vplay/video1"] input[type="checkbox"]').check();
    await dialog.getByRole("button", { name: "添加所选（1）", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    items = await roomFiles(token, code);
    const added = items.filter((f) => !beforeIds.has(f.id));
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({
      name: "示例视频", remotePath: "vplay/video1", direct: false,
      storageId: storage.id, storageType: "fnos",
    });
  } finally {
    await mock.close();
  }
});

// ---------------------------------------------------------------------------
// W-11 / RG-05: fnOS video auto-next uses same-origin room stream URLs in
// natural episode order, and the activity protocol does not accept storageType
// "fnos".
// ---------------------------------------------------------------------------

class TestRoomSocket {
  readonly frames: any[] = [];
  lastWatch: any = null;
  private readonly waiters = new Map<string, (frame: any) => void>();
  private seq = 0;
  private autoReadyTimer: ReturnType<typeof setInterval> | null = null;
  private readonly readyKeys = new Set<string>();

  private constructor(
    private readonly token: string,
    private readonly ws: WebSocket,
  ) {
    ws.onmessage = (event) => {
      let frame: any;
      try {
        frame = JSON.parse(String(event.data));
      } catch {
        return;
      }
      this.frames.push(frame);
      if (frame.type === "room.snapshot") {
        if (frame.payload?.stage?.kind) this.lastWatch = frame.payload.stage;
      }
      if (frame.type === "activity.state" && frame.payload?.channel === "stage") {
        this.lastWatch = frame.payload;
      }
      if (frame.type === "ack" && frame.ackId) {
        const waiter = this.waiters.get(frame.ackId);
        if (waiter) {
          this.waiters.delete(frame.ackId);
          waiter(frame);
        }
      }
    };
  }

  static async connect(code: string, token: string): Promise<TestRoomSocket> {
    const url = new URL(BASE_URL);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = "/api/v1/ws";
    url.search = new URLSearchParams({ room: code, token }).toString();
    const ws = new WebSocket(url.toString());
    await new Promise<void>((resolveOpen, rejectOpen) => {
      const timer = setTimeout(() => rejectOpen(new Error("ws connect timeout")), 10_000);
      ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolveOpen();
      }, { once: true });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        rejectOpen(new Error("ws connect error"));
      }, { once: true });
    });
    const sock = new TestRoomSocket(token, ws);
    await sock.waitForFrame((f) => f.type === "room.snapshot", 10_000);
    sock.autoReadyTimer = setInterval(() => {
      const state = sock.lastWatch?.state;
      if (!state || state.playback?.status !== "playing") return;
      const key = `${sock.lastWatch.updatedAt}:${sock.lastWatch.updatedAt}`;
      if (sock.readyKeys.has(key)) return;
      sock.readyKeys.add(key);
      void sock.sendAction("stage", "media.ready", {});
    }, 40);
    return sock;
  }

  private sendRaw(type: string, payload: unknown, ackId?: string): void {
    if (this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ v: 1, type, ts: Date.now(), ...(ackId ? { ackId } : {}), payload }));
  }

  sendAction(channel: string, action: string, data: Record<string, unknown> = {}): Promise<{ ok: boolean; code?: string; message?: string }> {
    const ackId = `t${Date.now().toString(36)}-${++this.seq}`;
    return new Promise((resolveAck, rejectAck) => {
      const timer = setTimeout(() => {
        if (this.waiters.delete(ackId)) rejectAck(new Error(`ack timeout: ${action}`));
      }, 10_000);
      this.waiters.set(ackId, (frame) => {
        clearTimeout(timer);
        const p = frame.payload ?? {};
        resolveAck({ ok: Boolean(p.ok), code: p.code, message: p.message });
      });
      this.sendRaw("activity.action", { channel, action, data, clientId: ackId }, ackId);
    });
  }

  async waitForFrame(predicate: (frame: any) => boolean, timeout = 10_000): Promise<any> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const found = this.frames.find(predicate);
      if (found) return found;
      await sleep(20);
    }
    throw new Error("timed out waiting for ws frame");
  }

  async waitForWatchState(
    predicate: (state: any, envelope: any) => boolean,
    opts: { timeout?: number; from?: number } = {},
  ): Promise<{ state: any; envelope: any }> {
    const from = opts.from ?? 0;
    const deadline = Date.now() + (opts.timeout ?? 15_000);
    while (Date.now() < deadline) {
      for (let i = from; i < this.frames.length; i++) {
        const frame = this.frames[i];
        if (frame.type !== "activity.state" || frame.payload?.channel !== "stage") continue;
        const state = frame.payload.state;
        if (predicate(state, frame.payload)) return { state, envelope: frame.payload };
      }
      await sleep(20);
    }
    throw new Error("timed out waiting for watch activity.state");
  }

  async markPlayable(): Promise<void> {
    const deadline = Date.now() + 6_000;
    while (Date.now() < deadline) {
      const state = this.lastWatch?.state;
      const anchor = state?.playback?.anchor;
      if (state?.playback?.status === "playing" && anchor && anchor.serverTime <= Date.now()) return;
      await sleep(40);
    }
    throw new Error(`watch playback did not become playable: ${JSON.stringify(this.lastWatch)}`);
  }

  currentWatchState(): any {
    return this.lastWatch?.state ?? null;
  }

  close(): void {
    if (this.autoReadyTimer) clearInterval(this.autoReadyTimer);
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

test("fnOS watch auto-next follows natural order and keeps activity protocol unchanged", async ({
  browser,
}) => {
  const mock = new MockFnos();
  await mock.start();
  try {
    const alice = await newUserWithContext(browser, "fnosnext");
    const token = await pageToken(alice.page);
    const storage = await createFnosStorage(token, mock.url);
    const code = await createRoomApi(token);
    const ep1 = (
      await addStorageItem(token, code, {
        name: "示例剧 第1集", mediaType: "vod", duration: 2700,
        storageId: storage.id, remotePath: "vplay/ep-1",
      })
    ).data;
    const ep2 = (
      await addStorageItem(token, code, {
        name: "示例剧 第2集", mediaType: "vod", duration: 2600,
        storageId: storage.id, remotePath: "vplay/ep-2",
      })
    ).data;
    const ep10 = (
      await addStorageItem(token, code, {
        name: "示例剧 第10集", mediaType: "vod", duration: 2500,
        storageId: storage.id, remotePath: "vplay/ep-10",
      })
    ).data;

    const sock = await TestRoomSocket.connect(code, token);
    try {
      const setActivity = await sock.sendAction("stage", "set", { kind: "watch" });
      expect(setActivity.ok).toBe(true);

      // RG-05: activity protocol still accepts only emby/jellyfin storageType.
      const rejected = await sock.sendAction("stage", "source.set", {
        url: ep1.url,
        kind: "vod",
        title: ep1.name,
        duration: ep1.duration,
        direct: false,
        fileId: ep1.id,
        storageType: "fnos",
      });
      expect(rejected.ok).toBe(false);
      expect(rejected.code).toBe("invalid_storage_type");

      const started = await sock.sendAction("stage", "source.set", {
        url: ep1.url,
        kind: "vod",
        title: ep1.name,
        duration: ep1.duration,
        direct: false,
        fileId: ep1.id,
      });
      expect(started.ok).toBe(true);
      const first = await sock.waitForWatchState(
        (state) => state?.source?.fileId === ep1.id && state?.playback?.status === "playing",
      );
      expect(first.state.source).toMatchObject({
        title: "示例剧 第1集",
        fileId: ep1.id,
        url: ep1.url,
      });
      expect(Boolean(first.state.source.direct)).toBe(false);
      expect(first.state.source.storageType ?? "").toBe("");
      expect(first.state.source.url).toMatch(new RegExp(`^/api/v1/rooms/${code}/files/${ep1.id}/stream`));
      await sock.markPlayable();

      const endedFirst = await sock.sendAction("stage", "ended", {});
      expect(endedFirst.ok).toBe(true);
      const second = await sock.waitForWatchState(
        (state) => state?.source?.fileId === ep2.id,
        { timeout: 10_000 },
      );
      expect(second.state.source).toMatchObject({
        title: "示例剧 第2集",
        fileId: ep2.id,
        autoNext: true,
      });
      expect(Boolean(second.state.source.direct)).toBe(false);
      expect(second.state.source.url).toBe(ep2.url);
      expect(second.state.source.url).not.toContain("hls=1");
      expect(second.state.playback.status).toBe("playing");
      await sock.markPlayable();

      const endedSecond = await sock.sendAction("stage", "ended", {});
      expect(endedSecond.ok).toBe(true);
      const third = await sock.waitForWatchState(
        (state) => state?.source?.fileId === ep10.id,
        { timeout: 10_000 },
      );
      expect(third.state.source).toMatchObject({
        title: "示例剧 第10集",
        fileId: ep10.id,
        autoNext: true,
      });
      expect(Boolean(third.state.source.direct)).toBe(false);
      expect(third.state.source.url).toBe(ep10.url);
      await sock.markPlayable();

      const endedLast = await sock.sendAction("stage", "ended", {});
      expect(endedLast.ok).toBe(true);
      const finished = await sock.waitForWatchState(
        (state) => state?.source?.fileId === ep10.id && state?.playback?.status === "idle",
        { timeout: 10_000 },
      );
      expect(finished.state.source.title).toBe("示例剧 第10集");
    } finally {
      sock.close();
    }

    // Auto-next/activity playback did not call upstream write endpoints.
    assertNoWriteRequests(mock);
    expect(mock.missingAuthxCount).toBe(0);
  } finally {
    await mock.close();
  }
});
