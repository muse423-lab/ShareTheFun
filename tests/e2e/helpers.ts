import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { resolve } from "node:path";

export const PASSWORD = "password123";
export const FIXTURES = resolve(__dirname, "fixtures");

export function uniqueName(prefix: string): string {
  const stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  return `${prefix}_${stamp}`.slice(0, 24);
}

/** Register a fresh user through the UI and return the authenticated page. */
export async function registerUser(
  context: BrowserContext,
  username: string,
): Promise<Page> {
  const page = await context.newPage();
  await page.goto("/auth");
  await page.getByRole("tab", { name: /注册/ }).click();
  await page.fill("#username", username);
  await page.fill("#password", PASSWORD);
  await page.fill("#confirm", PASSWORD);
  await page.getByRole("button", { name: "创建账号" }).click();
  await page.waitForURL("/");
  await expect(page.getByText(username).first()).toBeVisible();
  return page;
}

export async function newUserWithContext(
  browser: Browser,
  prefix: string,
): Promise<{ context: BrowserContext; page: Page; username: string }> {
  const context = await browser.newContext();
  const username = uniqueName(prefix);
  const page = await registerUser(context, username);
  return { context, page, username };
}

/** Create a public room via the dialog and return its 6-char code. */
export async function createPublicRoom(
  page: Page,
  name: string,
  tags = "",
): Promise<string> {
  await page.getByRole("button", { name: /创建房间/ }).first().click();
  await page.fill("#room-name", name);
  await page.getByRole("button", { name: /公开/ }).click();
  // Public rooms never expose a password field.
  await expect(page.locator("#room-password")).toHaveCount(0);
  if (tags) await page.fill("#room-tags", tags);
  await page.getByRole("button", { name: /创建并进入/ }).click();
  await page.waitForURL(/\/rooms\/[A-Z0-9]{6}$/);
  return page.url().split("/").pop() as string;
}

/** Join a public room from the room URL (preview gate -> join). */
export async function joinRoom(page: Page, code: string): Promise<void> {
  await page.goto(`/rooms/${code}`);
  await page.getByRole("button", { name: "加入房间" }).click();
  await expect(page.getByRole("button", { name: /离开房间/ })).toBeVisible();
}

export async function sendText(page: Page, text: string): Promise<void> {
  await page.fill('input[placeholder="说点什么吧…"]', text);
  await page.getByRole("button", { name: "发送", exact: true }).click();
}

/** Parse the first mm:ss (or h:mm:ss) clock in a string into seconds. */
export function parseClockSeconds(text: string): number {
  const m = text.match(/(\d+):(\d{2})(?::(\d{2}))?/);
  if (!m) return -1;
  if (m[3]) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  return Number(m[1]) * 60 + Number(m[2]);
}
