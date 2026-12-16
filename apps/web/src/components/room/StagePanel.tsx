import { getActivityPlugin, type ActivityActionSender } from "@/activities";
import { AnimeMascot } from "@/components/AnimeMascot";
import { MemberAvatar } from "@/components/room/MemberAvatar";
import { t } from "@/i18n";
import type { ChannelEnvelope } from "@/lib/activity-types";
import type { RoomMember } from "@/lib/api";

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

/**
 * Main stage: renders the active foreground activity plugin, or an idle
 * placeholder. All room/activity controls live in RoomManagePanel on the
 * right sidebar (SyncTV-style theater + side panel layout).
 */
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
  const plugin = stage.kind ? getActivityPlugin(stage.kind) : undefined;
  const StageView = plugin?.StageView;
  const stageActive = Boolean(StageView && stage.kind && stage.state != null);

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
                t("room.stage.idleTitle")
              )}
            </h2>
            <p className="mt-2 max-w-md text-xs font-bold text-white [text-shadow:1px_1px_0_rgba(59,35,40,0.5)] sm:text-sm">
              {stageActive ? t("room.stage.placeholderDesc") : t("room.stage.headerSubtitle")}
            </p>
          </div>
          <AnimeMascot className="animate-float-soft h-28 w-28 shrink-0 drop-shadow-[4px_4px_0_rgba(59,35,40,0.3)] sm:h-36 sm:w-36" />
        </div>

        <div className="relative mt-5 flex flex-wrap items-center justify-between gap-4 rounded-2xl border-2 border-ink bg-card/95 px-4 py-3 text-ink shadow-pop-sm">
          <div>
            <p className="text-[11px] font-black text-muted-foreground">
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
          </div>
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
        <div className="relative flex flex-1 flex-col items-center justify-center gap-2.5 bg-card p-8 text-center sm:p-12">
          <div aria-hidden className="dot-grid pointer-events-none absolute inset-0 opacity-40" />
          <AnimeMascot className="animate-float-soft relative h-28 w-28" />
          <p className="relative text-sm font-black">
            {t(canControl ? "rooms.manage.chooseHint" : "activity.idleHint")}
          </p>
          <p className="relative max-w-md text-[11px] font-semibold leading-relaxed text-muted-foreground">
            {t("room.stage.idleDesc")}
          </p>
        </div>
      )}
    </section>
  );
}
