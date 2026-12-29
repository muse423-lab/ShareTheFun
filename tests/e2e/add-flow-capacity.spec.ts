import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { cleanupTestRooms, FIXTURES } from "./helpers";
import {
  installMockRoomFiles,
  mockCloudStorageApis,
  mockFolder,
  mockItem,
  mockNeteaseSearch,
  mockQqApis,
  neteaseSong,
  openAddDialog,
  openFolderDialog,
  openManageFiles,
  qqSong,
  selectFilesCategory,
  setupRoom,
} from "./flow-helpers";

test.afterEach(async () => {
  await cleanupTestRooms();
});

const TONE = resolve(FIXTURES, "tone.wav");
const SAMPLE_LRC = resolve(FIXTURES, "sample.lrc");

function seedListenLyrics(count: number, prefix = "seed-lyric") {
  return Array.from({ length: count }, (_, i) =>
    mockItem(`${prefix}-${i}`, `隐藏歌词 ${i}.lrc`, {
      category: "listen",
      mediaType: "lyric",
      url: "https://example.com/lyric.lrc",
      duration: 0,
    }),
  );
}

function seedListenFolder(id: string, name: string, childCount: number) {
  const folder = mockFolder(id, name, { category: "listen" });
  const children = Array.from({ length: childCount }, (_, i) =>
    mockItem(`${id}-child-${i}`, `曲目 ${i}`, {
      category: "listen",
      mediaType: "audio",
      parentId: id,
      url: "https://example.com/song.mp3",
    }),
  );
  return [folder, ...children];
}

async function expectNoListenCapacity(page: Page, dialog: Locator) {
  await expect(dialog.locator("[data-stf-listen-capacity]")).toHaveCount(0);
  await expect(dialog.locator("[data-stf-listen-truncated]")).toHaveCount(0);
  await expect(page.locator("[data-stf-listen-remaining]")).toHaveCount(0);
}

/**
 * Keep upload tests independent of real relay storage: accept POSTs and fail
 * media metadata probes immediately so duration falls back to 0.
 */
async function mockRelayUploads(page: Page, code: string) {
  let uploads = 0;
  await page.route(
    (url) => url.pathname === `/api/v1/rooms/${code}/relay`,
    async (route) => {
      uploads += 1;
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({
          id: `mock-relay-${uploads}`,
          url: `/api/v1/relay/mock-relay-${uploads}.bin`,
          name: `mock-relay-${uploads}.bin`,
          size: 64,
          mime: "application/octet-stream",
        }),
      });
    },
  );
  await page.route(
    (url) => url.pathname.startsWith("/api/v1/relay/"),
    (route) => route.fulfill({ status: 404, contentType: "text/plain", body: "" }),
  );
  return { uploadCount: () => uploads };
}

