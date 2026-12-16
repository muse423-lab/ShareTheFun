import { useEffect, useRef } from "react";
import { Loader2, MonitorUp, Square } from "lucide-react";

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

  // If the presenter stops capture locally (browser bar / button), tell the server.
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

  async function handleStart() {
    const s = await mesh.beginScreenShare();
    if (!s) return;
    const ok = await sendAction("stage", "start", {});
    if (!ok) mesh.endScreenShare();
  }

  async function handleStop() {
    mesh.endScreenShare();
    await sendAction("stage", "set", { kind: "" });
  }

  if (!presenterId) {
    return (
      <div className="relative flex-1 p-5 sm:p-7">
        <div aria-hidden className="dot-grid pointer-events-none absolute inset-0 opacity-40" />
        <div className="relative flex min-h-40 flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-ink/25 p-6 text-center">
          <MonitorUp className="h-8 w-8 text-primary/70" />
          <p className="text-sm font-bold text-muted-foreground">
            {canControl ? t("screen.start") : t("screen.preparing")}
          </p>
          {canControl && (
            <Button onClick={() => void handleStart()} disabled={mesh.screen.busy}>
              {mesh.screen.busy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <MonitorUp className="h-4 w-4" />
              )}
              {t("screen.start")}
            </Button>
          )}
          {mesh.screen.error && (
            <p role="alert" className="text-[11px] font-bold text-destructive">
              {mesh.screen.error}
            </p>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex-1 p-5 sm:p-7">
      <div className="relative aspect-video w-full overflow-hidden rounded-2xl border-2 border-ink bg-[#140d10] shadow-pop-sm">
        <video
          ref={videoRef}
          className="absolute inset-0 h-full w-full bg-black object-contain"
          muted
          playsInline
          autoPlay
        />

        {!hasVideo && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center text-white">
            <MonitorUp className="h-8 w-8 text-honey" />
            <p className="text-sm font-black">
              {isPresenter
                ? mesh.screen.busy
                  ? t("screen.preparing")
                  : t("screen.connecting")
                : t("screen.connecting")}
            </p>
            <p className="max-w-md text-[11px] font-semibold text-white/60">
              {t("screen.presenting", { name: presenterName })}
            </p>
          </div>
        )}

        <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-2 p-3">
          <span className="max-w-[60%] truncate rounded-full border-2 border-ink bg-honey px-2.5 py-0.5 text-[10px] font-black text-ink">
            {t("feature.screen")}
            {state?.title ? ` · ${state.title}` : ""}
          </span>
          {(isPresenter || canControl) && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void handleStop()}
              className="pointer-events-auto"
            >
              <Square className="h-3.5 w-3.5" />
              {t("screen.stop")}
            </Button>
          )}
        </div>
      </div>

      <p className="relative mt-2 text-[11px] font-bold text-muted-foreground">
        {isPresenter
          ? t("screen.hint.presenter")
          : t("screen.hint.viewer", { name: presenterName })}
      </p>
      {mesh.audioBlocked && (
        <Button
          size="sm"
          variant="secondary"
          className="relative mt-2"
          onClick={mesh.activateAudio}
        >
          {t("voice.activateAudio")}
        </Button>
      )}
    </div>
  );
}
