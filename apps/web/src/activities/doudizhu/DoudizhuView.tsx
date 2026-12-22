import { useEffect, useMemo, useState } from "react";
import { Check, Club, Diamond, Flag, Heart, Loader2, RefreshCw, Spade, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { t, type MessageKey } from "@/i18n";
import type { DdzCombo, DdzPrivateData, DdzState } from "@/lib/activity-types";
import { cn } from "@/lib/utils";
import type { ActivityViewProps } from "@/activities/types";

const RANK_LABELS = ["3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A", "2"];
const SUIT_ICONS = [Spade, Heart, Club, Diamond] as const;

interface CardInfo {
  rank: number;
  label: string;
  suit: number;
  red: boolean;
}

function cardInfo(card: number): CardInfo {
  if (card === 52) return { rank: 16, label: "小王", suit: -1, red: false };
  if (card === 53) return { rank: 17, label: "大王", suit: -1, red: true };
  const rankIdx = Math.floor(card / 4);
  const suitIdx = card % 4;
  return {
    rank: rankIdx + 3,
    label: RANK_LABELS[rankIdx] ?? "?",
    suit: suitIdx,
    red: suitIdx === 1 || suitIdx === 3,
  };
}

function sortCards(cards: number[]): number[] {
  return [...cards].sort((a, b) => {
    const ra = cardInfo(a).rank;
    const rb = cardInfo(b).rank;
    return ra !== rb ? ra - rb : a - b;
  });
}

function comboLabel(combo: DdzCombo): string {
  const key = `doudizhu.combo.${combo.type}` as MessageKey;
  return t(key);
}

function CardFace({
  card,
  selected = false,
  onClick,
  small = false,
}: {
  card: number;
  selected?: boolean;
  onClick?: () => void;
  small?: boolean;
}) {
  const info = cardInfo(card);
  const isJoker = card >= 52;
  const SuitIcon = info.suit >= 0 ? SUIT_ICONS[info.suit] : null;
  const cls = cn(
    "relative flex flex-col items-center justify-center rounded-md border bg-card-face shadow-card transition-transform",
    small ? "h-10 w-8 text-[10px]" : "h-14 w-10 text-xs",
    isJoker ? "text-[11px] font-bold" : "font-bold",
    info.red ? "text-card-red" : "text-card-ink",
    selected
      ? "-translate-y-2 border-primary ring-2 ring-primary/60"
      : "border-card-face-line hover:-translate-y-0.5 hover:border-primary/60",
    onClick && "cursor-pointer",
  );
  const content = (
    <>
      {isJoker ? (
        <span className="leading-tight">{info.label === "小王" ? "小王" : "大王"}</span>
      ) : (
        <>
          <span className={cn("leading-none", small ? "text-[11px]" : "text-sm")}>{info.label}</span>
          {SuitIcon && (
            <SuitIcon className={cn("leading-none", small ? "h-2.5 w-2.5" : "h-3 w-3")} aria-hidden />
          )}
        </>
      )}
    </>
  );
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-pressed={selected}
        className={cls}
        data-stf-ddz-card={card}
      >
        {content}
      </button>
    );
  }
  return <div className={cls}>{content}</div>;
}

