import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  DoorOpen,
  Hash,
  LogOut,
  Star,
  UsersRound,
  type LucideIcon,
} from "lucide-react";

import { AnimeMascot } from "@/components/AnimeMascot";
import { AnimeSky } from "@/components/AnimeSky";
import { BrandLogo } from "@/components/BrandLogo";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { t, type MessageKey } from "@/i18n";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth";

function greetingKeys(): { zh: MessageKey; jp: MessageKey } {
  const h = new Date().getHours();
  if (h >= 5 && h < 12) return { zh: "home.greeting.morning", jp: "home.jp.morning" };
  if (h >= 12 && h < 18) return { zh: "home.greeting.afternoon", jp: "home.jp.afternoon" };
  return { zh: "home.greeting", jp: "home.jp.evening" };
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
  const greet = greetingKeys();

  return (
    <div className="anime-backdrop relative min-h-screen overflow-x-hidden">
      <AnimeSky />

      {/* Top navigation */}
      <header className="sticky top-0 z-30 border-b-[2.5px] border-ink bg-[#fff8f0]/90 backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5">
          <BrandLogo />
          <div className="flex items-center gap-2 sm:gap-3">
            <div className="flex items-center gap-2.5 rounded-2xl border-2 border-ink bg-white py-1 pl-1 pr-4 shadow-pop-sm">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl border-2 border-ink bg-gradient-to-br from-primary to-sakura text-sm font-black text-white">
                {initial}
              </span>
              <div className="hidden flex-col leading-none sm:flex">
                <span className="text-xs font-black text-ink">{user.displayName}</span>
                <span className="mt-0.5 text-[10px] font-bold text-muted-foreground">
                  @{user.username}
                </span>
              </div>
            </div>
            <Button
              variant="outline"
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

      <main className="relative z-10 mx-auto max-w-6xl px-5 pb-16 pt-8">
        {/* Greeting hero — manga key visual */}
        <section className="manga-panel relative overflow-hidden rounded-[2rem]">
          <div className="anime-sunset relative overflow-hidden p-7 text-white sm:p-9">
            <div aria-hidden className="speed-lines absolute inset-0 opacity-55" />
            <div aria-hidden className="halftone-soft absolute right-0 top-0 h-36 w-36 opacity-40" />
            <div
              aria-hidden
              className="absolute right-2 top-2 rounded-full border-[3px] border-ink/20 bg-[#fff2d2]/80 sm:right-10 sm:top-8"
              style={{ height: 190, width: 190 }}
            />

            <div className="relative flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
              <div className="max-w-lg">
                <span className="-ml-1 inline-block -rotate-2 rounded-xl border-2 border-ink bg-honey px-3 py-1 text-xs font-black text-ink shadow-pop-sm">
                  {t(greet.jp)} {t("brand.jp")}
                </span>
                <p className="mt-4 text-[11px] font-black tracking-[0.28em] text-white [text-shadow:1px_1px_0_#3b2328]">
                  {t("home.hero.kicker")}
                </p>
                <h1 className="title-pop mt-2 text-3xl font-black tracking-tight sm:text-4xl">
                  {t(greet.zh, { name: user.displayName })} ✦
                </h1>
                <p className="mt-3 text-sm font-bold text-white [text-shadow:1px_1px_0_rgba(59,35,40,0.5)] sm:text-base">
                  {t("home.tagline")}
                </p>
              </div>

              <div className="relative shrink-0 self-end sm:self-center">
                <div className="speech-bubble tail-right absolute -left-24 top-0 hidden w-36 rounded-2xl px-3 py-2 text-[11px] font-black leading-relaxed text-ink sm:block">
                  {t("home.mascot.say")}
                </div>
                <AnimeMascot className="animate-float-soft h-40 w-40 drop-shadow-[4px_4px_0_rgba(59,35,40,0.3)] sm:h-48 sm:w-48" />
                <Star
                  aria-hidden
                  className="animate-twinkle absolute -left-2 top-8 h-5 w-5 fill-honey text-ink"
                  strokeWidth={2}
                />
              </div>
            </div>
          </div>
        </section>

        {/* Feature placeholders for W2 */}
        <section className="mt-8 grid gap-6 md:grid-cols-3">
          <FeatureCard
            episode={1}
            icon={UsersRound}
            title={t("home.card.plaza.title")}
            desc={t("home.card.plaza.desc")}
            badge={t("home.card.plaza.badge")}
            chip="bg-honey"
            rotate="-rotate-[0.7deg]"
            badgeRotate="rotate-3"
          />
          <FeatureCard
            episode={2}
            icon={DoorOpen}
            title={t("home.card.my.title")}
            desc={t("home.card.my.desc")}
            badge={t("home.card.my.badge")}
            chip="bg-sakura"
            rotate="rotate-[0.5deg]"
            badgeRotate="-rotate-2"
          />

          <Card className="relative flex rotate-[0.8deg] flex-col gap-3 overflow-hidden p-6 transition-all duration-200 hover:-translate-y-1.5 hover:rotate-0 hover:shadow-pop-lg">
            <div
              aria-hidden
              className="halftone pointer-events-none absolute -right-6 -top-6 h-24 w-24 rounded-full opacity-30"
            />
            <span
              aria-hidden
              className="pointer-events-none absolute -bottom-5 right-2 text-7xl font-black leading-none text-ink/5"
            >
              3
            </span>
            <div className="relative flex items-start justify-between">
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl border-2 border-ink bg-primary text-white shadow-pop-sm">
                <Hash className="h-5 w-5" strokeWidth={2.5} />
              </span>
              <span className="-rotate-2 rounded-lg border-2 border-ink bg-honey px-2 py-0.5 text-[10px] font-black text-ink shadow-pop-sm">
                {t("home.card.plaza.badge")}
              </span>
            </div>
            <div className="relative">
              <span className="text-[10px] font-black tracking-[0.2em] text-primary">
                {t("home.card.episode", { num: 3 })}
              </span>
              <h3 className="mt-0.5 text-lg font-black">{t("home.card.join.title")}</h3>
              <p className="mt-1.5 text-sm font-semibold leading-relaxed text-muted-foreground">
                {t("home.card.join.desc")}
              </p>
            </div>
            <div className="relative mt-auto flex gap-2 pt-1">
              <Input
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                placeholder={t("home.card.join.placeholder")}
                maxLength={8}
                className="font-black uppercase tracking-widest"
                disabled
              />
              <Button disabled className="shrink-0">
                {t("home.card.join.button")}
              </Button>
            </div>
          </Card>
        </section>

        <footer className="mt-12 flex flex-wrap items-center justify-between gap-3 text-xs font-bold text-muted-foreground">
          <span className="inline-flex items-center gap-2 rounded-full border-2 border-ink bg-card px-3 py-1 text-ink shadow-pop-sm">
            <span className="h-2 w-2 rounded-full bg-mint" />
            {t("home.footer.status")}
          </span>
          <span>ShareTheFun · Apache-2.0</span>
        </footer>
      </main>
    </div>
  );
}

