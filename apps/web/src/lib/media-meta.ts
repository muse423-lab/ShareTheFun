/**
 * Read the duration (seconds, rounded) of an audio/video URL by loading only
 * its metadata in a detached element. Resolves 0 when unknown or on timeout.
 */
import { proxiedMediaUrl } from "@/lib/media-source";

export function readMediaDuration(url: string, kind: "audio" | "video"): Promise<number> {
  return new Promise((resolve) => {
    const el = document.createElement(kind);
    el.preload = "metadata";
    let settled = false;
    const finish = (seconds: number) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      el.onloadedmetadata = null;
      el.onerror = null;
      el.removeAttribute("src");
      try {
        el.load();
      } catch {
        // ignore
      }
      resolve(seconds);
    };
    const timer = window.setTimeout(() => finish(0), 8000);
    el.onloadedmetadata = () => {
      const d = el.duration;
      finish(Number.isFinite(d) && d > 0 ? Math.round(d) : 0);
    };
    el.onerror = () => finish(0);
    el.src = proxiedMediaUrl(url);
  });
}
