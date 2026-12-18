import { Moon, Sun } from "lucide-react";

import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { useThemeStore } from "@/stores/theme";

/** Compact dark/light theme switch; persists the preference in localStorage. */
export function ThemeToggle({ className }: { className?: string }) {
  const mode = useThemeStore((s) => s.mode);
  const toggle = useThemeStore((s) => s.toggle);
  const label = mode === "dark" ? t("theme.switchToLight") : t("theme.switchToDark");
  return (
    <button
      type="button"
      onClick={toggle}
      title={label}
      aria-label={label}
      aria-pressed={mode === "light"}
      className={cn(
        "reveal inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border border-white/10 bg-white/[0.04] text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground",
        className,
      )}
    >
      {mode === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
    </button>
  );
}