interface FeatureCardProps {
  episode: number;
  icon: LucideIcon;
  title: string;
  desc: string;
  badge: string;
  chip: string;
  rotate: string;
  badgeRotate: string;
}

function FeatureCard({
  episode,
  icon: Icon,
  title,
  desc,
  badge,
  chip,
  rotate,
  badgeRotate,
}: FeatureCardProps) {
  return (
    <Card
      className={cn(
        "relative flex flex-col gap-3 overflow-hidden p-6 transition-all duration-200 hover:-translate-y-1.5 hover:rotate-0 hover:shadow-pop-lg",
        rotate,
      )}
    >
      <div
        aria-hidden
        className="halftone pointer-events-none absolute -right-6 -top-6 h-24 w-24 rounded-full opacity-30"
      />
      <span
        aria-hidden
        className="pointer-events-none absolute -bottom-5 right-2 text-7xl font-black leading-none text-ink/5"
      >
        {episode}
      </span>
      <div className="relative flex items-start justify-between">
        <span
          className={cn(
            "flex h-11 w-11 items-center justify-center rounded-2xl border-2 border-ink text-ink shadow-pop-sm",
            chip,
          )}
        >
          <Icon className="h-5 w-5" strokeWidth={2.5} />
        </span>
        <span
          className={cn(
            "rounded-lg border-2 border-ink bg-honey px-2 py-0.5 text-[10px] font-black text-ink shadow-pop-sm",
            badgeRotate,
          )}
        >
          {badge}
        </span>
      </div>
      <div className="relative">
        <span className="text-[10px] font-black tracking-[0.2em] text-primary">
          {t("home.card.episode", { num: episode })}
        </span>
        <h3 className="mt-0.5 text-lg font-black">{title}</h3>
        <p className="mt-1.5 text-sm font-semibold leading-relaxed text-muted-foreground">
          {desc}
        </p>
      </div>
      <div className="relative mt-auto flex items-center gap-1.5 pt-1 text-[11px] font-black text-primary">
        <Star className="h-3.5 w-3.5 fill-honey text-ink" strokeWidth={2} />
        {t("home.card.soon.jp")}
      </div>
    </Card>
  );
}