export function DoudizhuView({
  envelope,
  canControl,
  sendAction,
  currentUserId,
  privateData,
}: ActivityViewProps) {
  const state = envelope.state as DdzState;
  const players = state.players ?? {};
  const priv = (privateData as DdzPrivateData | undefined) ?? undefined;
  const seatOf = (i: number) => players[String(i)];
  const mySeat = useMemo(() => {
    for (let i = 0; i < 3; i++) {
      if (seatOf(i)?.userId === currentUserId) return i;
    }
    return priv?.seat ?? -1;
  }, [players, currentUserId, priv?.seat]);
  const hand = useMemo(
    () => sortCards(mySeat >= 0 && priv?.seat === mySeat ? (priv.hand ?? []) : []),
    [priv, mySeat],
  );

  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());

  useEffect(() => {
    setSelected(new Set());
  }, [state.turn, state.status, hand.length]);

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

  function toggleCard(card: number) {
    if (pending) return;
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(card)) next.delete(card);
      else next.add(card);
      return next;
    });
  }

  async function handlePlay() {
    if (selected.size === 0) {
      setError(t("doudizhu.chooseCards"));
      return;
    }
    const ok = await send("play", { cards: [...selected] });
    if (ok) setSelected(new Set());
  }

  const myTurn = state.status === "playing" && mySeat >= 0 && state.turn === mySeat;
  const bidTurn = state.status === "bidding" && mySeat >= 0 && state.bidTurn === mySeat;
  const canRestart = canControl || mySeat >= 0;
  const statusText =
    state.status === "waiting"
      ? t("doudizhu.waiting")
      : state.status === "bidding"
        ? t("doudizhu.bidding")
        : state.status === "playing"
          ? t("doudizhu.turn", { name: seatOf(state.turn)?.name ?? "?" })
          : state.winner === "landlord"
            ? t("doudizhu.won.landlord")
            : t("doudizhu.won.peasants");

  const lastPlay = state.lastPlay;
  const lastPlayerName = lastPlay ? seatOf(lastPlay.seat)?.name ?? t("doudizhu.seat.n", { seat: lastPlay.seat + 1 }) : "";

  const seatCard = (i: number) => {
    const p = seatOf(i);
    const mine = p?.userId === currentUserId;
    const isTurn =
      (state.status === "playing" && state.turn === i) ||
      (state.status === "bidding" && state.bidTurn === i);
    const isLandlord = state.landlord === i;
    const roleLabel =
      state.landlord >= 0
        ? isLandlord
          ? t("doudizhu.role.landlord")
          : t("doudizhu.role.peasant")
        : null;
    return (
      <div
        key={i}
        className={cn(
          "flex items-center gap-2.5 rounded-xl border px-3 py-2.5 transition-colors",
          isTurn ? "border-primary/50 bg-primary/[0.08]" : "border-white/8 bg-white/[0.03]",
        )}
      >
        <span
          className={cn(
            "flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-xs font-bold",
            isLandlord
              ? "border-honey/50 bg-honey/15 text-honey"
              : "border-white/15 bg-white/[0.05] text-foreground/80",
          )}
        >
          {isLandlord ? "地" : i + 1}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-semibold text-foreground">
            {p ? p.name : t("doudizhu.emptySeat")}
            {mine && <span className="ml-1 text-[10px] font-medium text-primary">({t("doudizhu.you")})</span>}
          </p>
          <p className="text-[10px] text-muted-foreground">
            {p ? (
              <>
                {roleLabel ? `${roleLabel}，` : ""}
                {t("doudizhu.cardsLeft", { count: state.handCounts?.[i] ?? 0 })}
              </>
            ) : (
              t("doudizhu.seat.n", { seat: i + 1 })
            )}
          </p>
        </div>
        {!p && state.status === "waiting" && (
          <Button
            size="sm"
            variant="secondary"
            className="h-7 shrink-0 px-2 text-[11px]"
            disabled={pending}
            onClick={() => void send("seat", { seat: i })}
          >
            {t("doudizhu.join")}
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
                  state.status === "playing" || state.status === "bidding" ? "bg-primary" : "bg-mint",
                )}
              />
              {statusText}
              {pending && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />}
            </span>
            <span className="tabular font-mono text-[11px] text-muted-foreground">
              {t("doudizhu.rounds", { count: state.moveCount ?? 0 })}
            </span>
          </div>

          <div className="game-felt force-dark flex min-h-0 flex-1 flex-col items-center justify-center gap-3 rounded-2xl p-4">
            {state.kitty && state.kitty.length > 0 && (
              <div className="flex flex-col items-center gap-1">
                <span className="text-[10px] font-semibold text-muted-foreground">
                  {t("doudizhu.kitty")}
                </span>
                <div className="flex items-center gap-1">
                  {sortCards(state.kitty).map((c) => (
                    <CardFace key={`kitty-${c}`} card={c} small />
                  ))}
                </div>
              </div>
            )}

            {state.status === "bidding" && (
              <div className="flex flex-col items-center gap-1 text-center text-xs text-muted-foreground">
                <p>
                  {t("doudizhu.bid.status", {
                    name: seatOf(state.bidTurn)?.name ?? "?",
                    score: state.highestBid,
                  })}
                </p>
                {state.highestBidder >= 0 && (
                  <p className="text-[11px]">
                    {t("doudizhu.bid.current", {
                      name: seatOf(state.highestBidder)?.name ?? "?",
                      score: state.highestBid,
                    })}
                  </p>
                )}
              </div>
            )}

            {state.status === "playing" && (
              <div className="flex flex-col items-center gap-1.5" data-stf-ddz-lastplay>
                {lastPlay ? (
                  <>
                    <p className="text-[11px] font-semibold text-foreground/90">
                      {lastPlayerName}：{comboLabel(lastPlay.combo)}
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-1">
                      {sortCards(lastPlay.cards).map((c) => (
                        <CardFace key={`last-${c}`} card={c} small />
                      ))}
                    </div>
                  </>
                ) : (
                  <p className="text-xs text-muted-foreground">{t("doudizhu.table.empty")}</p>
                )}
              </div>
            )}

            {state.status === "won" && (
              <div className="flex flex-col items-center gap-2 text-center">
                <p className="text-lg font-extrabold tracking-tight text-foreground">
                  {state.winner === "landlord" ? t("doudizhu.won.landlord") : t("doudizhu.won.peasants")}
                </p>
                <p className="text-xs text-muted-foreground">{t("doudizhu.won.hint")}</p>
              </div>
            )}

            {state.status === "waiting" && (
              <p className="max-w-xs text-center text-xs leading-relaxed text-muted-foreground">
                {t("doudizhu.waitingHint")}
              </p>
            )}
          </div>

          <div className="flex shrink-0 flex-col gap-2.5">
            {mySeat >= 0 && (
              <div className="flex flex-wrap items-end justify-center gap-1" data-stf-ddz-hand>
                {hand.length === 0 ? (
                  <span className="py-3 text-xs text-muted-foreground">
                    {state.status === "won" ? t("doudizhu.hand.empty") : t("doudizhu.hand.waiting")}
                  </span>
                ) : (
                  hand.map((c) => (
                    <CardFace
                      key={`hand-${c}`}
                      card={c}
                      selected={selected.has(c)}
                      onClick={myTurn ? () => toggleCard(c) : undefined}
                    />
                  ))
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {state.status === "bidding" && mySeat >= 0 && bidTurn && (
                  <>
                    <Button size="sm" variant="outline" disabled={pending} onClick={() => void send("bid", { score: 0 })}>
                      <X className="h-3.5 w-3.5" />
                      {t("doudizhu.bid.pass")}
                    </Button>
                    {[1, 2, 3].map((score) => (
                      <Button
                        key={score}
                        size="sm"
                        variant={score === 3 ? "default" : "secondary"}
                        disabled={pending || score <= (state.highestBid ?? 0)}
                        onClick={() => void send("bid", { score })}
                      >
                        {t("doudizhu.bid.score", { score })}
                      </Button>
                    ))}
                  </>
                )}

                {state.status === "playing" && mySeat >= 0 && myTurn && (
                  <>
                    <Button size="sm" disabled={pending || selected.size === 0} onClick={() => void handlePlay()}>
                      <Check className="h-3.5 w-3.5" />
                      {t("doudizhu.play")}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={pending || !lastPlay || lastPlay.seat === mySeat}
                      onClick={() => void send("pass")}
                    >
                      <X className="h-3.5 w-3.5" />
                      {t("doudizhu.pass")}
                    </Button>
                  </>
                )}

                {mySeat >= 0 && state.status === "playing" && (
                  <Button size="sm" variant="outline" disabled={pending} onClick={() => void send("resign")}>
                    <Flag className="h-3.5 w-3.5" />
                    {t("doudizhu.resign")}
                  </Button>
                )}

                {canRestart && state.status !== "waiting" && (
                  <Button size="sm" variant="secondary" disabled={pending} onClick={() => void send("restart")}>
                    <RefreshCw className="h-3.5 w-3.5" />
                    {t("doudizhu.restart")}
                  </Button>
                )}
              </div>
              {error && (
                <p role="alert" className="text-xs font-medium text-danger-ink">
                  {error}
                </p>
              )}
            </div>
          </div>
        </div>

        <div className="flex min-h-0 flex-col gap-2.5 overflow-y-auto">
          {[0, 1, 2].map((i) => seatCard(i))}
          <div className="rounded-xl border border-white/8 bg-white/[0.02] p-3 text-[11px] leading-relaxed text-muted-foreground">
            <p>{t("doudizhu.tip.rules")}</p>
            <p className="mt-1">{t("doudizhu.tip.combos")}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
