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
  User as UserIcon,
  type LucideIcon,
} from "lucide-react";

import { BrandLogo } from "@/components/BrandLogo";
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
    <div className="relative grid min-h-screen bg-night lg:grid-cols-[1.05fr_0.95fr]">
      {/* Brand panel */}
      <section className="cinema-aurora relative hidden flex-col justify-between overflow-hidden p-10 lg:flex xl:p-14">
        <div
          aria-hidden
          className="pointer-events-none absolute -left-24 top-1/3 h-80 w-80 rounded-full bg-primary/25 blur-3xl"
        />
        <div
          aria-hidden
          className="pointer-events-none absolute -right-20 bottom-10 h-96 w-96 rounded-full bg-sakura/15 blur-3xl"
        />
        <div
          aria-hidden
          className="cover-dots pointer-events-none absolute inset-0 opacity-[0.07]"
        />

        <BrandLogo className="relative" />

        <div className="relative max-w-xl">
          <p className="text-xs font-semibold tracking-[0.35em] text-primary/90">
            みんなで いっしょに
          </p>
          <h1 className="mt-4 text-4xl font-extrabold leading-[1.18] tracking-tight text-white xl:text-[3.1rem]">
            把无聊的晚上，
            <br />
            变成大家的<span className="text-primary">派对</span>。
          </h1>
          <p className="mt-4 max-w-md text-sm leading-relaxed text-white/65">
            {t("brand.tagline")}
          </p>

          <div className="mt-9 grid grid-cols-2 gap-3">
            {FEATURES.map(({ icon: Icon, title, desc }) => (
              <div
                key={title}
                className="rounded-2xl border border-white/8 bg-white/[0.04] p-4 backdrop-blur-sm"
              >
                <div className="flex items-center gap-2.5">
                  <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/15 text-primary">
                    <Icon className="h-4 w-4" strokeWidth={2.2} />
                  </span>
                  <span className="text-sm font-bold text-white">{t(title)}</span>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-white/55">{t(desc)}</p>
              </div>
            ))}
          </div>
        </div>

        <p className="relative text-xs text-white/40">
          ShareTheFun · 自部署的多人实时共享房间
        </p>
      </section>

      {/* Form panel */}
      <section className="relative flex items-center justify-center px-5 py-10 sm:px-10">
        <div className="animate-fade-up w-full max-w-[400px]">
          <BrandLogo className="mb-8 lg:hidden" />

          <p className="text-xs font-semibold tracking-[0.25em] text-primary/90">
            {t(mode === "login" ? "auth.jp.login" : "auth.jp.register")}
          </p>
          <h2 className="mt-2 text-[28px] font-extrabold tracking-tight text-foreground">
            {t(mode === "login" ? "auth.login.title" : "auth.register.title")}
          </h2>
          <p className="mt-1.5 text-sm text-muted-foreground">
            {t(mode === "login" ? "auth.login.subtitle" : "auth.register.subtitle")}
          </p>

          <div
            role="tablist"
            aria-label="登录或注册"
            className="mt-6 grid grid-cols-2 rounded-xl border border-white/8 bg-white/[0.03] p-1"
          >
            {(["login", "register"] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                onClick={() => switchMode(m)}
                className={cn(
                  "flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg text-sm font-semibold transition-all duration-150",
                  mode === m
                    ? "bg-elevated text-foreground shadow-card"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t(m === "login" ? "auth.tab.login" : "auth.tab.register")}
                <span className="text-[10px] font-medium opacity-50">
                  {t(m === "login" ? "auth.tab.login.jp" : "auth.tab.register.jp")}
                </span>
              </button>
            ))}
          </div>

          <form onSubmit={handleSubmit} className="mt-5 flex flex-col gap-4" noValidate>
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
                  className="pl-10"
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
                    className="pl-10"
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
                    className="pl-10"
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
                className="pl-10 pr-10"
                required
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "隐藏密码" : "显示密码"}
                className="absolute right-3.5 top-1/2 -translate-y-1/2 cursor-pointer text-muted-foreground transition-colors hover:text-foreground"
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
                  className="pl-10"
                  required
                />
              </Field>
            )}

            {formError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-destructive/35 bg-destructive/10 px-3.5 py-2.5 text-sm font-medium text-[#ffb4b4]"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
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
              className="cursor-pointer font-semibold text-primary hover:text-primary-hover hover:underline"
            >
              {t(mode === "login" ? "auth.switch.registerAction" : "auth.switch.loginAction")}
            </button>
          </p>
        </div>
      </section>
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
        <span className="pointer-events-none absolute left-3.5 top-1/2 z-10 -translate-y-1/2 text-muted-foreground">
          {icon}
        </span>
        {children}
      </div>
    </div>
  );
}
