import { describe, expect, it } from "vitest";

import {
  removeSelectionKeys,
  setSelectableModeAll,
  setSelectableModeAllLimited,
  toggleSelectableMode,
  toggleSelectableModeLimited,
  toggleSelectableModeOverride,
  toggleSelectionMap,
  withoutModeOverrides,
  type SelectableMode,
} from "./selection";

describe("mode-aware selection helpers", () => {
  it("toggles keys and preserves mode overrides", () => {
    let record: Record<string, SelectableMode> = {};
    record = toggleSelectableMode(record, "a");
    expect(record).toEqual({ a: { selected: true } });
    record = { ...record, a: { selected: true, mode: "direct" } };
    record = toggleSelectableMode(record, "a");
    expect(record.a).toEqual({ selected: false, mode: "direct" });
  });

  it("applies limits only to newly selected keys", () => {
    let record: Record<string, SelectableMode> = {
      a: { selected: true },
      b: { selected: true },
    };
    const blocked = toggleSelectableModeLimited(record, "c", 2);
    expect(blocked).toBe(record);
    const deselected = toggleSelectableModeLimited(record, "a", 2);
    expect(deselected.a.selected).toBe(false);
    record = toggleSelectableModeLimited(deselected, "c", 2);
    expect(record.c.selected).toBe(true);
  });

  it("selects and clears all keys with optional limit", () => {
    const cleared = setSelectableModeAll(
      { a: { selected: true }, b: { selected: true } },
      ["a"],
      false,
    );
    expect(cleared.a.selected).toBe(false);
    expect(cleared.b.selected).toBe(true);

    const selected = setSelectableModeAllLimited(
      { a: { selected: true } },
      ["a", "b", "c"],
      true,
      2,
    );
    expect(selected.a.selected).toBe(true);
    expect(selected.b.selected).toBe(true);
    expect(selected.c).toBeUndefined();
  });

  it("toggles per-item overrides relative to the batch default", () => {
    let record: Record<string, SelectableMode> = {};
    record = toggleSelectableModeOverride(record, "a", "proxy");
    expect(record.a).toEqual({ selected: false, mode: "direct" });
    record = toggleSelectableModeOverride(record, "a", "proxy");
    expect(record.a).toEqual({ selected: false, mode: "proxy" });
    record = toggleSelectableModeOverride({ b: { selected: true, mode: "direct" } }, "b", "proxy");
    expect(record.b).toEqual({ selected: true, mode: "proxy" });
  });

  it("drops mode overrides for all entries", () => {
    const next = withoutModeOverrides({
      a: { selected: true, mode: "direct" },
      b: { selected: false },
    });
    expect(next.a).toEqual({ selected: true, mode: undefined });
    expect(next.b).toEqual({ selected: false, mode: undefined });
  });

  it("removes succeeded keys and toggles keyed maps", () => {
    const remaining = removeSelectionKeys({ a: 1, b: 2, c: 3 }, ["a", "c"]);
    expect(remaining).toEqual({ b: 2 });

    const toggled = toggleSelectionMap({} as Record<string, string>, "u1", "CCTV");
    expect(toggled).toEqual({ u1: "CCTV" });
    expect(toggleSelectionMap(toggled, "u1", "CCTV")).toEqual({});
  });
});
