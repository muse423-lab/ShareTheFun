import { useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  ChevronDown,
  Crown,
  MoreHorizontal,
  Shield,
  ShieldOff,
  UserMinus,
  Users,
} from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { MemberAvatar } from "@/components/room/MemberAvatar";
import { useToast } from "@/components/ui/toast";
import { t } from "@/i18n";
import { api, ApiError, type RoomMember } from "@/lib/api";
import { cn } from "@/lib/utils";

interface MembersPanelProps {
  code: string;
  members: RoomMember[];
  online: Record<string, true>;
  currentUserId: string;
  speaking: Record<string, true>;
}

type MemberAction = "transfer" | "grant" | "revoke" | "kick";

const MENU_ITEM_CLASS =
  "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-foreground transition-colors hover:bg-white/[0.06] disabled:cursor-default disabled:opacity-50";

/** Tab content listing room members with presence, roles, speaking state and a left-click management menu. */
export function MembersPanel({ code, members, online, currentUserId, speaking }: MembersPanelProps) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const onlineCount = members.filter((m) => online[m.userId]).length;
  const myRole = members.find((m) => m.userId === currentUserId)?.role ?? "member";

  const [menu, setMenu] = useState<{ member: RoomMember; x: number; y: number } | null>(null);
  const [confirm, setConfirm] = useState<{ kind: "kick" | "transfer"; member: RoomMember } | null>(
    null,
  );
  const [pending, setPending] = useState(false);

  function targetActions(target: RoomMember): MemberAction[] {
    if (target.userId === currentUserId) return [];
    const actions: MemberAction[] = [];
    if (myRole === "owner" && target.role !== "owner") {
      actions.push("transfer", target.role === "admin" ? "revoke" : "grant", "kick");
    } else if (myRole === "admin" && target.role === "member") {
      actions.push("kick");
    }
    return actions;
  }

  function refreshRooms() {
    void queryClient.invalidateQueries({ queryKey: ["rooms"] });
    void queryClient.invalidateQueries({ queryKey: ["room", code] });
  }

  function handleRowClick(e: MouseEvent<HTMLButtonElement>, member: RoomMember) {
    if (targetActions(member).length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const width = 184;
    const height = 176;
    const left = Math.min(Math.max(8, rect.right - width), window.innerWidth - width - 8);
    const top = Math.min(rect.bottom + 4, window.innerHeight - height - 8);
    setMenu({ member, x: left, y: Math.max(8, top) });
  }

  async function updateRole(member: RoomMember, role: "admin" | "member") {
    setMenu(null);
    if (pending) return;
    setPending(true);
    try {
      await api.rooms.updateMemberRole(code, member.userId, role);
      refreshRooms();
      toast(
        t(role === "admin" ? "room.members.grant.done" : "room.members.revoke.done", {
          name: member.displayName,
        }),
        "success",
      );
    } catch (err) {
      toast(err instanceof ApiError ? err.message : t("common.error"), "error");
    } finally {
      setPending(false);
    }
  }

  async function handleConfirm() {
    if (!confirm || pending) return;
    const { kind, member } = confirm;
    setPending(true);
    try {
      if (kind === "kick") await api.rooms.kickMember(code, member.userId);
      else await api.rooms.transferOwner(code, member.userId);
      refreshRooms();
      toast(
        t(kind === "kick" ? "room.members.kick.done" : "room.members.transfer.done", {
          name: member.displayName,
        }),
        "success",
      );
      setConfirm(null);
    } catch (err) {
      toast(err instanceof ApiError ? err.message : t("common.error"), "error");
      setConfirm(null);
    } finally {
      setPending(false);
    }
  }

  const liveMenuMember = menu
    ? (members.find((m) => m.userId === menu.member.userId) ?? menu.member)
    : null;
  const menuActions = liveMenuMember ? targetActions(liveMenuMember) : [];

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <h3 className="flex items-center gap-2 text-sm font-bold text-foreground">
          <Users className="h-4 w-4 text-primary" />
          {t("room.members.title")}
          <span className="tabular rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
            {members.length}
          </span>
        </h3>
        <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <span className="h-1.5 w-1.5 rounded-full bg-mint" />
          {t("rooms.card.online", { count: onlineCount })}
        </span>
      </div>

      <ul className="flex flex-col gap-1">
        {members.map((m) => {
          const isOnline = Boolean(online[m.userId]);
          const isSpeaking = isOnline && Boolean(speaking[m.userId]);
          const canManage = targetActions(m).length > 0;
          const menuOpen = menu?.member.userId === m.userId;
          return (
            <li key={m.userId}>
              <button
                type="button"
                aria-haspopup={canManage ? "menu" : undefined}
                aria-expanded={canManage ? menuOpen : undefined}
                onClick={(e) => handleRowClick(e, m)}
                className={cn(
                  "group flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left transition-colors",
                  isSpeaking ? "bg-primary/[0.10]" : "hover:bg-white/[0.04]",
                  canManage ? "cursor-pointer" : "cursor-default",
                )}
              >
                <div
                  className={cn(
                    "relative shrink-0 rounded-full transition-colors",
                    isSpeaking && "speaking-ring",
                  )}
                >
                  <MemberAvatar member={m} />
                  <span
                    className={cn(
                      "absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-panel",
                      isOnline ? "bg-mint" : "bg-muted-foreground/40",
                    )}
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-semibold text-foreground">
                    {m.displayName}
                    {m.userId === currentUserId && (
                      <span className="ml-1 text-[10px] font-medium text-primary">
                        ({t("room.members.you")})
                      </span>
                    )}
                  </p>
                  <p
                    className={cn(
                      "text-[10px] font-medium",
                      isSpeaking ? "text-primary" : "text-muted-foreground",
                    )}
                  >
                    {isOnline
                      ? isSpeaking
                        ? t("voice.speaking")
                        : t("room.members.online")
                      : t("room.members.offline")}
                  </p>
                </div>
                {m.role === "owner" && (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-primary/15 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
                    <Crown className="h-3 w-3" />
                    {t("room.members.owner")}
                  </span>
                )}
                {m.role === "admin" && (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-sky/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky">
                    <Shield className="h-3 w-3" />
                    {t("room.members.admin")}
                  </span>
                )}
                {canManage && (
                  <MoreHorizontal className="h-4 w-4 shrink-0 text-muted-foreground/60 transition-colors group-hover:text-foreground" />
                )}
              </button>
            </li>
          );
        })}
      </ul>

      {menu && liveMenuMember && menuActions.length > 0 && createPortal(
        <>
          <div className="fixed inset-0 z-40" onClick={() => setMenu(null)} />
          <div
            role="menu"
            className="fixed z-50 w-[184px] rounded-xl border border-white/10 bg-elevated p-1 shadow-float"
            style={{ left: menu.x, top: menu.y }}
          >
            <p className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[10px] font-semibold text-muted-foreground">
              <span className="truncate">{liveMenuMember.displayName}</span>
              <ChevronDown className="h-3 w-3 shrink-0 opacity-50" />
            </p>
            {menuActions.includes("transfer") && (
              <button
                type="button"
                role="menuitem"
                disabled={pending}
                onClick={() => {
                  setMenu(null);
                  setConfirm({ kind: "transfer", member: liveMenuMember });
                }}
                className={MENU_ITEM_CLASS}
              >
                <ArrowLeftRight className="h-3.5 w-3.5 text-primary" />
                {t("room.members.transfer")}
              </button>
            )}
            {menuActions.includes("grant") && (
              <button
                type="button"
                role="menuitem"
                disabled={pending}
                onClick={() => void updateRole(liveMenuMember, "admin")}
                className={MENU_ITEM_CLASS}
              >
                <Shield className="h-3.5 w-3.5 text-sky" />
                {t("room.members.grantAdmin")}
              </button>
            )}
            {menuActions.includes("revoke") && (
              <button
                type="button"
                role="menuitem"
                disabled={pending}
                onClick={() => void updateRole(liveMenuMember, "member")}
                className={MENU_ITEM_CLASS}
              >
                <ShieldOff className="h-3.5 w-3.5 text-muted-foreground" />
                {t("room.members.revokeAdmin")}
              </button>
            )}
            {menuActions.includes("kick") && (
              <button
                type="button"
                role="menuitem"
                disabled={pending}
                onClick={() => {
                  setMenu(null);
                  setConfirm({ kind: "kick", member: liveMenuMember });
                }}
                className={cn(MENU_ITEM_CLASS, "text-danger-ink hover:bg-destructive/10")}
              >
                <UserMinus className="h-3.5 w-3.5" />
                {t("room.members.kick")}
              </button>
            )}
          </div>
        </>,
        document.body,
      )}

      <ConfirmDialog
        open={Boolean(confirm)}
        onOpenChange={(open) => {
          if (!open && !pending) setConfirm(null);
        }}
        title={
          confirm?.kind === "kick"
            ? t("room.members.kick.title")
            : t("room.members.transfer.title")
        }
        description={
          confirm?.kind === "kick"
            ? t("room.members.kick.desc", { name: confirm.member.displayName })
            : t("room.members.transfer.desc", { name: confirm?.member.displayName ?? "" })
        }
        confirmLabel={
          confirm?.kind === "kick"
            ? t("room.members.kick.confirm")
            : t("room.members.transfer.confirm")
        }
        danger={confirm?.kind === "kick"}
        pending={pending}
        onConfirm={() => void handleConfirm()}
      />
    </div>
  );
}
