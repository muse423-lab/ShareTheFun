import { expect, test, type Page } from "@playwright/test";
import { resolve } from "node:path";

import {
  FIXTURES,
  PASSWORD,
  cleanupTestRooms,
  createPublicRoom,
  joinRoom,
  newUserWithContext,
  uniqueName,
} from "./helpers";

const BASE_URL = process.env.STF_E2E_BASE_URL ?? "http://localhost:5173";
const HONGGUO_TAB = "红果短剧";
const URL_GUARD_TEXT = "仅支持关键词搜索，不支持链接解析";
const SEARCH_TIMEOUT = 60_000;
const EPISODES_TIMEOUT = 60_000;
const PLAY_TIMEOUT = 60_000;

// The real website catalog can be slow (signed fetch inside a headless browser).
test.describe.configure({ timeout: 180_000 });

test.afterEach(async () => {
  await cleanupTestRooms();
});

// ---------------------------------------------------------------------------
// Test helpers (API + room WebSocket)
// ---------------------------------------------------------------------------

async function apiJson<T = any>(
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

async function pageToken(page: Page): Promise<string> {
  const token = await page.evaluate(() => localStorage.getItem("stf_auth_token"));
  expect(token).toBeTruthy();
  return token as string;
}

interface ApiDrama {
  id: string;
  title: string;
  cover?: string | null;
  description?: string | null;
  tags?: string[] | null;
  totalEpisodes?: number;
}

interface ApiEpisode {
  id: string;
  number: number;
  title?: string | null;
  duration: number;
  cover?: string | null;
  locked: boolean;
}

interface ApiEpisodes {
  dramaId: string;
  title: string;
  cover?: string | null;
  description?: string | null;
  episodes: ApiEpisode[];
}

interface ApiSearch {
  items: ApiDrama[];
  page: number;
  hasMore: boolean;
}

interface RealDramaFixture {
  keyword: string;
  search: ApiSearch;
  drama: ApiDrama;
  episodes: ApiEpisodes;
  playable: ApiEpisode[];
  locked: ApiEpisode[];
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

/** Mirror the frontend naming rule: "{title} 第N集", <=80 code points, fallback title. */
function expectedItemName(title: string, number: number): string {
  const suffix = ` 第${number}集`;
  const cleaned = (title || "").trim() || "红果短剧";
  const maxBase = Math.max(1, 80 - Array.from(suffix).length);
  return `${Array.from(cleaned).slice(0, maxBase).join("")}${suffix}`;
}

function canonicalPageUrl(dramaId: string, episodeId: string): string {
  return `https://www.hongguo.com/drama/${encodeURIComponent(dramaId)}?episode=${encodeURIComponent(episodeId)}`;
}

/** Mirror the folder name rule: trimmed drama title, ≤80 code points, fallback 红果短剧. */
function expectedFolderName(title: string | null | undefined): string {
  const trimmed = (title ?? "").trim();
  if (!trimmed) return "红果短剧";
  return Array.from(trimmed).slice(0, 80).join("");
}

/** The watch-tree row for a folder with the given name. */
function folderRow(files: any, name: string) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return files
    .locator("li")
    .filter({ hasText: new RegExp(`^\\s*${escaped}\\s*文件夹`) })
    .first();
}

async function findRealDramas(
  page: Page,
  opts: { keyword?: string; count: number },
): Promise<{
  keyword: string;
  dramas: Array<{ drama: ApiDrama; episodes: ApiEpisodes; playable: ApiEpisode[] }>;
}> {
  const token = await pageToken(page);
  const keywords = opts.keyword ? [opts.keyword] : ["重生", "总裁", "都市", "穿越"];
  const problems: string[] = [];
  for (const keyword of keywords) {
    let search: ApiSearch;
    try {
      search = await fetchHongguoSearchWithRetry(token, keyword, 1);
    } catch (err) {
      problems.push(err instanceof Error ? err.message : String(err));
      continue;
    }
    const results: Array<{ drama: ApiDrama; episodes: ApiEpisodes; playable: ApiEpisode[] }> = [];
    for (const drama of search.items.slice(0, 5)) {
      let episodes: ApiEpisodes;
      try {
        episodes = await fetchHongguoEpisodesWithRetry(token, drama.id);
      } catch (err) {
        problems.push(err instanceof Error ? err.message : String(err));
        continue;
      }
      const playable = episodes.episodes.filter((e) => !e.locked);
      if (playable.length === 0) continue;
      results.push({ drama, episodes, playable });
      if (results.length >= opts.count) return { keyword, dramas: results };
    }
  }
  throw new Error(
    `no ${opts.count} real Hongguo dramas with a playable episode: ${problems.join("; ")}`,
  );
}

async function fetchHongguoSearchWithRetry(
  token: string,
  keyword: string,
  pageNo = 1,
): Promise<ApiSearch> {
  let lastError = "";
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await apiJson<ApiSearch>(
        `/hongguo/search?q=${encodeURIComponent(keyword)}&page=${pageNo}`,
        { token },
      );
      if (res.status === 200 && Array.isArray(res.data?.items)) return res.data;
      lastError = `HTTP ${res.status} ${JSON.stringify(res.data).slice(0, 160)}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await sleep(1200 * attempt);
  }
  throw new Error(
    `real Hongguo search failed for ${keyword} page ${pageNo}: ${lastError}`,
  );
}

async function fetchHongguoEpisodesWithRetry(
  token: string,
  dramaId: string,
): Promise<ApiEpisodes> {
  let lastError = "";
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await apiJson<ApiEpisodes>(
        `/hongguo/episodes?dramaId=${encodeURIComponent(dramaId)}`,
        { token },
      );
      if (res.status === 200 && Array.isArray(res.data?.episodes)) return res.data;
      lastError = `HTTP ${res.status} ${JSON.stringify(res.data).slice(0, 160)}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await sleep(1200 * attempt);
  }
  throw new Error(`real Hongguo episodes failed for ${dramaId}: ${lastError}`);
}

/** Fetch a real search result page and warm the 2-minute server cache. */
async function findRealDrama(
  page: Page,
  opts: {
    keywords?: string[];
    needPlayable?: number;
    needLocked?: boolean;
    needMore?: boolean;
    maxDramas?: number;
  } = {},
): Promise<RealDramaFixture> {
  const token = await pageToken(page);
  const keywords = opts.keywords ?? ["重生", "总裁", "都市", "穿越"];
  const needPlayable = opts.needPlayable ?? 1;
  const maxDramas = opts.maxDramas ?? 4;
  const problems: string[] = [];
  for (const keyword of keywords) {
    let search: ApiSearch;
    try {
      search = await fetchHongguoSearchWithRetry(token, keyword, 1);
    } catch (err) {
      problems.push(err instanceof Error ? err.message : String(err));
      continue;
    }
    if (!search.items?.length) {
      problems.push(`${keyword}: no items`);
      continue;
    }
    if (opts.needMore && !search.hasMore) {
      problems.push(`${keyword}: hasMore=false`);
      continue;
    }
    for (const drama of search.items.slice(0, maxDramas)) {
      let episodes: ApiEpisodes;
      try {
        episodes = await fetchHongguoEpisodesWithRetry(token, drama.id);
      } catch (err) {
        problems.push(err instanceof Error ? err.message : String(err));
        continue;
      }
      const playable = episodes.episodes.filter((e) => !e.locked);
      const locked = episodes.episodes.filter((e) => e.locked);
      if (
        playable.length >= needPlayable &&
        (!opts.needLocked || locked.length > 0)
      ) {
        return { keyword, search, drama, episodes, playable, locked };
      }
    }
  }
  throw new Error(`no real Hongguo drama matched: ${problems.join("; ")}`);
}

async function prefetchRealSearch(
  page: Page,
  minItems: number,
): Promise<{ keyword: string; data: ApiSearch }> {
  const token = await pageToken(page);
  const problems: string[] = [];
  for (const keyword of ["重生", "总裁", "都市", "穿越"]) {
    try {
      const data = await fetchHongguoSearchWithRetry(token, keyword, 1);
      if (data.items.length >= minItems) return { keyword, data };
      problems.push(`${keyword}: ${data.items.length} items`);
    } catch (err) {
      problems.push(err instanceof Error ? err.message : String(err));
    }
  }
  throw new Error(`no real search with >=${minItems} items: ${problems.join("; ")}`);
}

function waitForSearchResponse(
  page: Page,
  keyword: string,
  pageNo = 1,
  timeout = SEARCH_TIMEOUT,
) {
  return page.waitForResponse(
    (res) => {
      try {
        const u = new URL(res.url());
        return (
          u.pathname === "/api/v1/hongguo/search" &&
          u.searchParams.get("q") === keyword &&
          u.searchParams.get("page") === String(pageNo)
        );
      } catch {
        return false;
      }
    },
    { timeout },
  );
}

function waitForEpisodesResponse(page: Page, dramaId: string, timeout = EPISODES_TIMEOUT) {
  return page.waitForResponse(
    (res) => {
      try {
        const u = new URL(res.url());
        return (
          u.pathname === "/api/v1/hongguo/episodes" &&
          u.searchParams.get("dramaId") === dramaId
        );
      } catch {
        return false;
      }
    },
    { timeout },
  );
}

async function searchInPanel(page: Page, panel: any, keyword: string): Promise<ApiSearch> {
  await panel.locator("#file-add-hongguo-query").fill(keyword);
  const respP = waitForSearchResponse(page, keyword, 1);
  await panel.getByRole("button", { name: "搜索", exact: true }).click();
  const resp = await respP;
  expect(resp.status()).toBe(200);
  return (await resp.json()) as ApiSearch;
}

function episodeRow(card: any, dramaId: string, episodeId: string) {
  return card.locator(`[data-stf-hongguo-episode="${dramaId}:${episodeId}"]`);
}

/**
 * Expand a result card and return the real episodes payload. Retries once via
 * the inline retry button if the real website call fails transiently.
 */
async function expandCardAndGetEpisodes(
  page: Page,
  panel: any,
  dramaId: string,
  opts: { assertLoadingText?: boolean } = {},
): Promise<{ card: any; data: ApiEpisodes }> {
  const card = panel.locator(`[data-stf-hongguo-drama="${dramaId}"]`);
  let lastStatus = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    const respP = waitForEpisodesResponse(page, dramaId);
    if (attempt === 0) {
      await card.getByRole("button", { name: /查看剧集/ }).click();
      if (opts.assertLoadingText) {
        await expect(card).toContainText("正在加载剧集");
      }
    } else {
      const retry = card.getByRole("button", { name: "重试", exact: true });
      await expect(retry).toBeVisible({ timeout: 10_000 });
      await retry.click();
    }
    const resp = await respP;
    lastStatus = resp.status();
    if (resp.status() === 200) {
      const data = (await resp.json()) as ApiEpisodes;
      await expect(card.locator("[data-stf-hongguo-episode]")).toHaveCount(
        data.episodes.length,
      );
      return { card, data };
    }
  }
  throw new Error(`episodes request for ${dramaId} failed (last status ${lastStatus})`);
}

