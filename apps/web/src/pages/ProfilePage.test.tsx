import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sendMock = vi.fn();
const loginMock = vi.fn();
const verifyMock = vi.fn();
const mfaQrStartMock = vi.fn();
const mfaQrPollMock = vi.fn();
const invalidateQueriesMock = vi.fn();
const toastMock = vi.fn();
const navigateMock = vi.fn();
const setSearchParamsMock = vi.fn();
const searchParamsMock = new URLSearchParams("tab=bindings");
const userMock = {
  id: "user-test",
  username: "tester",
  displayName: "Tester",
  email: null,
  avatarUrl: null,
};
const queryClientMock = {
  invalidateQueries: (...args: unknown[]) => invalidateQueriesMock(...args),
  setQueryData: vi.fn(),
};

vi.mock("react-router-dom", () => ({
  useNavigate: () => navigateMock,
  useSearchParams: () => [searchParamsMock, setSearchParamsMock],
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: { items: [] } }),
  useQueryClient: () => queryClientMock,
}));
vi.mock("qrcode", () => ({ default: { toDataURL: vi.fn() } }));
vi.mock("@/components/NotificationBell", () => ({
  NotificationBell: () => null,
}));
vi.mock("@/components/storage/StorageSettingsPanel", () => ({
  StorageSettingsPanel: () => null,
}));
vi.mock("@/components/UserAvatar", () => ({ UserAvatar: () => null }));
vi.mock("@/components/ui/theme-toggle", () => ({ ThemeToggle: () => null }));
vi.mock("@/components/ui/toast", () => ({
  useToast: () => ({ toast: (...args: unknown[]) => toastMock(...args) }),
}));
vi.mock("@/stores/auth", () => ({
  useAuthStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ user: userMock, setUser: vi.fn() }),
}));
vi.mock("@/lib/api", () => {
  class MockApiError extends Error {
    readonly status: number;
    readonly code: string;
    constructor(message: string, code = "error", status = 500) {
      super(message);
      this.name = "ApiError";
      this.status = status;
      this.code = code;
    }
  }
  return {
    ApiError: MockApiError,
    api: {
      me: vi.fn(),
      updateProfile: vi.fn(),
      changePassword: vi.fn(),
      bindings: {
        list: vi.fn().mockResolvedValue({ items: [] }),
        sendHongguoSms: (...args: unknown[]) => sendMock(...args),
        loginHongguoSms: (...args: unknown[]) => loginMock(...args),
        verifyHongguoSmsMfa: (...args: unknown[]) => verifyMock(...args),
        startHongguoSmsMfaQr: (...args: unknown[]) => mfaQrStartMock(...args),
        pollHongguoSmsMfaQr: (...args: unknown[]) => mfaQrPollMock(...args),
        startQr: vi.fn(),
        pollQr: vi.fn(),
        submitCaptcha: vi.fn(),
        remove: vi.fn(),
      },
    },
  };
});

import { ApiError } from "@/lib/api";
import { HONGUO_SMS_MFA_QR_POLL_INTERVAL_MS } from "@/lib/hongguo-sms-mfa";
import ProfilePage from "./ProfilePage";

// Clearly synthetic test values only (no real phone numbers, codes or accounts).
const TEST_MOBILE = "13800000000";
const TEST_CODE = "123456";
const QR_SESSION = "0123456789abcdef0123456789abcdef";
const QR_SESSION_REFRESHED = "fedcba9876543210fedcba9876543210";
// Placeholder QR image bytes (synthetic, not a real QR code).
const QR_DATA_URL = "data:image/png;base64,iVBORw0KGgo=";
const QR_DATA_URL_REFRESHED = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
const CHALLENGE = {
  challengeId: "challenge-test-1",
  mobile: "138****0000",
  requiresManualSms: true,
  directions: [{ recipient: "106900000000", text: "HG VERIFY TEST" }],
  message: "请按指引发送短信",
};

function mfaRequiredResponse() {
  return {
    status: "mfa_required",
    mfaRequired: true,
    message: "该账号需要完成安全验证",
    mfa: CHALLENGE,
  };
}

