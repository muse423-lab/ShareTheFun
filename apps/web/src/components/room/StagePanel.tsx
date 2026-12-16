import { useState } from "react";
import {
  Gamepad2,
  Loader2,
  MonitorPlay,
  MonitorUp,
  Music2,
  Play,
  Sparkles,
  X,
  type LucideIcon,
} from "lucide-react";

import { getActivityPlugin, type ActivityActionSender } from "@/activities";
import { AnimeMascot } from "@/components/AnimeMascot";
import { MemberAvatar } from "@/components/room/MemberAvatar";
import { Button } from "@/components/ui/button";
import { useMediaMesh } from "@/hooks/useMediaMesh";
import { t } from "@/i18n";
import type { ChannelEnvelope } from "@/lib/activity-types";
import type { RoomMember } from "@/lib/api";
import { cn } from "@/lib/utils";

interface StagePanelProps {
  code: string;
  currentUserId: string;
  privateData?: unknown;
  onlineMembers: RoomMember[];
  stage: ChannelEnvelope;
  canControl: boolean;
  serverNow: () => number;
  clockOffset: number;
  clockSynced: boolean;
  sendAction: ActivityActionSender;
}

interface IdleTile {
  icon: LucideIcon;
  title: "feature.watch" | "feature.listen" | "feature.play" | "feature.screen";
  desc: string;
  chip: string;
  rotate: string;
  badge: string;
}

const IDLE_TILES: IdleTile[] = [
  {
    icon: MonitorPlay,
    title: "feature.watch",
    desc: "视频、直播、本地影片，进度毫秒级同步",
    chip: "bg-honey",
    rotate: "-rotate-1",
    badge: "W4",
  },
  {
    icon: Music2,
    title: "feature.listen",
    desc: "后台歌单不停播，边玩边听",
    chip: "bg-sakura",
    rotate: "rotate-1",
    badge: "BGM",
  },
  {
    icon: MonitorUp,
    title: "feature.screen",
    desc: "一个屏幕，全房间实时观看",
    chip: "bg-mint",
    rotate: "rotate-1",
    badge: "W5",
  },
  {
    icon: Gamepad2,
    title: "feature.play",
    desc: "五子棋、你画我猜，插件化活动",
    chip: "bg-sky",
    rotate: "-rotate-1",
    badge: "NEW",
  },
];