async function createHongguoFile(
  page: Page,
  code: string,
  opts: { name: string; dramaId: string; episodeId: string; duration?: number },
): Promise<any> {
  const token = await pageToken(page);
  const res = await apiJson(`/rooms/${code}/files/items`, {
    method: "POST",
    token,
    body: {
      name: opts.name,
      mediaType: "vod",
      url: canonicalPageUrl(opts.dramaId, opts.episodeId),
      duration: opts.duration ?? 90,
      direct: false,
      source: "hongguo",
      hongguoDramaId: opts.dramaId,
      hongguoEpisodeId: opts.episodeId,
    },
  });
  expect(res.status, JSON.stringify(res.data)).toBe(201);
  return res.data;
}

async function apiJsonWithToken<T = any>(
  path: string,
  token: string,
  init: { method?: string; body?: unknown } = {},
): Promise<{ status: number; data: T }> {
  return apiJson<T>(path, { token, ...init });
}

async function registerViaApi(username: string): Promise<string> {
  const res = await apiJson(`/auth/register`, {
    method: "POST",
    body: { username, password: PASSWORD },
  });
  expect(res.status).toBe(201);
  expect(res.data?.token).toBeTruthy();
  return res.data.token as string;
}

interface WsFrame {
  type: string;
  ts?: number;
  ackId?: string;
  payload?: any;
}

interface AckResult {
  ok: boolean;
  code?: string;
  message?: string;
}

/** Thin room WebSocket client used to observe authoritative activity state. */
class RoomSocket {
  readonly frames: WsFrame[] = [];
  snapshot: any = null;
  lastWatch: any = null;
  private waiters = new Map<string, (frame: WsFrame) => void>();
  private seq = 0;
  private readyKeys = new Set<string>();
  private autoReadyTimer: ReturnType<typeof setInterval> | null = null;

  private constructor(
    private readonly code: string,
    private readonly token: string,
    private readonly autoReady: boolean,
  ) {
    const url = new URL(BASE_URL);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = "/api/v1/ws";
    url.search = new URLSearchParams({ room: code, token }).toString();
    const ws = new WebSocket(url.toString());
    this.ws = ws;
    ws.onmessage = (event) => {
      let frame: WsFrame;
      try {
        frame = JSON.parse(String(event.data)) as WsFrame;
      } catch {
        return;
      }
      this.frames.push(frame);
      if (frame.type === "room.snapshot") {
        this.snapshot = frame.payload;
        if (frame.payload?.stage?.kind) this.lastWatch = frame.payload.stage;
      }
      if (frame.type === "activity.state") {
        if (frame.payload?.channel === "stage") this.lastWatch = frame.payload;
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

  private readonly ws: WebSocket;

  static async connect(
    code: string,
    token: string,
    opts: { autoReady?: boolean } = {},
  ): Promise<RoomSocket> {
    const sock = new RoomSocket(code, token, opts.autoReady ?? true);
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
    await sock.waitForFrame((f) => f.type === "room.snapshot", 10_000);
    if (sock.autoReady) {
      // Act as a well-behaved viewer for the start gate so UI tests do not
      // have to wait for the 3s gate timeout on every auto-next transition.
      sock.autoReadyTimer = setInterval(() => {
        const env = sock.lastWatch;
        const state = env?.state;
        if (!state || state.playback?.status !== "playing") return;
        const key = `${env.updatedAt}:${env.updatedAt}`;
        if (sock.readyKeys.has(key)) return;
        sock.readyKeys.add(key);
        sock.sendRaw("activity.action", {
          channel: "stage",
          action: "media.ready",
          data: {},
          clientId: `ready-${key}`,
        });
      }, 50);
    }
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

  sendAction(
    channel: string,
    action: string,
    data: Record<string, unknown> = {},
  ): Promise<AckResult> {
    const ackId = `t${Date.now().toString(36)}-${++this.seq}`;
    return new Promise<AckResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.waiters.delete(ackId)) reject(new Error(`ack timeout: ${action}`));
      }, 10_000);
      this.waiters.set(ackId, (frame) => {
        clearTimeout(timer);
        const p = frame.payload ?? {};
        resolve({ ok: Boolean(p.ok), code: p.code, message: p.message });
      });
      this.sendRaw(
        "activity.action",
        { channel, action, data, clientId: ackId },
        ackId,
      );
    });
  }

  async waitForFrame(predicate: (frame: WsFrame) => boolean, timeout = 10_000): Promise<WsFrame> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const found = this.frames.find(predicate);
      if (found) return found;
      await sleep(25);
    }
    throw new Error("timed out waiting for ws frame");
  }

  /** Wait for a new `activity.state` (after `from`) matching predicate. */
  async waitForWatchState(
    predicate: (state: any, envelope: any) => boolean,
    opts: { timeout?: number; from?: number } = {},
  ): Promise<{ state: any; envelope: any }> {
    const from = opts.from ?? this.frames.length;
    const deadline = Date.now() + (opts.timeout ?? 15_000);
    while (Date.now() < deadline) {
      for (let i = from; i < this.frames.length; i++) {
        const f = this.frames[i];
        if (f.type !== "activity.state" || f.payload?.channel !== "stage") continue;
        const state = f.payload.state;
        if (predicate(state, f.payload)) return { state, envelope: f.payload };
      }
      await sleep(25);
    }
    throw new Error("timed out waiting for watch activity.state");
  }

  get frameIndex(): number {
    return this.frames.length;
  }

  currentWatchState(): any {
    return this.lastWatch?.state ?? null;
  }

  close() {
    if (this.autoReadyTimer) clearInterval(this.autoReadyTimer);
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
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

async function openAddDialog(page: Page) {
  const files = page.locator("[data-stf-files-section]");
  await files.getByRole("button", { name: "添加", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

async function openHongguoTab(page: Page) {
  const dialog = await openAddDialog(page);
  const tab = dialog.getByRole("button", { name: HONGGUO_TAB, exact: true });
  await expect(tab).toBeVisible();
  await tab.click();
  const panel = dialog.locator("[data-stf-hongguo-search]");
  await expect(panel).toBeVisible();
  return { dialog, panel };
}

async function uploadWatchFile(page: Page, name: string, filePath: string) {
  const dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "上传视频", exact: true }).click();
  await dialog.locator("#file-add-name").fill(name);
  await dialog.locator('input[type="file"]').setInputFiles(filePath);
  await dialog.getByRole("button", { name: "上传并添加", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 20_000 });
}

async function roomFiles(page: Page, code: string): Promise<any[]> {
  const token = await pageToken(page);
  const res = await apiJson(`/rooms/${code}/files`, { token });
  expect(res.status).toBe(200);
  return res.data.items as any[];
}

const TONE = resolve(FIXTURES, "tone.wav");

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test("Hongguo tab visibility follows config, and listen dialog has no Hongguo entry", async ({
  browser,
}) => {
  const alice = await newUserWithContext(browser, "hgtab");
  const page = alice.page;
  await createPublicRoom(page, uniqueName("HgTab"));
  await openManageFiles(page);

  // Listen add-dialog never offers the Hongguo tab.
  await selectFilesCategory(page, "一起听");
  let dialog = await openAddDialog(page);
  await expect(dialog.getByRole("button", { name: HONGGUO_TAB, exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await selectFilesCategory(page, "一起看");

  // While the config check is still pending the tab must not flash into view.
  await page.route("**/api/v1/hongguo/config", async (route) => {
    await sleep(350);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ enabled: true }),
    });
  });
  dialog = await openAddDialog(page);
  await expect(dialog.getByRole("button", { name: "媒体链接", exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: HONGGUO_TAB, exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: HONGGUO_TAB, exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.unroute("**/api/v1/hongguo/config");

  // enabled:false hides the tab without affecting other add sources.
  await page.route("**/api/v1/hongguo/config", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ enabled: false }),
    }),
  );
  dialog = await openAddDialog(page);
  await expect(dialog.getByRole("button", { name: "B站视频", exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "上传视频", exact: true })).toBeVisible();
  await page.waitForTimeout(300);
  await expect(dialog.getByRole("button", { name: HONGGUO_TAB, exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "取消" }).click();
  await page.unroute("**/api/v1/hongguo/config");

  // A failed config request also keeps the tab hidden and leaves other tabs usable.
  await page.route("**/api/v1/hongguo/config", (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "internal_error", message: "配置读取失败" } }),
    }),
  );
  dialog = await openAddDialog(page);
  await expect(dialog.getByRole("button", { name: "上传视频", exact: true })).toBeVisible();
  await page.waitForTimeout(300);
  await expect(dialog.getByRole("button", { name: HONGGUO_TAB, exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "取消" }).click();
  await page.unroute("**/api/v1/hongguo/config");

  // Default real-provider config enables the tab again.
  dialog = await openAddDialog(page);
  await expect(dialog.getByRole("button", { name: HONGGUO_TAB, exact: true })).toBeVisible();
});

