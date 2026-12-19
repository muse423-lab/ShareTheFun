import { expect, request as playwrightRequest, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { resolve } from "node:path";

export const PASSWORD = "password123";
export const FIXTURES = resolve(__dirname, "fixtures");

const E2E_BASE_URL = process.env.STF_E2E_BASE_URL ?? "http://localhost:5173";

// Room codes and usernames created during the current test, cleaned up afterEach.
const trackedRooms = new Set<string>();
const trackedUsers = new Set<string>();

export function trackRoom(code: string): void {
  if (code) trackedRooms.add(code);
}

/**
 * Delete every room created by the current test, logging in via the API as the
 * tracked users until the current owner succeeds (ownership may have been
 * transferred mid-test). Safe to call even when the test failed.
 */
export async function cleanupTestRooms(): Promise<void> {
  const rooms = [...trackedRooms];
  const users = [...trackedUsers];
  trackedRooms.clear();
  trackedUsers.clear();
  if (rooms.length === 0 || users.length === 0) return;

  const api = await playwrightRequest.newContext({ baseURL: E2E_BASE_URL });
  try {
    const remaining = new Set(rooms);
    for (const username of users) {
      if (remaining.size === 0) break;
      const login = await api.post("/api/v1/auth/login", {
        data: { identifier: username, password: PASSWORD },
      });
      if (!login.ok()) continue;
      const { token } = (await login.json()) as { token?: string };
      if (!token) continue;
      for (const code of [...remaining]) {
        const res = await api.delete(`/api/v1/rooms/${code}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok() || res.status() === 404) {
          remaining.delete(code);
        }
      }
    }
    if (remaining.size > 0) {
      console.warn(`e2e cleanup: could not delete rooms: ${[...remaining].join(", ")}`);
    }
  } catch (err) {
    console.warn(`e2e cleanup failed: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    await api.dispose();
  }
}

export function uniqueName(prefix: string): string {
  const stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  return `${prefix}_${stamp}`.slice(0, 24);
}

/** Register a fresh user through the UI and return the authenticated page. */
export async function registerUser(
  context: BrowserContext,
  username: string,
): Promise<Page> {
  trackedUsers.add(username);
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
  const code = page.url().split("/").pop() as string;
  trackRoom(code);
  return code;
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
