import { Crown, Shield, Users } from "lucide-react";

import { MemberAvatar } from "@/components/room/MemberAvatar";
import { t } from "@/i18n";
import type { RoomMember } from "@/lib/api";
import { cn } from "@/lib/utils";

interface MembersPanelProps {
  members: RoomMember[];
  online: Record<string, true>;
  currentUserId: string;
  speaking: Record<string, true>;
}

/** Tab content listing room members with presence, roles and speaking state. */
export function MembersPanel({ members, online, currentUserId, speaking }: MembersPanelProps) {
  const onlineCount = members.filter((m) => online[m.userId]).length;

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
          return (
            <li
              key={m.userId}
              className={cn(
                "flex items-center gap-2.5 rounded-xl px-2 py-2 transition-colors",
                isSpeaking ? "bg-mint/[0.08]" : "hover:bg-white/[0.03]",
              )}
            >
              <div
                className={cn(
                  "relative shrink-0 rounded-full transition-all",
                  isSpeaking && "ring-2 ring-mint ring-offset-2 ring-offset-panel",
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
                    isSpeaking ? "text-mint" : "text-muted-foreground",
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
            </li>
          );
        })}
      </ul>
    </div>
  );
}
