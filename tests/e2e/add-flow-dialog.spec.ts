import { expect, test } from "@playwright/test";

import { cleanupTestRooms } from "./helpers";
import {
  biliVideoSearchItem,
  fulfillJson,
  mockBilibiliApis,
  mockNeteaseSearch,
  neteaseSong,
  openAddDialog,
  openFolderDialog,
  openManageFiles,
  routePath,
  selectFilesCategory,
  setupRoom,
  sleep,
} from "./flow-helpers";

test.afterEach(async () => {
  await cleanupTestRooms();
});

async function dialogTabLabels(dialog: ReturnType<typeof openAddDialog> extends Promise<infer T> ? T : never) {
  return dialog.locator("button").evaluateAll((els) =>
    els
      .map((el) => (el.textContent ?? "").trim())
      .filter((text) =>
        /^(媒体链接|上传视频|上传音频|B站视频|红果短剧|IPTV 直播|网易云音乐|QQ音乐|云存储)$/.test(
          text,
        ),
      ),
  );
}

test("dialog resets on reopen, preserves per-tab state, clears global error on tab switch, and keeps DOM hooks (UI-01, UI-02, UI-05, UI-06, UI-10)", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const { page } = await setupRoom(browser, "dlglife");
  await page.route(
    (url) => url.pathname === "/api/v1/hongguo/config",
    (route) => fulfillJson(route, 200, { enabled: true }),
  );
  await mockBilibiliApis(page, {
    searchItems: [biliVideoSearchItem(1), biliVideoSearchItem(2)],
    resolve: (input) => ({
      kind: "video",
      bvid: input,
      title: "视频标题",
      owner: "",
      cover: "",
      duration: 10,
      pages: [{ cid: 777, page: 1, title: "P1", duration: 10 }],
    }),
  });
  const files = await openManageFiles(page);
  await selectFilesCategory(page, "一起看");

  let dialog = await openAddDialog(page);
  await expect(dialog.getByRole("button", { name: "红果短剧", exact: true })).toBeVisible();
  expect(await dialogTabLabels(dialog)).toEqual([
    "媒体链接",
    "上传视频",
    "B站视频",
    "红果短剧",
    "IPTV 直播",
    "云存储",
  ]);
  // DOM hooks and accessibility labels are preserved.
  await expect(dialog.locator("#file-add-name")).toBeVisible();
  await expect(dialog.locator("#file-add-url")).toBeVisible();
  await expect(dialog.locator("#file-add-duration")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "关闭", exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "媒体链接", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(dialog.getByRole("button", { name: "B站视频", exact: true })).toHaveAttribute(
    "aria-pressed",
    "false",
  );

  // Compatibility warning hook appears for risky media extension.
  await dialog.locator("#file-add-url").fill("https://example.com/movie.avi");
  await expect(dialog.locator("[data-stf-compat-warning]")).toBeVisible();
  await dialog.locator("#file-add-name").fill("保留视频");
  await dialog.locator("#file-add-duration").fill("42");

  // Switching to Bilibili and searching preserves link state when switching back.
  await dialog.getByRole("button", { name: "B站视频", exact: true }).click();
  await dialog.locator("#file-add-url").fill("关键词");
  await dialog.getByRole("button", { name: "解析/搜索", exact: true }).click();
  const search = dialog.locator("[data-stf-bili-search]");
  await expect(search).toBeVisible();
  await search.locator('[data-stf-search-row="video:BV1aa411c701"] input[type="checkbox"]').check();
  await dialog.getByRole("button", { name: "媒体链接", exact: true }).click();
  await expect(dialog.locator("#file-add-name")).toHaveValue("保留视频");
  await expect(dialog.locator("#file-add-url")).toHaveValue("https://example.com/movie.avi");
  await expect(dialog.locator("#file-add-duration")).toHaveValue("42");
  await dialog.getByRole("button", { name: "B站视频", exact: true }).click();
  await expect(search).toBeVisible();
  await expect(
    search.locator('[data-stf-search-row="video:BV1aa411c701"] input[type="checkbox"]'),
  ).toBeChecked();

  // Global validation error sits in the bottom error area above the fixed footer.
  await dialog.getByRole("button", { name: "媒体链接", exact: true }).click();
  await dialog.locator("#file-add-name").fill("");
  await dialog.getByRole("button", { name: "添加媒体", exact: true }).click();
  const alert = dialog.getByRole("alert");
  await expect(alert).toHaveText("请填写名称");
  const alertLayout = await alert.evaluate((el) => {
    const wrapper = el.parentElement;
    const form = el.closest("form");
    const footer = wrapper?.nextElementSibling;
    return {
      insideForm: Boolean(form),
      nextHasSubmit: Boolean(footer?.querySelector('button[type="submit"]')),
      wrapperParentIsForm: wrapper?.parentElement === form,
    };
  });
  expect(alertLayout).toEqual({
    insideForm: true,
    nextHasSubmit: true,
    wrapperParentIsForm: true,
  });
  const alertBox = await alert.boundingBox();
  const submitBox = await dialog.locator('button[type="submit"]').boundingBox();
  expect(alertBox && submitBox && alertBox.y < submitBox.y).toBe(true);

  // Switching tabs clears the global error but keeps source state.
  await dialog.getByRole("button", { name: "B站视频", exact: true }).click();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(search).toBeVisible();
  await dialog.getByRole("button", { name: "媒体链接", exact: true }).click();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(dialog.locator("#file-add-url")).toHaveValue("https://example.com/movie.avi");

  // Close and reopen: entry mode + blank form; previous search/selection not remembered.
  await dialog.locator("#file-add-name").fill("关闭前名称");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  dialog = await openAddDialog(page);
  await expect(dialog.getByRole("button", { name: "媒体链接", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(dialog.locator("#file-add-name")).toHaveValue("");
  await expect(dialog.locator("#file-add-url")).toHaveValue("");
  await expect(dialog.locator("#file-add-duration")).toHaveValue("");
  await expect(dialog.locator("[data-stf-compat-warning]")).toHaveCount(0);
  await dialog.getByRole("button", { name: "B站视频", exact: true }).click();
  await expect(dialog.locator("#file-add-url")).toHaveValue("");
  await expect(dialog.locator("[data-stf-bili-search]")).toHaveCount(0);
  await dialog.getByRole("button", { name: "取消", exact: true }).click();

  // Folder entry hides the tab bar and opens in folder mode; reset again on reopen.
  dialog = await openFolderDialog(page);
  expect(await dialogTabLabels(dialog)).toEqual([]);
  await expect(dialog.locator("#file-add-name")).toBeVisible();
  await dialog.locator("#file-add-name").fill("入口文件夹");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  dialog = await openAddDialog(page);
  await expect(dialog.getByRole("button", { name: "媒体链接", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(dialog.locator("#file-add-name")).toHaveValue("");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  dialog = await openFolderDialog(page);
  expect(await dialogTabLabels(dialog)).toEqual([]);
  await expect(dialog.locator("#file-add-name")).toHaveValue("");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();

  // Listen dialog tab order has no Hongguo entry.
  await selectFilesCategory(page, "一起听");
  dialog = await openAddDialog(page);
  await sleep(100);
  expect(await dialogTabLabels(dialog)).toEqual([
    "媒体链接",
    "上传音频",
    "网易云音乐",
    "QQ音乐",
    "云存储",
  ]);
  await expect(dialog.getByRole("button", { name: "红果短剧", exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
});

test("busy blocks closing, tabs and duplicate submission; a double submit sends one request (UI-03, UI-09)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { page, code, token } = await setupRoom(browser, "dlgbusy");
  let itemPosts = 0;
  await routePath(page, `/api/v1/rooms/${code}/files/items`, async (_url, route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    itemPosts += 1;
    await sleep(1500);
    await route.continue();
  });

  await openManageFiles(page);
  await selectFilesCategory(page, "一起看");
  const dialog = await openAddDialog(page);
  await dialog.locator("#file-add-name").fill("防重复视频");
  await dialog.locator("#file-add-url").fill("https://example.com/once.mp4");

  // Simulate a synchronous double submit before React re-renders.
  await dialog.locator("form").evaluate((form) => {
    const f = form as HTMLFormElement;
    f.requestSubmit();
    f.requestSubmit();
  });

  const submit = dialog.locator('button[type="submit"]');
  await expect(submit).toBeDisabled();
  await expect(submit.locator("svg.animate-spin")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "取消", exact: true })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "关闭", exact: true })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "B站视频", exact: true })).toBeDisabled();

  // ESC and overlay clicks cannot close a busy dialog.
  await page.keyboard.press("Escape");
  await sleep(100);
  await expect(dialog).toBeVisible();
  await page.mouse.click(5, 5);
  await sleep(100);
  await expect(dialog).toBeVisible();

  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 15_000 });
  expect(itemPosts).toBe(1);
  const files = page.locator("[data-stf-files-section]");
  await expect(files.locator("li", { hasText: "防重复视频" })).toHaveCount(1);
  const res = await page.evaluate(async (roomCode) => {
    const token = localStorage.getItem("stf_auth_token");
    const r = await fetch(`/api/v1/rooms/${roomCode}/files`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    return r.json();
  }, code);
  const items = (res.items as any[]).filter((f) => f.name === "防重复视频");
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ parentId: null, category: "watch" });
  expect(token).toBeTruthy();
});

