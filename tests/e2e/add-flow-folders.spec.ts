import { expect, test } from "@playwright/test";
import { resolve } from "node:path";

import { cleanupTestRooms, FIXTURES } from "./helpers";
import {
  biliResolveResponse,
  biliVideoSearchItem,
  createFolderApi,
  folderRow,
  installMockRoomFiles,
  mockBilibiliApis,
  mockCloudStorageApis,
  mockHongguoApis,
  mockNeteaseSearch,
  mockQqApis,
  neteaseSong,
  openAddDialog,
  openManageFiles,
  qqSong,
  roomFiles,
  selectFilesCategory,
  setupRoom,
  sleep,
  uploadWatchFile,
} from "./flow-helpers";

test.afterEach(async () => {
  await cleanupTestRooms();
});

test("single link/upload stay in current directory; IPTV batch has no folder and keeps direct mode (FL-01, FL-06, FL-11)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { page, code, token } = await setupRoom(browser, "folddir");
  const files = await openManageFiles(page);
  await selectFilesCategory(page, "一起看");

  // Single link -> current directory.
  let dialog = await openAddDialog(page);
  await dialog.locator("#file-add-name").fill("直链视频");
  await dialog.locator("#file-add-url").fill("https://example.com/link.mp4");
  await dialog.locator("#file-add-duration").fill("12");
  await dialog.getByRole("button", { name: "添加媒体", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Single upload -> current directory.
  await uploadWatchFile(page, "上传视频", resolve(FIXTURES, "tone.wav"));
  await expect(files.locator("li", { hasText: "上传视频" }).first()).toBeVisible();

  const channels = [
    { name: "频道一", url: "https://example.com/live1.m3u8", group: "测试" },
    { name: "频道二", url: "https://example.com/live2.m3u8", group: "测试" },
    { name: "频道三", url: "https://example.com/live3.m3u8", group: "测试" },
  ];
  await page.route(
    (url) => url.pathname === "/api/v1/iptv/channels",
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ items: channels, total: channels.length, groups: ["测试"] }),
      }),
  );

  dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "IPTV 直播", exact: true }).click();
  const panel = dialog.locator("[data-stf-iptv-panel]");
  await expect(panel).toBeVisible();
  await expect(panel.locator("[data-stf-iptv-list]")).toBeVisible();
  const rows = panel.locator('[data-stf-iptv-row="true"]');
  await expect(rows).toHaveCount(3);
  await panel.getByRole("button", { name: "直连播放", exact: true }).click();
  await rows.nth(0).locator('input[type="checkbox"]').check();
  await rows.nth(1).locator('input[type="checkbox"]').check();
  await dialog.getByRole("button", { name: "添加所选（2）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  const all = await roomFiles(token, code);
  expect(all.filter((f) => f.kind === "folder")).toEqual([]);
  const link = all.find((f) => f.name === "直链视频");
  expect(link).toMatchObject({
    kind: "item",
    parentId: null,
    category: "watch",
    mediaType: "vod",
    url: "https://example.com/link.mp4",
    duration: 12,
    direct: false,
    source: "url",
  });
  const uploaded = all.find((f) => f.name === "上传视频");
  expect(uploaded).toMatchObject({ kind: "item", parentId: null, category: "watch", mediaType: "vod" });
  expect(uploaded.url).toMatch(/^\/api\/v1\/relay\//);
  const iptv = all.filter((f) => f.mediaType === "live");
  expect(iptv).toHaveLength(2);
  for (const item of iptv) {
    expect(item).toMatchObject({
      kind: "item",
      parentId: null,
      category: "watch",
      mediaType: "live",
      duration: 0,
      direct: true,
    });
  }
  expect(iptv.map((f) => f.url).sort()).toEqual([
    "https://example.com/live1.m3u8",
    "https://example.com/live2.m3u8",
  ]);
  expect(iptv.map((f) => f.name).sort()).toEqual(["频道一", "频道二"]);
});

test("Bilibili search batch creates/reuses folder; single and same-name current folder stay direct (FL-01, FL-02, FL-07, FL-08)", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const { page, code, token } = await setupRoom(browser, "foldbili");
  const sameNameFolder = await createFolderApi(token, code, "同名搜索");
  await mockBilibiliApis(page, {
    searchItems: [biliVideoSearchItem(1), biliVideoSearchItem(2)],
    resolve: (input) => biliResolveResponse(input, `解析 ${input}`),
  });
  const files = await openManageFiles(page);
  await selectFilesCategory(page, "一起看");

  // Single selected result -> current directory, no folder.
  let dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "B站视频", exact: true }).click();
  await dialog.locator("#file-add-url").fill("测试关键词");
  await dialog.getByRole("button", { name: "解析/搜索", exact: true }).click();
  const search = dialog.locator("[data-stf-bili-search]");
  await expect(search).toBeVisible();
  await search.locator('[data-stf-search-row="video:BV1aa411c701"] input[type="checkbox"]').check();
  await dialog.getByRole("button", { name: "添加所选（1）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  let all = await roomFiles(token, code);
  let folders = all.filter((f) => f.kind === "folder");
  expect(folders.map((f) => f.name)).toEqual(["同名搜索"]);
  let items = all.filter((f) => f.kind === "item");
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({
    name: "B站视频 1",
    parentId: null,
    category: "watch",
    mediaType: "vod",
    source: "bilibili",
    bvid: "BV1aa411c701",
    direct: false,
  });
  expect(items[0].cid).toBeGreaterThan(0);

  // Multi-select -> folder named after the search query, numbered items.
  dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "B站视频", exact: true }).click();
  await dialog.locator("#file-add-url").fill("测试关键词");
  await dialog.getByRole("button", { name: "解析/搜索", exact: true }).click();
  await expect(search).toBeVisible();
  await search.locator('[data-stf-search-row="video:BV1aa411c701"] input[type="checkbox"]').check();
  await search.locator('[data-stf-search-row="video:BV1aa411c702"] input[type="checkbox"]').check();
  await dialog.getByRole("button", { name: "添加所选（2）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  all = await roomFiles(token, code);
  folders = all.filter((f) => f.kind === "folder");
  expect(folders).toHaveLength(2);
  const topicFolder = folders.find((f) => f.name === "测试关键词");
  expect(topicFolder).toMatchObject({
    kind: "folder",
    parentId: null,
    category: "watch",
  });
  items = all.filter((f) => f.kind === "item" && f.parentId === topicFolder.id);
  expect(items.map((f) => f.name).sort()).toEqual(["01 B站视频 1", "02 B站视频 2"]);
  for (const item of items) {
    expect(item).toMatchObject({
      source: "bilibili",
      category: "watch",
      mediaType: "vod",
      direct: false,
      parentId: topicFolder.id,
    });
    expect(item.url).toMatch(/^https:\/\/www\.bilibili\.com\/video\/BV1aa411c7/);
  }

  // Repeat the same search batch -> reuse the existing folder.
  dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "B站视频", exact: true }).click();
  await dialog.locator("#file-add-url").fill("测试关键词");
  await dialog.getByRole("button", { name: "解析/搜索", exact: true }).click();
  await expect(search).toBeVisible();
  await search.locator('[data-stf-search-row="video:BV1aa411c701"] input[type="checkbox"]').check();
  await search.locator('[data-stf-search-row="video:BV1aa411c702"] input[type="checkbox"]').check();
  await dialog.getByRole("button", { name: "添加所选（2）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  all = await roomFiles(token, code);
  expect(all.filter((f) => f.kind === "folder")).toHaveLength(2);
  expect(all.filter((f) => f.kind === "item" && f.parentId === topicFolder.id)).toHaveLength(4);

  // Enter a folder whose name equals the target folder -> no nested same-name folder.
  await expect(folderRow(files, "同名搜索")).toBeVisible();
  await folderRow(files, "同名搜索").locator("button").first().click();
  await expect(files.locator("[data-stf-files-path]")).toContainText("同名搜索");

  dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "B站视频", exact: true }).click();
  await dialog.locator("#file-add-url").fill("同名搜索");
  await dialog.getByRole("button", { name: "解析/搜索", exact: true }).click();
  await expect(search).toBeVisible();
  await search.locator('[data-stf-search-row="video:BV1aa411c701"] input[type="checkbox"]').check();
  await search.locator('[data-stf-search-row="video:BV1aa411c702"] input[type="checkbox"]').check();
  await dialog.getByRole("button", { name: "添加所选（2）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  all = await roomFiles(token, code);
  folders = all.filter((f) => f.kind === "folder");
  expect(folders).toHaveLength(2);
  expect(folders.filter((f) => f.parentId === sameNameFolder.id)).toHaveLength(0);
  const insideCurrent = all.filter(
    (f) => f.kind === "item" && f.parentId === sameNameFolder.id,
  );
  expect(insideCurrent).toHaveLength(2);
});

