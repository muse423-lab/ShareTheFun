/**
 * Monotonic request sequence used to ignore stale async responses.
 * `next()` starts a new request and invalidates all previous tokens.
 */
export interface RequestSequence {
  next(): number;
  /** Invalidate any in-flight request without starting a new one. */
  invalidate(): void;
  isCurrent(token: number): boolean;
}

export function createRequestSequence(): RequestSequence {
  let current = 0;
  return {
    next() {
      current += 1;
      return current;
    },
    invalidate() {
      current += 1;
    },
    isCurrent(token: number) {
      return token === current;
    },
  };
}