test("Hongguo search and episodes errors stay inside the tab and can be retried", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const alice = await newUserWithContext(browser, "hgerr");
  const page = alice.page;
  const code = await createPublicRoom(page, uniqueName("HgErr"));
  await openManageFiles(page);

  // Warm the real search cache so the successful retry does not depend on a
  // second live website round trip.
  const prefetched = await prefetchRealSearch(page, 2);
  const firstItem = prefetched.data.items[0];
  const secondItem = prefetched.data.items[1];

  const searchRequests: URL[] = [];
  page.on("request", (req) => {
    try {
      const u = new URL(req.url());
      if (u.pathname === "/api/v1/hongguo/search") searchRequests.push(u);
    } catch {
      // ignore
    }
  });

  const { dialog, panel } = await openHongguoTab(page);

  // Empty keyword shows an inline hint and sends no request.
  await panel.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(panel).toContainText("请输入搜索关键词");
  expect(searchRequests.length).toBe(0);

  // First search fails: error + retry inside the tab; other tabs stay usable.
  let failSearchOnce = true;
  await page.route("**/api/v1/hongguo/search*", async (route) => {
    if (failSearchOnce) {
      failSearchOnce = false;
      await route.fulfill({
        status: 502,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "hongguo_upstream", message: "红果搜索暂不可用（测试）" },
        }),
      });
      return;
    }
    await route.continue();
  });
  const okSearchP = page.waitForResponse(
    (res) => {
      try {
        const u = new URL(res.url());
        return (
          u.pathname === "/api/v1/hongguo/search" &&
          u.searchParams.get("q") === prefetched.keyword &&
          res.status() === 200
        );
      } catch {
        return false;
      }
    },
    { timeout: 30_000 },
  );
  await panel.locator("#file-add-hongguo-query").fill(prefetched.keyword);
  await panel.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(panel.getByText("红果搜索暂不可用（测试）")).toBeVisible();
  await expect(panel.getByRole("button", { name: "重试", exact: true })).toBeVisible();
  for (const tab of ["媒体链接", "上传视频", "B站视频", "IPTV 直播", "云存储"]) {
    await expect(dialog.getByRole("button", { name: tab, exact: true })).toBeEnabled();
  }
  await panel.getByRole("button", { name: "重试", exact: true }).click();
  await okSearchP;
  await expect(panel.locator("[data-stf-hongguo-drama]")).toHaveCount(
    prefetched.data.items.length,
  );
  await page.unroute("**/api/v1/hongguo/search*");

  // Episode loading failure is scoped to its own card and retryable.
  let failFirstCardOnce = true;
  await page.route("**/api/v1/hongguo/episodes*", async (route) => {
    const dramaId = new URL(route.request().url()).searchParams.get("dramaId");
    if (dramaId === firstItem.id && failFirstCardOnce) {
      failFirstCardOnce = false;
      await route.fulfill({
        status: 502,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "hongguo_upstream", message: "剧集加载失败（测试）" },
        }),
      });
      return;
    }
    await route.continue();
  });
  const card1 = panel.locator(`[data-stf-hongguo-drama="${firstItem.id}"]`);
  await card1.getByRole("button", { name: /查看剧集/ }).click();
  await expect(card1).toContainText("剧集加载失败（测试）");
  await expect(card1.getByRole("button", { name: "重试", exact: true })).toBeVisible();

  // Another result card still loads its real episodes.
  const second = await expandCardAndGetEpisodes(page, panel, secondItem.id);
  expect(second.data.episodes.length).toBeGreaterThan(0);
  await expect(dialog.getByRole("button", { name: "B站视频", exact: true })).toBeEnabled();

  // Collapsed-then-reopened card reuses its cached error until retry is clicked.
  await card1.getByRole("button", { name: /查看剧集/ }).click();
  await expect(card1).toContainText("剧集加载失败（测试）");
  let retryData: ApiEpisodes | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const respP = waitForEpisodesResponse(page, firstItem.id);
    await card1.getByRole("button", { name: "重试", exact: true }).click();
    const resp = await respP;
    if (resp.status() === 200) {
      retryData = (await resp.json()) as ApiEpisodes;
      break;
    }
    await expect(card1).toContainText("剧集加载失败（测试）");
  }
  expect(retryData).not.toBeNull();
  await expect(card1.locator("[data-stf-hongguo-episode]")).toHaveCount(
    retryData!.episodes.length,
  );
  await page.unroute("**/api/v1/hongguo/episodes*");
});

