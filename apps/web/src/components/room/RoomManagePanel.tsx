import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  ChevronDown,
  Gamepad2,
  Headphones,
  Loader2,
  MonitorPlay,
  MonitorUp,
  Settings2,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react";

import type { ActivityActionSender } from "@/activities";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { GamePickerDialog } from "@/components/room/GamePickerDialog";
import { RoomFilesPanel } from "@/components/room/RoomFilesPanel";
import { RoomSettingsDialog } from "@/components/room/RoomSettingsDialog";
import { Button } from "@/components/ui/button";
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
  kind: "watch" | "listen" | "play";
  labelKey: MessageKey;
  icon: LucideIcon;
}

const ACTIVITY_CHOICES: ActivityChoice[] = [
  { kind: "watch", labelKey: "feature.watch", icon: MonitorPlay },
  { kind: "listen", labelKey: "feature.listen", icon: Headphones },
  { kind: "play", labelKey: "feature.play", icon: Gamepad2 },
];

/**
 * Management tab content: every control that changes room/activity state
 * (activity switching, screen share, ending the stage activity, room settings
 * and deletion). Lives in the right sidebar of the room page.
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
  const [activityCollapsed, setActivityCollapsed] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [gamePickerOpen, setGamePickerOpen] = useState(false);

  const isOwner = room.myRole === "owner";
  const canManageRoom = room.myRole === "owner" || room.myRole === "admin";
  const stageActive = stage.kind !== "";
  const GAME_TITLES: Record<string, MessageKey> = {
    gomoku: "feature.gomoku",
    draw: "feature.draw",
    xiangqi: "feature.xiangqi",
    weiqi: "feature.weiqi",
    doudizhu: "feature.doudizhu",
  };
  const gameActive = stage.kind in GAME_TITLES;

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
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="flex items-center gap-2 text-sm font-bold text-foreground">
            <Settings2 className="h-4 w-4 text-primary" />
            {t("rooms.manage.title")}
          </h3>
          {room.myRole && (
            <span
              className={cn(
                "rounded-md px-2 py-0.5 text-[10px] font-semibold",
                room.myRole === "owner"
                  ? "bg-primary/15 text-primary"
                  : room.myRole === "admin"
                    ? "bg-sky/15 text-sky"
                    : "bg-white/[0.06] text-muted-foreground",
              )}
            >
              {t(
                room.myRole === "owner"
                  ? "room.members.owner"
                  : room.myRole === "admin"
                    ? "room.members.admin"
                    : "rooms.card.member",
              )}
            </span>
          )}
        </div>
        {canManageRoom && (
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 gap-1.5 px-2.5"
              onClick={() => setSettingsOpen(true)}
            >
              <Settings2 className="h-3.5 w-3.5" />
              {t("rooms.manage.edit")}
            </Button>
            {isOwner && (
              <Button
                type="button"
                size="sm"
                variant="destructive"
                className="h-8 gap-1.5 px-2.5"
                onClick={() => setDeleteOpen(true)}
              >
                <Trash2 className="h-3.5 w-3.5" />
                {t("rooms.manage.delete")}
              </Button>
            )}
          </div>
        )}
      </div>

      <section data-stf-activity-section className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <p className="text-[11px] font-semibold tracking-wider text-muted-foreground">
            {t("rooms.manage.activities")}
          </p>
          <button
            type="button"
            aria-expanded={!activityCollapsed}
            aria-controls="room-activity-controls"
            aria-label={
              activityCollapsed
                ? t("rooms.manage.activitiesExpand")
                : t("rooms.manage.activitiesCollapse")
            }
            title={
              activityCollapsed
                ? t("rooms.manage.activitiesExpand")
                : t("rooms.manage.activitiesCollapse")
            }
            onClick={() => setActivityCollapsed((v) => !v)}
            className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground"
          >
            <ChevronDown
              className={cn(
                "h-3.5 w-3.5 transition-transform duration-200",
                activityCollapsed && "-rotate-90",
              )}
            />
          </button>
        </div>
        {!activityCollapsed && (
          <div id="room-activity-controls" className="flex flex-col gap-2">
        {canControl ? (
          <>
            {gameActive && (
              <p className="text-[11px] text-muted-foreground">
                {t("games.current", {
                  name: t(GAME_TITLES[stage.kind] ?? "feature.play"),
                })}
              </p>
            )}
            <div className="grid grid-cols-2 gap-2">
              {ACTIVITY_CHOICES.map(({ kind, labelKey, icon: Icon }) => {
                const isPlay = kind === "play";
                const active = isPlay ? gameActive : stage.kind === kind;
                return (
                  <Button
                    key={kind}
                    type="button"
                    size="sm"
                    variant="outline"
                    className={cn(
                      "h-9 justify-start gap-2 px-3 text-[13px]",
                      active &&
                        "border-primary/50 bg-primary/15 text-primary hover:bg-primary/20",
                    )}
                    disabled={pending || (!isPlay && active)}
                    onClick={() => {
                      if (isPlay) {
                        setGamePickerOpen(true);
                      } else {
                        void setStage(kind);
                      }
                    }}
                  >
                    <Icon className="h-4 w-4" />
                    {t(labelKey)}
                  </Button>
                );
              })}
              <Button
                type="button"
                size="sm"
                variant="outline"
                className={cn(
                  "h-9 justify-start gap-2 px-3 text-[13px]",
                  stage.kind === "screen" &&
                    "border-primary/50 bg-primary/15 text-primary hover:bg-primary/20",
                )}
                disabled={pending || mesh.screen.busy || stage.kind === "screen"}
                onClick={() => void handleStartShare()}
              >
                {pending || mesh.screen.busy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <MonitorUp className="h-4 w-4" />
                )}
                {t("screen.start")}
              </Button>
              {stageActive && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="col-span-2 h-9 justify-center gap-1.5"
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
          </>
        ) : (
          <p className="rounded-xl border border-white/8 bg-white/[0.03] px-3 py-2.5 text-xs text-muted-foreground">
            {t("rooms.manage.onlyControllers")}
          </p>
        )}
        {shownError && (
          <p role="alert" className="text-xs font-medium text-[#ffc3d2]">
            {shownError}
          </p>
        )}
          </div>
        )}
      </section>

      <RoomFilesPanel code={code} canControl={canControl} stage={stage} sendAction={sendAction} />

      <RoomSettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} room={room} />
      <GamePickerDialog
        open={gamePickerOpen}
        onOpenChange={setGamePickerOpen}
        pending={pending}
        currentKind={gameActive ? stage.kind : undefined}
        onPick={(kind) => {
          setGamePickerOpen(false);
          void setStage(kind);
        }}
      />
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
    </div>
  );
}
