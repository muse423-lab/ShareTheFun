import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  DoorOpen,
  Gamepad2,
  Hash,
  LogOut,
  MonitorPlay,
  Music2,
  Sparkles,
  UsersRound,
  type LucideIcon,
} from "lucide-react";

import { BrandLogo } from "@/components/BrandLogo";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import { api } from "@/lib/api";
import { useAuthStore } from "@/stores/auth";

function greetingKey(): "home.greeting.morning" | "home.greeting.afternoon" | "home.greeting" {
  const h = new Date().getHours();
  if (h >= 5 && h < 12) return "home.greeting.morning";
  if (h >= 12 && h < 18) return "home.greeting.afternoon";
  return "home.greeting";
}

export default function HomePage() {
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const queryClient = useQueryClient();
  const [code, setCode] = useState("");

  const logout = useMutation({
    mutationFn: api.logout,
    onSuccess: () => {
      setUser(null);
      queryClient.setQueryData(["session"], null);
    },
  });

  if (!user) return null;

  const initial = (user.displayName || user.username).slice(0, 1).toUpperCase();

  return (
    <div className="warm-backdrop relative min-h-screen overflow-x-hidden">
      <div className="pointer-events-none absolute -left-28 top-24 h-80 w-80 rounded-full bg-honey/25 blur-3xl" />
      <div className="pointer-events-none absolute -right-24 top-64 h-96 w-96 rounded-full bg-sakura/30 blur-3xl" />

      {/* Top navigation */}
      <header className="sticky top-0 z-30 border-b border-white/60 bg-background/75 backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5">
          <BrandLogo />
          <div className="flex items-center gap-2 sm:gap-3">
            <div className="flex items-center gap-2.5 rounded-full border border-border/80 bg-white/70 py-1 pl-1 pr-4 shadow-sm">
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-primary to-sakura text-sm font-black text-white">
                {initial}
              </span>
              <div className="hidden flex-col leading-none sm:flex">
                <span className="text-xs font-extrabold">{user.displayName}</span>
                <span className="mt-0.5 text-[10px] text-muted-foreground">@{user.username}</span>
              </div>
            </div>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => logout.mutate()}
              disabled={logout.isPending}
              title={t("home.nav.logout")}
              aria-label={t("home.nav.logout")}
            >
              <LogOut className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </header>

      <main className="relative z-10 mx-auto max-w-6xl px-5 pb-16 pt-10">
        {/* Greeting hero */}
        <section className="relative overflow-hidden rounded-4xl border border-white/70 bg-gradient-to-br from-[#fff2e4] via-[#ffe8d6] to-[#ffd9d0] p-8 shadow-soft sm:p-10">
          <div
            aria-hidden
            className="dot-grid pointer-events-none absolute inset-0 opacity-50"
          />
          <div
            aria-hidden
            className="animate-float-soft pointer-events-none absolute -right-8 -top-10 h-48 w-48 rounded-full bg-honey/40 blur-2xl"
          />
          <div className="relative flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="mb-3 inline-flex items-center gap-1.5 rounded-full bg-white/70 px-3 py-1 text-[11px] font-extrabold text-primary shadow-sm">
                <Sparkles className="h-3.5 w-3.5" />
                ShareTheFun
              </div>
              <h1 className="text-3xl font-black tracking-tight sm:text-4xl">
                {t(greetingKey(), { name: user.displayName })} ✦
              </h1>
              <p className="mt-2 text-sm text-secondary-foreground/80 sm:text-base">
                {t("home.tagline")}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-3">
              <MascotBubble icon={MonitorPlay} />
              <MascotBubble icon={Music2} delay="0.8s" />
              <MascotBubble icon={Gamepad2} delay="1.6s" />
            </div>
          </div>
        </section>

        {/* Feature placeholders for W2 */}
        <section className="mt-8 grid gap-5 md:grid-cols-3">
          <FeatureCard
            icon={UsersRound}
            title={t("home.card.plaza.title")}
            desc={t("home.card.plaza.desc")}
            badge={t("home.card.plaza.badge")}
          />
          <FeatureCard
            icon={DoorOpen}
            title={t("home.card.my.title")}
            desc={t("home.card.my.desc")}
            badge={t("home.card.my.badge")}
          />

          <Card className="flex flex-col gap-4 p-6">
            <div className="flex items-center gap-3">
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-primary to-[#ff9a7b] text-white shadow-soft">
                <Hash className="h-5 w-5" strokeWidth={2.4} />
              </span>
              <div>
                <h3 className="text-base font-extrabold">{t("home.card.join.title")}</h3>
              </div>
            </div>
            <p className="text-sm leading-relaxed text-muted-foreground">
              {t("home.card.join.desc")}
            </p>
            <div className="mt-auto flex gap-2">
              <Input
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                placeholder={t("home.card.join.placeholder")}
                maxLength={8}
                className="uppercase tracking-widest"
                disabled
              />
              <Button disabled size="default" className="shrink-0">
                {t("home.card.join.button")}
              </Button>
            </div>
          </Card>
        </section>

        <footer className="mt-12 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>{t("home.footer.status")}</span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-mint" />
            ShareTheFun · Apache-2.0
          </span>
        </footer>
      </main>
    </div>
  );
}

function FeatureCard({
  icon: Icon,
  title,
  desc,
  badge,
}: {
  icon: LucideIcon;
  title: string;
  desc: string;
  badge: string;
}) {
  return (
    <Card className="relative flex flex-col gap-3 overflow-hidden p-6 opacity-90">
      <div className="flex items-start justify-between">
        <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-secondary text-primary shadow-sm">
          <Icon className="h-5 w-5" strokeWidth={2.4} />
        </span>
        <span className="rounded-full bg-honey/25 px-2.5 py-1 text-[10px] font-extrabold text-[#9a6a00]">
          {badge}
        </span>
      </div>
      <div>
        <h3 className="text-base font-extrabold">{title}</h3>
        <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{desc}</p>
      </div>
    </Card>
  );
}

function MascotBubble({ icon: Icon, delay = "0s" }: { icon: LucideIcon; delay?: string }) {
  return (
    <span
      className="animate-float-soft flex h-12 w-12 items-center justify-center rounded-2xl border border-white/80 bg-white/75 text-primary shadow-soft backdrop-blur-sm"
      style={{ animationDelay: delay }}
    >
      <Icon className="h-5 w-5" strokeWidth={2.4} />
    </span>
  );
}
