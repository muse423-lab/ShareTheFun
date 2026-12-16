import { Gamepad2, MonitorPlay, Music2, Sparkles, type LucideIcon } from "lucide-react";

import { AnimeMascot } from "@/components/AnimeMascot";
import { MemberAvatar } from "@/components/room/MemberAvatar";
import { t, type MessageKey } from "@/i18n";
import type { RoomMember } from "@/lib/api";
import { cn } from "@/lib/utils";

interface StagePanelProps {
  code: string;
  onlineMembers: RoomMember[];
}

const UPCOMING: {
  icon: LucideIcon;
  title: MessageKey;
  desc: MessageKey;
  chip: string;
  rotate: string;
}[] = [
  {
    icon: MonitorPlay,
    title: "feature.watch",
    desc: "feature.watch.desc",
    chip: "bg-honey",
    rotate: "-rotate-1",
  },
  {
    icon: Music2,
    title: "feature.listen",
    desc: "feature.listen.desc",
    chip: "bg-sakura",
    rotate: "rotate-1",
  },
  {
    icon: Gamepad2,
    title: "feature.play",
    desc: "feature.play.desc",
    chip: "bg-sky",
    rotate: "-rotate-1",
  },
];

/** Main stage placeholder for W2; activities land here in W3+. */
export function StagePanel({ code, onlineMembers }: StagePanelProps) {
  const onlineCount = onlineMembers.length;

  return (
    <section className="manga-panel relative flex flex-col overflow-hidden rounded-[2rem]">
      <div className="anime-sunset relative overflow-hidden p-6 text-white sm:p-8">
        <div aria-hidden className="speed-lines absolute inset-0 opacity-50" />
        <div aria-hidden className="halftone-soft absolute right-0 top-0 h-32 w-32 opacity-40" />

        <div className="relative flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <span className="inline-block -rotate-2 rounded-lg border-2 border-ink bg-honey px-2.5 py-1 text-[11px] font-black text-ink shadow-pop-sm">
              {t("room.stage.title")}
            </span>
            <h2 className="title-pop mt-3 text-2xl font-black sm:text-3xl">
              {t("room.stage.placeholder")}
            </h2>
            <p className="mt-2 max-w-md text-xs font-bold text-white [text-shadow:1px_1px_0_rgba(59,35,40,0.5)] sm:text-sm">
              {t("room.stage.placeholderDesc")}
            </p>
          </div>
          <AnimeMascot className="animate-float-soft h-28 w-28 shrink-0 drop-shadow-[4px_4px_0_rgba(59,35,40,0.3)] sm:h-36 sm:w-36" />
        </div>

        <div className="relative mt-5 flex flex-wrap items-center justify-between gap-4 rounded-2xl border-2 border-ink bg-card/95 px-4 py-3 text-ink shadow-pop-sm">
          <div>
            <p className="flex items-center gap-1 text-[11px] font-black text-muted-foreground">
              <Sparkles className="h-3 w-3 text-primary" />
              {t("room.stage.invite")}
            </p>
            <p className="mt-0.5 font-mono text-2xl font-black tracking-[0.3em] text-primary">
              {code}
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <div className="flex -space-x-2">
              {onlineMembers.slice(0, 5).map((m) => (
                <MemberAvatar key={m.userId} member={m} size="sm" />
              ))}
              {onlineCount > 5 && (
                <span className="flex h-8 w-8 items-center justify-center rounded-xl border-2 border-ink bg-secondary text-[10px] font-black">
                  +{onlineCount - 5}
                </span>
              )}
            </div>
            <span className="text-xs font-black text-primary">
              {t("rooms.card.online", { count: onlineCount })}
            </span>
          </div>
        </div>
      </div>

      <div className="relative flex flex-1 flex-col justify-center gap-3 bg-card p-5 sm:p-7">
        <div aria-hidden className="dot-grid pointer-events-none absolute inset-0 opacity-40" />
        <p className="relative text-[11px] font-black tracking-[0.18em] text-muted-foreground">
          {t("room.stage.upcoming")}
        </p>
        <div className="relative grid gap-3 sm:grid-cols-3">
          {UPCOMING.map(({ icon: Icon, title, desc, chip, rotate }) => (
            <div
              key={title}
              className={cn(
                "relative rounded-2xl border-2 border-ink/80 bg-white/90 p-3.5 opacity-90 shadow-pop-sm",
                rotate,
              )}
            >
              <span className="absolute right-2.5 top-2.5 rounded-md border-2 border-ink bg-honey px-1.5 py-0.5 text-[9px] font-black text-ink">
                W3
              </span>
              <span
                className={cn(
                  "flex h-9 w-9 items-center justify-center rounded-xl border-2 border-ink text-ink",
                  chip,
                )}
              >
                <Icon className="h-4 w-4" strokeWidth={2.5} />
              </span>
              <p className="mt-2 text-sm font-black">{t(title)}</p>
              <p className="mt-0.5 text-[10px] font-semibold leading-relaxed text-muted-foreground">
                {t(desc)}
              </p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
