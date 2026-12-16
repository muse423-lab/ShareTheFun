import { useState } from "react";
import { Crown, Flag, Loader2, RotateCcw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import type { GomokuPlayer, GomokuState } from "@/lib/activity-types";
import { cn } from "@/lib/utils";
import type { ActivityViewProps } from "@/activities/types";

const SIZE = 15;
const PAD = 30;
const STEP = 500 / (SIZE - 1);
const coord = (i: number) => PAD + i * STEP;
const STAR_POINTS: [number, number][] = [
  [3, 3],
  [3, 11],
  [11, 3],
  [11, 11],
  [7, 7],
];

export function GomokuView({ envelope, canControl, sendAction, currentUserId }: ActivityViewProps) {
  const state = envelope.state as GomokuState;
  const board = state.board ?? [];
  const players = state.players ?? {};
  const black = players.black;
  const white = players.white;
  const myColor = black?.userId === currentUserId ? 1 : white?.userId === currentUserId ? 2 : 0;
  const canPlay = state.status === "playing" && myColor !== 0 && state.turn === myColor;

  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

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
    if (!canPlay || pending) return;
    if (board[r]?.[c]) return;
    void send("move", { r, c });
  }

  let statusText = t("gomoku.waiting");
  if (state.status === "playing") {
    statusText = state.turn === 1 ? t("gomoku.turn.black") : t("gomoku.turn.white");
  } else if (state.status === "won") {
    statusText = state.winner === 1 ? t("gomoku.won.black") : t("gomoku.won.white");
  } else if (state.status === "draw") {
    statusText = t("gomoku.draw");
  }

  const seatCard = (color: "black" | "white", player: GomokuPlayer | undefined) => {
    const mine = player?.userId === currentUserId;
    const isTurn =
      state.status === "playing" &&
      ((color === "black" && state.turn === 1) || (color === "white" && state.turn === 2));
    return (
      <div
        className={cn(
          "flex items-center gap-2.5 rounded-2xl border-2 border-ink bg-white px-3 py-2 shadow-pop-sm",
          isTurn && "ring-2 ring-primary ring-offset-2 ring-offset-card",
        )}
      >
        <span
          className={cn(
            "flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 border-ink text-[10px] font-black",
            color === "black" ? "bg-[#2b1d20] text-white" : "bg-white text-ink",
          )}
        >
          {color === "black" ? "●" : "○"}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-black">
            {player ? player.name : t("gomoku.emptySeat")}
            {mine && <span className="ml-1 text-primary">({t("gomoku.you")})</span>}
          </p>
          <p className="text-[10px] font-semibold text-muted-foreground">
            {color === "black" ? t("gomoku.seat.black") : t("gomoku.seat.white")}
          </p>
        </div>
        {!player && (
          <Button
            size="sm"
            variant="secondary"
            disabled={pending}
            onClick={() => void send("seat", { color })}
          >
            {color === "black" ? t("gomoku.seat.black") : t("gomoku.seat.white")}
          </Button>
        )}
      </div>
    );
  };

  return (
    <div className="relative flex-1 p-5 sm:p-7">
      <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_220px]">
        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border-2 border-ink bg-honey px-3 py-1 text-xs font-black text-ink shadow-pop-sm">
              <Crown className="h-3.5 w-3.5" />
              {statusText}
              {pending && <Loader2 className="h-3 w-3 animate-spin" />}
            </span>
            <span className="font-mono text-[11px] font-black text-muted-foreground">
              {state.moveCount ?? 0} / 225
            </span>
          </div>

          <svg
            viewBox="0 0 560 560"
            className="mx-auto w-full max-w-[540px] touch-none select-none"
            role="img"
            aria-label={t("feature.gomoku")}
            data-stf-gomoku-board
          >
            <rect x="3" y="3" width="554" height="554" rx="18" fill="#f6d7a4" stroke="#3b2328" strokeWidth="6" />
            {Array.from({ length: SIZE }, (_, i) => (
              <g key={i}>
                <line
                  x1={coord(0)}
                  y1={coord(i)}
                  x2={coord(SIZE - 1)}
                  y2={coord(i)}
                  stroke="#3b2328"
                  strokeWidth={1.5}
                  opacity={0.75}
                />
                <line
                  x1={coord(i)}
                  y1={coord(0)}
                  x2={coord(i)}
                  y2={coord(SIZE - 1)}
                  stroke="#3b2328"
                  strokeWidth={1.5}
                  opacity={0.75}
                />
              </g>
            ))}
            {STAR_POINTS.map(([r, c]) => (
              <circle key={`star-${r}-${c}`} cx={coord(c)} cy={coord(r)} r={4} fill="#3b2328" />
            ))}
            {board.map((row, r) =>
              (row ?? []).map((cell, c) =>
                cell ? (
                  <g key={`stone-${r}-${c}`}>
                    <circle
                      cx={coord(c)}
                      cy={coord(r)}
                      r={16}
                      fill={cell === 1 ? "#2b1d20" : "#fffdf8"}
                      stroke="#3b2328"
                      strokeWidth={2.5}
                    />
                    <circle
                      cx={coord(c) - 5}
                      cy={coord(r) - 5}
                      r={3.5}
                      fill={cell === 1 ? "rgba(255,255,255,0.35)" : "rgba(255,255,255,0.9)"}
                    />
                  </g>
                ) : null,
              ),
            )}
            {state.lastMove && (
              <circle
                cx={coord(state.lastMove.c)}
                cy={coord(state.lastMove.r)}
                r={7}
                fill={state.lastMove.color === 1 ? "#ffc857" : "#ff7a59"}
                stroke="#3b2328"
                strokeWidth={2}
              />
            )}
            {(state.winningLine ?? []).map(([r, c]) => (
              <circle
                key={`win-${r}-${c}`}
                cx={coord(c)}
                cy={coord(r)}
                r={19}
                fill="none"
                stroke="#ff7a59"
                strokeWidth={4}
              />
            ))}
            {board.map((row, r) =>
              (row ?? []).map((cell, c) => (
                <rect
                  key={`hit-${r}-${c}`}
                  data-stf-cell={`${r}-${c}`}
                  x={coord(c) - 16}
                  y={coord(r) - 16}
                  width={32}
                  height={32}
                  fill="transparent"
                  className={canPlay && !cell ? "cursor-pointer" : "cursor-default"}
                  onClick={() => handleCell(r, c)}
                />
              )),
            )}
          </svg>

          <div className="flex flex-wrap items-center justify-between gap-2">
            {canControl || myColor !== 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                {myColor !== 0 && state.status === "playing" && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={pending}
                    onClick={() => void send("resign")}
                  >
                    <Flag className="h-3.5 w-3.5" />
                    {t("gomoku.resign")}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={pending}
                  onClick={() => void send("restart")}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {t("gomoku.restart")}
                </Button>
              </div>
            ) : (
              <span className="text-[11px] font-bold text-muted-foreground">
                {t("gomoku.spectator")}
              </span>
            )}
            {error && (
              <p role="alert" className="text-[11px] font-bold text-destructive">
                {error}
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-2.5">
          {seatCard("black", black)}
          {seatCard("white", white)}
          <div className="rounded-2xl border-2 border-ink/15 bg-secondary/40 p-3 text-[11px] font-semibold text-muted-foreground">
            <p>
              {t("gomoku.turn.black")} / {t("gomoku.turn.white")}
            </p>
            <p className="mt-1">
              {t("gomoku.lastMove")}：
              {state.lastMove
                ? `(${state.lastMove.r + 1}, ${state.lastMove.c + 1})`
                : "—"}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
