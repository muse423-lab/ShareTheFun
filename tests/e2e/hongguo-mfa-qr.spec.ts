import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";

import { newUserWithContext, uniqueName } from "./helpers";

// All values in this file are synthetic placeholders for local route mocking.
// No real phone numbers, verification codes, accounts, credentials, cookies,
// tokens, QR payloads or upstream addresses are used.
const BASE_URL = process.env.STF_E2E_BASE_URL ?? "http://localhost:5173";
const MOBILE = "13800000000";
const MOBILE_2 = "13900000000";
const CODE = "123456";
const CHALLENGE_ID = "challenge-synthetic-001";
const CHALLENGE_ID_2 = "challenge-synthetic-002";
const QR_SESSION_A = "0123456789abcdef0123456789abcdef";
const QR_SESSION_B = "fedcba9876543210fedcba9876543210";
const QR_SESSION_C = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
// Valid 1x1 PNG/JPEG placeholders (synthetic, not real QR payloads).
const QR_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const QR_JPEG =
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==";
const QR_SESSIONS = [QR_SESSION_A, QR_SESSION_B, QR_SESSION_C];
const SYNTHETIC_COOKIE = "sessionid=synthetic-cookie-do-not-persist";
const SYNTHETIC_TOKEN = "synthetic-token-do-not-persist";
const SYNTHETIC_UID = "uid-synthetic-001";
const SYNTHETIC_DISPLAY_NAME = "红果合成账号";
const PREFIX = "/api/v1/auth/me/bindings/hongguo";

const MFA_SMS_MESSAGE = "请保留原登录短信验证码，按指引发送短信后继续绑定";
const MFA_CHALLENGE = {
  challengeId: CHALLENGE_ID,
  mobile: "138****0000",
  requiresManualSms: true,
  directions: [{ recipient: "10000000000", text: "HG VERIFY SYNTHETIC" }],
  message: MFA_SMS_MESSAGE,
};

const MFA_REQUIRED_BODY = {
  status: "mfa_required",
  mfaRequired: true,
  message: "该账号需要完成安全验证：请保留原登录短信验证码，并按指引发送短信后继续绑定",
  mfa: MFA_CHALLENGE,
};

const SYNTHETIC_BINDING = {
  platform: "hongguo",
  displayName: SYNTHETIC_DISPLAY_NAME,
  avatarUrl: null,
  boundAt: "2026-01-01T00:00:00.000Z",
  status: "valid",
};

type Reply = { status?: number; body: unknown };
type MockHandler = (call: RecordedCall) => Reply | Promise<Reply>;

interface RecordedCall {
  method: string;
  pathname: string;
  raw: string;
  json: any;
  authorization: string;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * Intercepts every /api/v1/auth/me/bindings request in the browser and serves
 * synthetic JSON responses. Nothing in this harness touches the real backend
 * for Hongguo SMS/MFA/QR endpoints.
 */
class BindingsMock {
  calls: RecordedCall[] = [];
  listCalls = 0;
  bound = false;
  pollCalls: string[] = [];
  activePolls = 0;
  maxActivePolls = 0;

  listHandler: MockHandler = () => ({
    body: { items: this.bound ? [SYNTHETIC_BINDING] : [] },
  });
  sendHandler: MockHandler = () => ({
    body: { ok: true, error: "", errorCode: "", retryTime: 60, hasTicket: true },
  });
  loginHandler: MockHandler = () => ({ body: MFA_REQUIRED_BODY });
  verifyHandler: MockHandler = () => ({
    body: { status: "error", message: "未配置 verify mock" },
  });
  qrStartHandler: MockHandler = () => ({
    body: { sessionId: QR_SESSION_A, qrUrl: QR_PNG, expiresIn: 900 },
  });
  qrPollHandler: MockHandler = () => ({
    body: { status: "waiting", message: "使用红果短剧 App 扫码登录" },
  });

  callsTo(pathname: string, method?: string): RecordedCall[] {
    return this.calls.filter(
      (c) => c.pathname === pathname && (!method || c.method === method),
    );
  }

  pollCallsFor(sessionId: string): RecordedCall[] {
    return this.calls.filter(
      (c) =>
        c.method === "GET" &&
        c.pathname === `${PREFIX}/sms/mfa/qr/${sessionId}`,
    );
  }

  mfaQrStartCalls(): RecordedCall[] {
    return this.callsTo(`${PREFIX}/sms/mfa/qr`, "POST");
  }

  mfaQrPollCalls(): RecordedCall[] {
    return this.calls.filter(
      (c) =>
        c.method === "GET" &&
        c.pathname.startsWith(`${PREFIX}/sms/mfa/qr/`),
    );
  }

  mfaVerifyCalls(): RecordedCall[] {
    return this.callsTo(`${PREFIX}/sms/mfa/verify`, "POST");
  }

  legacyQrCalls(): RecordedCall[] {
    return this.calls.filter(
      (c) =>
        c.pathname === `${PREFIX}/qr` ||
        c.pathname.startsWith(`${PREFIX}/qr/`),
    );
  }

  async install(page: Page): Promise<void> {
    await page.route(
      (url) =>
        url.pathname === "/api/v1/auth/me/bindings" ||
        url.pathname.startsWith("/api/v1/auth/me/bindings/"),
      async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        const raw = request.postData() ?? "";
        let json: any = null;
        if (raw) {
          try {
            json = JSON.parse(raw);
          } catch {
            json = null;
          }
        }
        const call: RecordedCall = {
          method: request.method(),
          pathname: url.pathname,
          raw,
          json,
          authorization: request.headers()["authorization"] ?? "",
        };
        this.calls.push(call);

        let reply: Reply;
        try {
          if (url.pathname === "/api/v1/auth/me/bindings" && call.method === "GET") {
            this.listCalls += 1;
            reply = await this.listHandler(call);
          } else if (
            url.pathname === `${PREFIX}/sms/send` &&
            call.method === "POST"
          ) {
            reply = await this.sendHandler(call);
          } else if (
            url.pathname === `${PREFIX}/sms/login` &&
            call.method === "POST"
          ) {
            reply = await this.loginHandler(call);
          } else if (
            url.pathname === `${PREFIX}/sms/mfa/verify` &&
            call.method === "POST"
          ) {
            reply = await this.verifyHandler(call);
          } else if (
            url.pathname === `${PREFIX}/sms/mfa/qr` &&
            call.method === "POST"
          ) {
            reply = await this.qrStartHandler(call);
          } else if (
            url.pathname.startsWith(`${PREFIX}/sms/mfa/qr/`) &&
            call.method === "GET"
          ) {
            const sessionId = url.pathname.slice(`${PREFIX}/sms/mfa/qr/`.length);
            this.pollCalls.push(sessionId);
            const active = ++this.activePolls;
            if (active > this.maxActivePolls) this.maxActivePolls = active;
            try {
              reply = await this.qrPollHandler({ ...call });
            } finally {
              this.activePolls -= 1;
            }
          } else {
            reply = {
              status: 404,
              body: { error: { code: "not_found", message: "mock route not found" } },
            };
          }
          await route.fulfill({
            status: reply.status ?? 200,
            contentType: "application/json",
            body: JSON.stringify(reply.body),
          });
        } catch (err) {
          await route
            .fulfill({
              status: 500,
              contentType: "application/json",
              body: JSON.stringify({
                error: { code: "mock_failure", message: String(err) },
              }),
            })
            .catch(() => undefined);
        }
      },
    );
  }
}

