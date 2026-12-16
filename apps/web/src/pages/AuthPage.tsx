import { useState, type FormEvent, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  Eye,
  EyeOff,
  Gamepad2,
  Loader2,
  Lock,
  Mail,
  MessageCircleHeart,
  MonitorPlay,
  Music2,
  Sparkles,
  Star,
  User as UserIcon,
  type LucideIcon,
} from "lucide-react";

import { AnimeMascot } from "@/components/AnimeMascot";
import { AnimeSky } from "@/components/AnimeSky";
import { BrandLogo } from "@/components/BrandLogo";
import { SakuraPetals } from "@/components/SakuraPetals";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { t, type MessageKey } from "@/i18n";
import { api, ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth";

type Mode = "login" | "register";

const FEATURES: {
  icon: LucideIcon;
  title: MessageKey;
  desc: MessageKey;
  chip: string;
  rotate: string;
}[] = [
  { icon: MonitorPlay, title: "feature.watch", desc: "feature.watch.desc", chip: "bg-honey", rotate: "-rotate-1" },
  { icon: Music2, title: "feature.listen", desc: "feature.listen.desc", chip: "bg-sakura", rotate: "rotate-1" },
  { icon: Gamepad2, title: "feature.play", desc: "feature.play.desc", chip: "bg-sky", rotate: "rotate-1" },
  { icon: MessageCircleHeart, title: "feature.chat", desc: "feature.chat.desc", chip: "bg-mint", rotate: "-rotate-1" },
];

export default function AuthPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const setUser = useAuthStore((s) => s.setUser);

  const [mode, setMode] = useState<Mode>("login");
  const [identifier, setIdentifier] = useState("");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: async () => {
      if (mode === "login") {
        return api.login({ identifier: identifier.trim(), password });
      }
      return api.register({
        username: username.trim(),
        email: email.trim() ? email.trim() : null,
        password,
      });
    },
    onSuccess: (data) => {
      setUser(data.user);
      queryClient.setQueryData(["session"], data.user);
      navigate("/", { replace: true });
    },
    onError: (err) => {
      setFormError(err instanceof ApiError ? err.message : t("auth.error.generic"));
    },
  });

  function switchMode(next: Mode) {
    if (next === mode) return;
    setMode(next);
    setFormError(null);
    setPassword("");
    setConfirm("");
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (mode === "register" && password !== confirm) {
      setFormError(t("auth.error.mismatch"));
      return;
    }
    mutation.mutate();
  }

  const submitting = mutation.isPending;
  const jpTag = mode === "login" ? "auth.jp.login" : "auth.jp.register";

  return (
    <div className="anime-backdrop relative flex min-h-screen items-center justify-center overflow-hidden px-4 py-10">
      <AnimeSky />
      <SakuraPetals />

      <main className="manga-panel relative z-10 grid w-full max-w-6xl overflow-hidden rounded-[2.2rem] lg:grid-cols-[1.06fr_0.94fr]">
        {/* Key visual panel */}
        <section className="anime-sunset relative hidden flex-col justify-between overflow-hidden p-8 lg:flex">
          <div aria-hidden className="speed-lines absolute inset-0 opacity-60" />
          <div aria-hidden className="halftone-soft absolute right-0 top-0 h-36 w-36 opacity-50" />
          <div
            aria-hidden
            className="absolute right-8 top-24 rounded-full border-[3px] border-ink/25 bg-[#fff2d2]/85"
            style={{ height: 216, width: 216 }}
          />
          <div
            aria-hidden
            className="writing-vertical absolute left-4 top-1/2 -translate-y-1/2 text-[11px] font-black tracking-[0.4em] text-white/90"
            style={{ textShadow: "1px 1px 0 #3b2328" }}
          >
            {t("auth.visual.caption")}
          </div>

          <div className="relative flex items-center justify-between pl-5">
            <BrandLogo tone="light" />
            <span className="-rotate-6 rounded-xl border-2 border-ink bg-honey px-2.5 py-1 text-xs font-black tracking-wide text-ink shadow-pop-sm">
              {t("auth.sticker.new")}
            </span>
          </div>

          <div className="relative mt-3 pl-9">
            <div className="flex justify-end pr-4">
              <div className="relative">
                <AnimeMascot className="animate-float-soft h-44 w-44 drop-shadow-[4px_4px_0_rgba(59,35,40,0.3)]" />
                <div className="speech-bubble tail-right animate-bubble-pop absolute -left-36 -top-1 w-32 rounded-2xl px-3 py-2 text-[11px] font-black leading-relaxed text-ink">
                  {t("auth.mascot.bubble")}
                </div>
                <Star
                  aria-hidden
                  className="animate-twinkle absolute -left-3 top-0 h-6 w-6 fill-honey text-ink"
                  strokeWidth={2}
                />
                <Sparkles
                  aria-hidden
                  className="animate-twinkle absolute -right-2 top-10 h-5 w-5 text-white [animation-delay:1.1s]"
                />
              </div>
            </div>

            <p className="mt-4 text-[11px] font-black tracking-[0.28em] text-white [text-shadow:1px_1px_0_#3b2328]">
              {t("auth.visual.kicker")}
            </p>
            <h1 className="title-pop mt-1.5 text-3xl font-black leading-snug xl:text-[2.15rem]">
              {t("auth.visual.title1")}
              <br />
              {t("auth.visual.title2")}
            </h1>
            <p className="mt-3 max-w-sm text-[13px] font-bold leading-relaxed text-white [text-shadow:1px_1px_0_rgba(59,35,40,0.5)]">
              {t("brand.tagline")}
            </p>

            <div className="mt-5 grid grid-cols-2 gap-2.5">
              {FEATURES.map(({ icon: Icon, title, desc, chip, rotate }) => (
                <div
                  key={title}
                  className={cn(
                    "rounded-2xl border-2 border-ink bg-card/95 p-2.5 text-ink shadow-pop-sm transition-transform duration-200 hover:-translate-y-1 hover:rotate-0",
                    rotate,
                  )}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={cn(
                        "flex h-7 w-7 items-center justify-center rounded-lg border-2 border-ink",
                        chip,
                      )}
                    >
                      <Icon className="h-3.5 w-3.5" strokeWidth={2.6} />
                    </span>
                    <span className="text-[13px] font-black">{t(title)}</span>
                  </div>
                  <p className="mt-1.5 text-[10px] font-semibold leading-relaxed text-muted-foreground">
                    {t(desc)}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Form panel */}
        <section className="relative flex flex-col justify-center bg-[#fffdf8] p-7 sm:p-9">
          <div aria-hidden className="halftone pointer-events-none absolute right-0 top-0 h-28 w-24 opacity-35" />

          <div className="relative">
            <BrandLogo className="mb-6 lg:hidden" />

            <div className="flex items-center gap-2">
              <span
                className={cn(
                  "-rotate-2 rounded-lg border-2 border-ink px-2.5 py-1 text-[11px] font-black text-ink shadow-pop-sm",
                  mode === "login" ? "bg-honey" : "bg-sakura",
                )}
              >
                {t(jpTag)}
              </span>
              <Sparkles className="h-4 w-4 text-primary" />
            </div>

            <h2 className="mt-3 text-3xl font-black tracking-tight text-ink">
              {t(mode === "login" ? "auth.login.title" : "auth.register.title")}
            </h2>
            <p className="mt-1.5 text-sm font-semibold text-muted-foreground">
              {t(mode === "login" ? "auth.login.subtitle" : "auth.register.subtitle")}
            </p>

            <div
              role="tablist"
              aria-label="登录或注册"
              className="mt-5 flex rounded-2xl border-2 border-ink bg-secondary p-1 shadow-pop-sm"
            >
              {(["login", "register"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  role="tab"
                  aria-selected={mode === m}
                  onClick={() => switchMode(m)}
                  className={cn(
                    "flex h-10 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl border-2 text-sm font-black transition-all duration-150",
                    mode === m
                      ? "border-ink bg-card text-primary shadow-pop-sm"
                      : "border-transparent text-secondary-foreground/70 hover:text-ink",
                  )}
                >
                  {t(m === "login" ? "auth.tab.login" : "auth.tab.register")}
                  <span className="text-[10px] font-bold opacity-55">
                    {t(m === "login" ? "auth.tab.login.jp" : "auth.tab.register.jp")}
                  </span>
                </button>
              ))}
            </div>

            <form onSubmit={handleSubmit} className="mt-5 flex flex-col gap-3.5" noValidate>
              {mode === "login" ? (
                <Field
                  id="identifier"
                  label={t("auth.field.identifier")}
                  icon={<UserIcon className="h-4 w-4" />}
                >
                  <Input
                    id="identifier"
                    name="identifier"
                    autoComplete="username"
                    placeholder={t("auth.field.identifier.placeholder")}
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    className="pl-11"
                    required
                  />
                </Field>
              ) : (
                <>
                  <Field
                    id="username"
                    label={t("auth.field.username")}
                    icon={<UserIcon className="h-4 w-4" />}
                  >
                    <Input
                      id="username"
                      name="username"
                      autoComplete="username"
                      placeholder={t("auth.field.username.placeholder")}
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      className="pl-11"
                      maxLength={24}
                      required
                    />
                  </Field>
                  <Field
                    id="email"
                    label={t("auth.field.email")}
                    icon={<Mail className="h-4 w-4" />}
                  >
                    <Input
                      id="email"
                      name="email"
                      type="email"
                      autoComplete="email"
                      placeholder={t("auth.field.email.placeholder")}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="pl-11"
                    />
                  </Field>
                </>
              )}

              <Field
                id="password"
                label={t("auth.field.password")}
                icon={<Lock className="h-4 w-4" />}
              >
                <Input
                  id="password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete={mode === "login" ? "current-password" : "new-password"}
                  placeholder={t("auth.field.password.placeholder")}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="pl-11 pr-11"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "隐藏密码" : "显示密码"}
                  className="absolute right-4 top-1/2 -translate-y-1/2 cursor-pointer text-muted-foreground transition-colors hover:text-primary"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </Field>

              {mode === "register" && (
                <Field
                  id="confirm"
                  label={t("auth.field.confirm")}
                  icon={<Lock className="h-4 w-4" />}
                >
                  <Input
                    id="confirm"
                    name="confirm"
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    placeholder={t("auth.field.confirm.placeholder")}
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                    className="pl-11"
                    required
                  />
                </Field>
              )}

              {formError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-2xl border-2 border-ink bg-[#ffe4e2] px-4 py-3 text-sm font-bold text-destructive shadow-pop-sm"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              <Button type="submit" size="lg" disabled={submitting} className="mt-1 w-full text-base">
                {submitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t(mode === "login" ? "auth.login.submitting" : "auth.register.submitting")}
                  </>
                ) : mode === "login" ? (
                  t("auth.login.submit")
                ) : (
                  t("auth.register.submit")
                )}
              </Button>
            </form>

            <p className="mt-6 text-center text-sm font-semibold text-muted-foreground">
              {t(mode === "login" ? "auth.switch.toRegister" : "auth.switch.toLogin")}{" "}
              <button
                type="button"
                onClick={() => switchMode(mode === "login" ? "register" : "login")}
                className="cursor-pointer font-black text-primary underline-offset-4 hover:underline"
              >
                {t(mode === "login" ? "auth.switch.registerAction" : "auth.switch.loginAction")}
              </button>
            </p>
          </div>
        </section>
      </main>
    </div>
  );
}

interface FieldProps {
  id: string;
  label: string;
  icon: ReactNode;
  children: ReactNode;
}

function Field({ id, label, icon, children }: FieldProps) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>
        <span className="text-primary">✦</span>
        {label}
      </Label>
      <div className="relative">
        <span className="pointer-events-none absolute left-4 top-1/2 z-10 -translate-y-1/2 text-primary">
          {icon}
        </span>
        {children}
      </div>
    </div>
  );
}
