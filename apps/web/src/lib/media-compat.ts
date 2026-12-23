/** Extensions whose container/codecs are frequently unsupported by browsers. */
const VIDEO_RISK_EXTENSIONS = new Set([
  "mkv",
  "avi",
  "wmv",
  "rmvb",
  "rm",
  "ts",
  "m2ts",
  "vob",
  "mpg",
  "mpeg",
]);

const AUDIO_RISK_EXTENSIONS = new Set(["wma", "ape", "mpc", "ra", "amr"]);

function extractExtension(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  let candidate = trimmed;
  try {
    const parsed = new URL(trimmed, "http://localhost");
    const named = parsed.searchParams.get("name");
    if (named && parsed.pathname.endsWith("/stream")) {
      candidate = named;
    } else {
      candidate = parsed.pathname;
    }
  } catch {
    candidate = trimmed.split(/[?#]/, 1)[0] ?? trimmed;
  }
  const base = candidate.split("/").pop() ?? candidate;
  const dot = base.lastIndexOf(".");
  if (dot < 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase();
}

export type CompatibilityRisk = "video" | "audio";

/**
 * Best-effort compatibility check by filename/URL extension. Returns null when
 * the file is not in the high-risk list; this is only a non-blocking warning.
 */
export function compatibilityWarning(nameOrUrl: string): CompatibilityRisk | null {
  const ext = extractExtension(nameOrUrl);
  if (VIDEO_RISK_EXTENSIONS.has(ext)) return "video";
  if (AUDIO_RISK_EXTENSIONS.has(ext)) return "audio";
  return null;
}
