import { useEffect, useRef } from "react";
import { MonitorUp, Square } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useMediaMesh } from "@/hooks/useMediaMesh";
import { t } from "@/i18n";
import type { ScreenState } from "@/lib/activity-types";
import type { ActivityViewProps } from "@/activities/types";

export function ScreenActivityView({ envelope, canControl, sendAction }: ActivityViewProps) {
  const mesh = useMediaMesh();
  const state = envelope.state as ScreenState | null;
  const presenterId = state?.presenterId ?? "";
  const presenterName = state?.presenterName ?? "";
  const isPresenter = Boolean(presenterId) && presenterId === mesh.myUserId;

  const remoteStream =
    presenterId && !isPresenter ? (mesh.remoteStreams[presenterId] ?? null) : null;
  const stream = isPresenter ? mesh.screen.stream : remoteStream;
  const tracksKey = stream
    ? stream
        .getTracks()
        .map((tr) => `${tr.id}:${tr.kind}:${tr.readyState}`)
        .join(",")
    : "";
  const hasVideo = Boolean(stream?.getVideoTracks().some((tr) => tr.readyState === "live"));

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stoppedSentRef = useRef(false);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.srcObject !== stream) el.srcObject = stream;
    if (stream) {
      const played = el.play();
      if (played && typeof played.catch === "function") played.catch(() => {});
    }
    return () => {
      el.srcObject = null;
    };
  }, [stream, tracksKey]);

  // If the presenter stops capture locally (browser bar), tell the server to end the activity.
  useEffect(() => {
    if (isPresenter && presenterId && !mesh.screen.sharing && !mesh.screen.busy) {
      if (!stoppedSentRef.current) {
        stoppedSentRef.current = true;
        void sendAction("stage", "set", { kind: "" });
      }
    } else if (mesh.screen.sharing) {
      stoppedSentRef.current = false;
    }
  }, [isPresenter, presenterId, mesh.screen.sharing, mesh.screen.busy, sendAction]);

  async function handleStop() {
    mesh.endScreenShare();
    await sendAction("stage", "set", { kind: "" });
  }

  if (!presenterId) {
    return (
      <div className="flex h-full min-h-[360px] flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-white/8 bg-white/[0.04] text-primary">
          <MonitorUp className="h-6 w-6" />
        </span>
        <p className="text-sm text-muted-foreground">{t("screen.preparing")}</p>
      </div>
    );
  }

  return (
    <div className="force-dark relative h-full min-h-[360px] w-full overflow-hidden bg-stage-dark">
      <video
        ref={videoRef}
        poster="/poster.svg"
        className="absolute inset-0 h-full w-full object-contain"
        muted
        playsInline
        autoPlay
      />

      {!hasVideo && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 p-4 text-center text-white">
          <MonitorUp className="h-9 w-9 text-primary" />
          <p className="text-sm font-semibold">{t("screen.connecting")}</p>
          <p className="max-w-md text-xs text-white/55">
            {t("screen.presenting", { name: presenterName })}
          </p>
        </div>
      )}

      <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-start justify-between gap-2 p-3">
        <span className="inline-flex max-w-[60%] items-center gap-1.5 truncate rounded-md border border-white/10 bg-black/55 px-2 py-0.5 text-[11px] font-medium text-white/90">
          <span>{t("feature.screen")}</span>
          {state?.title ? <span className="truncate">{state.title}</span> : null}
        </span>
        {(isPresenter || canControl) && (
          <Button
            size="sm"
            variant="destructive"
            onClick={() => void handleStop()}
            className="pointer-events-auto bg-black/60"
          >
            <Square className="h-3.5 w-3.5" />
            {t("screen.stop")}
          </Button>
        )}
      </div>

      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex flex-wrap items-center gap-2 p-3">
        <p className="max-w-[70%] rounded-md border border-white/10 bg-black/55 px-2 py-1 text-[11px] text-white/75">
          {isPresenter
            ? t("screen.hint.presenter")
            : t("screen.hint.viewer", { name: presenterName })}
        </p>
        {mesh.audioBlocked && (
          <Button
            size="sm"
            variant="secondary"
            className="pointer-events-auto"
            onClick={mesh.activateAudio}
          >
            {t("voice.activateAudio")}
          </Button>
        )}
        <span className="text-[11px] text-white/45 lg:hidden">
          {t("common.desktopRecommended")}
        </span>
      </div>
    </div>
  );
}
