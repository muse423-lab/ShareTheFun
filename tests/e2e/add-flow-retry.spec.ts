import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { cleanupTestRooms, FIXTURES } from "./helpers";
import {
  biliResolveResponse,
  biliVideoSearchItem,
  folderRow,
  fulfillJson,
  mockBilibiliApis,
  mockHongguoApis,
  mockNeteaseSearch,
  neteaseSong,
  openAddDialog,
  openManageFiles,
  roomFiles,
  routePath,
  selectFilesCategory,
  setupRoom,
  sleep,
} from "./flow-helpers";

test.afterEach(async () => {
  await cleanupTestRooms();
});

const TONE = resolve(FIXTURES, "tone.wav");
const SAMPLE_LRC = resolve(FIXTURES, "sample.lrc");

test("Bilibili batch partial failure keeps successes, reports summary, retries only the failed item into the same folder (BT-03..BT-05, BT-08, BT-11, BT-12)", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const { page, code, token } = await setupRoom(browser, "retrybili");
  await mockBilibiliApis(page, {
    searchItems: [biliVideoSearchItem(1), biliVideoSearchItem(2), biliVideoSearchItem(3)],
    resolve: (input) => biliResolveResponse(input, `解析 ${input}`),
  });
  const posted: any[] = [];
  let itemAttempts = 0;
  await routePath(page, `/api/v1/rooms/${code}/files/items`, async (_url, route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    itemAttempts += 1;
    const body = route.request().postDataJSON();
    posted.push(body);
    if (itemAttempts === 2) {
      await fulfillJson(route, 500, {
        error: { code: "internal_error", message: "第二条失败" },
      });
      return;
    }
    await route.continue();
  });

  const files = await openManageFiles(page);
  const dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "B站视频", exact: true }).click();
  await dialog.locator("#file-add-url").fill("批量");
  await dialog.getByRole("button", { name: "解析/搜索", exact: true }).click();
  const search = dialog.locator("[data-stf-bili-search]");
  await expect(search).toBeVisible();
  const keys = ["BV1aa411c701", "BV1aa411c702", "BV1aa411c703"];
  for (const bvid of keys) {
    await search.locator(`[data-stf-search-row="video:${bvid}"] input[type="checkbox"]`).check();
  }
  // Per-item direct override on the second (failing) item must survive retry.
  await search.locator(`[data-stf-bili-search-mode="video:${keys[1]}"]`).click();
  await expect(
    search.locator(`[data-stf-bili-search-mode="video:${keys[1]}"]`),
  ).toHaveText("直连");
  await dialog.getByRole("button", { name: "添加所选（3）", exact: true }).click();

  const alert = dialog.getByRole("alert");
  await expect(alert).toContainText("成功添加 2 项，1 项添加失败：第二条失败");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "添加所选（1）", exact: true })).toBeEnabled();
  expect(itemAttempts).toBe(3);
  expect(posted.map((body) => body.name)).toEqual([
    "01 B站视频 1",
    "02 B站视频 2",
    "03 B站视频 3",
  ]);
  expect(posted.map((body) => body.direct)).toEqual([false, true, false]);
  expect(new Set(posted.map((body) => body.parentId)).size).toBe(1);
  // Search rows: succeeded items are unchecked, the failed one stays selected.
  await expect(
    search.locator(`[data-stf-search-row="video:${keys[0]}"] input[type="checkbox"]`),
  ).not.toBeChecked();
  await expect(
    search.locator(`[data-stf-search-row="video:${keys[1]}"] input[type="checkbox"]`),
  ).toBeChecked();
  await expect(
    search.locator(`[data-stf-search-row="video:${keys[2]}"] input[type="checkbox"]`),
  ).not.toBeChecked();

  let all = await roomFiles(token, code);
  let folders = all.filter((f) => f.kind === "folder");
  expect(folders).toHaveLength(1);
  const folder = folders[0];
  expect(folder).toMatchObject({ name: "批量", category: "watch", parentId: null });
  expect(posted.every((body) => body.parentId === folder.id)).toBe(true);
  let items = all.filter((f) => f.kind === "item");
  expect(items).toHaveLength(2);
  for (const item of items) {
    expect(item.parentId).toBe(folder.id);
    expect(item).toMatchObject({ source: "bilibili", category: "watch", mediaType: "vod" });
  }
  await expect(folderRow(files, "批量")).toBeVisible();

  // Retry: only the failed item is posted, still into the remembered folder.
  await dialog.getByRole("button", { name: "添加所选（1）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 20_000 });
  expect(itemAttempts).toBe(4);
  expect(posted[3]).toMatchObject({
    name: "02 B站视频 2",
    parentId: folder.id,
    direct: true,
    source: "bilibili",
    bvid: keys[1],
  });
  all = await roomFiles(token, code);
  folders = all.filter((f) => f.kind === "folder");
  expect(folders).toHaveLength(1);
  expect(folders[0].id).toBe(folder.id);
  items = all.filter((f) => f.kind === "item");
  expect(items).toHaveLength(3);
  expect(items.map((f) => f.name).sort()).toEqual([
    "01 B站视频 1",
    "02 B站视频 2",
    "03 B站视频 3",
  ]);
  for (const item of items) expect(item.parentId).toBe(folder.id);
  const retried = items.find((f) => f.name === "02 B站视频 2");
  expect(retried).toMatchObject({ direct: true, bvid: keys[1] });
});