test("listen directory past 500 entries has no capacity UI or truncation; uploads submit all audio and lyrics", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const { page, code } = await setupRoom(browser, "capupload");
  const { state } = await installMockRoomFiles(page, code, {
    initialFiles: seedListenLyrics(501),
  });
  await mockRelayUploads(page, code);
  const tone = readFileSync(TONE);
  const lyricText = readFileSync(SAMPLE_LRC);

  await openManageFiles(page);
  await selectFilesCategory(page, "一起听");
  await expect(page.locator("[data-stf-listen-remaining]")).toHaveCount(0);

  let dialog = await openAddDialog(page);
  await expectNoListenCapacity(page, dialog);
  const dialogText = await dialog.innerText();
  expect(dialogText).not.toContain("已满 500 项");
  expect(dialogText).not.toContain("还可添加");

  await dialog.getByRole("button", { name: "上传音频", exact: true }).click();
  await dialog.locator("[data-stf-file-audio-input]").setInputFiles([
    { name: "a1.wav", mimeType: "audio/wav", buffer: tone },
    { name: "a2.wav", mimeType: "audio/wav", buffer: tone },
  ]);
  await dialog.locator("[data-stf-file-lyric-input]").setInputFiles([
    { name: "l1.lrc", mimeType: "text/plain", buffer: lyricText },
    { name: "l2.lrc", mimeType: "text/plain", buffer: lyricText },
  ]);
  await expect(dialog.locator("[data-stf-listen-truncated]")).toHaveCount(0);
  const uploadSubmit = dialog.getByRole("button", { name: "上传并添加", exact: true });
  await expect(uploadSubmit).toBeEnabled();
  await uploadSubmit.click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 30_000 });

  expect(state.itemAttempts).toHaveLength(4);
  expect(state.createdItems).toHaveLength(4);
  expect(state.createdItems.map((f) => f.mediaType)).toEqual([
    "audio",
    "audio",
    "lyric",
    "lyric",
  ]);
  expect(state.createdItems.map((f) => f.name)).toEqual(["a1", "a2", "l1", "l2"]);
  for (const item of state.createdItems) {
    expect(item).toMatchObject({ category: "listen", parentId: null });
  }
  expect(state.files).toHaveLength(505);

  // Reopening after crossing 500 entries still offers adding without hints.
  dialog = await openAddDialog(page);
  await expectNoListenCapacity(page, dialog);
  await dialog.locator("#file-add-name").fill("超过500后的链接");
  await dialog.locator("#file-add-url").fill("https://example.com/after-limit.mp3");
  await dialog.getByRole("button", { name: "添加媒体", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(state.itemAttempts).toHaveLength(5);
  expect(state.createdItems).toHaveLength(5);
  expect(state.createdItems[4]).toMatchObject({
    name: "超过500后的链接",
    category: "listen",
    mediaType: "audio",
    parentId: null,
  });
  expect(state.files).toHaveLength(506);
});

