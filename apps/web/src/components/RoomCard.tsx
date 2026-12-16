import { Link } from "react-router-dom";
import { Crown, History, Lock, Users, Wifi } from "lucide-react";

import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import type { Room } from "@/lib/api";
import { cn } from "@/lib/utils";

interface RoomCardProps {
  room: Room;
  /** When true (the "我的房间" list) show an ownership / history badge. */
  showMineBadge?: boolean;
}

/**
 * Compact text-only room card (no cover image): badges, code, title,
 * description, tags and stats. In "我的房间" it carries a badge marking rooms
 * the user owns ("拥有者") versus joined/historical rooms ("历史记录").
 */
export function RoomCard({ room, showMineBadge = false }: RoomCardProps) {
  const isPublic = room.visibility === "public";
  const isOwner = room.myRole === "owner";

  return (
    <article className="group flex flex-col gap-2.5 rounded-2xl border border-white/8 bg-panel p-4 shadow-card transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-float">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold",
              isPublic
                ? "border-mint/25 bg-mint/10 text-mint"
                : "border-sakura/25 bg-sakura/10 text-sakura",
            )}
          >
            {isPublic ? (
              <span className="h-1.5 w-1.5 rounded-full bg-mint" />
            ) : (
              <Lock className="h-3 w-3" />
            )}
            {isPublic ? t("rooms.card.public") : t("rooms.card.private")}
          </span>
          {room.hasPassword && (
            <span className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[11px] text-muted-foreground">
              <Lock className="h-3 w-3" />
              {t("rooms.card.locked")}
            </span>
          )}
        </div>
        <span className="tabular shrink-0 rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-[11px] font-semibold tracking-widest text-muted-foreground">
          {room.code}
        </span>
      </div>

      <div className="flex items-start justify-between gap-2">
        <h3 className="line-clamp-2 text-base font-bold leading-snug text-foreground">
          <Link to={`/rooms/${room.code}`} className="transition-colors hover:text-primary">
            {room.name}
          </Link>
        </h3>
        {showMineBadge && room.myRole && (
          <span
            className={cn(
              "mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold",
              isOwner
                ? "bg-primary/15 text-primary"
                : "bg-white/[0.06] text-muted-foreground",
            )}
          >
            {isOwner ? (
              <Crown className="h-3 w-3" />
            ) : (
              <History className="h-3 w-3" />
            )}
            {isOwner ? t("rooms.card.ownerBadge") : t("rooms.card.historyBadge")}
          </span>
        )}
      </div>

      <p className="line-clamp-2 min-h-[2.4em] text-xs leading-relaxed text-muted-foreground">
        {room.description || t("rooms.card.noDescription")}
      </p>

      {room.tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {room.tags.map((tag) => (
            <span
              key={tag}
              className="rounded-md border border-white/8 bg-white/[0.04] px-2 py-0.5 text-[10px] font-medium text-muted-foreground"
            >
              #{tag}
            </span>
          ))}
        </div>
      )}

      <div className="mt-auto flex items-center justify-between gap-2 border-t border-white/6 pt-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <Users className="h-3.5 w-3.5" />
            {t("rooms.card.members", { count: room.memberCount, max: room.maxMembers })}
          </span>
          <span className="inline-flex items-center gap-1 text-mint">
            <Wifi className="h-3.5 w-3.5" />
            {t("rooms.card.online", { count: room.onlineCount })}
          </span>
        </div>
        <Button asChild size="sm" variant={room.myRole ? "default" : "secondary"}>
          <Link to={`/rooms/${room.code}`}>
            {room.myRole ? t("rooms.card.enter") : t("rooms.card.preview")}
          </Link>
        </Button>
      </div>
      <p className="text-[10px] text-muted-foreground/75">
        {t("rooms.card.owner", { name: room.ownerName })}
      </p>
    </article>
  );
}
