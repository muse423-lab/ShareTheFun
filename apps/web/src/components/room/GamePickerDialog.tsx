import * as Dialog from "@radix-ui/react-dialog";
import { Gamepad2, Pencil, X, type LucideIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { t, type MessageKey } from "@/i18n";
import { cn } from "@/lib/utils";

interface GamePickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pending?: boolean;
  /** Currently running game kind, highlighted in the picker (optional). */
  currentKind?: string;
  onPick: (kind: "gomoku" | "draw") => void;
}

const GAMES: {
  kind: "gomoku" | "draw";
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
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[calc(100vw-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-white/10 bg-elevated p-6 shadow-float focus:outline-none sm:p-7">
          <div className="flex items-start justify-between gap-3">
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

          <div className="mt-5 grid gap-3 sm:grid-cols-2">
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
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