/** Main stage: renders the foreground activity plugin or an idle activity picker. */
export function StagePanel({
  code,
  currentUserId,
  privateData,
  onlineMembers,
  stage,
  canControl,
  serverNow,
  clockOffset,
  clockSynced,
  sendAction,
}: StagePanelProps) {
  const onlineCount = onlineMembers.length;
  const mesh = useMediaMesh();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const plugin = stage.kind ? getActivityPlugin(stage.kind) : undefined;
  const StageView = plugin?.StageView;
  const stageActive = Boolean(StageView && stage.kind && stage.state != null);

  async function setStage(kind: string) {
    setPending(true);
    setError(null);
    const res = await sendAction("stage", "set", { kind });
    setPending(false);
    if (!res.ok) setError(res.error ?? t("activity.error.generic"));
  }

  async function handleStartShare() {
    setPending(true);
    setError(null);
    const stream = await mesh.beginScreenShare();
    if (!stream) {
      setPending(false);
      return;
    }
    // Screen sharing takes over the main stage as the active activity.
    const setRes = await sendAction("stage", "set", { kind: "screen" });
    if (!setRes.ok) {
      mesh.endScreenShare();
      setPending(false);
      setError(setRes.error ?? t("activity.error.generic"));
      return;
    }
    const startRes = await sendAction("stage", "start", {});
    if (!startRes.ok) {
      mesh.endScreenShare();
      setError(startRes.error ?? t("activity.error.generic"));
    }
    setPending(false);
  }

  const shownError = error ?? mesh.screen.error;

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
              {stageActive && plugin ? (
                <>
                  {t(plugin.titleKey)} — {stage.updatedBy ?? t("brand.name")}
                </>
              ) : (
                t("room.stage.placeholder")
              )}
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

      {stageActive && StageView && plugin ? (
        <div className="relative flex flex-1 flex-col bg-card">
          <div className="relative flex flex-wrap items-center justify-between gap-2 border-b-2 border-ink/10 px-5 pt-4 sm:px-7">
            <div className="flex items-center gap-2">
              <span className="rounded-lg border-2 border-ink bg-honey px-2 py-0.5 text-[10px] font-black text-ink shadow-pop-sm">
                {t(plugin.titleKey)}
              </span>
              {stage.updatedBy && (
                <span className="text-[11px] font-bold text-muted-foreground">
                  {t("activity.updatedBy", { name: stage.updatedBy })}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {canControl && stage.kind !== "screen" && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleStartShare()}
                  disabled={pending || mesh.screen.busy}
                >
                  {pending || mesh.screen.busy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <MonitorUp className="h-3.5 w-3.5" />
                  )}
                  {t("screen.start")}
                </Button>
              )}
              {canControl && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void setStage("")}
                  disabled={pending}
                >
                  {pending ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <X className="h-3.5 w-3.5" />
                  )}
                  {t("activity.ending")}
                </Button>
              )}
            </div>
          </div>
          {shownError && (
            <p className="px-5 pt-2 text-[11px] font-bold text-destructive sm:px-7">
              {shownError}
            </p>
          )}
          <StageView
            envelope={stage}
            roomCode={code}
            currentUserId={currentUserId}
            privateData={privateData}
            canControl={canControl}
            serverNow={serverNow}
            clockOffset={clockOffset}
            clockSynced={clockSynced}
            sendAction={sendAction}
          />
        </div>
      ) : (
        <div className="relative flex flex-1 flex-col justify-center gap-3 bg-card p-5 sm:p-7">
          <div aria-hidden className="dot-grid pointer-events-none absolute inset-0 opacity-40" />
          <div className="relative flex items-center justify-between gap-2">
            <p className="text-[11px] font-black tracking-[0.18em] text-muted-foreground">
              {canControl ? t("activity.choose") : t("activity.idleHint")}
            </p>
            {shownError && (
              <p className="text-[11px] font-bold text-destructive">{shownError}</p>
            )}
          </div>

          <div className="relative grid gap-3 sm:grid-cols-2">
            {IDLE_TILES.map(({ icon: Icon, title, desc, chip, rotate, badge }) => {
              const isWatch = title === "feature.watch";
              const isScreen = title === "feature.screen";
              const isGames = title === "feature.play";
              return (
                <div
                  key={title}
                  className={cn(
                    "relative flex flex-col rounded-2xl border-2 border-ink/80 bg-white/90 p-3.5 shadow-pop-sm",
                    rotate,
                  )}
                >
                  <span className="absolute right-2.5 top-2.5 rounded-md border-2 border-ink bg-honey px-1.5 py-0.5 text-[9px] font-black text-ink">
                    {badge}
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
                    {desc}
                  </p>
                  {isWatch && canControl && (
                    <Button
                      size="sm"
                      className="mt-3 w-full"
                      disabled={pending}
                      onClick={() => void setStage("watch")}
                    >
                      {pending ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Play className="h-3.5 w-3.5" />
                      )}
                      {t("activity.start.watch")}
                    </Button>
                  )}
                  {isScreen && canControl && (
                    <Button
                      size="sm"
                      variant="secondary"
                      className="mt-3 w-full"
                      disabled={pending || mesh.screen.busy}
                      onClick={() => void handleStartShare()}
                    >
                      {pending || mesh.screen.busy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <MonitorUp className="h-3.5 w-3.5" />
                      )}
                      {t("screen.start")}
                    </Button>
                  )}
                  {isScreen && !canControl && (
                    <p className="mt-2 text-[10px] font-bold text-muted-foreground">
                      {t("activity.controlHint")}
                    </p>
                  )}
                  {isGames && canControl && (
                    <div className="mt-3 flex gap-1.5">
                      <Button
                        size="sm"
                        className="flex-1 px-2"
                        disabled={pending}
                        onClick={() => void setStage("gomoku")}
                      >
                        {t("feature.gomoku")}
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        className="flex-1 px-2"
                        disabled={pending}
                        onClick={() => void setStage("draw")}
                      >
                        {t("feature.draw")}
                      </Button>
                    </div>
                  )}
                  {isGames && !canControl && (
                    <p className="mt-2 text-[10px] font-bold text-muted-foreground">
                      {t("activity.controlHint")}
                    </p>
                  )}
                  {title === "feature.listen" && (
                    <p className="mt-2 text-[10px] font-bold text-primary">
                      {t("activity.audio.keepPlaying")}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
