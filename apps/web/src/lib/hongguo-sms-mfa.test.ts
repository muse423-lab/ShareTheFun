import { describe, expect, it } from "vitest";

import type { BindingQrStatusResponse } from "@/lib/api";
import {
  applyHongguoSmsMfaError,
  applyHongguoSmsMfaPending,
  applyHongguoSmsMfaQrError,
  applyHongguoSmsMfaQrLocalExpiry,
  applyHongguoSmsMfaQrPoll,
  buildHongguoSmsMfaVerifyRequest,
  createHongguoSmsMfaQrErrorState,
  createHongguoSmsMfaQrStartingState,
  createHongguoSmsMfaQrState,
  createHongguoSmsMfaState,
  HONGUO_SMS_MFA_QR_POLL_INTERVAL_MS,
  hongguoSmsMfaQrExpiryDelayMs,
  hasHongguoSmsManualDirections,
  isHongguoSmsMfaPending,
  isHongguoSmsMfaQrPolling,
  isHongguoSmsMfaRequired,
  isTerminalHongguoSmsMfaError,
  sanitizeHongguoSmsMfaChallenge,
} from "./hongguo-sms-mfa";

const CHALLENGE = {
  challengeId: "challenge-test-1",
  mobile: "138****0000",
  requiresManualSms: true,
  directions: [{ recipient: "106900000000", text: "HG VERIFY TEST" }],
  message: "请按指引发送短信",
};

function mfaRequiredResponse(): BindingQrStatusResponse {
  return {
    status: "mfa_required",
    mfaRequired: true,
    message: "该账号需要完成安全验证",
    mfa: CHALLENGE,
  };
}