test("listen directory past 500 entries allows every add mode and folder creation; watch is unaffected", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const { page, code } = await setupRoom(browser, "capfull");
  const { state } = await installMockRoomFiles(page, code, {
    initialFiles: seedListenLyrics(501),
  });
  await mockRelayUploads(page, code);
  await mockNeteaseSearch(page, () => ({
    items: [{ kind: "song", song: neteaseSong(301, "容量歌", "歌手") }],
    page: 1,
    hasMore: false,
  }));
  await mockQqApis(page, {
    search: () => ({
      items: [
        {
          kind: "song",
          song: qqSong("0039MnYb0qxYhZ", "QQ超限歌", "QQ歌手"),
        },
      ],
      page: 1,
      hasMore: false,
    }),
  });
  await mockCloudStorageApis(page, {
    entries: (_path, category) => {
      if (category !== "listen") return [];
      return [{ name: "s1.mp3", path: "s1.mp3", isDir: false, mediaType: "audio" }];
    },
  });

  const files = await openManageFiles(page);
  await selectFilesCategory(page, "一起听");

  // Link tab.
  let dialog = await openAddDialog(page);
  await expectNoListenCapacity(page, dialog);
  await dialog.locator("#file-add-name").fill("超限链接");
  await dialog.locator("#file-add-url").fill("https://example.com/limit.mp3");
  const linkSubmit = dialog.getByRole("button", { name: "添加媒体", exact: true });
  await expect(linkSubmit).toBeEnabled();
  await linkSubmit.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(state.itemAttempts).toHaveLength(1);
  expect(state.createdItems[0]).toMatchObject({
    name: "超限链接",
    category: "listen",
    mediaType: "audio",
    parentId: null,
  });

  // Upload tab.
  dialog = await openAddDialog(page);
  await expectNoListenCapacity(page, dialog);
  await dialog.getByRole("button", { name: "上传音频", exact: true }).click();
  await dialog.locator("[data-stf-file-audio-input]").setInputFiles({
    name: "full.wav",
    mimeType: "audio/wav",
    buffer: readFileSync(TONE),
  });
  const uploadSubmit = dialog.getByRole("button", { name: "上传并添加", exact: true });
  await expect(uploadSubmit).toBeEnabled();
  await uploadSubmit.click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 30_000 });
  expect(state.itemAttempts).toHaveLength(2);
  expect(state.createdItems[1]).toMatchObject({
    category: "listen",
    mediaType: "audio",
    parentId: null,
  });

  // Netease tab.
  dialog = await openAddDialog(page);
  await expectNoListenCapacity(page, dialog);
  await dialog.getByRole("button", { name: "网易云音乐", exact: true }).click();
  await dialog.locator("#file-add-url").fill("容量");
  await dialog.getByRole("button", { name: "解析", exact: true }).click();
  let panel = dialog.locator("[data-stf-netease-search]");
  await expect(panel).toBeVisible();
  await panel.locator('[data-stf-search-row="容量歌"] input[type="checkbox"]').check();
  await expect(dialog.locator("[data-stf-listen-truncated]")).toHaveCount(0);
  const neteaseSubmit = dialog.getByRole("button", { name: "添加所选（1）", exact: true });
  await expect(neteaseSubmit).toBeEnabled();
  await neteaseSubmit.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(state.itemAttempts).toHaveLength(3);
  expect(state.itemAttempts[2].body).toMatchObject({
    parentId: null,
    source: "netease",
    neteaseId: 301,
  });

  // QQ Music tab.
  dialog = await openAddDialog(page);
  await expectNoListenCapacity(page, dialog);
  await dialog.getByRole("button", { name: "QQ音乐", exact: true }).click();
  await dialog.locator("#file-add-qq").fill("QQ超限");
  await dialog.getByRole("button", { name: "解析", exact: true }).click();
  panel = dialog.locator("[data-stf-qqmusic-search]");
  await expect(panel).toBeVisible();
  await panel.locator('[data-stf-search-row="QQ超限歌"] input[type="checkbox"]').check();
  await expect(dialog.locator("[data-stf-listen-truncated]")).toHaveCount(0);
  const qqSubmit = dialog.getByRole("button", { name: "添加所选（1）", exact: true });
  await expect(qqSubmit).toBeEnabled();
  await qqSubmit.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(state.itemAttempts).toHaveLength(4);
  expect(state.itemAttempts[3].body).toMatchObject({
    parentId: null,
    source: "qq",
    qqMid: "0039MnYb0qxYhZ",
  });

  // Cloud storage tab.
  dialog = await openAddDialog(page);
  await expectNoListenCapacity(page, dialog);
  await dialog.getByRole("button", { name: "云存储", exact: true }).click();
  const picker = dialog.locator("[data-stf-cloud-picker]");
  await expect(picker.locator('[data-stf-cloud-row="s1.mp3"]')).toBeVisible();
  await picker.locator('[data-stf-cloud-row="s1.mp3"] input[type="checkbox"]').check();
  await expect(dialog.locator("[data-stf-listen-truncated]")).toHaveCount(0);
  const cloudSubmit = dialog.getByRole("button", { name: "添加所选（1）", exact: true });
  await expect(cloudSubmit).toBeEnabled();
  await cloudSubmit.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(state.itemAttempts).toHaveLength(5);
  expect(state.itemAttempts[4].body).toMatchObject({
    parentId: null,
    source: "storage",
    remotePath: "s1.mp3",
    mediaType: "audio",
  });

  // New folder in a listen directory past 500 entries.
  const folderDialog = await openFolderDialog(page);
  const folderSubmit = folderDialog.getByRole("button", { name: "创建文件夹", exact: true });
  await expect(folderSubmit).toBeEnabled();
  await folderDialog.locator("#file-add-name").fill("超限文件夹");
  await folderSubmit.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(state.folderRequests).toEqual([
    { name: "超限文件夹", parentId: null, category: "listen" },
  ]);

  // Watch remains unrestricted and shows no listen capacity UI.
  await selectFilesCategory(page, "一起看");
  dialog = await openAddDialog(page);
  await expect(dialog.locator("[data-stf-listen-capacity]")).toHaveCount(0);
  await expect(dialog.locator("[data-stf-listen-truncated]")).toHaveCount(0);
  await expect(page.locator("[data-stf-listen-remaining]")).toHaveCount(0);
  await dialog.locator("#file-add-name").fill("一起看链接");
  await dialog.locator("#file-add-url").fill("https://example.com/watch.mp4");
  await dialog.getByRole("button", { name: "添加媒体", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(state.itemAttempts).toHaveLength(6);
  expect(state.createdItems).toHaveLength(6);
  expect(state.createdItems[5]).toMatchObject({
    name: "一起看链接",
    category: "watch",
    parentId: null,
    mediaType: "vod",
  });
  await expect(files.locator("li", { hasText: "一起看链接" }).first()).toBeVisible();
  expect(state.files).toHaveLength(501 + 1 + 6);
});

