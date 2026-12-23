import { useEffect, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import * as Dialog from "@radix-ui/react-dialog";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Ban,
  CheckCircle2,
  KeyRound,
  Loader2,
  RefreshCw,
  Search,
  Shield,
  Trash2,
  Users,
  X,
} from "lucide-react";

import { BrandLogo } from "@/components/BrandLogo";
import { NotificationBell } from "@/components/NotificationBell";
import { UserAvatar } from "@/components/UserAvatar";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { t } from "@/i18n";
import { api, ApiError, type AdminRoom, type AdminUser } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth";

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" });
}

export default function AdminPage() {
  const user = useAuthStore((s) => s.user);
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<"users" | "rooms">("users");
  const [searchInput, setSearchInput] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [banTarget, setBanTarget] = useState<AdminUser | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminRoom | null>(null);
  const [resetTarget, setResetTarget] = useState<AdminUser | null>(null);
  const [resetPassword, setResetPassword] = useState("");
  const [resetError, setResetError] = useState<string | null>(null);
  const [deleteUserTarget, setDeleteUserTarget] = useState<AdminUser | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setSearchQuery(searchInput.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const usersQuery = useQuery({
    queryKey: ["admin", "users", searchQuery],
    queryFn: () => api.admin.users({ q: searchQuery || undefined, limit: 200 }),
    enabled: Boolean(user?.isSuperadmin),
  });
  const roomsQuery = useQuery({
    queryKey: ["admin", "rooms", searchQuery],
    queryFn: () => api.admin.rooms({ q: searchQuery || undefined, limit: 200 }),
    enabled: Boolean(user?.isSuperadmin),
  });

  const statusMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: "active" | "banned" }) =>
      api.admin.updateUserStatus(id, status),
    onSuccess: (updated) => {
      toast(
        t(updated.status === "banned" ? "admin.user.banDone" : "admin.user.unbanDone"),
        "success",
      );
      setBanTarget(null);
      void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
    },
    onError: () => {
      toast(t("common.error"), "error");
      setBanTarget(null);
    },
  });

  const resetPasswordMutation = useMutation({
    mutationFn: ({ id, password }: { id: string; password: string }) =>
      api.admin.resetUserPassword(id, password),
    onSuccess: () => {
      toast(t("admin.user.resetDone"), "success");
      setResetTarget(null);
      setResetPassword("");
      setResetError(null);
    },
    onError: (err) => {
      setResetError(err instanceof ApiError ? err.message : t("common.error"));
    },
  });

  const deleteUserMutation = useMutation({
    mutationFn: (id: string) => api.admin.deleteUser(id),
    onSuccess: () => {
      toast(t("admin.user.deleteDone"), "success");
      setDeleteUserTarget(null);
      void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "rooms"] });
    },
    onError: () => {
      toast(t("common.error"), "error");
      setDeleteUserTarget(null);
    },
  });

  const deleteRoomMutation = useMutation({
    mutationFn: (code: string) => api.admin.deleteRoom(code),
    onSuccess: () => {
      toast(t("admin.room.deleteDone"), "success");
      setDeleteTarget(null);
      void queryClient.invalidateQueries({ queryKey: ["admin", "rooms"] });
    },
    onError: () => {
      toast(t("common.error"), "error");
      setDeleteTarget(null);
    },
  });

  if (!user) return null;
  if (!user.isSuperadmin) return <Navigate to="/" replace />;

  const activeQuery = tab === "users" ? usersQuery : roomsQuery;
  const refresh = () => {
    void activeQuery.refetch();
  };
  const users = usersQuery.data?.items ?? [];
  const rooms = roomsQuery.data?.items ?? [];
  const banNextStatus: "active" | "banned" =
    banTarget?.status === "banned" ? "active" : "banned";

  return (
    <div className="min-h-screen bg-night">
      <header className="sticky top-0 z-30 border-b border-border bg-night">
        <div className="page-container flex h-16 items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <BrandLogo />
            <span className="hidden items-center gap-1.5 rounded-full border border-honey/30 bg-honey/10 px-2.5 py-1 text-[11px] font-semibold text-honey sm:inline-flex">
              <Shield className="h-3 w-3" />
              {t("admin.title")}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <NotificationBell />
            <Button asChild variant="ghost" size="sm" className="gap-1.5">
              <Link to="/">
                <ArrowLeft className="h-4 w-4" />
                {t("admin.back")}
              </Link>
            </Button>
          </div>
        </div>
      </header>

      <main className="page-container pb-16 pt-8">
        <section className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="flex items-center gap-2 text-2xl font-extrabold tracking-tight text-foreground sm:text-[28px]">
              <Shield className="h-6 w-6 text-primary" />
              {t("admin.title")}
            </h1>
            <p className="mt-1.5 text-sm text-muted-foreground">{t("admin.subtitle")}</p>
          </div>
        </section>

        <section className="mt-6 rounded-2xl border border-white/8 bg-surface p-3">
          <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={t(
                  tab === "users" ? "admin.search.users" : "admin.search.rooms",
                )}
                className="pl-10"
              />
            </div>
            <div className="flex items-center gap-2">
              <div
                role="tablist"
                className="flex items-center gap-1 rounded-xl border border-white/8 bg-white/[0.03] p-1"
              >
                {(
                  [
                    ["users", "admin.tab.users", Users],
                    ["rooms", "admin.tab.rooms", Shield],
                  ] as const
                ).map(([key, labelKey, Icon]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={tab === key}
                    onClick={() => {
                      setTab(key);
                      setSearchInput("");
                      setSearchQuery("");
                    }}
                    className={cn(
                      "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors",
                      tab === key
                        ? "bg-elevated text-foreground shadow-card"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {t(labelKey)}
                  </button>
                ))}
              </div>
              <Button
                variant="outline"
                size="icon"
                onClick={refresh}
                title={t("admin.refresh")}
                aria-label={t("admin.refresh")}
              >
                <RefreshCw className={cn("h-4 w-4", activeQuery.isFetching && "animate-spin")} />
              </Button>
            </div>
          </div>
        </section>

        <section className="mt-5 flex flex-col gap-2.5" data-stf-admin-list={tab}>
          {activeQuery.isPending ? (
            <div className="flex items-center justify-center rounded-2xl border border-white/8 bg-panel py-12 text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin" />
            </div>
          ) : activeQuery.isError ? (
            <div className="rounded-2xl border border-destructive/30 bg-destructive/10 px-4 py-8 text-center text-sm text-danger-ink">
              {t("admin.error.load")}
            </div>
          ) : tab === "users" ? (
            users.length === 0 ? (
              <div className="rounded-2xl border border-white/8 bg-panel px-4 py-10 text-center text-sm text-muted-foreground">
                {t("admin.users.empty")}
              </div>
            ) : (
              users.map((u) => (
                <div
                  key={u.id}
                  data-stf-admin-user={u.username}
                  className="flex flex-wrap items-center gap-3 rounded-xl border border-white/8 bg-panel px-4 py-3"
                >
                  <UserAvatar
                    name={u.displayName || u.username}
                    avatarUrl={u.avatarUrl}
                    size="md"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-foreground">
                      <span className="truncate">{u.displayName}</span>
                      <span className="text-xs font-normal text-muted-foreground">
                        @{u.username}
                      </span>
                      {u.isSuperadmin && (
                        <span className="rounded border border-honey/35 bg-honey/10 px-1.5 py-px text-[10px] font-semibold text-honey">
                          {t("admin.user.superadmin")}
                        </span>
                      )}
                      <span
                        className={cn(
                          "rounded px-1.5 py-px text-[10px] font-semibold",
                          u.status === "banned"
                            ? "border border-destructive/35 bg-destructive/10 text-danger-ink"
                            : "border border-mint/30 bg-mint/10 text-mint",
                        )}
                      >
                        {t(u.status === "banned" ? "admin.user.banned" : "admin.user.active")}
                      </span>
                    </p>
                    <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                      {u.email ? `${u.email} ` : ""}
                      {t("admin.createdAt", { date: formatDate(u.createdAt) })}
                    </p>
                  </div>
                  {!u.isSuperadmin && (
                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 gap-1.5"
                        onClick={() => {
                          setResetTarget(u);
                          setResetPassword("");
                          setResetError(null);
                        }}
                      >
                        <KeyRound className="h-3.5 w-3.5" />
                        {t("admin.user.reset")}
                      </Button>
                      <Button
                        size="sm"
                        variant={u.status === "banned" ? "secondary" : "outline"}
                        className="h-8 gap-1.5"
                        onClick={() => setBanTarget(u)}
                      >
                        {u.status === "banned" ? (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        ) : (
                          <Ban className="h-3.5 w-3.5" />
                        )}
                        {t(u.status === "banned" ? "admin.user.unban" : "admin.user.ban")}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 gap-1.5 text-danger-ink hover:border-destructive/50 hover:text-destructive"
                        onClick={() => setDeleteUserTarget(u)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        {t("admin.user.delete")}
                      </Button>
                    </div>
                  )}
                </div>
              ))
            )
          ) : rooms.length === 0 ? (
            <div className="rounded-2xl border border-white/8 bg-panel px-4 py-10 text-center text-sm text-muted-foreground">
              {t("admin.rooms.empty")}
            </div>
          ) : (
            rooms.map((r) => (
              <div
                key={r.code}
                data-stf-admin-room={r.code}
                className="flex flex-wrap items-center gap-3 rounded-xl border border-white/8 bg-panel px-4 py-3"
              >
                <span className="tabular flex h-9 shrink-0 items-center justify-center rounded-lg border border-primary/25 bg-primary/10 px-2 font-mono text-[11px] font-semibold text-primary">
                  {r.code}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-foreground">
                    <span className="truncate">{r.name}</span>
                    <span className="rounded border border-white/10 bg-white/[0.04] px-1.5 py-px text-[10px] font-semibold text-muted-foreground">
                      {t(r.visibility === "public" ? "admin.room.public" : "admin.room.private")}
                    </span>
                  </p>
                  <p className="mt-0.5 flex flex-wrap gap-x-2 text-[11px] text-muted-foreground">
                    <span>{t("admin.room.owner", { name: r.ownerName })}</span>
                    <span>{t("admin.room.members", { count: r.memberCount })}</span>
                    <span>{t("admin.room.online", { count: r.onlineCount })}</span>
                    <span>{t("admin.createdAt", { date: formatDate(r.createdAt) })}</span>
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 shrink-0 gap-1.5 text-danger-ink hover:border-destructive/50 hover:text-destructive"
                  onClick={() => setDeleteTarget(r)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {t("admin.room.delete")}
                </Button>
              </div>
            ))
          )}
        </section>
      </main>

      <ConfirmDialog
        open={Boolean(banTarget)}
        onOpenChange={(open) => {
          if (!open) setBanTarget(null);
        }}
        title={t(banNextStatus === "banned" ? "admin.user.banTitle" : "admin.user.unbanTitle")}
        description={t(
          banNextStatus === "banned" ? "admin.user.banDesc" : "admin.user.unbanDesc",
          { name: banTarget?.displayName ?? "" },
        )}
        confirmLabel={t(banNextStatus === "banned" ? "admin.user.ban" : "admin.user.unban")}
        danger={banNextStatus === "banned"}
        pending={statusMutation.isPending}
        onConfirm={() => {
          if (banTarget) statusMutation.mutate({ id: banTarget.id, status: banNextStatus });
        }}
      />
      <ConfirmDialog
        open={Boolean(deleteUserTarget)}
        onOpenChange={(open) => {
          if (!open && !deleteUserMutation.isPending) setDeleteUserTarget(null);
        }}
        title={t("admin.user.deleteTitle")}
        description={t("admin.user.deleteDesc", {
          name: deleteUserTarget?.displayName ?? "",
          username: deleteUserTarget?.username ?? "",
        })}
        confirmLabel={t("admin.user.delete")}
        danger
        pending={deleteUserMutation.isPending}
        onConfirm={() => {
          if (deleteUserTarget) deleteUserMutation.mutate(deleteUserTarget.id);
        }}
      />
      <Dialog.Root
        open={Boolean(resetTarget)}
        onOpenChange={(open) => {
          if (!open && !resetPasswordMutation.isPending) {
            setResetTarget(null);
            setResetPassword("");
            setResetError(null);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="stf-overlay fixed inset-0 z-[60] bg-black/55" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[60] max-h-[80vh] w-[90vw] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto acrylic rounded-2xl p-6 focus:outline-none">
            <div className="flex items-start justify-between gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">
                <KeyRound className="h-5 w-5" />
              </span>
              <Dialog.Close asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("common.close")}
                  className="h-8 w-8"
                  disabled={resetPasswordMutation.isPending}
                >
                  <X className="h-4 w-4" />
                </Button>
              </Dialog.Close>
            </div>
            <Dialog.Title className="mt-3 text-lg font-bold tracking-tight">
              {t("admin.user.resetTitle")}
            </Dialog.Title>
            <Dialog.Description className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
              {t("admin.user.resetDesc", { name: resetTarget?.displayName ?? "" })}
            </Dialog.Description>
            <form
              className="mt-4 flex flex-col gap-4"
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                if (!resetTarget) return;
                if (resetPassword.length < 8 || resetPassword.length > 72) {
                  setResetError(t("admin.user.resetHint"));
                  return;
                }
                setResetError(null);
                resetPasswordMutation.mutate({ id: resetTarget.id, password: resetPassword });
              }}
            >
              <Input
                id="admin-reset-password"
                type="password"
                value={resetPassword}
                onChange={(e) => setResetPassword(e.target.value)}
                placeholder={t("admin.user.resetPlaceholder")}
                autoComplete="new-password"
                maxLength={72}
                autoFocus
              />
              {resetError && (
                <p
                  role="alert"
                  className="rounded-xl border border-destructive/35 bg-destructive/10 px-3.5 py-2.5 text-xs font-medium text-danger-ink"
                >
                  {resetError}
                </p>
              )}
              <div className="mt-2 flex justify-end gap-3">
                <Button
                  type="button"
                  variant="outline"
                  disabled={resetPasswordMutation.isPending}
                  onClick={() => setResetTarget(null)}
                >
                  {t("common.cancel")}
                </Button>
                <Button type="submit" disabled={resetPasswordMutation.isPending || resetPassword.length === 0}>
                  {resetPasswordMutation.isPending && (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  )}
                  {t("admin.user.reset")}
                </Button>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={t("admin.room.deleteTitle")}
        description={t("admin.room.deleteDesc", {
          name: deleteTarget?.name ?? "",
          code: deleteTarget?.code ?? "",
        })}
        confirmLabel={t("admin.room.delete")}
        danger
        pending={deleteRoomMutation.isPending}
        onConfirm={() => {
          if (deleteTarget) deleteRoomMutation.mutate(deleteTarget.code);
        }}
      />
    </div>
  );
}
