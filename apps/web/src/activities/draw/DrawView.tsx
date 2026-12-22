import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent,
} from "react";
import {
  Clock,
  Eraser,
  Loader2,
  Pencil,
  Play,
  Send,
  Trash2,
  Trophy,
  Undo2,
  UserPlus,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useServerNowTicker } from "@/hooks/useServerNow";
import { t } from "@/i18n";
import type { DrawState } from "@/lib/activity-types";
import { cn } from "@/lib/utils";
import type { ActivityViewProps } from "@/activities/types";

const CANVAS_W = 1000;
const CANVAS_H = 750;
const PALETTE = ["#0f1730", "#6ea8ff", "#9be7ff", "#c4b5fd", "#ff9ed2", "#7ce8d5", "#8fb8ff"];
const WIDTHS = [4, 8, 16, 28];
const ERASER_WIDTH = 28;

interface DrawPrivate {
  word?: string;
  candidates?: string[];
  category?: string;
}

interface PendingStroke {
  color: string;
  width: number;
  points: [number, number][];
}

export function DrawView({
  envelope,
  canControl,
  serverNow,
  sendAction,
  currentUserId,
  privateData,
}: ActivityViewProps) {
  const state = envelope.state as DrawState;
  const priv = (privateData as DrawPrivate | undefined) ?? undefined;
  const phase = state?.phase ?? "lobby";
  const players = state?.players ?? [];
  const scores = state?.scores ?? {};
  const notices = state?.notices ?? [];
  const me = players.find((p) => p.userId === currentUserId);
  const joined = Boolean(me);
  const isDrawer = Boolean(state?.drawerId) && state.drawerId === currentUserId;
  const tick = useServerNowTicker(serverNow, 250);
  const remainingSec =
    phase === "drawing" && state?.endsAt ? Math.max(0, Math.ceil((state.endsAt - tick) / 1000)) : 0;

  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [guessText, setGuessText] = useState("");
  const [color, setColor] = useState(PALETTE[0]);
  const [width, setWidth] = useState(WIDTHS[1]);
  const [erasing, setErasing] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const currentPointsRef = useRef<[number, number][]>([]);
  const pendingStrokesRef = useRef<PendingStroke[]>([]);
  const pendingTargetRef = useRef(0);
  const timeoutSentRef = useRef("");

  const canDraw = phase === "drawing" && isDrawer;

  async function send(action: string, data?: Record<string, unknown>): Promise<boolean> {
    setPending(true);
    setError(null);
    const res = await sendAction("stage", action, data);
    setPending(false);
    if (!res.ok) {
      setError(res.error ?? t("activity.error.generic"));
      return false;
    }
    return true;
  }

  // ---- Canvas painting ----
  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
    const paint = (stroke: PendingStroke) => {
      if (stroke.points.length === 0) return;
      ctx.strokeStyle = stroke.color;
      ctx.fillStyle = stroke.color;
      ctx.lineWidth = stroke.width;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      if (stroke.points.length === 1) {
        ctx.beginPath();
        ctx.arc(stroke.points[0][0], stroke.points[0][1], stroke.width / 2, 0, Math.PI * 2);
        ctx.fill();
        return;
      }
      ctx.beginPath();
      ctx.moveTo(stroke.points[0][0], stroke.points[0][1]);
      for (let i = 1; i < stroke.points.length; i++) {
        ctx.lineTo(stroke.points[i][0], stroke.points[i][1]);
      }
      ctx.stroke();
    };
    for (const s of state?.strokes ?? []) paint(s);
    for (const s of pendingStrokesRef.current) paint(s);
    if (currentPointsRef.current.length > 0) {
      paint({
        color: erasing ? "#ffffff" : color,
        width: erasing ? ERASER_WIDTH : width,
        points: currentPointsRef.current,
      });
    }
  }, [state?.strokes, color, width, erasing]);

  useEffect(() => {
    redraw();
  }, [redraw]);

  // Drop local pending strokes once the server state includes them.
  useEffect(() => {
    const serverLen = state?.strokes?.length ?? 0;
    if (pendingStrokesRef.current.length > 0 && serverLen >= pendingTargetRef.current) {
      pendingStrokesRef.current = [];
      pendingTargetRef.current = serverLen;
      redraw();
    }
  }, [state?.strokes?.length, redraw]);

  // Reset pending strokes when the round/phase changes.
  useEffect(() => {
    pendingStrokesRef.current = [];
    pendingTargetRef.current = state?.strokes?.length ?? 0;
    currentPointsRef.current = [];
    drawingRef.current = false;
    redraw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.round, phase]);

  // Any client flags the timeout once the deadline passes.
  useEffect(() => {
    if (phase !== "drawing" || !state?.endsAt) return;
    if (tick < state.endsAt) return;
    const key = `${state.round}:${state.endsAt}`;
    if (timeoutSentRef.current === key) return;
    timeoutSentRef.current = key;
    void sendAction("stage", "timeout");
  }, [phase, state?.endsAt, state?.round, tick, sendAction]);

  function pointFromEvent(e: PointerEvent<HTMLCanvasElement>): [number, number] {
    const canvas = canvasRef.current;
    if (!canvas) return [0, 0];
    const rect = canvas.getBoundingClientRect();
    const x = Math.round(((e.clientX - rect.left) / rect.width) * CANVAS_W);
    const y = Math.round(((e.clientY - rect.top) / rect.height) * CANVAS_H);
    return [Math.max(0, Math.min(CANVAS_W, x)), Math.max(0, Math.min(CANVAS_H, y))];
  }

  function handlePointerDown(e: PointerEvent<HTMLCanvasElement>) {
    if (!canDraw || pending) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    drawingRef.current = true;
    currentPointsRef.current = [pointFromEvent(e)];
    redraw();
  }

  function handlePointerMove(e: PointerEvent<HTMLCanvasElement>) {
    if (!drawingRef.current || !canDraw) return;
    const pts = currentPointsRef.current;
    if (pts.length >= 200) return;
    const pt = pointFromEvent(e);
    const last = pts[pts.length - 1];
    if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) < 3) return;
    pts.push(pt);
    redraw();
  }

  function handlePointerUp(e: PointerEvent<HTMLCanvasElement>) {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    const pts = currentPointsRef.current;
    currentPointsRef.current = [];
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (!canDraw || pts.length === 0) {
      redraw();
      return;
    }
    const strokeColor = erasing ? "#ffffff" : color;
    const strokeWidth = erasing ? ERASER_WIDTH : width;
    pendingStrokesRef.current = [
      ...pendingStrokesRef.current,
      { color: strokeColor, width: strokeWidth, points: pts },
    ];
    pendingTargetRef.current = (state?.strokes?.length ?? 0) + pendingStrokesRef.current.length;
    redraw();
    void send("stroke", { points: pts, color: strokeColor, width: strokeWidth });
  }

  async function handleUndo() {
    pendingStrokesRef.current = [];
    pendingTargetRef.current = Math.max(0, (state?.strokes?.length ?? 0) - 1);
    await send("undo");
  }

  async function handleClear() {
    pendingStrokesRef.current = [];
    pendingTargetRef.current = 0;
    await send("clear");
  }

  async function handleGuessSubmit(e: FormEvent) {
    e.preventDefault();
    const text = guessText.trim();
    if (!text || pending) return;
    const ok = await send("guess", { text });
    if (ok) setGuessText("");
  }

  const sortedPlayers = [...players].sort(
    (a, b) => (scores[b.userId] ?? 0) - (scores[a.userId] ?? 0),
  );

  return (
    <div className="relative flex h-full min-h-[420px] flex-col overflow-y-auto p-3 sm:p-4">
      <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)_auto] gap-4 lg:grid-cols-[minmax(0,1fr)_220px] lg:grid-rows-1">
        <div className="flex min-h-0 min-w-0 flex-col gap-2.5">
          {/* Header row */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {state?.round > 0 && (
                <span className="rounded-lg border border-white/8 bg-white/[0.04] px-2.5 py-1 text-[11px] font-semibold text-foreground">
                  {t("draw.round", { round: state.round, total: state.totalRounds })}
                </span>
              )}
              {state?.drawerName &&
                (phase === "choosing" || phase === "drawing" || phase === "roundEnd") && (
                  <span className="text-[11px] text-muted-foreground">
                    {t("draw.drawer", { name: state.drawerName })}
                  </span>
                )}
            </div>
            {phase === "drawing" && (
              <span
                className={cn(
                  "tabular inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold",
                  remainingSec <= 15
                    ? "border-destructive/40 bg-destructive/10 text-danger-ink"
                    : "border-white/8 bg-white/[0.04] text-foreground",
                )}
              >
                <Clock className="h-3.5 w-3.5" />
                {t("draw.timer", { sec: remainingSec })}
              </span>
            )}
          </div>

          {/* Lobby / ended */}
          {(phase === "lobby" || phase === "ended") && (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-y-auto rounded-xl border border-dashed border-white/12 bg-white/[0.02] p-6 text-center">
              <p className="text-lg font-bold text-foreground">
                {phase === "ended" ? t("draw.ended") : t("feature.draw")}
              </p>
              {phase === "ended" && notices.length > 0 && (
                <p className="text-sm font-semibold text-primary">
                  {notices[notices.length - 1].text}
                </p>
              )}
              <div className="flex flex-wrap items-center justify-center gap-2">
                {!joined ? (
                  <Button onClick={() => void send("join")} disabled={pending}>
                    <UserPlus className="h-4 w-4" />
                    {t("draw.join")}
                  </Button>
                ) : (
                  <span className="inline-flex items-center gap-1.5 rounded-lg border border-mint/30 bg-mint/10 px-3 py-1.5 text-xs font-semibold text-mint">
                    {t("draw.joined")}
                  </span>
                )}
                {canControl && (
                  <Button
                    variant="secondary"
                    onClick={() => void send("start")}
                    disabled={pending || players.length < 2}
                  >
                    {pending ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Play className="h-4 w-4" />
                    )}
                    {phase === "ended" ? t("draw.playAgain") : t("draw.start")}
                  </Button>
                )}
              </div>
              {players.length < 2 && (
                <p className="text-xs text-muted-foreground">{t("draw.waitingPlayers")}</p>
              )}
              {!joined && (
                <p className="text-[11px] text-muted-foreground/80">{t("draw.mustJoin")}</p>
              )}
            </div>
          )}

          {/* Choosing */}
          {phase === "choosing" && (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 overflow-y-auto rounded-xl border border-white/8 bg-white/[0.03] p-6 text-center">
              <p className="text-sm font-semibold text-foreground">
                {isDrawer
                  ? t("draw.choosing.drawer")
                  : t("draw.choosing.others", { name: state.drawerName ?? "" })}
              </p>
              {isDrawer && (
                <>
                  <div className="flex flex-wrap justify-center gap-3">
                    {(priv?.candidates ?? []).map((word) => (
                      <button
                        key={word}
                        type="button"
                        data-stf-word-candidate
                        disabled={pending}
                        onClick={() => void send("choose", { word })}
                        className="cursor-pointer rounded-xl border border-primary/50 bg-primary/15 px-5 py-3 text-lg font-bold text-primary transition-colors hover:bg-primary/25 disabled:opacity-60"
                      >
                        {word}
                      </button>
                    ))}
                  </div>
                  {priv?.candidates && priv.candidates.length === 0 && (
                    <p className="text-xs text-muted-foreground">
                      {t("draw.choosing.others", { name: state.drawerName ?? "" })}
                    </p>
                  )}
                </>
              )}
            </div>
          )}

          {/* Drawing / round end */}
          {(phase === "drawing" || phase === "roundEnd") && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/8 bg-white/[0.03] px-4 py-2.5">
                {phase === "drawing" && isDrawer ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] text-muted-foreground">
                      {t("draw.yourWord")}
                    </span>
                    <span
                      data-stf-secret-word={priv?.word ?? ""}
                      className="rounded-lg bg-primary/15 px-2.5 py-0.5 text-base font-bold text-primary"
                    >
                      {priv?.word ?? "…"}
                    </span>
                    {state.category && (
                      <span className="text-[11px] text-muted-foreground">
                        {t("draw.category", { category: state.category })}
                      </span>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] text-muted-foreground">{t("feature.draw")}</span>
                    <span className="font-bold text-foreground">
                      {(state.wordMask ?? "").split("").join(" ")}
                    </span>
                    {state.category && (
                      <span className="text-[11px] text-muted-foreground">
                        {t("draw.category", { category: state.category })}
                      </span>
                    )}
                  </div>
                )}
                {!joined && phase === "drawing" && (
                  <Button size="sm" variant="outline" onClick={() => void send("join")} disabled={pending}>
                    {t("draw.join")}
                  </Button>
                )}
              </div>

              <div className="draw-canvas-area relative flex min-h-0 flex-1 items-center justify-center overflow-hidden">
                <div className="draw-canvas-frame relative overflow-hidden rounded-[20px] border-[10px] border-canvas-paper bg-qr-paper shadow-float">
                  <canvas
                    ref={canvasRef}
                    width={CANVAS_W}
                    height={CANVAS_H}
                    data-stf-canvas
                    aria-label="你画我猜画布"
                    className={cn(
                      "absolute inset-0 h-full w-full touch-none rounded-xl",
                      canDraw ? "cursor-crosshair" : "cursor-default",
                    )}
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    onPointerCancel={handlePointerUp}
                  />
                  {phase === "roundEnd" && (
                    <div className="force-dark absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/60 p-4 text-center">
                      <p className="acrylic rounded-2xl px-5 py-2 text-xl font-bold text-foreground">
                        {t("draw.answer", { word: state.revealedWord ?? "" })}
                      </p>
                      {canControl && (
                        <Button
                          onClick={() => void send("next")}
                          disabled={pending}
                        >
                          {pending ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <Play className="h-4 w-4" />
                          )}
                          {state.round < state.totalRounds ? t("draw.nextRound") : t("draw.finish")}
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Drawer tools */}
              {phase === "drawing" && isDrawer && (
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-white/8 bg-white/[0.03] p-2.5">
                  <div className="flex items-center gap-1.5">
                    {PALETTE.map((c) => (
                      <button
                        key={c}
                        type="button"
                        aria-label={`颜色 ${c}`}
                        onClick={() => {
                          setColor(c);
                          setErasing(false);
                        }}
                        className={cn(
                          "h-6 w-6 cursor-pointer rounded-full border border-white/20 transition-transform",
                          !erasing && color === c && "scale-110 ring-2 ring-primary ring-offset-1 ring-offset-panel",
                        )}
                        style={{ backgroundColor: c }}
                      />
                    ))}
                    <button
                      type="button"
                      aria-label={t("draw.erasing")}
                      title={t("draw.erasing")}
                      onClick={() => setErasing(true)}
                      className={cn(
                        "ml-0.5 flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-white/12 bg-white/[0.04] text-muted-foreground transition-colors hover:text-foreground",
                        erasing && "border-primary/60 bg-primary/15 text-primary",
                      )}
                    >
                      <Eraser className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="flex items-center gap-1">
                    {WIDTHS.map((w) => (
                      <button
                        key={w}
                        type="button"
                        aria-label={`粗细 ${w}`}
                        onClick={() => {
                          setWidth(w);
                          setErasing(false);
                        }}
                        className={cn(
                          "flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-white/12 bg-white/[0.04]",
                          !erasing && width === w && "border-primary/60 bg-primary/15",
                        )}
                      >
                        <span
                          className="rounded-full bg-foreground"
                          style={{
                            width: Math.min(14, 3 + w / 3),
                            height: Math.min(14, 3 + w / 3),
                          }}
                        />
                      </button>
                    ))}
                  </div>
                  <div className="ml-auto flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 gap-1.5"
                      onClick={() => void handleUndo()}
                      disabled={pending || (state.strokes?.length ?? 0) === 0}
                    >
                      <Undo2 className="h-3.5 w-3.5" />
                      {t("draw.undo")}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 gap-1.5"
                      onClick={() => void handleClear()}
                      disabled={pending}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {t("draw.clear")}
                    </Button>
                  </div>
                </div>
              )}

              {/* Guess form */}
              {phase === "drawing" && !isDrawer && joined && (
                <form onSubmit={handleGuessSubmit} className="flex items-center gap-2" noValidate>
                  <Input
                    value={guessText}
                    onChange={(e) => setGuessText(e.target.value)}
                    placeholder={t("draw.guessPlaceholder")}
                    maxLength={40}
                    disabled={pending}
                    className="h-10 flex-1"
                    data-stf-guess-input
                  />
                  <Button
                    type="submit"
                    disabled={pending || !guessText.trim()}
                    className="h-10 shrink-0 gap-1.5"
                  >
                    {pending ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Send className="h-4 w-4" />
                    )}
                    {t("draw.guessButton")}
                  </Button>
                </form>
              )}
              {phase === "drawing" && isDrawer && (
                <p className="text-[11px] text-muted-foreground">{t("draw.youAreDrawer")}</p>
              )}
              <p className="text-[11px] text-muted-foreground/70 lg:hidden">
                {t("common.desktopRecommended")}
              </p>
            </>
          )}

          {error && (
            <p role="alert" className="flex items-center gap-1.5 text-xs font-medium text-danger-ink">
              {error}
            </p>
          )}
        </div>

        {/* Sidebar: scores + notices */}
        <div className="flex min-h-0 flex-col gap-2.5 overflow-y-auto">
          <div className="rounded-xl border border-white/8 bg-white/[0.02] p-3">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <Trophy className="h-3.5 w-3.5 text-primary" />
              {t("draw.scores")}
            </p>
            <ul className="mt-2.5 flex flex-col gap-1.5">
              {sortedPlayers.map((p, i) => (
                <li key={p.userId} className="flex items-center gap-2 text-xs">
                  <span className="tabular w-4 text-center font-mono text-[10px] text-muted-foreground">
                    {i + 1}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                    {p.name}
                    {p.userId === currentUserId ? ` (${t("gomoku.you")})` : ""}
                    {p.userId === state?.drawerId &&
                    (phase === "choosing" || phase === "drawing") && (
                      <Pencil className="ml-1 inline h-3 w-3 text-primary" aria-hidden />
                    )}
                  </span>
                  <span className="tabular font-mono font-semibold text-primary">
                    {scores[p.userId] ?? 0}
                  </span>
                </li>
              ))}
              {sortedPlayers.length === 0 && (
                <li className="text-[11px] text-muted-foreground">{t("draw.waitingPlayers")}</li>
              )}
            </ul>
            {joined && (
              <p className="mt-2 text-[10px] font-medium text-primary">{t("draw.joined")}</p>
            )}
          </div>

          {notices.length > 0 && (
            <div className="rounded-xl border border-white/8 bg-white/[0.02] p-3">
              <p className="text-[11px] font-semibold text-muted-foreground">
                {t("draw.notices")}
              </p>
              <ul className="mt-2 flex max-h-44 flex-col gap-1.5 overflow-y-auto text-[11px] leading-relaxed text-muted-foreground">
                {[...notices]
                  .slice(-8)
                  .reverse()
                  .map((n) => (
                    <li key={n.id}>{n.text}</li>
                  ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
