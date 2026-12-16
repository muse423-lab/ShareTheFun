import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  Check,
  Copy,
  Gamepad2,
  Loader2,
  MonitorPlay,
  MonitorUp,
  Pencil,
  Settings2,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react";

import type { ActivityActionSender } from "@/activities";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { RoomSettingsDialog } from "@/components/room/RoomSettingsDialog";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useToast } from "@/components/ui/toast";
import { useMediaMesh } from "@/hooks/useMediaMesh";
import { t, type MessageKey } from "@/i18n";
import { api, ApiError, type Room } from "@/lib/api";
import type { ChannelEnvelope } from "@/lib/activity-types";
import { cn } from "@/lib/utils";

interface RoomManagePanelProps {
  code: string;
  room: Room;
  canControl: boolean;
  stage: ChannelEnvelope;
  sendAction: ActivityActionSender;
}

interface ActivityChoice {
  kind: "watch" | "draw" | "gomoku";
  labelKey: MessageKey;
  icon: LucideIcon;
}

const ACTIVITY_CHOICES: ActivityChoice[] = [
  { kind: "watch", labelKey: "feature.watch", icon: MonitorPlay },
  { kind: "draw", labelKey: "feature.draw", icon: Pencil },
  { kind: "gomoku", labelKey: "feature.gomoku", icon: Gamepad2 },
];

/**
 * Room management panel shown in the right sidebar of the room page.
 * Holds every control that changes room/activity state: activity switching,
 * screen share, ending the stage activity, room settings and deletion.
 */
export function RoomManagePanel({
  code,
  room,
  canControl,
  stage,
  sendAction,
}: RoomManagePanelProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const mesh = useMediaMesh();

  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const isOwner = room.myRole === "owner";
  const canManageRoom = room.myRole === "owner" || room.myRole === "admin";
  const stageActive = stage.kind !== "";

  const deleteMutation = useMutation({
    mutationFn: () => api.rooms.remove(code),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["rooms"] });
      queryClient.removeQueries({ queryKey: ["room", code] });
      queryClient.removeQueries({ queryKey: ["room-messages", code] });
      toast(t("rooms.delete.done"), "success");
      navigate("/", { replace: true });
    },
    onError: (err) => {
      setError(err instanceof ApiError ? err.message : t("common.error"));
      setDeleteOpen(false);
    },
  });

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      toast(t("room.code.copied"), "success");
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      toast(t("common.error"), "error");
    }
  }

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
    <Card className="relative shrink-0 overflow-hidden p-3">
      <div
        aria-hidden
        className="halftone pointer-events-none absolute -right-4 -top-4 h-16 w-16 rounded-full opacity-25"
      />

      <div className="relative flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-black">
          <Settings2 className="h-4 w-4 text-primary" />
          {t("rooms.manage.title")}
        </h3>
        <button
          type="button"
          onClick={() => void handleCopy()}
          title={t("room.code.copy")}
          className="inline-flex cursor-pointer items-center gap-1 rounded-lg border-2 border-ink bg-white px-2 py-0.5 font-mono text-[11px] font-black tracking-widest text-primary shadow-pop-sm transition-transform hover:-translate-y-0.5"
        >
          {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
          {code}
        </button>
      </div>

      <div className="relative mt-2.5">
        <p className="text-[10px] font-black tracking-[0.16em] text-muted-foreground">
          {t("rooms.manage.activities")}
        </p>
        {canControl ? (
          <div className="mt-1.5 grid grid-cols-2 gap-1.5">
            {ACTIVITY_CHOICES.map(({ kind, labelKey, icon: Icon }) => {
              const active = stage.kind === kind;
              return (
                <Button
                  key={kind}
                  type="button"
                  size="sm"
                  variant={active ? "secondary" : "outline"}
                  className={cn("justify-start gap-1.5 px-2.5", active && "shadow-pop-sm")}
                  disabled={pending || active}
                  onClick={() => void setStage(kind)}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {t(labelKey)}
                </Button>
              );
            })}
            <Button
              type="button"
              size="sm"
              variant={stage.kind === "screen" ? "secondary" : "outline"}
              className="justify-start gap-1.5 px-2.5"
              disabled={pending || mesh.screen.busy || stage.kind === "screen"}
              onClick={() => void handleStartShare()}
            >
              {pending || mesh.screen.busy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <MonitorUp className="h-3.5 w-3.5" />
              )}
              {t("screen.start")}
            </Button>
            {stageActive && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="col-span-2 justify-center gap-1.5"
                disabled={pending}
                onClick={() => void setStage("")}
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
        ) : (
          <p className="mt-1.5 text-[11px] font-semibold text-muted-foreground">
            {t("rooms.manage.onlyControllers")}
          </p>
        )}
        {shownError && (
          <p role="alert" className="mt-2 text-[11px] font-bold text-destructive">
            {shownError}
          </p>
        )}
      </div>

      {canManageRoom && (
        <div className="relative mt-2.5 border-t-2 border-ink/10 pt-2.5">
          <p className="text-[10px] font-black tracking-[0.16em] text-muted-foreground">
            {t("rooms.manage.settings")}
          </p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setSettingsOpen(true)}
            >
              <Settings2 className="h-3.5 w-3.5" />
              {t("rooms.manage.edit")}
            </Button>
            {isOwner && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={() => setDeleteOpen(true)}
              >
                <Trash2 className="h-3.5 w-3.5" />
                {t("rooms.manage.delete")}
              </Button>
            )}
          </div>
        </div>
      )}

      <RoomSettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} room={room} />
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t("rooms.delete.title")}
        description={t("rooms.delete.desc")}
        confirmLabel={t("rooms.delete.confirm")}
        danger
        pending={deleteMutation.isPending}
        onConfirm={() => deleteMutation.mutate()}
      />
    </Card>
  );
}
