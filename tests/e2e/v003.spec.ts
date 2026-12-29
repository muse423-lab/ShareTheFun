import { expect, test } from "@playwright/test";

import {
  cleanupTestRooms,
  createPublicRoom,
  newUserWithContext,
  trackRoom,
  uniqueName,
} from "./helpers";

test.afterEach(async () => {
  await cleanupTestRooms();
});

test("room invite link and persisted notification bell", async ({ browser }) => {
  const alice = await newUserWithContext(browser, "alice");
  const bob = await newUserWithContext(browser, "bob");
  // Private room: the invite link itself acts as the credential.
  await alice.page.getByRole("button", { name: /创建房间/ }).first().click();
  await alice.page.fill("#room-name", uniqueName("Invite"));
  await alice.page.locator("#room-password").fill("secret12");
  await alice.page.getByRole("button", { name: /创建并进入/ }).click();
  await alice.page.waitForURL(/\/rooms\/[A-Z0-9]{6}$/);
  trackRoom(alice.page.url().split("/").pop() as string);
  await expect(alice.page.getByRole("button", { name: "邀请", exact: true })).toBeVisible();

  await alice.page.getByRole("button", { name: "邀请", exact: true }).click();
  const inviteLink = alice.page.locator("input[data-stf-invite-link]");
  await expect(inviteLink).toBeVisible();
  await expect(inviteLink).toHaveValue(/\?invite=[A-Za-z0-9_-]{20,}/);
  await expect(alice.page.locator("[data-stf-invite-qr]")).toBeVisible();
  const inviteUrl = await inviteLink.inputValue();
  await alice.page.getByRole("button", { name: "关闭" }).last().click();

  await bob.page.goto(inviteUrl);
  const banner = bob.page.locator("[data-stf-invite-banner]");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText(alice.username);
  // Invite link bypasses the private-room password prompt.
  await expect(bob.page.locator("#join-password")).toHaveCount(0);
  await bob.page.getByRole("button", { name: "加入房间" }).click();
  await expect(bob.page.getByRole("button", { name: /离开房间/ })).toBeVisible();

  // Inviter receives the acceptance notification over the room WebSocket.
  await expect(alice.page.locator("[data-stf-notification-badge]")).toBeVisible();
  await alice.page.getByRole("button", { name: "通知" }).click();
  const row = alice.page.locator('[data-stf-notification-row="invite_accepted"]');
  await expect(row).toBeVisible();
  await expect(row).toContainText("已通过你的邀请加入房间");

  // The invitee's "received invite" notification became read on join.
  await expect(bob.page.locator("[data-stf-notification-badge]")).toHaveCount(0);
});

test("platform keyword search, add, and listen directory without capacity hints", async ({ browser }) => {
  const alice = await newUserWithContext(browser, "alice");
  await createPublicRoom(alice.page, uniqueName("Search"));

  await alice.page.route("**/api/v1/netease/search*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        items: [
          {
            kind: "song",
            song: {
              id: 123456,
              name: "搜索测试歌曲",
              artists: "搜索歌手",
              album: "测试专辑",
              cover: "",
              duration: 200,
              fee: 1,
              vip: true,
              playable: true,
            },
          },
        ],
        page: 1,
        hasMore: false,
      }),
    });
  });

  await alice.page.getByRole("tab", { name: "管理" }).click();
  const files = alice.page.locator("[data-stf-files-section]");
  await files
    .locator("[data-stf-files-category] button")
    .filter({ hasText: "一起听" })
    .click();
  await files.getByRole("button", { name: "添加", exact: true }).click();
  const dialog = alice.page.getByRole("dialog");
  await dialog.getByRole("button", { name: "网易云音乐", exact: true }).click();
  await expect(dialog.locator("[data-stf-listen-capacity]")).toHaveCount(0);
  await expect(dialog.locator("[data-stf-listen-truncated]")).toHaveCount(0);
  await expect(alice.page.locator("[data-stf-listen-remaining]")).toHaveCount(0);
  await dialog.locator("#file-add-url").fill("周杰伦");
  await dialog.getByRole("button", { name: "解析", exact: true }).click();

  const searchPanel = dialog.locator("[data-stf-netease-search]");
  await expect(searchPanel).toBeVisible();
  const row = searchPanel.locator("[data-stf-search-row]", {
    hasText: "搜索测试歌曲",
  });
  await expect(row).toBeVisible();
  await expect(row).toContainText("VIP");
  await searchPanel.locator('input[type="checkbox"]').check();
  await dialog.getByRole("button", { name: "添加所选（1）" }).click();
  await expect(alice.page.getByRole("dialog")).toHaveCount(0);
  await expect(files.locator("li", { hasText: "搜索测试歌曲" })).toBeVisible();

  // Reopen add dialog: no remaining-capacity hint, and adding can continue.
  await files.getByRole("button", { name: "添加", exact: true }).click();
  const dialog2 = alice.page.getByRole("dialog");
  await expect(dialog2.locator("[data-stf-listen-capacity]")).toHaveCount(0);
  await expect(dialog2.locator("[data-stf-listen-truncated]")).toHaveCount(0);
  await expect(alice.page.locator("[data-stf-listen-remaining]")).toHaveCount(0);
  await dialog2.locator("#file-add-name").fill("继续添加歌曲");
  await dialog2.locator("#file-add-url").fill("https://example.com/continue.mp3");
  await dialog2.getByRole("button", { name: "添加媒体", exact: true }).click();
  await expect(alice.page.getByRole("dialog")).toHaveCount(0);
  await expect(files.locator("li", { hasText: "继续添加歌曲" })).toBeVisible();
});

test("mobile header, notifications and light/dark theme smoke", async ({ browser }) => {
  const alice = await newUserWithContext(browser, "alice");
  await alice.page.setViewportSize({ width: 390, height: 844 });
  await alice.page.goto("/");

  const bell = alice.page.getByRole("button", { name: "通知" });
  await expect(bell).toBeVisible();
  await bell.click();
  await expect(alice.page.locator("[data-stf-notification-panel]")).toBeVisible();
  await alice.page.keyboard.press("Escape");
  await expect(alice.page.locator("[data-stf-notification-panel]")).toHaveCount(0);

  const modeBefore = await alice.page.evaluate(
    () => document.documentElement.dataset.mode ?? "",
  );
  await alice.page.getByRole("button", { name: /切换为(暗色|亮色)主题/ }).click();
  await expect
    .poll(() => alice.page.evaluate(() => document.documentElement.dataset.mode ?? ""))
    .not.toBe(modeBefore);

  const overflow = await alice.page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    inner: window.innerWidth,
  }));
  expect(overflow.scroll).toBeLessThanOrEqual(overflow.inner + 1);
});