test("folder creation failure blocks all item requests and retry creates the folder once (FL-10, BT-13)", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const { page, code, token } = await setupRoom(browser, "retryfolder");
  await mockNeteaseSearch(page, () => ({
    items: [
      { kind: "song", song: neteaseSong(201, "歌一", "歌手一") },
      { kind: "song", song: neteaseSong(202, "歌二", "歌手二") },
    ],
    page: 1,
    hasMore: false,
  }));
  let folderAttempts = 0;
  let itemPosts = 0;
  await routePath(page, `/api/v1/rooms/${code}/files/folders`, async (_url, route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    folderAttempts += 1;
    if (folderAttempts === 1) {
      await fulfillJson(route, 500, {
        error: { code: "internal_error", message: "文件夹创建失败" },
      });
      return;
    }
    await route.continue();
  });
  await routePath(page, `/api/v1/rooms/${code}/files/items`, async (url, route) => {
    if (route.request().method() === "POST") itemPosts += 1;
    await route.continue();
  });

  await openManageFiles(page);
  await selectFilesCategory(page, "一起听");
  const dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "网易云音乐", exact: true }).click();
  await dialog.locator("#file-add-url").fill("周杰伦");
  await dialog.getByRole("button", { name: "解析", exact: true }).click();
  const panel = dialog.locator("[data-stf-netease-search]");
  await expect(panel).toBeVisible();
  await panel.locator('[data-stf-search-row="歌一"] input[type="checkbox"]').check();
  await panel.locator('[data-stf-search-row="歌二"] input[type="checkbox"]').check();
  await dialog.getByRole("button", { name: "添加所选（2）", exact: true }).click();

  await expect(dialog.getByRole("alert")).toHaveText("文件夹创建失败");
  await expect(dialog).toBeVisible();
  expect(folderAttempts).toBe(1);
  expect(itemPosts).toBe(0);
  await expect(dialog.getByRole("button", { name: "添加所选（2）", exact: true })).toBeEnabled();
  await expect(
    panel.locator('[data-stf-search-row="歌一"] input[type="checkbox"]'),
  ).toBeChecked();
  await expect(
    panel.locator('[data-stf-search-row="歌二"] input[type="checkbox"]'),
  ).toBeChecked();
  let all = await roomFiles(token, code);
  expect(all).toEqual([]);

  await dialog.getByRole("button", { name: "添加所选（2）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 20_000 });
  expect(folderAttempts).toBe(2);
  expect(itemPosts).toBe(2);
  all = await roomFiles(token, code);
  expect(all.filter((f) => f.kind === "folder")).toHaveLength(1);
  const folder = all.find((f) => f.kind === "folder");
  expect(folder).toMatchObject({ name: "周杰伦", category: "listen", parentId: null });
  const items = all.filter((f) => f.kind === "item");
  expect(items).toHaveLength(2);
  expect(items.map((f) => f.name).sort()).toEqual([
    "01 歌一 - 歌手一",
    "02 歌二 - 歌手二",
  ]);
  for (const item of items) expect(item.parentId).toBe(folder.id);
});

