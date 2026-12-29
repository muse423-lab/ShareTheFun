export interface SelectableMode {
  selected: boolean;
  mode?: "proxy" | "direct";
}

/** Toggle one key in a `{ selected, mode? }` selection map. */
export function toggleSelectableMode<T extends SelectableMode>(
  record: Record<string, T>,
  key: string,
): Record<string, T> {
  const current = record[key];
  if (!current) return { ...record, [key]: { selected: true } as T };
  return { ...record, [key]: { ...current, selected: !current.selected } };
}

/** Select or clear all given keys in a `{ selected, mode? }` selection map. */
export function setSelectableModeAll<T extends SelectableMode>(
  record: Record<string, T>,
  keys: readonly string[],
  select: boolean,
): Record<string, T> {
  const next = { ...record };
  for (const key of keys) {
    next[key] = { ...(record[key] ?? {}), selected: select } as T;
  }
  return next;
}

/** Flip a per-item playback mode override relative to the current effective mode. */
export function toggleSelectableModeOverride<T extends SelectableMode>(
  record: Record<string, T>,
  key: string,
  batchMode: "proxy" | "direct",
): Record<string, T> {
  const current = record[key];
  const effective = current?.mode ?? batchMode;
  const nextMode = effective === "direct" ? "proxy" : "direct";
  return {
    ...record,
    [key]: { selected: current?.selected ?? false, mode: nextMode } as T,
  };
}

/** Drop per-item mode overrides so every item inherits the batch default. */
export function withoutModeOverrides<T extends SelectableMode>(
  record: Record<string, T>,
): Record<string, T> {
  const next: Record<string, T> = {};
  for (const [key, value] of Object.entries(record)) {
    next[key] = { ...value, mode: undefined } as T;
  }
  return next;
}

/** Toggle presence of a keyed value (IPTV channels keyed by URL). */
export function toggleSelectionMap<T>(
  record: Record<string, T>,
  key: string,
  value: T,
): Record<string, T> {
  const next = { ...record };
  if (key in next) delete next[key];
  else next[key] = value;
  return next;
}

/** Return a copy of `record` without the succeeded keys. */
export function removeSelectionKeys<T>(
  record: Record<string, T>,
  keys: Iterable<string>,
): Record<string, T> {
  const next = { ...record };
  for (const key of keys) delete next[key];
  return next;
}