function deferred<T = unknown>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value",
  )?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function waitFor<T>(
  check: () => T | null | undefined,
  timeout = 2000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeout;
  let lastError: unknown;
  while (Date.now() < deadline) {
    await flush();
    try {
      const value = check();
      if (value) return value as NonNullable<T>;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("condition not met");
}

async function click(el: Element) {
  await act(async () => {
    (el as HTMLElement).click();
  });
  await flush();
}

function findButton(root: ParentNode, text: string): HTMLButtonElement {
  const normalized = text.replace(/\s+/g, "");
  const found = Array.from(root.querySelectorAll("button")).find(
    (button) => button.textContent?.replace(/\s+/g, "") === normalized,
  );
  if (!found) throw new Error(`button not found: ${text}`);
  return found;
}

describe("ProfilePage Hongguo SMS MFA flow", () => {
  let container: HTMLDivElement;
  let root: Root;
  const originalActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
    .IS_REACT_ACT_ENVIRONMENT;

  beforeEach(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    sendMock.mockReset();
    loginMock.mockReset();
    verifyMock.mockReset();
    mfaQrStartMock.mockReset();
    mfaQrPollMock.mockReset();
    invalidateQueriesMock.mockReset();
    toastMock.mockReset();
    navigateMock.mockReset();
    setSearchParamsMock.mockReset();
    sendMock.mockResolvedValue({ ok: true });
    mfaQrStartMock.mockResolvedValue({
      sessionId: QR_SESSION,
      qrUrl: QR_DATA_URL,
      expiresIn: 180,
    });
    mfaQrPollMock.mockResolvedValue({ status: "waiting" });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(<ProfilePage />);
    });
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    container.remove();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      originalActEnv;
  });

  async function openSmsPanel() {
    await click(findButton(container, "手机验证码登录"));
    const panel = await waitFor(
      () => container.querySelector("[data-stf-hongguo-sms]") as HTMLElement | null,
    );
    const mobileInput = panel.querySelector("#hongguo-sms-mobile") as HTMLInputElement;
    const codeInput = panel.querySelector("#hongguo-sms-code") as HTMLInputElement;
    await act(async () => {
      setInputValue(mobileInput, TEST_MOBILE);
      setInputValue(codeInput, TEST_CODE);
    });
    return { panel, mobileInput, codeInput };
  }

  async function startMfa() {
    const context = await openSmsPanel();
    loginMock.mockResolvedValueOnce(mfaRequiredResponse());
    await click(findButton(context.panel, "登录并绑定"));
    const mfa = await waitFor(
      () => context.panel.querySelector("[data-stf-hongguo-mfa]") as HTMLElement | null,
    );
    return { ...context, mfa };
  }

  it("shows MFA guidance, keeps inputs, and verifies with the original code", async () => {
    const { panel, mobileInput, codeInput, mfa } = await startMfa();

    expect(mobileInput.value).toBe(TEST_MOBILE);
    expect(codeInput.value).toBe(TEST_CODE);
    expect(mfa.textContent).toContain("需要额外安全验证");
    expect(mfa.textContent).toContain("请保留原登录短信验证码");
    expect(mfa.textContent).toContain("请按指引发送短信");
    expect(mfa.textContent).toContain("138****0000");
    expect(mfa.textContent).toContain("用手机短信向 106900000000 发送：HG VERIFY TEST");
    expect(mfa.querySelectorAll("[data-stf-hongguo-mfa-direction]")).toHaveLength(1);
    expect(panel.querySelector('[role="alert"]')).toBeNull();
    expect(panel.textContent).not.toContain(TEST_MOBILE);

    const verifyDeferred = deferred();
    verifyMock.mockReturnValueOnce(verifyDeferred.promise);
    const submit = mfa.querySelector(
      "[data-stf-hongguo-mfa-submit]",
    ) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
    await click(submit);

    expect(verifyMock).toHaveBeenCalledTimes(1);
    expect(verifyMock).toHaveBeenCalledWith({
      mobile: TEST_MOBILE,
      code: TEST_CODE,
      challengeId: CHALLENGE.challengeId,
    });
    expect(submit.disabled).toBe(true);
    expect(submit.textContent).toContain("验证中");

    // Duplicate clicks while busy must not issue another request.
    await click(submit);
    expect(verifyMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      verifyDeferred.resolve({
        status: "mfa_pending",
        pending: true,
        message: "尚未收到上行短信，请稍候重试",
        mfa: { ...CHALLENGE, message: "请确认已发送短信" },
      });
    });
    await flush();

    const pending = await waitFor(
      () => panel.querySelector("[data-stf-hongguo-mfa-pending]") as HTMLElement | null,
    );
    expect(pending.textContent).toContain("尚未收到上行短信，请稍候重试");
    expect(panel.querySelector("[data-stf-hongguo-mfa]")).not.toBeNull();
    expect(panel.textContent).toContain("请确认已发送短信");
    expect((panel.querySelector("#hongguo-sms-mobile") as HTMLInputElement).value).toBe(
      TEST_MOBILE,
    );
    expect((panel.querySelector("#hongguo-sms-code") as HTMLInputElement).value).toBe(
      TEST_CODE,
    );
    expect(submit.disabled).toBe(false);
    expect(submit.textContent).toContain("我已完成短信验证，继续绑定");

    const confirmDeferred = deferred();
    verifyMock.mockReturnValueOnce(confirmDeferred.promise);
    await click(submit);
    expect(verifyMock).toHaveBeenLastCalledWith({
      mobile: TEST_MOBILE,
      code: TEST_CODE,
      challengeId: CHALLENGE.challengeId,
    });
    await act(async () => {
      confirmDeferred.resolve({ status: "confirmed" });
    });
    await flush();

    expect(container.querySelector("[data-stf-hongguo-sms]")).toBeNull();
    expect(toastMock).toHaveBeenCalledWith("红果短剧绑定成功", "success");
    expect(invalidateQueriesMock).toHaveBeenCalledWith({ queryKey: ["bindings"] });

    // Reopening the panel shows a clean state.
    await click(findButton(container, "手机验证码登录"));
    const reopened = await waitFor(
      () => container.querySelector("[data-stf-hongguo-sms]") as HTMLElement | null,
    );
    expect((reopened.querySelector("#hongguo-sms-mobile") as HTMLInputElement).value).toBe("");
    expect((reopened.querySelector("#hongguo-sms-code") as HTMLInputElement).value).toBe("");
    expect(reopened.querySelector("[data-stf-hongguo-mfa]")).toBeNull();
  });

  it("shows retryable and terminal errors without losing valid challenges", async () => {
    const { panel, codeInput, mfa } = await startMfa();

    verifyMock.mockResolvedValueOnce({
      status: "error",
      message: "验证码不正确或安全验证未通过，请核对原短信验证码后重试",
    });
    const submit = mfa.querySelector(
      "[data-stf-hongguo-mfa-submit]",
    ) as HTMLButtonElement;
    await click(submit);

    let alert = await waitFor(
      () => panel.querySelector('[role="alert"]') as HTMLElement | null,
    );
    expect(alert.textContent).toContain("验证码不正确或安全验证未通过");
    expect(panel.querySelector("[data-stf-hongguo-mfa]")).not.toBeNull();

    // Editing only the code keeps the challenge for a corrected retry.
    await act(async () => {
      setInputValue(codeInput, "654321");
    });
    expect(panel.querySelector("[data-stf-hongguo-mfa]")).not.toBeNull();

    verifyMock.mockRejectedValueOnce(
      new ApiError("网络连接失败，请检查网络后重试", "network_error", 0),
    );
    await click(submit);
    expect(verifyMock).toHaveBeenLastCalledWith({
      mobile: TEST_MOBILE,
      code: "654321",
      challengeId: CHALLENGE.challengeId,
    });
    await waitFor(() => {
      const current = panel.querySelector('[role="alert"]') as HTMLElement | null;
      expect(current?.textContent).toContain("网络连接失败");
      return current;
    });
    expect(panel.querySelector("[data-stf-hongguo-mfa]")).not.toBeNull();

    verifyMock.mockResolvedValueOnce({
      status: "error",
      message: "安全验证已过期，请重新发送验证码后重试",
    });
    await click(submit);
    await waitFor(() => {
      const current = panel.querySelector('[role="alert"]') as HTMLElement | null;
      expect(current?.textContent).toContain("安全验证已过期");
      return current;
    });
    expect(panel.querySelector("[data-stf-hongguo-mfa]")).toBeNull();
    expect(panel.querySelector("[data-stf-hongguo-mfa-pending]")).toBeNull();
    alert = panel.querySelector('[role="alert"]') as HTMLElement;
    expect(alert.textContent).toContain("请重新发送验证码");
    expect((panel.querySelector("#hongguo-sms-code") as HTMLInputElement).value).toBe(
      "654321",
    );
  });

  it("clears the challenge on resend, mobile edit, cancel and reopen", async () => {
    const { panel, mobileInput, mfa } = await startMfa();

    // 1. Resending a code clears the challenge and calls send.
    await click(findButton(panel, "获取验证码"));
    expect(sendMock).toHaveBeenCalledWith({ mobile: TEST_MOBILE });
    expect(panel.querySelector("[data-stf-hongguo-mfa]")).toBeNull();
    expect(await waitFor(() => panel.textContent?.includes("验证码已发送"))).toBeTruthy();

    // 2. Editing the mobile clears a freshly obtained challenge.
    loginMock.mockResolvedValueOnce(mfaRequiredResponse());
    await click(findButton(panel, "登录并绑定"));
    await waitFor(() => panel.querySelector("[data-stf-hongguo-mfa]"));
    expect(mfa).toBeTruthy();
    await act(async () => {
      setInputValue(mobileInput, "13900000000");
    });
    expect(panel.querySelector("[data-stf-hongguo-mfa]")).toBeNull();

    // 3. Cancel clears state; reopening never shows the old challenge.
    await act(async () => {
      setInputValue(mobileInput, TEST_MOBILE);
    });
    loginMock.mockResolvedValueOnce(mfaRequiredResponse());
    await click(findButton(panel, "登录并绑定"));
    await waitFor(() => panel.querySelector("[data-stf-hongguo-mfa]"));
    await click(findButton(panel, "取消"));
    expect(container.querySelector("[data-stf-hongguo-sms]")).toBeNull();

    await click(findButton(container, "手机验证码登录"));
    const reopened = await waitFor(
      () => container.querySelector("[data-stf-hongguo-sms]") as HTMLElement | null,
    );
    expect(reopened.querySelector("[data-stf-hongguo-mfa]")).toBeNull();
    expect(reopened.querySelector("[data-stf-hongguo-mfa-pending]")).toBeNull();
  });

  it("drops stale responses after mobile edits, resend, and panel close", async () => {
    // Stale login response after mobile edit must not attach to the new number.
    const first = await openSmsPanel();
    const loginDeferred = deferred();
    loginMock.mockReturnValueOnce(loginDeferred.promise);
    await click(findButton(first.panel, "登录并绑定"));
    await act(async () => {
      setInputValue(first.mobileInput, "13900000000");
    });
    await act(async () => {
      loginDeferred.resolve(mfaRequiredResponse());
    });
    await flush();
    expect(first.panel.querySelector("[data-stf-hongguo-mfa]")).toBeNull();

    // Stale verify response after resend must be ignored.
    await act(async () => {
      setInputValue(first.mobileInput, TEST_MOBILE);
    });
    loginMock.mockResolvedValueOnce(mfaRequiredResponse());
    await click(findButton(first.panel, "登录并绑定"));
    const mfa = await waitFor(
      () => first.panel.querySelector("[data-stf-hongguo-mfa]") as HTMLElement | null,
    );
    const verifyDeferred = deferred();
    verifyMock.mockReturnValueOnce(verifyDeferred.promise);
    await click(mfa.querySelector("[data-stf-hongguo-mfa-submit]") as HTMLButtonElement);
    await click(findButton(first.panel, "获取验证码"));
    expect(first.panel.querySelector("[data-stf-hongguo-mfa]")).toBeNull();
    await act(async () => {
      verifyDeferred.resolve({ status: "confirmed" });
    });
    await flush();
    expect(first.panel.querySelector("[data-stf-hongguo-mfa]")).toBeNull();
    expect(toastMock).not.toHaveBeenCalled();

    // Stale verify response after closing and reopening must not restore MFA.
    loginMock.mockResolvedValueOnce(mfaRequiredResponse());
    await click(findButton(first.panel, "登录并绑定"));
    const mfa2 = await waitFor(
      () => first.panel.querySelector("[data-stf-hongguo-mfa]") as HTMLElement | null,
    );
    const closeDeferred = deferred();
    verifyMock.mockReturnValueOnce(closeDeferred.promise);
    await click(mfa2.querySelector("[data-stf-hongguo-mfa-submit]") as HTMLButtonElement);
    await click(findButton(first.panel, "取消"));
    expect(container.querySelector("[data-stf-hongguo-sms]")).toBeNull();
    await click(findButton(container, "手机验证码登录"));
    const reopened = await waitFor(
      () => container.querySelector("[data-stf-hongguo-sms]") as HTMLElement | null,
    );
    await act(async () => {
      closeDeferred.resolve({
        status: "mfa_pending",
        pending: true,
        message: "尚未收到上行短信，请稍候重试",
      });
    });
    await flush();
    expect(reopened.querySelector("[data-stf-hongguo-mfa]")).toBeNull();
    expect(reopened.querySelector("[data-stf-hongguo-mfa-pending]")).toBeNull();
    expect(toastMock).not.toHaveBeenCalled();
  });

  it("shows fallback MFA guidance and still offers QR verification when mfa data is partial", async () => {
    const { panel } = await openSmsPanel();
    loginMock.mockResolvedValueOnce({
      status: "mfa_required",
      mfaRequired: true,
      mfa: {
        challengeId: "challenge-test-2",
        mobile: "",
        requiresManualSms: false,
        directions: [{ recipient: "106900000000", text: "SHOULD NOT SHOW" }],
        message: "",
      },
    });
    await click(findButton(panel, "登录并绑定"));
    const mfa = await waitFor(
      () => panel.querySelector("[data-stf-hongguo-mfa]") as HTMLElement | null,
    );
    expect(mfa.textContent).toContain("该账号需要完成安全验证");
    expect(mfa.textContent).not.toContain("SHOULD NOT SHOW");
    expect(mfa.querySelector("[data-stf-hongguo-mfa-direction]")).toBeNull();
    expect(mfa.textContent).toContain("138****0000");
    const qr = await waitFor(
      () => mfa.querySelector("[data-stf-hongguo-mfa-qr]") as HTMLElement | null,
    );
    expect(qr.textContent).toContain("使用红果短剧 App 扫码解除风控");
    expect(mfaQrStartMock).toHaveBeenCalledTimes(1);
    const image = await waitFor(
      () =>
        mfa.querySelector("[data-stf-hongguo-mfa-qr-image]") as HTMLImageElement | null,
    );
    expect(image.getAttribute("src")).toBe(QR_DATA_URL);
    expect(image.getAttribute("alt")).toBe("红果短剧安全验证二维码");
  });
});