test("reused listen target folder past 500 entries receives all selected Netease songs without truncation", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const { page, code } = await setupRoom(browser, "captarget");
  const { state } = await installMockRoomFiles(page, code, {
    initialFiles: seedListenFolder("album-folder", "周杰伦", 501),
  });
  await mockNeteaseSearch(page, () => ({
    items: [
      { kind: "song", song: neteaseSong(401, "歌一", "歌手") },
      { kind: "song", song: neteaseSong(402, "歌二", "歌手") },
      { kind: "song", song: neteaseSong(403, "歌三", "歌手") },
    ],
    page: 1,
    hasMore: false,
  }));

  await openManageFiles(page);
  await selectFilesCategory(page, "一起听");
  const dialog = await openAddDialog(page);
  await expectNoListenCapacity(page, dialog);

  await dialog.getByRole("button", { name: "网易云音乐", exact: true }).click();
  await dialog.locator("#file-add-url").fill("周杰伦");
  await dialog.getByRole("button", { name: "解析", exact: true }).click();
  const panel = dialog.locator("[data-stf-netease-search]");
  await expect(panel).toBeVisible();
  for (const title of ["歌一", "歌二", "歌三"]) {
    await panel.locator(`[data-stf-search-row="${title}"] input[type="checkbox"]`).check();
  }
  await expect(dialog.locator("[data-stf-listen-truncated]")).toHaveCount(0);
  const submit = dialog.getByRole("button", { name: "添加所选（3）", exact: true });
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 20_000 });

  expect(state.folderRequests).toHaveLength(0);
  expect(state.itemAttempts).toHaveLength(3);
  expect(state.itemAttempts.map((attempt) => attempt.body)).toMatchObject([
    { parentId: "album-folder", source: "netease", neteaseId: 401 },
    { parentId: "album-folder", source: "netease", neteaseId: 402 },
    { parentId: "album-folder", source: "netease", neteaseId: 403 },
  ]);
  expect(state.createdItems).toHaveLength(3);
  expect(state.files.filter((file) => file.parentId === "album-folder")).toHaveLength(504);
  expect(state.files).toHaveLength(505);
});

