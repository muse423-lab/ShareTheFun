import { describe, expect, it } from "vitest";

import { createRequestSequence } from "./request-sequence";

describe("createRequestSequence", () => {
  it("treats only the latest started request as current", () => {
    const seq = createRequestSequence();
    const first = seq.next();
    expect(seq.isCurrent(first)).toBe(true);
    const second = seq.next();
    expect(seq.isCurrent(first)).toBe(false);
    expect(seq.isCurrent(second)).toBe(true);
  });

  it("invalidates in-flight requests without starting another", () => {
    const seq = createRequestSequence();
    const first = seq.next();
    seq.invalidate();
    expect(seq.isCurrent(first)).toBe(false);
    const next = seq.next();
    expect(seq.isCurrent(next)).toBe(true);
  });
});
