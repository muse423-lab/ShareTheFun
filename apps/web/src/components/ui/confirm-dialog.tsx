import * as Dialog from "@radix-ui/react-dialog";
import { AlertTriangle, Loader2, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  pending?: boolean;
  onConfirm: () => void;
}

/** Themed replacement for window.confirm (manga panel card, Radix dialog). */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  danger = false,
  pending = false,
  onConfirm,
}: ConfirmDialogProps) {
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[60] bg-ink/45 backdrop-blur-sm" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-[60] w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-3xl border-[3px] border-ink bg-card p-6 shadow-pop-lg focus:outline-none">
          <div
            aria-hidden
            className="halftone pointer-events-none absolute right-0 top-0 h-20 w-20 rounded-bl-3xl opacity-30"
          />
          <div className="relative flex items-start justify-between gap-3">
            <span
              className={cn(
                "flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border-2 border-ink shadow-pop-sm",
                danger ? "bg-[#ffd9d6] text-destructive" : "bg-honey text-ink",
              )}
            >
              <AlertTriangle className="h-5 w-5" />
            </span>
            <Dialog.Close asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("common.close")}
                className="h-8 w-8"
              >
                <X className="h-4 w-4" />
              </Button>
            </Dialog.Close>
          </div>
          <Dialog.Title className="relative mt-3 text-xl font-black tracking-tight">
            {title}
          </Dialog.Title>
          <Dialog.Description className="relative mt-1.5 text-sm font-semibold leading-relaxed text-muted-foreground">
            {description}
          </Dialog.Description>
          <div className="relative mt-5 flex justify-end gap-2.5">
            <Dialog.Close asChild>
              <Button type="button" variant="outline" disabled={pending}>
                {cancelLabel ?? t("common.cancel")}
              </Button>
            </Dialog.Close>
            <Button
              type="button"
              variant={danger ? "default" : "secondary"}
              onClick={onConfirm}
              disabled={pending}
              className={danger ? "bg-destructive hover:bg-destructive/90" : undefined}
            >
              {pending && <Loader2 className="h-4 w-4 animate-spin" />}
              {confirmLabel ?? t("common.confirm")}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
