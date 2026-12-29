import { expect, test } from "@playwright/test";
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
  sleep,
} from "./flow-helpers";

test.afterEach(async () => {
  await cleanupTestRooms();
});

const TONE = resolve(FIXTURES, "tone.wav");
const SAMPLE_LRC = resolve(FIXTURES, "sample.lrc");

function seedListenLyrics(count: number) {
  return Array.from({ length: count }, (_, i) =>
    mockItem(`seed-lyric-${i}`, `隐藏歌词 ${i}.lrc`, {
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

test("listen capacity counts hidden lyrics and truncates upload audio first, then lyrics (CP-01, CP-03, CP-04, CP-09)", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const { page, code } = await setupRoom(browser, "capupload");
  const { state } = await installMockRoomFiles(page, code, {
    initialFiles: seedListenLyrics(497),
  });
  const tone = readFileSync(TONE);
  const lyricText = readFileSync(SAMPLE_LRC);

  await openManageFiles(page);
  await selectFilesCategory(page, "一起听");
  const dialog = await openAddDialog(page);
  const capacity = dialog.locator("[data-stf-listen-capacity]");
  await expect(capacity).toContainText("3");
  await expect(capacity).toContainText("500");
  await expect(capacity).not.toHaveAttribute("role", "alert");
  await expect(dialog.locator("[data-stf-listen-truncated]")).toHaveCount(0);

  await dialog.getByRole("button", { name: "上传音频", exact: true }).click();
  await dialog.locator("[data-stf-file-audio-input]").setInputFiles([
    { name: "a1.wav", mimeType: "audio/wav", buffer: tone },
    { name: "a2.wav", mimeType: "audio/wav", buffer: tone },
  ]);
  await dialog.locator("[data-stf-file-lyric-input]").setInputFiles([
    { name: "l1.lrc", mimeType: "text/plain", buffer: lyricText },
    { name: "l2.lrc", mimeType: "text/plain", buffer: lyricText },
  ]);
  const truncated = dialog.locator("[data-stf-listen-truncated]");
  await expect(truncated).toBeVisible();
  await expect(truncated).toHaveText("已选 4 项，当前目录只能再添加 3 项，超出部分不会添加");

  await dialog.getByRole("button", { name: "上传并添加", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 30_000 });

  // Only 3 entries are created: both audio files first, then the first lyric.
  expect(state.itemAttempts).toHaveLength(3);
  expect(state.createdItems).toHaveLength(3);
  expect(state.createdItems.map((f) => f.mediaType)).toEqual(["audio", "audio", "lyric"]);
  expect(state.createdItems.map((f) => f.name)).toEqual(["a1", "a2", "l1"]);
  for (const item of state.createdItems) {
    expect(item).toMatchObject({ category: "listen", parentId: null });
  }
  expect(state.files).toHaveLength(500);

  // Reopening refetches the snapshot: hidden lyrics count toward the limit.
  const reopened = await openAddDialog(page);
  const fullBar = reopened.locator("[data-stf-listen-capacity]");
  await expect(fullBar).toContainText("当前目录已满 500 项，请先清理或换一个目录", {
    timeout: 15_000,
  });
  await expect(fullBar).toHaveAttribute("role", "alert");
  await reopened.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("a full listen directory blocks all listen modes without requests; watch is unaffected (CP-02, CP-09)", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const { page, code } = await setupRoom(browser, "capfull");
  const { state } = await installMockRoomFiles(page, code, {
    initialFiles: seedListenLyrics(500),
  });
  await mockNeteaseSearch(page, () => ({
    items: [{ kind: "song", song: neteaseSong(301, "容量歌", "歌手") }],
    page: 1,
    hasMore: false,
  }));

  const files = await openManageFiles(page);
  await selectFilesCategory(page, "一起听");
  let dialog = await openAddDialog(page);
  const capacity = dialog.locator("[data-stf-listen-capacity]");
  await expect(capacity).toContainText("当前目录已满 500 项", { timeout: 15_000 });
  await expect(capacity).toHaveAttribute("role", "alert");
  await expect(dialog.locator("[data-stf-listen-truncated]")).toHaveCount(0);

  // Link tab: disabled submit; even a forced form submission sets an error but sends nothing.
  await dialog.locator("#file-add-name").fill("满目录链接");
  await dialog.locator("#file-add-url").fill("https://example.com/x.mp4");
  const linkSubmit = dialog.getByRole("button", { name: "添加媒体", exact: true });
  await expect(linkSubmit).toBeDisabled();
  await dialog.locator("form").evaluate((form) => (form as HTMLFormElement).requestSubmit());
  await sleep(150);
  expect(state.itemAttempts).toHaveLength(0);
  expect(state.folderRequests).toHaveLength(0);

  // Upload tab: disabled with a file selected.
  await dialog.getByRole("button", { name: "上传音频", exact: true }).click();
  await dialog
    .locator("[data-stf-file-audio-input]")
    .setInputFiles({ name: "full.wav", mimeType: "audio/wav", buffer: readFileSync(TONE) });
  await expect(dialog.getByRole("button", { name: "上传并添加", exact: true })).toBeDisabled();
  await dialog.locator("form").evaluate((form) => (form as HTMLFormElement).requestSubmit());
  await sleep(150);
  expect(state.itemAttempts).toHaveLength(0);

  // Netease tab: disabled even with a selection.
  await dialog.getByRole("button", { name: "网易云音乐", exact: true }).click();
  await dialog.locator("#file-add-url").fill("容量");
  await dialog.getByRole("button", { name: "解析", exact: true }).click();
  const panel = dialog.locator("[data-stf-netease-search]");
  await expect(panel).toBeVisible();
  await panel.locator('[data-stf-search-row="容量歌"] input[type="checkbox"]').check();
  const neteaseSubmit = dialog.getByRole("button", { name: "添加所选（1）", exact: true });
  await expect(neteaseSubmit).toBeDisabled();
  await dialog.locator("form").evaluate((form) => (form as HTMLFormElement).requestSubmit());
  await sleep(150);
  expect(state.folderRequests).toHaveLength(0);
  expect(state.itemAttempts).toHaveLength(0);

  // QQ and cloud tabs also cannot submit in a full directory.
  await dialog.getByRole("button", { name: "QQ音乐", exact: true }).click();
  await expect(dialog.locator('button[type="submit"]')).toBeDisabled();
  await dialog.getByRole("button", { name: "云存储", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "添加所选（0）", exact: true })).toBeDisabled();
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Folder entry: submit disabled and forced submit does not create a folder.
  dialog = await openFolderDialog(page);
  await expect(dialog.getByRole("button", { name: "创建文件夹", exact: true })).toBeDisabled();
  await dialog.locator("#file-add-name").fill("满目录文件夹");
  await dialog.locator("form").evaluate((form) => (form as HTMLFormElement).requestSubmit());
  await sleep(150);
  expect(state.folderRequests).toHaveLength(0);
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Watch is unrestricted and shows no listen capacity bar.
  await selectFilesCategory(page, "一起看");
  dialog = await openAddDialog(page);
  await expect(dialog.locator("[data-stf-listen-capacity]")).toHaveCount(0);
  await dialog.locator("#file-add-name").fill("一起看链接");
  await dialog.locator("#file-add-url").fill("https://example.com/watch.mp4");
  await dialog.getByRole("button", { name: "添加媒体", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(state.itemAttempts).toHaveLength(1);
  expect(state.createdItems).toHaveLength(1);
  expect(state.createdItems[0]).toMatchObject({
    name: "一起看链接",
    category: "watch",
    parentId: null,
    mediaType: "vod",
  });
  await expect(files.locator("li", { hasText: "一起看链接" }).first()).toBeVisible();
});

test("reused listen target folder truncates with data-stf-listen-truncated and blocks when full (CP-06)", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const { page, code } = await setupRoom(browser, "captarget");
  const { state } = await installMockRoomFiles(page, code, {
    initialFiles: [
      ...seedListenFolder("album-folder", "周杰伦", 499),
      ...seedListenFolder("full-folder", "满歌单", 500),
    ],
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
  let dialog = await openAddDialog(page);
  await expect(dialog.locator("[data-stf-listen-capacity]")).toContainText("498");

  await dialog.getByRole("button", { name: "网易云音乐", exact: true }).click();
  await dialog.locator("#file-add-url").fill("周杰伦");
  await dialog.getByRole("button", { name: "解析", exact: true }).click();
  let panel = dialog.locator("[data-stf-netease-search]");
  await expect(panel).toBeVisible();
  for (const title of ["歌一", "歌二", "歌三"]) {
    await panel.locator(`[data-stf-search-row="${title}"] input[type="checkbox"]`).check();
  }
  const truncated = dialog.locator("[data-stf-listen-truncated]");
  await expect(truncated).toBeVisible({ timeout: 15_000 });
  await expect(truncated).toHaveText(
    "已选 3 项，目标目录只能再添加 1 项，超出部分不会添加",
  );
  await dialog.getByRole("button", { name: "添加所选（3）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 20_000 });

  expect(state.folderRequests).toHaveLength(0);
  expect(state.itemAttempts).toHaveLength(1);
  expect(state.itemAttempts[0].body).toMatchObject({
    parentId: "album-folder",
    source: "netease",
    neteaseId: 401,
  });
  expect(state.createdItems).toHaveLength(1);

  // Full existing target folder: hint shows capacity full and no request is sent.
  dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "网易云音乐", exact: true }).click();
  await dialog.locator("#file-add-url").fill("满歌单");
  await dialog.getByRole("button", { name: "解析", exact: true }).click();
  panel = dialog.locator("[data-stf-netease-search]");
  await expect(panel).toBeVisible();
  await panel.locator('[data-stf-search-row="歌一"] input[type="checkbox"]').check();
  await panel.locator('[data-stf-search-row="歌二"] input[type="checkbox"]').check();
  const fullTruncated = dialog.locator("[data-stf-listen-truncated]");
  await expect(fullTruncated).toContainText("当前目录已满 500 项", { timeout: 15_000 });
  await dialog.getByRole("button", { name: "添加所选（2）", exact: true }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("alert")).toContainText("当前目录已满 500 项");
  await sleep(150);
  expect(state.itemAttempts).toHaveLength(1);
  expect(state.folderRequests).toHaveLength(0);
});

test("new listen folder uses one current slot, cloud truncation, 409 fallback and snapshot refresh (CP-03, CP-05, CP-07, CP-08)", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const { page, code } = await setupRoom(browser, "cap409");
  const { state } = await installMockRoomFiles(page, code, {
    initialFiles: seedListenLyrics(499),
  });

  // New target folder can be created with the last free current-directory slot.
  await mockNeteaseSearch(page, () => ({
    items: [
      { kind: "song", song: neteaseSong(501, "新歌一", "歌手") },
      { kind: "song", song: neteaseSong(502, "新歌二", "歌手") },
    ],
    page: 1,
    hasMore: false,
  }));
  await openManageFiles(page);
  await selectFilesCategory(page, "一起听");
  let dialog = await openAddDialog(page);
  await expect(dialog.locator("[data-stf-listen-capacity]")).toContainText("1");
  await dialog.getByRole("button", { name: "网易云音乐", exact: true }).click();
  await dialog.locator("#file-add-url").fill("新歌单");
  await dialog.getByRole("button", { name: "解析", exact: true }).click();
  let panel = dialog.locator("[data-stf-netease-search]");
  await expect(panel).toBeVisible();
  await panel.locator('[data-stf-search-row="新歌一"] input[type="checkbox"]').check();
  await panel.locator('[data-stf-search-row="新歌二"] input[type="checkbox"]').check();
  await expect(dialog.locator("[data-stf-listen-truncated]")).toHaveCount(0);
  await dialog.getByRole("button", { name: "添加所选（2）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 20_000 });
  expect(state.folderRequests).toHaveLength(1);
  expect(state.folderRequests[0]).toEqual({
    name: "新歌单",
    parentId: null,
    category: "listen",
  });
  const newFolderId = state.files.find((f) => f.name === "新歌单")?.id;
  expect(newFolderId).toBeTruthy();
  expect(state.itemAttempts).toHaveLength(2);
  expect(state.itemAttempts[0].body.parentId).toBe(newFolderId);
  expect(state.itemAttempts[1].body.parentId).toBe(newFolderId);
  // Root is now full (499 lyrics + 1 folder).
  expect(
    state.files.filter((f) => f.category === "listen" && (f.parentId ?? null) === null),
  ).toHaveLength(500);

  // Use a fresh room for the cloud 409 + refresh scenario.
  const room2 = await setupRoom(browser, "cap409b");
  const { state: state2 } = await installMockRoomFiles(room2.page, room2.code, {
    initialFiles: seedListenLyrics(498),
    onItem: (_body, attempt) =>
      attempt === 2
        ? {
            status: 409,
            code: "directory_full",
            message: "当前目录最多只能包含 500 个文件或文件夹，请先清理后再添加",
          }
        : undefined,
  });
  await mockCloudStorageApis(room2.page, {
    entries: (_path, category) => {
      if (category !== "listen") return [];
      return [
        { name: "s1.mp3", path: "s1.mp3", isDir: false, mediaType: "audio" },
        { name: "s2.mp3", path: "s2.mp3", isDir: false, mediaType: "audio" },
        { name: "s3.mp3", path: "s3.mp3", isDir: false, mediaType: "audio" },
      ];
    },
  });
  await openManageFiles(room2.page);
  await selectFilesCategory(room2.page, "一起听");
  dialog = await openAddDialog(room2.page);
  await expect(dialog.locator("[data-stf-listen-capacity]")).toContainText("2");
  await dialog.getByRole("button", { name: "云存储", exact: true }).click();
  const picker = dialog.locator("[data-stf-cloud-picker]");
  await expect(picker.locator('[data-stf-cloud-row="s1.mp3"]')).toBeVisible();
  for (const path of ["s1.mp3", "s2.mp3", "s3.mp3"]) {
    await picker.locator(`[data-stf-cloud-row="${path}"] input[type="checkbox"]`).check();
  }
  const truncated = dialog.locator("[data-stf-listen-truncated]");
  await expect(truncated).toHaveText("已选 3 项，当前目录只能再添加 2 项，超出部分不会添加");
  await dialog.getByRole("button", { name: "添加所选（3）", exact: true }).click();

  await expect(dialog.getByRole("alert")).toContainText(
    "成功添加 1 项，1 项添加失败：当前目录最多只能包含 500 个文件或文件夹，请先清理后再添加",
  );
  await expect(dialog).toBeVisible();
  expect(state2.itemAttempts).toHaveLength(2);
  expect(state2.itemAttempts[0].status).toBe(201);
  expect(state2.itemAttempts[1].status).toBe(409);
  expect(state2.createdItems).toHaveLength(1);
  expect(state2.createdItems[0].remotePath).toBe("s1.mp3");

  // Snapshot refresh reduces remaining capacity and revalidates the retry:
  // the truncated third file is still selected, so the selection count is 2
  // but only 1 slot is left; only the failed second file is submitted.
  await expect(dialog.locator("[data-stf-listen-capacity]")).toContainText("1", {
    timeout: 15_000,
  });
  await expect(dialog.locator("[data-stf-listen-truncated]")).toHaveText(
    "已选 2 项，当前目录只能再添加 1 项，超出部分不会添加",
  );
  await expect(dialog.getByRole("button", { name: "添加所选（2）", exact: true })).toBeEnabled();
  await dialog.getByRole("button", { name: "添加所选（2）", exact: true }).click();
  await expect(room2.page.getByRole("dialog")).toHaveCount(0, { timeout: 20_000 });
  expect(state2.itemAttempts).toHaveLength(3);
  expect(state2.itemAttempts[2].body).toMatchObject({
    parentId: null,
    remotePath: "s2.mp3",
    mediaType: "audio",
  });
  expect(state2.createdItems).toHaveLength(2);
  expect(state2.files).toHaveLength(500);
});

test("cloud folder import into a reused listen folder truncates to target capacity (CP-06)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { page, code } = await setupRoom(browser, "capcloud");
  const { state } = await installMockRoomFiles(page, code, {
    initialFiles: seedListenFolder("cloud-folder", "云歌单", 499),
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
    ],
  });
  await openManageFiles(page);
  await selectFilesCategory(page, "一起听");
  const dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "云存储", exact: true }).click();
  const picker = dialog.locator("[data-stf-cloud-picker]");
  await expect(picker.locator('[data-stf-cloud-row="cloud-list"]')).toBeVisible();
  await picker
    .locator('[data-stf-cloud-row="cloud-list"]')
    .getByRole("button", { name: "导入文件夹" })
    .click();
  await expect(picker.locator("[data-stf-cloud-folder-preview]")).toContainText(
    "将导入文件夹「云歌单」中的 2 个媒体文件",
  );
  await expect(dialog.locator("[data-stf-listen-truncated]")).toHaveText(
    "已选 2 项，目标目录只能再添加 1 项，超出部分不会添加",
    { timeout: 15_000 },
  );
  await dialog.getByRole("button", { name: "导入文件夹（2 项）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 20_000 });
  expect(state.folderRequests).toHaveLength(0);
  expect(state.itemAttempts).toHaveLength(1);
  expect(state.itemAttempts[0].body).toMatchObject({
    parentId: "cloud-folder",
    source: "storage",
    mediaType: "audio",
    remotePath: "cloud-list/1.mp3",
  });
});

test("QQ music batch into a reused folder respects target capacity (CP-06)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { page, code } = await setupRoom(browser, "capqq");
  const { state } = await installMockRoomFiles(page, code, {
    initialFiles: seedListenFolder("qq-folder", "QQ歌单", 499),
  });
  await mockQqApis(page, {
    resolve: () => ({
      kind: "playlist",
      name: "QQ歌单",
      creator: "",
      cover: "",
      total: 2,
      songs: [
        qqSong("0039MnYb0qxYhV", "QQ曲一", "歌手"),
        qqSong("0039MnYb0qxYhW", "QQ曲二", "歌手"),
      ],
    }),
  });
  await openManageFiles(page);
  await selectFilesCategory(page, "一起听");
  const dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "QQ音乐", exact: true }).click();
  await dialog.locator("#file-add-qq").fill("987654");
  await dialog.getByRole("button", { name: "解析", exact: true }).click();
  const panel = dialog.locator("[data-stf-qqmusic-panel]");
  await expect(panel).toBeVisible();
  const rows = panel.locator("[data-stf-qqmusic-row]");
  await expect(rows).toHaveCount(2);
  await rows.nth(1).locator('input[type="checkbox"]').check();
  await expect(dialog.locator("[data-stf-listen-truncated]")).toHaveText(
    "已选 2 项，目标目录只能再添加 1 项，超出部分不会添加",
    { timeout: 15_000 },
  );
  await dialog.getByRole("button", { name: "添加所选（2）", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 20_000 });
  expect(state.folderRequests).toHaveLength(0);
  expect(state.itemAttempts).toHaveLength(1);
  expect(state.itemAttempts[0].body).toMatchObject({
    parentId: "qq-folder",
    source: "qq",
    qqMid: "0039MnYb0qxYhV",
  });
});
