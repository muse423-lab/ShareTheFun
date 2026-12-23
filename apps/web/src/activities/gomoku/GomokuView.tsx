import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Flag, Loader2, RotateCcw, Trophy, X } from "lucide-react";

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
  const [dismissedRound, setDismissedRound] = useState<string | null>(null);
  const [swapFirst, setSwapFirst] = useState(false);

  const ended = state.status === "won" || state.status === "draw";
  const roundKey = `${state.status}-${state.startedAt ?? 0}-${state.moveCount ?? 0}`;
  const showEndDialog = ended && dismissedRound !== roundKey;
  const canRestart = canControl || myColor !== 0;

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

  async function handleEndRestart() {
    const ok = await send("restart", { swap: swapFirst });
    if (ok) {
      setSwapFirst(false);
      setDismissedRound(null);
    }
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
              ? "border-stone-dark-line bg-stone-dark text-white/80"
              : "border-stone-light-line bg-stone-light text-stone-light-ink",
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
              {pending && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />}
            </span>
            <span className="tabular font-mono text-[11px] text-muted-foreground">
              {state.moveCount ?? 0} / 225
            </span>
          </div>

          <div className="flex min-h-0 flex-1 items-center justify-center">
          <svg
            viewBox="0 0 560 560"
            className="h-full max-h-full w-full max-w-full touch-none select-none rounded-2xl shadow-float"
            role="img"
            aria-label={t("feature.gomoku")}
            data-stf-gomoku-board
          >
            <defs>
              <linearGradient id="gomoku-wood" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="var(--color-wood-light)" />
                <stop offset="55%" stopColor="var(--color-wood-mid)" />
                <stop offset="100%" stopColor="var(--color-wood-shade)" />
              </linearGradient>
              <pattern id="gomoku-grain" width="64" height="18" patternUnits="userSpaceOnUse">
                <path d="M0 9 Q32 3 64 9" stroke="var(--color-wood-line)" strokeOpacity="0.22" strokeWidth="1.2" fill="none" />
                <path d="M0 16 Q32 11 64 16" stroke="var(--color-wood-sheen)" strokeOpacity="0.1" strokeWidth="1" fill="none" />
              </pattern>
            </defs>
            <rect x="2" y="2" width="556" height="556" rx="20" fill="url(#gomoku-wood)" stroke="var(--color-wood-frame-deep)" strokeWidth="8" />
            <rect x="10" y="10" width="540" height="540" rx="14" fill="url(#gomoku-grain)" />
            {Array.from({ length: SIZE }, (_, i) => (
              <g key={i}>
                <line
                  x1={coord(0)}
                  y1={coord(i)}
                  x2={coord(SIZE - 1)}
                  y2={coord(i)}
                  stroke="var(--color-wood-line)"
                  strokeWidth={1.4}
                  opacity={0.7}
                />
                <line
                  x1={coord(i)}
                  y1={coord(0)}
                  x2={coord(i)}
                  y2={coord(SIZE - 1)}
                  stroke="var(--color-wood-line)"
                  strokeWidth={1.4}
                  opacity={0.7}
                />
              </g>
            ))}
            {STAR_POINTS.map(([r, c]) => (
              <circle key={`star-${r}-${c}`} cx={coord(c)} cy={coord(r)} r={4} fill="var(--color-wood-line)" />
            ))}
            {board.map((row, r) =>
              (row ?? []).map((cell, c) =>
                cell ? (
                  <g key={`stone-${r}-${c}`} className="stone-in">
                    <circle
                      cx={coord(c) + 1.5}
                      cy={coord(r) + 2}
                      r={16}
                      fill="var(--color-black)" fillOpacity="0.22"
                    />
                    <circle
                      cx={coord(c)}
                      cy={coord(r)}
                      r={16}
                      fill={cell === 1 ? "var(--color-stone-dark)" : "var(--color-stone-light)"}
                      stroke={cell === 1 ? "var(--color-stone-dark-line)" : "var(--color-stone-light-line)"}
                      strokeWidth={2}
                    />
                    <circle
                      cx={coord(c) - 5}
                      cy={coord(r) - 5}
                      r={3.5}
                      fill="var(--color-stone-light)"
                      fillOpacity={cell === 1 ? 0.3 : 0.95}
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
                fill="var(--color-primary)"
                stroke="var(--color-stone-light-ink)"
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
                stroke="var(--color-accent)"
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
                  rx={14}
                  fill="transparent"
                  className={canPlay && !cell ? "gomoku-cell-hit cursor-pointer" : "cursor-default"}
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
              <p role="alert" className="text-xs font-medium text-danger-ink">
                {error}
              </p>
            )}
          </div>
        </div>

        <div className="flex min-h-0 flex-col gap-2.5 overflow-y-auto">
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

      <Dialog.Root
        open={showEndDialog}
        onOpenChange={(open) => {
          if (!open && !pending) setDismissedRound(roundKey);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="stf-overlay fixed inset-0 z-[60] bg-black/55" />
          <Dialog.Content
            className="fixed left-1/2 top-1/2 z-[60] max-h-[80vh] w-[90vw] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto acrylic rounded-2xl p-6 focus:outline-none"
            data-stf-gomoku-end-dialog
          >
            <div className="flex items-start justify-between gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">
                <Trophy className="h-5 w-5" />
              </span>
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("common.close")}
                className="h-8 w-8"
                disabled={pending}
                onClick={() => setDismissedRound(roundKey)}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
            <Dialog.Title className="mt-3 text-lg font-bold tracking-tight">{statusText}</Dialog.Title>
            <Dialog.Description className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
              {t("gomoku.end.desc")}
            </Dialog.Description>
            {canRestart ? (
              <>
                <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-3">
                  <input
                    type="checkbox"
                    data-stf-swap-first
                    checked={swapFirst}
                    disabled={pending}
                    onChange={(e) => setSwapFirst(e.target.checked)}
                    style={{ accentColor: "var(--color-primary)" }}
                    className="mt-0.5 h-4 w-4"
                  />
                  <span>
                    <span className="block text-sm font-semibold text-foreground">
                      {t("gomoku.end.swap")}
                    </span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {t("gomoku.end.swapHint")}
                    </span>
                  </span>
                </label>
                <div className="mt-6 flex justify-end gap-3">
                  <Button
                    variant="outline"
                    disabled={pending}
                    onClick={() => setDismissedRound(roundKey)}
                  >
                    {t("gomoku.end.cancel")}
                  </Button>
                  <Button disabled={pending} onClick={() => void handleEndRestart()}>
                    {pending ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <RotateCcw className="h-4 w-4" />
                    )}
                    {t("gomoku.end.again")}
                  </Button>
                </div>
              </>
            ) : (
              <>
                <p className="mt-4 text-xs text-muted-foreground">{t("gomoku.end.spectator")}</p>
                <div className="mt-6 flex justify-end">
                  <Button variant="outline" onClick={() => setDismissedRound(roundKey)}>
                    {t("common.close")}
                  </Button>
                </div>
              </>
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
