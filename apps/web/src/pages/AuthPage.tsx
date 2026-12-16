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
  User as UserIcon,
  type LucideIcon,
} from "lucide-react";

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

const FEATURES: { icon: LucideIcon; title: MessageKey; desc: MessageKey }[] = [
  { icon: MonitorPlay, title: "feature.watch", desc: "feature.watch.desc" },
  { icon: Music2, title: "feature.listen", desc: "feature.listen.desc" },
  { icon: Gamepad2, title: "feature.play", desc: "feature.play.desc" },
  { icon: MessageCircleHeart, title: "feature.chat", desc: "feature.chat.desc" },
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

  return (
    <div className="warm-backdrop relative flex min-h-screen items-center justify-center overflow-hidden px-4 py-10">
      <SakuraPetals />
      <div className="pointer-events-none absolute -left-24 top-10 h-80 w-80 rounded-full bg-honey/30 blur-3xl" />
      <div className="pointer-events-none absolute -right-20 bottom-0 h-96 w-96 rounded-full bg-sakura/35 blur-3xl" />

      <main className="relative z-10 grid w-full max-w-5xl overflow-hidden rounded-4xl border border-white/70 bg-card/85 shadow-warm backdrop-blur-xl lg:grid-cols-[1.04fr_0.96fr]">
        {/* Brand & feature panel */}
        <section className="relative hidden flex-col justify-between overflow-hidden bg-gradient-to-br from-primary via-[#ff8b68] to-[#ffb88f] p-10 text-white lg:flex">
          <div
            aria-hidden
            className="pointer-events-none absolute -right-16 -top-16 h-56 w-56 rounded-full bg-white/15 blur-2xl"
          />
          <div
            aria-hidden
            className="dot-grid pointer-events-none absolute inset-0 opacity-25"
          />
          <Sparkles
            aria-hidden
            className="animate-twinkle absolute right-10 top-10 h-6 w-6 text-honey"
          />
          <Sparkles
            aria-hidden
            className="animate-twinkle absolute right-24 top-24 h-3.5 w-3.5 text-white/80 [animation-delay:1.2s]"
          />

          <BrandLogo tone="light" className="relative" />

          <div className="relative mt-10">
            <h1 className="max-w-sm text-3xl font-black leading-snug tracking-tight xl:text-4xl">
              把无聊的晚上，
              <br />
              变成大家的派对 ✦
            </h1>
            <p className="mt-4 max-w-sm text-sm leading-relaxed text-white/90">
              {t("brand.tagline")}
            </p>

            <div className="mt-8 grid grid-cols-2 gap-3">
              {FEATURES.map(({ icon: Icon, title, desc }) => (
                <div
                  key={title}
                  className="rounded-2xl border border-white/25 bg-white/15 p-3.5 backdrop-blur-sm"
                >
                  <div className="flex items-center gap-2">
                    <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-white/25">
                      <Icon className="h-4 w-4" strokeWidth={2.4} />
                    </span>
                    <span className="text-sm font-extrabold">{t(title)}</span>
                  </div>
                  <p className="mt-2 text-[11px] leading-relaxed text-white/80">{t(desc)}</p>
                </div>
              ))}
            </div>
          </div>

          <div className="relative mt-10 flex items-center gap-4 rounded-3xl border border-white/25 bg-white/15 p-4 backdrop-blur-sm">
            <img
              src="/favicon.svg"
              alt=""
              className="animate-float-soft h-14 w-14 rounded-2xl shadow-soft"
            />
            <div>
              <p className="text-sm font-extrabold">今晚一起看什么呀？♡</p>
              <p className="mt-1 text-[11px] text-white/80">
                房间码发给朋友，一秒集合
              </p>
            </div>
          </div>
        </section>

        {/* Form panel */}
        <section className="flex flex-col justify-center p-7 sm:p-10">
          <BrandLogo className="mb-7 lg:hidden" />

          <div
            role="tablist"
            aria-label="登录或注册"
            className="flex rounded-full bg-secondary/80 p-1"
          >
            {(["login", "register"] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                onClick={() => switchMode(m)}
                className={cn(
                  "h-9 flex-1 cursor-pointer rounded-full text-sm font-extrabold transition-all duration-200",
                  mode === m
                    ? "bg-white text-primary shadow-soft"
                    : "text-secondary-foreground/70 hover:text-secondary-foreground",
                )}
              >
                {t(m === "login" ? "auth.tab.login" : "auth.tab.register")}
              </button>
            ))}
          </div>

          <div className="mt-7">
            <h2 className="text-2xl font-black tracking-tight">
              {t(mode === "login" ? "auth.login.title" : "auth.register.title")}
            </h2>
            <p className="mt-1.5 text-sm text-muted-foreground">
              {t(mode === "login" ? "auth.login.subtitle" : "auth.register.subtitle")}
            </p>
          </div>

          <form onSubmit={handleSubmit} className="mt-6 flex flex-col gap-4" noValidate>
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
                className="flex items-start gap-2 rounded-2xl border border-destructive/25 bg-destructive/8 px-4 py-3 text-sm font-semibold text-destructive"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{formError}</span>
              </div>
            )}

            <Button type="submit" size="lg" disabled={submitting} className="mt-1 w-full">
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

          <p className="mt-6 text-center text-sm text-muted-foreground">
            {t(mode === "login" ? "auth.switch.toRegister" : "auth.switch.toLogin")}{" "}
            <button
              type="button"
              onClick={() => switchMode(mode === "login" ? "register" : "login")}
              className="cursor-pointer font-extrabold text-primary hover:underline"
            >
              {t(mode === "login" ? "auth.switch.registerAction" : "auth.switch.loginAction")}
            </button>
          </p>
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
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <span className="pointer-events-none absolute left-4 top-1/2 z-10 -translate-y-1/2 text-muted-foreground">
          {icon}
        </span>
        {children}
      </div>
    </div>
  );
}
