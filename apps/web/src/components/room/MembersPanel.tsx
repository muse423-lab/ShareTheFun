import { Crown, Shield, Users } from "lucide-react";

import { MemberAvatar } from "@/components/room/MemberAvatar";
import { Card } from "@/components/ui/card";
import { t } from "@/i18n";
import type { RoomMember } from "@/lib/api";
import { cn } from "@/lib/utils";

interface MembersPanelProps {
  members: RoomMember[];
  online: Record<string, true>;
  currentUserId: string;
  speaking: Record<string, true>;
}

export function MembersPanel({ members, online, currentUserId, speaking }: MembersPanelProps) {
  return (
    <Card className="relative shrink-0 overflow-hidden p-4">
      <div aria-hidden className="halftone pointer-events-none absolute -right-4 -top-4 h-16 w-16 rounded-full opacity-25" />
      <div className="relative mb-2.5 flex items-center justify-between">
        <h3 className="flex items-center gap-1.5 text-sm font-black">
          <Users className="h-4 w-4 text-primary" />
          {t("room.members.title")}
          <span className="rounded-full border-2 border-ink bg-secondary px-2 text-[10px]">
            {members.length}
          </span>
        </h3>
      </div>
      <ul className="relative flex max-h-56 flex-col gap-1 overflow-y-auto pr-1">
        {members.map((m) => {
          const isOnline = Boolean(online[m.userId]);
          const isSpeaking = isOnline && Boolean(speaking[m.userId]);
          return (
            <li key={m.userId} className="flex items-center gap-2.5 rounded-xl px-1 py-1">
              <div
                className={cn(
                  "relative shrink-0 rounded-xl transition-all",
                  isSpeaking && "ring-2 ring-mint ring-offset-2 ring-offset-card",
                )}
              >
                <MemberAvatar member={m} />
                <span
                  className={cn(
                    "absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-ink",
                    isOnline ? "bg-mint" : "bg-muted-foreground/40",
                  )}
                />
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-black">
                  {m.displayName}
                  {m.userId === currentUserId && (
                    <span className="ml-1 text-[10px] font-bold text-primary">
                      ({t("room.members.you")})
                    </span>
                  )}
                </p>
                <p
                  className={cn(
                    "text-[10px] font-semibold",
                    isSpeaking ? "font-black text-primary" : "text-muted-foreground",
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
                <span className="inline-flex shrink-0 items-center gap-0.5 rounded-md border-2 border-ink bg-honey px-1.5 py-0.5 text-[9px] font-black text-ink shadow-pop-sm">
                  <Crown className="h-3 w-3" />
                  {t("room.members.owner")}
                </span>
              )}
              {m.role === "admin" && (
                <span className="inline-flex shrink-0 items-center gap-0.5 rounded-md border-2 border-ink bg-sky px-1.5 py-0.5 text-[9px] font-black text-ink shadow-pop-sm">
                  <Shield className="h-3 w-3" />
                  {t("room.members.admin")}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
