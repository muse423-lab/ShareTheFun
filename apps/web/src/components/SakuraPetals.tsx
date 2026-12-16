import type { CSSProperties } from "react";

const PETALS = Array.from({ length: 16 }, (_, i) => ({
  x: `${(i * 37 + 9) % 100}%`,
  size: `${9 + ((i * 5) % 9)}px`,
  duration: `${12 + ((i * 7) % 10)}s`,
  delay: `-${(i * 3) % 16}s`,
  drift: `${(i % 2 === 0 ? 1 : -1) * (36 + ((i * 13) % 70))}px`,
}));

/** Decorative falling sakura petals. Purely presentational and reduced-motion aware. */
export function SakuraPetals() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      {PETALS.map((p, i) => (
        <span
          key={i}
          className="petal"
          style={
            {
              "--petal-x": p.x,
              "--petal-size": p.size,
              "--petal-duration": p.duration,
              "--petal-delay": p.delay,
              "--petal-drift": p.drift,
            } as CSSProperties
          }
        />
      ))}
    </div>
  );
}
