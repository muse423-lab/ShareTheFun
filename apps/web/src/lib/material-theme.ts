/**
 * Material You–inspired dynamic color engine (zero dependencies).
 *
 * A single source color (a room's theme color) is expanded into five tonal
 * palettes (accent 1–3 + neutral 1–2), each with 13 lightness variants, and
 * mapped onto the semantic CSS variables used by Tailwind utilities.
 * Colors are generated in OKLCH so perceptual lightness stays predictable and
 * every text/surface pair is contrast-checked to WCAG AA (>= 4.5:1).
 *
 * Both a dark and a light semantic mapping are supported; the active mode is
 * persisted in localStorage and can be toggled at runtime.
 */

export type ThemeMode = "dark" | "light";

export const DEFAULT_THEME_COLOR = "#c4b5fd";
const MODE_STORAGE_KEY = "stf-theme-mode";

export const THEME_PRESETS = [
  { color: "#c4b5fd", name: "薰衣草" },
  { color: "#ff9ed2", name: "樱粉" },
  { color: "#7ce8d5", name: "薄荷" },
  { color: "#8bb8ff", name: "晴空" },
  { color: "#ffd28e", name: "暖金" },
  { color: "#ff9a8b", name: "珊瑚" },
  { color: "#b8a1ff", name: "紫罗兰" },
  { color: "#9be7ff", name: "冰青" },
  { color: "#a5e887", name: "新绿" },
  { color: "#f7a8c4", name: "蔷薇" },
  { color: "#ffb86b", name: "落日" },
  { color: "#6ee7c8", name: "碧玉" },
] as const;

export const TONE_STEPS = [0, 50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950, 1000] as const;

const TONE_L: Record<number, number> = {
  0: 0.08,
  50: 0.13,
  100: 0.17,
  200: 0.235,
  300: 0.31,
  400: 0.4,
  500: 0.5,
  600: 0.6,
  700: 0.7,
  800: 0.79,
  900: 0.88,
  950: 0.93,
  1000: 0.98,
};

export interface ThemePalette {
  accent1: Record<number, string>;
  accent2: Record<number, string>;
  accent3: Record<number, string>;
  neutral1: Record<number, string>;
  neutral2: Record<number, string>;
}

export interface ThemeTokens {
  source: string;
  mode: ThemeMode;
  palette: ThemePalette;
  vars: Record<string, string>;
}

interface RGB {
  r: number;
  g: number;
  b: number;
}

