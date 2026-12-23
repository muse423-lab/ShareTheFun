import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  DoorOpen,
  Hash,
  LogOut,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Shield,
  X,
} from "lucide-react";

import { BrandLogo } from "@/components/BrandLogo";
import { CreateRoomDialog } from "@/components/CreateRoomDialog";
import { NotificationBell } from "@/components/NotificationBell";
import { UserAvatar } from "@/components/UserAvatar";
import { RoomCard } from "@/components/RoomCard";
import { Button } from "@/components/ui/button";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { t } from "@/i18n";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth";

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
  const [activeTag, setActiveTag] = useState<string | null>(null);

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

  const tagOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const room of plazaQuery.data?.items ?? []) {
      for (const tag of room.tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([tag]) => tag);
  }, [plazaQuery.data]);

  const activeQuery = tab === "plaza" ? plazaQuery : mineQuery;
  const allRooms = activeQuery.data?.items ?? [];
  const rooms = useMemo(() => {
    const needle = searchQuery.toLowerCase();
    let list = allRooms;
    if (tab === "mine" && needle) {
      list = list.filter((room) =>
        [room.name, room.description, ...room.tags].some((field) =>
          field.toLowerCase().includes(needle),
        ),
      );
    }
    if (tab === "plaza" && activeTag) {
      list = list.filter((room) =>
        room.tags.some((tag) => tag.toLowerCase() === activeTag.toLowerCase()),
      );
    }
    return list;
  }, [allRooms, tab, searchQuery, activeTag]);

  if (!user) return null;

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

  const filteredEmpty =
    (tab === "plaza" && Boolean(searchQuery)) ||
    (tab === "plaza" && Boolean(activeTag)) ||
    (tab === "mine" && Boolean(searchQuery));

  return (
    <div className="min-h-screen bg-night">
      {/* Top navigation */}
      <header className="sticky top-0 z-30 border-b border-border bg-night">
        <div className="page-container flex h-16 items-center justify-between">
          <BrandLogo />
          <div className="flex items-center gap-2 sm:gap-3">
            <NotificationBell />
            <ThemeToggle />
            <button
              type="button"
              onClick={() => navigate("/settings")}
              title={t("profile.open")}
              aria-label={t("profile.open")}
              className="flex cursor-pointer items-center gap-2.5 rounded-full border border-white/10 bg-white/[0.04] py-1 pl-1 pr-3 transition-colors hover:border-primary/40 hover:bg-white/[0.07]"
            >
              <UserAvatar
                name={user.displayName || user.username}
                avatarUrl={user.avatarUrl}
                size="sm"
              />
              <div className="hidden flex-col leading-none sm:flex">
                <span className="text-xs font-semibold text-foreground">
                  {user.displayName}
                </span>
                <span className="mt-0.5 text-[10px] text-muted-foreground">
                  @{user.username}
                </span>
              </div>
              <Settings className="h-3.5 w-3.5 text-muted-foreground" />
            </button>
            {user.isSuperadmin && (
              <Button
                asChild
                variant="ghost"
                size="icon"
                title={t("admin.nav")}
                aria-label={t("admin.nav")}
              >
                <Link to="/admin">
                  <Shield className="h-4 w-4" />
                </Link>
              </Button>
            )}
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

      <main className="page-container pb-16 pt-8">
        {/* Lobby heading */}
        <section className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-3xl font-extrabold tracking-tight text-foreground sm:text-[34px]">
              {t("home.lobby.title")}
            </h1>
            <p className="mt-1.5 text-sm text-muted-foreground">{t("home.lobby.subtitle")}</p>
          </div>
          <Button size="lg" onClick={() => setDialogOpen(true)}>
            <Plus className="h-4 w-4" />
            {t("rooms.create")}
          </Button>
        </section>

        {/* Toolbar: search, join by code, refresh */}
        <section className="acrylic mt-6 rounded-2xl p-3">
          <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={t("plaza.search.placeholder")}
                aria-label={t("plaza.search.placeholder")}
                maxLength={40}
                className="pl-10 pr-10"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => setSearchInput("")}
                  aria-label={t("plaza.search.clear")}
                  className="absolute right-3 top-1/2 -translate-y-1/2 cursor-pointer text-muted-foreground transition-colors hover:text-foreground"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <form onSubmit={handleJoin} className="flex min-w-0 flex-1 items-center gap-2 lg:flex-none">
                <div className="relative min-w-0 flex-1 sm:flex-none">
                  <Hash className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={joinCode}
                    onChange={(e) => {
                      setJoinCode(e.target.value.toUpperCase());
                      setJoinError(null);
                    }}
                    placeholder={t("home.card.join.placeholder")}
                    maxLength={8}
                    aria-label={t("home.card.join.title")}
                    className="w-full pl-9 font-mono sm:w-44"
                  />
                </div>
                <Button type="submit" variant="secondary" className="shrink-0">
                  {t("home.card.join.button")}
                </Button>
              </form>

              <Button
                variant="outline"
                size="icon"
                onClick={refresh}
                title={t("rooms.refresh")}
                aria-label={t("rooms.refresh")}
                className="shrink-0"
              >
                <RefreshCw
                  className={cn("h-4 w-4", activeQuery.isFetching && "animate-spin")}
                />
              </Button>
            </div>
          </div>
          {joinError && (
            <p className="mt-2 text-xs font-medium text-destructive">{joinError}</p>
          )}
        </section>

        {/* Tag filters (plaza) */}
        {tab === "plaza" && tagOptions.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTag(null)}
              className={cn(
                "h-7 cursor-pointer rounded-lg border px-2.5 text-xs font-medium transition-colors",
                activeTag === null
                  ? "border-primary/50 bg-primary/15 text-primary"
                  : "border-white/10 bg-white/[0.03] text-muted-foreground hover:text-foreground",
              )}
            >
              {t("home.filter.all")}
            </button>
            {tagOptions.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => setActiveTag(activeTag === tag ? null : tag)}
                className={cn(
                  "h-7 cursor-pointer rounded-lg border px-2.5 text-xs font-medium transition-colors",
                  activeTag === tag
                    ? "border-primary/50 bg-primary/15 text-primary"
                    : "border-white/10 bg-white/[0.03] text-muted-foreground hover:text-foreground",
                )}
              >
                #{tag}
              </button>
            ))}
          </div>
        )}

        {/* Tabs */}
        <section className="mt-6 flex flex-wrap items-center justify-between gap-3">
          <div
            role="tablist"
            aria-label={t("rooms.tab.plaza")}
            className="inline-flex rounded-xl border border-white/8 bg-surface p-1"
          >
            {(["plaza", "mine"] as const).map((key) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => {
                  setTab(key);
                  setActiveTag(null);
                }}
                className={cn(
                  "flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-4 text-sm font-semibold transition-colors duration-150",
                  tab === key
                    ? "bg-elevated text-foreground shadow-card"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t(key === "plaza" ? "rooms.tab.plaza" : "rooms.tab.mine")}
                {tab === key && (
                  <span className="tabular rounded-md bg-white/[0.08] px-1.5 text-[10px] font-semibold text-muted-foreground">
                    {rooms.length}
                  </span>
                )}
              </button>
            ))}
          </div>
          <p className="hidden text-xs text-muted-foreground sm:block">
            {t(tab === "plaza" ? "rooms.plaza.subtitle" : "rooms.mine.subtitle")}
          </p>
        </section>

        {/* Room grid */}
        <section className="mt-5">
          {activeQuery.isPending ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {Array.from({ length: 8 }, (_, i) => (
                <div
                  key={i}
                  className="h-[196px] animate-pulse rounded-2xl border border-white/8 bg-panel"
                />
              ))}
            </div>
          ) : activeQuery.isError ? (
            <div className="flex flex-col items-center gap-3 rounded-2xl border border-white/8 bg-surface px-6 py-12 text-center">
              <p className="text-sm text-muted-foreground">
                {activeQuery.error instanceof Error
                  ? activeQuery.error.message
                  : t("common.error")}
              </p>
              <Button variant="outline" size="sm" onClick={refresh}>
                <RefreshCw className="h-3.5 w-3.5" />
                {t("common.retry")}
              </Button>
            </div>
          ) : rooms.length === 0 ? (
            <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-white/12 bg-surface/60 px-6 py-14 text-center">
              <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/12 text-primary">
                <DoorOpen className="h-5 w-5" />
              </span>
              <p className="text-sm text-muted-foreground">
                {tab === "plaza" && searchQuery
                  ? t("plaza.search.empty", { q: searchQuery })
                  : filteredEmpty
                    ? t("plaza.search.empty", { q: searchQuery || activeTag || "" })
                    : t(tab === "plaza" ? "rooms.plaza.empty" : "rooms.mine.empty")}
              </p>
              {!filteredEmpty && (
                <Button size="sm" onClick={() => setDialogOpen(true)}>
                  <Plus className="h-4 w-4" />
                  {t("rooms.create")}
                </Button>
              )}
            </div>
          ) : (
            <div
              key={tab}
              className={cn(
                "grid gap-4 sm:grid-cols-2 lg:grid-cols-3",
                !(rooms.length % 4 === 1 && rooms.length % 3 !== 1) && "xl:grid-cols-4",
              )}
            >
              {rooms.map((room, index) => (
                <RoomCard
                  key={room.id}
                  room={room}
                  showMineBadge={tab === "mine"}
                  enterDelay={Math.min(index, 8) * 28}
                  featured={
                    tab === "plaza" &&
                    index === 0 &&
                    !searchQuery &&
                    !activeTag &&
                    rooms.length > 1
                  }
                />
              ))}
            </div>
          )}
        </section>

        <footer className="mt-12 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-5 text-[11px] text-muted-foreground">
          <span>{t("home.footer.status.w2")}</span>
          <span className="flex gap-2"><span>ShareTheFun</span><span>MIT</span></span>
        </footer>
      </main>

      <CreateRoomDialog open={dialogOpen} onOpenChange={setDialogOpen} onCreated={handleCreated} />
    </div>
  );
}