test("new listen folder and cloud batch add every item in a directory past 500 entries", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const { page, code } = await setupRoom(browser, "cap409");
  const { state } = await installMockRoomFiles(page, code, {
    initialFiles: seedListenLyrics(501),
  });
  await mockNeteaseSearch(page, () => ({
    items: [
      { kind: "song", song: neteaseSong(501, "新歌一", "歌手") },
      { kind: "song", song: neteaseSong(502, "新歌二", "歌手") },
    ],
    page: 1,
    hasMore: false,
  }));
  await mockCloudStorageApis(page, {
    entries: (_path, category) => {
      if (category !== "listen") return [];
      return [
        { name: "s1.mp3", path: "s1.mp3", isDir: false, mediaType: "audio" },
        { name: "s2.mp3", path: "s2.mp3", isDir: false, mediaType: "audio" },
        { name: "s3.mp3", path: "s3.mp3", isDir: false, mediaType: "audio" },
      ];
    },
  });

  await openManageFiles(page);
  await selectFilesCategory(page, "一起听");
  let dialog = await openAddDialog(page);
  await expectNoListenCapacity(page, dialog);

  // New target folder creates in a root already past 500 entries.
  await dialog.getByRole("button", { name: "网易云音乐", exact: true }).click();
  await dialog.locator("#file-add-url").fill("新歌单");
  await dialog.getByRole("button", { name: "解析", exact: true }).click();
  const panel = dialog.locator("[data-stf-netease-search]");
  await expect(panel).toBeVisible();
  await panel.locator('[data-stf-search-row="新歌一"] input[type="checkbox"]').check();
  await panel.locator('[data-stf-search-row="新歌二"] input[type="checkbox"]').check();
  await expect(dialog.locator("[data-stf-listen-truncated]")).toHaveCount(0);
  await dialog.getByRole("button", { name: "添加所选（2）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 20_000 });

  expect(state.folderRequests).toEqual([
    { name: "新歌单", parentId: null, category: "listen" },
  ]);
  const newFolderId = state.files.find((file) => file.name === "新歌单")?.id;
  expect(newFolderId).toBeTruthy();
  expect(state.itemAttempts).toHaveLength(2);
  expect(state.itemAttempts[0].body.parentId).toBe(newFolderId);
  expect(state.itemAttempts[1].body.parentId).toBe(newFolderId);
  expect(
    state.files.filter(
      (file) => file.category === "listen" && (file.parentId ?? null) === null,
    ),
  ).toHaveLength(502);

  // Cloud batch into the same root past 500 entries submits every file.
  dialog = await openAddDialog(page);
  await expectNoListenCapacity(page, dialog);
  await dialog.getByRole("button", { name: "云存储", exact: true }).click();
  const picker = dialog.locator("[data-stf-cloud-picker]");
  await expect(picker.locator('[data-stf-cloud-row="s1.mp3"]')).toBeVisible();
  for (const path of ["s1.mp3", "s2.mp3", "s3.mp3"]) {
    await picker.locator(`[data-stf-cloud-row="${path}"] input[type="checkbox"]`).check();
  }
  await expect(dialog.locator("[data-stf-listen-truncated]")).toHaveCount(0);
  await dialog.getByRole("button", { name: "添加所选（3）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 20_000 });

  expect(state.folderRequests).toHaveLength(1);
  expect(state.itemAttempts).toHaveLength(5);
  expect(state.createdItems).toHaveLength(5);
  expect(state.createdItems.slice(2)).toMatchObject([
    { parentId: null, remotePath: "s1.mp3", mediaType: "audio" },
    { parentId: null, remotePath: "s2.mp3", mediaType: "audio" },
    { parentId: null, remotePath: "s3.mp3", mediaType: "audio" },
  ]);
  expect(state.files).toHaveLength(501 + 1 + 2 + 3);
});

test("cloud folder import into a reused listen folder past 500 entries adds all files", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { page, code } = await setupRoom(browser, "capcloud");
  const { state } = await installMockRoomFiles(page, code, {
    initialFiles: seedListenFolder("cloud-folder", "云歌单", 501),
  });
  await mockCloudStorageApis(page, {
    entries: (path, category) => {
      if (category === "listen" && path === "") {
        return [{ name: "云歌单", path: "cloud-list", isDir: true }];
      }
      return [];
    },
    scan: () => [
      { name: "云曲一.mp3", path: "cloud-list/1.mp3", isDir: false, mediaType: "audio" },
      { name: "云曲二.mp3", path: "cloud-list/2.mp3", isDir: false, mediaType: "audio" },
      { name: "云曲三.mp3", path: "cloud-list/3.mp3", isDir: false, mediaType: "audio" },
    ],
  });

  await openManageFiles(page);
  await selectFilesCategory(page, "一起听");
  const dialog = await openAddDialog(page);
  await expectNoListenCapacity(page, dialog);
  await dialog.getByRole("button", { name: "云存储", exact: true }).click();
  const picker = dialog.locator("[data-stf-cloud-picker]");
  await expect(picker.locator('[data-stf-cloud-row="cloud-list"]')).toBeVisible();
  await picker
    .locator('[data-stf-cloud-row="cloud-list"]')
    .getByRole("button", { name: "导入文件夹" })
    .click();
  await expect(picker.locator("[data-stf-cloud-folder-preview]")).toContainText(
    "将导入文件夹「云歌单」中的 3 个媒体文件",
  );
  await expect(dialog.locator("[data-stf-listen-truncated]")).toHaveCount(0);
  await dialog.getByRole("button", { name: "导入文件夹（3 项）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 20_000 });

  expect(state.folderRequests).toHaveLength(0);
  expect(state.itemAttempts).toHaveLength(3);
  expect(state.itemAttempts.map((attempt) => attempt.body)).toMatchObject([
    {
      parentId: "cloud-folder",
      source: "storage",
      mediaType: "audio",
      remotePath: "cloud-list/1.mp3",
    },
    {
      parentId: "cloud-folder",
      source: "storage",
      mediaType: "audio",
      remotePath: "cloud-list/2.mp3",
    },
    {
      parentId: "cloud-folder",
      source: "storage",
      mediaType: "audio",
      remotePath: "cloud-list/3.mp3",
    },
  ]);
  expect(state.createdItems).toHaveLength(3);
  expect(state.files).toHaveLength(505);
});

test("QQ playlist with more than 200 songs selects all and adds every song into a reused folder past 500 entries", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const { page, code } = await setupRoom(browser, "capqq");
  const { state } = await installMockRoomFiles(page, code, {
    initialFiles: seedListenFolder("qq-folder", "QQ歌单", 501),
  });
  const songs = Array.from({ length: 230 }, (_, i) =>
    qqSong(`mid${String(i + 1).padStart(6, "0")}`, `QQ曲${i + 1}`, "歌手"),
  );
  await mockQqApis(page, {
    resolve: () => ({
      kind: "playlist",
      name: "QQ歌单",
      creator: "",
      cover: "",
      total: songs.length,
      songs,
    }),
  });

  await openManageFiles(page);
  await selectFilesCategory(page, "一起听");
  const dialog = await openAddDialog(page);
  await expectNoListenCapacity(page, dialog);
  await dialog.getByRole("button", { name: "QQ音乐", exact: true }).click();
  await dialog.locator("#file-add-qq").fill("987654");
  await dialog.getByRole("button", { name: "解析", exact: true }).click();
  const panel = dialog.locator("[data-stf-qqmusic-panel]");
  await expect(panel).toBeVisible();
  const rows = panel.locator("[data-stf-qqmusic-row]");
  await expect(rows).toHaveCount(230);
  await expect(panel).toContainText("已选 1 首");
  await expect(panel).not.toContainText("/ 200");
  await expect(panel).not.toContainText("播放队列最多");

  await panel.getByRole("button", { name: "全选", exact: true }).click();
  await expect(panel).toContainText("已选 230 首");
  await expect(panel).not.toContainText("/ 200");
  await expect(rows.locator('input[type="checkbox"]:checked')).toHaveCount(230);
  await expect(
    rows.nth(229).locator('input[type="checkbox"]'),
  ).toBeEnabled();
  await expect(dialog.locator("[data-stf-listen-truncated]")).toHaveCount(0);

  await dialog.getByRole("button", { name: "添加所选（230）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 60_000 });

  expect(state.folderRequests).toHaveLength(0);
  expect(state.itemAttempts).toHaveLength(230);
  expect(state.createdItems).toHaveLength(230);
  expect(state.itemAttempts[0].body).toMatchObject({
    parentId: "qq-folder",
    source: "qq",
    qqMid: "mid000001",
    name: "001 QQ曲1 - 歌手",
  });
  expect(state.itemAttempts[229].body).toMatchObject({
    parentId: "qq-folder",
    source: "qq",
    qqMid: "mid000230",
    name: "230 QQ曲230 - 歌手",
  });
  expect(state.files.filter((file) => file.parentId === "qq-folder")).toHaveLength(731);
  expect(state.files).toHaveLength(732);
});

test("cloud storage picker keeps its own 200 selection and scan limits", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const { page, code } = await setupRoom(browser, "cloudcap");
  const { state } = await installMockRoomFiles(page, code, { initialFiles: [] });
  const scanFiles = Array.from({ length: 200 }, (_, i) => ({
    name: `scan-${i + 1}.mp3`,
    path: `lots/${i + 1}.mp3`,
    isDir: false,
    mediaType: "audio",
  }));
  const { scanRequests } = await mockCloudStorageApis(page, {
    entries: (path, category) => {
      if (category !== "listen" || path !== "") return [];
      return [
        { name: "lots", path: "lots", isDir: true },
        ...Array.from({ length: 205 }, (_, i) => ({
          name: `track-${i + 1}.mp3`,
          path: `track-${i + 1}.mp3`,
          isDir: false,
          mediaType: "audio",
        })),
      ];
    },
    scan: () => scanFiles,
    scanTruncated: true,
  });

  await openManageFiles(page);
  await selectFilesCategory(page, "一起听");
  const dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "云存储", exact: true }).click();
  const picker = dialog.locator("[data-stf-cloud-picker]");
  await expect(picker.locator('[data-stf-cloud-row="lots"]')).toBeVisible();

  // Folder scans cap at 200 entries and show the truncation hint.
  await picker
    .locator('[data-stf-cloud-row="lots"]')
    .getByRole("button", { name: "导入文件夹" })
    .click();
  const preview = picker.locator("[data-stf-cloud-folder-preview]");
  await expect(preview).toContainText("将导入文件夹「lots」中的 200 个媒体文件");
  await expect(preview).toContainText("文件夹内容超过 200 项，已截取前 200 项");
  await expect(
    dialog.getByRole("button", { name: "导入文件夹（200 项）", exact: true }),
  ).toBeVisible();
  expect(scanRequests).toHaveLength(1);
  expect(scanRequests[0].searchParams.get("limit")).toBe("200");
  expect(scanRequests[0].searchParams.get("category")).toBe("listen");
  await picker.getByRole("button", { name: "取消导入", exact: true }).click();
  await expect(preview).toHaveCount(0);

  // Selection caps at 200; remaining rows become disabled.
  const checkboxes = picker.locator('[data-stf-cloud-row] input[type="checkbox"]');
  await expect(checkboxes).toHaveCount(205);
  await checkboxes.evaluateAll(async (els) => {
    for (const el of els) {
      const input = el as HTMLInputElement;
      if (input.disabled) break;
      input.click();
      await new Promise((done) => window.setTimeout(done, 0));
    }
  });
  await expect(picker.getByText("已选 200 / 200 项")).toBeVisible();
  await expect
    .poll(() =>
      checkboxes.evaluateAll(
        (els) => els.filter((el) => (el as HTMLInputElement).checked).length,
      ),
    )
    .toBe(200);
  await expect
    .poll(() =>
      checkboxes.evaluateAll(
        (els) => els.filter((el) => (el as HTMLInputElement).disabled).length,
      ),
    )
    .toBe(5);
  const submit = dialog.getByRole("button", { name: "添加所选（200）", exact: true });
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 60_000 });
  expect(state.itemAttempts).toHaveLength(200);
  expect(state.createdItems).toHaveLength(200);
  expect(state.createdItems.every((item) => item.parentId === null)).toBe(true);
});
