import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Copy,
  Ghost,
  Loader2,
  Lock,
  LogOut,
  MessageCircle,
  MonitorPlay,
  RefreshCw,
  Settings2,
  UserPlus,
  Users,
} from "lucide-react";

import { BrandLogo } from "@/components/BrandLogo";
import { NotificationBell } from "@/components/NotificationBell";
import { UserAvatar } from "@/components/UserAvatar";
import { ChatPanel, StatusPill } from "@/components/room/ChatPanel";
import { MembersPanel } from "@/components/room/MembersPanel";
import { RoomInviteDialog } from "@/components/room/RoomInviteDialog";
import { RoomManagePanel } from "@/components/room/RoomManagePanel";
import { StagePanel } from "@/components/room/StagePanel";
import { Button } from "@/components/ui/button";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/toast";
import { FileMeshProvider } from "@/hooks/useFileMesh";
import { MediaMeshProvider, useMediaMesh } from "@/hooks/useMediaMesh";
import { useRoomRealtime } from "@/hooks/useRoomRealtime";
import { t } from "@/i18n";
import {
  api,
  ApiError,
  type Room,
  type RoomDetail,
  type RoomInviteInfo,
  type RoomMember,
} from "@/lib/api";
import { applyThemeColor, resetThemeColor } from "@/lib/material-theme";
import { WS_EVENT_TYPES } from "@/lib/realtime-types";
import { useAuthStore } from "@/stores/auth";
import { useThemeStore } from "@/stores/theme";
import { cn } from "@/lib/utils";

