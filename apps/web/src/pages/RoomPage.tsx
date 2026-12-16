import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowLeft,
  Ghost,
  Hash,
  Loader2,
  Lock,
  LogOut,
  RefreshCw,
  Users,
} from "lucide-react";

import { AnimeMascot } from "@/components/AnimeMascot";
import { AnimeSky } from "@/components/AnimeSky";
import { BrandLogo } from "@/components/BrandLogo";
import { AudioBar } from "@/components/room/AudioBar";
import { ChatPanel, StatusPill } from "@/components/room/ChatPanel";
import { RoomManagePanel } from "@/components/room/RoomManagePanel";
import { VoiceBar } from "@/components/room/VoiceBar";
import { MembersPanel } from "@/components/room/MembersPanel";
import { StagePanel } from "@/components/room/StagePanel";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FileMeshProvider } from "@/hooks/useFileMesh";
import { MediaMeshProvider, useMediaMesh } from "@/hooks/useMediaMesh";
import { useRoomRealtime } from "@/hooks/useRoomRealtime";
import { t } from "@/i18n";
import { api, ApiError, type Room, type RoomDetail, type RoomMember } from "@/lib/api";
import { useAuthStore } from "@/stores/auth";

export default function RoomPage() {
  const params = useParams();
  const code = (params.code ?? "").trim().toUpperCase();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const user = useAuthStore((s) => s.user);

  const {
    state,
    status,
    detail,
    detailLoading,
    detailError,
    isMember,
    messagesLoading,
    refetchDetail,
    sendChatMessage,
    sendReaction,
    sendRecall,
    sendAction,
    getServerNow,
    clockOffset,
    clockSynced,
    subscribe,
    sendSignal,
  } = useRoomRealtime(code);

  const [copied, setCopied] = useState(false);
  const [leaveConfirmOpen, setLeaveConfirmOpen] = useState(false);

  const joinMutation = useMutation<RoomDetail, Error, string | undefined>({
    mutationFn: (password) => api.rooms.join(code, password),
    onSuccess: (data) => {
      queryClient.setQueryData(["room", code], data);
      void queryClient.invalidateQueries({ queryKey: ["room-messages", code] });
      void queryClient.invalidateQueries({ queryKey: ["rooms"] });
    },
  });

  const leaveMutation = useMutation({
    mutationFn: () => api.rooms.leave(code),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["rooms"] });
      queryClient.removeQueries({ queryKey: ["room", code] });
      queryClient.removeQueries({ queryKey: ["room-messages", code] });
      navigate("/", { replace: true });
    },
  });

  useEffect(() => {
    if (!state.deleted) return;
    toast(t("room.deleted"), "info");
    void queryClient.invalidateQueries({ queryKey: ["rooms"] });
    queryClient.removeQueries({ queryKey: ["room", code] });
    queryClient.removeQueries({ queryKey: ["room-messages", code] });
    navigate("/", { replace: true });
  }, [state.deleted, code, navigate, queryClient, toast]);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      toast(t("room.code.copied"), "success");
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard unavailable; no-op
    }
  }

  const joinError =
    joinMutation.error instanceof ApiError
      ? joinMutation.error.message
      : joinMutation.error
        ? t("common.error")
        : null;

  // ---- Non-member / error states ----

  if (detailLoading) {
    return (
      <RoomShell>
        <Card className="flex flex-col items-center gap-3 px-8 py-10">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
          <p className="text-xs font-bold tracking-widest text-muted-foreground">
            {t("common.loading")}
          </p>
        </Card>
      </RoomShell>
    );
  }

  if (detailError) {
    if (detailError instanceof ApiError && detailError.status === 404) {
      return (
        <RoomShell>
          <Card className="relative w-full max-w-md overflow-hidden p-8 text-center">
            <Ghost className="mx-auto h-10 w-10 text-primary" />
            <h1 className="mt-3 text-2xl font-black">{t("room.notFound.title")}</h1>
            <p className="mt-1.5 text-sm font-semibold text-muted-foreground">
              {t("room.notFound.desc")}
            </p>
            <Button asChild className="mt-5">
              <Link to="/">{t("room.notFound.back")}</Link>
            </Button>
          </Card>
        </RoomShell>
      );
    }
    if (detailError instanceof ApiError && detailError.status === 403) {
      return (
        <RoomEntryCard
          title={t("room.privateGate.title")}
          desc={t("room.privateGate.desc")}
          pending={joinMutation.isPending}
          error={joinError}
          onSubmit={(password) => joinMutation.mutate(password)}
        />
      );
    }
    return (
      <RoomShell>
        <Card className="w-full max-w-md p-8 text-center">
          <AlertCircle className="mx-auto h-10 w-10 text-destructive" />
          <h1 className="mt-3 text-xl font-black">
            {detailError instanceof ApiError ? detailError.message : t("common.error")}
          </h1>
          <div className="mt-5 flex justify-center gap-2.5">
            <Button variant="outline" onClick={() => void refetchDetail()}>
              <RefreshCw className="h-4 w-4" />
              {t("common.retry")}
            </Button>
            <Button asChild>
              <Link to="/">{t("room.notFound.back")}</Link>
            </Button>
          </div>
        </Card>
      </RoomShell>
    );
  }

  if (!detail) return null;

  if (!isMember) {
    return (
      <RoomEntryCard
        room={detail.room}
        title={t("room.preview.title")}
        desc={t("room.preview.desc")}
        pending={joinMutation.isPending}
        error={joinError}
        onSubmit={(password) => joinMutation.mutate(password)}
      />
    );
  }

  if (!user) return null;

  // ---- Member room view ----

  const room = state.room ?? detail.room;
  const members = state.hydrated ? state.members : detail.members;
  const online: Record<string, true> = state.hydrated
    ? state.online
    : Object.fromEntries(
        detail.members.filter((m) => m.online).map((m) => [m.userId, true as const]),
      );
  const onlineList = members.filter((m) => online[m.userId]);
  const myMember = members.find((m) => m.userId === user.id);
  const canControl =
    room.myRole === "owner" || room.myRole === "admin" || Boolean(myMember?.isController);

  function handleLeave() {
    setLeaveConfirmOpen(true);
  }

  return (
    <>
      <MediaMeshProvider
        myUserId={user.id}
        online={online}
        sendSignal={sendSignal}
        subscribe={subscribe}
      >
        <FileMeshProvider myUserId={user.id} sendSignal={sendSignal} subscribe={subscribe}>
          <MemberRoomView
        code={code}
        room={room}
        members={members}
        online={online}
        onlineList={onlineList}
        canControl={canControl}
        user={user}
        stage={state.stage}
        audio={state.audio}
        privateData={state.privateData}
        messages={state.messages}
        status={status}
        messagesLoading={messagesLoading}
        sendChatMessage={sendChatMessage}
        sendReaction={sendReaction}
        sendRecall={sendRecall}
        sendAction={sendAction}
        serverNow={getServerNow}
        clockOffset={clockOffset}
        clockSynced={clockSynced}
        copied={copied}
        onCopy={() => void handleCopy()}
        onLeave={handleLeave}
        leaving={leaveMutation.isPending}
            onBack={() => navigate("/")}
          />
        </FileMeshProvider>
      </MediaMeshProvider>
      <ConfirmDialog
        open={leaveConfirmOpen}
        onOpenChange={setLeaveConfirmOpen}
        title={t("room.leave")}
        description={t(
          room.myRole === "owner" ? "room.leave.ownerConfirm" : "room.leave.confirm",
        )}
        confirmLabel={t("common.confirm")}
        cancelLabel={t("common.cancel")}
        pending={leaveMutation.isPending}
        onConfirm={() => {
          setLeaveConfirmOpen(false);
          leaveMutation.mutate();
        }}
      />
    </>
  );
}