test("single creation failure shows the original error and retains input; add-and-play failure never duplicates (BT-01, BT-07)", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const { page, code, token } = await setupRoom(browser, "retrysingle");
  await mockBilibiliApis(page, {
    searchItems: [biliVideoSearchItem(1)],
    resolve: (input) => biliResolveResponse(input, "单条视频"),
  });
  await page.route(
    (url) => url.pathname === "/api/v1/bilibili/play",
    (route) =>
      fulfillJson(route, 502, {
        error: { code: "bilibili_upstream", message: "测试播放失败" },
      }),
  );
  let failMessage: string | null = "原始错误：链接无效";
  const bodies: any[] = [];
  await routePath(page, `/api/v1/rooms/${code}/files/items`, async (_url, route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    const body = route.request().postDataJSON();
    bodies.push(body);
    if (failMessage) {
      await fulfillJson(route, 400, {
        error: { code: "invalid_url", message: failMessage },
      });
      return;
    }
    await route.continue();
  });

  const files = await openManageFiles(page);
  await selectFilesCategory(page, "一起看");

  // Single link failure: dialog stays open, error is the server message, input retained.
  let dialog = await openAddDialog(page);
  await dialog.locator("#file-add-name").fill("链接视频");
  await dialog.locator("#file-add-url").fill("https://example.com/a.mp4");
  await dialog.getByRole("button", { name: "添加媒体", exact: true }).click();
  await expect(dialog.getByRole("alert")).toHaveText("原始错误：链接无效");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("#file-add-name")).toHaveValue("链接视频");
  await expect(dialog.locator("#file-add-url")).toHaveValue("https://example.com/a.mp4");
  expect(await roomFiles(token, code)).toEqual([]);

  failMessage = null;
  await dialog.getByRole("button", { name: "添加媒体", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(bodies).toHaveLength(2);
  expect(bodies[1]).toMatchObject({
    name: "链接视频",
    url: "https://example.com/a.mp4",
    parentId: null,
    mediaType: "vod",
  });

  // Single add-and-play failure: error shown, dialog open, nothing created, playback unchanged.
  failMessage = "单条创建失败";
  dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "B站视频", exact: true }).click();
  await dialog.locator("#file-add-url").fill("单条搜索");
  await dialog.getByRole("button", { name: "解析/搜索", exact: true }).click();
  const search = dialog.locator("[data-stf-bili-search]");
  await expect(search).toBeVisible();
  const row = search.locator('[data-stf-search-row="video:BV1aa411c701"]');
  await row.getByRole("button", { name: "添加并播放", exact: true }).click();
  await expect(dialog.getByRole("alert")).toHaveText("单条创建失败");
  await expect(dialog).toBeVisible();
  let all = await roomFiles(token, code);
  expect(all).toHaveLength(1);
  expect(all[0].name).toBe("链接视频");

  failMessage = null;
  await row.getByRole("button", { name: "添加并播放", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 20_000 });
  await sleep(300);
  all = await roomFiles(token, code);
  expect(all).toHaveLength(2);
  const bili = all.find((f) => f.source === "bilibili");
  expect(bili).toMatchObject({
    name: "B站视频 1",
    parentId: null,
    category: "watch",
    mediaType: "vod",
    bvid: "BV1aa411c701",
    direct: false,
  });
  expect(all.filter((f) => f.name === "B站视频 1")).toHaveLength(1);
  // Playback failure did not create a duplicate item.
  await sleep(500);
  expect((await roomFiles(token, code)).filter((f) => f.source === "bilibili")).toHaveLength(1);
  // The file tree refreshed with the successful entries.
  await expect(files.locator("li", { hasText: "链接视频" }).first()).toBeVisible();
  await expect(files.locator("li", { hasText: "B站视频 1" }).first()).toBeVisible();
});

