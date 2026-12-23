import { useState } from "react";
import { Flag, Loader2, RefreshCw, Repeat } from "lucide-react";

import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import type { XiangqiPlayer, XiangqiState } from "@/lib/activity-types";
import { cn } from "@/lib/utils";
import type { ActivityViewProps } from "@/activities/types";

const ROWS = 10;
const COLS = 9;
const PAD = 28;
const STEP = 50;
const W = PAD * 2 + (COLS - 1) * STEP;
const H = PAD * 2 + (ROWS - 1) * STEP;
const cx = (c: number) => PAD + c * STEP;
const cy = (r: number) => PAD + r * STEP;

const LABELS: Record<number, string> = {
  1: "帅",
  2: "仕",
  3: "相",
  4: "马",
  5: "车",
  6: "炮",
  7: "兵",
  [-1]: "将",
  [-2]: "士",
  [-3]: "象",
  [-4]: "马",
  [-5]: "车",
  [-6]: "炮",
  [-7]: "卒",
};

export function XiangqiView({ envelope, canControl, sendAction, currentUserId }: ActivityViewProps) {
  const state = envelope.state as XiangqiState;
  const board = state.board ?? [];
  const players = state.players ?? {};
  const red = players.red;
  const black = players.black;
  const myColor = red?.userId === currentUserId ? 1 : black?.userId === currentUserId ? 2 : 0;
  const myTurn = state.status === "playing" && myColor !== 0 && state.turn === myColor;

  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [selected, setSelected] = useState<{ r: number; c: number } | null>(null);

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

  function handleCell(r: number, c: number) {
    if (pending || state.status !== "playing") return;
    if (!myTurn) return;
    const cell = board[r]?.[c] ?? 0;
    if (selected) {
      if (selected.r === r && selected.c === c) {
        setSelected(null);
        return;
      }
      // Clicking another own piece switches the selection.
      if (cell !== 0 && Math.sign(cell) === (myColor === 1 ? 1 : -1)) {
        setSelected({ r, c });
        return;
      }
      const from = selected;
      setSelected(null);
      void send("move", { fromR: from.r, fromC: from.c, toR: r, toC: c });
      return;
    }
    if (cell !== 0 && Math.sign(cell) === (myColor === 1 ? 1 : -1)) {
      setSelected({ r, c });
    }
  }

  let statusText = t("xiangqi.waiting");
  if (state.status === "playing") {
    statusText = state.turn === 1 ? t("xiangqi.turn.red") : t("xiangqi.turn.black");
  } else if (state.status === "won") {
    statusText = state.winner === 1 ? t("xiangqi.won.red") : t("xiangqi.won.black");
  }
  const reasonText =
    state.status === "won" && state.winReason
      ? t(`xiangqi.reason.${state.winReason}` as "xiangqi.reason.resign")
      : "";

  const seatCard = (color: "red" | "black", player: XiangqiPlayer | undefined) => {
    const mine = player?.userId === currentUserId;
    const colorNum = color === "red" ? 1 : 2;
    const isTurn = state.status === "playing" && state.turn === colorNum;
    return (
      <div
        className={cn(
          "flex items-center gap-2.5 rounded-xl border px-3 py-2.5 transition-colors",
          isTurn ? "border-primary/50 bg-primary/[0.08]" : "border-white/8 bg-white/[0.03]",
        )}
      >
        <span
          className={cn(
            "flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-sm font-bold",
            color === "red"
              ? "border-xiangqi-red-line/50 bg-xiangqi-red-bg text-xiangqi-red-ink"
              : "border-xiangqi-black-line/50 bg-xiangqi-black-bg text-xiangqi-black-ink",
          )}
        >
          {color === "red" ? "帅" : "将"}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-semibold text-foreground">
            {player ? player.name : t("xiangqi.emptySeat")}
            {mine && <span className="ml-1 text-[10px] font-medium text-primary">({t("xiangqi.you")})</span>}
          </p>
          <p className="text-[10px] text-muted-foreground">
            {color === "red" ? t("xiangqi.seat.redLabel") : t("xiangqi.seat.blackLabel")}
          </p>
        </div>
        {!player && state.status === "waiting" && (
          <Button
            size="sm"
            variant="secondary"
            className="h-8 shrink-0"
            disabled={pending}
            onClick={() => {
              setSelected(null);
              void send("seat", { color });
            }}
          >
            {color === "red" ? t("xiangqi.seat.red") : t("xiangqi.seat.black")}
          </Button>
        )}
      </div>
    );
  };

  return (
    <div className="relative flex h-full min-h-[420px] flex-col overflow-y-auto p-3 sm:p-4">
      <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)_auto] gap-4 lg:grid-cols-[minmax(0,1fr)_230px] lg:grid-rows-1">
        <div className="flex min-h-0 min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 rounded-lg border border-white/8 bg-white/[0.04] px-3 py-1.5 text-xs font-semibold text-foreground">
              <span
                className={cn(
                  "h-1.5 w-1.5 rounded-full",
                  state.status === "playing" ? "bg-primary" : "bg-mint",
                )}
              />
              {statusText}
              {state.check && state.status === "playing" && (
                <span className="rounded bg-sakura/20 px-1.5 py-0.5 text-[10px] font-bold text-sakura">
                  {t("xiangqi.check")}
                </span>
              )}
              {reasonText && (
                <span className="text-[10px] font-medium text-muted-foreground">{reasonText}</span>
              )}
              {pending && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />}
            </span>
            <span className="tabular font-mono text-[11px] text-muted-foreground">
              {t("xiangqi.moves")} {state.moveCount ?? 0}
            </span>
          </div>

          <div className="flex min-h-0 flex-1 items-center justify-center">
            <svg
              viewBox={`0 0 ${W} ${H}`}
              className="h-full max-h-full w-full max-w-full touch-none select-none rounded-2xl shadow-float"
              role="img"
              aria-label={t("feature.xiangqi")}
              data-stf-xiangqi-board
            >
              <rect x="2" y="2" width={W - 4} height={H - 4} rx="20" fill="var(--color-paper)" stroke="var(--color-wood-frame-mid)" strokeWidth="8" />
              {/* Outer frame and grid */}
              <rect
                x={cx(0) - 8}
                y={cy(0) - 8}
                width={cx(COLS - 1) - cx(0) + 16}
                height={cy(ROWS - 1) - cy(0) + 16}
                fill="none"
                stroke="var(--color-xiangqi-line)"
                strokeWidth="2.4"
              />
              {Array.from({ length: ROWS }, (_, r) => (
                <g key={`row-${r}`}>
                  <line
                    x1={cx(0)}
                    y1={cy(r)}
                    x2={cx(COLS - 1)}
                    y2={cy(r)}
                    stroke="var(--color-xiangqi-line)"
                    strokeWidth={r === 0 || r === ROWS - 1 ? 2.2 : 1.4}
                    opacity={0.8}
                  />
                  {Array.from({ length: COLS }, (_, c) => {
                    // Vertical lines are broken in the river (rows 4-5) except edges.
                    if (c === 0 || c === COLS - 1) {
                      return (
                        <line
                          key={`col-${r}-${c}`}
                          x1={cx(c)}
                          y1={cy(r)}
                          x2={cx(c)}
                          y2={cy(r + 1)}
                          stroke="var(--color-xiangqi-line)"
                          strokeWidth="1.4"
                          opacity={0.8}
                        />
                      );
                    }
                    if (r === 4) {
                      return (
                        <g key={`col-${r}-${c}`}>
                          <line x1={cx(c)} y1={cy(0)} x2={cx(c)} y2={cy(4)} stroke="var(--color-xiangqi-line)" strokeWidth="1.4" opacity={0.8} />
                          <line x1={cx(c)} y1={cy(5)} x2={cx(c)} y2={cy(9)} stroke="var(--color-xiangqi-line)" strokeWidth="1.4" opacity={0.8} />
                        </g>
                      );
                    }
                    return null;
                  })}
                </g>
              ))}
              {/* Palaces */}
              <g stroke="var(--color-xiangqi-line)" strokeWidth="1.3" opacity="0.8">
                <line x1={cx(3)} y1={cy(0)} x2={cx(5)} y2={cy(2)} />
                <line x1={cx(5)} y1={cy(0)} x2={cx(3)} y2={cy(2)} />
                <line x1={cx(3)} y1={cy(7)} x2={cx(5)} y2={cy(9)} />
                <line x1={cx(5)} y1={cy(7)} x2={cx(3)} y2={cy(9)} />
              </g>
              <text
                x={cx(2)}
                y={(cy(4) + cy(5)) / 2 + 7}
                textAnchor="middle"
                fontSize="21"
                fontWeight="700"
                fill="var(--color-xiangqi-line)"
                opacity="0.6"
                letterSpacing="4"
              >
                楚河
              </text>
              <text
                x={cx(6)}
                y={(cy(4) + cy(5)) / 2 + 7}
                textAnchor="middle"
                fontSize="21"
                fontWeight="700"
                fill="var(--color-xiangqi-line)"
                opacity="0.6"
                letterSpacing="4"
              >
                汉界
              </text>

              {state.lastMove && (
                <g>
                  <circle
                    cx={cx(state.lastMove.fromC)}
                    cy={cy(state.lastMove.fromR)}
                    r={21}
                    fill="none"
                    stroke="var(--color-primary)"
                    strokeWidth="2"
                    strokeDasharray="4 4"
                  />
                  <circle
                    cx={cx(state.lastMove.toC)}
                    cy={cy(state.lastMove.toR)}
                    r={22}
                    fill="none"
                    stroke="var(--color-accent)"
                    strokeWidth="3"
                  />
                </g>
              )}

              {board.map((row, r) =>
                (row ?? []).map((piece, c) => {
                  const isSel = selected?.r === r && selected?.c === c;
                  if (!piece) return null;
                  const isRed = piece > 0;
                  const label = LABELS[piece] ?? "";
                  return (
                    <g key={`piece-${r}-${c}`} className="stone-in" pointerEvents="none">
                      <circle cx={cx(c) + 1.5} cy={cy(r) + 2.5} r="19" fill="var(--color-black)" fillOpacity="0.2" />
                      <circle
                        cx={cx(c)}
                        cy={cy(r)}
                        r="19"
                        fill={isRed ? "var(--color-xiangqi-red-bg)" : "var(--color-xiangqi-black-bg)"}
                        stroke={isSel ? "var(--color-primary)" : isRed ? "var(--color-xiangqi-red-line)" : "var(--color-xiangqi-black-line)"}
                        strokeWidth={isSel ? 3.5 : 2}
                      />
                      <circle cx={cx(c)} cy={cy(r)} r="15" fill="none" stroke={isRed ? "var(--color-xiangqi-red-line)" : "var(--color-xiangqi-ring)"} strokeWidth="0.9" opacity="0.5" />
                      <text
                        x={cx(c)}
                        y={cy(r) + 7}
                        textAnchor="middle"
                        fontSize="20"
                        fontWeight="800"
                        fill={isRed ? "var(--color-xiangqi-red-ink)" : "var(--color-xiangqi-black-ink)"}
                        style={{ fontFamily: "'Songti SC', 'SimSun', serif" }}
                      >
                        {label}
                      </text>
                    </g>
                  );
                }),
              )}

              {Array.from({ length: ROWS }, (_, r) =>
                Array.from({ length: COLS }, (_, c) => (
                  <rect
                    key={`hit-${r}-${c}`}
                    data-stf-xiangqi-cell={`${r}-${c}`}
                    x={cx(c) - 23}
                    y={cy(r) - 23}
                    width={46}
                    height={46}
                    rx={12}
                    fill="transparent"
                    className={
                      state.status === "playing" && myTurn
                        ? "xiangqi-cell-hit cursor-pointer"
                        : "cursor-default"
                    }
                    onClick={() => handleCell(r, c)}
                  />
                )),
              )}
            </svg>
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
            {canControl || myColor !== 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                {myColor !== 0 && state.status === "playing" && (
                  <Button size="sm" variant="outline" disabled={pending} onClick={() => void send("resign")}>
                    <Flag className="h-3.5 w-3.5" />
                    {t("xiangqi.resign")}
                  </Button>
                )}
                <Button size="sm" variant="secondary" disabled={pending} onClick={() => void send("restart", { swap: false })}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t("xiangqi.restart")}
                </Button>
                <Button size="sm" variant="outline" disabled={pending} onClick={() => void send("restart", { swap: true })}>
                  <Repeat className="h-3.5 w-3.5" />
                  {t("xiangqi.swapRestart")}
                </Button>
              </div>
            ) : (
              <span className="text-xs text-muted-foreground">{t("xiangqi.spectator")}</span>
            )}
            {error && (
              <p role="alert" className="text-xs font-medium text-danger-ink">
                {error}
              </p>
            )}
          </div>
        </div>

        <div className="flex min-h-0 flex-col gap-2.5 overflow-y-auto">
          {seatCard("red", red)}
          {seatCard("black", black)}
          <div className="rounded-xl border border-white/8 bg-white/[0.02] p-3 text-[11px] leading-relaxed text-muted-foreground">
            <p>{t("xiangqi.tip.seat")}</p>
            <p className="mt-1">{t("xiangqi.tip.move")}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
