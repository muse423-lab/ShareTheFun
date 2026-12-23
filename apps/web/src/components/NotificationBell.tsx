import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bell,
  CheckCheck,
  Crown,
  Eraser,
  Loader2,
  Mail,
  Shield,
  Trash2,
  UserMinus,
  UserPlus,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { t } from "@/i18n";
import {
  api,
  ApiError,
  type Notification,
  type NotificationType,
} from "@/lib/api";
import { cn } from "@/lib/utils";

function notificationText(n: Notification): string {
  const actor = n.actorName || t("notification.system");
  const room = n.roomName || n.roomCode || t("notification.unknownRoom");
  switch (n.type) {
    case "room_invite":
      return t("notification.text.roomInvite", { actor, room });
    case "invite_accepted":
      return t("notification.text.inviteAccepted", { actor, room });
    case "member_role_changed":
      return n.role === "admin"
        ? t("notification.text.roleAdmin", { actor, room })
        : t("notification.text.roleMember", { actor, room });
    case "kicked":
      return t("notification.text.kicked", { actor, room });
    case "owner_transferred":
      return t("notification.text.ownerTransferred", { actor, room });
    case "room_dissolved":
      return t("notification.text.roomDissolved", { actor, room });
    default:
      return t("notification.text.generic", { room });
  }
}

const TYPE_ICONS: Record<NotificationType, typeof Bell> = {
  room_invite: Mail,
  invite_accepted: UserPlus,
  member_role_changed: Shield,
  kicked: UserMinus,
  owner_transferred: Crown,
  room_dissolved: Trash2,
};

function formatNotificationTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = Date.now();
  const diff = now - date.getTime();
  if (diff >= 0 && diff < 60_000) return t("notification.time.justNow");
  if (diff >= 0 && diff < 3_600_000) {
    return t("notification.time.minutesAgo", { count: Math.floor(diff / 60_000) });
  }
  if (diff >= 0 && diff < 86_400_000) {
    return t("notification.time.hoursAgo", { count: Math.floor(diff / 3_600_000) });
  }
  try {
    return date.toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return date.toISOString().slice(0, 16).replace("T", " ");
  }
}

/** Header bell with unread badge and a dropdown notification panel. */
export function NotificationBell() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const query = useQuery({
    queryKey: ["notifications"],
    queryFn: () => api.notifications.list(),
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
    staleTime: 10_000,
  });
  const items = query.data?.items ?? [];
  const unread = query.data?.unreadCount ?? 0;
  const hasRead = useMemo(() => items.some((n) => n.read), [items]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const markRead = useMutation({
    mutationFn: (id: string) => api.notifications.markRead(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["notifications"] });
    },
  });

  const markAll = useMutation({
    mutationFn: () => api.notifications.markAllRead(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["notifications"] });
    },
    onError: (err) => {
      toast(err instanceof ApiError ? err.message : t("common.error"), "error");
    },
  });

  const clearRead = useMutation({
    mutationFn: () => api.notifications.clearRead(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["notifications"] });
    },
    onError: (err) => {
      toast(err instanceof ApiError ? err.message : t("common.error"), "error");
    },
  });

  function handleOpenItem(n: Notification) {
    if (!n.read) {
      void markRead.mutateAsync(n.id).catch(() => undefined);
    }
    setOpen(false);
    if (n.roomActive && n.roomCode) {
      navigate(`/rooms/${n.roomCode}`);
      return;
    }
    toast(t("notification.roomGone"), "info");
    navigate("/");
  }

  return (
    <div ref={rootRef} className="relative" data-stf-notifications>
      <button
        type="button"
        aria-label={t("notification.title")}
        title={t("notification.title")}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="relative inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <Bell className="h-4 w-4" />
        {unread > 0 && (
          <span
            data-stf-notification-badge
            className="tabular absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[9px] font-bold leading-none text-white"
          >
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>

      {open && (
        <>
          <div
            className="fixed inset-0 z-40"
            aria-hidden
            onClick={() => setOpen(false)}
          />
          <div
            role="dialog"
            aria-label={t("notification.title")}
            data-stf-notification-panel
            className="absolute right-0 top-10 z-50 flex max-h-[min(70vh,440px)] w-[min(92vw,360px)] flex-col overflow-hidden rounded-2xl border border-border bg-panel shadow-card"
          >
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3.5 py-3">
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold text-foreground">
                  {t("notification.title")}
                </span>
                {unread > 0 && (
                  <span className="tabular rounded-full bg-destructive/15 px-1.5 py-0.5 text-[10px] font-bold text-destructive">
                    {t("notification.unread", { count: unread })}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={unread === 0 || markAll.isPending}
                  onClick={() => markAll.mutate()}
                  title={t("notification.markAllRead")}
                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px] font-semibold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-default disabled:opacity-40"
                >
                  {markAll.isPending ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <CheckCheck className="h-3 w-3" />
                  )}
                  {t("notification.markAllReadShort")}
                </button>
                <button
                  type="button"
                  disabled={!hasRead || clearRead.isPending}
                  onClick={() => clearRead.mutate()}
                  title={t("notification.clearRead")}
                  aria-label={t("notification.clearRead")}
                  className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-default disabled:opacity-40"
                >
                  {clearRead.isPending ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Eraser className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-1.5" data-stf-notification-list>
              {query.isLoading ? (
                <div className="flex items-center justify-center py-8 text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                </div>
              ) : query.isError ? (
                <div className="flex flex-col items-center gap-2 px-3 py-6 text-center">
                  <p className="text-xs text-danger-ink">
                    {query.error instanceof ApiError
                      ? query.error.message
                      : t("notification.loadError")}
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void query.refetch()}
                  >
                    {t("common.retry")}
                  </Button>
                </div>
              ) : items.length === 0 ? (
                <div className="flex flex-col items-center gap-1.5 px-3 py-8 text-center">
                  <Bell className="h-5 w-5 text-muted-foreground/50" />
                  <p className="text-xs text-muted-foreground">{t("notification.empty")}</p>
                </div>
              ) : (
                <ul className="space-y-1">
                  {items.map((n) => {
                    const Icon = TYPE_ICONS[n.type] ?? Bell;
                    return (
                      <li key={n.id}>
                        <button
                          type="button"
                          data-stf-notification-row={n.type}
                          data-stf-notification-read={n.read ? "true" : "false"}
                          onClick={() => handleOpenItem(n)}
                          className={cn(
                            "flex w-full cursor-pointer items-start gap-2.5 rounded-xl border px-2.5 py-2.5 text-left transition-colors",
                            n.read
                              ? "border-transparent hover:bg-muted/60"
                              : "border-primary/25 bg-primary/[0.06] hover:bg-primary/[0.1]",
                          )}
                        >
                          <span
                            className={cn(
                              "mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg",
                              n.read
                                ? "bg-muted text-muted-foreground"
                                : "bg-primary/15 text-primary",
                            )}
                          >
                            <Icon className="h-3.5 w-3.5" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-xs leading-relaxed text-foreground">
                              {notificationText(n)}
                            </span>
                            <span className="mt-1 block text-[10px] text-muted-foreground">
                              {formatNotificationTime(n.createdAt)}
                              {!n.roomActive && n.roomCode ? ` · ${n.roomCode}` : ""}
                            </span>
                          </span>
                          {!n.read && (
                            <span
                              aria-label={t("notification.unreadDot")}
                              className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-primary"
                            />
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