test("upload batch partial failure retries only failed files and keeps the shared audio/lyric name (BT-09)", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const tone = readFileSync(TONE);
  const lyricText = readFileSync(SAMPLE_LRC);

  // ---- Watch multi-file upload ----
  const watch = await setupRoom(browser, "retryupw");
  let watchFailArmed = true;
  let watchItemPosts = 0;
  await routePath(watch.page, `/api/v1/rooms/${watch.code}/files/items`, async (_url, route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    watchItemPosts += 1;
    if (watchFailArmed && watchItemPosts === 2) {
      watchFailArmed = false;
      await fulfillJson(route, 500, {
        error: { code: "internal_error", message: "第二个上传失败" },
      });
      return;
    }
    await route.continue();
  });
  let watchRelayPosts = 0;
  watch.page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname === `/api/v1/rooms/${watch.code}/relay`
    ) {
      watchRelayPosts += 1;
    }
  });
  await openManageFiles(watch.page);
  let dialog = await openAddDialog(watch.page);
  await dialog.getByRole("button", { name: "上传视频", exact: true }).click();
  await dialog.locator('input[type="file"]').setInputFiles([
    { name: "a.wav", mimeType: "audio/wav", buffer: tone },
    { name: "b.wav", mimeType: "audio/wav", buffer: tone },
  ]);
  // Multiple files each use their own filename, so the shared name field hides.
  await expect(dialog.locator("#file-add-name")).toHaveCount(0);
  await dialog.getByRole("button", { name: "上传并添加", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "成功添加 1 项，1 项添加失败：第二个上传失败",
  );
  await expect(dialog).toBeVisible();
  expect(watchItemPosts).toBe(2);
  let watchFiles = await roomFiles(watch.token, watch.code);
  expect(watchFiles.map((f) => f.name)).toEqual(["a"]);
  expect(watchFiles[0]).toMatchObject({ kind: "item", parentId: null, category: "watch" });
  // Failed file remains selected in the upload tab.
  await expect(dialog).toContainText("b.wav");

  await dialog.getByRole("button", { name: "上传并添加", exact: true }).click();
  await expect(watch.page.getByRole("dialog")).toHaveCount(0, { timeout: 25_000 });
  expect(watchItemPosts).toBe(3);
  expect(watchRelayPosts).toBe(3);
  watchFiles = await roomFiles(watch.token, watch.code);
  expect(watchFiles.map((f) => f.name).sort()).toEqual(["a", "b"]);
  expect(watchFiles.filter((f) => f.name === "a")).toHaveLength(1);

  // ---- Listen audio + lyric shared name partial failure ----
  const listen = await setupRoom(browser, "retryupl");
  let listenFailArmed = true;
  let listenItemPosts = 0;
  await routePath(listen.page, `/api/v1/rooms/${listen.code}/files/items`, async (_url, route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    listenItemPosts += 1;
    if (listenFailArmed && listenItemPosts === 2) {
      listenFailArmed = false;
      await fulfillJson(route, 500, {
        error: { code: "internal_error", message: "歌词失败" },
      });
      return;
    }
    await route.continue();
  });
  let listenRelayPosts = 0;
  listen.page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname === `/api/v1/rooms/${listen.code}/relay`
    ) {
      listenRelayPosts += 1;
    }
  });
  await openManageFiles(listen.page);
  await selectFilesCategory(listen.page, "一起听");
  dialog = await openAddDialog(listen.page);
  await dialog.getByRole("button", { name: "上传音频", exact: true }).click();
  await dialog.locator("#file-add-name").fill("共享歌曲");
  await dialog.locator("[data-stf-file-audio-input]").setInputFiles({
    name: "tone.wav",
    mimeType: "audio/wav",
    buffer: tone,
  });
  await dialog.locator("[data-stf-file-lyric-input]").setInputFiles({
    name: "sample.lrc",
    mimeType: "text/plain",
    buffer: lyricText,
  });
  await dialog.getByRole("button", { name: "上传并添加", exact: true }).click();

  await expect(dialog.getByRole("alert")).toContainText(
    "成功添加 1 项，1 项添加失败：歌词失败",
  );
  await expect(dialog).toBeVisible();
  expect(listenItemPosts).toBe(2);
  await expect(dialog.locator("#file-add-name")).toHaveValue("共享歌曲");
  await expect(dialog).toContainText("sample.lrc");
  let listenFiles = await roomFiles(listen.token, listen.code);
  expect(listenFiles).toHaveLength(1);
  expect(listenFiles[0]).toMatchObject({
    name: "共享歌曲",
    mediaType: "audio",
    parentId: null,
    category: "listen",
  });

  await dialog.getByRole("button", { name: "上传并添加", exact: true }).click();
  await expect(listen.page.getByRole("dialog")).toHaveCount(0, { timeout: 25_000 });
  expect(listenItemPosts).toBe(3);
  expect(listenRelayPosts).toBe(3);
  listenFiles = await roomFiles(listen.token, listen.code);
  expect(listenFiles).toHaveLength(2);
  const audio = listenFiles.find((f) => f.mediaType === "audio");
  const lyric = listenFiles.find((f) => f.mediaType === "lyric");
  expect(audio).toMatchObject({ name: "共享歌曲", parentId: null });
  expect(lyric).toMatchObject({ name: "共享歌曲", parentId: null });
  expect(listenFiles.filter((f) => f.mediaType === "audio")).toHaveLength(1);
});

