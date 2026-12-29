import { expect, test } from "@playwright/test";
import { resolve } from "node:path";

import { cleanupTestRooms, FIXTURES } from "./helpers";
import {
  RoomSocket,
  apiJson,
  createFolderApi,
  createItemApi,
  fileRowNames,
  openManageFiles,
  roomFiles,
  selectFilesCategory,
  setupRoom,
  sleep,
  uploadWatchFile,
} from "./flow-helpers";

test.afterEach(async () => {
  await cleanupTestRooms();
});

const TONE = resolve(FIXTURES, "tone.wav");

test("GET /files and the watch tree follow unified episode-aware sorting (SO-01..SO-06, SO-09, SO-10, SO-14)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { page, code, token } = await setupRoom(browser, "sortapi");

  // Folders and items are deliberately created in a scrambled order.
  await createFolderApi(token, code, "第10集");
  await createItemApi(token, code, {
    name: "第10集",
    mediaType: "vod",
    url: "https://example.com/v.mp4",
    duration: 30,
  });
  await createItemApi(token, code, {
    name: "花絮",
    mediaType: "vod",
    url: "https://example.com/v.mp4",
    duration: 30,
  });
  await createItemApi(token, code, {
    name: "第3话",
    mediaType: "vod",
    url: "https://example.com/v.mp4",
    duration: 30,
  });
  await createItemApi(token, code, {
    name: "S02E01",
    mediaType: "vod",
    url: "https://example.com/v.mp4",
    duration: 30,
  });
  await createItemApi(token, code, {
    name: "第2季",
    mediaType: "vod",
    url: "https://example.com/v.mp4",
    duration: 30,
  });
  await createItemApi(token, code, {
    name: "第1集",
    mediaType: "vod",
    url: "https://example.com/v.mp4",
    duration: 30,
  });
  await createItemApi(token, code, {
    name: "2024 年度",
    mediaType: "vod",
    url: "https://example.com/v.mp4",
    duration: 30,
  });
  await createItemApi(token, code, {
    name: "S01E02",
    mediaType: "vod",
    url: "https://example.com/v.mp4",
    duration: 30,
  });
  await createItemApi(token, code, {
    name: "EP05",
    mediaType: "vod",
    url: "https://example.com/v.mp4",
    duration: 30,
  });
  await createItemApi(token, code, {
    name: "第2集",
    mediaType: "vod",
    url: "https://example.com/v.mp4",
    duration: 30,
  });
  await createItemApi(token, code, {
    name: "第十二集",
    mediaType: "vod",
    url: "https://example.com/v.mp4",
    duration: 30,
  });
  await createFolderApi(token, code, "第2集");
  await createItemApi(token, code, {
    name: "720p",
    mediaType: "vod",
    url: "https://example.com/v.mp4",
    duration: 30,
  });
  await createItemApi(token, code, {
    name: "05 终章",
    mediaType: "vod",
    url: "https://example.com/v.mp4",
    duration: 30,
  });
  await createItemApi(token, code, {
    name: "E03",
    mediaType: "vod",
    url: "https://example.com/v.mp4",
    duration: 30,
  });

  const expectedFolders = ["第2集", "第10集"];
  const expectedItems = [
    "第1集",
    "S01E02",
    "第2集",
    "E03",
    "第3话",
    "05 终章",
    "EP05",
    "第10集",
    "第十二集",
    "S02E01",
    "720p",
    "2024 年度",
    "第2季",
    "花絮",
  ];
  const expectedAll = [...expectedFolders, ...expectedItems];

  const items = await roomFiles(token, code);
  expect(items.map((f) => f.name)).toEqual(expectedAll);
  expect(items.slice(0, 2).every((f) => f.kind === "folder")).toBe(true);
  expect(items.slice(2).every((f) => f.kind === "item")).toBe(true);
  // Response field structure/types stay unchanged.
  for (const item of items) {
    expect(typeof item.id).toBe("string");
    expect(typeof item.roomId).toBe("string");
    expect(typeof item.kind).toBe("string");
    expect(typeof item.name).toBe("string");
    expect(item.category).toBe("watch");
    expect(typeof item.mediaType).toBe("string");
    expect(typeof item.url).toBe("string");
    expect(typeof item.duration).toBe("number");
    expect(typeof item.direct).toBe("boolean");
    expect(typeof item.source).toBe("string");
    expect(typeof item.createdAt).toBe("string");
  }

  // File management panel renders the exact API order (folders first, episode order).
  const files = await openManageFiles(page);
  await selectFilesCategory(page, "一起看");
  await expect
    .poll(async () => (await fileRowNames(page)).length, { timeout: 15_000 })
    .toBe(expectedAll.length);
  expect(await fileRowNames(page)).toEqual(expectedAll);
  await expect(files.locator("li").filter({ hasText: /^第2集/ })).toHaveCount(2);
  await expect(files.locator("li").filter({ hasText: /^第2集/ }).first()).toBeVisible();

  // SO-13: renaming an item re-sorts it on the next GET /files response.
  const target = items.find((f) => f.name === "720p");
  expect(target).toBeTruthy();
  const renamed = await apiJson(`/rooms/${code}/files/${target.id}`, {
    method: "PATCH",
    token,
    body: { name: "第4集" },
  });
  expect(renamed.status).toBe(200);
  const afterRename = await roomFiles(token, code);
  const expectedAfterRename = [
    ...expectedFolders,
    "第1集",
    "S01E02",
    "第2集",
    "E03",
    "第3话",
    "第4集",
    "05 终章",
    "EP05",
    "第10集",
    "第十二集",
    "S02E01",
    "2024 年度",
    "第2季",
    "花絮",
  ];
  expect(afterRename.map((f) => f.name)).toEqual(expectedAfterRename);
});