test("Bilibili resolve batch uses season.title -> title -> Bilibili folder names (FL-02)", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const { page, code, token } = await setupRoom(browser, "foldbili2");
  const makeResolve = (
    bvidBase: string,
    seasonTitle: string,
    title: string,
  ) => ({
    kind: "bangumi",
    bvid: `${bvidBase}01`,
    title,
    owner: "番剧UP",
    cover: "",
    duration: 20,
    pages: [],
    season: {
      id: 100,
      title: seasonTitle,
      total: 2,
      episodes: [
        {
          bvid: `${bvidBase}01`,
          cid: 801,
          title: "第1话",
          duration: 10,
          page: 1,
          vip: false,
        },
        {
          bvid: `${bvidBase}02`,
          cid: 802,
          title: "第2话",
          duration: 10,
          page: 2,
          vip: false,
        },
      ],
    },
  });
  await mockBilibiliApis(page, {
    searchItems: [],
    resolve: (input) => {
      if (input === "ss123") return makeResolve("BV1cc411c7", "番剧合集名", "视频原标题");
      if (input === "ss124") return makeResolve("BV1dd411c7", "   ", "标题回退");
      return makeResolve("BV1ee411c7", " \t ", " ");
    },
  });
  await openManageFiles(page);
  await selectFilesCategory(page, "一起看");

  const inputs = ["ss123", "ss124", "ss125"];
  const expectedFolders = ["番剧合集名", "标题回退", "Bilibili"];
  for (let i = 0; i < inputs.length; i++) {
    const dialog = await openAddDialog(page);
    await dialog.getByRole("button", { name: "B站视频", exact: true }).click();
    await dialog.locator("#file-add-url").fill(inputs[i]);
    await dialog.getByRole("button", { name: "解析/搜索", exact: true }).click();
    const panel = dialog.locator("[data-stf-bili-panel]");
    await expect(panel).toBeVisible();
    const rows = panel.locator("[data-stf-bili-row]");
    await expect(rows).toHaveCount(2);
    // The first candidate is selected by default; select the second as well.
    await rows.nth(1).locator('input[type="checkbox"]').check();
    await expect(dialog.getByRole("button", { name: "添加所选（2）", exact: true })).toBeEnabled();
    await dialog.getByRole("button", { name: "添加所选（2）", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    const all = await roomFiles(token, code);
    const folder = all.find(
      (f) => f.kind === "folder" && f.name === expectedFolders[i] && f.parentId === null,
    );
    expect(folder, `folder ${expectedFolders[i]}`).toBeTruthy();
    const children = all.filter((f) => f.kind === "item" && f.parentId === folder.id);
    expect(children).toHaveLength(2);
    expect(children.map((f) => f.name).sort()).toEqual(["01 第1话", "02 第2话"]);
    for (const item of children) {
      expect(item).toMatchObject({ source: "bilibili", mediaType: "vod", category: "watch" });
    }
  }
});

test("Netease search batch creates/reuses listen folder and preserves per-item direct mode (FL-01, FL-03, FL-07, FL-11)", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const { page, code, token } = await setupRoom(browser, "foldne");
  await mockNeteaseSearch(page, () => ({
    items: [
      { kind: "song", song: neteaseSong(101, "网易歌1", "歌手A") },
      { kind: "song", song: neteaseSong(102, "网易歌2", "歌手B") },
    ],
    page: 1,
    hasMore: false,
  }));
  await openManageFiles(page);
  await selectFilesCategory(page, "一起听");

  // Single song -> current directory.
  let dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "网易云音乐", exact: true }).click();
  await dialog.locator("#file-add-url").fill("周杰伦");
  await dialog.getByRole("button", { name: "解析", exact: true }).click();
  let panel = dialog.locator("[data-stf-netease-search]");
  await expect(panel).toBeVisible();
  await panel.locator('[data-stf-search-row="网易歌1"] input[type="checkbox"]').check();
  await dialog.getByRole("button", { name: "添加所选（1）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  let all = await roomFiles(token, code);
  expect(all.filter((f) => f.kind === "folder")).toEqual([]);
  let items = all.filter((f) => f.kind === "item");
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({
    name: "网易歌1 - 歌手A",
    parentId: null,
    category: "listen",
    mediaType: "audio",
    source: "netease",
    neteaseId: 101,
    artist: "歌手A",
    direct: false,
  });

  // Batch with a per-item direct override -> folder named after the query.
  dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "网易云音乐", exact: true }).click();
  await dialog.locator("#file-add-url").fill("周杰伦");
  await dialog.getByRole("button", { name: "解析", exact: true }).click();
  await expect(panel).toBeVisible();
  const row1 = panel.locator('[data-stf-search-row="网易歌1"]');
  const row2 = panel.locator('[data-stf-search-row="网易歌2"]');
  await row1.locator('input[type="checkbox"]').check();
  await row2.locator('input[type="checkbox"]').check();
  await row1.getByRole("button", { name: "代理", exact: true }).click();
  await expect(row1.getByRole("button", { name: "直连", exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "添加所选（2）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  all = await roomFiles(token, code);
  const folder = all.find(
    (f) => f.kind === "folder" && f.name === "周杰伦" && f.parentId === null,
  );
  expect(folder).toMatchObject({ category: "listen" });
  items = all.filter((f) => f.kind === "item" && f.parentId === folder.id);
  expect(items.map((f) => f.name).sort()).toEqual([
    "01 网易歌1 - 歌手A",
    "02 网易歌2 - 歌手B",
  ]);
  const song1 = items.find((f) => f.neteaseId === 101);
  const song2 = items.find((f) => f.neteaseId === 102);
  expect(song1).toMatchObject({ direct: true, source: "netease", mediaType: "audio" });
  expect(song2).toMatchObject({ direct: false, source: "netease", mediaType: "audio" });

  // Repeat same query -> reuse folder.
  dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "网易云音乐", exact: true }).click();
  await dialog.locator("#file-add-url").fill("周杰伦");
  await dialog.getByRole("button", { name: "解析", exact: true }).click();
  await expect(panel).toBeVisible();
  await panel.locator('[data-stf-search-row="网易歌1"] input[type="checkbox"]').check();
  await panel.locator('[data-stf-search-row="网易歌2"] input[type="checkbox"]').check();
  await dialog.getByRole("button", { name: "添加所选（2）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  all = await roomFiles(token, code);
  expect(all.filter((f) => f.kind === "folder" && f.name === "周杰伦")).toHaveLength(1);
  expect(all.filter((f) => f.kind === "item" && f.parentId === folder.id)).toHaveLength(4);
});

test("QQ search batch reuses folder; playlist resolve falls back to QQ 音乐歌单 (FL-03, FL-07)", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const { page, code, token } = await setupRoom(browser, "foldqq");
  await mockQqApis(page, {
    search: () => ({
      items: [
        { kind: "song", song: qqSong("0039MnYb0qxYhV", "QQ歌A", "歌手A") },
        { kind: "song", song: qqSong("0039MnYb0qxYhW", "QQ歌B", "歌手B") },
      ],
      page: 1,
      hasMore: false,
    }),
    resolve: () => ({
      kind: "playlist",
      name: "   ",
      creator: "创建者",
      cover: "",
      total: 2,
      songs: [
        qqSong("0039MnYb0qxYhV", "QQ歌A", "歌手A"),
        qqSong("0039MnYb0qxYhW", "QQ歌B", "歌手B"),
      ],
    }),
  });
  await openManageFiles(page);
  await selectFilesCategory(page, "一起听");

  let dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "QQ音乐", exact: true }).click();
  await dialog.locator("#file-add-qq").fill("林俊杰");
  await dialog.getByRole("button", { name: "解析", exact: true }).click();
  let panel = dialog.locator("[data-stf-qqmusic-search]");
  await expect(panel).toBeVisible();
  await panel.locator('[data-stf-search-row="QQ歌A"] input[type="checkbox"]').check();
  await panel.locator('[data-stf-search-row="QQ歌B"] input[type="checkbox"]').check();
  await dialog.getByRole("button", { name: "添加所选（2）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  let all = await roomFiles(token, code);
  let folder = all.find((f) => f.kind === "folder" && f.name === "林俊杰");
  expect(folder).toMatchObject({ category: "listen", parentId: null });
  let items = all.filter((f) => f.kind === "item" && f.parentId === folder.id);
  expect(items.map((f) => f.name).sort()).toEqual([
    "01 QQ歌A - 歌手A",
    "02 QQ歌B - 歌手B",
  ]);
  for (const item of items) {
    expect(item).toMatchObject({ source: "qq", mediaType: "audio", category: "listen" });
    expect(["0039MnYb0qxYhV", "0039MnYb0qxYhW"]).toContain(item.qqMid);
  }

  // Reuse the same search folder.
  dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "QQ音乐", exact: true }).click();
  await dialog.locator("#file-add-qq").fill("林俊杰");
  await dialog.getByRole("button", { name: "解析", exact: true }).click();
  await expect(panel).toBeVisible();
  await panel.locator('[data-stf-search-row="QQ歌A"] input[type="checkbox"]').check();
  await panel.locator('[data-stf-search-row="QQ歌B"] input[type="checkbox"]').check();
  await dialog.getByRole("button", { name: "添加所选（2）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  all = await roomFiles(token, code);
  expect(all.filter((f) => f.kind === "folder" && f.name === "林俊杰")).toHaveLength(1);
  expect(all.filter((f) => f.kind === "item" && f.parentId === folder.id)).toHaveLength(4);

  // Resolve playlist with a blank name -> fallback folder name.
  dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "QQ音乐", exact: true }).click();
  await dialog.locator("#file-add-qq").fill("987654");
  await dialog.getByRole("button", { name: "解析", exact: true }).click();
  panel = dialog.locator("[data-stf-qqmusic-panel]");
  await expect(panel).toBeVisible();
  const rows = panel.locator("[data-stf-qqmusic-row]");
  await expect(rows).toHaveCount(2);
  await rows.nth(1).locator('input[type="checkbox"]').check();
  await expect(dialog.getByRole("button", { name: "添加所选（2）", exact: true })).toBeEnabled();
  await dialog.getByRole("button", { name: "添加所选（2）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  all = await roomFiles(token, code);
  folder = all.find((f) => f.kind === "folder" && f.name === "QQ 音乐歌单");
  expect(folder).toMatchObject({ category: "listen", parentId: null });
  expect(all.filter((f) => f.kind === "item" && f.parentId === folder.id)).toHaveLength(2);
});

