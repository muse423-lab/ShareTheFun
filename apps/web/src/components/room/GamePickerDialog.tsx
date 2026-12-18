import * as Dialog from "@radix-ui/react-dialog";
import { Castle, CircleDot, Gamepad2, Pencil, Spade, X, type LucideIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { t, type MessageKey } from "@/i18n";
import { cn } from "@/lib/utils";

interface GamePickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pending?: boolean;
  /** Currently running game kind, highlighted in the picker (optional). */
  currentKind?: string;
  onPick: (kind: GameKind) => void;
}

export type GameKind = "gomoku" | "draw" | "xiangqi" | "weiqi" | "doudizhu";

const GAMES: {
  kind: GameKind;
  labelKey: MessageKey;
  descKey: MessageKey;
  icon: LucideIcon;
}[] = [
  {
    kind: "gomoku",
    labelKey: "feature.gomoku",
    descKey: "games.gomoku.desc",
    icon: Gamepad2,
  },
  {
    kind: "draw",
    labelKey: "feature.draw",
    descKey: "games.draw.desc",
    icon: Pencil,
  },
  {
    kind: "xiangqi",
    labelKey: "feature.xiangqi",
    descKey: "games.xiangqi.desc",
    icon: Castle,
  },
  {
    kind: "weiqi",
    labelKey: "feature.weiqi",
    descKey: "games.weiqi.desc",
    icon: CircleDot,
  },
  {
    kind: "doudizhu",
    labelKey: "feature.doudizhu",
    descKey: "games.doudizhu.desc",
    icon: Spade,
  },
];

/** Second step after choosing "一起玩" in the management tab. */
export function GamePickerDialog({
  open,
  onOpenChange,
  pending = false,
  currentKind,
  onPick,
}: GamePickerDialogProps) {
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/45" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[80vh] w-[90vw] max-w-xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-white/10 bg-elevated shadow-float focus:outline-none max-sm:inset-x-0 max-sm:bottom-0 max-sm:top-auto max-sm:w-full max-sm:max-w-none max-sm:max-h-[85vh] max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-b-none max-sm:rounded-t-xl">
          <div className="flex shrink-0 items-start justify-between gap-3 px-6 pb-4 pt-6">
            <div>
              <Dialog.Title className="text-xl font-bold tracking-tight">
                {t("games.pick.title")}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-muted-foreground">
                {t("games.pick.desc")}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button variant="ghost" size="icon" aria-label={t("common.close")}>
                <X className="h-4 w-4" />
              </Button>
            </Dialog.Close>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
          <div className="grid gap-3 sm:grid-cols-2">
            {GAMES.map(({ kind, labelKey, descKey, icon: Icon }) => {
              const active = currentKind === kind;
              return (
                <button
                  key={kind}
                  type="button"
                  aria-label={t(labelKey)}
                  disabled={pending}
                  onClick={() => onPick(kind)}
                  className={cn(
                    "flex cursor-pointer flex-col gap-2.5 rounded-xl border p-4 text-left transition-all duration-150 disabled:opacity-50",
                    active
                      ? "border-primary/60 bg-primary/15"
                      : "border-white/10 bg-white/[0.03] hover:border-primary/40 hover:bg-white/[0.06]",
                  )}
                >
                  <span
                    className={cn(
                      "flex h-10 w-10 items-center justify-center rounded-xl",
                      active ? "bg-primary/25 text-primary" : "bg-primary/15 text-primary",
                    )}
                  >
                    <Icon className="h-5 w-5" />
                  </span>
                  <span className="flex items-center gap-2 text-sm font-bold text-foreground">
                    {t(labelKey)}
                    {active && (
                      <span className="rounded-md bg-primary/25 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
                        {t("games.current.badge")}
                      </span>
                    )}
                  </span>
                  <span className="text-[11px] leading-relaxed text-muted-foreground">
                    {t(descKey)}
                  </span>
                </button>
              );
            })}
          </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