test("natural name order and created_at/id tie-breakers (SO-07, SO-08)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { code, token } = await setupRoom(browser, "sorttie");

  const first2 = await createItemApi(token, code, {
    name: "第2集",
    mediaType: "vod",
    url: "https://example.com/v.mp4",
    duration: 20,
  });
  await sleep(40);
  const zero2 = await createItemApi(token, code, {
    name: "第02集",
    mediaType: "vod",
    url: "https://example.com/v.mp4",
    duration: 20,
  });
  await sleep(40);
  const ep02 = await createItemApi(token, code, {
    name: "EP02",
    mediaType: "vod",
    url: "https://example.com/v.mp4",
    duration: 20,
  });
  await createItemApi(token, code, {
    name: "Track 10",
    mediaType: "vod",
    url: "https://example.com/v.mp4",
    duration: 20,
  });
  await createItemApi(token, code, {
    name: "track 2",
    mediaType: "vod",
    url: "https://example.com/v.mp4",
    duration: 20,
  });
  const extraSix = await createItemApi(token, code, {
    name: "花絮",
    mediaType: "vod",
    url: "https://example.com/v.mp4",
    duration: 20,
  });
  await sleep(40);
  const extraTen = await createItemApi(token, code, {
    name: "花絮",
    mediaType: "vod",
    url: "https://example.com/v.mp4",
    duration: 20,
  });

  const items = await roomFiles(token, code);
  // Same episode key (1,2): EP02 sorts by natural name first; 第2集 vs 第02集
  // are natural-name equal so created_at ascending decides (not lexical order).
  expect(items.slice(0, 3).map((f) => f.id)).toEqual([ep02.id, first2.id, zero2.id]);
  expect(items.slice(0, 3).map((f) => f.name)).toEqual(["EP02", "第2集", "第02集"]);
  // Case-insensitive + numeric segments: track 2 before Track 10.
  expect(items.slice(3, 5).map((f) => f.name)).toEqual(["track 2", "Track 10"]);
  // Identical names use created_at ascending (first duplicate created earlier).
  expect(items.slice(5).map((f) => f.id)).toEqual([extraSix.id, extraTen.id]);
  expect(new Date(items[5].createdAt).getTime()).toBeLessThanOrEqual(
    new Date(items[6].createdAt).getTime(),
  );
});