describe("hongguo SMS MFA helpers", () => {
  it("detects MFA required and pending responses", () => {
    expect(isHongguoSmsMfaRequired(mfaRequiredResponse())).toBe(true);
    expect(
      isHongguoSmsMfaRequired({
        status: "mfa_required",
      }),
    ).toBe(true);
    expect(
      isHongguoSmsMfaRequired({
        status: "error",
        mfaRequired: true,
        mfa: CHALLENGE,
      }),
    ).toBe(true);
    expect(
      isHongguoSmsMfaRequired({ status: "error", mfaRequired: true }),
    ).toBe(false);
    expect(isHongguoSmsMfaRequired({ status: "confirmed" })).toBe(false);
    expect(isHongguoSmsMfaRequired({ status: "error", message: "bad" })).toBe(false);

    expect(
      isHongguoSmsMfaPending({
        status: "mfa_pending",
        pending: true,
        message: "pending",
      }),
    ).toBe(true);
    expect(isHongguoSmsMfaPending({ status: "error", pending: true })).toBe(true);
    expect(isHongguoSmsMfaPending({ status: "confirmed" })).toBe(false);
  });

  it("sanitizes challenges defensively and caps directions", () => {
    expect(sanitizeHongguoSmsMfaChallenge(null)).toBeNull();
    expect(sanitizeHongguoSmsMfaChallenge({ mobile: "138****0000" })).toBeNull();

    const sanitized = sanitizeHongguoSmsMfaChallenge({
      challengeId: " challenge-1 ",
      mobile: " 138****0000 ",
      requiresManualSms: true,
      message: " 请验证 ",
      directions: [
        { recipient: "106900000000", text: "A" },
        { recipient: " ", text: "ignored" },
        { recipient: "106900000001", text: "B" },
        { recipient: "106900000002", text: "C" },
        { recipient: "106900000003", text: "D" },
        { recipient: "106900000004", text: "E" },
        { recipient: "106900000005", text: "F" },
      ],
    });
    expect(sanitized).toEqual({
      challengeId: "challenge-1",
      mobile: "138****0000",
      requiresManualSms: true,
      message: "请验证",
      directions: [
        { recipient: "106900000000", text: "A" },
        { recipient: "106900000001", text: "B" },
        { recipient: "106900000002", text: "C" },
        { recipient: "106900000003", text: "D" },
        { recipient: "106900000004", text: "E" },
      ],
    });
  });

  it("creates state from mfa_required and falls back when challenge data is missing", () => {
    const state = createHongguoSmsMfaState(mfaRequiredResponse());
    expect(state.challenge).toEqual(CHALLENGE);
    expect(state.responseMessage).toBe("该账号需要完成安全验证");
    expect(state.pending).toBe(false);
    expect(state.pendingMessage).toBeNull();
    expect(hasHongguoSmsManualDirections(state)).toBe(true);

    const fallback = createHongguoSmsMfaState({
      status: "mfa_required",
      message: "  ",
    });
    expect(fallback.challenge).toBeNull();
    expect(fallback.responseMessage).toBeNull();
    expect(hasHongguoSmsManualDirections(fallback)).toBe(false);

    const noManual = createHongguoSmsMfaState({
      status: "mfa_required",
      mfa: { ...CHALLENGE, requiresManualSms: false },
    });
    expect(hasHongguoSmsManualDirections(noManual)).toBe(false);
  });

  it("keeps the challenge on pending and applies refreshed guidance", () => {
    const prev = createHongguoSmsMfaState(mfaRequiredResponse());
    const refreshed = {
      ...CHALLENGE,
      message: "请重新发送对应短信",
      directions: [{ recipient: "106900000001", text: "HG VERIFY RETRY" }],
    };
    const pending = applyHongguoSmsMfaPending(prev, {
      status: "mfa_pending",
      pending: true,
      message: "尚未收到上行短信，请稍候重试",
      mfa: refreshed,
    });
    expect(pending.pending).toBe(true);
    expect(pending.pendingMessage).toBe("尚未收到上行短信，请稍候重试");
    expect(pending.challenge).toEqual(refreshed);
    expect(pending.responseMessage).toBe("尚未收到上行短信，请稍候重试");

    const retryWithoutRefresh = applyHongguoSmsMfaPending(pending, {
      status: "mfa_pending",
      pending: true,
      message: "   ",
    });
    expect(retryWithoutRefresh.challenge).toEqual(refreshed);
    expect(retryWithoutRefresh.pending).toBe(true);
    expect(retryWithoutRefresh.pendingMessage).toBe("尚未收到上行短信，请稍候重试");

    const keepPrevMessage = applyHongguoSmsMfaPending(prev, {
      status: "mfa_pending",
      pending: true,
    });
    expect(keepPrevMessage.challenge).toEqual(CHALLENGE);
    expect(keepPrevMessage.responseMessage).toBe("该账号需要完成安全验证");
  });

  it("classifies terminal errors and clears or keeps the challenge accordingly", () => {
    const state = createHongguoSmsMfaState(mfaRequiredResponse());
    const pending = applyHongguoSmsMfaPending(state, {
      status: "mfa_pending",
      pending: true,
      message: "pending",
    });
    expect(isTerminalHongguoSmsMfaError("验证码不正确或安全验证未通过，请核对原短信验证码后重试")).toBe(
      false,
    );
    expect(isTerminalHongguoSmsMfaError("安全验证已过期，请重新发送验证码后重试")).toBe(true);
    expect(isTerminalHongguoSmsMfaError("验证手机号或登录会话已变更，请重新发送验证码")).toBe(true);
    expect(
      isTerminalHongguoSmsMfaError("该账号要求的安全验证方式暂不支持，无法通过短信验证完成绑定"),
    ).toBe(true);
    expect(isTerminalHongguoSmsMfaError(null)).toBe(false);

    const retryable = applyHongguoSmsMfaError(
      pending,
      "验证码不正确或安全验证未通过，请核对原短信验证码后重试",
    );
    expect(retryable).not.toBeNull();
    expect(retryable?.challenge).toEqual(CHALLENGE);
    expect(retryable?.pending).toBe(false);
    expect(retryable?.pendingMessage).toBeNull();

    expect(applyHongguoSmsMfaError(pending, "安全验证已过期，请重新发送验证码后重试")).toBeNull();
    expect(applyHongguoSmsMfaError(pending, "该账号要求的安全验证方式暂不支持")).toBeNull();
  });

  it("builds trimmed verify payloads with the original login code", () => {
    expect(
      buildHongguoSmsMfaVerifyRequest(" 13800000000 ", " 123456 ", " challenge-test-1 "),
    ).toEqual({
      mobile: "13800000000",
      code: "123456",
      challengeId: "challenge-test-1",
    });
  });
});

// Synthetic values only: placeholder image bytes and a 32-char hex attempt id.
const QR_SESSION = "0123456789abcdef0123456789abcdef";
const QR_DATA_URL = "data:image/png;base64,iVBORw0KGgo=";

