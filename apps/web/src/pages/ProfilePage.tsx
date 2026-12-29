import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
} from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import QRCode from "qrcode";
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Film,
  HardDrive,
  Link2,
  Loader2,
  RefreshCw,
  Trash2,
  Upload,
  UserCog,
} from "lucide-react";

import { NotificationBell } from "@/components/NotificationBell";
import { StorageSettingsPanel } from "@/components/storage/StorageSettingsPanel";
import { UserAvatar } from "@/components/UserAvatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { useToast } from "@/components/ui/toast";
import { t } from "@/i18n";
import { api, ApiError } from "@/lib/api";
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
  type HongguoSmsMfaQrState,
  type HongguoSmsMfaState,
} from "@/lib/hongguo-sms-mfa";
import { createRequestSequence, type RequestSequence } from "@/lib/request-sequence";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth";

async function imageFileToAvatarDataUrl(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("not_image");
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("image_load"));
      image.src = objectUrl;
    });
    if (!img.width || !img.height) throw new Error("image_load");
    const size = 256;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas");
    const scale = Math.max(size / img.width, size / img.height);
    const dw = img.width * scale;
    const dh = img.height * scale;
    ctx.drawImage(img, (size - dw) / 2, (size - dh) / 2, dw, dh);
    let data = canvas.toDataURL("image/webp", 0.82);
    if (!data.startsWith("data:image/webp")) data = canvas.toDataURL("image/jpeg", 0.82);
    if (data.length > 150000) throw new Error("too_large");
    return data;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

type ProfileTab = "basic" | "bindings" | "storages";
type BindingPlatform = "bilibili" | "netease" | "qq" | "hongguo";
type BindingQrPlatform = "bilibili" | "netease" | "qq";

interface QrSession {
  platform: BindingQrPlatform;
  sessionId: string;
  qrUrl: string;
  image: string;
  status: "waiting" | "scanned" | "captcha" | "verify" | "expired" | "error";
  message?: string;
  verifyUrl?: string;
  verifyImage?: string;
  captchaId?: string;
  captchaNonce?: number;
  captchaSubmittedAt?: number;
  captchaError?: boolean;
}

interface YidunInstance {
  popUp?: () => void;
  destroy?: () => void;
  refresh?: () => void;
}

type YidunInit = (
  config: Record<string, unknown>,
  onReady?: (instance: YidunInstance) => void,
  onError?: (error: unknown) => void,
) => void;

let yidunLoadPromise: Promise<void> | null = null;

function loadYidunCaptcha(): Promise<void> {
  const win = window as unknown as { initNECaptcha?: YidunInit };
  if (win.initNECaptcha) return Promise.resolve();
  if (yidunLoadPromise) return yidunLoadPromise;
  yidunLoadPromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `https://cstaticdun.126.net/load.min.js?v=${Date.now()}`;
    script.async = true;
    script.onload = () =>
      win.initNECaptcha ? resolve() : reject(new Error("captcha_unavailable"));
    script.onerror = () => reject(new Error("captcha_load"));
    document.body.appendChild(script);
  }).catch((err: unknown) => {
    yidunLoadPromise = null;
    throw err;
  });
  return yidunLoadPromise;
}

function YidunCaptcha({
  captchaId,
  onVerify,
  onClose,
  onError,
}: {
  captchaId: string;
  onVerify: (token: string) => void;
  onClose: () => void;
  onError: () => void;
}) {
  const holderRef = useRef<HTMLDivElement | null>(null);
  const verifyRef = useRef(onVerify);
  const closeRef = useRef(onClose);
  const errorRef = useRef(onError);
  verifyRef.current = onVerify;
  closeRef.current = onClose;
  errorRef.current = onError;

  useEffect(() => {
    let cancelled = false;
    let instance: YidunInstance | null = null;
    loadYidunCaptcha()
      .then(() => {
        const win = window as unknown as { initNECaptcha?: YidunInit };
        if (cancelled || !win.initNECaptcha || !holderRef.current) return;
        win.initNECaptcha(
          {
            captchaId,
            element: holderRef.current,
            mode: "embed",
            width: "320px",
            onVerify: (err: unknown, data?: { validate?: string }) => {
              if (!err && data?.validate) verifyRef.current(data.validate);
            },
            onClose: () => closeRef.current(),
          },
          (ins: YidunInstance) => {
            if (cancelled) {
              try {
                ins.destroy?.();
              } catch {
                // ignore destroy failures
              }
              return;
            }
            instance = ins;
          },
          () => {
            if (!cancelled) errorRef.current();
          },
        );
      })
      .catch(() => {
        if (!cancelled) errorRef.current();
      });
    return () => {
      cancelled = true;
      if (instance) {
        try {
          instance.destroy?.();
        } catch {
          // ignore destroy failures
        }
        instance = null;
      }
    };
  }, [captchaId]);

  return <div ref={holderRef} className="flex min-h-12 w-full items-center justify-center" />;
}

const PLATFORMS: {
  id: BindingPlatform;
  labelKey:
    | "profile.bindings.bilibili"
    | "profile.bindings.netease"
    | "profile.bindings.qq"
    | "profile.bindings.hongguo";
  descKey:
    | "profile.bindings.bilibiliDesc"
    | "profile.bindings.neteaseDesc"
    | "profile.bindings.qqDesc"
    | "profile.bindings.hongguoDesc";
  appKey?:
    | "profile.bindings.appBilibili"
    | "profile.bindings.appNetease"
    | "profile.bindings.appQQ";
  badge: ReactNode;
  badgeClass: string;
}[] = [
  {
    id: "bilibili",
    labelKey: "profile.bindings.bilibili",
    descKey: "profile.bindings.bilibiliDesc",
    appKey: "profile.bindings.appBilibili",
    badge: "B",
    badgeClass: "border-bili/45 bg-bili/15 text-bili-ink",
  },
  {
    id: "netease",
    labelKey: "profile.bindings.netease",
    descKey: "profile.bindings.neteaseDesc",
    appKey: "profile.bindings.appNetease",
    badge: "云",
    badgeClass: "border-netease/45 bg-netease/15 text-netease-ink",
  },
  {
    id: "qq",
    labelKey: "profile.bindings.qq",
    descKey: "profile.bindings.qqDesc",
    appKey: "profile.bindings.appQQ",
    badge: "Q",
    badgeClass: "border-sky/45 bg-sky/15 text-sky",
  },
  {
    id: "hongguo",
    labelKey: "profile.bindings.hongguo",
    descKey: "profile.bindings.hongguoDesc",
    badge: <Film className="h-3 w-3" />,
    badgeClass: "border-honey/45 bg-honey/15 text-honey",
  },
];

