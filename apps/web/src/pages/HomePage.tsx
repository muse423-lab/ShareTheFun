import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Hash, LogOut, Plus, RefreshCw, Search, Star, X } from "lucide-react";

import { AnimeMascot } from "@/components/AnimeMascot";
import { AnimeSky } from "@/components/AnimeSky";
import { BrandLogo } from "@/components/BrandLogo";
import { CreateRoomDialog } from "@/components/CreateRoomDialog";
import { useToast } from "@/components/ui/toast";
import { RoomCard } from "@/components/RoomCard";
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

const ROOM_CODE_RE = /^[A-Z0-9]{6}$/;

export default function HomePage() {
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [tab, setTab] = useState<"plaza" | "mine">("plaza");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [joinCode, setJoinCode] = useState("");
  const [joinError, setJoinError] = useState<string | null>(null);
  const [searchInput, setSearchInput] = useState("");
  const [searchQuery, setSearchQuery] = useState("");

  useEffect(() => {
    const timer = window.setTimeout(() => setSearchQuery(searchInput.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const logout = useMutation({
    mutationFn: api.logout,
    onSuccess: () => {
      setUser(null);
      queryClient.setQueryData(["session"], null);
      queryClient.removeQueries({ queryKey: ["rooms"] });
      toast(t("home.logout.done"), "success");
    },
  });

  const plazaQuery = useQuery({
    queryKey: ["rooms", "public", searchQuery],
    queryFn: () => api.rooms.listPublic({ limit: 30, q: searchQuery || undefined }),
    refetchInterval: 15_000,
  });
  const mineQuery = useQuery({
    queryKey: ["rooms", "mine"],
    queryFn: () => api.rooms.listMine({ limit: 30 }),
    refetchInterval: 15_000,
  });

  if (!user) return null;

  const initial = (user.displayName || user.username).slice(0, 1).toUpperCase();
  const greet = greetingKeys();
  const activeQuery = tab === "plaza" ? plazaQuery : mineQuery;
  const rooms = activeQuery.data?.items ?? [];

  function handleJoin(e: FormEvent) {
    e.preventDefault();
    const code = joinCode.trim().toUpperCase();
    if (!ROOM_CODE_RE.test(code)) {
      setJoinError(t("home.join.invalid"));
      return;
    }
    setJoinError(null);
    navigate(`/rooms/${code}`);
  }

  function handleCreated(code: string) {
    setDialogOpen(false);
    void queryClient.invalidateQueries({ queryKey: ["rooms"] });
    navigate(`/rooms/${code}`);
  }

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: ["rooms"] });
  }

  return (
    <div className="anime-backdrop relative min-h-screen overflow-x-hidden">
      <AnimeSky />

      {/* Top navigation */}
      <header className="sticky top-0 z-30 border-b-[2.5px] border-ink bg-[#fff8f0]/90 backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-[1600px] items-center justify-between px-5 sm:px-8">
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

      <main className="relative z-10 mx-auto max-w-[1600px] px-5 pb-16 pt-8 sm:px-8">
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

        {/* Join by code + create room */}
        <section className="mt-6 flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
          <form onSubmit={handleJoin} className="flex w-full max-w-md items-start gap-2">
            <div className="flex-1">
              <div className="relative">
                <Hash className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-primary" />
                <Input
                  value={joinCode}
                  onChange={(e) => {
                    setJoinCode(e.target.value.toUpperCase());
                    setJoinError(null);
                  }}
                  placeholder={t("home.card.join.placeholder")}
                  maxLength={8}
                  aria-label={t("home.card.join.title")}
                  className="pl-10 font-black uppercase tracking-widest"
                />
              </div>
              {joinError && (
                <p className="mt-1 text-[11px] font-bold text-destructive">{joinError}</p>
              )}
            </div>
            <Button type="submit" variant="secondary" className="shrink-0">
              {t("home.card.join.button")}
            </Button>
          </form>

          <Button size="lg" onClick={() => setDialogOpen(true)} className="shrink-0">
            <Plus className="h-5 w-5" />
            {t("rooms.create")}
          </Button>
        </section>

        {/* Plaza search */}
        <div className="relative mt-8 max-w-md">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-primary" />
          <Input
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder={t("plaza.search.placeholder")}
            aria-label={t("plaza.search.placeholder")}
            maxLength={40}
            className="h-10 pl-10 pr-10"
          />
          {searchInput && (
            <button
              type="button"
              onClick={() => setSearchInput("")}
              aria-label={t("plaza.search.clear")}
              className="absolute right-3 top-1/2 -translate-y-1/2 cursor-pointer text-muted-foreground transition-colors hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Tabs */}
        <section className="mt-5 flex items-center justify-between gap-3">
          <div
            role="tablist"
            aria-label={t("rooms.tab.plaza")}
            className="flex rounded-2xl border-2 border-ink bg-secondary p-1 shadow-pop-sm"
          >
            {(["plaza", "mine"] as const).map((key) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => setTab(key)}
                className={cn(
                  "flex h-9 cursor-pointer items-center gap-1.5 rounded-xl border-2 px-4 text-sm font-black transition-all duration-150",
                  tab === key
                    ? "border-ink bg-card text-primary shadow-pop-sm"
                    : "border-transparent text-secondary-foreground/70 hover:text-ink",
                )}
              >
                {t(key === "plaza" ? "rooms.tab.plaza" : "rooms.tab.mine")}
                {tab === key && (
                  <span className="rounded-full bg-secondary px-1.5 text-[10px] font-black text-ink">
                    {rooms.length}
                  </span>
                )}
              </button>
            ))}
          </div>
          <Button
            variant="outline"
            size="icon"
            onClick={refresh}
            title={t("rooms.refresh")}
            aria-label={t("rooms.refresh")}
          >
            <RefreshCw className={cn("h-4 w-4", activeQuery.isFetching && "animate-spin")} />
          </Button>
        </section>
        <p className="mt-2 text-xs font-semibold text-muted-foreground">
          {t(tab === "plaza" ? "rooms.plaza.subtitle" : "rooms.mine.subtitle")}
        </p>

        {/* Room list */}
        <section className="mt-5">
          {activeQuery.isPending ? (
            <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
              {[0, 1, 2].map((i) => (
                <Card key={i} className="h-48 animate-pulse bg-white/50" />
              ))}
            </div>
          ) : activeQuery.isError ? (
            <Card className="flex flex-col items-center gap-3 p-8 text-center">
              <p className="text-sm font-bold text-muted-foreground">
                {activeQuery.error instanceof Error
                  ? activeQuery.error.message
                  : t("common.error")}
              </p>
              <Button variant="outline" size="sm" onClick={refresh}>
                <RefreshCw className="h-3.5 w-3.5" />
                {t("common.retry")}
              </Button>
            </Card>
          ) : rooms.length === 0 ? (
            <Card className="relative flex flex-col items-center gap-3 overflow-hidden border-dashed border-ink/30 p-10 text-center shadow-none">
              <AnimeMascot className="h-24 w-24" />
              <p className="text-sm font-bold text-muted-foreground">
                {tab === "plaza" && searchQuery
                  ? t("plaza.search.empty", { q: searchQuery })
                  : t(tab === "plaza" ? "rooms.plaza.empty" : "rooms.mine.empty")}
              </p>
              {!(tab === "plaza" && searchQuery) && (
                <Button size="sm" onClick={() => setDialogOpen(true)}>
                  <Plus className="h-4 w-4" />
                  {t("rooms.create")}
                </Button>
              )}
            </Card>
          ) : (
            <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
              {rooms.map((room, i) => (
                <RoomCard
                  key={room.id}
                  room={room}
                  rotate={
                    i % 3 === 0 ? "-rotate-[0.5deg]" : i % 3 === 1 ? "rotate-[0.4deg]" : ""
                  }
                />
              ))}
            </div>
          )}
        </section>

        <footer className="mt-12 flex flex-wrap items-center justify-between gap-3 text-xs font-bold text-muted-foreground">
          <span className="inline-flex items-center gap-2 rounded-full border-2 border-ink bg-card px-3 py-1 text-ink shadow-pop-sm">
            <span className="h-2 w-2 rounded-full bg-mint" />
            {t("home.footer.status.w2")}
          </span>
          <span>ShareTheFun · Apache-2.0</span>
        </footer>
      </main>

      <CreateRoomDialog open={dialogOpen} onOpenChange={setDialogOpen} onCreated={handleCreated} />
    </div>
  );
}
