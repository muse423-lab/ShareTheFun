import { Link } from "react-router-dom";
import { Lock, Users, Wifi } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { t } from "@/i18n";
import type { Room } from "@/lib/api";
import { cn } from "@/lib/utils";

interface RoomCardProps {
  room: Room;
  rotate?: string;
}

export function RoomCard({ room, rotate = "" }: RoomCardProps) {
  const isPublic = room.visibility === "public";
  return (
    <Card
      className={cn(
        "relative flex flex-col gap-3 overflow-hidden p-5 transition-all duration-200 hover:-translate-y-1.5 hover:rotate-0 hover:shadow-pop-lg",
        rotate,
      )}
    >
      <div
        aria-hidden
        className="halftone pointer-events-none absolute -right-6 -top-6 h-24 w-24 rounded-full opacity-25"
      />

      <div className="relative flex items-start justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded-lg border-2 border-ink px-2 py-0.5 text-[10px] font-black text-ink shadow-pop-sm",
              isPublic ? "bg-honey" : "bg-sakura",
            )}
          >
            {isPublic ? (
              <span className="h-1.5 w-1.5 rounded-full bg-ink" />
            ) : (
              <Lock className="h-3 w-3" />
            )}
            {isPublic ? t("rooms.card.public") : t("rooms.card.private")}
          </span>
          {room.hasPassword && (
            <span className="inline-flex items-center gap-1 rounded-lg border-2 border-ink/20 bg-white px-2 py-0.5 text-[10px] font-bold text-muted-foreground">
              <Lock className="h-3 w-3" />
              {t("rooms.card.locked")}
            </span>
          )}
        </div>
        <span className="shrink-0 rounded-lg border-2 border-ink bg-white px-2 py-0.5 font-mono text-[11px] font-black tracking-widest text-primary shadow-pop-sm">
          {room.code}
        </span>
      </div>

      <div className="relative">
        <h3 className="text-lg font-black leading-snug">{room.name}</h3>
        {room.description ? (
          <p className="mt-1 line-clamp-2 text-sm font-semibold leading-relaxed text-muted-foreground">
            {room.description}
          </p>
        ) : null}
      </div>

      {room.tags.length > 0 && (
        <div className="relative flex flex-wrap gap-1.5">
          {room.tags.map((tag) => (
            <span
              key={tag}
              className="rounded-full border-2 border-ink/15 bg-secondary/70 px-2.5 py-0.5 text-[10px] font-black text-secondary-foreground"
            >
              #{tag}
            </span>
          ))}
        </div>
      )}

      <p className="relative text-[10px] font-bold text-muted-foreground">
        {t("rooms.card.owner", { name: room.ownerName })}
      </p>

      <div className="relative mt-auto flex items-center justify-between gap-2 pt-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-bold text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <Users className="h-3.5 w-3.5" />
            {t("rooms.card.members", { count: room.memberCount, max: room.maxMembers })}
          </span>
          <span className="inline-flex items-center gap-1 text-primary">
            <Wifi className="h-3.5 w-3.5" />
            {t("rooms.card.online", { count: room.onlineCount })}
          </span>
        </div>
        <Button asChild size="sm">
          <Link to={`/rooms/${room.code}`}>
            {room.myRole ? t("rooms.card.enter") : t("rooms.card.preview")}
          </Link>
        </Button>
      </div>
    </Card>
  );
}