const contexts: BrowserContext[] = [];

test.afterEach(async () => {
  while (contexts.length > 0) {
    const context = contexts.pop();
    await context?.close().catch(() => undefined);
  }
});

async function openAuthedPage(browser: Browser, prefix: string): Promise<Page> {
  const session = await newUserWithContext(browser, prefix);
  contexts.push(session.context);
  return session.page;
}

async function openHongguoSmsPanel(page: Page): Promise<ReturnType<Page["locator"]>> {
  await page.goto("/settings?tab=bindings");
  const card = page.locator('[data-stf-binding="hongguo"]');
  await expect(card).toBeVisible();
  await expect(
    card.getByRole("button", { name: "扫码绑定", exact: true }),
  ).toHaveCount(0);
  await card
    .getByRole("button", { name: "手机验证码登录", exact: true })
    .click();
  const panel = page.locator("[data-stf-hongguo-sms]");
  await expect(panel).toBeVisible();
  return panel;
}

async function sendCode(panel: ReturnType<Page["locator"]>): Promise<void> {
  await panel.getByRole("button", { name: "获取验证码", exact: true }).click();
  await expect(panel.getByText("验证码已发送，请查看手机短信")).toBeVisible();
}

async function fillSms(
  panel: ReturnType<Page["locator"]>,
  mobile = MOBILE,
  code = CODE,
): Promise<void> {
  await panel.locator("#hongguo-sms-mobile").fill(mobile);
  await panel.locator("#hongguo-sms-code").fill(code);
}

async function submitLogin(panel: ReturnType<Page["locator"]>): Promise<void> {
  await panel.getByRole("button", { name: "登录并绑定", exact: true }).click();
}

async function waitForCount(
  counter: () => number,
  minimum: number,
  timeout = 10_000,
): Promise<void> {
  await expect.poll(counter, { timeout }).toBeGreaterThanOrEqual(minimum);
}

function expectNoSensitiveLeak(body: string) {
  for (const forbidden of [
    SYNTHETIC_COOKIE,
    SYNTHETIC_TOKEN,
    "synthetic-cookie-do-not-persist",
    "synthetic-token-do-not-persist",

  ]) {
    expect(body).not.toContain(forbidden);
  }
}

async function expectSecretNotPersisted(page: Page): Promise<void> {
  const storage = await page.evaluate(() => ({
    local: JSON.stringify(localStorage),
    session: JSON.stringify(sessionStorage),
    cookies: document.cookie,
    html: document.documentElement.innerHTML,
  }));
  for (const value of [storage.local, storage.session, storage.cookies, storage.html]) {
    expect(value).not.toContain("synthetic-cookie-do-not-persist");
    expect(value).not.toContain("synthetic-token-do-not-persist");
  }
}

async function expectMfaGuidanceVisible(
  panel: ReturnType<Page["locator"]>,
  challenge = MFA_CHALLENGE,
  message = MFA_SMS_MESSAGE,
) {
  const mfa = panel.locator("[data-stf-hongguo-mfa]");
  await expect(mfa).toBeVisible();
  await expect(mfa.getByText("需要额外安全验证")).toBeVisible();
  await expect(
    mfa.getByText("请保留原登录短信验证码，验证时仍需使用同一条验证码"),
  ).toBeVisible();
  await expect(mfa.getByText(challenge.mobile)).toBeVisible();
  await expect(mfa.getByText(message)).toBeVisible();
  const directions = mfa.locator("[data-stf-hongguo-mfa-direction]");
  await expect(directions).toHaveCount(challenge.directions.length);
  for (let i = 0; i < challenge.directions.length; i += 1) {
    await expect(directions.nth(i)).toContainText(challenge.directions[i].recipient);
    await expect(directions.nth(i)).toContainText(challenge.directions[i].text);
  }
  await expect(
    mfa.getByRole("button", { name: "我已完成短信验证，继续绑定", exact: true }),
  ).toBeEnabled();
  return mfa;
}

function qrImage(panel: ReturnType<Page["locator"]>) {
  return panel.locator("[data-stf-hongguo-mfa-qr-image]");
}

function qrStatus(panel: ReturnType<Page["locator"]>) {
  return panel.locator("[data-stf-hongguo-mfa-qr-status]");
}

function qrRefresh(panel: ReturnType<Page["locator"]>) {
  return panel.locator("[data-stf-hongguo-mfa-qr-refresh]");
}

function qrContainer(panel: ReturnType<Page["locator"]>) {
  return panel.locator("[data-stf-hongguo-mfa-qr]");
}

function mfaContainer(panel: ReturnType<Page["locator"]>) {
  return panel.locator("[data-stf-hongguo-mfa]");
}