test("IPTV partial failure keeps failed channel selected and retries only it (BT-08, BT-11, FL-06)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { page, code, token } = await setupRoom(browser, "retryiptv");
  const channels = [
    { name: "频道甲", url: "https://example.com/a.m3u8", group: "组" },
    { name: "频道乙", url: "https://example.com/b.m3u8", group: "组" },
    { name: "频道丙", url: "https://example.com/c.m3u8", group: "组" },
    { name: "频道丁", url: "https://example.com/d.m3u8", group: "组" },
  ];
  await page.route(
    (url) => url.pathname === "/api/v1/iptv/channels",
    (route) =>
      fulfillJson(route, 200, { items: channels, total: channels.length, groups: ["组"] }),
  );
  let itemAttempts = 0;
  const posted: any[] = [];
  await routePath(page, `/api/v1/rooms/${code}/files/items`, async (_url, route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    itemAttempts += 1;
    const body = route.request().postDataJSON();
    posted.push(body);
    if (itemAttempts === 2) {
      await fulfillJson(route, 500, {
        error: { code: "internal_error", message: "IPTV第二条失败" },
      });
      return;
    }
    await route.continue();
  });

  await openManageFiles(page);
  await selectFilesCategory(page, "一起看");
  const dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "IPTV 直播", exact: true }).click();
  const panel = dialog.locator("[data-stf-iptv-panel]");
  const rows = panel.locator('[data-stf-iptv-row="true"]');
  await expect(rows).toHaveCount(4);
  for (const channel of channels.slice(0, 3)) {
    await rows.filter({ hasText: channel.name }).locator('input[type="checkbox"]').check();
  }
  await dialog.getByRole("button", { name: "添加所选（3）", exact: true }).click();

  await expect(dialog.getByRole("alert")).toContainText(
    "成功添加 2 项，1 项添加失败：IPTV第二条失败",
  );
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "添加所选（1）", exact: true })).toBeEnabled();
  expect(itemAttempts).toBe(3);
  await expect(
    rows.filter({ hasText: "频道甲" }).locator('input[type="checkbox"]'),
  ).not.toBeChecked();
  await expect(
    rows.filter({ hasText: "频道乙" }).locator('input[type="checkbox"]'),
  ).toBeChecked();
  await expect(
    rows.filter({ hasText: "频道丙" }).locator('input[type="checkbox"]'),
  ).not.toBeChecked();
  let all = await roomFiles(token, code);
  expect(all.filter((f) => f.kind === "item")).toHaveLength(2);
  expect(all.filter((f) => f.kind === "folder")).toEqual([]);

  await dialog.getByRole("button", { name: "添加所选（1）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 20_000 });
  expect(itemAttempts).toBe(4);
  expect(posted[3]).toMatchObject({
    name: "频道乙",
    url: "https://example.com/b.m3u8",
    parentId: null,
    mediaType: "live",
  });
  all = await roomFiles(token, code);
  expect(all.filter((f) => f.kind === "folder")).toEqual([]);
  const items = all.filter((f) => f.kind === "item");
  expect(items).toHaveLength(3);
  for (const item of items) {
    expect(item).toMatchObject({ parentId: null, mediaType: "live", category: "watch" });
  }
});