test("listen tree and queue follow API order; hidden lyrics do not reorder items (SO-11, RG-04)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { page, code, token } = await setupRoom(browser, "sortlisten");

  await createFolderApi(token, code, "第0集", { category: "listen" });
  for (const name of ["第10集", "第十二集", "第1集", "第2集"]) {
    await createItemApi(token, code, {
      name,
      mediaType: "audio",
      url: "https://example.com/song.mp3",
      duration: 120,
    });
  }
  await createItemApi(token, code, {
    name: "第3集",
    mediaType: "lyric",
    url: "https://example.com/song.lrc",
    duration: 0,
  });

  const apiItems = await roomFiles(token, code);
  const listenItems = apiItems.filter((f) => f.category === "listen");
  expect(listenItems.map((f) => f.name)).toEqual([
    "第0集",
    "第1集",
    "第2集",
    "第3集",
    "第10集",
    "第十二集",
  ]);
  const audioOrder = listenItems
    .filter((f) => f.kind === "item" && f.mediaType === "audio")
    .map((f) => ({ id: f.id, name: f.name }));
  expect(audioOrder.map((f) => f.name)).toEqual([
    "第1集",
    "第2集",
    "第10集",
    "第十二集",
  ]);

  await openManageFiles(page);
  await selectFilesCategory(page, "一起听");
  await expect
    .poll(async () => (await fileRowNames(page)).length, { timeout: 15_000 })
    .toBe(5);
  // Lyric entries are hidden by default but keep the remaining relative order.
  expect(await fileRowNames(page)).toEqual([
    "第0集",
    "第1集",
    "第2集",
    "第10集",
    "第十二集",
  ]);

  const files = page.locator("[data-stf-files-section]");
  await files
    .locator("[data-stf-files-path]")
    .getByRole("button", { name: "显示 .lrc 歌词文件" })
    .click();
  await expect
    .poll(async () => (await fileRowNames(page)).length, { timeout: 10_000 })
    .toBe(6);
  expect(await fileRowNames(page)).toEqual(listenItems.map((f) => f.name));

  const sock = await RoomSocket.connect(code, token);
  try {
    const firstRow = files.locator("li").filter({ hasText: /^第1集/ }).first();
    await firstRow.getByRole("button", { name: "一起听", exact: true }).click();
    const state = await sock.waitForStageState(
      (s) => Array.isArray(s?.queue) && s.queue.length === 4,
      { timeout: 20_000 },
    );
    expect(state.queue.map((track: any) => track.title)).toEqual(
      audioOrder.map((f) => f.name),
    );
    expect(state.queue.map((track: any) => track.fileId)).toEqual(
      audioOrder.map((f) => f.id),
    );
    expect(state.currentIndex).toBe(0);
    expect(state.folderId).toBe("root");
  } finally {
    sock.close();
  }
});

