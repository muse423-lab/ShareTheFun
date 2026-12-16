import { useState } from "react";

import { cn } from "@/lib/utils";

interface SeekSliderProps {
  duration: number;
  position: number;
  disabled?: boolean;
  onCommit: (position: number) => void;
  className?: string;
}

/**
 * Range slider that follows the live shared position until the user starts
 * dragging; the seek is committed on release / blur / keyboard step.
 */
export function SeekSlider({ duration, position, disabled, onCommit, className }: SeekSliderProps) {
  const [drag, setDrag] = useState<number | null>(null);
  const max = Math.max(1, duration);
  const value = drag ?? Math.min(max, Math.max(0, position));

  function commit() {
    if (drag !== null) {
      onCommit(drag);
      setDrag(null);
    }
  }

  return (
    <input
      type="range"
      min={0}
      max={max}
      step={0.5}
      value={value}
      disabled={disabled}
      aria-label="播放进度"
      onChange={(e) => setDrag(Number(e.target.value))}
      onPointerUp={commit}
      onTouchEnd={commit}
      onKeyUp={(e) => {
        if (["ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"].includes(e.key)) {
          commit();
        }
      }}
      onBlur={commit}
      className={cn(
        "h-1.5 min-w-[110px] flex-1 cursor-pointer accent-primary disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
    />
  );
}