test("Hongguo: per-drama folders, reuse, same-name current folder reuse, add-and-play stays proxied (FL-04, FL-08, FL-11)", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const { page, code, token } = await setupRoom(browser, "foldhg");
  await mockHongguoApis(page, {
    enabled: true,
    dramas: [
      { id: "mock-d1", title: "剧A", totalEpisodes: 2 },
      { id: "mock-d2", title: "剧B", totalEpisodes: 1 },
    ],
    episodes: {
      "mock-d1": {
        episodes: [
          { id: "mock-d1-e1", number: 1, duration: 60, locked: false },
          { id: "mock-d1-e2", number: 2, duration: 61, locked: false },
        ],
      },
      "mock-d2": {
        episodes: [{ id: "mock-d2-e1", number: 1, duration: 70, locked: false }],
      },
    },
    playStatus: 503,
  });
  const files = await openManageFiles(page);
  await selectFilesCategory(page, "一起看");

  let dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "红果短剧", exact: true }).click();
  let panel = dialog.locator("[data-stf-hongguo-search]");
  await expect(panel).toBeVisible();
  await panel.locator("#file-add-hongguo-query").fill("测试");
  await panel.getByRole("button", { name: "搜索", exact: true }).click();
  const cardA = panel.locator('[data-stf-hongguo-drama="mock-d1"]');
  const cardB = panel.locator('[data-stf-hongguo-drama="mock-d2"]');
  await expect(cardA).toBeVisible();
  await expect(cardB).toBeVisible();
  await cardA.getByRole("button", { name: /查看剧集/ }).click();
  await expect(cardA.locator("[data-stf-hongguo-episode]")).toHaveCount(2);
  await cardA.locator('[data-stf-hongguo-episode="mock-d1:mock-d1-e1"] input[type="checkbox"]').check();
  await cardA.locator('[data-stf-hongguo-episode="mock-d1:mock-d1-e2"] input[type="checkbox"]').check();
  // Only one drama card is expanded at a time; selections from 剧A persist.
  await cardB.getByRole("button", { name: /查看剧集/ }).click();
  await expect(cardB.locator("[data-stf-hongguo-episode]")).toHaveCount(1);
  await cardB.locator('[data-stf-hongguo-episode="mock-d2:mock-d2-e1"] input[type="checkbox"]').check();
  await dialog.getByRole("button", { name: "添加所选（3）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 20_000 });

  let all = await roomFiles(token, code);
  let folders = all.filter((f) => f.kind === "folder");
  expect(folders.map((f) => f.name).sort()).toEqual(["剧A", "剧B"]);
  const folderA = folders.find((f) => f.name === "剧A");
  const folderB = folders.find((f) => f.name === "剧B");
  expect(folderA.parentId).toBeNull();
  expect(folderB.parentId).toBeNull();
  let items = all.filter((f) => f.kind === "item");
  expect(items).toHaveLength(3);
  for (const item of items) {
    expect(item).toMatchObject({
      kind: "item",
      category: "watch",
      mediaType: "vod",
      source: "hongguo",
      direct: false,
    });
  }
  expect(
    items.filter((f) => f.parentId === folderA.id).map((f) => f.name).sort(),
  ).toEqual(["剧A 第1集", "剧A 第2集"]);
  expect(items.filter((f) => f.parentId === folderB.id).map((f) => f.name)).toEqual([
    "剧B 第1集",
  ]);

  // Re-adding the same drama reuses its folder.
  dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "红果短剧", exact: true }).click();
  panel = dialog.locator("[data-stf-hongguo-search]");
  await panel.locator("#file-add-hongguo-query").fill("测试");
  await panel.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(cardA).toBeVisible();
  await cardA.getByRole("button", { name: /查看剧集/ }).click();
  await expect(cardA.locator("[data-stf-hongguo-episode]")).toHaveCount(2);
  await cardA.locator('[data-stf-hongguo-episode="mock-d1:mock-d1-e1"] input[type="checkbox"]').check();
  await dialog.getByRole("button", { name: "添加所选（1）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 20_000 });
  all = await roomFiles(token, code);
  expect(all.filter((f) => f.kind === "folder")).toHaveLength(2);
  expect(all.filter((f) => f.kind === "item" && f.parentId === folderA.id)).toHaveLength(3);

  // Inside the same-name drama folder, add-and-play must not nest another 剧A.
  await expect(folderRow(files, "剧A")).toBeVisible();
  await folderRow(files, "剧A").locator("button").first().click();
  await expect(files.locator("[data-stf-files-path]")).toContainText("剧A");
  dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "红果短剧", exact: true }).click();
  panel = dialog.locator("[data-stf-hongguo-search]");
  await panel.locator("#file-add-hongguo-query").fill("测试");
  await panel.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(cardA).toBeVisible();
  await cardA.getByRole("button", { name: /查看剧集/ }).click();
  const rowToPlay = cardA.locator('[data-stf-hongguo-episode="mock-d1:mock-d1-e2"]');
  await expect(rowToPlay).toBeVisible();
  await rowToPlay.getByRole("button", { name: "添加并播放", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 20_000 });
  await sleep(300);

  all = await roomFiles(token, code);
  folders = all.filter((f) => f.kind === "folder");
  expect(folders).toHaveLength(2);
  expect(folders.filter((f) => f.parentId === folderA.id)).toEqual([]);
  const playItem = all.find(
    (f) => f.kind === "item" && f.hongguoEpisodeId === "mock-d1-e2" && f.parentId === folderA.id,
  );
  expect(playItem).toBeTruthy();
  expect(playItem).toMatchObject({
    name: "剧A 第2集",
    source: "hongguo",
    direct: false,
    parentId: folderA.id,
  });
  expect(all.filter((f) => f.kind === "item")).toHaveLength(5);
});