test("file manager regression: active highlight, UI rename re-sorts, delete and empty state (RG-06, SO-13)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { page, code, token } = await setupRoom(browser, "sortrg");
  await page.route(
    (url) => url.pathname === "/api/v1/proxy/media",
    (route) => route.fulfill({ status: 200, contentType: "video/mp4", body: Buffer.alloc(0) }),
  );
  for (const name of ["第10集", "第2集"]) {
    await createItemApi(token, code, {
      name,
      mediaType: "vod",
      url: `https://example.com/${encodeURIComponent(name)}.mp4`,
      duration: 30,
    });
  }
  const files = await openManageFiles(page);
  await selectFilesCategory(page, "一起看");
  await expect
    .poll(async () => (await fileRowNames(page)).length, { timeout: 15_000 })
    .toBe(2);
  expect(await fileRowNames(page)).toEqual(["第2集", "第10集"]);

  await files
    .locator("li")
    .filter({ hasText: /^第2集/ })
    .first()
    .getByRole("button", { name: "一起看", exact: true })
    .click();
  const active = files.locator('li[data-stf-file-active="true"]');
  await expect(active).toHaveCount(1);
  await expect(active).toContainText("第2集");

  // Rename via the UI: the active highlight follows the same file and the
  // list re-sorts by the new name on refresh.
  const row2 = files.locator("li").filter({ hasText: /^第2集/ }).first();
  await row2.getByRole("button", { name: "重命名", exact: true }).click();
  const renameInput = files.locator('input[aria-label="新的名称"]');
  await expect(renameInput).toBeVisible();
  await renameInput.fill("第1集");
  await files
    .locator("li form")
    .getByRole("button", { name: "确定", exact: true })
    .click();
  await expect
    .poll(async () => (await fileRowNames(page))[0], { timeout: 10_000 })
    .toBe("第1集");
  expect(await fileRowNames(page)).toEqual(["第1集", "第10集"]);
  expect((await roomFiles(token, code)).map((f) => f.name)).toEqual([
    "第1集",
    "第10集",
  ]);
  await expect(active).toContainText("第1集");

  // Delete an item via the confirmation dialog.
  const row10 = files.locator("li").filter({ hasText: /^第10集/ }).first();
  await row10.getByRole("button", { name: "删除", exact: true }).click();
  const confirm = page.getByRole("dialog");
  await expect(confirm).toContainText("删除文件？");
  await confirm.getByRole("button", { name: "删除", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect
    .poll(async () => (await fileRowNames(page)).length, { timeout: 10_000 })
    .toBe(1);
  expect(await fileRowNames(page)).toEqual(["第1集"]);
  expect((await roomFiles(token, code)).map((f) => f.name)).toEqual(["第1集"]);

  // Deleting the last item shows the empty-location state.
  const row1 = files.locator("li").filter({ hasText: /^第1集/ }).first();
  await row1.getByRole("button", { name: "删除", exact: true }).click();
  const confirmLast = page.getByRole("dialog");
  await expect(confirmLast).toContainText("删除文件？");
  await confirmLast.getByRole("button", { name: "删除", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(files.getByText("这个位置还没有文件")).toBeVisible();
  expect(await roomFiles(token, code)).toEqual([]);
});

test("watch auto-next follows unified order and skips folders and non-video items (SO-11, SO-12, RG-03)", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const { page, code, token } = await setupRoom(browser, "sortnext");

  await createFolderApi(token, code, "第3集");
  await createItemApi(token, code, {
    name: "第4集",
    mediaType: "live",
    url: "https://example.com/live.m3u8",
    duration: 0,
  });

  await openManageFiles(page);
  for (const name of ["第10集", "第2集", "第1集"]) {
    await uploadWatchFile(page, name, TONE);
  }

  const files = page.locator("[data-stf-files-section]");
  await expect
    .poll(async () => (await fileRowNames(page)).length, { timeout: 15_000 })
    .toBe(5);
  expect(await fileRowNames(page)).toEqual([
    "第3集",
    "第1集",
    "第2集",
    "第4集",
    "第10集",
  ]);

  const sock = await RoomSocket.connect(code, token, { autoReady: true });
  try {
    await files
      .locator("li")
      .filter({ hasText: /^第1集/ })
      .first()
      .getByRole("button", { name: "一起看", exact: true })
      .click();
    const first = await sock.waitForStageState(
      (s) => s?.source?.title === "第1集",
      { timeout: 20_000 },
    );
    expect(first.source.title).toBe("第1集");

    const second = await sock.waitForStageState(
      (s) => s?.source?.title === "第2集",
      { timeout: 20_000 },
    );
    expect(second.source).toMatchObject({ title: "第2集", autoNext: true });
    expect(second.playback.status).toBe("playing");

    // Folder 第3集 and live item 第4集 are skipped (not auto-next candidates).
    const tenth = await sock.waitForStageState(
      (s) => s?.source?.title === "第10集",
      { timeout: 20_000 },
    );
    expect(tenth.source).toMatchObject({ title: "第10集", autoNext: true });
    expect(tenth.playback.status).toBe("playing");

    const finished = await sock.waitForStageState(
      (s) => s?.source?.title === "第10集" && s?.playback?.status === "idle",
      { timeout: 20_000 },
    );
    expect(finished.source.title).toBe("第10集");
    await sleep(1200);
    expect(sock.lastStage.state.source.title).toBe("第10集");
    expect(sock.lastStage.state.playback.status).toBe("idle");

    const visitedTitles = sock.frames
      .filter(
        (frame) =>
          frame.type === "activity.state" &&
          frame.payload?.channel === "stage" &&
          frame.payload?.state?.source?.title,
      )
      .map((frame) => frame.payload.state.source.title as string);
    expect(visitedTitles).not.toContain("第3集");
    expect(visitedTitles).not.toContain("第4集");
    expect(Array.from(new Set(visitedTitles))).toEqual(["第1集", "第2集", "第10集"]);
  } finally {
    sock.close();
  }
});
