import {
  AlertCircle,
  AudioLines,
  Headphones,
  Loader2,
  Mic,
  MicOff,
  PhoneOff,
  Volume2,
  VolumeX,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useMediaMesh } from "@/hooks/useMediaMesh";
import { t } from "@/i18n";

/** Always-on voice channel controls: join (default muted), mute, deafen, leave. */
export function VoiceBar() {
  const mesh = useMediaMesh();
  const { voice } = mesh;

  return (
    <Card className="relative shrink-0 overflow-hidden p-3">
      <div className="relative flex flex-wrap items-center gap-2">
        <span className="flex items-center gap-1.5 text-sm font-black">
          <AudioLines className="h-4 w-4 text-primary" />
          {t("voice.title")}
        </span>

        {voice.joined ? (
          <>
            <span className="inline-flex items-center gap-1.5 rounded-full border-2 border-ink bg-white px-2 py-0.5 text-[10px] font-black text-ink">
              <span
                className={
                  voice.muted
                    ? "h-2 w-2 rounded-full bg-muted-foreground/50"
                    : "h-2 w-2 animate-pulse rounded-full bg-mint"
                }
              />
              {voice.muted ? t("voice.muted") : t("voice.joined")}
            </span>
            <div className="ml-auto flex items-center gap-1.5">
              <Button
                size="icon"
                variant={voice.muted ? "default" : "outline"}
                className="h-9 w-9"
                onClick={mesh.toggleMute}
                title={voice.muted ? t("voice.unmute") : t("voice.mute")}
                aria-label={voice.muted ? t("voice.unmute") : t("voice.mute")}
                aria-pressed={voice.muted}
              >
                {voice.muted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
              </Button>
              <Button
                size="icon"
                variant={voice.deafened ? "default" : "outline"}
                className="h-9 w-9"
                onClick={mesh.toggleDeafen}
                title={voice.deafened ? t("voice.undeafen") : t("voice.deafen")}
                aria-label={voice.deafened ? t("voice.undeafen") : t("voice.deafen")}
                aria-pressed={voice.deafened}
              >
                {voice.deafened ? (
                  <VolumeX className="h-4 w-4" />
                ) : (
                  <Volume2 className="h-4 w-4" />
                )}
              </Button>
              <Button
                size="icon"
                variant="outline"
                className="h-9 w-9"
                onClick={mesh.leaveVoice}
                title={t("voice.leave")}
                aria-label={t("voice.leave")}
              >
                <PhoneOff className="h-4 w-4" />
              </Button>
            </div>
          </>
        ) : (
          <Button
            size="sm"
            className="ml-auto"
            onClick={() => void mesh.joinVoice()}
            disabled={voice.busy}
          >
            {voice.busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Headphones className="h-3.5 w-3.5" />
            )}
            {voice.busy ? t("voice.joining") : t("voice.join")}
          </Button>
        )}
      </div>

      {!voice.joined && (
        <p className="relative mt-1.5 text-[10px] font-semibold text-muted-foreground">
          {t("voice.defaultMuted")}
        </p>
      )}

      {(voice.error || mesh.audioBlocked) && (
        <div className="relative mt-2 flex flex-wrap items-center gap-2">
          {voice.error && (
            <p
              role="alert"
              className="flex items-center gap-1 text-[11px] font-bold text-destructive"
            >
              <AlertCircle className="h-3.5 w-3.5" />
              {voice.error}
            </p>
          )}
          {mesh.audioBlocked && (
            <Button size="sm" variant="secondary" onClick={mesh.activateAudio}>
              {t("voice.activateAudio")}
            </Button>
          )}
        </div>
      )}
    </Card>
  );
}