// Synthetic QR MFA flow tests use fake timers to drive the recursive polling
// without waiting in real time. All values remain synthetic placeholders.
describe("ProfilePage Hongguo SMS MFA QR flow", () => {
  let container: HTMLDivElement;
  let root: Root;
  const originalActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
    .IS_REACT_ACT_ENVIRONMENT;

  async function flushMicrotasks() {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  async function waitForFake<T>(
    check: () => T | null | undefined,
    timeoutMs = 1000,
  ): Promise<NonNullable<T>> {
    for (let elapsed = 0; elapsed <= timeoutMs; elapsed += 10) {
      await flushMicrotasks();
      try {
        const value = check();
        if (value) return value as NonNullable<T>;
      } catch {
        // keep polling the condition
      }
      await advance(10);
    }
    throw new Error("condition not met");
  }

  async function clickFake(el: Element) {
    await act(async () => {
      (el as HTMLElement).click();
    });
    await flushMicrotasks();
  }

  async function setInputFake(input: HTMLInputElement, value: string) {
    await act(async () => {
      setInputValue(input, value);
    });
    await flushMicrotasks();
  }

  function qrStatusEl(mfa: ParentNode): HTMLElement {
    return mfa.querySelector("[data-stf-hongguo-mfa-qr-status]") as HTMLElement;
  }

  function qrImageEl(mfa: ParentNode): HTMLImageElement | null {
    return mfa.querySelector("[data-stf-hongguo-mfa-qr-image]") as HTMLImageElement | null;
  }

  function qrRefreshEl(mfa: ParentNode): HTMLButtonElement {
    return mfa.querySelector("[data-stf-hongguo-mfa-qr-refresh]") as HTMLButtonElement;
  }

  async function openSmsPanelFake() {
    await clickFake(findButton(container, "手机验证码登录"));
    const panel = await waitForFake(
      () => container.querySelector("[data-stf-hongguo-sms]") as HTMLElement | null,
    );
    const mobileInput = panel.querySelector("#hongguo-sms-mobile") as HTMLInputElement;
    const codeInput = panel.querySelector("#hongguo-sms-code") as HTMLInputElement;
    await act(async () => {
      setInputValue(mobileInput, TEST_MOBILE);
      setInputValue(codeInput, TEST_CODE);
    });
    return { panel, mobileInput, codeInput };
  }

  async function startMfaFake() {
    const context = await openSmsPanelFake();
    loginMock.mockResolvedValueOnce(mfaRequiredResponse());
    await clickFake(findButton(context.panel, "登录并绑定"));
    const mfa = await waitForFake(
      () => context.panel.querySelector("[data-stf-hongguo-mfa]") as HTMLElement | null,
    );
    return { ...context, mfa };
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    sendMock.mockReset();
    loginMock.mockReset();
    verifyMock.mockReset();
    mfaQrStartMock.mockReset();
    mfaQrPollMock.mockReset();
    invalidateQueriesMock.mockReset();
    toastMock.mockReset();
    navigateMock.mockReset();
    setSearchParamsMock.mockReset();
    sendMock.mockResolvedValue({ ok: true });
    mfaQrStartMock.mockResolvedValue({
      sessionId: QR_SESSION,
      qrUrl: QR_DATA_URL,
      expiresIn: 180,
    });
    mfaQrPollMock.mockResolvedValue({ status: "waiting" });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(<ProfilePage />);
    });
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    container.remove();
    vi.clearAllTimers();
    vi.useRealTimers();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      originalActEnv;
  });

  it("auto-starts QR verification and follows scanned, verify, then confirmed", async () => {
    const { mfa, mobileInput, codeInput } = await startMfaFake();

    expect(mfaQrStartMock).toHaveBeenCalledTimes(1);
    const qr = await waitForFake(
      () => mfa.querySelector("[data-stf-hongguo-mfa-qr]") as HTMLElement | null,
    );
    expect(qr.textContent).toContain("使用红果短剧 App 扫码解除风控");
    expect(qr.textContent).toContain(
      "用红果短剧 App 扫描下方二维码并按 App 提示确认登录，即可完成安全验证并绑定",
    );
    const image = await waitForFake(() => qrImageEl(mfa));
    expect(image.getAttribute("src")).toBe(QR_DATA_URL);
    expect(image.getAttribute("alt")).toBe("红果短剧安全验证二维码");
    expect(qrStatusEl(mfa).textContent).toContain("等待扫码");
    expect(qrStatusEl(mfa).getAttribute("role")).toBe("status");
    expect(mfa.textContent).toContain("或使用短信验证");
    expect(mfa.querySelector("[data-stf-hongguo-mfa-direction]")).not.toBeNull();
    expect(mfa.querySelector("[data-stf-hongguo-mfa-submit]")).not.toBeNull();
    expect(mobileInput.value).toBe(TEST_MOBILE);
    expect(codeInput.value).toBe(TEST_CODE);
    expect(mfaQrPollMock).not.toHaveBeenCalled();

    mfaQrPollMock.mockResolvedValueOnce({ status: "scanned" });
    await advance(HONGUO_SMS_MFA_QR_POLL_INTERVAL_MS);
    await waitForFake(() => qrStatusEl(mfa).textContent?.includes("已扫码，请在红果短剧 App 中确认"));
    expect(mfaQrPollMock).toHaveBeenCalledTimes(1);
    expect(mfaQrPollMock).toHaveBeenLastCalledWith(QR_SESSION);
    expect(qrImageEl(mfa)).not.toBeNull();

    mfaQrPollMock.mockResolvedValueOnce({ status: "verify" });
    await advance(HONGUO_SMS_MFA_QR_POLL_INTERVAL_MS);
    await waitForFake(() => qrStatusEl(mfa).textContent?.includes("手机已确认，正在连接账号…"));
    expect(mfaQrPollMock).toHaveBeenCalledTimes(2);

    mfaQrPollMock.mockResolvedValueOnce({ status: "confirmed" });
    await advance(HONGUO_SMS_MFA_QR_POLL_INTERVAL_MS);
    await waitForFake(() => container.querySelector("[data-stf-hongguo-sms]") === null);
    expect(toastMock).toHaveBeenCalledWith("红果短剧绑定成功", "success");
    expect(invalidateQueriesMock).toHaveBeenCalledWith({ queryKey: ["bindings"] });
    expect(mfaQrPollMock).toHaveBeenCalledTimes(3);

    await advance(HONGUO_SMS_MFA_QR_POLL_INTERVAL_MS * 3);
    expect(mfaQrPollMock).toHaveBeenCalledTimes(3);

    await clickFake(findButton(container, "手机验证码登录"));
    const reopened = await waitForFake(
      () => container.querySelector("[data-stf-hongguo-sms]") as HTMLElement | null,
    );
    expect((reopened.querySelector("#hongguo-sms-mobile") as HTMLInputElement).value).toBe("");
    expect((reopened.querySelector("#hongguo-sms-code") as HTMLInputElement).value).toBe("");
    expect(reopened.querySelector("[data-stf-hongguo-mfa]")).toBeNull();
    expect(reopened.querySelector("[data-stf-hongguo-mfa-qr]")).toBeNull();
    expect(mfaQrStartMock).toHaveBeenCalledTimes(1);
  });

  it("handles expired QR, refresh with duplicate-click protection, and local expiresIn expiry", async () => {
    const { mfa } = await startMfaFake();
    await waitForFake(() => qrImageEl(mfa)?.getAttribute("src") === QR_DATA_URL);

    mfaQrPollMock.mockResolvedValueOnce({ status: "expired" });
    await advance(HONGUO_SMS_MFA_QR_POLL_INTERVAL_MS);
    await waitForFake(() => qrStatusEl(mfa).textContent?.includes("二维码已失效"));
    expect(qrImageEl(mfa)).toBeNull();
    const refresh = qrRefreshEl(mfa);
    expect(refresh.disabled).toBe(false);
    expect(refresh.textContent).toContain("刷新二维码");
    expect(mfaQrPollMock).toHaveBeenCalledTimes(1);
    await advance(HONGUO_SMS_MFA_QR_POLL_INTERVAL_MS * 2);
    expect(mfaQrPollMock).toHaveBeenCalledTimes(1);

    const refreshed = deferred<{ sessionId: string; qrUrl: string; expiresIn: number }>();
    mfaQrStartMock.mockReturnValueOnce(refreshed.promise);
    await clickFake(refresh);
    expect(mfaQrStartMock).toHaveBeenCalledTimes(2);
    expect(refresh.disabled).toBe(true);
    expect(qrStatusEl(mfa).textContent).toContain("正在获取二维码");
    await clickFake(refresh);
    expect(mfaQrStartMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      refreshed.resolve({
        sessionId: QR_SESSION_REFRESHED,
        qrUrl: QR_DATA_URL_REFRESHED,
        expiresIn: 1,
      });
    });
    await waitForFake(
      () => qrImageEl(mfa)?.getAttribute("src") === QR_DATA_URL_REFRESHED,
    );
    expect(qrRefreshEl(mfa).disabled).toBe(false);
    expect(qrStatusEl(mfa).textContent).toContain("等待扫码");

    // Local expiresIn timer marks the QR expired before the next 2s poll.
    await advance(1000);
    await waitForFake(() => qrStatusEl(mfa).textContent?.includes("二维码已失效"));
    expect(qrImageEl(mfa)).toBeNull();
    expect(mfaQrPollMock).toHaveBeenCalledTimes(1);
  });

  it("shows QR start and poll errors with retry while keeping manual SMS MFA usable", async () => {
    const context = await openSmsPanelFake();
    mfaQrStartMock.mockRejectedValueOnce(
      new ApiError("红果安全验证暂不可用", "hongguo_disabled", 503),
    );
    loginMock.mockResolvedValueOnce(mfaRequiredResponse());
    await clickFake(findButton(context.panel, "登录并绑定"));
    const mfa = await waitForFake(
      () => context.panel.querySelector("[data-stf-hongguo-mfa]") as HTMLElement | null,
    );
    await waitForFake(() =>
      qrStatusEl(mfa).textContent?.includes("红果安全验证暂不可用"),
    );
    expect(qrStatusEl(mfa).getAttribute("role")).toBe("alert");
    expect(qrImageEl(mfa)).toBeNull();
    expect(mfa.querySelector("[data-stf-hongguo-mfa-direction]")).not.toBeNull();
    const submit = mfa.querySelector(
      "[data-stf-hongguo-mfa-submit]",
    ) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
    expect(qrRefreshEl(mfa).textContent).toContain("重试");

    mfaQrStartMock.mockResolvedValueOnce({
      sessionId: QR_SESSION,
      qrUrl: QR_DATA_URL,
      expiresIn: 180,
    });
    await clickFake(qrRefreshEl(mfa));
    await waitForFake(() => qrImageEl(mfa)?.getAttribute("src") === QR_DATA_URL);
    expect(mfaQrStartMock).toHaveBeenCalledTimes(2);

    mfaQrPollMock.mockRejectedValueOnce(
      new ApiError("登录状态已失效，请重新登录", "unauthenticated", 401),
    );
    await advance(HONGUO_SMS_MFA_QR_POLL_INTERVAL_MS);
    await waitForFake(() =>
      qrStatusEl(mfa).textContent?.includes("登录状态已失效"),
    );
    expect(qrStatusEl(mfa).getAttribute("role")).toBe("alert");
    expect(qrRefreshEl(mfa).textContent).toContain("重试");
    expect(mfaQrPollMock).toHaveBeenCalledTimes(1);
    await advance(HONGUO_SMS_MFA_QR_POLL_INTERVAL_MS * 2);
    expect(mfaQrPollMock).toHaveBeenCalledTimes(1);

    mfaQrStartMock.mockResolvedValueOnce({
      sessionId: QR_SESSION_REFRESHED,
      qrUrl: QR_DATA_URL_REFRESHED,
      expiresIn: 180,
    });
    await clickFake(qrRefreshEl(mfa));
    await waitForFake(
      () => qrImageEl(mfa)?.getAttribute("src") === QR_DATA_URL_REFRESHED,
    );
    mfaQrPollMock.mockResolvedValueOnce({
      status: "error",
      message: "二维码验证已取消，请重试",
    });
    await advance(HONGUO_SMS_MFA_QR_POLL_INTERVAL_MS);
    await waitForFake(() =>
      qrStatusEl(mfa).textContent?.includes("二维码验证已取消"),
    );
    expect(qrStatusEl(mfa).getAttribute("role")).toBe("alert");

    // The original SMS MFA path still completes binding and closes everything.
    verifyMock.mockResolvedValueOnce({ status: "confirmed" });
    await clickFake(submit);
    await waitForFake(() => container.querySelector("[data-stf-hongguo-sms]") === null);
    expect(toastMock).toHaveBeenCalledWith("红果短剧绑定成功", "success");
    expect(invalidateQueriesMock).toHaveBeenCalledWith({ queryKey: ["bindings"] });
  });

  it("shows a fallback start error for non-API failures and allows retry", async () => {
    const context = await openSmsPanelFake();
    mfaQrStartMock.mockRejectedValueOnce(new Error("boom"));
    loginMock.mockResolvedValueOnce(mfaRequiredResponse());
    await clickFake(findButton(context.panel, "登录并绑定"));
    const mfa = await waitForFake(
      () => context.panel.querySelector("[data-stf-hongguo-mfa]") as HTMLElement | null,
    );
    await waitForFake(() =>
      qrStatusEl(mfa).textContent?.includes("获取扫码验证二维码失败，请重试"),
    );
    expect(qrRefreshEl(mfa).disabled).toBe(false);
    expect(qrImageEl(mfa)).toBeNull();
  });

  it("clears QR state and ignores stale start and poll responses on close, mobile edit, and resend", async () => {
    const context = await openSmsPanelFake();
    const lateStart = deferred<{ sessionId: string; qrUrl: string; expiresIn: number }>();
    mfaQrStartMock.mockReturnValueOnce(lateStart.promise);
    loginMock.mockResolvedValueOnce(mfaRequiredResponse());
    await clickFake(findButton(context.panel, "登录并绑定"));
    await waitForFake(
      () => context.panel.querySelector("[data-stf-hongguo-mfa]") as HTMLElement | null,
    );
    await waitForFake(() => mfaQrStartMock.mock.calls.length === 1);
    await clickFake(findButton(context.panel, "取消"));
    expect(container.querySelector("[data-stf-hongguo-sms]")).toBeNull();
    await act(async () => {
      lateStart.resolve({ sessionId: QR_SESSION, qrUrl: QR_DATA_URL, expiresIn: 180 });
    });
    await flushMicrotasks();
    expect(container.querySelector("[data-stf-hongguo-sms]")).toBeNull();

    await clickFake(findButton(container, "手机验证码登录"));
    const reopened = await waitForFake(
      () => container.querySelector("[data-stf-hongguo-sms]") as HTMLElement | null,
    );
    expect(reopened.querySelector("[data-stf-hongguo-mfa]")).toBeNull();
    expect(reopened.querySelector("[data-stf-hongguo-mfa-qr]")).toBeNull();
    expect(mfaQrStartMock).toHaveBeenCalledTimes(1);

    const mobile2 = reopened.querySelector("#hongguo-sms-mobile") as HTMLInputElement;
    const code2 = reopened.querySelector("#hongguo-sms-code") as HTMLInputElement;
    await act(async () => {
      setInputValue(mobile2, TEST_MOBILE);
      setInputValue(code2, TEST_CODE);
    });
    loginMock.mockResolvedValueOnce(mfaRequiredResponse());
    await clickFake(findButton(reopened, "登录并绑定"));
    const mfa2 = await waitForFake(
      () => reopened.querySelector("[data-stf-hongguo-mfa]") as HTMLElement | null,
    );
    await waitForFake(() => qrImageEl(mfa2)?.getAttribute("src") === QR_DATA_URL);
    const latePoll = deferred<{ status: string; message?: string }>();
    mfaQrPollMock.mockReturnValueOnce(latePoll.promise);
    await advance(HONGUO_SMS_MFA_QR_POLL_INTERVAL_MS);
    expect(mfaQrPollMock).toHaveBeenCalledTimes(1);

    await setInputFake(mobile2, "13900000000");
    expect(reopened.querySelector("[data-stf-hongguo-mfa]")).toBeNull();
    expect(reopened.querySelector("[data-stf-hongguo-mfa-qr]")).toBeNull();
    await act(async () => {
      latePoll.resolve({ status: "confirmed" });
    });
    await flushMicrotasks();
    expect(toastMock).not.toHaveBeenCalled();
    expect(invalidateQueriesMock).not.toHaveBeenCalled();
    expect(container.querySelector("[data-stf-hongguo-sms]")).not.toBeNull();
    await advance(HONGUO_SMS_MFA_QR_POLL_INTERVAL_MS * 2);
    expect(mfaQrPollMock).toHaveBeenCalledTimes(1);

    await setInputFake(mobile2, TEST_MOBILE);
    loginMock.mockResolvedValueOnce(mfaRequiredResponse());
    await clickFake(findButton(reopened, "登录并绑定"));
    const mfa3 = await waitForFake(
      () => reopened.querySelector("[data-stf-hongguo-mfa]") as HTMLElement | null,
    );
    await waitForFake(() => qrImageEl(mfa3)?.getAttribute("src") === QR_DATA_URL);
    const startCallsBeforeResend = mfaQrStartMock.mock.calls.length;
    await clickFake(findButton(reopened, "获取验证码"));
    expect(sendMock).toHaveBeenCalledWith({ mobile: TEST_MOBILE });
    expect(reopened.querySelector("[data-stf-hongguo-mfa]")).toBeNull();
    expect(reopened.querySelector("[data-stf-hongguo-mfa-qr]")).toBeNull();
    expect(mfaQrStartMock.mock.calls.length).toBe(startCallsBeforeResend);
    await advance(HONGUO_SMS_MFA_QR_POLL_INTERVAL_MS * 2);
    expect(mfaQrPollMock).toHaveBeenCalledTimes(1);
  });

  it("clears active QR polling when manual SMS MFA confirms and ignores a late QR poll", async () => {
    const { mfa } = await startMfaFake();
    await waitForFake(() => qrImageEl(mfa)?.getAttribute("src") === QR_DATA_URL);
    const pendingPoll = deferred<{ status: string; message?: string }>();
    mfaQrPollMock.mockReturnValueOnce(pendingPoll.promise);
    await advance(HONGUO_SMS_MFA_QR_POLL_INTERVAL_MS);
    expect(mfaQrPollMock).toHaveBeenCalledTimes(1);

    verifyMock.mockResolvedValueOnce({ status: "confirmed" });
    await clickFake(
      mfa.querySelector("[data-stf-hongguo-mfa-submit]") as HTMLButtonElement,
    );
    expect(verifyMock).toHaveBeenCalledWith({
      mobile: TEST_MOBILE,
      code: TEST_CODE,
      challengeId: CHALLENGE.challengeId,
    });
    await waitForFake(() => container.querySelector("[data-stf-hongguo-sms]") === null);
    expect(toastMock).toHaveBeenCalledWith("红果短剧绑定成功", "success");
    expect(invalidateQueriesMock).toHaveBeenCalledWith({ queryKey: ["bindings"] });

    await act(async () => {
      pendingPoll.resolve({ status: "error", message: "stale" });
    });
    await flushMicrotasks();
    expect(container.querySelector("[data-stf-hongguo-sms]")).toBeNull();
    await advance(HONGUO_SMS_MFA_QR_POLL_INTERVAL_MS * 2);
    expect(mfaQrPollMock).toHaveBeenCalledTimes(1);
    expect(toastMock).toHaveBeenCalledTimes(1);
  });
});
