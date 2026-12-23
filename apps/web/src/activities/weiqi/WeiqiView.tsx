import { useState } from "react";
import { Flag, Hand, Loader2, RefreshCw, Repeat } from "lucide-react";

import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import type { WeiqiPlayer, WeiqiState } from "@/lib/activity-types";
import { cn } from "@/lib/utils";
import type { ActivityViewProps } from "@/activities/types";

const CELL = 34;
const PAD = 24;

function starPoints(size: number): [number, number][] {
  const pts: [number, number][] = [];
  let coords: number[] = [];
  if (size === 9) coords = [2, 4, 6];
  else if (size === 13) coords = [3, 6, 9];
  else if (size === 19) coords = [3, 9, 15];
  if (size === 9) {
    for (const r of coords) for (const c of coords) {
      if ((r === 4) !== (c === 4)) continue;
      pts.push([r, c]);
    }
  } else if (size === 13) {
    for (const r of coords) for (const c of coords) {
      if (r !== 6 && c !== 6) continue;
      pts.push([r, c]);
    }
  } else {
    for (const r of coords) for (const c of coords) pts.push([r, c]);
  }
  return pts;
}

export function WeiqiView({ envelope, canControl, sendAction, currentUserId }: ActivityViewProps) {
  const state = envelope.state as WeiqiState;
  const size = state.size || 9;
  const board = state.board ?? [];
  const players = state.players ?? {};
  const black = players.black;
  const white = players.white;
  const myColor = black?.userId === currentUserId ? 1 : white?.userId === currentUserId ? 2 : 0;
  const myTurn = state.status === "playing" && myColor !== 0 && state.turn === myColor;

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

  function handlePoint(r: number, c: number) {
    if (pending || !myTurn) return;
    if ((board[r]?.[c] ?? 0) !== 0) return;
    void send("place", { r, c });
  }

  const total = PAD * 2 + (size - 1) * CELL;
  const px = (c: number) => PAD + c * CELL;
  const py = (r: number) => PAD + r * CELL;

  let statusText = t("weiqi.waiting");
  if (state.status === "playing") {
    statusText = state.turn === 1 ? t("weiqi.turn.black") : t("weiqi.turn.white");
  } else if (state.status === "won") {
    if (state.winReason === "resign") {
      statusText =
        state.result === "black" ? t("weiqi.won.black") : t("weiqi.won.white");
    } else if (state.result === "draw") {
      statusText = t("weiqi.result.draw");
    } else {
      statusText = state.result === "black" ? t("weiqi.won.black") : t("weiqi.won.white");
    }
  }
  const canPickSize =
    (canControl || myColor !== 0) &&
    (state.status === "waiting" || (state.status === "playing" && state.moveCount === 0 && state.passStreak === 0));
  const resultReason =
    state.status === "won" && state.winReason === "resign" ? t("weiqi.reason.resign") : "";

  const seatCard = (color: "black" | "white", player: WeiqiPlayer | undefined) => {
    const mine = player?.userId === currentUserId;
    const colorNum = color === "black" ? 1 : 2;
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
            "flex h-8 w-8 shrink-0 items-center justify-center rounded-full border",
            color === "white"
              ? "border-stone-light-line bg-stone-light text-stone-light-ink"
              : "border-stone-dark-line bg-stone-dark text-white/80",
          )}
        >
          {color === "black" ? "●" : "○"}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-semibold text-foreground">
            {player ? player.name : t("weiqi.emptySeat")}
            {mine && <span className="ml-1 text-[10px] font-medium text-primary">({t("weiqi.you")})</span>}
          </p>
          <p className="text-[10px] text-muted-foreground">
            {color === "black" ? t("weiqi.seat.blackLabel") : t("weiqi.seat.whiteLabel")}
          </p>
        </div>
        {!player && state.status === "waiting" && (
          <Button
            size="sm"
            variant="secondary"
            className="h-8 shrink-0"
            disabled={pending}
            onClick={() => void send("seat", { color })}
          >
            {color === "black" ? t("weiqi.seat.black") : t("weiqi.seat.white")}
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
              {resultReason && (
                <span className="text-[10px] font-medium text-muted-foreground">{resultReason}</span>
              )}
              {pending && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />}
            </span>
            <span className="tabular font-mono text-[11px] text-muted-foreground">
              {size} 路 {t("weiqi.moves")} {state.moveCount ?? 0}
            </span>
          </div>

          <div className="flex min-h-0 flex-1 items-center justify-center">
            <svg
              viewBox={`0 0 ${total} ${total}`}
              className="h-full max-h-full w-full max-w-full touch-none select-none rounded-2xl shadow-float"
              role="img"
              aria-label={t("feature.weiqi")}
              data-stf-weiqi-board
            >
              <rect x="2" y="2" width={total - 4} height={total - 4} rx="20" fill="var(--color-wood-light)" stroke="var(--color-wood-frame-mid)" strokeWidth="8" />
              {Array.from({ length: size }, (_, i) => (
                <g key={`grid-${i}`}>
                  <line
                    x1={px(0)}
                    y1={py(i)}
                    x2={px(size - 1)}
                    y2={py(i)}
                    stroke="var(--color-wood-frame)"
                    strokeWidth="1.2"
                    opacity="0.75"
                  />
                  <line
                    x1={px(i)}
                    y1={py(0)}
                    x2={px(i)}
                    y2={py(size - 1)}
                    stroke="var(--color-wood-frame)"
                    strokeWidth="1.2"
                    opacity="0.75"
                  />
                </g>
              ))}
              {starPoints(size).map(([r, c]) => (
                <circle key={`star-${r}-${c}`} cx={px(c)} cy={py(r)} r={Math.max(2.6, CELL * 0.08)} fill="var(--color-wood-frame)" />
              ))}

              {board.map((row, r) =>
                (row ?? []).map((cell, c) => {
                  if (!cell) return null;
                  const isBlack = cell === 1;
                  return (
                    <g key={`stone-${r}-${c}`} className="stone-in" pointerEvents="none">
                      <circle cx={px(c) + 1.2} cy={py(r) + 2} r={CELL * 0.46} fill="var(--color-black)" fillOpacity="0.2" />
                      <circle
                        cx={px(c)}
                        cy={py(r)}
                        r={CELL * 0.45}
                        fill={isBlack ? "var(--color-stone-dark)" : "var(--color-stone-light)"}
                        stroke={isBlack ? "var(--color-stone-dark-line)" : "var(--color-stone-light-line)"}
                        strokeWidth="1.5"
                      />
                      <circle
                        cx={px(c) - CELL * 0.14}
                        cy={py(r) - CELL * 0.14}
                        r={CELL * 0.1}
                        fill="var(--color-stone-light)" fillOpacity={isBlack ? 0.3 : 0.95}
                      />
                    </g>
                  );
                }),
              )}

              {state.lastMove && !state.lastMove.pass && state.lastMove.r >= 0 && (
                <circle
                  cx={px(state.lastMove.c)}
                  cy={py(state.lastMove.r)}
                  r={CELL * 0.5}
                  fill="none"
                  stroke="var(--color-accent)"
                  strokeWidth="2.4"
                  pointerEvents="none"
                />
              )}

              {Array.from({ length: size }, (_, r) =>
                Array.from({ length: size }, (_, c) => (
                  <rect
                    key={`hit-${r}-${c}`}
                    data-stf-weiqi-cell={`${r}-${c}`}
                    x={px(c) - CELL / 2}
                    y={py(r) - CELL / 2}
                    width={CELL}
                    height={CELL}
                    rx={Math.min(12, CELL * 0.22)}
                    fill="transparent"
                    className={myTurn && (board[r]?.[c] ?? 0) === 0 ? "weiqi-cell-hit cursor-pointer" : "cursor-default"}
                    onClick={() => handlePoint(r, c)}
                  />
                )),
              )}
            </svg>
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
            {canControl || myColor !== 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                {myColor !== 0 && state.status === "playing" && (
                  <>
                    <Button size="sm" variant="secondary" disabled={pending || !myTurn} onClick={() => void send("pass")}>
                      <Hand className="h-3.5 w-3.5" />
                      {t("weiqi.pass")}
                    </Button>
                    <Button size="sm" variant="outline" disabled={pending} onClick={() => void send("resign")}>
                      <Flag className="h-3.5 w-3.5" />
                      {t("weiqi.resign")}
                    </Button>
                  </>
                )}
                <Button size="sm" variant="secondary" disabled={pending} onClick={() => void send("restart", { swap: false })}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t("weiqi.restart")}
                </Button>
                <Button size="sm" variant="outline" disabled={pending} onClick={() => void send("restart", { swap: true })}>
                  <Repeat className="h-3.5 w-3.5" />
                  {t("weiqi.swapRestart")}
                </Button>
              </div>
            ) : (
              <span className="text-xs text-muted-foreground">{t("weiqi.spectator")}</span>
            )}
            {error && (
              <p role="alert" className="text-xs font-medium text-danger-ink">
                {error}
              </p>
            )}
          </div>
        </div>

        <div className="flex min-h-0 flex-col gap-2.5 overflow-y-auto">
          {seatCard("black", black)}
          {seatCard("white", white)}

          {canPickSize && (
            <div className="rounded-xl border border-white/8 bg-white/[0.02] p-3">
              <p className="mb-2 text-[11px] font-semibold text-muted-foreground">{t("weiqi.size.label")}</p>
              <div className="flex items-center gap-1.5">
                {[9, 13, 19].map((n) => (
                  <button
                    key={n}
                    type="button"
                    disabled={pending}
                    aria-pressed={size === n}
                    onClick={() => void send("size", { size: n })}
                    className={cn(
                      "h-7 flex-1 cursor-pointer rounded-lg border text-[11px] font-semibold transition-colors disabled:cursor-default",
                      size === n
                        ? "border-primary/60 bg-primary/20 text-primary"
                        : "border-white/10 bg-white/[0.03] text-muted-foreground hover:border-white/25 hover:text-foreground",
                    )}
                  >
                    {t("weiqi.size.n", { size: n })}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="rounded-xl border border-white/8 bg-white/[0.02] p-3 text-[11px] leading-relaxed text-muted-foreground">
            <p>
              {t("weiqi.captures", {
                black: state.blackCaptures ?? 0,
                white: state.whiteCaptures ?? 0,
              })}
            </p>
            {state.status === "won" && state.winReason === "score" && (
              <>
                <p className="mt-1 text-foreground">
                  {t("weiqi.score", {
                    black: (state.blackScore ?? 0).toFixed(1),
                    white: (state.whiteScore ?? 0).toFixed(1),
                  })}
                </p>
                <p className="mt-0.5">{t("weiqi.komi")}</p>
              </>
            )}
            <p className="mt-1">{t("weiqi.tip")}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