/** Personal settings page (/settings): basic profile (with password) and account bindings. */
export default function ProfilePage() {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get("tab");
  const tab: ProfileTab =
    tabParam === "bindings" ? "bindings" : tabParam === "storages" ? "storages" : "basic";
  function setTab(next: ProfileTab) {
    setSearchParams({ tab: next }, { replace: true });
  }
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [avatarUrl, setAvatarUrl] = useState("");
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profilePending, setProfilePending] = useState(false);
  const [uploading, setUploading] = useState(false);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordPending, setPasswordPending] = useState(false);

  const [qrSession, setQrSession] = useState<QrSession | null>(null);
  const [qrStarting, setQrStarting] = useState<BindingQrPlatform | null>(null);
  const [bindError, setBindError] = useState<string | null>(null);
  const [unbinding, setUnbinding] = useState<BindingPlatform | null>(null);
  const [smsOpen, setSmsOpen] = useState(false);
  const [smsMobile, setSmsMobile] = useState("");
  const [smsCode, setSmsCode] = useState("");
  const [smsSending, setSmsSending] = useState(false);
  const [smsSubmitting, setSmsSubmitting] = useState(false);
  const [smsSent, setSmsSent] = useState(false);
  const [smsError, setSmsError] = useState<string | null>(null);
  const [smsMessage, setSmsMessage] = useState<string | null>(null);
  const [smsMfa, setSmsMfa] = useState<HongguoSmsMfaState | null>(null);
  const [smsVerifying, setSmsVerifying] = useState(false);
  const [smsMfaQr, setSmsMfaQr] = useState<HongguoSmsMfaQrState | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const qrPanelRef = useRef<HTMLDivElement | null>(null);
  const smsSendSeqRef = useRef<RequestSequence | null>(null);
  const smsLoginSeqRef = useRef<RequestSequence | null>(null);
  const smsVerifySeqRef = useRef<RequestSequence | null>(null);
  const smsMfaQrSeqRef = useRef<RequestSequence | null>(null);
  const smsSendingRef = useRef(false);
  const smsSubmittingRef = useRef(false);
  const smsVerifyingRef = useRef(false);
  const smsMfaQrStartingRef = useRef(false);
  const smsMfaQrPollTimerRef = useRef<number | null>(null);
  const smsMfaQrExpireTimerRef = useRef<number | null>(null);
  if (smsSendSeqRef.current === null) smsSendSeqRef.current = createRequestSequence();
  if (smsLoginSeqRef.current === null) smsLoginSeqRef.current = createRequestSequence();
  if (smsVerifySeqRef.current === null) smsVerifySeqRef.current = createRequestSequence();
  if (smsMfaQrSeqRef.current === null) smsMfaQrSeqRef.current = createRequestSequence();
  const smsMfaActive = smsMfa !== null;

  function closePage() {
    navigate("/");
  }

  const bindingsQuery = useQuery({
    queryKey: ["bindings"],
    queryFn: () => api.bindings.list(),
    enabled: tab === "bindings",
  });
  const bindings = bindingsQuery.data?.items ?? [];

  useEffect(() => {
    if (user) {
      setDisplayName(user.displayName || user.username);
      setEmail(user.email ?? "");
      setAvatarUrl(user.avatarUrl ?? "");
      setProfileError(null);
      setUploading(false);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordError(null);
      setQrSession(null);
      setQrStarting(null);
      setBindError(null);
      setUnbinding(null);
      cancelSmsFlows();
      setSmsOpen(false);
      setSmsMobile("");
      setSmsCode("");
      setSmsSent(false);
      setSmsMessage(null);
      setSmsError(null);
    }
  }, [user]);

  useEffect(() => {
    if (tab !== "bindings") {
      setQrSession(null);
      cancelSmsFlows();
      setSmsOpen(false);
      setSmsMessage(null);
      setSmsError(null);
    }
  }, [tab]);

  useEffect(() => {
    if (!smsMfaActive) {
      stopSmsMfaQrRuntime();
      setSmsMfaQr(null);
      return;
    }
    void startSmsMfaQrFlow();
    return () => {
      stopSmsMfaQrRuntime();
    };
  }, [smsMfaActive]);

  useEffect(() => {
    return () => {
      smsSendSeqRef.current?.invalidate();
      smsLoginSeqRef.current?.invalidate();
      smsVerifySeqRef.current?.invalidate();
      stopSmsMfaQrRuntime();
    };
  }, []);

  useEffect(() => {
    if (qrSession) {
      qrPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [qrSession?.platform, qrSession?.sessionId]);

  useEffect(() => {
    if (!qrSession) return;
    const platform = qrSession.platform;
    const sessionId = qrSession.sessionId;
    let cancelled = false;
    let timer: number | null = null;
    let renderedVerifyUrl = "";
    const poll = async () => {
      try {
        const res = await api.bindings.pollQr(platform, sessionId);
        if (cancelled) return;
        if (res.status === "confirmed") {
          if (timer !== null) window.clearInterval(timer);
          setQrSession(null);
          void queryClient.invalidateQueries({ queryKey: ["bindings"] });
          toast(t("profile.bindings.bindDone"), "success");
        } else if (res.status === "captcha" && res.captchaId) {
          const captchaId = res.captchaId;
          const verifyUrl = res.verifyUrl ?? "";
          if (verifyUrl && verifyUrl !== renderedVerifyUrl) {
            const verifyImage = await QRCode.toDataURL(verifyUrl, {
              width: 220,
              margin: 1,
              color: { dark: "#0b1020", light: "#ffffff" },
            });
            if (cancelled) return;
            renderedVerifyUrl = verifyUrl;
            setQrSession((prev) =>
              prev ? { ...prev, verifyUrl, verifyImage } : prev,
            );
          }
          setQrSession((prev) => {
            if (!prev) return prev;
            const rejected =
              prev.captchaSubmittedAt != null && Date.now() - prev.captchaSubmittedAt > 2500;
            if (prev.captchaId !== captchaId || rejected) {
              return {
                ...prev,
                status: "captcha",
                captchaId,
                verifyUrl: verifyUrl || prev.verifyUrl,
                captchaNonce: (prev.captchaNonce ?? 0) + 1,
                captchaSubmittedAt: undefined,
                captchaError: false,
                message: undefined,
              };
            }
            if (prev.status === "captcha") return prev;
            return {
              ...prev,
              status: "captcha",
              captchaId,
              verifyUrl: verifyUrl || prev.verifyUrl,
            };
          });
        } else if (res.status === "verify" && res.verifyUrl) {
          const verifyUrl = res.verifyUrl;
          if (verifyUrl !== renderedVerifyUrl) {
            const verifyImage = await QRCode.toDataURL(verifyUrl, {
              width: 220,
              margin: 1,
              color: { dark: "#0b1020", light: "#ffffff" },
            });
            if (cancelled) return;
            renderedVerifyUrl = verifyUrl;
            setQrSession((prev) =>
              prev
                ? { ...prev, status: "verify", verifyUrl, verifyImage, captchaId: undefined }
                : prev,
            );
          } else {
            setQrSession((prev) =>
              prev && prev.status !== "verify"
                ? { ...prev, status: "verify", captchaId: undefined }
                : prev,
            );
          }
        } else if (res.status === "expired") {
          if (timer !== null) window.clearInterval(timer);
          setQrSession((prev) => (prev ? { ...prev, status: "expired" } : prev));
        } else if (res.status === "error") {
          if (timer !== null) window.clearInterval(timer);
          setQrSession((prev) =>
            prev ? { ...prev, status: "error", message: res.message ?? "" } : prev,
          );
        } else if (res.status === "waiting" || res.status === "scanned") {
          const nextStatus: "waiting" | "scanned" =
            res.status === "waiting" ? "waiting" : "scanned";
          setQrSession((prev) => (prev ? { ...prev, status: nextStatus } : prev));
        }
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError) {
          if (timer !== null) window.clearInterval(timer);
          setQrSession((prev) =>
            prev ? { ...prev, status: "error", message: err.message } : prev,
          );
        }
        // transient network error: keep polling until session expires or cancel
      }
    };
    const id = window.setInterval(() => void poll(), 2000);
    timer = id;
    void poll();
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [qrSession?.platform, qrSession?.sessionId, queryClient, toast]);

  async function startBindingQr(platform: BindingQrPlatform) {
    if (qrStarting) return;
    setBindError(null);
    setQrStarting(platform);
    try {
      const res = await api.bindings.startQr(platform);
      // Some platforms may return a ready data URL directly; otherwise encode
      // the QR content client-side.
      const image = res.qrUrl.startsWith("data:image/")
        ? res.qrUrl
        : await QRCode.toDataURL(res.qrUrl, {
            width: 220,
            margin: 1,
            color: { dark: "#0b1020", light: "#ffffff" },
          });
      setQrSession({
        platform,
        sessionId: res.sessionId,
        qrUrl: res.qrUrl,
        image,
        status: "waiting",
      });
    } catch (err) {
      setBindError(err instanceof ApiError ? err.message : t("profile.bindings.error"));
    } finally {
      setQrStarting(null);
    }
  }

  function clearSmsMfaQrPollTimer() {
    if (smsMfaQrPollTimerRef.current !== null) {
      window.clearTimeout(smsMfaQrPollTimerRef.current);
      smsMfaQrPollTimerRef.current = null;
    }
  }

  function clearSmsMfaQrExpireTimer() {
    if (smsMfaQrExpireTimerRef.current !== null) {
      window.clearTimeout(smsMfaQrExpireTimerRef.current);
      smsMfaQrExpireTimerRef.current = null;
    }
  }

  function stopSmsMfaQrRuntime() {
    // Drop any in-flight start/poll response and stop both timers.
    smsMfaQrSeqRef.current?.invalidate();
    smsMfaQrStartingRef.current = false;
    clearSmsMfaQrPollTimer();
    clearSmsMfaQrExpireTimer();
  }

  function resetSmsMfaQrState() {
    stopSmsMfaQrRuntime();
    setSmsMfaQr(null);
  }

  async function startSmsMfaQrFlow() {
    if (smsMfaQrStartingRef.current) return;
    clearSmsMfaQrPollTimer();
    clearSmsMfaQrExpireTimer();
    const seq = smsMfaQrSeqRef.current!;
    const token = seq.next();
    smsMfaQrStartingRef.current = true;
    setSmsMfaQr(createHongguoSmsMfaQrStartingState());
    try {
      const res = await api.bindings.startHongguoSmsMfaQr();
      if (!seq.isCurrent(token)) return;
      const rawSessionId = typeof res?.sessionId === "string" ? res.sessionId.trim() : "";
      const rawQrUrl = typeof res?.qrUrl === "string" ? res.qrUrl.trim() : "";
      if (!rawSessionId || !rawQrUrl) {
        setSmsMfaQr(
          createHongguoSmsMfaQrErrorState(t("profile.bindings.smsMfaQrStartError")),
        );
        return;
      }
      let qrUrl = rawQrUrl;
      if (!qrUrl.startsWith("data:image/")) {
        qrUrl = await QRCode.toDataURL(qrUrl, {
          width: 220,
          margin: 1,
          color: { dark: "#0b1020", light: "#ffffff" },
        });
        if (!seq.isCurrent(token)) return;
      }
      const next = createHongguoSmsMfaQrState(
        { ...res, sessionId: rawSessionId, qrUrl },
        Date.now(),
      );
      if (!next?.sessionId) {
        setSmsMfaQr(
          createHongguoSmsMfaQrErrorState(t("profile.bindings.smsMfaQrStartError")),
        );
        return;
      }
      setSmsMfaQr(next);
      scheduleSmsMfaQrPolling(next.sessionId, token);
      scheduleSmsMfaQrExpiry(next, token);
    } catch (err) {
      if (!seq.isCurrent(token)) return;
      const message =
        err instanceof ApiError && err.message.trim()
          ? err.message
          : t("profile.bindings.smsMfaQrStartError");
      setSmsMfaQr(createHongguoSmsMfaQrErrorState(message));
    } finally {
      if (seq.isCurrent(token)) {
        smsMfaQrStartingRef.current = false;
      }
    }
  }

  function scheduleSmsMfaQrPolling(sessionId: string, token: number) {
    clearSmsMfaQrPollTimer();
    smsMfaQrPollTimerRef.current = window.setTimeout(() => {
      smsMfaQrPollTimerRef.current = null;
      void pollSmsMfaQr(sessionId, token);
    }, HONGUO_SMS_MFA_QR_POLL_INTERVAL_MS);
  }

  function scheduleSmsMfaQrExpiry(state: HongguoSmsMfaQrState, token: number) {
    clearSmsMfaQrExpireTimer();
    const delay = hongguoSmsMfaQrExpiryDelayMs(state, Date.now());
    if (delay === null || delay > 2_147_483_647) return;
    smsMfaQrExpireTimerRef.current = window.setTimeout(() => {
      smsMfaQrExpireTimerRef.current = null;
      const seq = smsMfaQrSeqRef.current!;
      if (!seq.isCurrent(token)) return;
      stopSmsMfaQrRuntime();
      setSmsMfaQr((prev) => (prev ? applyHongguoSmsMfaQrLocalExpiry(prev) : prev));
    }, delay);
  }

  async function pollSmsMfaQr(sessionId: string, token: number) {
    const seq = smsMfaQrSeqRef.current!;
    if (!seq.isCurrent(token)) return;
    try {
      const res = await api.bindings.pollHongguoSmsMfaQr(sessionId);
      if (!seq.isCurrent(token)) return;
      if (res.status === "confirmed") {
        finishHongguoSmsBinding();
        return;
      }
      if (res.status === "waiting" || res.status === "scanned" || res.status === "verify") {
        setSmsMfaQr((prev) => (prev ? applyHongguoSmsMfaQrPoll(prev, res) : prev));
        scheduleSmsMfaQrPolling(sessionId, token);
        return;
      }
      if (res.status === "expired") {
        stopSmsMfaQrRuntime();
        setSmsMfaQr((prev) => (prev ? applyHongguoSmsMfaQrPoll(prev, res) : prev));
        return;
      }
      const message =
        (typeof res.message === "string" && res.message.trim()) ||
        t("profile.bindings.smsMfaQrError");
      stopSmsMfaQrRuntime();
      setSmsMfaQr((prev) => applyHongguoSmsMfaQrError(prev, message));
    } catch (err) {
      if (!seq.isCurrent(token)) return;
      const message =
        err instanceof ApiError && err.message.trim()
          ? err.message
          : t("profile.bindings.smsMfaQrError");
      stopSmsMfaQrRuntime();
      setSmsMfaQr((prev) => applyHongguoSmsMfaQrError(prev, message));
    }
  }

  function clearSmsMfaState() {
    // Drop any in-flight verification response so a stale challenge can never
    // reappear after the challenge has been reset.
    smsVerifySeqRef.current?.invalidate();
    smsVerifyingRef.current = false;
    setSmsMfa(null);
    setSmsVerifying(false);
    resetSmsMfaQrState();
  }

  function cancelSmsFlows() {
    smsSendSeqRef.current?.invalidate();
    smsLoginSeqRef.current?.invalidate();
    smsVerifySeqRef.current?.invalidate();
    smsSendingRef.current = false;
    smsSubmittingRef.current = false;
    smsVerifyingRef.current = false;
    setSmsSending(false);
    setSmsSubmitting(false);
    setSmsVerifying(false);
    setSmsMfa(null);
    resetSmsMfaQrState();
  }

  function finishHongguoSmsBinding() {
    cancelSmsFlows();
    setSmsOpen(false);
    setSmsMobile("");
    setSmsCode("");
    setSmsSent(false);
    setSmsMessage(null);
    setSmsError(null);
    void queryClient.invalidateQueries({ queryKey: ["bindings"] });
    toast(t("profile.bindings.smsSuccess"), "success");
  }

  function openHongguoSms() {
    setBindError(null);
    setQrSession(null);
    setSmsError(null);
    setSmsMessage(null);
    cancelSmsFlows();
    setSmsOpen(true);
  }

  function closeHongguoSms() {
    cancelSmsFlows();
    setSmsOpen(false);
    setSmsError(null);
    setSmsMessage(null);
  }

  async function sendHongguoSmsCode() {
    if (smsSendingRef.current) return;
    const mobile = smsMobile.trim();
    if (!/^1[3-9][0-9]{9}$/.test(mobile)) {
      setSmsError(t("profile.bindings.smsInvalidMobile"));
      return;
    }
    // A new code invalidates the original login code and any MFA challenge,
    // and any in-flight login/verification response is discarded.
    cancelSmsFlows();
    const seq = smsSendSeqRef.current!;
    const token = seq.next();
    smsSendingRef.current = true;
    setSmsSending(true);
    setSmsError(null);
    setSmsMessage(null);
    try {
      const res = await api.bindings.sendHongguoSms({ mobile });
      if (!seq.isCurrent(token)) return;
      if (res.ok) {
        clearSmsMfaState();
        setSmsSent(true);
        setSmsMessage(t("profile.bindings.smsSent"));
      } else {
        setSmsError(res.error || t("profile.bindings.smsSendError"));
      }
    } catch (err) {
      if (!seq.isCurrent(token)) return;
      setSmsError(err instanceof ApiError ? err.message : t("profile.bindings.smsSendError"));
    } finally {
      if (seq.isCurrent(token)) {
        smsSendingRef.current = false;
        setSmsSending(false);
      }
    }
  }

  async function submitHongguoSms() {
    if (smsSubmittingRef.current || smsVerifyingRef.current) return;
    const mobile = smsMobile.trim();
    const code = smsCode.trim();
    if (!/^1[3-9][0-9]{9}$/.test(mobile)) {
      setSmsError(t("profile.bindings.smsInvalidMobile"));
      return;
    }
    if (!/^[0-9]{4,8}$/.test(code)) {
      setSmsError(t("profile.bindings.smsInvalidCode"));
      return;
    }
    // A fresh login attempt invalidates any previous MFA challenge and any
    // in-flight send/verification response.
    cancelSmsFlows();
    const seq = smsLoginSeqRef.current!;
    const token = seq.next();
    smsSubmittingRef.current = true;
    setSmsSubmitting(true);
    setSmsError(null);
    try {
      const res = await api.bindings.loginHongguoSms({ mobile, code });
      if (!seq.isCurrent(token)) return;
      if (res.status === "confirmed") {
        finishHongguoSmsBinding();
        return;
      }
      if (isHongguoSmsMfaRequired(res)) {
        const state = createHongguoSmsMfaState(res);
        setSmsMfa(state);
        setSmsError(
          state.challenge ? null : t("profile.bindings.smsMfaMissingChallenge"),
        );
        return;
      }
      if (isHongguoSmsMfaPending(res)) {
        const base = createHongguoSmsMfaState(res);
        setSmsMfa(applyHongguoSmsMfaPending(base, res));
        return;
      }
      setSmsError(res.message || t("profile.bindings.smsLoginError"));
    } catch (err) {
      if (!seq.isCurrent(token)) return;
      setSmsError(err instanceof ApiError ? err.message : t("profile.bindings.smsLoginError"));
    } finally {
      if (seq.isCurrent(token)) {
        smsSubmittingRef.current = false;
        setSmsSubmitting(false);
      }
    }
  }

  async function verifyHongguoSmsMfa() {
    if (
      smsVerifyingRef.current ||
      smsSubmittingRef.current ||
      smsSendingRef.current
    ) {
      return;
    }
    const mobile = smsMobile.trim();
    const code = smsCode.trim();
    if (!/^1[3-9][0-9]{9}$/.test(mobile)) {
      setSmsError(t("profile.bindings.smsInvalidMobile"));
      return;
    }
    if (!/^[0-9]{4,8}$/.test(code)) {
      setSmsError(t("profile.bindings.smsInvalidCode"));
      return;
    }
    const challenge = smsMfa?.challenge;
    if (!challenge?.challengeId) {
      setSmsError(t("profile.bindings.smsMfaMissingChallenge"));
      return;
    }
    const seq = smsVerifySeqRef.current!;
    const token = seq.next();
    smsVerifyingRef.current = true;
    setSmsVerifying(true);
    setSmsError(null);
    setSmsMfa((prev) =>
      prev ? { ...prev, pending: false, pendingMessage: null } : prev,
    );
    try {
      const res = await api.bindings.verifyHongguoSmsMfa(
        buildHongguoSmsMfaVerifyRequest(mobile, code, challenge.challengeId),
      );
      if (!seq.isCurrent(token)) return;
      if (res.status === "confirmed") {
        finishHongguoSmsBinding();
        return;
      }
      if (isHongguoSmsMfaPending(res)) {
        setSmsMfa((prev) => {
          const base = prev ?? createHongguoSmsMfaState(res);
          return applyHongguoSmsMfaPending(base, res);
        });
        return;
      }
      if (isHongguoSmsMfaRequired(res)) {
        const state = createHongguoSmsMfaState(res);
        setSmsMfa(state);
        if (!state.challenge) {
          setSmsError(t("profile.bindings.smsMfaMissingChallenge"));
        }
        return;
      }
      const message = res.message?.trim() || t("profile.bindings.smsMfaError");
      setSmsError(message);
      if (isTerminalHongguoSmsMfaError(message)) {
        clearSmsMfaState();
      } else {
        setSmsMfa((prev) => (prev ? applyHongguoSmsMfaError(prev, message) : prev));
      }
    } catch (err) {
      if (!seq.isCurrent(token)) return;
      const message = err instanceof ApiError ? err.message : t("profile.bindings.smsMfaError");
      setSmsError(message);
      if (isTerminalHongguoSmsMfaError(message)) {
        clearSmsMfaState();
      } else {
        setSmsMfa((prev) => (prev ? applyHongguoSmsMfaError(prev, message) : prev));
      }
    } finally {
      if (seq.isCurrent(token)) {
        smsVerifyingRef.current = false;
        setSmsVerifying(false);
      }
    }
  }

  async function handleCaptchaToken(token: string) {
    const session = qrSession;
    if (!session || session.status !== "captcha") return;
    setQrSession((prev) =>
      prev ? { ...prev, status: "captcha", captchaSubmittedAt: Date.now() } : prev,
    );
    try {
      await api.bindings.submitCaptcha(session.platform, session.sessionId, token);
    } catch {
      setQrSession((prev) =>
        prev ? { ...prev, status: "error", message: t("profile.bindings.error") } : prev,
      );
    }
  }

  async function unbindPlatform(platform: BindingPlatform) {
    if (unbinding) return;
    setBindError(null);
    setUnbinding(platform);
    try {
      await api.bindings.remove(platform);
      toast(t("profile.bindings.unbindDone"), "success");
      void queryClient.invalidateQueries({ queryKey: ["bindings"] });
    } catch (err) {
      setBindError(err instanceof ApiError ? err.message : t("profile.bindings.unbindError"));
    } finally {
      setUnbinding(null);
    }
  }

  async function handleAvatarFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null;
    e.target.value = "";
    if (!file) return;
    setProfileError(null);
    setUploading(true);
    try {
      const dataUrl = await imageFileToAvatarDataUrl(file);
      setAvatarUrl(dataUrl);
    } catch (err) {
      const reason = err instanceof Error ? err.message : "";
      setProfileError(
        t(reason === "too_large" ? "profile.error.avatarTooLarge" : "profile.error.avatarUpload"),
      );
    } finally {
      setUploading(false);
    }
  }

  async function handleBasicSubmit() {
    if (profilePending || uploading || passwordPending) return;
    setProfileError(null);
    setPasswordError(null);
    const name = displayName.trim();
    if (!name) {
      setProfileError(t("profile.error.nameRequired"));
      return;
    }
    if ([...name].length > 24) {
      setProfileError(t("profile.error.nameLength"));
      return;
    }
    const avatarValue = avatarUrl.trim();
    if (avatarValue && !/^(https?:\/\/|data:image\/)/i.test(avatarValue)) {
      setProfileError(t("profile.error.avatarUrl"));
      return;
    }
    const wantsPassword =
      currentPassword !== "" || newPassword !== "" || confirmPassword !== "";
    if (wantsPassword) {
      if (!currentPassword) {
        setPasswordError(t("profile.error.currentRequired"));
        return;
      }
      if (newPassword.length < 8 || newPassword.length > 72) {
        setPasswordError(t("profile.error.passwordShort"));
        return;
      }
      if (newPassword !== confirmPassword) {
        setPasswordError(t("profile.error.passwordMismatch"));
        return;
      }
    }
    const emailValue = email.trim();
    setProfilePending(true);
    try {
      const res = await api.updateProfile({
        displayName: name,
        email: emailValue ? emailValue : null,
        avatarUrl: avatarValue ? avatarValue : null,
      });
      setUser(res.user);
      queryClient.setQueryData(["session"], res.user);
      if (wantsPassword) {
        setPasswordPending(true);
        try {
          await api.changePassword(currentPassword, newPassword);
          setCurrentPassword("");
          setNewPassword("");
          setConfirmPassword("");
        } catch (err) {
          setPasswordError(err instanceof ApiError ? err.message : t("common.error"));
          toast(t("profile.saveDone"), "success");
          return;
        } finally {
          setPasswordPending(false);
        }
      }
      toast(
        t(wantsPassword ? "profile.saveAndPasswordDone" : "profile.saveDone"),
        "success",
      );
    } catch (err) {
      setProfileError(err instanceof ApiError ? err.message : t("common.error"));
    } finally {
      setProfilePending(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (tab === "basic") void handleBasicSubmit();
  }

  const busy = profilePending || uploading || passwordPending;
  const previewName = displayName.trim() || user?.username || "?";
  const previewAvatar = avatarUrl.trim() || null;
  const submitDisabled = busy || !displayName.trim() || uploading;

  const switchTab = (next: ProfileTab) => {
    if (busy || tab === next) return;
    setTab(next);
    setProfileError(null);
    setPasswordError(null);
  };

  const tabItems = [
    ["basic", "profile.section.basic", UserCog],
    ["bindings", "profile.section.bindings", Link2],
    ["storages", "profile.section.storages", HardDrive],
  ] as const;
  const activeTabDescKey =
    tab === "basic"
      ? "profile.desc"
      : tab === "storages"
        ? "profile.storages.desc"
        : "profile.bindings.desc";
  const activeTabLabelKey = tabItems.find(([key]) => key === tab)?.[1] ?? "profile.section.basic";
  const smsMfaGuidance =
    smsMfa?.challenge?.message?.trim() ||
    smsMfa?.responseMessage?.trim() ||
    t("profile.bindings.smsMfaFallbackMessage");
  const smsMfaMobileDisplay =
    (smsMfa?.challenge?.mobile?.trim()
      ? smsMfa.challenge.mobile
          .trim()
          .replace(/^(1[3-9][0-9])[0-9]{4}([0-9]{4})$/, "$1****$2")
      : "") ||
    (/^1[3-9][0-9]{9}$/.test(smsMobile.trim())
      ? `${smsMobile.trim().slice(0, 3)}****${smsMobile.trim().slice(7)}`
      : "");
  const smsMfaDirections =
    smsMfa && hasHongguoSmsManualDirections(smsMfa)
      ? smsMfa.challenge?.directions ?? []
      : [];
  const smsMfaQrPhase = smsMfaQr?.phase ?? "starting";
  const smsMfaQrStarting = smsMfaQrPhase === "starting";
  const smsMfaQrError = smsMfaQrPhase === "error";
  const smsMfaQrImage =
    smsMfaQr?.qrUrl && isHongguoSmsMfaQrPolling(smsMfaQrPhase)
      ? smsMfaQr.qrUrl
      : null;
  const smsMfaQrMessage = smsMfaQrError
    ? smsMfaQr?.message?.trim() || t("profile.bindings.smsMfaQrError")
    : smsMfaQrPhase === "starting"
      ? t("profile.bindings.smsMfaQrStarting")
      : smsMfaQrPhase === "waiting"
        ? t("profile.bindings.smsMfaQrWaiting")
        : smsMfaQrPhase === "scanned"
          ? t("profile.bindings.smsMfaQrScanned")
          : smsMfaQrPhase === "verify"
            ? t("profile.bindings.smsMfaQrVerify")
            : smsMfaQrPhase === "expired"
              ? t("profile.bindings.smsMfaQrExpired")
              : "";
  const smsMfaQrButtonLabel = smsMfaQrStarting
    ? t("profile.bindings.smsMfaQrRefreshing")
    : smsMfaQrError
      ? t("profile.bindings.smsMfaQrRetry")
      : t("profile.bindings.smsMfaQrRefresh");

  return (
    <div className="min-h-screen bg-night">
      <header className="sticky top-0 z-30 border-b border-border bg-night">
        <div className="page-container flex h-16 items-center gap-3">
          <Button
            variant="ghost"
            size="icon"
            onClick={closePage}
            aria-label={t("profile.back")}
            title={t("profile.back")}
            className="shrink-0"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="min-w-0 flex-1">
            <h1 className="flex items-center gap-2 text-base font-bold tracking-tight">
              <UserCog className="h-4 w-4 text-primary" />
              {t("profile.title")}
            </h1>
          </div>
          <NotificationBell />
          <ThemeToggle />
        </div>
      </header>

      <main className="page-container grid gap-5 py-6 md:grid-cols-[240px_minmax(0,1fr)] md:items-start">
        <aside className="hidden flex-col gap-4 md:flex">
          <div className="acrylic rounded-2xl border border-white/8 p-5">
            <div className="flex items-center gap-3">
              <UserAvatar
                name={user?.displayName || user?.username || "?"}
                avatarUrl={user?.avatarUrl ?? null}
                size="md"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-foreground">
                  {user?.displayName || user?.username}
                </p>
                <p className="truncate text-[11px] text-muted-foreground">@{user?.username}</p>
                {user?.email && (
                  <p className="mt-0.5 truncate text-[11px] text-muted-foreground/80">
                    {user.email}
                  </p>
                )}
              </div>
            </div>
          </div>
          <nav className="acrylic rounded-2xl border border-white/8 p-2" aria-label={t("profile.title")}>
            <div role="tablist" aria-orientation="vertical" className="flex flex-col gap-1">
              {tabItems.map(([key, labelKey, Icon]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={tab === key}
                  disabled={busy}
                  onClick={() => switchTab(key)}
                  className={cn(
                    "inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg px-3 text-xs font-semibold transition-colors disabled:cursor-default disabled:opacity-60",
                    tab === key
                      ? "bg-primary/15 text-primary"
                      : "text-muted-foreground hover:bg-white/[0.05] hover:text-foreground",
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {t(labelKey)}
                </button>
              ))}
            </div>
          </nav>
        </aside>

        <div className="min-w-0">
          <div className="acrylic mb-4 rounded-2xl border border-white/8 p-1.5 md:hidden">
            <div
              role="tablist"
              aria-label={t("profile.title")}
              className="grid grid-cols-3 gap-1"
            >
              {tabItems.map(([key, labelKey, Icon]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={tab === key}
                  disabled={busy}
                  onClick={() => switchTab(key)}
                  className={cn(
                    "inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-colors disabled:cursor-default disabled:opacity-60",
                    tab === key
                      ? "bg-primary/15 text-primary"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {t(labelKey)}
                </button>
              ))}
            </div>
          </div>

          <section className="acrylic overflow-hidden rounded-2xl border border-white/8 shadow-card">
            <div className="border-b border-white/8 px-6 py-5">
              <h2 className="text-base font-bold tracking-tight text-foreground">
                {t(activeTabLabelKey)}
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {t(activeTabDescKey)}
              </p>
            </div>

            <form onSubmit={handleSubmit} className="flex flex-col" noValidate>
              {/* Body */}
              <div className="flex flex-col gap-4 px-6 py-5">

              {tab === "basic" && (
                <div className="animate-panel-in flex max-w-[720px] flex-col gap-4">
                  <div className="flex flex-col gap-1.5">
                    <p className="text-xs font-medium text-muted-foreground">
                      {t("profile.avatar")}
                      {user && (
                        <span className="ml-2 font-normal text-muted-foreground/80">
                          @{user.username} {t("profile.usernameHint")}
                        </span>
                      )}
                    </p>
                    <div className="flex items-center gap-4">
                      <UserAvatar name={previewName} avatarUrl={previewAvatar} size="xl" />
                      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            ref={fileInputRef}
                            type="file"
                            accept="image/*"
                            className="sr-only"
                            onChange={(e) => void handleAvatarFile(e)}
                          />
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            className="h-7 gap-1.5"
                            disabled={busy}
                            onClick={() => fileInputRef.current?.click()}
                          >
                            {uploading ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Upload className="h-3.5 w-3.5" />
                            )}
                            {t("profile.avatarUpload")}
                          </Button>
                          {avatarUrl.trim() && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-7 gap-1.5"
                              disabled={busy}
                              onClick={() => setAvatarUrl("")}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              {t("profile.avatarRemove")}
                            </Button>
                          )}
                        </div>
                        <p className="text-[11px] leading-relaxed text-muted-foreground/80">
                          {t("profile.avatarHint")}
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="profile-avatar-url">{t("profile.avatarUrl")}</Label>
                    <Input
                      id="profile-avatar-url"
                      value={avatarUrl.startsWith("data:") ? "" : avatarUrl}
                      onChange={(e) => setAvatarUrl(e.target.value)}
                      placeholder={
                        avatarUrl.startsWith("data:")
                          ? t("profile.avatarLocalPlaceholder")
                          : t("profile.avatarUrlPlaceholder")
                      }
                      inputMode="url"
                      maxLength={2048}
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="profile-display-name">{t("profile.displayName")}</Label>
                    <Input
                      id="profile-display-name"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder={t("profile.displayNamePlaceholder")}
                      maxLength={24}
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="profile-email">{t("profile.email")}</Label>
                    <Input
                      id="profile-email"
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder={t("profile.emailPlaceholder")}
                      maxLength={254}
                    />
                  </div>

                  <div className="flex flex-col gap-4 border-t border-white/8 pt-5">
                    <div>
                      <h3 className="text-sm font-semibold text-foreground">
                        {t("profile.passwordSection")}
                      </h3>
                      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                        {t("profile.passwordHint")}
                      </p>
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="profile-current-password">{t("profile.currentPassword")}</Label>
                      <Input
                        id="profile-current-password"
                        type="password"
                        value={currentPassword}
                        onChange={(e) => setCurrentPassword(e.target.value)}
                        autoComplete="current-password"
                        maxLength={72}
                      />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="profile-new-password">{t("profile.newPassword")}</Label>
                      <Input
                        id="profile-new-password"
                        type="password"
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        autoComplete="new-password"
                        maxLength={72}
                      />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="profile-confirm-password">{t("profile.confirmPassword")}</Label>
                      <Input
                        id="profile-confirm-password"
                        type="password"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        autoComplete="new-password"
                        maxLength={72}
                      />
                    </div>
                    {passwordError && (
                      <p
                        role="alert"
                        className="flex items-center gap-1.5 rounded-xl border border-destructive/35 bg-destructive/10 px-3.5 py-2.5 text-xs font-medium text-danger-ink"
                      >
                        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                        {passwordError}
                      </p>
                    )}
                  </div>
                </div>
              )}

              {tab === "storages" && (
                <div className="animate-panel-in">
                  <StorageSettingsPanel />
                </div>
              )}

              {tab === "bindings" && (
                <div className="animate-panel-in flex flex-col gap-3" data-stf-bindings>
                  <p className="text-[11px] leading-relaxed text-muted-foreground/85">
                    {t("profile.bindings.hint")}
                  </p>
                  {qrSession && (
                    <div ref={qrPanelRef} className="flex flex-col items-center gap-3 rounded-xl border border-primary/30 bg-primary/[0.06] p-4">
                      <p className="text-sm font-semibold text-foreground">
                        {qrSession.status === "captcha"
                          ? t("profile.bindings.captchaTitle")
                          : qrSession.status === "verify"
                            ? t("profile.bindings.verifyTitle")
                            : t("profile.bindings.scanTitle", {
                                platform: t(
                                  PLATFORMS.find((p) => p.id === qrSession.platform)?.labelKey ??
                                    "profile.bindings.bilibili",
                                ),
                              })}
                      </p>
                      {qrSession.status === "captcha" ? (
                        <div className="flex w-full flex-col items-center gap-3">
                          {qrSession.captchaId && !qrSession.captchaError ? (
                            <>
                              <YidunCaptcha
                                key={`${qrSession.captchaId}-${qrSession.captchaNonce ?? 0}`}
                                captchaId={qrSession.captchaId}
                                onVerify={(token) => void handleCaptchaToken(token)}
                                onClose={() => setQrSession(null)}
                                onError={() =>
                                  setQrSession((prev) =>
                                    prev ? { ...prev, captchaError: true } : prev,
                                  )
                                }
                              />
                              <p className="text-center text-xs text-muted-foreground">
                                {t("profile.bindings.captchaHint")}
                              </p>
                            </>
                          ) : qrSession.verifyImage ? (
                            <>
                              <img
                                src={qrSession.verifyImage}
                                alt="QR"
                                className="h-52 w-52 rounded-xl border border-white/15 bg-qr-paper p-2"
                                data-stf-bind-qr
                              />
                              <p className="text-center text-xs text-muted-foreground">
                                {t("profile.bindings.captchaFallback")}
                              </p>
                            </>
                          ) : (
                            <p className="text-center text-xs text-muted-foreground">
                              {t("profile.bindings.captchaLoadError")}
                            </p>
                          )}
                        </div>
                      ) : (
                        <>
                          <img
                            src={
                              qrSession.status === "verify" && qrSession.verifyImage
                                ? qrSession.verifyImage
                                : qrSession.image
                            }
                            alt="QR"
                            className="h-52 w-52 rounded-xl border border-white/15 bg-qr-paper p-2"
                            data-stf-bind-qr
                          />
                          <p className="text-center text-xs text-muted-foreground">
                            {qrSession.status === "verify"
                              ? t("profile.bindings.verifyHint", {
                                  app: t(
                                    PLATFORMS.find((p) => p.id === qrSession.platform)?.appKey ??
                                      "profile.bindings.appBilibili",
                                  ),
                                })
                              : t("profile.bindings.scanHint", {
                                  app: t(
                                    PLATFORMS.find((p) => p.id === qrSession.platform)?.appKey ??
                                      "profile.bindings.appBilibili",
                                  ),
                                })}
                          </p>
                        </>
                      )}
                      <p className="text-xs font-semibold text-primary">
                        {qrSession.status === "waiting"
                          ? t("profile.bindings.status.waiting")
                          : qrSession.status === "scanned"
                            ? t("profile.bindings.status.scanned")
                            : qrSession.status === "captcha"
                              ? qrSession.captchaSubmittedAt
                                ? t("profile.bindings.status.captchaSubmitted")
                                : t("profile.bindings.status.captcha")
                              : qrSession.status === "verify"
                                ? t("profile.bindings.status.verify")
                                : qrSession.status === "expired"
                                  ? t("profile.bindings.status.expired")
                                  : qrSession.message || t("profile.bindings.status.error")}
                      </p>
                      <div className="flex items-center gap-2">
                        {(qrSession.status === "expired" || qrSession.status === "error") && (
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            className="h-7 gap-1.5"
                            disabled={qrStarting !== null}
                            onClick={() => void startBindingQr(qrSession.platform)}
                          >
                            {qrStarting ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <RefreshCw className="h-3.5 w-3.5" />
                            )}
                            {t("profile.bindings.refresh")}
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7"
                          onClick={() => setQrSession(null)}
                        >
                          {t("profile.bindings.cancel")}
                        </Button>
                      </div>
                    </div>
                  )}

                  {smsOpen && (
                    <div
                      className="flex flex-col gap-3 rounded-xl border border-honey/30 bg-honey/[0.06] p-4"
                      data-stf-hongguo-sms
                    >
                      <p className="text-sm font-semibold text-foreground">
                        {t("profile.bindings.smsTitle")}
                      </p>
                      <p className="text-[11px] leading-relaxed text-muted-foreground">
                        {t("profile.bindings.smsHint")}
                      </p>
                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor="hongguo-sms-mobile">
                          {t("profile.bindings.smsMobileLabel")}
                        </Label>
                        <Input
                          id="hongguo-sms-mobile"
                          value={smsMobile}
                          onChange={(e) => {
                            const next = e.target.value.replace(/\D/g, "").slice(0, 11);
                            if (next !== smsMobile) cancelSmsFlows();
                            setSmsMobile(next);
                          }}
                          inputMode="numeric"
                          autoComplete="tel"
                          maxLength={11}
                          placeholder={t("profile.bindings.smsMobilePlaceholder")}
                        />
                      </div>
                      <div className="flex flex-col gap-1.5">
                        <Label htmlFor="hongguo-sms-code">
                          {t("profile.bindings.smsCodeLabel")}
                        </Label>
                        <div className="flex items-center gap-2">
                          <Input
                            id="hongguo-sms-code"
                            value={smsCode}
                            onChange={(e) => setSmsCode(e.target.value.replace(/\D/g, "").slice(0, 8))}
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            maxLength={8}
                            placeholder={t("profile.bindings.smsCodePlaceholder")}
                          />
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-8 shrink-0"
                            disabled={smsSending}
                            onClick={() => void sendHongguoSmsCode()}
                          >
                            {smsSending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                            {smsSending
                              ? t("profile.bindings.smsSending")
                              : smsSent
                                ? t("profile.bindings.smsResend")
                                : t("profile.bindings.smsSend")}
                          </Button>
                        </div>
                      </div>
                      {smsMessage && (
                        <p className="text-[11px] font-medium text-mint">{smsMessage}</p>
                      )}
                      {smsError && (
                        <p
                          role="alert"
                          className="flex items-center gap-1.5 rounded-xl border border-destructive/35 bg-destructive/10 px-3 py-2 text-xs font-medium text-danger-ink"
                        >
                          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                          {smsError}
                        </p>
                      )}
                      {smsMfa && (
                        <div
                          data-stf-hongguo-mfa
                          className="flex flex-col gap-2.5 rounded-xl border border-honey/35 bg-night/40 p-3"
                        >
                          <div className="flex flex-col gap-1">
                            <p className="text-xs font-semibold text-foreground">
                              {t("profile.bindings.smsMfaTitle")}
                            </p>
                            <p className="break-words text-[11px] leading-relaxed text-honey">
                              {t("profile.bindings.smsMfaRetainCode")}
                            </p>
                            <p className="break-words text-[11px] leading-relaxed text-muted-foreground">
                              {t("profile.bindings.smsMfaHint")}
                            </p>
                          </div>
                          <div
                            data-stf-hongguo-mfa-qr
                            className="flex flex-col gap-2 rounded-lg border border-honey/25 bg-white/[0.03] p-2.5"
                          >
                            <p className="text-[11px] font-semibold text-foreground">
                              {t("profile.bindings.smsMfaQrTitle")}
                            </p>
                            <p className="break-words text-[11px] leading-relaxed text-muted-foreground">
                              {t("profile.bindings.smsMfaQrHint")}
                            </p>
                            {smsMfaQrImage && (
                              <img
                                data-stf-hongguo-mfa-qr-image
                                src={smsMfaQrImage}
                                alt={t("profile.bindings.smsMfaQrAlt")}
                                className="h-44 w-44 self-center rounded-xl border border-white/15 bg-qr-paper p-2"
                              />
                            )}
                            {smsMfaQrStarting && (
                              <div className="flex h-44 w-44 items-center justify-center self-center rounded-xl border border-white/10 bg-white/[0.04]">
                                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                              </div>
                            )}
                            <p
                              data-stf-hongguo-mfa-qr-status
                              role={smsMfaQrError ? "alert" : "status"}
                              className={cn(
                                "break-words text-[11px] leading-relaxed",
                                smsMfaQrError
                                  ? "rounded-lg border border-destructive/35 bg-destructive/10 px-2.5 py-2 font-medium text-danger-ink"
                                  : smsMfaQrPhase === "expired"
                                    ? "font-medium text-honey"
                                    : isHongguoSmsMfaQrPolling(smsMfaQrPhase)
                                      ? "font-medium text-primary"
                                      : "text-muted-foreground",
                              )}
                            >
                              {smsMfaQrMessage}
                            </p>
                            <div className="flex items-center gap-2">
                              <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                className="h-7 gap-1.5"
                                data-stf-hongguo-mfa-qr-refresh
                                disabled={smsMfaQrStarting}
                                aria-busy={smsMfaQrStarting}
                                onClick={() => void startSmsMfaQrFlow()}
                              >
                                {smsMfaQrStarting ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <RefreshCw className="h-3.5 w-3.5" />
                                )}
                                {smsMfaQrButtonLabel}
                              </Button>
                            </div>
                          </div>
                          <p className="text-center text-[10px] font-medium tracking-wide text-muted-foreground/80">
                            {t("profile.bindings.smsMfaOrSms")}
                          </p>
                          <p className="break-words text-xs leading-relaxed text-foreground">
                            {smsMfaGuidance}
                          </p>
                          {smsMfaMobileDisplay && (
                            <p className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                              <span>{t("profile.bindings.smsMfaMobile")}</span>
                              <span className="font-medium text-foreground">
                                {smsMfaMobileDisplay}
                              </span>
                            </p>
                          )}
                          {smsMfaDirections.length > 0 && (
                            <div className="flex flex-col gap-1.5">
                              <p className="break-words text-[11px] leading-relaxed text-muted-foreground">
                                {t("profile.bindings.smsMfaDirectionsHint")}
                              </p>
                              <ul className="flex flex-col gap-1.5">
                                {smsMfaDirections.map((direction, index) => (
                                  <li
                                    key={`${index}-${direction.recipient}`}
                                    data-stf-hongguo-mfa-direction
                                    className="rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-2 text-xs leading-relaxed text-foreground"
                                  >
                                    <span className="block break-all whitespace-pre-wrap">
                                      {t("profile.bindings.smsMfaDirection", {
                                        recipient: direction.recipient,
                                        text: direction.text,
                                      })}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                          {smsMfa.pending && (
                            <div
                              data-stf-hongguo-mfa-pending
                              role="status"
                              className="flex flex-col gap-1 rounded-lg border border-honey/30 bg-honey/10 px-2.5 py-2 text-[11px] leading-relaxed text-honey"
                            >
                              <p className="break-words font-medium">
                                {smsMfa.pendingMessage?.trim() ||
                                  t("profile.bindings.smsMfaPending")}
                              </p>
                              <p className="break-words">
                                {t("profile.bindings.smsMfaRetryHint")}
                              </p>
                            </div>
                          )}
                          <div className="flex items-center gap-2">
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              className="h-8"
                              data-stf-hongguo-mfa-submit
                              disabled={smsVerifying || smsSubmitting || smsSending}
                              onClick={() => void verifyHongguoSmsMfa()}
                            >
                              {smsVerifying && (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              )}
                              {smsVerifying
                                ? t("profile.bindings.smsMfaSubmitting")
                                : t("profile.bindings.smsMfaSubmit")}
                            </Button>
                          </div>
                        </div>
                      )}
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          className="h-8"
                          disabled={smsSubmitting || smsVerifying}
                          onClick={() => void submitHongguoSms()}
                        >
                          {smsSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                          {smsSubmitting
                            ? t("profile.bindings.smsLoggingIn")
                            : t("profile.bindings.smsLogin")}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-8"
                          onClick={closeHongguoSms}
                        >
                          {t("profile.bindings.smsCancel")}
                        </Button>
                      </div>
                    </div>
                  )}

                  {PLATFORMS.map(({ id, labelKey, descKey, badge, badgeClass }) => {
                    const binding = bindings.find((b) => b.platform === id);
                    const label = t(labelKey);
                    return (
                      <div
                        key={id}
                        data-stf-binding={id}
                        className="reveal reveal-lift flex flex-wrap items-center gap-3 rounded-xl border border-white/8 bg-white/[0.03] p-4 hover:border-primary/30"
                      >
                        {binding ? (
                          <UserAvatar
                            name={binding.displayName || label}
                            avatarUrl={binding.avatarUrl}
                            size="md"
                          />
                        ) : (
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/15 bg-white/[0.05] text-[10px] font-bold text-muted-foreground">
                            {label.slice(0, 1)}
                          </span>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-foreground">
                            <span className="truncate">
                              {binding?.displayName || label}
                            </span>
                            <span className={cn("binding-badge inline-flex h-4 items-center rounded border px-1 text-[9px] font-bold", badgeClass)}>
                              {badge}
                            </span>
                            <span
                              className={cn(
                                "rounded px-1.5 py-px text-[10px] font-semibold",
                                binding
                                  ? "border border-mint/30 bg-mint/10 text-mint"
                                  : "border border-white/10 bg-white/[0.04] text-muted-foreground",
                              )}
                            >
                              {t(binding ? "profile.bindings.bound" : "profile.bindings.unbound")}
                            </span>
                            {binding && (
                              <span
                                data-stf-binding-status={binding.status}
                                className={cn(
                                  "rounded px-1.5 py-px text-[10px] font-semibold",
                                  binding.status === "valid"
                                    ? "border border-mint/30 bg-mint/10 text-mint"
                                    : binding.status === "expired"
                                      ? "binding-expired-text border border-destructive/40 bg-destructive/10 text-danger-ink"
                                      : "border border-white/10 bg-white/[0.04] text-muted-foreground",
                                )}
                              >
                                {t(
                                  binding.status === "valid"
                                    ? "profile.bindings.valid"
                                    : binding.status === "expired"
                                      ? "profile.bindings.expired"
                                      : "profile.bindings.unknown",
                                )}
                              </span>
                            )}
                          </p>
                          <p
                            className={cn(
                              "mt-0.5 text-[11px]",
                              binding?.status === "expired"
                                ? "binding-expired-text text-danger-ink"
                                : "text-muted-foreground",
                            )}
                          >
                            {binding
                              ? binding.status === "expired"
                                ? t("profile.bindings.expiredHint")
                                : label
                              : t(descKey)}
                          </p>
                        </div>
                        {binding ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-8 shrink-0"
                            disabled={unbinding !== null}
                            onClick={() => void unbindPlatform(id)}
                          >
                            {unbinding === id && (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            )}
                            {t("profile.bindings.unbind")}
                          </Button>
                        ) : (
                          <div className="flex flex-wrap items-center gap-2">
                            {id === "hongguo" ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                className="h-8 shrink-0"
                                disabled={qrSession !== null}
                                onClick={openHongguoSms}
                              >
                                {t("profile.bindings.smsBind")}
                              </Button>
                            ) : (
                              <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                className="h-8 shrink-0"
                                disabled={qrStarting !== null || qrSession !== null || smsOpen}
                                onClick={() => {
                                  setSmsOpen(false);
                                  void startBindingQr(id);
                                }}
                              >
                                {qrStarting === id && (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                )}
                                {t("profile.bindings.bind")}
                              </Button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {bindError && (
                    <p
                      role="alert"
                      className="flex items-center gap-1.5 rounded-xl border border-destructive/35 bg-destructive/10 px-3.5 py-2.5 text-xs font-medium text-danger-ink"
                    >
                      <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                      {bindError}
                    </p>
                  )}
                </div>
              )}

              {tab === "basic" && profileError && (
                <p
                  role="alert"
                  className="flex shrink-0 items-center gap-1.5 rounded-xl border border-destructive/35 bg-destructive/10 px-3.5 py-2.5 text-xs font-medium text-danger-ink"
                >
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  {profileError}
                </p>
              )}
            </div>

              {/* Footer */}
              {tab === "basic" && (
                <div className="flex shrink-0 items-center justify-end gap-3 border-t border-white/8 px-6 py-4">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => closePage()}
                  >
                    {t("common.cancel")}
                  </Button>
                  <Button type="submit" disabled={submitDisabled}>
                    {busy ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Check className="h-4 w-4" />
                    )}
                    {t("profile.saveChanges")}
                  </Button>
                </div>
              )}
            </form>
          </section>
        </div>
      </main>
    </div>
  );
}