type TabKey = "stage" | "chat" | "members" | "manage";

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
  const [searchParams, setSearchParams] = useSearchParams();
  const inviteToken = (searchParams.get("invite") ?? "").trim();
  const [inviteInfo, setInviteInfo] = useState<RoomInviteInfo | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [inviteResolvedToken, setInviteResolvedToken] = useState("");

  useEffect(() => {
    if (!inviteToken || !user || inviteResolvedToken === inviteToken) return;
    let cancelled = false;
    setInviteError(null);
    api.invites
      .open(inviteToken)
      .then((info) => {
        if (cancelled) return;
        setInviteInfo(info);
        setInviteResolvedToken(inviteToken);
        void queryClient.invalidateQueries({ queryKey: ["notifications"] });
        if (info.alreadyMember) {
          setSearchParams({}, { replace: true });
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setInviteInfo(null);
        setInviteResolvedToken(inviteToken);
        setInviteError(err instanceof ApiError ? err.message : t("invite.invalid"));
      });
    return () => {
      cancelled = true;
    };
  }, [inviteToken, user, inviteResolvedToken, setSearchParams, queryClient]);

  const validInviteToken = inviteInfo && !inviteError ? inviteToken : undefined;

  const joinMutation = useMutation<RoomDetail, Error, string | undefined>({
    mutationFn: (password) => api.rooms.join(code, password, validInviteToken),
    onSuccess: (data) => {
      queryClient.setQueryData(["room", code], data);
      void queryClient.invalidateQueries({ queryKey: ["room-messages", code] });
      void queryClient.invalidateQueries({ queryKey: ["rooms"] });
      void queryClient.invalidateQueries({ queryKey: ["notifications"] });
      if (inviteToken) setSearchParams({}, { replace: true });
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
    void queryClient.invalidateQueries({ queryKey: ["notifications"] });
    queryClient.removeQueries({ queryKey: ["room", code] });
    queryClient.removeQueries({ queryKey: ["room-messages", code] });
    navigate("/", { replace: true });
  }, [state.deleted, code, navigate, queryClient, toast]);

  // If an owner/admin removes this user from the room, leave the room view.
  useEffect(() => {
    return subscribe((env) => {
      if (env.type !== WS_EVENT_TYPES.roomKicked) return;
      toast(t("room.kicked"), "info");
      void queryClient.invalidateQueries({ queryKey: ["rooms"] });
      void queryClient.invalidateQueries({ queryKey: ["notifications"] });
      queryClient.removeQueries({ queryKey: ["room", code] });
      queryClient.removeQueries({ queryKey: ["room-messages", code] });
      navigate("/", { replace: true });
    });
  }, [subscribe, code, navigate, queryClient, toast]);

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
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-white/8 bg-panel px-8 py-10">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
          <p className="text-xs text-muted-foreground">{t("common.loading")}</p>
        </div>
      </RoomShell>
    );
  }

  if (detailError) {
    if (detailError instanceof ApiError && detailError.status === 404) {
      return (
        <RoomShell>
          <div className="w-full max-w-md rounded-2xl border border-white/8 bg-panel p-8 text-center shadow-card">
            <Ghost className="mx-auto h-9 w-9 text-primary" />
            <h1 className="mt-3 text-xl font-bold">{t("room.notFound.title")}</h1>
            <p className="mt-1.5 text-sm text-muted-foreground">{t("room.notFound.desc")}</p>
            <Button asChild className="mt-5">
              <Link to="/">{t("room.notFound.back")}</Link>
            </Button>
          </div>
        </RoomShell>
      );
    }
    if (detailError instanceof ApiError && detailError.status === 403) {
      return (
        <RoomEntryCard
          title={t(inviteInfo ? "room.preview.title" : "room.privateGate.title")}
          desc={t(inviteInfo ? "room.preview.desc" : "room.privateGate.desc")}
          inviteInfo={inviteInfo}
          inviteError={inviteError}
          pending={joinMutation.isPending}
          error={joinError}
          onSubmit={(password) => joinMutation.mutate(password)}
        />
      );
    }
    return (
      <RoomShell>
        <div className="w-full max-w-md rounded-2xl border border-white/8 bg-panel p-8 text-center shadow-card">
          <AlertCircle className="mx-auto h-9 w-9 text-destructive" />
          <h1 className="mt-3 text-lg font-bold">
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
        </div>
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
        inviteInfo={inviteInfo}
        inviteError={inviteError}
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
  const myMember = members.find((m) => m.userId === user.id);
  // Keep the caller's effective role in sync with live member role updates
  // (ownership transfer / admin grant or revoke).
  const effectiveRoom: Room =
    myMember && myMember.role !== room.myRole ? { ...room, myRole: myMember.role } : room;
  const canControl =
    effectiveRoom.myRole === "owner" ||
    effectiveRoom.myRole === "admin" ||
    Boolean(myMember?.isController);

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
            room={effectiveRoom}
            members={members}
            online={online}
            canControl={canControl}
            user={user}
            stage={state.stage}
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
            hydrated={state.hydrated}
            liveSeq={state.seq}
            copied={copied}
            onCopy={() => void handleCopy()}
            onLeave={() => setLeaveConfirmOpen(true)}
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

type RoomState = ReturnType<typeof useRoomRealtime>["state"];

interface MemberRoomViewProps {
  code: string;
  room: Room;
  members: RoomMember[];
  online: Record<string, true>;
  canControl: boolean;
  user: { id: string; displayName: string; username: string };
  stage: RoomState["stage"];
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
  hydrated: boolean;
  liveSeq: number;
  copied: boolean;
  onCopy: () => void;
  onLeave: () => void;
  leaving: boolean;
  onBack: () => void;
}

function useIsDesktop(): boolean {
  const query = "(min-width: 1024px)";
  const [isDesktop, setIsDesktop] = useState(
    () => typeof window !== "undefined" && window.matchMedia(query).matches,
  );
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = () => setIsDesktop(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return isDesktop;
}

function MemberRoomView({
  code,
  room,
  members,
  online,
  canControl,
  user,
  stage,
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
  hydrated,
  liveSeq,
  copied,
  onCopy,
  onLeave,
  leaving,
  onBack,
}: MemberRoomViewProps) {
  const { speaking, screen, endScreenShare } = useMediaMesh();
  const isDesktop = useIsDesktop();
  const [activeTab, setActiveTab] = useState<TabKey>(() =>
    typeof window !== "undefined" && window.matchMedia("(min-width: 1024px)").matches
      ? "chat"
      : "stage",
  );
  const [chatDot, setChatDot] = useState(false);
  const [membersDot, setMembersDot] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);

  // Stop local screen capture when the stage transitions away from "screen".
  const prevStageKindRef = useRef(stage.kind);
  useEffect(() => {
    const prev = prevStageKindRef.current;
    prevStageKindRef.current = stage.kind;
    if (prev === "screen" && stage.kind !== "screen" && screen.sharing) {
      endScreenShare();
    }
  }, [stage.kind, screen.sharing, endScreenShare]);

  // Unread hints on sidebar tabs.
  const prevMsgCountRef = useRef(messages.length);
  useEffect(() => {
    const prev = prevMsgCountRef.current;
    prevMsgCountRef.current = messages.length;
    if (messages.length > prev && activeTab !== "chat") setChatDot(true);
  }, [messages.length, activeTab]);
  useEffect(() => {
    if (activeTab === "chat") setChatDot(false);
  }, [activeTab]);

  const onlineCount = Object.keys(online).length;
  const liveSynced = hydrated && liveSeq > 0;
  const prevOnlineRef = useRef<number | null>(null);
  useEffect(() => {
    if (!liveSynced) {
      prevOnlineRef.current = null;
      return;
    }
    const prev = prevOnlineRef.current;
    prevOnlineRef.current = onlineCount;
    if (prev !== null && prev !== onlineCount && activeTab !== "members") {
      setMembersDot(true);
    }
  }, [onlineCount, activeTab, liveSynced]);
  useEffect(() => {
    if (activeTab === "members") setMembersDot(false);
  }, [activeTab]);

  const canManageRoom = room.myRole === "owner" || room.myRole === "admin";
  const panelTab: "chat" | "members" | "manage" = activeTab === "stage" ? "chat" : activeTab;

  // Room-scoped Material You theme: override CSS variables on entry (and when
  // the light/dark mode changes), restore the global default when leaving.
  const themeMode = useThemeStore((s) => s.mode);
  useEffect(() => {
    applyThemeColor(room.themeColor);
  }, [room.themeColor, themeMode]);
  useEffect(
    () => () => {
      resetThemeColor();
    },
    [],
  );

  const sideTabs: { key: "chat" | "members" | "manage"; label: string; dot?: boolean }[] = [
    { key: "chat", label: t("room.tab.chat"), dot: chatDot },
    { key: "members", label: t("room.tab.members"), dot: membersDot },
    { key: "manage", label: t("room.tab.manage") },
  ];

  const mobileTabs: {
    key: TabKey;
    label: string;
    icon: typeof MonitorPlay;
    dot?: boolean;
  }[] = [
    { key: "stage", label: t("room.tab.stage"), icon: MonitorPlay },
    { key: "chat", label: t("room.tab.chat"), icon: MessageCircle, dot: chatDot },
    { key: "members", label: t("room.tab.members"), icon: Users, dot: membersDot },
    ...(canControl || canManageRoom
      ? [{ key: "manage" as const, label: t("room.tab.manage"), icon: Settings2 }]
      : []),
  ];

  return (
    <div className="min-h-screen bg-night">
      <header className="sticky top-0 z-30 border-b border-border bg-night">
        <div className="page-container flex h-16 items-center justify-between gap-2 sm:gap-3">
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <Button
              variant="ghost"
              size="icon"
              onClick={onBack}
              aria-label={t("room.back")}
              className="shrink-0"
            >
              <ArrowLeft className="h-4 w-4" />
            </Button>
            <div className="min-w-0">
              <h1 className="truncate text-[15px] font-bold leading-tight text-foreground sm:text-base">
                {room.name}
              </h1>
              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <span>
                  {room.visibility === "public"
                    ? t("rooms.card.public")
                    : t("rooms.card.private")}
                </span>
                <span className="truncate">{t("rooms.card.owner", { name: room.ownerName })}</span>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={onCopy}
              title={t("room.code.copy")}
              className="tabular hidden cursor-pointer items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 font-mono text-[11px] font-semibold text-foreground/90 transition-colors hover:border-white/20 hover:bg-white/[0.07] sm:inline-flex"
            >
              {copied ? (
                <Check className="h-3 w-3 text-mint" />
              ) : (
                <Copy className="h-3 w-3 text-muted-foreground" />
              )}
              {code}
            </button>
            <NotificationBell />
            <ThemeToggle className="h-8 w-8" />
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setInviteOpen(true)}
              className="h-8 gap-1.5 px-2.5"
              title={t("invite.open")}
              aria-label={t("invite.open")}
            >
              <UserPlus className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{t("invite.open")}</span>
            </Button>
            <StatusPill status={status} />
            <Button
              variant="ghost"
              size="sm"
              onClick={onLeave}
              disabled={leaving}
              className="h-8 gap-1.5 px-2 text-muted-foreground hover:text-destructive"
              title={t("room.leave")}
            >
              {leaving ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <LogOut className="h-4 w-4" />
              )}
              <span className="hidden md:inline">{t("room.leave")}</span>
            </Button>
          </div>
        </div>
      </header>

      <main className="page-container relative z-10 grid gap-5 py-4 pb-24 lg:h-[calc(100vh-4rem)] lg:grid-cols-[minmax(0,1fr)_420px] lg:gap-6 lg:py-6 lg:pb-6">
        {/* Theater / main stage */}
        <div
          className={cn(
            "min-h-0 min-w-0 transition-opacity",
            !isDesktop && "h-[calc(100dvh-11rem)]",
            !isDesktop && activeTab !== "stage" && "opacity-40",
          )}
        >
          <StagePanel
            code={code}
            currentUserId={user.id}
            privateData={
              stage.kind && privateData.stage?.kind === stage.kind
                ? privateData.stage.data
                : undefined
            }
            stage={stage}
            canControl={canControl}
            serverNow={serverNow}
            clockOffset={clockOffset}
            clockSynced={clockSynced}
            sendAction={sendAction}
          />
        </div>

        {/* Right side panel (tabs) */}
        <aside
          className={cn(
            "min-h-0 min-w-0",
            !isDesktop && activeTab === "stage" && "hidden",
            !isDesktop &&
              activeTab !== "stage" &&
              "fixed inset-x-2.5 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-30",
          )}
        >
          <div
            className={cn(
              "flex flex-col overflow-hidden",
              isDesktop
                ? "acrylic h-full rounded-2xl"
                : "acrylic animate-sheet-up h-[min(70dvh,560px)] min-h-[340px] rounded-3xl",
            )}
          >
            {!isDesktop && (
              <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-white/20" aria-hidden />
            )}
            <div
              role="tablist"
              aria-label={t("room.tab.chat")}
              className="flex shrink-0 items-center gap-1 border-b border-white/8 px-3 pt-1.5"
            >
              {sideTabs.map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={panelTab === tab.key}
                  onClick={() => setActiveTab(tab.key)}
                  className={cn(
                    "relative flex h-11 cursor-pointer items-center gap-1.5 px-3 text-[13px] font-semibold transition-colors",
                    panelTab === tab.key
                      ? "text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {tab.label}
                  {tab.dot && <span className="h-1.5 w-1.5 rounded-full bg-primary" />}
                  {panelTab === tab.key && (
                    <span className="room-accent-bg animate-underline-in absolute inset-x-2 bottom-0 h-0.5 rounded-full" />
                  )}
                </button>
              ))}
            </div>

            <div className="min-h-0 flex-1 overflow-hidden">
              {panelTab === "chat" && (
                <ChatPanel
                  messages={messages}
                  currentUserId={user.id}
                  status={status}
                  loading={messagesLoading}
                  onSend={sendChatMessage}
                  onReact={sendReaction}
                  onRecall={sendRecall}
                />
              )}
              {panelTab === "members" && (
                <div className="animate-panel-in h-full overflow-y-auto p-4">
                  <MembersPanel
                    code={code}
                    members={members}
                    online={online}
                    currentUserId={user.id}
                    speaking={speaking}
                  />
                </div>
              )}
              {panelTab === "manage" && (
                <div className="animate-panel-in h-full overflow-y-auto p-4">
                  <RoomManagePanel
                    code={code}
                    room={room}
                    canControl={canControl}
                    stage={stage}
                    sendAction={sendAction}
                  />
                </div>
              )}
            </div>
          </div>
        </aside>

        {/* Mobile bottom navigation */}
        {!isDesktop && (
          <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-white/8 bg-night pb-[env(safe-area-inset-bottom)]">
            <div
              className={cn(
                "mx-auto grid h-14 max-w-lg px-2",
                mobileTabs.length === 4 ? "grid-cols-4" : "grid-cols-3",
              )}
            >
              {mobileTabs.map(({ key, label, icon: Icon, dot }) => {
                const active = activeTab === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setActiveTab(key)}
                    className={cn(
                      "relative flex min-h-11 cursor-pointer flex-col items-center justify-center gap-1 text-[10px] font-medium transition-colors",
                      active ? "text-primary" : "text-muted-foreground",
                    )}
                  >
                    {active && (
                      <span className="animate-underline-in absolute inset-x-4 top-0 h-0.5 rounded-full bg-primary" aria-hidden />
                    )}
                    <span className="relative">
                      <Icon className="h-[18px] w-[18px]" />
                      {dot && (
                        <span className="absolute -right-1 -top-0.5 h-1.5 w-1.5 rounded-full bg-primary" />
                      )}
                    </span>
                    {label}
                  </button>
                );
              })}
            </div>
          </nav>
        )}
      </main>
      <RoomInviteDialog
        open={inviteOpen}
        onOpenChange={setInviteOpen}
        code={code}
        roomName={room.name}
      />
    </div>
  );
}

function RoomShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center px-4 py-10">
      <BrandLogo className="mb-8" />
      <div className="flex w-full justify-center">{children}</div>
    </div>
  );
}

interface RoomEntryCardProps {
  room?: Room;
  title: string;
  desc: string;
  inviteInfo?: RoomInviteInfo | null;
  inviteError?: string | null;
  pending: boolean;
  error: string | null;
  onSubmit: (password: string | undefined) => void;
}

function RoomEntryCard({
  room,
  title,
  desc,
  inviteInfo,
  inviteError,
  pending,
  error,
  onSubmit,
}: RoomEntryCardProps) {
  const [password, setPassword] = useState("");
  const needsPassword = inviteInfo ? false : room ? room.hasPassword : true;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    onSubmit(needsPassword ? password : undefined);
  }

  return (
    <RoomShell>
      <div className="w-full max-w-lg rounded-2xl border border-white/8 bg-panel p-6 shadow-card sm:p-8">
        <div className="flex flex-col items-center text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-white/8 bg-white/[0.04] text-primary">
            <Users className="h-5 w-5" />
          </span>
          <h1 className="mt-4 text-xl font-bold tracking-tight">{title}</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">{desc}</p>
        </div>

        {inviteInfo && (
          <div
            data-stf-invite-banner
            className="mt-5 flex items-center gap-3 rounded-xl border border-primary/30 bg-primary/[0.07] px-3.5 py-3"
          >
            <UserAvatar
              name={inviteInfo.inviterName || inviteInfo.inviterUsername}
              avatarUrl={inviteInfo.inviterAvatarUrl}
              size="md"
            />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-foreground">
                {t("invite.landingTitle", {
                  actor: inviteInfo.inviterName || inviteInfo.inviterUsername,
                })}
              </p>
              <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                {t("invite.landingDesc", { room: inviteInfo.roomName })}
              </p>
            </div>
          </div>
        )}
        {inviteError && (
          <p
            role="alert"
            data-stf-invite-error
            className="mt-4 rounded-xl border border-destructive/35 bg-destructive/10 px-3.5 py-2.5 text-center text-xs font-medium text-danger-ink"
          >
            {inviteError}
          </p>
        )}

        {room && (
          <div className="mt-5 rounded-xl border border-white/8 bg-white/[0.03] px-4 py-3.5 text-center">
            <p className="text-base font-bold">{room.name}</p>
            {room.description && (
              <p className="mt-1 text-xs text-muted-foreground">{room.description}</p>
            )}
            <p className="room-accent-text tabular mt-2 font-mono text-lg font-semibold">
              {room.code}
            </p>
            <div className="mt-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <Users className="h-3.5 w-3.5" />
                {t("rooms.card.members", { count: room.memberCount, max: room.maxMembers })}
              </span>
              <span>{t("rooms.card.owner", { name: room.ownerName })}</span>
            </div>
          </div>
        )}
        {!room && inviteInfo && (
          <div className="mt-5 rounded-xl border border-white/8 bg-white/[0.03] px-4 py-3.5 text-center">
            <p className="text-base font-bold">{inviteInfo.roomName}</p>
            <p className="room-accent-text tabular mt-1 font-mono text-lg font-semibold">
              {inviteInfo.roomCode}
            </p>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5 flex flex-col gap-3.5" noValidate>
          {needsPassword && (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="join-password">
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
              className="flex items-start gap-2 rounded-xl border border-destructive/35 bg-destructive/10 px-3.5 py-2.5 text-sm font-medium text-danger-ink"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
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
      </div>
    </RoomShell>
  );
}
