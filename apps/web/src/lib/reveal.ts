import type { MouseEvent } from "react";

/**
 * Pointer-tracked Reveal highlight: updates `--reveal-x` / `--reveal-y` CSS
 * variables consumed by the `.reveal::after` radial gradient.
 */
export function handleRevealMove(e: MouseEvent<HTMLElement>): void {
  const el = e.currentTarget;
  const rect = el.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const x = ((e.clientX - rect.left) / rect.width) * 100;
  const y = ((e.clientY - rect.top) / rect.height) * 100;
  el.style.setProperty("--reveal-x", `${Math.max(0, Math.min(100, x))}%`);
  el.style.setProperty("--reveal-y", `${Math.max(0, Math.min(100, y))}%`);
}

/** Detect low-end devices so Acrylic/Reveal can downgrade to solid surfaces. */
export function initDeviceProfile(): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const nav = navigator as Navigator & { deviceMemory?: number };
  const cores = nav.hardwareConcurrency ?? 8;
  const memory = nav.deviceMemory ?? 8;
  const lowEnd = cores <= 4 || memory <= 4;
  document.documentElement.dataset.lowEnd = lowEnd ? "true" : "false";
}
