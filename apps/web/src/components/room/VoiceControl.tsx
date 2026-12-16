import { useEffect, useRef } from "react";
import {
  Headphones,
  Loader2,
  Mic,
  MicOff,
  PhoneOff,
  Volume2,
  VolumeX,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { useMediaMesh } from "@/hooks/useMediaMesh";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

/** Compact voice-channel controls living in the room top bar. */
export function VoiceControl() {
  const mesh = useMediaMesh();
  const { toast } = useToast();
  const { voice } = mesh;
  const lastErrorRef = useRef<string | null>(null);

  useEffect(() => {
    if (voice.error && voice.error !== lastErrorRef.current) {
      toast(voice.error, "error");
      lastErrorRef.current = voice.error;
    }
    if (!voice.error) lastErrorRef.current = null;
  }, [voice.error, toast]);

  if (!voice.joined) {
    return (
      <Button
        size="sm"
        variant="secondary"
        className="h-8 gap-1.5 rounded-full px-3"
        onClick={() => void mesh.joinVoice()}
        disabled={voice.busy}
        title={t("voice.join")}
      >
        {voice.busy ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <Headphones className="h-3.5 w-3.5" />
        )}
        <span className="hidden sm:inline">
          {voice.busy ? t("voice.joining") : t("voice.join")}
        </span>
      </Button>
    );
  }

  return (
    <div className="flex items-center gap-0.5 rounded-full border border-white/10 bg-white/[0.04] p-0.5">
      <span
        className={cn(
          "ml-1.5 mr-0.5 h-2 w-2 shrink-0 rounded-full",
          voice.muted ? "bg-muted-foreground/50" : "animate-pulse bg-mint",
        )}
        title={voice.muted ? t("voice.muted") : t("voice.joined")}
      />
      {mesh.audioBlocked && (
        <Button
          size="sm"
          variant="secondary"
          className="h-7 rounded-full px-2 text-[11px]"
          onClick={mesh.activateAudio}
        >
          {t("voice.activateAudio")}
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon"
        className={cn("h-7 w-7 rounded-full", voice.muted && "text-primary")}
        onClick={mesh.toggleMute}
        title={voice.muted ? t("voice.unmute") : t("voice.mute")}
        aria-label={voice.muted ? t("voice.unmute") : t("voice.mute")}
        aria-pressed={voice.muted}
      >
        {voice.muted ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className={cn("h-7 w-7 rounded-full", voice.deafened && "text-primary")}
        onClick={mesh.toggleDeafen}
        title={voice.deafened ? t("voice.undeafen") : t("voice.deafen")}
        aria-label={voice.deafened ? t("voice.undeafen") : t("voice.deafen")}
        aria-pressed={voice.deafened}
      >
        {voice.deafened ? (
          <VolumeX className="h-3.5 w-3.5" />
        ) : (
          <Volume2 className="h-3.5 w-3.5" />
        )}
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="h-7 w-7 rounded-full hover:text-destructive"
        onClick={mesh.leaveVoice}
        title={t("voice.leave")}
        aria-label={t("voice.leave")}
      >
        <PhoneOff className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}