test("Cloud storage: single/multi files stay direct, folder import creates/reuses folder and retries only failed item into it (FL-05, FL-07, BT-05)", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const { page, code, token } = await setupRoom(browser, "foldcloud");
  let failAttempt = 0;
  const { state } = await installMockRoomFiles(page, code, {
    initialFiles: [],
    onItem: (_body, attempt) =>
      attempt === failAttempt
        ? { status: 500, message: "云端第二条失败" }
        : undefined,
  });
  await mockCloudStorageApis(page, {
    entries: (path, category) => {
      if (category === "watch" && path === "") {
        return [
          { name: "剧集目录", path: "show", isDir: true },
          { name: "单视频.mp4", path: "single.mp4", isDir: false, mediaType: "vod" },
          { name: "额外视频.mp4", path: "extra.mp4", isDir: false, mediaType: "vod" },
        ];
      }
      return [];
    },
    scan: () => [
      { name: "第2集.mp4", path: "show/2.mp4", isDir: false, mediaType: "vod" },
      { name: "第1集.mp4", path: "show/1.mp4", isDir: false, mediaType: "vod" },
    ],
  });
  await openManageFiles(page);
  await selectFilesCategory(page, "一起看");

  // Single selected file -> current directory, no folder.
  let dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "云存储", exact: true }).click();
  let picker = dialog.locator("[data-stf-cloud-picker]");
  await expect(picker).toBeVisible();
  const singleRow = picker.locator('[data-stf-cloud-row="single.mp4"]');
  const extraRow = picker.locator('[data-stf-cloud-row="extra.mp4"]');
  await expect(singleRow).toBeVisible();
  await singleRow.locator('input[type="checkbox"]').check();
  await dialog.getByRole("button", { name: "添加所选（1）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(state.folderRequests).toHaveLength(0);
  expect(state.createdItems).toHaveLength(1);
  expect(state.createdItems[0]).toMatchObject({
    name: "单视频",
    parentId: null,
    category: "watch",
    mediaType: "vod",
    source: "storage",
    remotePath: "single.mp4",
    direct: false,
  });

  // Multiple selected files (including a duplicate of the first) -> current directory.
  dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "云存储", exact: true }).click();
  picker = dialog.locator("[data-stf-cloud-picker]");
  await expect(picker.locator('[data-stf-cloud-row="single.mp4"]')).toBeVisible();
  await picker.locator('[data-stf-cloud-row="single.mp4"] input[type="checkbox"]').check();
  await picker.locator('[data-stf-cloud-row="extra.mp4"] input[type="checkbox"]').check();
  await dialog.getByRole("button", { name: "添加所选（2）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  expect(state.folderRequests).toHaveLength(0);
  expect(state.createdItems).toHaveLength(3);
  expect(state.createdItems[2]).toMatchObject({
    name: "额外视频",
    parentId: null,
    category: "watch",
    mediaType: "vod",
    source: "storage",
    remotePath: "extra.mp4",
    direct: false,
  });
  expect(state.createdItems.filter((f) => f.name === "单视频")).toHaveLength(2);

  // Folder import -> creates folder and adds items inside it.
  dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "云存储", exact: true }).click();
  picker = dialog.locator("[data-stf-cloud-picker]");
  const dirRow = picker.locator('[data-stf-cloud-row="show"]');
  await expect(dirRow).toBeVisible();
  await dirRow.getByRole("button", { name: "导入文件夹" }).click();
  const preview = picker.locator("[data-stf-cloud-folder-preview]");
  await expect(preview).toContainText("将导入文件夹「剧集目录」中的 2 个媒体文件");
  await dialog.getByRole("button", { name: "导入文件夹（2 项）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  expect(state.folderRequests).toEqual([
    { name: "剧集目录", parentId: null, category: "watch" },
  ]);
  expect(state.createdItems).toHaveLength(5);
  const folderId = state.files.find((f) => f.kind === "folder")?.id;
  expect(folderId).toBeTruthy();
  const folderItems = state.createdItems.filter((f) => f.parentId === folderId);
  expect(folderItems.map((f) => f.name)).toEqual(["第2集", "第1集"]);
  for (const item of folderItems) {
    expect(item).toMatchObject({
      kind: "item",
      category: "watch",
      mediaType: "vod",
      source: "storage",
      parentId: folderId,
      direct: false,
    });
    expect(item.remotePath).toMatch(/^show\//);
  }

  // Re-import: reuse folder, fail the second item, keep the dialog open, then
  // retry only the failed item into the same existing folder.
  failAttempt = state.itemAttempts.length + 2;
  dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "云存储", exact: true }).click();
  picker = dialog.locator("[data-stf-cloud-picker]");
  await picker.locator('[data-stf-cloud-row="show"]').getByRole("button", { name: "导入文件夹" }).click();
  await expect(picker.locator("[data-stf-cloud-folder-preview]")).toBeVisible();
  await dialog.getByRole("button", { name: "导入文件夹（2 项）", exact: true }).click();

  const alert = dialog.getByRole("alert");
  await expect(alert).toContainText("成功添加 1 项，1 项添加失败：云端第二条失败");
  await expect(dialog).toBeVisible();
  expect(state.folderRequests).toHaveLength(1);
  expect(state.itemAttempts).toHaveLength(7);
  expect(state.itemAttempts[5].status).toBe(201);
  expect(state.itemAttempts[6].status).toBe(500);
  expect(state.createdItems).toHaveLength(6);
  // Successfully added path is removed from the selection; only the failed one remains.
  await expect(dialog.getByRole("button", { name: "导入文件夹（1 项）", exact: true })).toBeEnabled();

  failAttempt = 0;
  await dialog.getByRole("button", { name: "导入文件夹（1 项）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  expect(state.folderRequests).toHaveLength(1);
  expect(state.itemAttempts).toHaveLength(8);
  expect(state.itemAttempts[7].body).toMatchObject({
    parentId: folderId,
    remotePath: "show/1.mp4",
  });
  expect(state.createdItems).toHaveLength(7);
  expect(state.createdItems.filter((f) => f.parentId === folderId)).toHaveLength(4);
  expect(state.files.filter((f) => f.kind === "folder")).toHaveLength(1);
});
