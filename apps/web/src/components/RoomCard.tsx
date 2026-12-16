import { Link } from "react-router-dom";
import { Lock, Users, Wifi } from "lucide-react";

import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import type { Room } from "@/lib/api";
import { cn } from "@/lib/utils";

interface RoomCardProps {
  room: Room;
}

const COVERS = [
  "from-[#ff7a59] via-[#ff8f74] to-[#ffc857]",
  "from-[#ff8fa3] via-[#e879a0] to-[#ffb38a]",
  "from-[#7db8e8] via-[#7f9be8] to-[#a78bfa]",
  "from-[#7fd1ae] via-[#5fb9c7] to-[#7db8e8]",
  "from-[#ffc857] via-[#ff9f59] to-[#ff7a59]",
  "from-[#a78bfa] via-[#c084fc] to-[#ff8fa3]",
];

function coverGradient(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return COVERS[hash % COVERS.length];
}

export function RoomCard({ room }: RoomCardProps) {
  const isPublic = room.visibility === "public";
  const initial = (room.name || "R").trim().slice(0, 1).toUpperCase();

  return (
    <article className="group flex flex-col overflow-hidden rounded-2xl border border-white/8 bg-panel shadow-card transition-all duration-200 hover:-translate-y-1 hover:border-primary/40 hover:shadow-float">
      <Link
        to={`/rooms/${room.code}`}
        className={cn(
          "relative block aspect-[16/9] overflow-hidden bg-gradient-to-br",
          coverGradient(room.id || room.code),
        )}
      >
        <div aria-hidden className="cover-dots absolute inset-0 opacity-25" />
        <div
          aria-hidden
          className="absolute inset-0 bg-gradient-to-t from-black/65 via-black/15 to-transparent"
        />
        <div
          aria-hidden
          className="absolute -right-3 bottom-1 select-none text-[104px] font-black leading-none text-white/15"
        >
          {initial}
        </div>

        <div className="absolute left-3 top-3 flex items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-black/35 px-2 py-0.5 text-[11px] font-semibold text-white backdrop-blur-sm">
            {isPublic ? (
              <span className="h-1.5 w-1.5 rounded-full bg-mint" />
            ) : (
              <Lock className="h-3 w-3" />
            )}
            {isPublic ? t("rooms.card.public") : t("rooms.card.private")}
          </span>
          {room.hasPassword && (
            <span className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-black/35 px-2 py-0.5 text-[11px] text-white/85 backdrop-blur-sm">
              <Lock className="h-3 w-3" />
              {t("rooms.card.locked")}
            </span>
          )}
        </div>
        <span className="tabular absolute bottom-3 left-3 rounded-md border border-white/15 bg-black/35 px-2 py-0.5 font-mono text-[11px] font-semibold tracking-widest text-white/90 backdrop-blur-sm">
          {room.code}
        </span>
      </Link>

      <div className="flex flex-1 flex-col gap-2 p-4">
        <div className="flex items-start justify-between gap-2">
          <h3 className="line-clamp-1 text-[15px] font-bold text-foreground group-hover:text-white">
            {room.name}
          </h3>
          {room.myRole && (
            <span
              className={cn(
                "shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold",
                room.myRole === "owner"
                  ? "bg-primary/15 text-primary"
                  : "bg-white/[0.06] text-muted-foreground",
              )}
            >
              {t(
                room.myRole === "owner"
                  ? "room.members.owner"
                  : room.myRole === "admin"
                    ? "room.members.admin"
                    : "rooms.card.member",
              )}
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
      </div>
    </article>
  );
}
