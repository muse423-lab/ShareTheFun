import type {
  BindingQrStartResponse,
  BindingQrStatusResponse,
  HongguoSmsMfaChallenge,
  HongguoSmsMfaDirection,
  HongguoSmsMfaVerifyRequest,
} from "@/lib/api";

/** UI state for the Hongguo SMS login MFA security verification flow. */
export interface HongguoSmsMfaState {
  challenge: HongguoSmsMfaChallenge | null;
  /** Top-level response message used when the challenge has no guidance of its own. */
  responseMessage: string | null;
  /** True after the verification endpoint returned a retryable pending result. */
  pending: boolean;
  pendingMessage: string | null;
}

/** Longest directions list we render, matching the OpenAPI maxItems constraint. */
const MAX_DIRECTIONS = 5;

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function sanitizeDirections(raw: unknown): HongguoSmsMfaDirection[] {
  if (!Array.isArray(raw)) return [];
  const directions: HongguoSmsMfaDirection[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const recipient = nonEmptyString(record.recipient);
    const text = nonEmptyString(record.text);
    if (!recipient || !text) continue;
    directions.push({ recipient, text });
    if (directions.length >= MAX_DIRECTIONS) break;
  }
  return directions;
}

/** Defensively normalizes an MFA challenge returned by the API. */
export function sanitizeHongguoSmsMfaChallenge(raw: unknown): HongguoSmsMfaChallenge | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const challengeId = nonEmptyString(record.challengeId);
  if (!challengeId) return null;
  return {
    challengeId,
    mobile: typeof record.mobile === "string" ? record.mobile.trim() : "",
    requiresManualSms: record.requiresManualSms === true,
    directions: sanitizeDirections(record.directions),
    message: typeof record.message === "string" ? record.message.trim() : "",
  };
}

/**
 * True when a login response asks the user to complete an additional security
 * verification instead of treating the response as a normal login error.
 */
export function isHongguoSmsMfaRequired(res: BindingQrStatusResponse): boolean {
  if (res.status === "mfa_required") return true;
  return res.mfaRequired === true && Boolean(res.mfa);
}

/** True when a verification response is retryable pending rather than success/error. */
export function isHongguoSmsMfaPending(res: BindingQrStatusResponse): boolean {
  return res.status === "mfa_pending" || res.pending === true;
}

/** Builds the MFA state for a fresh mfa_required login response. */
export function createHongguoSmsMfaState(
  res: BindingQrStatusResponse,
): HongguoSmsMfaState {
  return {
    challenge: sanitizeHongguoSmsMfaChallenge(res.mfa),
    responseMessage: nonEmptyString(res.message),
    pending: false,
    pendingMessage: null,
  };
}

/**
 * Merges a retryable pending verification response into the current MFA state.
 * The existing challenge is retained unless the server refreshed it; pending
 * never clears the flow so the user can click the verification button again.
 */
export function applyHongguoSmsMfaPending(
  prev: HongguoSmsMfaState,
  res: BindingQrStatusResponse,
): HongguoSmsMfaState {
  const refreshed = sanitizeHongguoSmsMfaChallenge(res.mfa);
  return {
    challenge: refreshed ?? prev.challenge,
    responseMessage:
      nonEmptyString(res.message) ??
      (refreshed ? null : prev.responseMessage),
    pending: true,
    pendingMessage: nonEmptyString(res.message) ?? prev.pendingMessage,
  };
}

/**
 * Applies an error result to the current MFA state. Terminal errors (expired,
 * account/session changed, unsupported verification) clear the challenge so
 * the user must request a fresh verification code; retryable errors (such as
 * an incorrect original code) keep it for correction and retry.
 */
export function applyHongguoSmsMfaError(
  prev: HongguoSmsMfaState,
  message: string | null | undefined,
): HongguoSmsMfaState | null {
  if (isTerminalHongguoSmsMfaError(message)) return null;
  return {
    ...prev,
    pending: false,
    pendingMessage: null,
  };
}

/**
 * Terminal MFA failures require a fresh login SMS code. The API returns
 * readable Chinese messages without machine codes on status:"error", so match
 * the fixed guidance phrases for expired/changed/unsupported challenges.
 */
const TERMINAL_MFA_ERROR_PATTERN =
  /(过期|失效|变更|不支持|重新发送验证码|重新获取验证码)/;

export function isTerminalHongguoSmsMfaError(message: string | null | undefined): boolean {
  return typeof message === "string" && TERMINAL_MFA_ERROR_PATTERN.test(message);
}

/** Builds the verification request body using the original login SMS code. */
export function buildHongguoSmsMfaVerifyRequest(
  mobile: string,
  code: string,
  challengeId: string,
): HongguoSmsMfaVerifyRequest {
  return {
    mobile: mobile.trim(),
    code: code.trim(),
    challengeId: challengeId.trim(),
  };
}

