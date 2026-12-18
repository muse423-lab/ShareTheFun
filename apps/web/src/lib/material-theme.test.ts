import { describe, expect, it } from "vitest";

import {
  DEFAULT_THEME_COLOR,
  THEME_PRESETS,
  TONE_STEPS,
  buildThemeTokens,
  contrastRatio,
  ensureContrast,
} from "@/lib/material-theme";

const HEX_RE = /^#[0-9a-f]{6}$/;

describe("material theme generator", () => {
  it("generates 5 tonal palettes with 13 steps each for every preset", () => {
    expect(TONE_STEPS).toHaveLength(13);
    for (const preset of THEME_PRESETS) {
      const { palette, vars } = buildThemeTokens(preset.color);
      for (const name of ["accent1", "accent2", "accent3", "neutral1", "neutral2"] as const) {
        expect(Object.keys(palette[name])).toHaveLength(13);
        for (const tone of TONE_STEPS) {
          expect(palette[name][tone]).toMatch(HEX_RE);
        }
      }
      for (const prefix of [
        "--color-accent-1-0",
        "--color-accent-2-500",
        "--color-accent-3-1000",
        "--color-neutral-1-900",
        "--color-neutral-2-50",
      ]) {
        expect(vars[prefix]).toMatch(HEX_RE);
      }
    }
  });

  it("falls back to the default theme for missing or invalid colors", () => {
    expect(buildThemeTokens("").source).toBe(DEFAULT_THEME_COLOR);
    expect(buildThemeTokens("not-a-color").source).toBe(DEFAULT_THEME_COLOR);
    expect(buildThemeTokens("#abc").source).toBe(DEFAULT_THEME_COLOR);
    expect(buildThemeTokens("#AABBCC").source).toBe("#aabbcc");
  });

  it("keeps text and controls at WCAG AA contrast", () => {
    for (const preset of THEME_PRESETS) {
      const { vars } = buildThemeTokens(preset.color);
      const v = (name: string) => vars[name];

      expect(contrastRatio(v("--color-foreground"), v("--color-background"))).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(v("--color-foreground"), v("--color-panel"))).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(v("--color-muted-foreground"), v("--color-panel"))).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(v("--color-primary"), v("--color-panel"))).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(v("--color-primary-foreground"), v("--color-primary"))).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(v("--color-accent-foreground"), v("--color-accent"))).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(v("--color-destructive-foreground"), v("--color-destructive"))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("ensureContrast nudges low contrast foregrounds until they pass", () => {
    const fixed = ensureContrast("#444444", "#111111", 4.5);
    expect(contrastRatio(fixed, "#111111")).toBeGreaterThanOrEqual(4.5);
  });
});