test("Hongguo keyword search: URL guard, paging, lazy episodes, locked rows, add-and-play via proxy", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const alice = await newUserWithContext(browser, "hgplay");
  const page = alice.page;
  const code = await createPublicRoom(page, uniqueName("HgPlay"));
  const files = await openManageFiles(page);
  const token = await pageToken(page);

  // Resolve a real drama with both playable and locked episodes; prefetch the
  // first page (<=20 results) and page 2 so later UI clicks use cached data.
  const fixture = await findRealDrama(page, {
    needPlayable: 3,
    needLocked: true,
    needMore: true,
  });
  const { keyword, drama, search: page1 } = fixture;
  let page2: ApiSearch | null = null;
  try {
    page2 = await fetchHongguoSearchWithRetry(token, keyword, 2);
  } catch (err) {
    test.info().annotations.push({
      type: "real-upstream",
      description: `page 2 prefetch failed: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  const searchRequests: URL[] = [];
  const episodesRequests: URL[] = [];
  const playRequests: URL[] = [];
  const proxyRequests: URL[] = [];
  const seenRequests: string[] = [];
  page.on("request", (req) => {
    const raw = req.url();
    seenRequests.push(raw);
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return;
    }
    if (url.pathname === "/api/v1/hongguo/search") searchRequests.push(url);
    if (url.pathname === "/api/v1/hongguo/episodes") episodesRequests.push(url);
    if (url.pathname === "/api/v1/hongguo/play") playRequests.push(url);
    if (url.pathname === "/api/v1/proxy/media") proxyRequests.push(url);
  });

  // Serve an empty local response through the proxy route so the browser never
  // contacts the real media host; the request itself is still asserted.
  await page.route("**/api/v1/proxy/media*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "video/mp4",
      body: Buffer.alloc(0),
    }),
  );

  const { dialog, panel } = await openHongguoTab(page);

  // ---- URL input guard: exact hint, no request sent ----
  const queryInput = panel.locator("#file-add-hongguo-query");
  await queryInput.fill("https://www.hongguo.com/drama/7708716947684215833");
  await expect(panel.locator("[data-stf-hongguo-url-hint]")).toHaveText(URL_GUARD_TEXT);
  await panel.getByRole("button", { name: "搜索", exact: true }).click();
  await page.waitForTimeout(350);
  expect(searchRequests.length).toBe(0);

  await queryInput.fill("看这个 HTTPS://example.com/drama/1");
  await expect(panel.locator("[data-stf-hongguo-url-hint]")).toHaveText(URL_GUARD_TEXT);
  await queryInput.press("Enter");
  await page.waitForTimeout(350);
  expect(searchRequests.length).toBe(0);

  // ---- Real keyword search (cache warmed above) ----
  const firstSearch = await searchInPanel(page, panel, keyword);
  expect(firstSearch.items.length).toBeGreaterThan(0);
  const cards = panel.locator("[data-stf-hongguo-drama]");
  await expect(cards).toHaveCount(firstSearch.items.length);
  const firstItem = firstSearch.items[0];
  const firstCard = cards.first();
  await expect(firstCard).toContainText(firstItem.title);
  if (firstItem.totalEpisodes) {
    await expect(firstCard).toContainText(`共 ${firstItem.totalEpisodes} 集`);
  }
  if (firstItem.description) {
    await expect(firstCard).toContainText(firstItem.description.slice(0, 12));
  }
  if (firstItem.tags && firstItem.tags.length > 0) {
    await expect(firstCard).toContainText(firstItem.tags[0]);
  }
  // Cover image (or its placeholder icon when loading fails) stays visible.
  await expect(firstCard.locator("img, svg").first()).toBeVisible();

  // ---- Paging: load more appends page 2 when the real response has more ----
  if (page1.hasMore && page2) {
    await expect(panel.getByRole("button", { name: "加载更多" })).toBeVisible();
    const page2RespP = waitForSearchResponse(page, keyword, 2);
    await panel.getByRole("button", { name: "加载更多" }).click();
    const page2Resp = await page2RespP;
    expect(page2Resp.status()).toBe(200);
    const loadedPage2 = (await page2Resp.json()) as ApiSearch;
    await expect(cards).toHaveCount(
      page1.items.length + (loadedPage2.items?.length ?? 0),
    );
    if (loadedPage2.hasMore) {
      await expect(panel.getByRole("button", { name: "加载更多" })).toBeVisible();
    } else {
      await expect(panel.getByRole("button", { name: "加载更多" })).toHaveCount(0);
    }
  } else {
    test.info().annotations.push({
      type: "real-upstream",
      description: "pagination skipped: real search returned no second page",
    });
  }

  // ---- Lazy episode loading on card expand ----
  expect(episodesRequests.length).toBe(0);
  await page.route("**/api/v1/hongguo/episodes*", async (route) => {
    await sleep(250);
    await route.continue();
  });
  const expanded = await expandCardAndGetEpisodes(page, panel, drama.id, {
    assertLoadingText: true,
  });
  await page.unroute("**/api/v1/hongguo/episodes*");
  const card = expanded.card;
  const detail = expanded.data;
  const countAfterExpand = episodesRequests.length;
  expect(countAfterExpand).toBeGreaterThanOrEqual(1);
  expect(episodesRequests.at(-1)?.searchParams.get("dramaId")).toBe(drama.id);

  const playables = detail.episodes.filter((ep) => !ep.locked);
  const lockedEpisodes = detail.episodes.filter((ep) => ep.locked);
  expect(playables.length).toBeGreaterThan(0);
  expect(lockedEpisodes.length).toBeGreaterThan(0);
  const playEp = playables[0];
  const lockedEp = lockedEpisodes[0];

  // Locked episodes are rejected server-side even when called directly.
  const lockedPlay = await apiJson(
    `/hongguo/play?dramaId=${encodeURIComponent(drama.id)}&episodeId=${encodeURIComponent(lockedEp.id)}`,
    { token },
  );
  expect(lockedPlay.status).toBe(400);
  expect(lockedPlay.data.error.code).toBe("hongguo_locked");

  const playRow = episodeRow(card, drama.id, playEp.id);
  const lockedRow = episodeRow(card, drama.id, lockedEp.id);
  await expect(playRow).toContainText(`第 ${playEp.number} 集`);
  await expect(playRow.locator('input[type="checkbox"]')).toBeEnabled();
  await expect(playRow.getByRole("button", { name: "添加并播放" })).toBeEnabled();
  await expect(lockedRow.locator('input[type="checkbox"]')).toBeDisabled();
  await expect(lockedRow).toContainText("已锁定");
  await expect(lockedRow.getByRole("button", { name: "添加并播放" })).toBeDisabled();
  await expect(card.locator('[data-stf-hongguo-episode] input:disabled')).toHaveCount(
    lockedEpisodes.length,
  );

  // Collapse and re-expand reuses the cached episodes (no extra request).
  await card.getByRole("button", { name: /收起剧集/ }).click();
  await expect(card.locator("[data-stf-hongguo-episodes]")).toHaveCount(0);
  await card.getByRole("button", { name: /查看剧集/ }).click();
  await expect(card.locator("[data-stf-hongguo-episodes]")).toBeVisible();
  expect(episodesRequests.length).toBe(countAfterExpand);

  // ---- Select all only covers playable episodes; empty selection disables add ----
  await card.getByRole("button", { name: "全选可播集" }).click();
  await expect(playRow.locator('input[type="checkbox"]')).toBeChecked();
  await expect(lockedRow.locator('input[type="checkbox"]')).not.toBeChecked();
  await expect(panel.getByText(`已选 ${playables.length} 项`)).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: new RegExp(`添加所选（${playables.length}）`) }),
  ).toBeEnabled();

  await card.getByRole("button", { name: "清空" }).click();
  await expect(playRow.locator('input[type="checkbox"]')).not.toBeChecked();
  await expect(dialog.getByRole("button", { name: /添加所选（0）/ })).toBeDisabled();
  await lockedRow.locator('input[type="checkbox"]').evaluate((el: HTMLInputElement) => {
    el.click();
  });
  await expect(lockedRow.locator('input[type="checkbox"]')).not.toBeChecked();

  // ---- Single "add and play" ----
  const playRespP = page.waitForResponse(
    (res) => {
      try {
        return new URL(res.url()).pathname === "/api/v1/hongguo/play";
      } catch {
        return false;
      }
    },
    { timeout: PLAY_TIMEOUT },
  );
  await playRow.getByRole("button", { name: "添加并播放" }).click();
  const playResp = await playRespP;
  expect(playResp.status()).toBe(200);
  const playData = (await playResp.json()) as { url: string; duration: number };
  expect(playData.url).toMatch(/^https?:\/\//);
  expect(playData.duration).toBeGreaterThan(0);

  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 30_000 });
  const title = detail.title || drama.title;
  const expectedName = expectedItemName(title, playEp.number);
  const expectedFolder = expectedFolderName(title);

  // Auto-created drama folder under the current directory; item lives inside.
  const firstFolderRow = folderRow(files, expectedFolder);
  await expect(firstFolderRow).toBeVisible();
  await expect(files.locator("li", { hasText: expectedName })).toHaveCount(0);
  await firstFolderRow.locator("button").first().click();
  await expect(files.locator("[data-stf-files-path]")).toContainText(expectedFolder);
  const fileRow = files.locator("li", { hasText: expectedName });
  await expect(fileRow).toBeVisible();
  await expect(fileRow).toContainText(HONGGUO_TAB);

  const stage = page.locator("[data-stf-stage]");
  await expect(stage).toContainText(expectedName);

  // Resolution + proxy requests, never a direct request to the real media host.
  await expect.poll(() => playRequests.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  const playUrl = playRequests.at(-1)!;
  expect(playUrl.searchParams.get("dramaId")).toBe(drama.id);
  expect(playUrl.searchParams.get("episodeId")).toBe(playEp.id);
  expect(playUrl.searchParams.get("room")).toBe(code);
  await expect.poll(() => proxyRequests.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  const proxyUrl = proxyRequests.at(-1)!;
  expect(proxyUrl.searchParams.get("url")).toBe(playData.url);
  const mediaHost = new URL(playData.url).host;
  const directMediaHits = seenRequests.filter((raw) => {
    try {
      return new URL(raw).host === mediaHost;
    } catch {
      return false;
    }
  });
  expect(directMediaHits).toEqual([]);

  // No auto-next countdown/toggle/loop controls were introduced.
  const stageText = await stage.innerText();
  expect(stageText).not.toMatch(/倒计时|自动连播|循环播放/);
  await expect(stage.getByRole("switch")).toHaveCount(0);

  // ---- Persistence contract: auto drama folder + canonical page URL ----
  const createdFiles = await roomFiles(page, code);
  const foldersAfterFirst = createdFiles.filter((f) => f.kind === "folder");
  expect(foldersAfterFirst).toHaveLength(1);
  const dramaFolder = foldersAfterFirst[0];
  expect(dramaFolder).toMatchObject({
    kind: "folder",
    name: expectedFolder,
    category: "watch",
    parentId: null,
  });
  const itemsAfterFirst = createdFiles.filter((f) => f.kind === "item");
  expect(itemsAfterFirst).toHaveLength(1);
  const created = itemsAfterFirst[0];
  expect(created).toMatchObject({
    kind: "item",
    name: expectedName,
    category: "watch",
    mediaType: "vod",
    source: "hongguo",
    direct: false,
    parentId: dramaFolder.id,
    hongguoDramaId: drama.id,
    hongguoEpisodeId: playEp.id,
  });
  expect(created.duration).toBeCloseTo(playEp.duration, 1);
  expect(created.url).toBe(canonicalPageUrl(drama.id, playEp.id));
  expect(JSON.stringify(createdFiles)).not.toContain(mediaHost);

  // ---- Adding another episode of the same drama reuses the same folder ----
  const reuseEp = playables.find((ep) => ep.id !== playEp.id);
  expect(reuseEp).toBeTruthy();
  await files
    .locator("[data-stf-files-path]")
    .getByRole("button", { name: "全部文件" })
    .click();
  await expect(folderRow(files, expectedFolder)).toBeVisible();
  {
    const reuse = await openHongguoTab(page);
    await searchInPanel(page, reuse.panel, keyword);
    const reuseExpanded = await expandCardAndGetEpisodes(page, reuse.panel, drama.id);
    const reuseName = expectedItemName(
      reuseExpanded.data.title || drama.title,
      reuseEp!.number,
    );
    await episodeRow(reuseExpanded.card, drama.id, reuseEp!.id)
      .locator('input[type="checkbox"]')
      .check();
    await reuse.dialog.getByRole("button", { name: /添加所选（1）/ }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 30_000 });
    await expect(folderRow(files, expectedFolder)).toBeVisible();
    await folderRow(files, expectedFolder).locator("button").first().click();
    await expect(files.locator("li", { hasText: expectedName })).toBeVisible();
    await expect(files.locator("li", { hasText: reuseName })).toBeVisible();

    const afterReuse = await roomFiles(page, code);
    const reuseFolders = afterReuse.filter((f) => f.kind === "folder");
    expect(reuseFolders).toHaveLength(1);
    expect(reuseFolders[0].id).toBe(dramaFolder.id);
    const reuseItems = afterReuse.filter((f) => f.kind === "item");
    expect(reuseItems).toHaveLength(2);
    for (const item of reuseItems) expect(item.parentId).toBe(dramaFolder.id);
    const reused = reuseItems.find((f) => f.name === reuseName);
    expect(reused).toBeTruthy();
    expect(reused).toMatchObject({
      source: "hongguo",
      hongguoDramaId: drama.id,
      hongguoEpisodeId: reuseEp!.id,
      parentId: dramaFolder.id,
    });
    expect(reused.url).toBe(canonicalPageUrl(drama.id, reuseEp!.id));
  }

  // ---- Adding while already inside the same-name drama folder reuses the
  // current directory directly (no nested same-name folder). ----
  const insideEp = playables.find(
    (ep) => ep.id !== playEp.id && ep.id !== reuseEp!.id,
  );
  expect(insideEp).toBeTruthy();
  {
    const insideAdd = await openHongguoTab(page);
    await searchInPanel(page, insideAdd.panel, keyword);
    const insideExpanded = await expandCardAndGetEpisodes(page, insideAdd.panel, drama.id);
    const insideName = expectedItemName(
      insideExpanded.data.title || drama.title,
      insideEp!.number,
    );
    await episodeRow(insideExpanded.card, drama.id, insideEp!.id)
      .locator('input[type="checkbox"]')
      .check();
    await insideAdd.dialog.getByRole("button", { name: /添加所选（1）/ }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 30_000 });
    await expect(files.locator("[data-stf-files-path]")).toContainText(expectedFolder);
    await expect(files.locator("li", { hasText: insideName }).first()).toBeVisible();

    const afterInside = await roomFiles(page, code);
    expect(afterInside.filter((f) => f.kind === "folder")).toHaveLength(1);
    expect(
      afterInside.some((f) => f.kind === "folder" && f.parentId === dramaFolder.id),
    ).toBe(false);
    const insideItems = afterInside.filter((f) => f.kind === "item");
    expect(insideItems).toHaveLength(3);
    for (const item of insideItems) expect(item.parentId).toBe(dramaFolder.id);
    const addedInside = insideItems.find((f) => f.name === insideName);
    expect(addedInside).toMatchObject({
      source: "hongguo",
      hongguoDramaId: drama.id,
      hongguoEpisodeId: insideEp!.id,
      parentId: dramaFolder.id,
    });
    expect(addedInside.url).toBe(canonicalPageUrl(drama.id, insideEp!.id));
  }

  // Stage source mirror: page URL + hongguo ids + fileId, autoNext not set.
  const sock = await RoomSocket.connect(code, token, { autoReady: false });
  try {
    const snapStage = sock.snapshot.stage;
    expect(snapStage.kind).toBe("watch");
    expect(snapStage.state.source).toMatchObject({
      kind: "vod",
      source: "hongguo",
      title: expectedName,
      url: canonicalPageUrl(drama.id, playEp.id),
      fileId: created.id,
      dramaId: drama.id,
      episodeId: playEp.id,
    });
    expect(snapStage.state.source.duration).toBeCloseTo(playEp.duration, 1);
    expect(snapStage.state.source.direct ?? false).toBe(false);
    expect(snapStage.state.source.autoNext ?? false).toBe(false);
    expect(JSON.stringify(snapStage)).not.toContain(mediaHost);

    // Reconnect / refresh semantics: a fresh snapshot still carries only the
    // page URL, so clients resolve /hongguo/play again.
    const playBefore = playRequests.length;
    await page.reload();
    await expect(page.locator("[data-stf-stage]")).toContainText(expectedName, {
      timeout: 30_000,
    });
    await expect.poll(() => playRequests.length, { timeout: 15_000 }).toBeGreaterThan(playBefore);
    expect(playRequests.at(-1)?.searchParams.get("room")).toBe(code);
  } finally {
    sock.close();
  }
});

test("Hongguo batch add: auto drama folder, reuse, no auto play, exact names, and subfolder target", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const alice = await newUserWithContext(browser, "hgbatch");
  const page = alice.page;
  const code = await createPublicRoom(page, uniqueName("HgBatch"));
  const files = await openManageFiles(page);

  const fixture = await findRealDrama(page, { needPlayable: 2 });

  // ---- Root batch add of two playable episodes ----
  let { dialog, panel } = await openHongguoTab(page);
  await searchInPanel(page, panel, fixture.keyword);
  const first = await expandCardAndGetEpisodes(page, panel, fixture.drama.id);
  const firstPlayables = first.data.episodes.filter((e) => !e.locked);
  expect(firstPlayables.length).toBeGreaterThanOrEqual(2);
  const selected = firstPlayables.slice(0, 2);
  const firstTitle = first.data.title || fixture.drama.title;
  const selectedNames = selected.map((ep) => expectedItemName(firstTitle, ep.number));

  for (const ep of selected) {
    await episodeRow(first.card, fixture.drama.id, ep.id)
      .locator('input[type="checkbox"]')
      .check();
  }
  await expect(dialog.getByRole("button", { name: /添加所选（2）/ })).toBeEnabled();
  await dialog.getByRole("button", { name: /添加所选（2）/ }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 30_000 });

  const expectedFolder = expectedFolderName(firstTitle);

  // Root shows the single drama folder; the two items live inside it.
  const rootDramaFolderRow = folderRow(files, expectedFolder);
  await expect(rootDramaFolderRow).toBeVisible();
  for (const name of selectedNames) {
    await expect(files.locator("li", { hasText: name })).toHaveCount(0);
  }
  await rootDramaFolderRow.locator("button").first().click();
  await expect(files.locator("[data-stf-files-path]")).toContainText(expectedFolder);
  for (const name of selectedNames) {
    await expect(files.locator("li", { hasText: name }).first()).toBeVisible();
  }

  const afterRootBatch = await roomFiles(page, code);
  const rootFolders = afterRootBatch.filter((f) => f.kind === "folder");
  expect(rootFolders).toHaveLength(1);
  const dramaFolder = rootFolders[0];
  expect(dramaFolder).toMatchObject({
    kind: "folder",
    name: expectedFolder,
    category: "watch",
    parentId: null,
  });
  const rootItems = afterRootBatch.filter((f) => f.kind === "item");
  expect(rootItems).toHaveLength(2);
  for (const item of rootItems) {
    expect(item).toMatchObject({
      kind: "item",
      category: "watch",
      mediaType: "vod",
      source: "hongguo",
      direct: false,
      duration: expect.any(Number),
      parentId: dramaFolder.id,
      hongguoDramaId: fixture.drama.id,
    });
  }
  const byName = new Map(rootItems.map((f) => [f.name, f]));
  for (const ep of selected) {
    const item = byName.get(expectedItemName(firstTitle, ep.number));
    expect(item, `file for episode ${ep.number}`).toBeTruthy();
    expect(item.hongguoEpisodeId).toBe(ep.id);
    expect(item.url).toBe(canonicalPageUrl(fixture.drama.id, ep.id));
    expect(item.duration).toBeCloseTo(ep.duration, 1);
  }
  expect(afterRootBatch.some((f) => f.kind === "item" && f.parentId === null)).toBe(false);
  await expect(page.getByText("主舞台空闲中").first()).toBeVisible();

  // ---- Adding inside a subfolder creates the drama folder inside it ----
  await files
    .locator("[data-stf-files-path]")
    .getByRole("button", { name: "全部文件" })
    .click();
  await expect(files.locator("[data-stf-files-path]")).not.toContainText(expectedFolder);
  await files
    .locator("[data-stf-files-path]")
    .getByRole("button", { name: "新建文件夹", exact: true })
    .click();
  dialog = page.getByRole("dialog");
  await dialog.locator("#file-add-name").fill("短剧");
  await dialog.getByRole("button", { name: "创建文件夹" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const subFolderRow = folderRow(files, "短剧");
  await expect(subFolderRow).toBeVisible();
  await subFolderRow.locator("button").first().click();
  await expect(files.locator("[data-stf-files-path]")).toContainText("短剧");

  ({ dialog, panel } = await openHongguoTab(page));
  await expect(dialog).toContainText("短剧");
  await searchInPanel(page, panel, fixture.keyword);
  const inFolder = await expandCardAndGetEpisodes(page, panel, fixture.drama.id);
  const folderPlayables = inFolder.data.episodes.filter((e) => !e.locked);
  const folderEp = folderPlayables[0];
  const folderTitle = inFolder.data.title || fixture.drama.title;
  const innerFolderName = expectedFolderName(folderTitle);
  const folderItemName = expectedItemName(folderTitle, folderEp.number);
  await episodeRow(inFolder.card, fixture.drama.id, folderEp.id)
    .locator('input[type="checkbox"]')
    .check();
  await dialog.getByRole("button", { name: /添加所选（1）/ }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 30_000 });

  // Inside 短剧: one nested drama folder containing the new item.
  await expect(folderRow(files, innerFolderName)).toBeVisible();
  await expect(files.locator("li", { hasText: folderItemName })).toHaveCount(0);
  await folderRow(files, innerFolderName).locator("button").first().click();
  await expect(files.locator("[data-stf-files-path]")).toContainText(innerFolderName);
  await expect(files.locator("li", { hasText: folderItemName }).first()).toBeVisible();

  const after = await roomFiles(page, code);
  const subFolder = after.find(
    (f) => f.kind === "folder" && f.name === "短剧" && f.parentId === null,
  );
  expect(subFolder).toBeTruthy();
  const innerFolder = after.find(
    (f) =>
      f.kind === "folder" &&
      f.name === innerFolderName &&
      f.parentId === subFolder.id,
  );
  expect(innerFolder).toBeTruthy();
  const inside = after.filter((f) => f.parentId === innerFolder.id);
  expect(inside).toHaveLength(1);
  expect(inside[0]).toMatchObject({
    kind: "item",
    name: folderItemName,
    source: "hongguo",
    parentId: innerFolder.id,
    hongguoDramaId: fixture.drama.id,
    hongguoEpisodeId: folderEp.id,
  });
  expect(inside[0].url).toBe(canonicalPageUrl(fixture.drama.id, folderEp.id));
  expect(after.filter((f) => f.kind === "item" && f.parentId === null)).toHaveLength(0);
  // Root-level folders: the root drama folder and 短剧.
  expect(after.filter((f) => f.kind === "folder" && f.parentId === null)).toHaveLength(2);
  expect(after.filter((f) => f.kind === "folder")).toHaveLength(3);
  // Batch add inside the subfolder also never starts playback.
  await expect(page.getByText("主舞台空闲中").first()).toBeVisible();
});

test("Hongguo batch add partial failure keeps succeeded items and reports the failed ones", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const alice = await newUserWithContext(browser, "hgpart");
  const page = alice.page;
  const code = await createPublicRoom(page, uniqueName("HgPartial"));
  await openManageFiles(page);

  const fixture = await findRealDrama(page, { needPlayable: 2 });

  let itemPosts = 0;
  await page.route("**/api/v1/rooms/*/files/items", async (route) => {
    if (route.request().method() === "POST") {
      itemPosts += 1;
      if (itemPosts === 1) {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({
            error: { code: "internal_error", message: "添加接口测试失败" },
          }),
        });
        return;
      }
    }
    await route.continue();
  });

  const { dialog, panel } = await openHongguoTab(page);
  await searchInPanel(page, panel, fixture.keyword);
  const expanded = await expandCardAndGetEpisodes(page, panel, fixture.drama.id);
  const playables = expanded.data.episodes.filter((e) => !e.locked);
  expect(playables.length).toBeGreaterThanOrEqual(2);
  const selected = playables.slice(0, 2);
  const title = expanded.data.title || fixture.drama.title;
  const expectedFolder = expectedFolderName(title);
  const expectedNames = selected.map((ep) => expectedItemName(title, ep.number));
  for (const ep of selected) {
    await episodeRow(expanded.card, fixture.drama.id, ep.id)
      .locator('input[type="checkbox"]')
      .check();
  }
  await dialog.getByRole("button", { name: /添加所选（2）/ }).click();

  // One succeeded, one failed: dialog stays open with the partial failure
  // message, keeps the failed episode selected for retry, and the succeeded
  // file is already in the library.
  const alert = dialog.getByRole("alert");
  await expect(alert).toContainText("成功添加 1 集，1 集添加失败");
  await expect(alert).toContainText("添加接口测试失败");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: /添加所选（1）/ })).toBeEnabled();
  const afterPartial = await roomFiles(page, code);
  const partialFolders = afterPartial.filter((f) => f.kind === "folder");
  expect(partialFolders).toHaveLength(1);
  const partialFolder = partialFolders[0];
  expect(partialFolder).toMatchObject({
    kind: "folder",
    name: expectedFolder,
    category: "watch",
    parentId: null,
  });
  const partialItems = afterPartial.filter((f) => f.kind === "item");
  expect(partialItems).toHaveLength(1);
  expect(partialItems[0]).toMatchObject({
    kind: "item",
    source: "hongguo",
    parentId: partialFolder.id,
    hongguoDramaId: fixture.drama.id,
  });
  expect(expectedNames).toContain(partialItems[0].name);
  const files = page.locator("[data-stf-files-section]");
  await expect(folderRow(files, expectedFolder)).toBeVisible();
  await expect(files.locator("li", { hasText: partialItems[0].name })).toHaveCount(0);

  // Retrying only the remaining episode adds the second file into the same
  // folder (no duplicate folder, no re-creation of the succeeded item).
  await dialog.getByRole("button", { name: /添加所选（1）/ }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 30_000 });
  const afterRetry = await roomFiles(page, code);
  const retryFolders = afterRetry.filter((f) => f.kind === "folder");
  expect(retryFolders).toHaveLength(1);
  expect(retryFolders[0].id).toBe(partialFolder.id);
  const retryItems = afterRetry.filter((f) => f.kind === "item");
  expect(retryItems).toHaveLength(2);
  for (const item of retryItems) expect(item.parentId).toBe(partialFolder.id);
  expect(retryItems.map((f) => f.name).sort()).toEqual([...expectedNames].sort());
  expect(itemPosts).toBe(3);
  await expect(folderRow(files, expectedFolder)).toBeVisible();
  await folderRow(files, expectedFolder).locator("button").first().click();
  for (const name of expectedNames) {
    await expect(files.locator("li", { hasText: name }).first()).toBeVisible();
  }
  await page.unroute("**/api/v1/rooms/*/files/items");
});

test("Hongguo batch add across dramas creates one folder per drama", async ({ browser }) => {
  test.setTimeout(180_000);
  const alice = await newUserWithContext(browser, "hgmulti");
  const page = alice.page;
  const code = await createPublicRoom(page, uniqueName("HgMulti"));
  const files = await openManageFiles(page);

  const real = await findRealDramas(page, { count: 2 });

  const { dialog, panel } = await openHongguoTab(page);
  await searchInPanel(page, panel, real.keyword);
  const chosen: Array<{
    dramaId: string;
    episodeId: string;
    folderName: string;
    itemName: string;
  }> = [];
  for (const entry of real.dramas) {
    const expanded = await expandCardAndGetEpisodes(page, panel, entry.drama.id);
    const ep = expanded.data.episodes.find((e) => !e.locked);
    expect(ep, `playable episode for ${entry.drama.id}`).toBeTruthy();
    const title = expanded.data.title || entry.drama.title;
    await episodeRow(expanded.card, entry.drama.id, ep!.id)
      .locator('input[type="checkbox"]')
      .check();
    chosen.push({
      dramaId: entry.drama.id,
      episodeId: ep!.id,
      folderName: expectedFolderName(title),
      itemName: expectedItemName(title, ep!.number),
    });
  }
  expect(new Set(chosen.map((c) => c.folderName)).size).toBe(2);
  expect(new Set(chosen.map((c) => c.dramaId)).size).toBe(2);
  await expect(dialog.getByRole("button", { name: /添加所选（2）/ })).toBeEnabled();
  await dialog.getByRole("button", { name: /添加所选（2）/ }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 30_000 });

  // Two folders at the room root, each holding only its own drama's item.
  await expect(files.locator("li").filter({ hasText: "文件夹" })).toHaveCount(2);
  for (const c of chosen) {
    await expect(files.locator("li", { hasText: c.itemName })).toHaveCount(0);
  }
  const after = await roomFiles(page, code);
  const folders = after.filter((f) => f.kind === "folder");
  expect(folders).toHaveLength(2);
  expect(new Set(folders.map((f) => f.name))).toEqual(
    new Set(chosen.map((c) => c.folderName)),
  );
  for (const folder of folders) expect(folder.parentId).toBeNull();
  const items = after.filter((f) => f.kind === "item");
  expect(items).toHaveLength(2);
  for (const c of chosen) {
    const folder = folders.find((f) => f.name === c.folderName);
    expect(folder, `folder for ${c.dramaId}`).toBeTruthy();
    const item = items.find((i) => i.hongguoDramaId === c.dramaId);
    expect(item, `item for ${c.dramaId}`).toBeTruthy();
    expect(item).toMatchObject({
      kind: "item",
      name: c.itemName,
      source: "hongguo",
      parentId: folder.id,
      hongguoDramaId: c.dramaId,
      hongguoEpisodeId: c.episodeId,
    });
    expect(item.url).toBe(canonicalPageUrl(c.dramaId, c.episodeId));
  }
  expect(after.filter((f) => f.kind === "item" && f.parentId === null)).toHaveLength(0);
  // UI: entering the first drama folder reveals its item.
  await folderRow(files, chosen[0].folderName).locator("button").first().click();
  await expect(files.locator("li", { hasText: chosen[0].itemName }).first()).toBeVisible();
  await expect(page.getByText("主舞台空闲中").first()).toBeVisible();
});

test("auto-next plays same-folder videos in natural order, syncs both viewers, and stops at the end", async ({
  browser,
}) => {
  const alice = await newUserWithContext(browser, "an1");
  const bob = await newUserWithContext(browser, "an2");
  const code = await createPublicRoom(alice.page, uniqueName("AutoNext"));
  await joinRoom(bob.page, code);

  const aliceFiles = await openManageFiles(alice.page);
  const bobFiles = await openManageFiles(bob.page);

  // Uploaded in an order that differs from natural order to prove the resolver
  // sorts by name (第2集 before 第10集).
  for (const name of ["第10集", "第2集", "第1集"]) {
    await uploadWatchFile(alice.page, name, TONE);
    await expect(aliceFiles.locator("li", { hasText: name }).first()).toBeVisible();
  }
  const items = await roomFiles(alice.page, code);
  const idByTitle = new Map(items.map((f) => [f.name, f.id]));
  expect(idByTitle.size).toBe(3);
  // Both viewers need the file tree before playback starts.
  await expect(bobFiles.locator("li", { hasText: "第1集" }).first()).toBeVisible();

  const token = await pageToken(alice.page);
  const sock = await RoomSocket.connect(code, token);
  try {
    const aliceStage = alice.page.locator("[data-stf-stage]");
    const bobStage = bob.page.locator("[data-stf-stage]");

    // Play the first episode manually from the file manager.
    await aliceFiles
      .locator("li", { hasText: /^第1集/ })
      .getByRole("button", { name: "一起看", exact: true })
      .click();
    await expect(aliceStage).toContainText("第1集");
    await expect(bobStage).toContainText("第1集");
    await expect(aliceStage).toContainText("播放中");

    const started = sock.currentWatchState();
    expect(started?.source?.title).toBe("第1集");
    expect(started?.source?.fileId).toBe(idByTitle.get("第1集"));
    expect(started?.source?.autoNext ?? false).toBe(false);
    expect(started?.playback?.status).toBe("playing");

    // Natural end of 第1集 -> auto-next to 第2集 (not 第10集).
    const toSecond = await sock.waitForWatchState(
      (state) => state?.source?.title === "第2集",
      { timeout: 20_000 },
    );
    expect(toSecond.state.source).toMatchObject({
      title: "第2集",
      fileId: idByTitle.get("第2集"),
      autoNext: true,
      kind: "vod",
    });
    expect(toSecond.state.playback.status).toBe("playing");
    expect(toSecond.state.playback.anchor.pos).toBe(0);
    expect(toSecond.state.autoNextSkipped ?? false).toBe(false);
    await expect(aliceStage).toContainText("第2集");
    await expect(bobStage).toContainText("第2集");
    await expect(aliceStage).toContainText("播放中");

    // 第2集 -> 第10集.
    const toTenth = await sock.waitForWatchState(
      (state) => state?.source?.title === "第10集",
      { timeout: 20_000 },
    );
    expect(toTenth.state.source).toMatchObject({
      title: "第10集",
      fileId: idByTitle.get("第10集"),
      autoNext: true,
    });
    expect(toTenth.state.playback.anchor.pos).toBe(0);
    await expect(aliceStage).toContainText("第10集");
    await expect(bobStage).toContainText("第10集");

    // Last item ends -> idle, keep last source, no loop back to the first item.
    const finished = await sock.waitForWatchState(
      (state) => state?.source?.title === "第10集" && state?.playback?.status === "idle",
      { timeout: 20_000 },
    );
    expect(finished.state.source.title).toBe("第10集");
    await expect(aliceStage).toContainText("已结束");
    await expect(bobStage).toContainText("已结束");
    await expect(aliceStage).toContainText("第10集");
    await expect(bobStage).toContainText("第10集");

    await alice.page.waitForTimeout(1500);
    expect(sock.currentWatchState().playback.status).toBe("idle");
    expect(sock.currentWatchState().source.title).toBe("第10集");
    await expect(aliceStage).toContainText("第10集");

    // No auto-next countdown / toggle / loop UI anywhere in the stage.
    expect(await aliceStage.innerText()).not.toMatch(/倒计时|自动连播|循环播放/);
    await expect(aliceStage.getByRole("switch")).toHaveCount(0);
    await expect(bobStage.getByRole("switch")).toHaveCount(0);
  } finally {
    sock.close();
  }
});

test("auto-next failure reports once with fileId, skips to the next item, and recovers", async ({
  browser,
}) => {
  const alice = await newUserWithContext(browser, "anfail");
  const page = alice.page;
  const code = await createPublicRoom(page, uniqueName("FailSkip"));

  // Synthetic valid Hongguo ids let this test exercise the auto-next failure
  // path deterministically without depending on the real website round trip.
  const FAIL_DRAMA = "hg-e2e-fail-drama";
  const FAIL_EP = "hg-e2e-fail-ep-1";
  const hongguoItem = await createHongguoFile(page, code, {
    name: "A-第1集",
    dramaId: FAIL_DRAMA,
    episodeId: FAIL_EP,
    duration: 90,
  });
  const files = await openManageFiles(page);
  await uploadWatchFile(page, "A-第0集", TONE);
  await expect(files.locator("li", { hasText: "A-第0集" }).first()).toBeVisible();
  await uploadWatchFile(page, "A-第2集", TONE);
  await expect(files.locator("li", { hasText: "A-第2集" }).first()).toBeVisible();

  const items = await roomFiles(page, code);
  const idByTitle = new Map(items.map((f) => [f.name, f.id]));
  expect(idByTitle.get("A-第1集")).toBe(hongguoItem.id);
  const failedId = hongguoItem.id;

  // Capture outgoing WebSocket frames from the page to verify autoNext.failed payload.
  await page.evaluate(() => {
    const w = window as any;
    w.__stfWsSent = [];
    if (!(WebSocket.prototype as any).__stfPatched) {
      const orig = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data: any) {
        try {
          w.__stfWsSent.push(JSON.parse(String(data)));
        } catch {
          // ignore non-JSON frames
        }
        return orig.call(this, data);
      };
      (WebSocket.prototype as any).__stfPatched = true;
    }
  });

  let failPlayRequests = 0;
  await page.route("**/api/v1/hongguo/play*", (route) => {
    failPlayRequests += 1;
    return route.fulfill({
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "hongguo_upstream", message: "红果上游测试失败" },
      }),
    });
  });

  const token = await pageToken(page);
  const sock = await RoomSocket.connect(code, token);
  try {
    const stage = page.locator("[data-stf-stage]");
    await files
      .locator("li", { hasText: "A-第0集" })
      .getByRole("button", { name: "一起看", exact: true })
      .click();
    await expect(stage).toContainText("A-第0集");

    // Auto-advance to the failing Hongguo episode, client reports failure with
    // its fileId, server skips once to the next sibling.
    const skipped = await sock.waitForWatchState(
      (state) => state?.source?.title === "A-第2集",
      { timeout: 20_000 },
    );
    expect(skipped.state.source).toMatchObject({
      title: "A-第2集",
      fileId: idByTitle.get("A-第2集"),
      autoNext: true,
    });
    expect(skipped.state.autoNextSkipped).toBe(true);
    expect(failPlayRequests).toBe(1);
    await expect(stage).toContainText("A-第2集");
    await expect(stage).toContainText("播放中");

    const sent = await page.evaluate(() => (window as any).__stfWsSent as any[]);
    const failedReports = sent.filter(
      (frame) =>
        frame?.type === "activity.action" &&
        frame?.payload?.channel === "stage" &&
        frame?.payload?.action === "autoNext.failed",
    );
    expect(failedReports).toHaveLength(1);
    expect(failedReports[0].payload.data?.fileId).toBe(failedId);
    expect(failedReports[0].payload.data?.fileId).not.toBe(skipped.state.source.fileId);

    // The recovered local item plays to its natural end: it is the last sibling,
    // so playback stops idle without another Hongguo request.
    const ended = await sock.waitForWatchState(
      (state) => state?.source?.title === "A-第2集" && state?.playback?.status === "idle",
      { timeout: 20_000 },
    );
    expect(ended.state.source.title).toBe("A-第2集");
    expect(failPlayRequests).toBe(1);
    await expect(stage).toContainText("已结束");
  } finally {
    sock.close();
  }
});

test("auto-next failure with no remaining sibling stops on the failed item and shows an error", async ({
  browser,
}) => {
  const alice = await newUserWithContext(browser, "anno");
  const page = alice.page;
  const code = await createPublicRoom(page, uniqueName("FailStop"));
  const hongguoItem = await createHongguoFile(page, code, {
    name: "A-第1集",
    dramaId: "hg-e2e-fail-drama",
    episodeId: "hg-e2e-fail-ep-1",
    duration: 90,
  });
  const files = await openManageFiles(page);
  await uploadWatchFile(page, "A-第0集", TONE);
  await expect(files.locator("li", { hasText: "A-第0集" }).first()).toBeVisible();

  let failPlayRequests = 0;
  await page.route("**/api/v1/hongguo/play*", (route) => {
    failPlayRequests += 1;
    return route.fulfill({
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "hongguo_upstream", message: "红果上游测试失败" },
      }),
    });
  });

  const token = await pageToken(page);
  const sock = await RoomSocket.connect(code, token);
  try {
    const stage = page.locator("[data-stf-stage]");
    await files
      .locator("li", { hasText: "A-第0集" })
      .getByRole("button", { name: "一起看", exact: true })
      .click();
    await expect(stage).toContainText("A-第0集");

    const failedState = await sock.waitForWatchState(
      (state) =>
        state?.source?.title === "A-第1集" &&
        state?.playback?.status === "idle" &&
        state?.autoNextSkipped === true,
      { timeout: 20_000 },
    );
    expect(failedState.state.source.fileId).toBe(hongguoItem.id);
    expect(failedState.state.source.autoNext).toBe(true);
    expect(failedState.state.playback.status).toBe("idle");

    // Player surfaces an error and does not keep re-reporting / reloading.
    await expect(stage.getByRole("alert")).toBeVisible({ timeout: 10_000 });
    await expect(stage.getByRole("alert")).toContainText(/红果|失败/);
    await page.waitForTimeout(1200);
    expect(failPlayRequests).toBe(1);
    expect(sock.currentWatchState().source.title).toBe("A-第1集");
  } finally {
    sock.close();
  }
});

test("autoNext.failed is exhausted after one skip: second failing source stops retrying and shows an error", async ({
  browser,
}) => {
  const alice = await newUserWithContext(browser, "anex");
  const page = alice.page;
  const code = await createPublicRoom(page, uniqueName("FailExhaust"));
  await createHongguoFile(page, code, {
    name: "A-第1集",
    dramaId: "hg-e2e-fail-drama",
    episodeId: "hg-e2e-fail-ep-1",
    duration: 90,
  });
  await createHongguoFile(page, code, {
    name: "A-第2集",
    dramaId: "hg-e2e-fail-drama",
    episodeId: "hg-e2e-fail-ep-2",
    duration: 90,
  });
  const files = await openManageFiles(page);
  await uploadWatchFile(page, "A-第0集", TONE);
  await expect(files.locator("li", { hasText: "A-第0集" }).first()).toBeVisible();

  let failPlayRequests = 0;
  await page.route("**/api/v1/hongguo/play*", (route) => {
    failPlayRequests += 1;
    return route.fulfill({
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "hongguo_upstream", message: "红果上游测试失败" },
      }),
    });
  });

  const token = await pageToken(page);
  const sock = await RoomSocket.connect(code, token);
  try {
    const stage = page.locator("[data-stf-stage]");
    await files
      .locator("li", { hasText: "A-第0集" })
      .getByRole("button", { name: "一起看", exact: true })
      .click();
    await expect(stage).toContainText("A-第0集");

    // First failure skips to A-第2集 (quota consumed).
    const skipped = await sock.waitForWatchState(
      (state) =>
        state?.source?.title === "A-第2集" &&
        state?.source?.autoNext === true &&
        state?.autoNextSkipped === true,
      { timeout: 20_000 },
    );
    expect(skipped.state.playback.status).toBe("playing");
    await expect(stage).toContainText("A-第2集");

    // Second failure is rejected with auto_next_exhausted; the server does not
    // advance further and the client stops after a single report per source.
    await expect.poll(() => failPlayRequests, { timeout: 15_000 }).toBe(2);
    await expect(stage.getByRole("alert")).toBeVisible({ timeout: 10_000 });
    await expect
      .poll(async () => await stage.getByRole("alert").innerText(), { timeout: 10_000 })
      .toMatch(/自动连播|跳过|红果|失败/);
    await page.waitForTimeout(1200);
    expect(failPlayRequests).toBe(2);
    const finalState = sock.currentWatchState();
    expect(finalState.source.title).toBe("A-第2集");
    expect(finalState.autoNextSkipped).toBe(true);
  } finally {
    sock.close();
  }
});

test("pasted links without fileId and live sources never auto-advance", async ({ browser }) => {
  const alice = await newUserWithContext(browser, "annonext");
  const page = alice.page;
  const code = await createPublicRoom(page, uniqueName("NoAuto"));
  const token = await pageToken(page);

  // Two playable siblings exist in the room root, so any wrong resolver call
  // would visibly advance to 第1集 / 第2集.
  const first = await apiJson(`/rooms/${code}/files/items`, {
    method: "POST",
    token,
    body: {
      name: "第1集",
      url: "https://example.com/ep1.mp4",
      mediaType: "vod",
      duration: 60,
      direct: false,
    },
  });
  expect(first.status).toBe(201);
  const second = await apiJson(`/rooms/${code}/files/items`, {
    method: "POST",
    token,
    body: {
      name: "第2集",
      url: "https://example.com/ep2.mp4",
      mediaType: "vod",
      duration: 60,
      direct: false,
    },
  });
  expect(second.status).toBe(201);

  const sock = await RoomSocket.connect(code, token);
  try {
    // 1) Manual source.set without a fileId (pasted link): ended goes idle, no auto-next.
    const setWatch = await sock.sendAction("stage", "set", { kind: "watch" });
    expect(setWatch.ok).toBe(true);
    const directSet = await sock.sendAction("stage", "source.set", {
      url: "https://example.com/pasted.mp4",
      kind: "vod",
      title: "直接粘贴链接",
      duration: 30,
    });
    expect(directSet.ok).toBe(true);
    // Wait for the start gate to release and the anchor to be in the past so a
    // natural `ended` is accepted by the server.
    await sock.waitForWatchState(
      (state) =>
        state?.source?.title === "直接粘贴链接" &&
        state?.playback?.status === "playing" &&
        state?.playback?.anchor?.serverTime <= Date.now() - 250,
      { timeout: 10_000 },
    );
    const beforeDirectEnd = sock.frameIndex;
    const endedDirect = await sock.sendAction("stage", "ended");
    expect(endedDirect.ok).toBe(true);
    await sock.waitForWatchState(
      (state) =>
        state?.source?.title === "直接粘贴链接" && state?.playback?.status === "idle",
      { timeout: 8_000, from: beforeDirectEnd },
    );
    await sleep(400);
    expect(sock.currentWatchState().source.title).toBe("直接粘贴链接");
    expect(sock.currentWatchState().source.fileId ?? "").toBe("");
    expect(sock.currentWatchState().playback.status).toBe("idle");

    // 2) Live source with a valid fileId: ended is a no-op (still playing, same source).
    const liveSet = await sock.sendAction("stage", "source.set", {
      url: "https://example.com/live.m3u8",
      kind: "live",
      title: "测试直播",
      fileId: first.data.id,
    });
    expect(liveSet.ok).toBe(true);
    await sock.waitForWatchState(
      (state) => state?.source?.title === "测试直播" && state?.source?.kind === "live",
      { timeout: 8_000 },
    );
    const beforeLiveEnd = sock.frameIndex;
    const endedLive = await sock.sendAction("stage", "ended");
    expect(endedLive.ok).toBe(true);
    await sleep(600);
    // Live ended is a no-op: the source and playing status stay untouched.
    expect(sock.currentWatchState().source.title).toBe("测试直播");
    expect(sock.currentWatchState().source.kind).toBe("live");
    expect(sock.currentWatchState().playback.status).toBe("playing");
    // The stage never switched to a sibling video item.
    const liveFrames = sock.frames
      .slice(beforeLiveEnd)
      .filter((f) => f.type === "activity.state" && f.payload?.channel === "stage");
    for (const frame of liveFrames) {
      expect(frame.payload?.state?.source?.title).toBe("测试直播");
    }

    // 3) Manual source.set resets auto-next flags even with a fileId.
    const vodSet = await sock.sendAction("stage", "source.set", {
      url: "https://example.com/ep1.mp4",
      kind: "vod",
      title: "第1集",
      duration: 60,
      fileId: first.data.id,
    });
    expect(vodSet.ok).toBe(true);
    const manualState = await sock.waitForWatchState(
      (state) => state?.source?.title === "第1集",
      { timeout: 8_000 },
    );
    expect(manualState.state.source.autoNext ?? false).toBe(false);
    expect(manualState.state.autoNextSkipped ?? false).toBe(false);

    // 4) autoNext.failed on a non-auto-next source is rejected with no_auto_next.
    const rejected = await sock.sendAction("stage", "autoNext.failed", {
      fileId: first.data.id,
    });
    expect(rejected.ok).toBe(false);
    expect(rejected.code).toBe("no_auto_next");
  } finally {
    sock.close();
  }
});

test("Hongguo source.set and file validation errors follow the protocol contract", async ({
  browser,
}) => {
  const alice = await newUserWithContext(browser, "hgcontract");
  const page = alice.page;
  const code = await createPublicRoom(page, uniqueName("HgContract"));
  const token = await pageToken(page);

  const DRAMA_ID = "hg-e2e-drama";
  const EP_ID = "hg-e2e-ep-1";
  const CANONICAL = canonicalPageUrl(DRAMA_ID, EP_ID);

  // HTTP validation on the Hongguo endpoints.
  const config = await apiJson("/hongguo/config", { token });
  expect(config.status).toBe(200);
  expect(config.data).toEqual({ enabled: true });

  const unauth = await apiJson("/hongguo/config");
  expect(unauth.status).toBe(401);
  expect(unauth.data.error.code).toBe("unauthenticated");

  const searchNoQ = await apiJson("/hongguo/search", { token });
  expect(searchNoQ.status).toBe(400);
  expect(searchNoQ.data.error.code).toBe("invalid_input");
  const searchLink = await apiJson(
    `/hongguo/search?q=${encodeURIComponent("看看 https://example.com/x")}`,
    { token },
  );
  expect(searchLink.status).toBe(400);
  expect(searchLink.data.error.code).toBe("invalid_input");
  const badPage = await apiJson(
    `/hongguo/search?q=${encodeURIComponent("重生")}&page=51`,
    { token },
  );
  expect(badPage.status).toBe(400);
  expect(badPage.data.error.code).toBe("invalid_input");

  const episodesBad = await apiJson("/hongguo/episodes?dramaId=bad%20id", { token });
  expect(episodesBad.status).toBe(400);
  expect(episodesBad.data.error.code).toBe("invalid_input");
  // Unknown drama/episode ids map to 404 hongguo_not_found.
  const episodesUnknown = await apiJson(
    "/hongguo/episodes?dramaId=nonexistent-e2e-id-000",
    { token },
  );
  expect(episodesUnknown.status).toBe(404);
  expect(episodesUnknown.data.error.code).toBe("hongguo_not_found");

  const playInvalid = await apiJson(
    `/hongguo/play?dramaId=${encodeURIComponent("bad id")}&episodeId=${EP_ID}`,
    { token },
  );
  expect(playInvalid.status).toBe(400);
  expect(playInvalid.data.error.code).toBe("invalid_input");
  const playBad = await apiJson(`/hongguo/play?dramaId=${DRAMA_ID}`, { token });
  expect(playBad.status).toBe(400);
  expect(playBad.data.error.code).toBe("invalid_input");
  const playUnknownDrama = await apiJson(
    "/hongguo/play?dramaId=nonexistent-e2e-id-000&episodeId=ep-1",
    { token },
  );
  expect(playUnknownDrama.status).toBe(404);
  expect(playUnknownDrama.data.error.code).toBe("hongguo_not_found");

  // An existing real drama with an unknown episode also yields 404.
  let existingDramaId = "7708716947684215833";
  try {
    const real = await fetchHongguoSearchWithRetry(token, "重生", 1);
    if (real.items?.[0]?.id) existingDramaId = real.items[0].id;
  } catch (err) {
    test.info().annotations.push({
      type: "real-upstream",
      description: `existing drama lookup failed, using fallback id: ${
        err instanceof Error ? err.message : String(err)
      }`,
    });
  }
  const playUnknownEpisode = await apiJson(
    `/hongguo/play?dramaId=${encodeURIComponent(existingDramaId)}&episodeId=ep-does-not-exist`,
    { token },
  );
  expect(playUnknownEpisode.status).toBe(404);
  expect(playUnknownEpisode.data.error.code).toBe("hongguo_not_found");

  // Locked episodes are rejected by the provider without touching the upstream.
  const playLocked = await apiJson(
    `/hongguo/play?dramaId=${DRAMA_ID}&episodeId=locked-6`,
    { token },
  );
  expect(playLocked.status).toBe(400);
  expect(playLocked.data.error.code).toBe("hongguo_locked");

  // File creation validation for source=hongguo (no row is persisted on error).
  const baseItem = {
    name: "红果短剧 第1集",
    mediaType: "vod",
    url: CANONICAL,
    duration: 120,
    direct: false,
    source: "hongguo",
    hongguoDramaId: DRAMA_ID,
    hongguoEpisodeId: EP_ID,
  };
  const invalidCases: Array<[string, Record<string, unknown>]> = [
    ["missing drama id", { ...baseItem, hongguoDramaId: undefined }],
    ["invalid episode id", { ...baseItem, hongguoEpisodeId: "bad id" }],
    ["live media type", { ...baseItem, mediaType: "live" }],
    ["direct true", { ...baseItem, direct: true }],
  ];
  for (const [label, body] of invalidCases) {
    const res = await apiJson(`/rooms/${code}/files/items`, {
      method: "POST",
      token,
      body,
    });
    expect(res.status, label).toBe(400);
    expect(res.data.error?.code, label).toBeTruthy();
  }
  const afterInvalid = await apiJson(`/rooms/${code}/files`, { token });
  expect(afterInvalid.data.items).toHaveLength(0);

  // The server always stores the canonical page URL and never persists a
  // resolved playback address supplied by the caller.
  for (const suppliedUrl of [
    "https://media.hongguo.mock/drama/hg-1001/hg-1001-ep-1.m3u8",
    "",
  ]) {
    const created = await apiJson(`/rooms/${code}/files/items`, {
      method: "POST",
      token,
      body: { ...baseItem, name: `规范化 URL ${suppliedUrl ? "a" : "b"}`, url: suppliedUrl },
    });
    expect(created.status).toBe(201);
    expect(created.data.url).toBe(CANONICAL);
  }
  const storedRes = await apiJson(`/rooms/${code}/files`, { token });
  const storedHongguo = (storedRes.data.items as any[]).filter((f) =>
    String(f.name).startsWith("规范化 URL"),
  );
  expect(storedHongguo).toHaveLength(2);
  for (const item of storedHongguo) {
    expect(item.url).toBe(CANONICAL);
  }
  expect(JSON.stringify(storedRes.data)).not.toContain("media.hongguo.mock");

  // source.set Hongguo validation via WebSocket.
  const sock = await RoomSocket.connect(code, token);
  try {
    expect((await sock.sendAction("stage", "set", { kind: "watch" })).ok).toBe(true);
    const live = await sock.sendAction("stage", "source.set", {
      url: CANONICAL,
      kind: "live",
      source: "hongguo",
      dramaId: DRAMA_ID,
      episodeId: EP_ID,
    });
    expect(live.ok).toBe(false);
    expect(live.code).toBe("invalid_kind");

    const missing = await sock.sendAction("stage", "source.set", {
      url: CANONICAL,
      kind: "vod",
      source: "hongguo",
      dramaId: DRAMA_ID,
    });
    expect(missing.ok).toBe(false);
    expect(missing.code).toBe("invalid_hongguo");

    // Hongguo sources can never be direct-play; the server rejects direct=true
    // with invalid_hongguo and leaves the published state untouched.
    const framesBeforeDirect = sock.frameIndex;
    const directTrue = await sock.sendAction("stage", "source.set", {
      url: CANONICAL,
      kind: "vod",
      source: "hongguo",
      dramaId: DRAMA_ID,
      episodeId: EP_ID,
      direct: true,
    });
    expect(directTrue.ok).toBe(false);
    expect(directTrue.code).toBe("invalid_hongguo");
    expect(sock.currentWatchState()?.source?.url ?? "").toBe("");
    const framesAfterDirect = sock.frames
      .slice(framesBeforeDirect)
      .filter((f) => f.type === "activity.state" && f.payload?.channel === "stage");
    expect(framesAfterDirect).toHaveLength(0);

    const badFileId = await sock.sendAction("stage", "source.set", {
      url: "https://example.com/a.mp4",
      kind: "vod",
      fileId: "not-a-uuid",
    });
    expect(badFileId.ok).toBe(false);
    expect(badFileId.code).toBe("invalid_file_id");

    const valid = await sock.sendAction("stage", "source.set", {
      url: CANONICAL,
      kind: "vod",
      title: `红果短剧 第1集`,
      duration: 120,
      direct: false,
      source: "hongguo",
      dramaId: DRAMA_ID,
      episodeId: EP_ID,
    });
    expect(valid.ok).toBe(true);
    const state = await sock.waitForWatchState(
      (s) => s?.source?.source === "hongguo",
      { timeout: 8_000 },
    );
    expect(state.state.source).toMatchObject({
      source: "hongguo",
      dramaId: DRAMA_ID,
      episodeId: EP_ID,
      kind: "vod",
      title: "红果短剧 第1集",
      duration: 120,
    });
    expect(state.state.source.direct ?? false).toBe(false);
    expect(state.state.source.autoNext ?? false).toBe(false);
  } finally {
    sock.close();
  }
});

// ---------------------------------------------------------------------------
// Hongguo SMS login binding (QR login intentionally removed)
// ---------------------------------------------------------------------------

test("Hongguo binding card offers SMS login only and opens the SMS panel", async ({
  browser,
}) => {
  const alice = await newUserWithContext(browser, "hgbindui");
  const page = alice.page;
  await page.goto("/settings?tab=bindings");

  const bindings = page.locator("[data-stf-bindings]");
  await expect(bindings).toBeVisible();
  const card = page.locator('[data-stf-binding="hongguo"]');
  await expect(card).toBeVisible();
  await expect(card).toContainText("红果短剧");
  await expect(card).toContainText("未绑定");
  await expect(card.getByRole("button", { name: "扫码绑定", exact: true })).toHaveCount(0);

  const qrRequests: string[] = [];
  page.on("request", (req) => {
    try {
      const u = new URL(req.url());
      if (u.pathname.includes("/bindings/hongguo/qr")) qrRequests.push(u.pathname);
    } catch {
      // ignore
    }
  });

  const smsButton = card.getByRole("button", { name: "手机验证码登录", exact: true });
  await expect(smsButton).toBeEnabled();
  await smsButton.click();

  const smsPanel = bindings.locator("[data-stf-hongguo-sms]");
  await expect(smsPanel).toBeVisible();
  await expect(smsPanel.locator("#hongguo-sms-mobile")).toBeVisible();
  await expect(smsPanel.locator("#hongguo-sms-code")).toBeVisible();
  expect(qrRequests).toHaveLength(0);

  await smsPanel.getByRole("button", { name: "取消", exact: true }).click();
  await expect(smsPanel).toHaveCount(0);
  await expect(smsButton).toBeEnabled();
});

test("Hongguo QR binding API is disabled while list and delete remain available", async () => {
  const token = await registerViaApi(uniqueName("hgbindapi"));

  // Unauthenticated requests are rejected.
  const unauth = await apiJson("/auth/me/bindings/hongguo/qr", { method: "POST" });
  expect(unauth.status).toBe(401);
  expect(unauth.data.error.code).toBe("unauthenticated");

  // QR login is not available for Hongguo.
  const start = await apiJsonWithToken("/auth/me/bindings/hongguo/qr", token, {
    method: "POST",
  });
  expect(start.status).toBe(400);
  expect(start.data.error.code).toBe("invalid_platform");

  // Binding list stays empty / has no Hongguo entry for an unbound user.
  const list = await apiJsonWithToken<{ items: any[] }>("/auth/me/bindings", token);
  expect(list.status).toBe(200);
  expect(Array.isArray(list.data.items)).toBe(true);
  expect(list.data.items.some((b) => b.platform === "hongguo")).toBe(false);

  // Deleting an unbound platform reports not_bound.
  const del = await apiJsonWithToken("/auth/me/bindings/hongguo", token, {
    method: "DELETE",
  });
  expect(del.status).toBe(404);
  expect(del.data.error.code).toBe("not_bound");

  // Unsupported platform ids are rejected.
  const badPlatform = await apiJsonWithToken("/auth/me/bindings/douyin/qr", token, {
    method: "POST",
  });
  expect(badPlatform.status).toBe(400);
  expect(badPlatform.data.error.code).toBe("invalid_platform");
});
