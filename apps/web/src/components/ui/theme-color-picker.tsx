import { Palette } from "lucide-react";

import { t } from "@/i18n";
import { DEFAULT_THEME_COLOR, THEME_PRESETS } from "@/lib/material-theme";
import { cn } from "@/lib/utils";

interface ThemeColorPickerProps {
  value: string;
  onChange: (color: string) => void;
  disabled?: boolean;
}

/**
 * Room theme accent chooser: preset swatches from the Material You presets,
 * a "default" chip (inherit global theme) and a custom color input.
 */
export function ThemeColorPicker({ value, onChange, disabled = false }: ThemeColorPickerProps) {
  const normalized = value.trim().toLowerCase();
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          disabled={disabled}
          aria-pressed={normalized === ""}
          onClick={() => onChange("")}
          className={cn(
            "h-8 cursor-pointer rounded-full border px-3 text-[11px] font-semibold transition-colors disabled:cursor-default disabled:opacity-50",
            normalized === ""
              ? "border-primary/60 bg-primary/15 text-primary"
              : "border-white/10 bg-white/[0.03] text-muted-foreground hover:text-foreground",
          )}
        >
          {t("rooms.themeColor.default")}
        </button>
        {THEME_PRESETS.map((preset) => {
          const active = normalized === preset.color;
          return (
            <button
              key={preset.color}
              type="button"
              disabled={disabled}
              aria-label={preset.name}
              aria-pressed={active}
              title={preset.name}
              onClick={() => onChange(preset.color)}
              style={{ backgroundColor: preset.color }}
              className={cn(
                "h-7 w-7 cursor-pointer rounded-full border-2 transition-all duration-150 hover:scale-110 disabled:cursor-default disabled:opacity-50",
                active
                  ? "scale-110 border-white shadow-[0_0_0_2px_var(--color-primary)]"
                  : "border-white/20",
              )}
            />
          );
        })}
        <label
          title={t("rooms.themeColor.custom")}
          style={{ backgroundColor: normalized || DEFAULT_THEME_COLOR }}
          className="relative inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-2 border-white/20 text-[#141120] transition-transform hover:scale-110"
        >
          <Palette className="h-3.5 w-3.5 drop-shadow-[0_1px_2px_rgba(255,255,255,0.45)]" />
          <input
            type="color"
            disabled={disabled}
            aria-label={t("rooms.themeColor.custom")}
            value={/^#[0-9a-f]{6}$/.test(normalized) ? normalized : DEFAULT_THEME_COLOR}
            onChange={(e) => onChange(e.target.value.toUpperCase())}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default"
          />
        </label>
      </div>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        {t("rooms.themeColor.hint")}
      </p>
    </div>
  );
}