interface Oklch {
  l: number;
  c: number;
  h: number;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function normalizeHex(input: string | null | undefined): string | null {
  if (!input) return null;
  const raw = input.trim();
  const withHash = raw.startsWith("#") ? raw : `#${raw}`;
  return /^#[0-9a-fA-F]{6}$/.test(withHash) ? withHash.toLowerCase() : null;
}

export function hexToRgb(hex: string): RGB {
  const clean = hex.replace("#", "");
  return {
    r: parseInt(clean.slice(0, 2), 16) / 255,
    g: parseInt(clean.slice(2, 4), 16) / 255,
    b: parseInt(clean.slice(4, 6), 16) / 255,
  };
}

export function rgbToHex({ r, g, b }: RGB): string {
  const to = (v: number) =>
    Math.round(clamp(v, 0, 1) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${to(r)}${to(g)}${to(b)}`;
}

function srgbToLinear(v: number): number {
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(v: number): number {
  return v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
}

function rgbToOklch({ r, g, b }: RGB): Oklch {
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);
  const l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
  const m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
  const s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;
  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);
  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const b2 = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;
  const c = Math.sqrt(a * a + b2 * b2);
  let h = (Math.atan2(b2, a) * 180) / Math.PI;
  if (h < 0) h += 360;
  return { l: L, c, h };
}

function oklchToLinearRgb({ l, c, h }: Oklch): [number, number, number] {
  const rad = (h * Math.PI) / 180;
  const a = c * Math.cos(rad);
  const b = c * Math.sin(rad);
  const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = l - 0.0894841775 * a - 1.291485548 * b;
  const L = l_ ** 3;
  const M = m_ ** 3;
  const S = s_ ** 3;
  return [
    4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
    -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
    -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S,
  ];
}

function inGamut(lch: Oklch): boolean {
  const [r, g, b] = oklchToLinearRgb(lch);
  const eps = 0.0005;
  return r >= -eps && r <= 1 + eps && g >= -eps && g <= 1 + eps && b >= -eps && b <= 1 + eps;
}

/** Convert OKLCH to hex, reducing chroma until the color fits in sRGB. */
export function oklchToHex(l: number, c: number, h: number): string {
  const safeL = clamp(l, 0, 1);
  let chroma = Math.max(0, c);
  if (!inGamut({ l: safeL, c: chroma, h })) {
    let lo = 0;
    let hi = chroma;
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut({ l: safeL, c: mid, h })) lo = mid;
      else hi = mid;
    }
    chroma = lo;
  }
  const [lr, lg, lb] = oklchToLinearRgb({ l: safeL, c: chroma, h });
  return rgbToHex({
    r: linearToSrgb(clamp(lr, 0, 1)),
    g: linearToSrgb(clamp(lg, 0, 1)),
    b: linearToSrgb(clamp(lb, 0, 1)),
  });
}

function withHue(h: number): number {
  const mod = h % 360;
  return mod < 0 ? mod + 360 : mod;
}

/** Perceptual chroma envelope: vivid in the mid-tones, softer near black/white. */
function chromaAt(baseChroma: number, tone: number): number {
  const t = clamp(tone / 1000, 0, 1);
  const envelope = 0.35 + 0.65 * Math.sin(Math.PI * t) ** 0.8;
  return baseChroma * envelope;
}

function buildScale(baseChroma: number, hue: number): Record<number, string> {
  const out: Record<number, string> = {};
  for (const tone of TONE_STEPS) {
    out[tone] = oklchToHex(TONE_L[tone], chromaAt(baseChroma, tone), hue);
  }
  return out;
}

export function contrastRatio(a: string, b: string): number {
  const lum = (hex: string) => {
    const { r, g, b: bb } = hexToRgb(hex);
    const lr = srgbToLinear(r);
    const lg = srgbToLinear(g);
    const lb = srgbToLinear(bb);
    return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
  };
  const la = lum(a);
  const lb = lum(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

function mixHex(a: string, b: string, t: number): string {
  const ca = hexToRgb(a);
  const cb = hexToRgb(b);
  return rgbToHex({
    r: ca.r + (cb.r - ca.r) * t,
    g: ca.g + (cb.g - ca.g) * t,
    b: ca.b + (cb.b - ca.b) * t,
  });
}

/** Push `fg` toward white/black until it meets the requested contrast vs `bg`. */
export function ensureContrast(fg: string, bg: string, minimum = 4.5): string {
  if (contrastRatio(fg, bg) >= minimum) return fg;
  const target = contrastRatio("#ffffff", bg) >= contrastRatio("#000000", bg) ? "#ffffff" : "#000000";
  for (let i = 1; i <= 20; i++) {
    const candidate = mixHex(fg, target, i / 20);
    if (contrastRatio(candidate, bg) >= minimum) return candidate;
  }
  return target;
}

function alpha(hex: string, a: number): string {
  const { r, g, b } = hexToRgb(hex);
  const to = (v: number) => Math.round(clamp(v, 0, 1) * 255);
  return `rgba(${to(r)}, ${to(g)}, ${to(b)}, ${a})`;
}

function rgbTriplet(hex: string): string {
  const { r, g, b } = hexToRgb(hex);
  return `${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}`;
}

export function buildThemeTokens(
  sourceColor?: string | null,
  mode: ThemeMode = "dark",
): ThemeTokens {
  const source = normalizeHex(sourceColor) ?? DEFAULT_THEME_COLOR;
  const src = rgbToOklch(hexToRgb(source));

  const accentChroma = clamp(src.c, 0.06, 0.2);
  const neutralChroma = clamp(src.c * 0.14, 0.008, 0.035);
  const h1 = src.h;
  const h2 = withHue(src.h + 32);
  const h3 = withHue(src.h - 85);

  const palette: ThemePalette = {
    accent1: buildScale(accentChroma, h1),
    accent2: buildScale(clamp(src.c * 0.95, 0.055, 0.19), h2),
    accent3: buildScale(clamp(src.c * 0.85, 0.05, 0.17), h3),
    neutral1: buildScale(neutralChroma, h1),
    neutral2: buildScale(clamp(neutralChroma * 1.5, 0.012, 0.045), withHue(src.h + 24)),
  };

  const neutral = (l: number, scale = 1) => oklchToHex(l, neutralChroma * scale, h1);

  const vars: Record<string, string> = {};
  for (const [name, scale] of [
    ["accent-1", palette.accent1],
    ["accent-2", palette.accent2],
    ["accent-3", palette.accent3],
    ["neutral-1", palette.neutral1],
    ["neutral-2", palette.neutral2],
  ] as const) {
    for (const tone of TONE_STEPS) {
      vars[`--color-${name}-${tone}`] = scale[tone];
    }
  }

  if (mode === "light") {
    const night = neutral(0.945);
    const background = neutral(0.972);
    const surface = neutral(0.93);
    const panel = neutral(0.992);
    const elevated = "#ffffff";
    const muted = neutral(0.895);
    const foreground = ensureContrast(neutral(0.18), surface, 7);
    const mutedForeground = ensureContrast(
      ensureContrast(neutral(0.43), surface, 4.5),
      panel,
      4.5,
    );
    const primary = ensureContrast(palette.accent1[500], surface, 4.5);
    const primaryHover = ensureContrast(palette.accent1[400], surface, 4.5);
    const primaryDeep = ensureContrast(palette.accent1[600], surface, 4.5);
    const primaryFg = ensureContrast(neutral(0.99), primary, 4.5);
    const secondary = oklchToHex(0.915, accentChroma * 0.5, h1);
    const secondaryFg = ensureContrast(oklchToHex(0.36, accentChroma, h1), secondary, 4.5);
    const accent = ensureContrast(palette.accent2[500], surface, 4.5);
    const accentFg = ensureContrast(neutral(0.99), accent, 4.5);
    const accent3Text = ensureContrast(palette.accent3[500], surface, 4.5);
    const destructive = ensureContrast("#c81e4a", surface, 4.5);
    const destructiveFg = ensureContrast(neutral(0.99), destructive, 4.5);
    const borderBase = neutral(0.22);
    const inputBase = neutral(0.22);

    Object.assign(vars, {
      "--color-night": night,
      "--color-background": background,
      "--color-surface": surface,
      "--color-panel": panel,
      "--color-elevated": elevated,
      "--color-card": panel,
      "--color-card-foreground": foreground,
      "--color-foreground": foreground,
      "--color-muted": muted,
      "--color-muted-foreground": mutedForeground,
      "--color-primary": primary,
      "--color-primary-foreground": primaryFg,
      "--color-primary-hover": primaryHover,
      "--color-primary-deep": primaryDeep,
      "--color-secondary": secondary,
      "--color-secondary-foreground": secondaryFg,
      "--color-accent": accent,
      "--color-accent-foreground": accentFg,
      "--color-honey": accent,
      "--color-sakura": accent,
      "--color-mint": accent3Text,
      "--color-sky": accent3Text,
      "--color-destructive": destructive,
      "--color-destructive-foreground": destructiveFg,
      "--color-border": alpha(borderBase, 0.14),
      "--color-input": alpha(inputBase, 0.2),
      "--color-ring": primary,
      "--stf-accent-1": palette.accent1[500],
      "--stf-accent-2": palette.accent2[500],
      "--stf-accent-3": palette.accent3[500],
      "--stf-accent-rgb": rgbTriplet(palette.accent1[500]),
      "--stf-accent-2-rgb": rgbTriplet(palette.accent2[500]),
      "--stf-accent-3-rgb": rgbTriplet(palette.accent3[500]),
      "--stf-glow-1": alpha(palette.accent1[600], 0.12),
      "--stf-glow-2": alpha(palette.accent2[600], 0.08),
      "--stf-glow-3": alpha(palette.accent3[600], 0.06),
    });
    return { source, mode, palette, vars };
  }

  // Dark mode (default): deep neutral surfaces with pastel accent highlights.
  const night = neutral(0.075);
  const background = neutral(0.095);
  const surface = neutral(0.125);
  const panel = neutral(0.15);
  const elevated = neutral(0.195);
  const muted = neutral(0.23);
  const foreground = neutral(0.95);
  const mutedFg = ensureContrast(neutral(0.7), panel, 4.5);
  const primary = ensureContrast(palette.accent1[800], panel, 4.5);
  const primaryHover = ensureContrast(palette.accent1[900], panel, 4.5);
  const primaryDeep = palette.accent1[700];
  const primaryFg = ensureContrast(neutral(0.07), primary, 4.5);
  const secondary = oklchToHex(0.24, accentChroma * 0.75, h1);
  const secondaryFg = ensureContrast(palette.accent1[900], secondary, 4.5);
  const accent = ensureContrast(palette.accent2[800], panel, 4.5);
  const accentFg = ensureContrast(neutral(0.07), accent, 4.5);
  const accent3 = ensureContrast(palette.accent3[800], panel, 4.5);
  const foregroundOnBg = ensureContrast(foreground, background, 4.5);
  const mutedOnPanel = ensureContrast(mutedFg, panel, 4.5);
  const destructive = ensureContrast("#ff7a9a", panel, 4.5);
  const destructiveFg = ensureContrast(neutral(0.07), destructive, 4.5);
  const borderBase = neutral(0.72);
  const inputBase = neutral(0.78);

  Object.assign(vars, {
    "--color-night": night,
    "--color-background": background,
    "--color-surface": surface,
    "--color-panel": panel,
    "--color-elevated": elevated,
    "--color-card": panel,
    "--color-card-foreground": foregroundOnBg,
    "--color-foreground": foregroundOnBg,
    "--color-muted": muted,
    "--color-muted-foreground": mutedOnPanel,
    "--color-primary": primary,
    "--color-primary-foreground": primaryFg,
    "--color-primary-hover": primaryHover,
    "--color-primary-deep": primaryDeep,
    "--color-secondary": secondary,
    "--color-secondary-foreground": secondaryFg,
    "--color-accent": accent,
    "--color-accent-foreground": accentFg,
    "--color-honey": accent,
    "--color-sakura": accent,
    "--color-mint": accent3,
    "--color-sky": accent3,
    "--color-destructive": destructive,
    "--color-destructive-foreground": destructiveFg,
    "--color-border": alpha(borderBase, 0.14),
    "--color-input": alpha(inputBase, 0.22),
    "--color-ring": primary,
    "--stf-accent-1": palette.accent1[800],
    "--stf-accent-2": palette.accent2[800],
    "--stf-accent-3": palette.accent3[800],
    "--stf-accent-rgb": rgbTriplet(palette.accent1[800]),
    "--stf-accent-2-rgb": rgbTriplet(palette.accent2[800]),
    "--stf-accent-3-rgb": rgbTriplet(palette.accent3[800]),
    "--stf-glow-1": alpha(palette.accent1[800], 0.22),
    "--stf-glow-2": alpha(palette.accent2[800], 0.13),
    "--stf-glow-3": alpha(palette.accent3[800], 0.09),
  });

  return { source, mode, palette, vars };
}

let activeMode: ThemeMode = "dark";
let currentSource: string = DEFAULT_THEME_COLOR;

export function storedThemeMode(): ThemeMode {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem(MODE_STORAGE_KEY) === "light"
      ? "light"
      : "dark";
  } catch {
    return "dark";
  }
}

function darkStashName(key: string): string {
  if (key.startsWith("--color-")) return `--stf-dark-${key.slice("--color-".length)}`;
  if (key.startsWith("--stf-")) return `--stf-dark-${key.slice("--stf-".length)}`;
  return `--stf-dark-${key.replace(/^-+/, "")}`;
}

/** Apply a room/theme color to the document root for the active mode. */
export function applyThemeColor(sourceColor?: string | null): ThemeTokens {
  const tokens = buildThemeTokens(sourceColor, activeMode);
  const dark = buildThemeTokens(sourceColor, "dark");
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    for (const [key, value] of Object.entries(tokens.vars)) {
      root.style.setProperty(key, value);
    }
    for (const [key, value] of Object.entries(dark.vars)) {
      root.style.setProperty(darkStashName(key), value);
    }
    root.dataset.themeColor = tokens.source;
    root.dataset.mode = activeMode;
  }
  currentSource = tokens.source;
  return tokens;
}

export function getThemeMode(): ThemeMode {
  return activeMode;
}

/** Read persisted mode and apply the global default theme. */
export function initTheme(): ThemeTokens {
  activeMode = storedThemeMode();
  return applyThemeColor(DEFAULT_THEME_COLOR);
}

export function setThemeMode(mode: ThemeMode): ThemeTokens {
  activeMode = mode;
  try {
    if (typeof window !== "undefined") window.localStorage.setItem(MODE_STORAGE_KEY, mode);
  } catch {
    // localStorage may be unavailable (private mode / tests)
  }
  return applyThemeColor(currentSource);
}

export function resetThemeColor(): ThemeTokens {
  return applyThemeColor(DEFAULT_THEME_COLOR);
}

export function currentThemeColor(): string | null {
  return currentSource;
}