test.describe("Hongguo SMS MFA and Hongguo App QR verification", () => {
  test("普通入口仅提供手机验证码登录，非 MFA 登录不触发任何 MFA 扫码或验证请求", async ({
    browser,
  }) => {
    const page = await openAuthedPage(browser, "hgmfaplain");
    const mock = new BindingsMock();
    mock.loginHandler = () => {
      mock.bound = true;
      return {
        body: {
          status: "confirmed",
          binding: SYNTHETIC_BINDING,
        },
      };
    };
    await mock.install(page);

    const panel = await openHongguoSmsPanel(page);
    await fillSms(panel);
    await expect(panel.locator("#hongguo-sms-code")).toHaveValue(CODE);
    await sendCode(panel);
    await expect(
      panel.getByRole("button", { name: "重新获取验证码", exact: true }),
    ).toBeVisible();

    const loginCallsBefore = mock.callsTo(`${PREFIX}/sms/login`, "POST").length;
    await submitLogin(panel);
    await waitForCount(() => mock.callsTo(`${PREFIX}/sms/login`, "POST").length, loginCallsBefore + 1);
    const loginCall = mock.callsTo(`${PREFIX}/sms/login`, "POST").at(-1)!;
    expect(loginCall.json).toEqual({ mobile: MOBILE, code: CODE });
    expect(loginCall.raw).not.toContain("cookie");
    expect(loginCall.raw).not.toContain("token");

    await expect(panel).toHaveCount(0);
    await expect(
      page.locator('[role="status"]', { hasText: "红果短剧绑定成功" }).first(),
    ).toBeVisible();
    const card = page.locator('[data-stf-binding="hongguo"]');
    await expect(card).toContainText(SYNTHETIC_DISPLAY_NAME);
    await expect(card).toContainText("已绑定");
    await expect(
      card.getByRole("button", { name: "解除绑定", exact: true }),
    ).toBeVisible();

    // Non-MFA login must never start MFA QR, poll, verify, or legacy QR flows.
    expect(mock.mfaQrStartCalls()).toHaveLength(0);
    expect(mock.mfaQrPollCalls()).toHaveLength(0);
    expect(mock.mfaVerifyCalls()).toHaveLength(0);
    expect(mock.legacyQrCalls()).toHaveLength(0);
    await expectSecretNotPersisted(page);
  });

  test("MFA 挑战展示上行短信指引并自动启动扫码，轮询到 confirmed 后完成绑定并停止轮询", async ({
    browser,
  }) => {
    const page = await openAuthedPage(browser, "hgmfaflow");
    const mock = new BindingsMock();
    let pollIndex = 0;
    mock.qrStartHandler = () => ({
      body: { sessionId: QR_SESSION_A, qrUrl: QR_PNG, expiresIn: 900 },
    });
    mock.qrPollHandler = async () => {
      // Add a small delay so overlapping polls would be detected.
      await new Promise((resolve) => setTimeout(resolve, 120));
      pollIndex += 1;
      if (pollIndex === 1) {
        return { body: { status: "waiting", message: "使用红果短剧 App 扫码登录" } };
      }
      if (pollIndex === 2) {
        return {
          body: { status: "scanned", message: "已扫码，请在红果短剧 App 中确认" },
        };
      }
      if (pollIndex === 3) {
        return { body: { status: "verify", message: "手机已确认，正在连接账号" } };
      }
      if (pollIndex === 4) {
        mock.bound = true;
        return {
          body: {
            status: "confirmed",
            binding: SYNTHETIC_BINDING,
            // Extra unexpected fields below are synthetic and must never be
            // rendered or persisted by the browser.
            cookie: "sessionid=synthetic-cookie-do-not-persist",
            token: "synthetic-token-do-not-persist",
          },
        };
      }
      return { body: { status: "waiting", message: "unexpected extra poll" } };
    };
    await mock.install(page);

    const panel = await openHongguoSmsPanel(page);
    await fillSms(panel);
    await sendCode(panel);
    await submitLogin(panel);

    const mfa = await expectMfaGuidanceVisible(panel);
    await expect(panel.locator("#hongguo-sms-mobile")).toHaveValue(MOBILE);
    await expect(panel.locator("#hongguo-sms-code")).toHaveValue(CODE);
    await expect(panel.locator('[role="alert"]')).toHaveCount(0);
    expect(mock.legacyQrCalls()).toHaveLength(0);

    // Automatic QR start with an empty body and no sensitive fields.
    await waitForCount(() => mock.mfaQrStartCalls().length, 1);
    expect(mock.mfaQrStartCalls()).toHaveLength(1);
    const startCall = mock.mfaQrStartCalls()[0];
    expect(startCall.json === null || Object.keys(startCall.json).length === 0).toBe(true);
    expect(startCall.raw).not.toContain(MOBILE);
    expect(startCall.raw).not.toContain(CODE);
    expect(startCall.raw).not.toContain(CHALLENGE_ID);
    expect(startCall.authorization).toMatch(/^Bearer /);

    // Synthetic QR image and guidance are rendered inside the MFA area.
    await expect(qrContainer(panel)).toBeVisible();
    await expect(qrImage(panel)).toBeVisible();
    await expect(qrImage(panel)).toHaveAttribute("src", QR_PNG);
    await expect(qrImage(panel)).toHaveAttribute(
      "alt",
      "红果短剧安全验证二维码",
    );
    await expect(qrContainer(panel)).toContainText("使用红果短剧 App 扫码解除风控");
    await expect(
      mfa.getByRole("button", { name: "我已完成短信验证，继续绑定", exact: true }),
    ).toBeVisible();

    // Poll progression: waiting -> scanned -> verify -> confirmed.
    await expect(qrStatus(panel)).toContainText("等待扫码");
    await expect(qrStatus(panel)).toContainText(
      "已扫码，请在红果短剧 App 中确认",
      { timeout: 10_000 },
    );
    await expect(qrStatus(panel)).toContainText("手机已确认", {
      timeout: 10_000,
    });
    await expect(panel).toHaveCount(0, { timeout: 10_000 });

    // Success path: toast + refreshed binding list.
    await expect(
      page.locator('[role="status"]', { hasText: "红果短剧绑定成功" }).first(),
    ).toBeVisible();
    const card = page.locator('[data-stf-binding="hongguo"]');
    await expect(card).toContainText(SYNTHETIC_DISPLAY_NAME);
    await expect(card).toContainText("已绑定");
    await expect(card).toContainText("登录有效");

    // Polls were only for the active session, never overlapped, and stopped.
    expect(mock.pollCalls.length).toBeGreaterThanOrEqual(4);
    expect(mock.pollCalls.every((id) => id === QR_SESSION_A)).toBe(true);
    expect(mock.maxActivePolls).toBe(1);
    const pollsAtFinish = mock.pollCalls.length;
    await page.waitForTimeout(2600);
    expect(mock.pollCalls.length).toBe(pollsAtFinish);
    expect(mock.legacyQrCalls()).toHaveLength(0);
    expect(mock.mfaVerifyCalls()).toHaveLength(0);

    await expectSecretNotPersisted(page);
    const bodyText = await page.locator("body").innerText();
    expectNoSensitiveLeak(bodyText);
  });

  test("扫码过期后显示刷新入口并停止轮询，刷新期间防重复且展示新二维码", async ({
    browser,
  }) => {
    const page = await openAuthedPage(browser, "hgmfaexpire");
    const mock = new BindingsMock();
    let startIndex = 0;
    const secondStart = deferred<Reply>();
    let secondStartHeld = false;
    mock.qrStartHandler = async () => {
      startIndex += 1;
      if (startIndex === 1) {
        return { body: { sessionId: QR_SESSION_A, qrUrl: QR_PNG, expiresIn: 900 } };
      }
      if (startIndex === 2) {
        secondStartHeld = true;
        return secondStart.promise;
      }
      return { body: { sessionId: QR_SESSION_B, qrUrl: QR_JPEG, expiresIn: 900 } };
    };
    mock.qrPollHandler = async (call) => {
      if (call.pathname.endsWith(QR_SESSION_A)) {
        return {
          body: { status: "expired", message: "二维码已失效，请刷新二维码" },
        };
      }
      return { body: { status: "waiting", message: "使用红果短剧 App 扫码登录" } };
    };
    await mock.install(page);

    const panel = await openHongguoSmsPanel(page);
    await fillSms(panel);
    await submitLogin(panel);
    await expectMfaGuidanceVisible(panel);
    await expect(qrImage(panel)).toHaveAttribute("src", QR_PNG);

    await expect(qrStatus(panel)).toContainText("二维码已失效，请刷新后重试", {
      timeout: 10_000,
    });
    const refresh = qrRefresh(panel);
    await expect(refresh).toBeEnabled();
    await expect(refresh).toHaveText("刷新二维码");
    expect(mock.pollCalls).toEqual([QR_SESSION_A]);
    await page.waitForTimeout(2400);
    expect(mock.pollCalls).toHaveLength(1);

    // Refresh: hold the second start to verify duplicate click protection.
    await refresh.click();
    await expect.poll(() => secondStartHeld).toBe(true);
    await expect(refresh).toBeDisabled();
    await expect(refresh).toContainText("刷新中…");
    await refresh.dispatchEvent("click");
    await refresh.dispatchEvent("click");
    await page.waitForTimeout(150);
    expect(mock.mfaQrStartCalls()).toHaveLength(2);
    await expect(mock.mfaQrStartCalls()[1]).toBeTruthy();
    expect(mock.mfaQrStartCalls()[1].raw).not.toContain(MOBILE);
    expect(mock.mfaQrStartCalls()[1].raw).not.toContain(CODE);

    // Release the second start with a new session and JPEG data URL.
    secondStart.resolve({
      body: { sessionId: QR_SESSION_B, qrUrl: QR_JPEG, expiresIn: 900 },
    });
    await expect(qrImage(panel)).toHaveAttribute("src", QR_JPEG);
    await expect(refresh).toBeEnabled();
    await expect(qrStatus(panel)).toContainText("等待扫码");

    // Old session A is not polled again; new session B resumes polling.
    await waitForCount(
      () => mock.pollCalls.filter((id) => id === QR_SESSION_B).length,
      1,
    );
    expect(mock.pollCalls.filter((id) => id === QR_SESSION_A)).toHaveLength(1);
    await page.waitForTimeout(2200);
    expect(
      mock.pollCalls.filter((id) => id === QR_SESSION_A),
    ).toHaveLength(1);

    // Refreshing QR keeps the manual SMS fallback intact.
    await expect(
      panel
        .locator("[data-stf-hongguo-mfa]")
        .getByRole("button", { name: "我已完成短信验证，继续绑定", exact: true }),
    ).toBeEnabled();
    await expect(panel.locator("#hongguo-sms-code")).toHaveValue(CODE);
  });

  test("扫码 start 502 与扫码 error 显示可读错误；手动短信验证可暂停重试直到 confirmed", async ({
    browser,
  }) => {
    const page = await openAuthedPage(browser, "hgqrfail");
    const mock = new BindingsMock();
    let startIndex = 0;
    mock.qrStartHandler = () => {
      startIndex += 1;
      if (startIndex === 1) {
        return {
          status: 502,
          body: {
            error: {
              code: "binding_upstream",
              message: "红果扫码验证暂不可用，请使用手机上行短信验证",
            },
          },
        };
      }
      if (startIndex === 2) {
        return { body: { sessionId: QR_SESSION_A, qrUrl: QR_PNG, expiresIn: 900 } };
      }
      return { body: { sessionId: QR_SESSION_B, qrUrl: QR_JPEG, expiresIn: 900 } };
    };
    let pollIndex = 0;
    mock.qrPollHandler = async () => {
      pollIndex += 1;
      if (pollIndex === 1) {
        return {
          body: {
            status: "error",
            message: "扫码登录暂时无法完成，请刷新二维码重试",
          },
        };
      }
      return { body: { status: "waiting", message: "使用红果短剧 App 扫码登录" } };
    };

    const verifyDeferred = deferred<Reply>();
    let verifyIndex = 0;
    mock.verifyHandler = async (call) => {
      verifyIndex += 1;
      if (verifyIndex === 1) return verifyDeferred.promise;
      if (verifyIndex === 2) {
        return {
          body: {
            status: "error",
            message: "验证码不正确或安全验证未通过，请核对原短信验证码后重试",
          },
        };
      }
      mock.bound = true;
      return {
        body: { status: "confirmed", binding: SYNTHETIC_BINDING },
      };
    };
    await mock.install(page);

    const panel = await openHongguoSmsPanel(page);
    await fillSms(panel);
    await submitLogin(panel);
    const mfa = await expectMfaGuidanceVisible(panel);

    // Start failure: readable error, no empty QR image, retry entry, no auto-retry loop.
    await expect(qrStatus(panel)).toContainText(
      "红果扫码验证暂不可用，请使用手机上行短信验证",
    );
    await expect(qrStatus(panel)).toHaveAttribute("role", "alert");
    await expect(qrImage(panel)).toHaveCount(0);
    const refresh = qrRefresh(panel);
    await expect(refresh).toBeEnabled();
    await expect(refresh).toHaveText("重试");
    expect(mock.mfaQrStartCalls()).toHaveLength(1);
    await page.waitForTimeout(2300);
    expect(mock.mfaQrStartCalls()).toHaveLength(1);
    await expect(mfa).toBeVisible();
    await expect(
      mfa.getByRole("button", { name: "我已完成短信验证，继续绑定", exact: true }),
    ).toBeEnabled();

    // Retry -> QR session A; poll returns error -> readable error and polling stops.
    await refresh.click();
    await expect(qrImage(panel)).toHaveAttribute("src", QR_PNG);
    await expect(qrStatus(panel)).toContainText(
      "扫码登录暂时无法完成，请刷新二维码重试",
      { timeout: 10_000 },
    );
    await expect(qrStatus(panel)).toHaveAttribute("role", "alert");
    await expect(refresh).toHaveText("重试");
    const pollsAfterError = mock.mfaQrPollCalls().length;
    expect(pollsAfterError).toBe(1);
    await page.waitForTimeout(2300);
    expect(mock.mfaQrPollCalls()).toHaveLength(pollsAfterError);

    // Retry again -> QR session B and polling resumes.
    await refresh.click();
    await expect(qrImage(panel)).toHaveAttribute("src", QR_JPEG);
    await expect(qrStatus(panel)).toContainText("等待扫码");
    await waitForCount(
      () => mock.pollCalls.filter((id) => id === QR_SESSION_B).length,
      1,
    );

    // Manual SMS verification: busy state, duplicate-click protection, exact body.
    const submit = mfa.locator("[data-stf-hongguo-mfa-submit]");
    await expect(submit).toContainText("我已完成短信验证，继续绑定");
    await submit.click();
    await expect(submit).toBeDisabled();
    await expect(submit).toContainText("验证中…");
    await submit.dispatchEvent("click");
    await submit.dispatchEvent("click");
    await waitForCount(() => mock.mfaVerifyCalls().length, 1);
    await page.waitForTimeout(120);
    expect(mock.mfaVerifyCalls()).toHaveLength(1);
    const firstVerifyBody = mock.mfaVerifyCalls()[0].json;
    expect(firstVerifyBody).toEqual({
      mobile: MOBILE,
      code: CODE,
      challengeId: CHALLENGE_ID,
    });
    expect(mock.mfaVerifyCalls()[0].raw).not.toContain("cookie");
    expect(mock.mfaVerifyCalls()[0].raw).not.toContain("token");

    verifyDeferred.resolve({
      body: {
        status: "mfa_pending",
        pending: true,
        message: "尚未确认收到短信，请稍后重试",
        mfa: {
          ...MFA_CHALLENGE,
          message: "安全验证需要重新确认，请按最新指引发送短信后重试",
          directions: [
            { recipient: "10000000001", text: "HG VERIFY SYNTHETIC RETRY" },
          ],
        },
      },
    });

    // Pending keeps challenge, inputs, guidance (updated) and QR polling alive.
    const pending = panel.locator("[data-stf-hongguo-mfa-pending]");
    await expect(pending).toBeVisible();
    await expect(pending).toContainText("尚未确认收到短信，请稍后重试");
    await expect(pending).toContainText("再次点击");
    await expect(submit).toBeEnabled();
    const directions = mfa.locator("[data-stf-hongguo-mfa-direction]");
    await expect(directions).toHaveCount(1);
    await expect(directions.first()).toContainText("10000000001");
    await expect(directions.first()).toContainText("HG VERIFY SYNTHETIC RETRY");
    await expect(panel.locator("#hongguo-sms-mobile")).toHaveValue(MOBILE);
    await expect(panel.locator("#hongguo-sms-code")).toHaveValue(CODE);
    const pollsBeforePendingCheck = mock.mfaQrPollCalls().length;
    await waitForCount(() => mock.mfaQrPollCalls().length, pollsBeforePendingCheck + 1, 6_000);

    // Non-terminal verification error keeps the challenge and QR polling.
    await submit.click();
    await waitForCount(() => mock.mfaVerifyCalls().length, 2);
    await expect(
      panel.locator('[role="alert"]', {
        hasText: "验证码不正确或安全验证未通过",
      }),
    ).toBeVisible();
    await expect(mfa).toBeVisible();
    await expect(pending).toHaveCount(0);
    await expect(submit).toBeEnabled();
    await expect(panel.locator("#hongguo-sms-code")).toHaveValue(CODE);
    expect(mock.mfaVerifyCalls()[1].json).toEqual({
      mobile: MOBILE,
      code: CODE,
      challengeId: CHALLENGE_ID,
    });
    const pollsBeforeFinalVerify = mock.mfaQrPollCalls().length;
    await submit.click();
    await waitForCount(() => mock.mfaVerifyCalls().length, 3);
    expect(mock.mfaVerifyCalls()[2].json).toEqual({
      mobile: MOBILE,
      code: CODE,
      challengeId: CHALLENGE_ID,
    });
    await expect(panel).toHaveCount(0);
    await expect(
      page.locator('[role="status"]', { hasText: "红果短剧绑定成功" }).first(),
    ).toBeVisible();
    const card = page.locator('[data-stf-binding="hongguo"]');
    await expect(card).toContainText(SYNTHETIC_DISPLAY_NAME);
    await expect(card).toContainText("已绑定");

    // Manual confirmation stops QR polling.
    const pollsAfterDone = mock.mfaQrPollCalls().length;
    expect(pollsAfterDone).toBeGreaterThanOrEqual(pollsBeforeFinalVerify);
    await page.waitForTimeout(2400);
    expect(mock.mfaQrPollCalls()).toHaveLength(pollsAfterDone);
    await expectSecretNotPersisted(page);
  });

  test("手动短信验证收到终止性过期错误时清除挑战并停止扫码轮询", async ({
    browser,
  }) => {
    const page = await openAuthedPage(browser, "hgterminal");
    const mock = new BindingsMock();
    mock.loginHandler = () => ({ body: MFA_REQUIRED_BODY });
    mock.qrStartHandler = () => ({
      body: { sessionId: QR_SESSION_A, qrUrl: QR_PNG, expiresIn: 900 },
    });
    mock.qrPollHandler = () => ({
      body: { status: "waiting", message: "使用红果短剧 App 扫码登录" },
    });
    mock.verifyHandler = () => ({
      body: {
        status: "error",
        message: "安全验证已过期，请重新发送验证码后重试",
      },
    });
    await mock.install(page);

    const panel = await openHongguoSmsPanel(page);
    await fillSms(panel);
    await submitLogin(panel);
    const mfa = await expectMfaGuidanceVisible(panel);
    await expect(qrImage(panel)).toHaveAttribute("src", QR_PNG);
    await waitForCount(() => mock.mfaQrPollCalls().length, 1);

    await mfa
      .getByRole("button", { name: "我已完成短信验证，继续绑定", exact: true })
      .click();
    await expect(
      panel.locator('[role="alert"]', {
        hasText: "安全验证已过期，请重新发送验证码后重试",
      }),
    ).toBeVisible();
    // Terminal errors clear challenge, guidance and QR state without closing panel.
    await expect(mfaContainer(panel)).toHaveCount(0);
    await expect(qrContainer(panel)).toHaveCount(0);
    await expect(qrImage(panel)).toHaveCount(0);
    await expect(panel).toBeVisible();
    await expect(panel.locator("#hongguo-sms-mobile")).toHaveValue(MOBILE);
    await expect(panel.locator("#hongguo-sms-code")).toHaveValue(CODE);

    const pollsAtClear = mock.mfaQrPollCalls().length;
    expect(pollsAtClear).toBe(1);
    await page.waitForTimeout(2500);
    expect(mock.mfaQrPollCalls()).toHaveLength(pollsAtClear);
    expect(mock.mfaQrStartCalls()).toHaveLength(1);
  });

  test("重新发送验证码、修改手机号、关闭并重开面板会清空挑战与二维码并停止轮询（丢弃迟到响应）", async ({
    browser,
  }) => {
    const page = await openAuthedPage(browser, "hgclear");
    const mock = new BindingsMock();
    const qrSessions = [QR_SESSION_A, QR_SESSION_B, QR_SESSION_C];
    let startIndex = 0;
    mock.qrStartHandler = () => {
      const index = startIndex;
      startIndex += 1;
      return {
        body: {
          sessionId: qrSessions[Math.min(index, qrSessions.length - 1)],
          qrUrl: index % 2 === 0 ? QR_PNG : QR_JPEG,
          expiresIn: 900,
        },
      };
    };
    const firstPoll = deferred<Reply>();
    let firstPollServed = false;
    mock.qrPollHandler = async () => {
      if (!firstPollServed) {
        firstPollServed = true;
        return firstPoll.promise;
      }
      return { body: { status: "waiting", message: "使用红果短剧 App 扫码登录" } };
    };
    await mock.install(page);

    const panel = await openHongguoSmsPanel(page);
    await fillSms(panel);
    await sendCode(panel);
    await submitLogin(panel);
    await expectMfaGuidanceVisible(panel);
    await expect(qrImage(panel)).toHaveAttribute("src", QR_PNG);
    await waitForCount(() => mock.mfaQrPollCalls().length, 1);

    // A late confirmed poll arriving after the mobile number changed must be dropped.
    await panel.locator("#hongguo-sms-mobile").fill(MOBILE_2);
    await expect(mfaContainer(panel)).toHaveCount(0);
    await expect(qrContainer(panel)).toHaveCount(0);
    firstPoll.resolve({
      body: { status: "confirmed", binding: SYNTHETIC_BINDING },
    });
    await page.waitForTimeout(350);
    await expect(panel).toBeVisible();
    await expect(mfaContainer(panel)).toHaveCount(0);
    await expect(qrContainer(panel)).toHaveCount(0);
    await expect(
      page.locator('[role="status"]', { hasText: "红果短剧绑定成功" }),
    ).toHaveCount(0);

    // Login again with the original mobile to enter MFA once more.
    await panel.locator("#hongguo-sms-mobile").fill(MOBILE);
    await panel.locator("#hongguo-sms-code").fill(CODE);
    await submitLogin(panel);
    await expectMfaGuidanceVisible(panel);
    await expect(qrImage(panel)).toHaveAttribute("src", QR_JPEG);
    expect(mock.mfaQrStartCalls()).toHaveLength(2);
    const pollsBeforeResend = mock.mfaQrPollCalls().length;

    // Resending the code clears MFA/QR and stops polling.
    await panel
      .getByRole("button", { name: "重新获取验证码", exact: true })
      .click();
    await expect(panel.getByText("验证码已发送，请查看手机短信")).toBeVisible();
    await expect(mfaContainer(panel)).toHaveCount(0);
    await expect(qrContainer(panel)).toHaveCount(0);
    await expect(qrImage(panel)).toHaveCount(0);
    await page.waitForTimeout(2400);
    expect(mock.mfaQrPollCalls()).toHaveLength(pollsBeforeResend);
    expect(mock.mfaQrStartCalls()).toHaveLength(2);

    // Login again, then close the panel; reopening must be clean.
    await submitLogin(panel);
    await expectMfaGuidanceVisible(panel);
    await expect(qrImage(panel)).toHaveAttribute("src", QR_PNG);
    expect(mock.mfaQrStartCalls()).toHaveLength(3);

    await panel.getByRole("button", { name: "取消", exact: true }).click();
    await expect(panel).toHaveCount(0);
    const pollsAtClose = mock.mfaQrPollCalls().length;
    await page.waitForTimeout(2400);
    expect(mock.mfaQrPollCalls()).toHaveLength(pollsAtClose);

    await page
      .locator('[data-stf-binding="hongguo"]')
      .getByRole("button", { name: "手机验证码登录", exact: true })
      .click();
    await expect(panel).toBeVisible();
    await expect(mfaContainer(panel)).toHaveCount(0);
    await expect(qrContainer(panel)).toHaveCount(0);
    await expect(qrImage(panel)).toHaveCount(0);
    expect(mock.mfaQrStartCalls()).toHaveLength(3);
  });

  test("切换绑定标签停止轮询并清空状态；关闭面板后迟到的 start 响应不恢复二维码", async ({
    browser,
  }) => {
    const page = await openAuthedPage(browser, "hgtab");
    const mock = new BindingsMock();
    const firstStart = deferred<Reply>();
    let startIndex = 0;
    mock.qrStartHandler = async () => {
      startIndex += 1;
      if (startIndex === 1) return firstStart.promise;
      return { body: { sessionId: QR_SESSION_B, qrUrl: QR_JPEG, expiresIn: 900 } };
    };
    mock.qrPollHandler = () => ({
      body: { status: "waiting", message: "使用红果短剧 App 扫码登录" },
    });
    await mock.install(page);

    const panel = await openHongguoSmsPanel(page);
    await fillSms(panel);
    await submitLogin(panel);
    await expectMfaGuidanceVisible(panel);
    await waitForCount(() => mock.mfaQrStartCalls().length, 1);
    await expect(qrStatus(panel)).toContainText("正在获取二维码");

    // Close while start is still in flight; late start must not render or poll.
    await panel.getByRole("button", { name: "取消", exact: true }).click();
    await expect(panel).toHaveCount(0);
    firstStart.resolve({
      body: { sessionId: QR_SESSION_A, qrUrl: QR_PNG, expiresIn: 900 },
    });
    await page.waitForTimeout(350);
    expect(mock.mfaQrPollCalls()).toHaveLength(0);

    await page
      .locator('[data-stf-binding="hongguo"]')
      .getByRole("button", { name: "手机验证码登录", exact: true })
      .click();
    await expect(panel).toBeVisible();
    await expect(mfaContainer(panel)).toHaveCount(0);
    await expect(qrImage(panel)).toHaveCount(0);
    expect(mock.mfaQrStartCalls()).toHaveLength(1);

    // Enter MFA again (second start succeeds), wait for the first poll, then
    // switch tabs: polling stops and reopening is clean.
    await fillSms(panel);
    await submitLogin(panel);
    await expectMfaGuidanceVisible(panel);
    await expect(qrImage(panel)).toHaveAttribute("src", QR_JPEG);
    expect(mock.mfaQrStartCalls()).toHaveLength(2);
    await waitForCount(() => mock.mfaQrPollCalls().length, 1);

    await page.getByRole("tab", { name: "基本信息", exact: true }).first().click();
    await expect(page.locator("[data-stf-hongguo-sms]")).toHaveCount(0);
    const pollsAtSwitch = mock.mfaQrPollCalls().length;
    await page.waitForTimeout(2400);
    expect(mock.mfaQrPollCalls()).toHaveLength(pollsAtSwitch);

    await page.getByRole("tab", { name: "账号绑定", exact: true }).first().click();
    await expect(page.locator('[data-stf-bindings]')).toBeVisible();
    await expect(page.locator("[data-stf-hongguo-sms]")).toHaveCount(0);
    await page
      .locator('[data-stf-binding="hongguo"]')
      .getByRole("button", { name: "手机验证码登录", exact: true })
      .click();
    await expect(page.locator("[data-stf-hongguo-sms]")).toBeVisible();
    await expect(page.locator("[data-stf-hongguo-mfa]")).toHaveCount(0);
    await expect(page.locator("[data-stf-hongguo-mfa-qr]")).toHaveCount(0);
    expect(mock.mfaQrStartCalls()).toHaveLength(2);
  });

  test("刷新二维码后旧会话迟到的 confirmed 响应被丢弃，新会话继续轮询", async ({
    browser,
  }) => {
    const page = await openAuthedPage(browser, "hgracerf");
    const mock = new BindingsMock();
    let startIndex = 0;
    mock.qrStartHandler = () => {
      startIndex += 1;
      if (startIndex === 1) {
        return { body: { sessionId: QR_SESSION_A, qrUrl: QR_PNG, expiresIn: 900 } };
      }
      return { body: { sessionId: QR_SESSION_B, qrUrl: QR_JPEG, expiresIn: 900 } };
    };
    const stalePoll = deferred<Reply>();
    let staleHeld = false;
    mock.qrPollHandler = async (call) => {
      if (call.pathname.endsWith(QR_SESSION_A) && !staleHeld) {
        staleHeld = true;
        return stalePoll.promise;
      }
      return { body: { status: "waiting", message: "使用红果短剧 App 扫码登录" } };
    };
    await mock.install(page);

    const panel = await openHongguoSmsPanel(page);
    await fillSms(panel);
    await sendCode(panel);
    await submitLogin(panel);
    await expectMfaGuidanceVisible(panel);
    await expect(qrImage(panel)).toHaveAttribute("src", QR_PNG);
    await waitForCount(() => mock.pollCallsFor(QR_SESSION_A).length, 1);

    // Refresh starts session B while session A's poll is still in flight.
    await qrRefresh(panel).click();
    await expect(qrImage(panel)).toHaveAttribute("src", QR_JPEG);
    expect(mock.mfaQrStartCalls()).toHaveLength(2);

    // A late confirmed for the old session must not close the panel or bind.
    mock.bound = true;
    stalePoll.resolve({
      body: { status: "confirmed", binding: SYNTHETIC_BINDING },
    });
    await page.waitForTimeout(400);
    await expect(panel).toBeVisible();
    await expect(mfaContainer(panel)).toBeVisible();
    await expect(qrContainer(panel)).toBeVisible();
    await expect(qrImage(panel)).toHaveAttribute("src", QR_JPEG);
    await expect(
      page.locator('[role="status"]', { hasText: "红果短剧绑定成功" }),
    ).toHaveCount(0);
    await expect(qrStatus(panel)).toContainText("等待扫码");

    // Only session B keeps polling from now on.
    await waitForCount(() => mock.pollCallsFor(QR_SESSION_B).length, 1);
    expect(mock.pollCallsFor(QR_SESSION_A)).toHaveLength(1);
    await page.waitForTimeout(2200);
    expect(mock.pollCallsFor(QR_SESSION_A)).toHaveLength(1);
    expect(mock.pollCallsFor(QR_SESSION_B).length).toBeGreaterThanOrEqual(1);
    // Manual challenge was not cleared by refreshing the QR code.
    await expect(
      mfaContainer(panel).getByRole("button", {
        name: "我已完成短信验证，继续绑定",
        exact: true,
      }),
    ).toBeEnabled();
  });

  test("移动端视口下扫码区与上行短信指引纵向堆叠，长指引换行不溢出", async ({
    browser,
  }) => {
    const session = await newUserWithContext(browser, "hgmfamob");
    contexts.push(session.context);
    const page = session.page;
    await page.setViewportSize({ width: 390, height: 844 });
    const longDirection = {
      recipient: "100000000001234567890123",
      text:
        "HG LONG SIGNAL " +
        "SYNTHETIC-DIRECTION-TEXT-".repeat(12),
    };
    const longChallenge = {
      ...MFA_CHALLENGE,
      directions: [longDirection],
      message: "请按页面指引完成安全验证并继续绑定",
    };
    const mock = new BindingsMock();
    mock.loginHandler = () => ({
      body: {
        ...MFA_REQUIRED_BODY,
        mfa: longChallenge,
      },
    });
    mock.qrStartHandler = () => ({
      body: { sessionId: QR_SESSION_A, qrUrl: QR_PNG, expiresIn: 900 },
    });
    await mock.install(page);

    const panel = await openHongguoSmsPanel(page);
    await fillSms(panel);
    await submitLogin(panel);
    await expectMfaGuidanceVisible(panel, longChallenge, longChallenge.message);
    await expect(qrImage(panel)).toBeVisible();
    await expect(panel.locator("[data-stf-hongguo-mfa-qr-status]")).toContainText(
      "等待扫码",
    );

    const layout = await panel.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      viewportWidth: window.innerWidth,
    }));
    expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth + 1);

    const qrBox = await qrContainer(panel).boundingBox();
    const directionBox = await panel
      .locator("[data-stf-hongguo-mfa-direction]")
      .first()
      .boundingBox();
    const submitBox = await panel
      .locator("[data-stf-hongguo-mfa-submit]")
      .boundingBox();
    expect(qrBox).not.toBeNull();
    expect(directionBox).not.toBeNull();
    expect(submitBox).not.toBeNull();
    for (const box of [qrBox!, directionBox!, submitBox!]) {
      expect(box.x).toBeGreaterThanOrEqual(-1);
      expect(box.x + box.width).toBeLessThanOrEqual(layout.viewportWidth + 1);
    }
    // QR verification area stacks above the manual SMS instructions.
    expect(qrBox!.y + qrBox!.height).toBeLessThanOrEqual(directionBox!.y + 1);
    await expect(panel.locator("[data-stf-hongguo-mfa-submit]")).toBeEnabled();
    expect(mock.pollCalls.length).toBeLessThanOrEqual(1);
  });

  test("真实后端 MFA 扫码/验证端点鉴权与输入校验、归属隔离、旧红果 QR 仍禁用", async () => {
    const apiJson = async <T = any>(
      path: string,
      opts: { method?: string; token?: string; body?: unknown } = {},
    ): Promise<{ status: number; data: T }> => {
      const res = await fetch(`${BASE_URL}/api/v1${path}`, {
        method: opts.method ?? "GET",
        headers: {
          Accept: "application/json",
          ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
      const text = await res.text();
      let data: any = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = text;
        }
      }
      return { status: res.status, data: data as T };
    };

    const verifyBody = {
      mobile: MOBILE,
      code: CODE,
      challengeId: CHALLENGE_ID,
    };

    // Unauthenticated requests are rejected with the standard envelope.
    const unauthStart = await apiJson("/auth/me/bindings/hongguo/sms/mfa/qr", {
      method: "POST",
    });
    expect(unauthStart.status).toBe(401);
    expect(unauthStart.data.error.code).toBe("unauthenticated");
    expect(JSON.stringify(unauthStart.data)).not.toContain("cookie");
    expect(JSON.stringify(unauthStart.data)).not.toContain("token");

    const unauthPoll = await apiJson(
      `/auth/me/bindings/hongguo/sms/mfa/qr/${QR_SESSION_A}`,
    );
    expect(unauthPoll.status).toBe(401);
    expect(unauthPoll.data.error.code).toBe("unauthenticated");

    const unauthVerify = await apiJson(
      "/auth/me/bindings/hongguo/sms/mfa/verify",
      { method: "POST", body: verifyBody },
    );
    expect(unauthVerify.status).toBe(401);
    expect(unauthVerify.data.error.code).toBe("unauthenticated");

    // Fresh authenticated user via the real backend API.
    const register = await apiJson("/auth/register", {
      method: "POST",
      body: { username: uniqueName("hgmfaapi"), password: "password123" },
    });
    expect(register.status).toBe(201);
    const token = register.data.token as string;
    expect(token).toBeTruthy();

    // Legacy generic Hongguo QR endpoints stay disabled for both POST and GET.
    const legacyStart = await apiJson("/auth/me/bindings/hongguo/qr", {
      method: "POST",
      token,
    });
    expect(legacyStart.status).toBe(400);
    expect(legacyStart.data.error.code).toBe("invalid_platform");

    const legacyPoll = await apiJson(
      `/auth/me/bindings/hongguo/qr/${QR_SESSION_A}`,
      { token },
    );
    expect(legacyPoll.status).toBe(400);
    expect(legacyPoll.data.error.code).toBe("invalid_platform");

    // Bindings list has no Hongguo entry for the fresh user.
    const list = await apiJson<{ items: any[] }>("/auth/me/bindings", { token });
    expect(list.status).toBe(200);
    expect(
      list.data.items.some((b) => b.platform === "hongguo"),
    ).toBe(false);

    // Poll path parameter must be exactly 32 lowercase hex characters.
    for (const badId of [
      "not-hex",
      QR_SESSION_A.toUpperCase(),
      QR_SESSION_A.slice(0, 31),
      `${QR_SESSION_A}0`,
    ]) {
      const bad = await apiJson(
        `/auth/me/bindings/hongguo/sms/mfa/qr/${badId}`,
        { token },
      );
      expect(bad.status).toBe(400);
      expect(bad.data.error.code).toBe("invalid_input");
      if (badId !== QR_SESSION_A.toUpperCase()) {
        expect(JSON.stringify(bad.data)).not.toContain(badId);
      }
    }

    // Unknown/unowned valid session id returns expired without bridge or leak.
    const config = await apiJson<{ enabled: boolean }>("/hongguo/config", { token });
    expect(config.status).toBe(200);
    if (config.data.enabled) {
      const unowned = await apiJson(
        `/auth/me/bindings/hongguo/sms/mfa/qr/${QR_SESSION_A}`,
        { token },
      );
      expect(unowned.status).toBe(200);
      expect(unowned.data.status).toBe("expired");
      expect(unowned.data.binding).toBeUndefined();
      expect(JSON.stringify(unowned.data)).not.toContain("cookie");
      expect(JSON.stringify(unowned.data)).not.toContain("token");
      expect(JSON.stringify(unowned.data)).not.toContain(QR_SESSION_A);

      // Verify with malformed inputs is rejected without echoing values.
      for (const badBody of [
        { mobile: "123", code: CODE, challengeId: CHALLENGE_ID },
        { mobile: MOBILE, code: "12", challengeId: CHALLENGE_ID },
        { mobile: MOBILE, code: CODE, challengeId: "bad id" },
        { mobile: MOBILE, code: CODE, challengeId: "x".repeat(129) },
        {},
      ]) {
        const bad = await apiJson("/auth/me/bindings/hongguo/sms/mfa/verify", {
          method: "POST",
          token,
          body: badBody,
        });
        expect(bad.status).toBe(400);
        expect(bad.data.error.code).toBe("invalid_input");
        expect(JSON.stringify(bad.data)).not.toContain(MOBILE);
        expect(JSON.stringify(bad.data)).not.toContain(CODE);
      }

      // Unknown challenge id (even well-formed) yields readable expired error.
      const unknown = await apiJson("/auth/me/bindings/hongguo/sms/mfa/verify", {
        method: "POST",
        token,
        body: {
          mobile: MOBILE,
          code: CODE,
          challengeId: CHALLENGE_ID_2,
        },
      });
      expect(unknown.status).toBe(200);
      expect(unknown.data.status).toBe("error");
      expect(String(unknown.data.message)).toContain("过期");
      expect(unknown.data.binding).toBeUndefined();
      expect(JSON.stringify(unknown.data)).not.toContain(MOBILE);
      expect(JSON.stringify(unknown.data)).not.toContain(CODE);
      expect(JSON.stringify(unknown.data)).not.toContain(CHALLENGE_ID_2);

      // Login / send with malformed input never reaches upstream.
      const badLogin = await apiJson("/auth/me/bindings/hongguo/sms/login", {
        method: "POST",
        token,
        body: { mobile: "123", code: CODE },
      });
      expect(badLogin.status).toBe(400);
      expect(badLogin.data.error.code).toBe("invalid_input");
      const badSend = await apiJson("/auth/me/bindings/hongguo/sms/send", {
        method: "POST",
        token,
        body: { mobile: "123" },
      });
      expect(badSend.status).toBe(400);
      expect(badSend.data.error.code).toBe("invalid_input");
    } else {
      // When Hongguo is not configured, protected MFA endpoints return 503.
      const disabledPoll = await apiJson(
        `/auth/me/bindings/hongguo/sms/mfa/qr/${QR_SESSION_A}`,
        { token },
      );
      expect(disabledPoll.status).toBe(503);
      expect(disabledPoll.data.error.code).toBe("hongguo_disabled");
    }
  });
});
