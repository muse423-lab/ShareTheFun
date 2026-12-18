import { useEffect, useRef } from "react";
import { MonitorPlay } from "lucide-react";

import { VoiceControl } from "@/components/room/VoiceControl";
import { cn } from "@/lib/utils";

import { getActivityPlugin, type ActivityActionSender } from "@/activities";
import { t } from "@/i18n";
import type { ChannelEnvelope } from "@/lib/activity-types";

interface StagePanelProps {
  code: string;
  currentUserId: string;
  privateData?: unknown;
  stage: ChannelEnvelope;
  canControl: boolean;
  serverNow: () => number;
  clockOffset: number;
  clockSynced: boolean;
  sendAction: ActivityActionSender;
}

/**
 * Main theater surface: renders the active foreground activity plugin or a
 * clean idle placeholder. All room/activity controls live in the right
 * sidebar's management tab (theater stage + side panel layout).
 */
export function StagePanel({
  code,
  currentUserId,
  privateData,
  stage,
  canControl,
  serverNow,
  clockOffset,
  clockSynced,
  sendAction,
}: StagePanelProps) {
  const plugin = stage.kind ? getActivityPlugin(stage.kind) : undefined;
  const StageView = plugin?.StageView;
  const stageActive = Boolean(StageView && stage.kind && stage.state != null);
  const sectionRef = useRef<HTMLElement | null>(null);

  // The room is empty/idle: make sure no video or audio keeps playing.
  useEffect(() => {
    if (stageActive) return;
    sectionRef.current
      ?.querySelectorAll<HTMLMediaElement>("video, audio")
      .forEach((media) => {
        try {
          media.pause();
        } catch {
          // ignore
        }
      });
  }, [stageActive]);

  return (
    <section
      ref={sectionRef}
      data-stf-stage
      className="force-dark relative flex h-full min-h-[420px] flex-col overflow-hidden rounded-2xl border border-white/8 bg-[#0a0a12] shadow-card lg:min-h-0"
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(640px_320px_at_50%_32%,var(--stf-glow-1),transparent_72%)]"
      />
      {stageActive && StageView && plugin ? (
        <>
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-white/8 px-4 py-2.5 sm:px-5">
            <div className="flex items-center gap-2">
              <span className="h-1.5 w-1.5 rounded-full bg-primary" />
              <span className="text-xs font-semibold text-foreground">
                {t(plugin.titleKey)}
              </span>
              {stage.updatedBy && (
                <span className="text-[11px] text-muted-foreground">
                  · {t("activity.updatedBy", { name: stage.updatedBy })}
                </span>
              )}
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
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
        </>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-white/8 bg-white/[0.04] text-primary">
            <MonitorPlay className="h-6 w-6" />
          </span>
          <p className="text-base font-bold text-foreground">{t("room.stage.idleTitle")}</p>
          <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
            {t(canControl ? "rooms.manage.chooseHint" : "activity.idleHint")}
          </p>
          <p className="max-w-sm text-[11px] leading-relaxed text-muted-foreground/60">
            {t("room.stage.idleDesc")}
          </p>
        </div>
      )}
      <div
        className={cn(
          "pointer-events-none absolute right-3 z-30 lg:hidden",
          stage.kind === "listen" || stage.kind === "watch" ? "bottom-24" : "bottom-3",
        )}
      >
        <div className="pointer-events-auto">
          <VoiceControl />
        </div>
      </div>
    </section>
  );
}
