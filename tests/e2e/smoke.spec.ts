import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";

import {
  FIXTURES,
  cleanupTestRooms,
  createPublicRoom,
  joinRoom,
  newUserWithContext,
  registerUser,
  sendText,
  trackRoom,
  uniqueName,
} from "./helpers";

const CHAT_INPUT = 'input[placeholder="说点什么吧…"]';

test.afterEach(async () => {
  await cleanupTestRooms();
});

test("account, room, chat, reactions, recall, P2P file and plaza search", async ({
  browser,
}) => {
  const alice = await newUserWithContext(browser, "alice");
  const bob = await newUserWithContext(browser, "bob");

  const tag = `t${Date.now().toString(36).slice(-5)}${Math.random().toString(36).slice(2, 4)}`;
  const roomName = uniqueName("Room");
  const code = await createPublicRoom(alice.page, roomName, tag);
  await joinRoom(bob.page, code);

  // ---- Layout: right-side management tab, listen as a click-to-configure activity ----
  await alice.page.getByRole("tab", { name: "管理" }).click();
  await bob.page.getByRole("tab", { name: "管理" }).click();
  await expect(alice.page.getByText("房间管理")).toBeVisible();
  await expect(bob.page.getByText("仅控制者可管理活动")).toBeVisible();

  // Activity controls can be collapsed and expanded again.
  await expect(
    alice.page.getByRole("button", { name: "折叠活动控制" }),
  ).toHaveAttribute("aria-expanded", "true");
  await alice.page.getByRole("button", { name: "折叠活动控制" }).click();
  await expect(
    alice.page
      .locator("[data-stf-activity-section]")
      .getByRole("button", { name: "一起听", exact: true }),
  ).toHaveCount(0);
  await alice.page.getByRole("button", { name: "展开活动控制" }).click();
  await expect(
    alice.page
      .locator("[data-stf-activity-section]")
      .getByRole("button", { name: "一起听", exact: true }),
  ).toBeVisible();

  await alice.page.locator("[data-stf-activity-section]").getByRole("button", { name: "一起听", exact: true }).click();
  // The stage hosts no add or file-switch controls; content is added from the right file panel.
  await expect(alice.page.getByRole("button", { name: "从文件管理选择" })).toHaveCount(0);
  await expect(alice.page.getByText(/文件管理「一起听」/)).toBeVisible();
  await expect(alice.page.getByRole("button", { name: "添加歌曲" })).toHaveCount(0);
  await expect(alice.page.locator('input[placeholder="歌曲名称"]')).toHaveCount(0);
  await alice.page.getByRole("button", { name: "结束活动" }).click();
  await expect(alice.page.getByText("主舞台空闲中").first()).toBeVisible();

  // Back to the chat tab for both players.
  await alice.page.getByRole("tab", { name: "聊天" }).click();
  await bob.page.getByRole("tab", { name: "聊天" }).click();

  // ---- Text chat + reaction ----
  await sendText(alice.page, "hello smoke room");
  await expect(bob.page.getByText("hello smoke room")).toBeVisible();

  const bobRow = bob.page.locator("[data-stf-message-id]").last();
  const msgId = await bobRow.getAttribute("data-stf-message-id");
  await bobRow.getByRole("button", { name: "表情回应" }).click();
  await bobRow.getByRole("button", { name: "👍", exact: true }).click();
  const aliceRow = alice.page.locator(`[data-stf-message-id="${msgId}"]`);
  await expect(aliceRow.getByRole("button", { name: /👍/ })).toBeVisible();

  // ---- P2P file transfer: small text file ----
  await bob.page.locator("[data-stf-file-input]").setInputFiles(resolve(FIXTURES, "hello.txt"));
  await expect(alice.page.getByText("hello.txt")).toBeVisible();
  const helloRow = alice.page.locator("[data-stf-message-id]").last();
  await helloRow.locator("[data-stf-download]").click();
  const helloLink = alice.page.locator('a[download="hello.txt"]');
  await expect(helloLink).toBeVisible({ timeout: 20_000 });
  const helloContent = await alice.page.evaluate(async () => {
    const a = document.querySelector('a[download="hello.txt"]') as HTMLAnchorElement | null;
    return a ? await (await fetch(a.href)).text() : "";
  });
  expect(helloContent).toBe("ShareTheFun smoke fixture ✓\n");

  // ---- P2P file transfer: multi-chunk binary, SHA-256 verified ----
  const expectedSha = createHash("sha256")
    .update(readFileSync(resolve(FIXTURES, "payload.bin")))
    .digest("hex");
  await bob.page.locator("[data-stf-file-input]").setInputFiles(resolve(FIXTURES, "payload.bin"));
  await expect(alice.page.getByText("payload.bin")).toBeVisible();
  await alice.page.locator("[data-stf-message-id]").last().locator("[data-stf-download]").click();
  const payloadLink = alice.page.locator('a[download="payload.bin"]');
  await expect(payloadLink).toBeVisible({ timeout: 25_000 });
  const receivedSha = await alice.page.evaluate(async () => {
    const a = document.querySelector('a[download="payload.bin"]') as HTMLAnchorElement | null;
    if (!a) return "";
    const buf = await (await fetch(a.href)).arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", buf);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  });
  expect(receivedSha).toBe(expectedSha);

  // ---- Recall within 2 minutes ----
  await sendText(alice.page, "message to recall");
  await expect(bob.page.getByText("message to recall")).toBeVisible();
  await alice.page
    .locator("[data-stf-message-id]")
    .last()
    .getByRole("button", { name: "撤回" })
    .click();
  await expect(bob.page.getByText("message to recall")).toHaveCount(0);
  await expect(alice.page.getByText("message to recall")).toHaveCount(0);

  // ---- Plaza search by unique tag, then empty state ----
  await alice.page.goto("/");
  const search = alice.page.locator('input[aria-label="搜索房间名称、简介或标签…"]');
  await search.fill(tag);
  await expect(alice.page.getByText(roomName)).toBeVisible();
  await search.fill("zzz-nothing-here-xyz");
  await expect(alice.page.getByText(/没有找到和/)).toBeVisible();

  // ---- Leaving uses the themed confirmation dialog, not window.confirm ----
  await alice.page.goto(`/rooms/${code}`);
  await alice.page.getByRole("button", { name: "离开房间" }).click();
  const confirmDialog = alice.page.getByRole("dialog");
  await expect(confirmDialog).toBeVisible();
  await expect(confirmDialog.getByRole("button", { name: "确定" })).toBeVisible();
  await confirmDialog.getByRole("button", { name: "取消" }).click();
  await expect(alice.page.getByRole("dialog")).toHaveCount(0);
  await expect(alice.page).toHaveURL(new RegExp(`/rooms/${code}$`));

  await alice.context.close();
  await bob.context.close();
});


test("room visibility password policy: public forbids, private requires", async ({
  browser,
}) => {
  const ctx = await browser.newContext();
  const page = await registerUser(ctx, uniqueName("policy"));
  const roomName = uniqueName("Policy");

  // Default is private; submitting without a password is rejected client-side.
  await page.getByRole("button", { name: /创建房间/ }).first().click();
  await page.fill("#room-name", roomName);
  await expect(page.locator("#room-password")).toBeVisible();
  const createDialog = page.getByRole("dialog");
  await createDialog.getByRole("button", { name: /创建并进入/ }).click();
  await expect(createDialog.getByRole("alert")).toContainText("私密房间必须设置密码");

  // Public hides the password field; private shows it again.
  await createDialog.getByRole("button", { name: /公开/ }).click();
  await expect(page.locator("#room-password")).toHaveCount(0);
  await createDialog.getByRole("button", { name: /私密/ }).click();
  await expect(page.locator("#room-password")).toBeVisible();
  await page.fill("#room-password", "secret12");
  await createDialog.getByRole("button", { name: /创建并进入/ }).click();
  await page.waitForURL(/\/rooms\/[A-Z0-9]{6}$/, { timeout: 10_000 });
  trackRoom(page.url().split("/").pop() as string);

  // Settings: switching to public removes the password (field hidden, save ok).
  await page.getByRole("tab", { name: "管理" }).click();
  await page.getByRole("button", { name: "编辑房间" }).click();
  const settings = page.getByRole("dialog");
  await expect(settings.locator("#edit-room-password")).toBeVisible();
  await settings.getByRole("button", { name: /公开/ }).click();
  await expect(settings.locator("#edit-room-password")).toHaveCount(0);
  await settings.getByRole("button", { name: "保存修改" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Switching back to private now requires a new password.
  await page.getByRole("button", { name: "编辑房间" }).click();
  const settings2 = page.getByRole("dialog");
  await settings2.getByRole("button", { name: /私密/ }).click();
  await expect(settings2.locator("#edit-room-password")).toBeVisible();
  await settings2.getByRole("button", { name: "保存修改" }).click();
  await expect(settings2.getByRole("alert")).toContainText("私密房间必须设置密码");
  await settings2.locator("#edit-room-password").fill("secret34");
  await settings2.getByRole("button", { name: "保存修改" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await ctx.close();
});

test("synced watch timeline and gomoku game", async ({ browser }) => {
  const alice = await newUserWithContext(browser, "alice");
  const bob = await newUserWithContext(browser, "bob");
  const code = await createPublicRoom(alice.page, uniqueName("Watch"));
  await joinRoom(bob.page, code);

  // ---- Watch: media is added in the right file panel; the stage plays only ----
  await alice.page.getByRole("tab", { name: "管理" }).click();
  const watchFiles = alice.page.locator("[data-stf-files-section]");
  await watchFiles.getByRole("button", { name: "添加", exact: true }).click();
  const addVideoDialog = alice.page.getByRole("dialog");
  await addVideoDialog.locator("#file-add-name").fill("Smoke Movie");
  await addVideoDialog.locator("#file-add-url").fill("https://example.com/smoke.mp4");
  await addVideoDialog.locator("#file-add-duration").fill("120");
  await addVideoDialog.getByRole("button", { name: "添加媒体" }).click();
  await expect(alice.page.getByRole("dialog")).toHaveCount(0);
  await expect(watchFiles.locator("li", { hasText: "Smoke Movie" })).toBeVisible();
  // Play the library item in 一起看 (starts the watch activity with that source).
  await watchFiles
    .locator("li", { hasText: "Smoke Movie" })
    .getByRole("button", { name: "一起看", exact: true })
    .click();
  await expect(bob.page.getByText("Smoke Movie").first()).toBeVisible();
  await expect(alice.page.getByText("播放中").first()).toBeVisible();
  await expect(bob.page.getByText("播放中").first()).toBeVisible();

  // Wait past the 3s ready-gate fallback so the timeline starts moving.
  const readClock = async (page: Page) =>
    Number(
      await page
        .locator("[data-stf-watch-pos]")
        .first()
        .getAttribute("data-stf-watch-pos"),
    );
  await expect
    .poll(async () => await readClock(alice.page), { timeout: 10_000 })
    .toBeGreaterThan(1);
  const a1 = await readClock(alice.page);
  const b1 = await readClock(bob.page);
  expect(Math.abs(a1 - b1)).toBeLessThanOrEqual(2);

  // Manual sync control lives inside the ArtPlayer control bar and is available to every viewer.
  await expect(alice.page.locator("[data-stf-clock-offset]")).toBeVisible();
  await expect(bob.page.locator(".art-control-sync")).toHaveCount(1);
  await bob.page.locator(".art-control-sync").click();
  await expect(bob.page.getByText("已同步到当前进度")).toBeVisible();

  // Pause (ArtPlayer control) freezes both; seek +10s applies to everyone and stays paused.
  // The fake video URL never loads, so ArtPlayer's pause icon is hidden behind the play
  // icon; dispatch the pause button's click directly to emit the ArtPlayer pause action.
  await alice.page
    .locator(".art-control-playAndPause .art-icon-pause")
    .evaluate((el) => el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  await expect(bob.page.getByText("已暂停").first()).toBeVisible();
  const pausedAt = await readClock(bob.page);
  await alice.page.locator(".art-control-forward10").click();
  await expect
    .poll(async () => await readClock(bob.page), { timeout: 8000 })
    .toBeGreaterThanOrEqual(pausedAt + 9);
  const afterSeek = await readClock(bob.page);
  await bob.page.waitForTimeout(1400);
  expect(await readClock(bob.page)).toBe(afterSeek);
  await expect(bob.page.getByText("已暂停").first()).toBeVisible();

  await alice.page.getByRole("button", { name: "结束活动" }).click();
  await expect(bob.page.getByText("主舞台空闲中").first()).toBeVisible();

  // ---- Gomoku: pick via 一起玩, then seats, alternating moves, win detection ----
  await alice.page.locator("[data-stf-activity-section]").getByRole("button", { name: "一起玩", exact: true }).click();
  const gomokuPicker = alice.page.getByRole("dialog");
  await expect(gomokuPicker).toBeVisible();
  await gomokuPicker.getByRole("button", { name: "五子棋", exact: true }).click();
  await expect(bob.page.locator("[data-stf-gomoku-board]")).toBeVisible();
  await alice.page.getByRole("button", { name: "选黑棋" }).click();
  await bob.page.getByRole("button", { name: "选白棋" }).click();
  await expect(alice.page.getByText("轮到黑棋落子").first()).toBeVisible();

  const clickCell = async (page: Page, rc: string) => {
    await page.locator(`[data-stf-cell="${rc}"]`).click();
    await page.waitForTimeout(180);
  };
  // Black builds row 7 cols 5..9; white answers on row 0 cols 0..3.
  await clickCell(alice.page, "7-5");
  await clickCell(bob.page, "0-0");
  await clickCell(alice.page, "7-6");
  await clickCell(bob.page, "0-1");
  await clickCell(alice.page, "7-7");
  await clickCell(bob.page, "0-2");
  await clickCell(alice.page, "7-8");
  await clickCell(bob.page, "0-3");
  await clickCell(alice.page, "7-9");

  await expect(bob.page.getByText("黑棋获胜！").first()).toBeVisible();
  await expect(alice.page.getByText("黑棋获胜！").first()).toBeVisible();

  // End-of-game dialog: seated player restarts with first-move swap.
  const endDialog = bob.page.locator("[data-stf-gomoku-end-dialog]");
  await expect(endDialog).toBeVisible();
  await endDialog.locator("[data-stf-swap-first]").check();
  await endDialog.getByRole("button", { name: "再来一局" }).click();
  await expect
    .poll(async () => (await bob.page.locator("main").innerText()).includes("0 / 225"))
    .toBe(true);
  // After swapping, Bob (formerly white) is black and moves first.
  await expect(bob.page.getByText("轮到黑棋落子").first()).toBeVisible();
  await clickCell(bob.page, "7-7");
  await expect(alice.page.getByText("轮到白棋落子").first()).toBeVisible();

  await alice.context.close();
  await bob.context.close();
});

test("draw and guess keeps the secret word private and syncs strokes", async ({
  browser,
}) => {
  const alice = await newUserWithContext(browser, "alice");
  const bob = await newUserWithContext(browser, "bob");
  const code = await createPublicRoom(alice.page, uniqueName("Draw"));
  await joinRoom(bob.page, code);

  await alice.page.getByRole("tab", { name: "管理" }).click();
  await alice.page.locator("[data-stf-activity-section]").getByRole("button", { name: "一起玩", exact: true }).click();
  const drawPicker = alice.page.getByRole("dialog");
  await expect(drawPicker).toBeVisible();
  await drawPicker.getByRole("button", { name: "你画我猜", exact: true }).click();
  await expect(bob.page.getByRole("button", { name: "加入游戏" })).toBeVisible();
  await alice.page.getByRole("button", { name: "加入游戏" }).click();
  await bob.page.getByRole("button", { name: "加入游戏" }).click();
  await expect(alice.page.getByRole("button", { name: "开始游戏" })).toBeEnabled();
  await alice.page.getByRole("button", { name: "开始游戏" }).click();

  // Only the drawer receives the candidate words.
  await expect(alice.page.locator("[data-stf-word-candidate]")).toHaveCount(3);
  await expect(bob.page.locator("[data-stf-word-candidate]")).toHaveCount(0);
  const word = (await alice.page.locator("[data-stf-word-candidate]").first().innerText()).trim();
  await alice.page.locator("[data-stf-word-candidate]").first().click();

  await expect(alice.page.locator("[data-stf-secret-word]")).toHaveAttribute(
    "data-stf-secret-word",
    word,
  );
  await expect(bob.page.locator("[data-stf-guess-input]")).toBeVisible();
  expect(await bob.page.evaluate((w) => document.body.innerText.includes(w), word)).toBe(false);

  // Draw a stroke; both canvases must end up pixel-identical.
  const box = await alice.page.locator("[data-stf-canvas]").boundingBox();
  expect(box).not.toBeNull();
  if (!box) return;
  await alice.page.mouse.move(box.x + 80, box.y + 80);
  await alice.page.mouse.down();
  await alice.page.mouse.move(box.x + 220, box.y + 160, { steps: 6 });
  await alice.page.mouse.up();
  await expect
    .poll(
      async () => {
        const a = await alice.page.evaluate(
          () => (document.querySelector("[data-stf-canvas]") as HTMLCanvasElement).toDataURL(),
        );
        const b = await bob.page.evaluate(
          () => (document.querySelector("[data-stf-canvas]") as HTMLCanvasElement).toDataURL(),
        );
        return a === b && a.length > 3000;
      },
      { timeout: 10_000 },
    )
    .toBe(true);

  // Wrong guess gives feedback; correct guess ends the round and reveals the word.
  await bob.page.fill("[data-stf-guess-input]", "肯定不对");
  await bob.page.getByRole("button", { name: "猜一猜" }).click();
  await expect(bob.page.getByText("不对哦，再想想！")).toBeVisible();
  await bob.page.fill("[data-stf-guess-input]", word);
  await bob.page.getByRole("button", { name: "猜一猜" }).click();
  await expect(bob.page.getByText(`答案：${word}`)).toBeVisible();
  await expect(alice.page.getByText(`答案：${word}`)).toBeVisible();

  // Next round rotates the drawer to bob.
  await alice.page.getByRole("button", { name: "下一轮" }).click();
  await expect(bob.page.locator("[data-stf-word-candidate]")).toHaveCount(3);
  await expect(alice.page.locator("[data-stf-word-candidate]")).toHaveCount(0);

  await alice.context.close();
  await bob.context.close();
});

test("file manager: folders, empty location, add while playing, switch watch and listen files", async ({
  browser,
}) => {
  const alice = await newUserWithContext(browser, "alice");
  const bob = await newUserWithContext(browser, "bob");
  const code = await createPublicRoom(alice.page, uniqueName("Files"));
  await joinRoom(bob.page, code);

  await alice.page.getByRole("tab", { name: "管理" }).click();
  await bob.page.getByRole("tab", { name: "管理" }).click();

  const filesSection = alice.page.locator("[data-stf-files-section]");
  const bobFiles = bob.page.locator("[data-stf-files-section]");
  const watchTab = filesSection
    .locator("[data-stf-files-category] button")
    .filter({ hasText: "一起看" });
  const listenTab = filesSection
    .locator("[data-stf-files-category] button")
    .filter({ hasText: "一起听" });
  await expect(filesSection).toBeVisible();
  await expect(bobFiles).toBeVisible();
  await expect(watchTab).toHaveAttribute("aria-pressed", "true");
  // Location and the file area stay visible even when the library is empty.
  await expect(filesSection.locator("[data-stf-files-path]")).toContainText("全部文件");
  await expect(filesSection.getByText("这个位置还没有文件")).toBeVisible();
  await expect(bobFiles.locator("[data-stf-files-path]")).toContainText("全部文件");
  await expect(filesSection.getByRole("button", { name: "添加", exact: true })).toBeVisible();
  await expect(bobFiles.getByRole("button", { name: "添加", exact: true })).toHaveCount(0);
  // Lyric visibility toggle lives in the 全部文件 path bar and only for 一起听.
  await expect(
    filesSection.locator("[data-stf-files-path]").getByRole("button", { name: /歌词文件/ }),
  ).toHaveCount(0);

  // Watch tree: create the folder 电影 and enter it.
  await filesSection
    .locator("[data-stf-files-path]")
    .getByRole("button", { name: "新建文件夹", exact: true })
    .click();
  let dialog = alice.page.getByRole("dialog");
  await dialog.locator("#file-add-name").fill("电影");
  await dialog.getByRole("button", { name: "创建文件夹" }).click();
  await expect(alice.page.getByRole("dialog")).toHaveCount(0);
  const movieFolderRow = filesSection.locator("li", { hasText: "电影" });
  await expect(movieFolderRow).toBeVisible();
  await movieFolderRow.locator("button").first().click();
  await expect(filesSection.locator("[data-stf-files-path]")).toContainText("电影");
  await expect(filesSection.getByText("这个位置还没有文件")).toBeVisible();

  // The listen tree is separate: no watch folder, its own root location.
  await listenTab.click();
  await expect(listenTab).toHaveAttribute("aria-pressed", "true");
  await expect(filesSection.locator("[data-stf-files-path]")).not.toContainText("电影");
  await expect(filesSection.locator("li", { hasText: "电影" })).toHaveCount(0);
  await expect(filesSection.getByText("这个位置还没有文件")).toBeVisible();
  await expect(
    filesSection
      .locator("[data-stf-files-path]")
      .getByRole("button", { name: "显示 .lrc 歌词文件" }),
  ).toBeVisible();
  await filesSection
    .locator("[data-stf-files-path]")
    .getByRole("button", { name: "新建文件夹", exact: true })
    .click();
  dialog = alice.page.getByRole("dialog");
  await dialog.locator("#file-add-name").fill("歌单");
  await dialog.getByRole("button", { name: "创建文件夹" }).click();
  await expect(alice.page.getByRole("dialog")).toHaveCount(0);
  const playlistRow = filesSection.locator("li", { hasText: "歌单" });
  await expect(playlistRow).toBeVisible();
  await playlistRow.locator("button").first().click();
  await expect(filesSection.locator("[data-stf-files-path]")).toContainText("歌单");

  // Back to watch tree: its own folder location is preserved.
  await watchTab.click();
  await expect(filesSection.locator("[data-stf-files-path]")).toContainText("电影");
  await expect(filesSection.locator("li", { hasText: "歌单" })).toHaveCount(0);

  async function addLink(name: string, url: string, duration = 60) {
    await filesSection.getByRole("button", { name: "添加", exact: true }).click();
    const d = alice.page.getByRole("dialog");
    await d.locator("#file-add-name").fill(name);
    await d.locator("#file-add-url").fill(url);
    await d.locator("#file-add-duration").fill(String(duration));
    await d.getByRole("button", { name: "添加媒体" }).click();
    await expect(alice.page.getByRole("dialog")).toHaveCount(0);
    await expect(filesSection.locator("li", { hasText: name })).toBeVisible();
  }

  // Add a video inside the watch folder, then play it via the file manager.
  await addLink("Movie A", "https://example.com/movie-a.mp4");
  await filesSection
    .locator("li", { hasText: "Movie A" })
    .getByRole("button", { name: "一起看", exact: true })
    .click();
  const aliceStage = alice.page.locator("[data-stf-stage]");
  const bobStage = bob.page.locator("[data-stf-stage]");
  await expect(aliceStage).toContainText("Movie A");
  await expect(bobStage).toContainText("Movie A");

  // Adding new content while playing does not interrupt the current playback.
  await addLink("Movie B", "https://example.com/movie-b.mp4");
  await expect(aliceStage).toContainText("Movie A");
  await expect(bobStage).toContainText("Movie A");

  // The main stage no longer has a file-switch control; switch from the right file panel.
  await expect(aliceStage.getByRole("button", { name: "切换文件" })).toHaveCount(0);
  await filesSection
    .locator("li", { hasText: "Movie B" })
    .getByRole("button", { name: "一起看", exact: true })
    .click();
  await expect(aliceStage).toContainText("Movie B");
  await expect(bobStage).toContainText("Movie B");

  // Switch to the listen tree; add audio while watch keeps playing.
  await listenTab.click();
  await expect(filesSection.locator("[data-stf-files-path]")).toContainText("歌单");
  await expect(filesSection.locator("li", { hasText: "Movie B" })).toHaveCount(0);
  await addLink("Song A", "https://example.com/song-a.mp3", 30);
  await addLink("Song B", "https://example.com/song-b.mp3", 45);
  await expect(aliceStage).toContainText("Movie B");
  await expect(bobStage).toContainText("Movie B");

  // Play audio in listen from the file manager, then switch from the file panel (no stage picker).
  await filesSection
    .locator("li", { hasText: "Song A" })
    .getByRole("button", { name: "一起听", exact: true })
    .click();
  await expect(aliceStage).toContainText("Song A");
  await expect(bobStage).toContainText("Song A");
  await expect(aliceStage.getByRole("button", { name: "切换文件" })).toHaveCount(0);
  await filesSection
    .locator("li", { hasText: "Song B" })
    .getByRole("button", { name: "一起听", exact: true })
    .click();
  await expect(aliceStage).toContainText("Song B");
  await expect(bobStage).toContainText("Song B");

  // The playlist is hidden until the queue toggle button in the control bar is clicked.
  await expect(bobStage.locator("[data-stf-playlist]")).toHaveCount(0);
  const queueToggle = bobStage.getByRole("button", { name: "播放队列列表" });
  await expect(queueToggle).toHaveAttribute("aria-pressed", "false");
  await queueToggle.click();
  await expect(queueToggle).toHaveAttribute("aria-pressed", "true");
  await expect(bobStage.locator("[data-stf-playlist]")).toBeVisible();

  // Playing a song already in the playlist from the file manager switches to
  // the existing queue entry instead of appending a duplicate.
  await filesSection
    .locator("li", { hasText: "Song A" })
    .getByRole("button", { name: "一起听", exact: true })
    .click();
  await expect(aliceStage).toContainText("Song A");
  await expect(bobStage).toContainText("Song A");
  await expect(bobStage.locator("ul li", { hasText: "Song A" })).toHaveCount(1);
  await expect(bobStage.locator("ul li", { hasText: "Song B" })).toHaveCount(1);

  // Adding a song in the right-side 一起听 file panel can upload audio and its
  // .lrc lyric file together in one dialog.
  await filesSection
    .locator("[data-stf-files-path]")
    .getByRole("button", { name: "全部文件" })
    .click();
  await filesSection.getByRole("button", { name: "添加", exact: true }).click();
  const addSongDialog = alice.page.getByRole("dialog");
  await addSongDialog.getByRole("button", { name: "上传音频", exact: true }).click();
  await addSongDialog.locator("#file-add-name").fill("Song C");
  await addSongDialog
    .locator("[data-stf-file-audio-input]")
    .setInputFiles(resolve(FIXTURES, "tone.wav"));
  await addSongDialog
    .locator("[data-stf-file-lyric-input]")
    .setInputFiles(resolve(FIXTURES, "sample.lrc"));
  await addSongDialog.getByRole("button", { name: "上传并添加" }).click();
  await expect(alice.page.getByRole("dialog")).toHaveCount(0, { timeout: 15_000 });
  // .lrc files are hidden by default in 一起听 until the eye button reveals them.
  await expect(filesSection.locator("li", { hasText: "Song C" })).toHaveCount(1);
  await expect(
    filesSection.locator("li", { hasText: "Song C" }).filter({ hasText: "歌词" }),
  ).toHaveCount(0);
  await filesSection
    .locator("[data-stf-files-path]")
    .getByRole("button", { name: "显示 .lrc 歌词文件" })
    .click();
  await expect(filesSection.locator("li", { hasText: "Song C" })).toHaveCount(2);
  await expect(
    filesSection.locator("li", { hasText: "Song C" }).filter({ hasText: "歌词" }),
  ).toBeVisible();
  await expect(
    filesSection
      .locator("[data-stf-files-path]")
      .getByRole("button", { name: "隐藏 .lrc 歌词文件" }),
  ).toHaveAttribute("aria-pressed", "true");

  // Play Song C from the file manager: the uploaded .lrc is matched and shown
  // as synced lyrics inside the unified vinyl + lyric player card.
  await filesSection
    .locator("li", { hasText: "Song C" })
    .filter({ hasText: "音频" })
    .getByRole("button", { name: "一起听", exact: true })
    .click();
  await expect(aliceStage.locator("[data-stf-listen-title]")).toHaveText("Song C");
  await expect(aliceStage.locator("[data-stf-lyrics]")).toContainText("Hello lyric line");
  await expect(aliceStage.locator("[data-stf-lyrics]")).toContainText("Second lyric line");
  await expect(aliceStage.locator("[data-stf-lyric-line='0']")).toHaveAttribute("data-time", "0");
  await expect(aliceStage.locator("[data-stf-lyric-line][data-active='true']")).toHaveCount(1);
  await expect(aliceStage.locator("[data-stf-playlist]")).toHaveCount(0);
  const controls = aliceStage.locator("[data-stf-listen-controls]");
  await expect(controls).toBeVisible();
  await expect(controls.locator("[data-stf-listen-title]")).toHaveText("Song C");
  await expect(controls.locator("[data-stf-volume-slider]")).toBeVisible();
  await controls.getByRole("button", { name: "播放模式：列表循环" }).click();
  await expect(controls.getByRole("button", { name: "播放模式：单曲循环" })).toBeVisible();
  // Stage also no longer offers any add-song dialog button.
  await expect(aliceStage.getByRole("button", { name: "添加歌曲" })).toHaveCount(0);

  await alice.context.close();
  await bob.context.close();
});

test("members left-click menu: grant/revoke admin, transfer ownership and kick", async ({
  browser,
}) => {
  const alice = await newUserWithContext(browser, "alice");
  const bob = await newUserWithContext(browser, "bob");
  const carol = await newUserWithContext(browser, "carol");
  const code = await createPublicRoom(alice.page, uniqueName("Members"));
  await joinRoom(bob.page, code);
  await joinRoom(carol.page, code);

  await alice.page.getByRole("tab", { name: "成员" }).click();
  const rowFor = (page: Page, name: string) =>
    page.locator("aside li button", { hasText: name }).first();

  // Left-clicking another member opens the management submenu.
  await rowFor(alice.page, bob.username).click();
  const menu = alice.page.getByRole("menu");
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "转让房主" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "赋予管理权限" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "踢出房间" })).toBeVisible();

  // Grant admin to Bob, verify Bob sees the admin badge, then revoke and re-grant.
  await menu.getByRole("menuitem", { name: "赋予管理权限" }).click();
  await expect(menu).toHaveCount(0);
  await bob.page.getByRole("tab", { name: "成员" }).click();
  await expect(bob.page.locator("aside").getByText("管理员").first()).toBeVisible();

  await rowFor(alice.page, bob.username).click();
  await alice.page.getByRole("menu").getByRole("menuitem", { name: "取消管理权限" }).click();
  await expect(bob.page.locator("aside").getByText("管理员")).toHaveCount(0);
  await rowFor(alice.page, bob.username).click();
  await alice.page.getByRole("menu").getByRole("menuitem", { name: "赋予管理权限" }).click();
  await expect(bob.page.locator("aside").getByText("管理员").first()).toBeVisible();

  // Transfer ownership to Bob (Alice becomes admin).
  await rowFor(alice.page, bob.username).click();
  await alice.page.getByRole("menu").getByRole("menuitem", { name: "转让房主" }).click();
  const transferDialog = alice.page.getByRole("dialog");
  await expect(transferDialog).toContainText("转让房主");
  await transferDialog.getByRole("button", { name: "确认转让" }).click();
  await expect(alice.page.getByRole("dialog")).toHaveCount(0);
  await expect(bob.page.locator("aside").getByText("房主").first()).toBeVisible();
  await expect(alice.page.locator("aside").getByText("管理员").first()).toBeVisible();

  // Admin Alice no longer gets a menu for the new owner Bob.
  await rowFor(alice.page, bob.username).click();
  await expect(alice.page.getByRole("menu")).toHaveCount(0);

  // New owner Bob kicks Carol; Carol is redirected to the lobby.
  await rowFor(bob.page, carol.username).click();
  const bobMenu = bob.page.getByRole("menu");
  await bobMenu.getByRole("menuitem", { name: "踢出房间" }).click();
  const kickDialog = bob.page.getByRole("dialog");
  await expect(kickDialog).toContainText("移出成员");
  await kickDialog.getByRole("button", { name: "移出" }).click();
  await expect(bob.page.getByRole("dialog")).toHaveCount(0);
  await expect(carol.page).toHaveURL(/\/$/);
  await expect(carol.page.getByText("你已被移出房间")).toBeVisible();
  await expect(bob.page.locator("aside li button", { hasText: carol.username })).toHaveCount(0);

  await alice.context.close();
  await bob.context.close();
  await carol.context.close();
});