interface MemberRoomViewProps {
  code: string;
  room: Room;
  members: RoomMember[];
  online: Record<string, true>;
  onlineList: RoomMember[];
  canControl: boolean;
  user: { id: string; displayName: string; username: string };
  stage: RoomState["stage"];
  audio: RoomState["audio"];
  privateData: RoomState["privateData"];
  messages: RoomState["messages"];
  status: ReturnType<typeof useRoomRealtime>["status"];
  messagesLoading: boolean;
  sendChatMessage: ReturnType<typeof useRoomRealtime>["sendChatMessage"];
  sendReaction: ReturnType<typeof useRoomRealtime>["sendReaction"];
  sendRecall: ReturnType<typeof useRoomRealtime>["sendRecall"];
  sendAction: ReturnType<typeof useRoomRealtime>["sendAction"];
  serverNow: () => number;
  clockOffset: number;
  clockSynced: boolean;
  copied: boolean;
  onCopy: () => void;
  onLeave: () => void;
  leaving: boolean;
  onBack: () => void;
}

type RoomState = ReturnType<typeof useRoomRealtime>["state"];

function MemberRoomView({
  code,
  room,
  members,
  online,
  onlineList,
  canControl,
  user,
  stage,
  audio,
  privateData,
  messages,
  status,
  messagesLoading,
  sendChatMessage,
  sendReaction,
  sendRecall,
  sendAction,
  serverNow,
  clockOffset,
  clockSynced,
  copied,
  onCopy,
  onLeave,
  leaving,
  onBack,
}: MemberRoomViewProps) {
  const { speaking, screen, endScreenShare } = useMediaMesh();
  const prevStageKindRef = useRef(stage.kind);

  // Stop local screen capture when the stage transitions away from "screen".
  // (Only transitions out of screen count, so startup from idle/watch while
  // the share is being negotiated and StrictMode remounts never cancel it.)
  useEffect(() => {
    const prev = prevStageKindRef.current;
    prevStageKindRef.current = stage.kind;
    if (prev === "screen" && stage.kind !== "screen" && screen.sharing) {
      endScreenShare();
    }
  }, [stage.kind, screen.sharing, endScreenShare]);

  return (
    <div className="anime-backdrop relative min-h-screen overflow-x-hidden">
      <AnimeSky />

      <header className="sticky top-0 z-30 border-b-[2.5px] border-ink bg-[#fff8f0]/90 backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-[1700px] items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <Button
              variant="outline"
              size="icon"
              onClick={onBack}
              aria-label={t("room.back")}
              className="shrink-0"
            >
              <ArrowLeft className="h-4 w-4" />
            </Button>
            <div className="min-w-0">
              <h1 className="truncate text-base font-black leading-tight sm:text-lg">
                {room.name}
              </h1>
              <div className="flex items-center gap-1.5 text-[10px] font-bold text-muted-foreground">
                <span>
                  {room.visibility === "public"
                    ? t("rooms.card.public")
                    : t("rooms.card.private")}
                </span>
                <span>·</span>
                <span className="truncate">{t("rooms.card.owner", { name: room.ownerName })}</span>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onCopy}
              title={t("room.code.copy")}
              className="hidden cursor-pointer items-center gap-1.5 rounded-xl border-2 border-ink bg-white px-3 py-1.5 font-mono text-xs font-black tracking-widest text-primary shadow-pop-sm transition-transform hover:-translate-y-0.5 sm:inline-flex"
            >
              <Hash className="h-3.5 w-3.5" />
              {copied ? t("room.code.copied") : code}
            </button>
            <StatusPill status={status} />
            <Button variant="outline" size="sm" onClick={onLeave} disabled={leaving}>
              {leaving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <LogOut className="h-3.5 w-3.5" />
              )}
              <span className="hidden sm:inline">{t("room.leave")}</span>
            </Button>
          </div>
        </div>
      </header>

      <main className="relative z-10 mx-auto grid max-w-[1700px] gap-6 px-4 py-5 sm:px-6 lg:grid-cols-[minmax(0,1fr)_430px] lg:px-8">
        <div className="flex min-w-0 flex-col gap-5">
          <StagePanel
            code={code}
            currentUserId={user.id}
            privateData={
              stage.kind && privateData.stage?.kind === stage.kind ? privateData.stage.data : undefined
            }
            onlineMembers={onlineList}
            stage={stage}
            canControl={canControl}
            serverNow={serverNow}
            clockOffset={clockOffset}
            clockSynced={clockSynced}
            sendAction={sendAction}
          />
          <AudioBar
            envelope={audio}
            roomCode={code}
            currentUserId={user.id}
            canControl={canControl}
            serverNow={serverNow}
            clockOffset={clockOffset}
            clockSynced={clockSynced}
            sendAction={sendAction}
          />
        </div>

        <aside className="flex flex-col gap-4 lg:sticky lg:top-20 lg:h-[calc(100vh-6.5rem)]">
          <RoomManagePanel
            code={code}
            room={room}
            canControl={canControl}
            stage={stage}
            sendAction={sendAction}
          />
          <VoiceBar />
          <MembersPanel
            members={members}
            online={online}
            currentUserId={user.id}
            speaking={speaking}
          />
          <ChatPanel
            messages={messages}
            currentUserId={user.id}
            status={status}
            loading={messagesLoading}
            onSend={sendChatMessage}
            onReact={sendReaction}
            onRecall={sendRecall}
          />
        </aside>
      </main>
    </div>
  );
}

