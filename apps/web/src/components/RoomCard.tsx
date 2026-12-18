import { useMemo, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import {
  Crown,
  Gamepad2,
  Headphones,
  History,
  Lock,
  MonitorPlay,
  MonitorUp,
  Users,
  Wifi,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { t, type MessageKey } from "@/i18n";
import type { Room } from "@/lib/api";
import { buildThemeTokens } from "@/lib/material-theme";
import { handleRevealMove } from "@/lib/reveal";
import { useThemeStore } from "@/stores/theme";
import { cn } from "@/lib/utils";

interface RoomCardProps {
  room: Room;
  /** When true (the "我的房间" list) show an ownership / history badge. */
  showMineBadge?: boolean;
  /** Featured Bento tile: spans two columns with a larger title. */
  featured?: boolean;
}

const ACTIVITY_META: Record<string, { icon: typeof MonitorPlay; labelKey: MessageKey }> = {
  watch: { icon: MonitorPlay, labelKey: "feature.watch" },
  listen: { icon: Headphones, labelKey: "feature.listen" },
  screen: { icon: MonitorUp, labelKey: "feature.screen" },
  gomoku: { icon: Gamepad2, labelKey: "feature.gomoku" },
  draw: { icon: Gamepad2, labelKey: "feature.draw" },
  xiangqi: { icon: Gamepad2, labelKey: "feature.xiangqi" },
  weiqi: { icon: Gamepad2, labelKey: "feature.weiqi" },
  doudizhu: { icon: Gamepad2, labelKey: "feature.doudizhu" },
};

/**
 * Bento-style room card: badges, code, title, description, tags and stats.
 * Uses the room's own theme color (scoped CSS variables) for the top gradient
 * ribbon, activity badge and hover border/Reveal highlight.
 */
export function RoomCard({ room, showMineBadge = false, featured = false }: RoomCardProps) {
  const isPublic = room.visibility === "public";
  const isOwner = room.myRole === "owner";
  const activityKind = room.currentActivity ?? "";
  const activity = activityKind ? ACTIVITY_META[activityKind] : undefined;
  const ActivityIcon = activity?.icon;
  const mode = useThemeStore((s) => s.mode);

  const themeStyle = useMemo(() => {
    const { vars } = buildThemeTokens(room.themeColor, mode);
    return {
      "--color-primary": vars["--color-primary"],
      "--color-primary-foreground": vars["--color-primary-foreground"],
      "--color-primary-hover": vars["--color-primary-hover"],
      "--color-accent": vars["--color-accent"],
      "--stf-accent-rgb": vars["--stf-accent-rgb"],
      "--stf-accent-2-rgb": vars["--stf-accent-2-rgb"],
    } as CSSProperties;
  }, [room.themeColor, mode]);

  return (
    <article
      onMouseMove={handleRevealMove}
      style={themeStyle}
      data-stf-room-card={room.code}
      className={cn(
        "reveal reveal-lift group relative flex flex-col overflow-hidden rounded-2xl border border-white/8 bg-panel p-4 shadow-card hover:border-primary/45 hover:shadow-float",
        featured && "sm:col-span-2 sm:p-5",
      )}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-[3px]"
        style={{
          background:
            "linear-gradient(90deg, rgb(var(--stf-accent-rgb)), rgb(var(--stf-accent-2-rgb)) 32%, transparent 78%)",
        }}
      />
      <span
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-80"
        style={{
          background:
            "radial-gradient(520px 230px at 18% 0%, rgba(var(--stf-accent-rgb), 0.17), transparent 70%)",
        }}
      />

      <div className="relative z-[2] flex flex-1 flex-col gap-2.5">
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
            {activity && ActivityIcon && (
              <span className="inline-flex items-center gap-1 rounded-md border border-primary/35 bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary">
                <ActivityIcon className="h-3 w-3" />
                {t(activity.labelKey)}
              </span>
            )}
            {activityKind && activityKind !== "watch" && activityKind !== "listen" && activityKind !== "screen" && activityKind !== "gomoku" && activityKind !== "draw" && activityKind !== "xiangqi" && activityKind !== "weiqi" && activityKind !== "doudizhu" && (
              <span className="inline-flex items-center gap-1 rounded-md border border-primary/35 bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary">
                <Gamepad2 className="h-3 w-3" />
                {t("feature.play")}
              </span>
            )}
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
          <h3
            className={cn(
              "line-clamp-2 font-bold leading-snug text-foreground",
              featured ? "text-lg sm:text-2xl" : "text-base",
            )}
          >
            <Link to={`/rooms/${room.code}`} className="transition-colors hover:text-primary">
              {room.name}
            </Link>
          </h3>
          {showMineBadge && room.myRole && (
            <span
              className={cn(
                "mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold",
                isOwner ? "bg-primary/15 text-primary" : "bg-white/[0.06] text-muted-foreground",
              )}
            >
              {isOwner ? <Crown className="h-3 w-3" /> : <History className="h-3 w-3" />}
              {isOwner ? t("rooms.card.ownerBadge") : t("rooms.card.historyBadge")}
            </span>
          )}
        </div>

        <p
          className={cn(
            "line-clamp-2 text-xs leading-relaxed text-muted-foreground",
            featured ? "min-h-[2.4em] sm:text-sm" : "min-h-[2.4em]",
          )}
        >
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
