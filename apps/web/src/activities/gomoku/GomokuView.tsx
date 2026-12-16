import { useState } from "react";
import { Flag, Loader2, RotateCcw } from "lucide-react";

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
          "flex items-center gap-2.5 rounded-xl border px-3 py-2.5 transition-colors",
          isTurn
            ? "border-primary/50 bg-primary/[0.08]"
            : "border-white/8 bg-white/[0.03]",
        )}
      >
        <span
          className={cn(
            "flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-[10px] font-bold",
            color === "black"
              ? "border-white/20 bg-[#11151d] text-white/80"
              : "border-white/30 bg-[#f4f0ea] text-[#1a1216]",
          )}
        >
          {color === "black" ? "●" : "○"}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-semibold text-foreground">
            {player ? player.name : t("gomoku.emptySeat")}
            {mine && <span className="ml-1 text-[10px] font-medium text-primary">({t("gomoku.you")})</span>}
          </p>
          <p className="text-[10px] text-muted-foreground">
            {color === "black" ? t("gomoku.seat.black") : t("gomoku.seat.white")}
          </p>
        </div>
        {!player && (
          <Button
            size="sm"
            variant="secondary"
            className="h-8 shrink-0"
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
    <div className="relative flex min-h-full flex-col p-4 sm:p-5">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_230px]">
        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 rounded-lg border border-white/8 bg-white/[0.04] px-3 py-1.5 text-xs font-semibold text-foreground">
              <span
                className={cn(
                  "h-1.5 w-1.5 rounded-full",
                  state.status === "playing" ? "bg-primary" : "bg-mint",
                )}
              />
              {statusText}
              {pending && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />}
            </span>
            <span className="tabular font-mono text-[11px] text-muted-foreground">
              {state.moveCount ?? 0} / 225
            </span>
          </div>

          <svg
            viewBox="0 0 560 560"
            className="mx-auto w-full max-w-[540px] touch-none select-none rounded-xl shadow-card"
            role="img"
            aria-label={t("feature.gomoku")}
            data-stf-gomoku-board
          >
            <rect x="2" y="2" width="556" height="556" rx="16" fill="#e7c891" stroke="#0e1014" strokeWidth="4" />
            {Array.from({ length: SIZE }, (_, i) => (
              <g key={i}>
                <line
                  x1={coord(0)}
                  y1={coord(i)}
                  x2={coord(SIZE - 1)}
                  y2={coord(i)}
                  stroke="#5a4028"
                  strokeWidth={1.4}
                  opacity={0.7}
                />
                <line
                  x1={coord(i)}
                  y1={coord(0)}
                  x2={coord(i)}
                  y2={coord(SIZE - 1)}
                  stroke="#5a4028"
                  strokeWidth={1.4}
                  opacity={0.7}
                />
              </g>
            ))}
            {STAR_POINTS.map(([r, c]) => (
              <circle key={`star-${r}-${c}`} cx={coord(c)} cy={coord(r)} r={4} fill="#5a4028" />
            ))}
            {board.map((row, r) =>
              (row ?? []).map((cell, c) =>
                cell ? (
                  <g key={`stone-${r}-${c}`}>
                    <circle
                      cx={coord(c) + 1.5}
                      cy={coord(r) + 2}
                      r={16}
                      fill="rgba(0,0,0,0.22)"
                    />
                    <circle
                      cx={coord(c)}
                      cy={coord(r)}
                      r={16}
                      fill={cell === 1 ? "#141922" : "#f8f5ef"}
                      stroke={cell === 1 ? "#2c3646" : "#c9bba3"}
                      strokeWidth={2}
                    />
                    <circle
                      cx={coord(c) - 5}
                      cy={coord(r) - 5}
                      r={3.5}
                      fill={
                        cell === 1 ? "rgba(255,255,255,0.25)" : "rgba(255,255,255,0.95)"
                      }
                    />
                  </g>
                ) : null,
              ),
            )}
            {state.lastMove && (
              <circle
                cx={coord(state.lastMove.c)}
                cy={coord(state.lastMove.r)}
                r={6}
                fill="#ff7a59"
                stroke="#fff8f5"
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
              <span className="text-xs text-muted-foreground">{t("gomoku.spectator")}</span>
            )}
            {error && (
              <p role="alert" className="text-xs font-medium text-[#ffb4b4]">
                {error}
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-2.5">
          {seatCard("black", black)}
          {seatCard("white", white)}
          <div className="rounded-xl border border-white/8 bg-white/[0.02] p-3 text-[11px] leading-relaxed text-muted-foreground">
            <p>
              {t("gomoku.turn.black")} / {t("gomoku.turn.white")}
            </p>
            <p className="mt-1">
              {t("gomoku.lastMove")}：
              {state.lastMove ? `(${state.lastMove.r + 1}, ${state.lastMove.c + 1})` : "—"}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
