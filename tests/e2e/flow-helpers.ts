import { expect, type Browser, type Page, type Route } from "@playwright/test";

import {
  newUserWithContext,
  trackRoom,
  uniqueName,
} from "./helpers";

export const BASE_URL = process.env.STF_E2E_BASE_URL ?? "http://localhost:5173";

export function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

export async function apiJson<T = any>(
  path: string,
  opts: { method?: string; token?: string; body?: unknown } = {},
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${BASE_URL}/api/v1${path}`, {
    method: opts.method ?? "GET",
    headers: {
      Accept: "application/json",
      ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let data: any = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { status: res.status, data: data as T };
}

export async function pageToken(page: Page): Promise<string> {
  const token = await page.evaluate(() => localStorage.getItem("stf_auth_token"));
  expect(token).toBeTruthy();
  return token as string;
}

export async function fulfillJson(route: Route, status: number, body: unknown): Promise<void> {
  await route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

export async function routePath(
  page: Page,
  pathname: string,
  handler: (url: URL, route: Route) => Promise<void> | void,
): Promise<void> {
  await page.route((url) => url.pathname === pathname, async (route) => {
    const url = new URL(route.request().url());
    await handler(url, route);
  });
}

/** Register a fresh user, create a public room through the API and open it. */
export async function setupRoom(
  browser: Browser,
  prefix: string,
): Promise<{ page: Page; code: string; token: string; username: string }> {
  const user = await newUserWithContext(browser, prefix);
  const initialToken = await pageToken(user.page);
  const created = await apiJson("/rooms", {
    method: "POST",
    token: initialToken,
    body: { name: uniqueName(prefix), visibility: "public" },
  });
  expect(created.status, JSON.stringify(created.data)).toBe(201);
  const code = created.data.room.code as string;
  trackRoom(code);
  await user.page.goto(`/rooms/${code}`);
  await expect(user.page.getByRole("tab", { name: "管理" })).toBeVisible();
  const token = await pageToken(user.page);
  return { page: user.page, code, token, username: user.username };
}

export async function openManageFiles(page: Page) {
  await page.getByRole("tab", { name: "管理" }).click();
  const files = page.locator("[data-stf-files-section]");
  await expect(files).toBeVisible();
  return files;
}

export async function selectFilesCategory(page: Page, name: "一起看" | "一起听") {
  const files = page.locator("[data-stf-files-section]");
  await files
    .locator("[data-stf-files-category] button")
    .filter({ hasText: name })
    .click();
  return files;
}

export async function openAddDialog(page: Page) {
  const files = page.locator("[data-stf-files-section]");
  await files.getByRole("button", { name: "添加", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

export async function openFolderDialog(page: Page) {
  const files = page.locator("[data-stf-files-section]");
  await files
    .locator("[data-stf-files-path]")
    .getByRole("button", { name: "新建文件夹", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

export function folderRow(files: ReturnType<Page["locator"]>, name: string) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return files
    .locator("li")
    .filter({ hasText: new RegExp(`^\\s*${escaped}\\s*文件夹`) })
    .first();
}

/** First-line labels of the visible file-tree rows in order. */
export async function fileRowNames(page: Page): Promise<string[]> {
  return page.locator("[data-stf-files-list] li").evaluateAll((els) =>
    els.map((el) => {
      const lines = (el as HTMLElement).innerText
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      return lines[0] ?? "";
    }),
  );
}

export async function roomFiles(token: string, code: string): Promise<any[]> {
  const res = await apiJson(`/rooms/${code}/files`, { token });
  expect(res.status).toBe(200);
  return res.data.items as any[];
}

export async function createItemApi(
  token: string,
  code: string,
  body: Record<string, unknown>,
): Promise<any> {
  const res = await apiJson(`/rooms/${code}/files/items`, {
    method: "POST",
    token,
    body,
  });
  expect(res.status, JSON.stringify(res.data)).toBe(201);
  return res.data;
}

export async function createFolderApi(
  token: string,
  code: string,
  name: string,
  opts: { parentId?: string | null; category?: "watch" | "listen" } = {},
): Promise<any> {
  const res = await apiJson(`/rooms/${code}/files/folders`, {
    method: "POST",
    token,
    body: {
      name,
      parentId: opts.parentId ?? null,
      category: opts.category ?? "watch",
    },
  });
  expect(res.status, JSON.stringify(res.data)).toBe(201);
  return res.data;
}

export async function uploadWatchFile(
  page: Page,
  name: string,
  filePath: string,
): Promise<void> {
  const dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "上传视频", exact: true }).click();
  await dialog.locator("#file-add-name").fill(name);
  await dialog.locator('input[type="file"]').setInputFiles(filePath);
  await dialog.getByRole("button", { name: "上传并添加", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 20_000 });
}

// ---------------------------------------------------------------------------
// In-memory room file backend (browser-level route mock)
// ---------------------------------------------------------------------------

export interface MockRoomFile {
  id: string;
  roomId: string;
  parentId: string | null;
  kind: "folder" | "item";
  name: string;
  category: "watch" | "listen";
  mediaType: string;
  url: string;
  duration: number;
  direct: boolean;
  source: string;
  createdAt: string;
  [extra: string]: unknown;
}

export interface MockErrorOverride {
  status: number;
  message: string;
  code?: string;
}

export interface MockRoomState {
  files: MockRoomFile[];
  folderRequests: any[];
  itemAttempts: Array<{ body: any; status: number; message?: string }>;
  createdItems: MockRoomFile[];
  folderCounter: number;
  itemCounter: number;
}

export interface MockRoomOptions {
  initialFiles?: MockRoomFile[];
  onFolder?: (
    body: any,
    attempt: number,
    state: MockRoomState,
  ) => MockErrorOverride | void | Promise<MockErrorOverride | void>;
  onItem?: (
    body: any,
    attempt: number,
    state: MockRoomState,
  ) => MockErrorOverride | void | Promise<MockErrorOverride | void>;
}

export function mockItem(
  id: string,
  name: string,
  overrides: Partial<MockRoomFile> = {},
): MockRoomFile {
  return {
    id,
    roomId: "mock-room",
    parentId: null,
    kind: "item",
    name,
    category: "watch",
    mediaType: "vod",
    url: "https://example.com/mock.mp4",
    duration: 10,
    direct: false,
    source: "url",
    createdAt: "2026-12-25T00:00:00.000Z",
    ...overrides,
  };
}

export function mockFolder(
  id: string,
  name: string,
  overrides: Partial<MockRoomFile> = {},
): MockRoomFile {
  return {
    id,
    roomId: "mock-room",
    parentId: null,
    kind: "folder",
    name,
    category: "watch",
    mediaType: "",
    url: "",
    duration: 0,
    direct: false,
    source: "url",
    createdAt: "2026-12-25T00:00:00.000Z",
    ...overrides,
  };
}

/**
 * Intercept GET /files and POST /files/{folders,items} for a room, backed by an
 * in-memory list so tests can seed large directories and simulate failures.
 */
export async function installMockRoomFiles(
  page: Page,
  code: string,
  opts: MockRoomOptions = {},
): Promise<{ state: MockRoomState }> {
  const filePath = `/api/v1/rooms/${code}/files`;
  const folderPath = `${filePath}/folders`;
  const itemPath = `${filePath}/items`;
  const state: MockRoomState = {
    files: (opts.initialFiles ?? []).map((file) => ({ ...file })),
    folderRequests: [],
    itemAttempts: [],
    createdItems: [],
    folderCounter: 0,
    itemCounter: 0,
  };

  await page.route(
    (url) => url.pathname === filePath || url.pathname === folderPath || url.pathname === itemPath,
    async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const method = request.method();
      if (url.pathname === filePath && method === "GET") {
        await fulfillJson(route, 200, { items: state.files });
        return;
      }
      if (url.pathname === folderPath && method === "POST") {
        const body = request.postDataJSON() as any;
        state.folderRequests.push(body);
        const attempt = state.folderRequests.length;
        const override = await opts.onFolder?.(body, attempt, state);
        if (override) {
          await fulfillJson(route, override.status, {
            error: { code: override.code ?? "internal_error", message: override.message },
          });
          return;
        }
        state.folderCounter += 1;
        const created: MockRoomFile = {
          id: `mock-folder-${state.folderCounter}`,
          roomId: "mock-room",
          parentId: body.parentId ?? null,
          kind: "folder",
          name: body.name,
          category: body.category ?? "watch",
          mediaType: "",
          url: "",
          duration: 0,
          direct: false,
          source: "url",
          createdAt: new Date().toISOString(),
        };
        state.files.push(created);
        await fulfillJson(route, 201, created);
        return;
      }
      if (url.pathname === itemPath && method === "POST") {
        const body = request.postDataJSON() as any;
        state.itemAttempts.push({ body, status: 0 });
        const attempt = state.itemAttempts.length;
        const override = await opts.onItem?.(body, attempt, state);
        if (override) {
          const entry = state.itemAttempts[attempt - 1];
          entry.status = override.status;
          entry.message = override.message;
          await fulfillJson(route, override.status, {
            error: { code: override.code ?? "internal_error", message: override.message },
          });
          return;
        }
        state.itemCounter += 1;
        const mediaType = String(body.mediaType ?? "vod");
        const created: MockRoomFile = {
          id: `mock-item-${state.itemCounter}`,
          roomId: "mock-room",
          parentId: body.parentId ?? null,
          kind: "item",
          name: body.name,
          category: mediaType === "audio" || mediaType === "lyric" ? "listen" : "watch",
          mediaType,
          url: body.url ?? "",
          duration: typeof body.duration === "number" ? body.duration : 0,
          direct: Boolean(body.direct),
          source: body.source ?? "url",
          createdAt: new Date().toISOString(),
          ...{
            bvid: body.bvid ?? null,
            cid: body.cid ?? null,
            neteaseId: body.neteaseId ?? null,
            qqMid: body.qqMid ?? null,
            artist: body.artist ?? null,
            album: body.album ?? null,
            cover: body.cover ?? null,
            storageId: body.storageId ?? null,
            remotePath: body.remotePath ?? null,
            hongguoDramaId: body.hongguoDramaId ?? null,
            hongguoEpisodeId: body.hongguoEpisodeId ?? null,
            liveRoomId: body.liveRoomId ?? null,
          },
        };
        state.createdItems.push(created);
        state.files.push(created);
        state.itemAttempts[attempt - 1].status = 201;
        await fulfillJson(route, 201, created);
        return;
      }
      await route.continue();
    },
  );
  return { state };
}

// ---------------------------------------------------------------------------
// Local mock for source search/resolve endpoints
// ---------------------------------------------------------------------------

export interface BilibiliSearchMockItem {
  kind: "video" | "bangumi" | "live";
  title: string;
  cover?: string;
  author?: string;
  bvid?: string;
  seasonId?: number;
  liveRoomId?: number;
  duration?: number;
}

export interface BilibiliMockOptions {
  searchItems: BilibiliSearchMockItem[];
  resolve?: (input: string) => any;
}

export async function mockBilibiliApis(
  page: Page,
  opts: BilibiliMockOptions,
): Promise<{ searchRequests: URL[]; resolveRequests: URL[] }> {
  const searchRequests: URL[] = [];
  const resolveRequests: URL[] = [];
  await page.route(
    (url) => url.pathname === "/api/v1/bilibili/search" || url.pathname === "/api/v1/bilibili/resolve",
    async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/v1/bilibili/search") {
        searchRequests.push(url);
        await fulfillJson(route, 200, {
          items: opts.searchItems,
          page: 1,
          hasMore: false,
        });
        return;
      }
      resolveRequests.push(url);
      const input = url.searchParams.get("input") ?? "";
      const body = opts.resolve?.(input) ?? {
        kind: "video",
        bvid: input,
        title: `解析视频 ${input}`,
        owner: "mock-owner",
        cover: "",
        duration: 12,
        pages: [{ cid: 9001, page: 1, title: "P1", duration: 12 }],
      };
      await fulfillJson(route, 200, body);
    },
  );
  return { searchRequests, resolveRequests };
}

export function biliVideoSearchItem(
  index: number,
): BilibiliSearchMockItem & { bvid: string } {
  const suffix = String(index).padStart(2, "0");
  return {
    kind: "video",
    title: `B站视频 ${index}`,
    cover: "",
    author: "UP主",
    bvid: `BV1aa411c7${suffix}`,
    duration: 10 + index,
  };
}

export function biliResolveResponse(bvid: string, title = `解析 ${bvid}`) {
  return {
    kind: "video",
    bvid,
    title,
    owner: "UP主",
    cover: "",
    duration: 15,
    pages: [{ cid: 1100 + bvid.charCodeAt(11), page: 1, title: title, duration: 15 }],
  };
}

export function neteaseSong(id: number, name = `歌曲${id}`, artists = `歌手${id}`) {
  return {
    id,
    name,
    artists,
    album: "测试专辑",
    cover: "",
    duration: 120 + id,
    fee: 0,
    vip: false,
    playable: true,
  };
}

export function qqSong(mid: string, name = `QQ歌曲${mid.slice(-2)}`, artists = `QQ歌手`) {
  return {
    mid,
    name,
    artists,
    album: "QQ专辑",
    cover: "",
    duration: 150,
    vip: false,
  };
}

export async function mockNeteaseSearch(
  page: Page,
  handler: (url: URL) => any | Promise<any>,
): Promise<void> {
  await page.route(
    (url) => url.pathname === "/api/v1/netease/search",
    async (route) => {
      const url = new URL(route.request().url());
      const result = await handler(url);
      if (result && typeof result === "object" && "__status" in result) {
        await fulfillJson(route, result.__status as number, result.body);
        return;
      }
      await fulfillJson(route, 200, result);
    },
  );
}

export async function mockQqApis(
  page: Page,
  opts: {
    search?: (url: URL) => any;
    resolve?: (url: URL) => any;
  },
): Promise<void> {
  await page.route(
    (url) => url.pathname === "/api/v1/qqmusic/search" || url.pathname === "/api/v1/qqmusic/resolve",
    async (route) => {
      const url = new URL(route.request().url());
      const handler = url.pathname.endsWith("/search") ? opts.search : opts.resolve;
      const result = handler?.(url);
      if (result && typeof result === "object" && "__status" in result) {
        await fulfillJson(route, result.__status as number, result.body);
        return;
      }
      await fulfillJson(route, 200, result ?? { items: [], page: 1, hasMore: false });
    },
  );
}

export interface HongguoMockDrama {
  id: string;
  title: string;
  totalEpisodes?: number;
}

export interface HongguoMockEpisode {
  id: string;
  number: number;
  title?: string | null;
  duration?: number;
  locked?: boolean;
}

export interface HongguoMockOptions {
  enabled?: boolean;
  dramas: HongguoMockDrama[];
  episodes: Record<string, { title?: string; episodes: HongguoMockEpisode[] }>;
  playStatus?: number;
}

export async function mockHongguoApis(
  page: Page,
  opts: HongguoMockOptions,
): Promise<{ playRequests: URL[] }> {
  const playRequests: URL[] = [];
  await page.route(
    (url) =>
      url.pathname === "/api/v1/hongguo/config" ||
      url.pathname === "/api/v1/hongguo/search" ||
      url.pathname === "/api/v1/hongguo/episodes" ||
      url.pathname === "/api/v1/hongguo/play",
    async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/v1/hongguo/config") {
        await fulfillJson(route, 200, { enabled: opts.enabled ?? true });
        return;
      }
      if (url.pathname === "/api/v1/hongguo/search") {
        await fulfillJson(route, 200, {
          items: opts.dramas.map((drama) => ({
            id: drama.id,
            title: drama.title,
            cover: null,
            description: null,
            tags: null,
            totalEpisodes: drama.totalEpisodes ?? 2,
          })),
          page: 1,
          hasMore: false,
        });
        return;
      }
      if (url.pathname === "/api/v1/hongguo/episodes") {
        const dramaId = url.searchParams.get("dramaId") ?? "";
        const entry = opts.episodes[dramaId];
        if (!entry) {
          await fulfillJson(route, 404, {
            error: { code: "hongguo_not_found", message: "短剧不存在" },
          });
          return;
        }
        await fulfillJson(route, 200, {
          dramaId,
          title: entry.title ?? opts.dramas.find((d) => d.id === dramaId)?.title ?? "",
          cover: null,
          description: null,
          episodes: entry.episodes.map((episode) => ({
            id: episode.id,
            number: episode.number,
            title: episode.title ?? null,
            duration: episode.duration ?? 90,
            cover: null,
            locked: Boolean(episode.locked),
          })),
        });
        return;
      }
      playRequests.push(url);
      const status = opts.playStatus ?? 503;
      await fulfillJson(route, status, {
        error: { code: "hongguo_unavailable", message: "红果测试播放失败" },
      });
    },
  );
  return { playRequests };
}

export interface MockStorageEntry {
  name: string;
  path: string;
  isDir: boolean;
  size?: number;
  mediaType?: string;
}

export interface MockStorageMockOptions {
  storageId?: string;
  storageName?: string;
  storageType?: string;
  entries: (
    path: string,
    category: "watch" | "listen",
  ) => MockStorageEntry[] | Promise<MockStorageEntry[]>;
  scan?: (
    path: string,
    category: "watch" | "listen",
  ) => MockStorageEntry[] | Promise<MockStorageEntry[]>;
  /** Mark the mocked folder scan result as truncated at the picker's cap. */
  scanTruncated?: boolean;
}

export async function mockCloudStorageApis(
  page: Page,
  opts: MockStorageMockOptions,
): Promise<{ entriesRequests: URL[]; scanRequests: URL[] }> {
  const storageId = opts.storageId ?? "mock-storage-1";
  const entriesRequests: URL[] = [];
  const scanRequests: URL[] = [];
  await page.route(
    (url) =>
      url.pathname === "/api/v1/auth/me/storages" ||
      url.pathname === `/api/v1/auth/me/storages/${storageId}/entries` ||
      url.pathname === `/api/v1/auth/me/storages/${storageId}/scan`,
    async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/v1/auth/me/storages") {
        await fulfillJson(route, 200, {
          items: [
            {
              id: storageId,
              name: opts.storageName ?? "Mock 存储",
              type: opts.storageType ?? "webdav",
              endpoint: "http://127.0.0.1:9/mock",
              bucket: "",
              rootPath: "",
              publicBaseUrl: "",
              status: "valid",
              statusMessage: "",
              referenceCount: 0,
              createdAt: "2026-12-25T00:00:00Z",
              updatedAt: "2026-12-25T00:00:00Z",
            },
          ],
        });
        return;
      }
      const category = (url.searchParams.get("category") as "watch" | "listen") ?? "watch";
      if (url.pathname.endsWith("/entries")) {
        entriesRequests.push(url);
        const path = url.searchParams.get("path") ?? "";
        const items = await opts.entries(path, category);
        await fulfillJson(route, 200, {
          path,
          breadcrumbs: path
            ? path.split("/").filter(Boolean).map((part) => ({
                name: part,
                path: part,
              }))
            : [],
          items: items.map((entry) => ({
            name: entry.name,
            path: entry.path,
            isDir: entry.isDir,
            size: entry.size ?? (entry.isDir ? 0 : 1024),
            mediaType: entry.mediaType,
          })),
        });
        return;
      }
      scanRequests.push(url);
      const path = url.searchParams.get("path") ?? "";
      const items = opts.scan ? await opts.scan(path, category) : await opts.entries(path, category);
      await fulfillJson(route, 200, {
        path,
        category,
        items: items.map((entry) => ({
          name: entry.name,
          path: entry.path,
          isDir: entry.isDir,
          size: entry.size ?? (entry.isDir ? 0 : 1024),
          mediaType: entry.mediaType,
        })),
        truncated: opts.scanTruncated ?? false,
      });
    },
  );
  return { entriesRequests, scanRequests };
}

// ---------------------------------------------------------------------------
// Minimal room WebSocket observer
// ---------------------------------------------------------------------------

interface StageFrame {
  type: string;
  payload?: any;
}

export class RoomSocket {
  readonly frames: StageFrame[] = [];
  lastStage: any = null;
  private readonly ws: WebSocket;
  private readonly readyTimer: ReturnType<typeof setInterval> | null = null;
  private readonly readyKeys = new Set<string>();

  private constructor(code: string, token: string, autoReady: boolean) {
    const url = new URL(BASE_URL);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = "/api/v1/ws";
    url.search = new URLSearchParams({ room: code, token }).toString();
    this.ws = new WebSocket(url.toString());
    this.ws.onmessage = (event) => {
      let frame: StageFrame;
      try {
        frame = JSON.parse(String(event.data)) as StageFrame;
      } catch {
        return;
      }
      this.frames.push(frame);
      if (frame.type === "room.snapshot" && frame.payload?.stage?.kind) {
        this.lastStage = frame.payload.stage;
      }
      if (frame.type === "activity.state" && frame.payload?.channel === "stage") {
        this.lastStage = frame.payload;
      }
    };
    if (autoReady) {
      this.readyTimer = setInterval(() => {
        const env = this.lastStage;
        const state = env?.state;
        if (!state || state.playback?.status !== "playing") return;
        const key = `${env.updatedAt}:${env.updatedAt}`;
        if (this.readyKeys.has(key)) return;
        this.readyKeys.add(key);
        this.sendRaw("activity.action", {
          channel: "stage",
          action: "media.ready",
          data: {},
          clientId: `ready-${key}`,
        });
      }, 50);
    }
  }

  static async connect(
    code: string,
    token: string,
    opts: { autoReady?: boolean } = {},
  ): Promise<RoomSocket> {
    const sock = new RoomSocket(code, token, opts.autoReady ?? false);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("ws connect timeout")), 10_000);
      sock.ws.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      sock.ws.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error("ws connect error"));
        },
        { once: true },
      );
    });
    await sock.waitForFrame((frame) => frame.type === "room.snapshot", 10_000);
    return sock;
  }

  private sendRaw(type: string, payload: unknown, ackId?: string) {
    if (this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(
      JSON.stringify({
        v: 1,
        type,
        ts: Date.now(),
        ...(ackId ? { ackId } : {}),
        payload,
      }),
    );
  }

  async waitForFrame(
    predicate: (frame: StageFrame) => boolean,
    timeout = 10_000,
  ): Promise<StageFrame> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const found = this.frames.find(predicate);
      if (found) return found;
      await sleep(25);
    }
    throw new Error("timed out waiting for ws frame");
  }

  waitForStageState(
    predicate: (state: any) => boolean,
    opts: { timeout?: number; from?: number } = {},
  ): Promise<any> {
    const from = opts.from ?? 0;
    const deadline = Date.now() + (opts.timeout ?? 15_000);
    return new Promise((resolve, reject) => {
      const check = () => {
        for (let i = from; i < this.frames.length; i++) {
          const frame = this.frames[i];
          if (frame.type !== "activity.state" || frame.payload?.channel !== "stage") continue;
          if (predicate(frame.payload.state)) {
            resolve(frame.payload.state);
            return true;
          }
        }
        if (Date.now() >= deadline) {
          reject(new Error("timed out waiting for stage activity.state"));
          return true;
        }
        return false;
      };
      if (check()) return;
      const timer = setInterval(() => {
        if (check()) clearInterval(timer);
      }, 25);
    });
  }

  get frameIndex(): number {
    return this.frames.length;
  }

  close() {
    if (this.readyTimer) clearInterval(this.readyTimer);
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}