test("Hongguo batch partial failure uses 集 summary and retries the failed episode into its drama folder (BT-03, BT-05, BT-12)", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const { page, code, token } = await setupRoom(browser, "retryhg");
  await mockHongguoApis(page, {
    enabled: true,
    dramas: [{ id: "mock-hg-1", title: "回调剧", totalEpisodes: 2 }],
    episodes: {
      "mock-hg-1": {
        episodes: [
          { id: "mock-hg-e1", number: 1, duration: 60, locked: false },
          { id: "mock-hg-e2", number: 2, duration: 61, locked: false },
        ],
      },
    },
  });
  let itemAttempts = 0;
  const posted: any[] = [];
  await routePath(page, `/api/v1/rooms/${code}/files/items`, async (_url, route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    itemAttempts += 1;
    posted.push(route.request().postDataJSON());
    if (itemAttempts === 2) {
      await fulfillJson(route, 500, {
        error: { code: "internal_error", message: "红果第二集失败" },
      });
      return;
    }
    await route.continue();
  });

  await openManageFiles(page);
  await selectFilesCategory(page, "一起看");
  const dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "红果短剧", exact: true }).click();
  const panel = dialog.locator("[data-stf-hongguo-search]");
  await expect(panel).toBeVisible();
  await panel.locator("#file-add-hongguo-query").fill("测试");
  await panel.getByRole("button", { name: "搜索", exact: true }).click();
  const card = panel.locator('[data-stf-hongguo-drama="mock-hg-1"]');
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: /查看剧集/ }).click();
  const rows = card.locator("[data-stf-hongguo-episode]");
  await expect(rows).toHaveCount(2);
  await card.locator('[data-stf-hongguo-episode="mock-hg-1:mock-hg-e1"] input[type="checkbox"]').check();
  await card.locator('[data-stf-hongguo-episode="mock-hg-1:mock-hg-e2"] input[type="checkbox"]').check();
  await dialog.getByRole("button", { name: "添加所选（2）", exact: true }).click();

  await expect(dialog.getByRole("alert")).toContainText(
    "成功添加 1 集，1 集添加失败：红果第二集失败",
  );
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "添加所选（1）", exact: true })).toBeEnabled();
  expect(itemAttempts).toBe(2);
  expect(
    await card
      .locator('[data-stf-hongguo-episode="mock-hg-1:mock-hg-e1"] input[type="checkbox"]')
      .isChecked(),
  ).toBe(false);
  expect(
    await card
      .locator('[data-stf-hongguo-episode="mock-hg-1:mock-hg-e2"] input[type="checkbox"]')
      .isChecked(),
  ).toBe(true);
  let all = await roomFiles(token, code);
  let folders = all.filter((f) => f.kind === "folder");
  expect(folders).toHaveLength(1);
  const folder = folders[0];
  expect(folder).toMatchObject({ name: "回调剧", parentId: null, category: "watch" });
  let items = all.filter((f) => f.kind === "item");
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({
    name: "回调剧 第1集",
    parentId: folder.id,
    source: "hongguo",
    direct: false,
  });

  await dialog.getByRole("button", { name: "添加所选（1）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 20_000 });
  expect(itemAttempts).toBe(3);
  expect(posted[2]).toMatchObject({
    name: "回调剧 第2集",
    parentId: folder.id,
    source: "hongguo",
    direct: false,
    hongguoDramaId: "mock-hg-1",
    hongguoEpisodeId: "mock-hg-e2",
  });
  all = await roomFiles(token, code);
  folders = all.filter((f) => f.kind === "folder");
  expect(folders).toHaveLength(1);
  expect(folders[0].id).toBe(folder.id);
  items = all.filter((f) => f.kind === "item");
  expect(items).toHaveLength(2);
  for (const item of items) {
    expect(item.parentId).toBe(folder.id);
    expect(item).toMatchObject({ source: "hongguo", direct: false });
  }
  expect(items.map((f) => f.name).sort()).toEqual(["回调剧 第1集", "回调剧 第2集"]);
});