test("request race ignores stale search results and errors, and late responses after reopen (UI-04, UI-09)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { page } = await setupRoom(browser, "dlgrace");
  await mockNeteaseSearch(page, async (url) => {
    const q = url.searchParams.get("q") ?? "";
    if (q === "旧词") {
      await sleep(900);
      return {
        items: [{ kind: "song", song: neteaseSong(601, "旧结果", "旧歌手") }],
        page: 1,
        hasMore: false,
      };
    }
    if (q === "新词") {
      return {
        items: [{ kind: "song", song: neteaseSong(602, "新结果", "新歌手") }],
        page: 1,
        hasMore: false,
      };
    }
    if (q === "慢失败") {
      await sleep(900);
      return {
        __status: 500,
        body: { error: { code: "internal_error", message: "旧请求错误" } },
      };
    }
    if (q === "快成功") {
      return {
        items: [{ kind: "song", song: neteaseSong(603, "快结果", "快歌手") }],
        page: 1,
        hasMore: false,
      };
    }
    if (q === "关闭前") {
      await sleep(900);
      return {
        items: [{ kind: "song", song: neteaseSong(604, "迟到结果", "迟到歌手") }],
        page: 1,
        hasMore: false,
      };
    }
    return { items: [], page: 1, hasMore: false };
  });

  await openManageFiles(page);
  await selectFilesCategory(page, "一起听");
  let dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "网易云音乐", exact: true }).click();

  // Stale success: slow first search must not overwrite the newer result.
  await dialog.locator("#file-add-url").fill("旧词");
  await dialog.getByRole("button", { name: "解析", exact: true }).click();
  await dialog.locator("#file-add-url").fill("新词");
  await dialog.getByRole("button", { name: "解析", exact: true }).click();
  const panel = dialog.locator("[data-stf-netease-search]");
  await expect(panel.locator('[data-stf-search-row="新结果"]')).toBeVisible();
  await sleep(1100);
  await expect(panel.locator('[data-stf-search-row="新结果"]')).toBeVisible();
  await expect(dialog.getByText("旧结果")).toHaveCount(0);
  await expect(dialog.getByRole("alert")).toHaveCount(0);

  // Stale error: the older failure must not surface after the newer success.
  await dialog.locator("#file-add-url").fill("慢失败");
  await dialog.getByRole("button", { name: "解析", exact: true }).click();
  await dialog.locator("#file-add-url").fill("快成功");
  await dialog.getByRole("button", { name: "解析", exact: true }).click();
  await expect(panel.locator('[data-stf-search-row="快结果"]')).toBeVisible();
  await sleep(1100);
  await expect(panel.locator('[data-stf-search-row="快结果"]')).toBeVisible();
  await expect(dialog.getByText("旧请求错误")).toHaveCount(0);
  await expect(dialog.getByRole("alert")).toHaveCount(0);

  // Late response after closing and reopening must not populate the new session.
  await dialog.locator("#file-add-url").fill("关闭前");
  await dialog.getByRole("button", { name: "解析", exact: true }).click();
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  dialog = await openAddDialog(page);
  await dialog.getByRole("button", { name: "网易云音乐", exact: true }).click();
  await sleep(1200);
  await expect(dialog.locator("#file-add-url")).toHaveValue("");
  await expect(dialog.locator("[data-stf-netease-search]")).toHaveCount(0);
  await expect(dialog.getByText("迟到结果")).toHaveCount(0);
  await expect(dialog.getByRole("alert")).toHaveCount(0);
});