describe("hongguo SMS MFA QR helpers", () => {
  it("creates QR state from a start response and validates required fields", () => {
    expect(HONGUO_SMS_MFA_QR_POLL_INTERVAL_MS).toBeGreaterThanOrEqual(1500);
    expect(HONGUO_SMS_MFA_QR_POLL_INTERVAL_MS).toBeLessThanOrEqual(2000);
    expect(createHongguoSmsMfaQrStartingState()).toEqual({
      phase: "starting",
      sessionId: null,
      qrUrl: null,
      expiresAt: null,
      message: null,
    });

    const state = createHongguoSmsMfaQrState(
      { sessionId: QR_SESSION, qrUrl: QR_DATA_URL, expiresIn: 90 },
      1000,
    );
    expect(state).toEqual({
      phase: "waiting",
      sessionId: QR_SESSION,
      qrUrl: QR_DATA_URL,
      expiresAt: 91000,
      message: null,
    });
    expect(isHongguoSmsMfaQrPolling(state!.phase)).toBe(true);
    expect(hongguoSmsMfaQrExpiryDelayMs(state!, 11000)).toBe(80000);
    expect(hongguoSmsMfaQrExpiryDelayMs(state!, 92000)).toBe(0);

    expect(
      createHongguoSmsMfaQrState({ sessionId: " ", qrUrl: QR_DATA_URL, expiresIn: 90 }),
    ).toBeNull();
    expect(
      createHongguoSmsMfaQrState({ sessionId: QR_SESSION, qrUrl: "", expiresIn: 90 }),
    ).toBeNull();

    const noExpiry = createHongguoSmsMfaQrState(
      { sessionId: ` ${QR_SESSION} `, qrUrl: ` ${QR_DATA_URL} `, expiresIn: 0 },
      1000,
    );
    expect(noExpiry?.sessionId).toBe(QR_SESSION);
    expect(noExpiry?.qrUrl).toBe(QR_DATA_URL);
    expect(noExpiry?.expiresAt).toBeNull();
    expect(hongguoSmsMfaQrExpiryDelayMs(noExpiry!)).toBeNull();
  });

  it("transitions waiting -> scanned -> verify -> confirmed and handles expiry/errors", () => {
    let state = createHongguoSmsMfaQrState(
      { sessionId: QR_SESSION, qrUrl: QR_DATA_URL, expiresIn: 60 },
      1000,
    )!;

    state = applyHongguoSmsMfaQrPoll(state, { status: "scanned" });
    expect(state).toMatchObject({
      phase: "scanned",
      sessionId: QR_SESSION,
      qrUrl: QR_DATA_URL,
      message: null,
    });
    expect(isHongguoSmsMfaQrPolling(state.phase)).toBe(true);

    state = applyHongguoSmsMfaQrPoll(state, { status: "verify" });
    expect(state.phase).toBe("verify");

    state = applyHongguoSmsMfaQrPoll(state, { status: "waiting" });
    expect(state.phase).toBe("waiting");

    const confirmed = applyHongguoSmsMfaQrPoll(state, { status: "confirmed" });
    expect(confirmed.phase).toBe("confirmed");
    expect(isHongguoSmsMfaQrPolling(confirmed.phase)).toBe(false);
    expect(isHongguoSmsMfaQrPolling("starting")).toBe(false);
    expect(isHongguoSmsMfaQrPolling("expired")).toBe(false);
    expect(isHongguoSmsMfaQrPolling("error")).toBe(false);

    const expired = applyHongguoSmsMfaQrPoll(state, { status: "expired" });
    expect(expired.phase).toBe("expired");
    expect(expired.message).toBeNull();

    const errored = applyHongguoSmsMfaQrPoll(state, {
      status: "error",
      message: " 扫码验证会话已失效 ",
    });
    expect(errored.phase).toBe("error");
    expect(errored.message).toBe("扫码验证会话已失效");

    const unexpected = applyHongguoSmsMfaQrPoll(state, { status: "captcha" });
    expect(unexpected.phase).toBe("error");
    expect(unexpected.message).toBeNull();

    const localExpired = applyHongguoSmsMfaQrLocalExpiry(state);
    expect(localExpired.phase).toBe("expired");
    expect(localExpired.message).toBeNull();
    expect(applyHongguoSmsMfaQrLocalExpiry(confirmed).phase).toBe("confirmed");
    expect(applyHongguoSmsMfaQrLocalExpiry(errored).phase).toBe("error");
    expect(applyHongguoSmsMfaQrLocalExpiry(localExpired).phase).toBe("expired");
  });

  it("creates and applies retryable QR error states", () => {
    expect(createHongguoSmsMfaQrErrorState(" 上游失败 ")).toEqual({
      phase: "error",
      sessionId: null,
      qrUrl: null,
      expiresAt: null,
      message: "上游失败",
    });
    expect(createHongguoSmsMfaQrErrorState("  ").message).toBeNull();

    const base = createHongguoSmsMfaQrState(
      { sessionId: QR_SESSION, qrUrl: QR_DATA_URL, expiresIn: 60 },
      1000,
    )!;
    const failed = applyHongguoSmsMfaQrError(base, "网络连接失败");
    expect(failed.phase).toBe("error");
    expect(failed.message).toBe("网络连接失败");
    expect(failed.sessionId).toBe(QR_SESSION);
    expect(failed.qrUrl).toBe(QR_DATA_URL);
    expect(applyHongguoSmsMfaQrError(null, " ").message).toBeNull();
  });
});