function RoomShell({ children }: { children: ReactNode }) {
  return (
    <div className="anime-backdrop relative flex min-h-screen flex-col items-center justify-center overflow-hidden px-4 py-10">
      <AnimeSky />
      <BrandLogo className="relative z-10 mb-6" />
      <div className="relative z-10 flex w-full justify-center">{children}</div>
    </div>
  );
}

interface RoomEntryCardProps {
  room?: Room;
  title: string;
  desc: string;
  pending: boolean;
  error: string | null;
  onSubmit: (password: string | undefined) => void;
}

function RoomEntryCard({ room, title, desc, pending, error, onSubmit }: RoomEntryCardProps) {
  const [password, setPassword] = useState("");
  const needsPassword = room ? room.hasPassword : true;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    onSubmit(needsPassword ? password : undefined);
  }

  return (
    <RoomShell>
      <Card className="relative w-full max-w-lg overflow-hidden p-6 sm:p-8">
        <div
          aria-hidden
          className="halftone pointer-events-none absolute right-0 top-0 h-24 w-24 rounded-bl-3xl opacity-30"
        />
        <div className="relative flex flex-col items-center text-center">
          <AnimeMascot className="animate-float-soft h-28 w-28" />
          <h1 className="mt-3 text-2xl font-black tracking-tight">{title}</h1>
          <p className="mt-1.5 text-sm font-semibold text-muted-foreground">{desc}</p>
        </div>

        {room && (
          <div className="relative mt-5 rounded-2xl border-2 border-ink bg-secondary/60 px-4 py-3 text-center shadow-pop-sm">
            <p className="text-base font-black">{room.name}</p>
            {room.description && (
              <p className="mt-0.5 text-xs font-semibold text-muted-foreground">
                {room.description}
              </p>
            )}
            <p className="mt-2 font-mono text-xl font-black tracking-[0.3em] text-primary">
              {room.code}
            </p>
            <div className="mt-1.5 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px] font-bold text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <Users className="h-3.5 w-3.5" />
                {t("rooms.card.members", { count: room.memberCount, max: room.maxMembers })}
              </span>
              <span>{t("rooms.card.owner", { name: room.ownerName })}</span>
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="relative mt-5 flex flex-col gap-3.5">
          {needsPassword && (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="join-password">
                <span className="text-primary">✦</span>
                <Lock className="h-3 w-3" />
                {t("room.join.passwordPlaceholder")}
              </Label>
              <Input
                id="join-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••"
                autoComplete="off"
                maxLength={64}
              />
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-2xl border-2 border-ink bg-[#ffe4e2] px-4 py-3 text-sm font-bold text-destructive shadow-pop-sm"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <Button type="submit" size="lg" disabled={pending} className="w-full">
            {pending ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {t("room.join.joining")}
              </>
            ) : (
              t("room.join")
            )}
          </Button>
          <Button asChild variant="ghost" className="w-full">
            <Link to="/">{t("room.notFound.back")}</Link>
          </Button>
        </form>
      </Card>
    </RoomShell>
  );
}