/** True when the MFA state contains directions the user must act on. */
export function hasHongguoSmsManualDirections(state: HongguoSmsMfaState): boolean {
  return (
    state.challenge?.requiresManualSms === true &&
    state.challenge.directions.length > 0
  );
}

/** Fixed polling interval for the Hongguo App QR-code MFA verification session. */
export const HONGUO_SMS_MFA_QR_POLL_INTERVAL_MS = 2000;

/** UI states for the Hongguo App QR-code MFA risk-control verification flow. */
export type HongguoSmsMfaQrPhase =
  | "starting"
  | "waiting"
  | "scanned"
  | "verify"
  | "confirmed"
  | "expired"
  | "error";

export interface HongguoSmsMfaQrState {
  phase: HongguoSmsMfaQrPhase;
  sessionId: string | null;
  qrUrl: string | null;
  expiresAt: number | null;
  message: string | null;
}

/** Fresh state before the QR start request returns. */
export function createHongguoSmsMfaQrStartingState(): HongguoSmsMfaQrState {
  return {
    phase: "starting",
    sessionId: null,
    qrUrl: null,
    expiresAt: null,
    message: null,
  };
}

/**
 * Builds the QR state from a successful start response. Returns null when the
 * required session id or QR image data URL is missing so callers can show a
 * retryable error instead of rendering a broken QR.
 */
export function createHongguoSmsMfaQrState(
  res: BindingQrStartResponse,
  now: number = Date.now(),
): HongguoSmsMfaQrState | null {
  const sessionId = nonEmptyString(res?.sessionId);
  const qrUrl = nonEmptyString(res?.qrUrl);
  if (!sessionId || !qrUrl) return null;
  const expiresIn =
    typeof res.expiresIn === "number" &&
    Number.isFinite(res.expiresIn) &&
    res.expiresIn > 0
      ? res.expiresIn
      : null;
  return {
    phase: "waiting",
    sessionId,
    qrUrl,
    expiresAt: expiresIn === null ? null : now + expiresIn * 1000,
    message: null,
  };
}

/** Builds a retryable error state, used when starting the QR flow fails. */
export function createHongguoSmsMfaQrErrorState(
  message: string | null | undefined,
): HongguoSmsMfaQrState {
  return {
    phase: "error",
    sessionId: null,
    qrUrl: null,
    expiresAt: null,
    message: nonEmptyString(message),
  };
}

/**
 * Merges a poll response into the current QR state. waiting/scanned/verify
 * advance progress while keeping the QR session; confirmed/expired/error are
 * terminal and stop polling in the caller.
 */
export function applyHongguoSmsMfaQrPoll(
  prev: HongguoSmsMfaQrState,
  res: BindingQrStatusResponse,
): HongguoSmsMfaQrState {
  switch (res.status) {
    case "waiting":
    case "scanned":
    case "verify":
      return { ...prev, phase: res.status, message: null };
    case "confirmed":
      return { ...prev, phase: "confirmed", message: null };
    case "expired":
      return { ...prev, phase: "expired", message: null };
    default:
      return {
        ...prev,
        phase: "error",
        message: nonEmptyString(res.message),
      };
  }
}

/** Marks the current QR flow as failed while preserving the QR session context. */
export function applyHongguoSmsMfaQrError(
  prev: HongguoSmsMfaQrState | null,
  message: string | null | undefined,
): HongguoSmsMfaQrState {
  if (!prev) return createHongguoSmsMfaQrErrorState(message);
  return {
    ...prev,
    phase: "error",
    message: nonEmptyString(message),
  };
}

/** Marks a still-active QR code as expired when its local expiresIn timer fires. */
export function applyHongguoSmsMfaQrLocalExpiry(
  prev: HongguoSmsMfaQrState,
): HongguoSmsMfaQrState {
  if (
    prev.phase === "confirmed" ||
    prev.phase === "expired" ||
    prev.phase === "error"
  ) {
    return prev;
  }
  return { ...prev, phase: "expired", message: null };
}

/** True while the QR code can still be scanned/confirmed and polling continues. */
export function isHongguoSmsMfaQrPolling(phase: HongguoSmsMfaQrPhase): boolean {
  return phase === "waiting" || phase === "scanned" || phase === "verify";
}

/** Milliseconds until the local expiresIn deadline, or null if it is unknown. */
export function hongguoSmsMfaQrExpiryDelayMs(
  state: HongguoSmsMfaQrState,
  now: number = Date.now(),
): number | null {
  if (state.expiresAt === null) return null;
  return Math.max(0, state.expiresAt - now);
}
