import { t } from "@/i18n";
import { ApiError } from "@/lib/api";

/** Explicit per-item failure reason (e.g. a folder creation error). */
export class AddBatchError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.name = "AddBatchError";
    this.reason = reason;
  }
}

/** Prefer the server's error message, otherwise the caller's existing generic copy. */
export function addErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof AddBatchError) return error.reason || fallback;
  if (error instanceof ApiError) return error.message || fallback;
  return fallback;
}

export interface BatchRunResult {
  successCount: number;
  failureReasons: string[];
  /** True when a folder was created before the batch or any item succeeded. */
  createdAny: boolean;
}

/**
 * Best-effort sequential batch: each item is attempted in order, failures do not
 * stop later items, and successful items are reported through `onSuccess`.
 */
export async function runBatchBestEffort<T>(options: {
  items: readonly T[];
  addItem: (item: T) => Promise<unknown>;
  onSuccess?: (item: T) => void;
  createdBefore?: boolean;
  errorFallback: string;
}): Promise<BatchRunResult> {
  let successCount = 0;
  const failureReasons: string[] = [];
  for (const item of options.items) {
    try {
      await options.addItem(item);
      successCount += 1;
      options.onSuccess?.(item);
    } catch (error) {
      failureReasons.push(addErrorMessage(error, options.errorFallback));
    }
  }
  return {
    successCount,
    failureReasons,
    createdAny: Boolean(options.createdBefore) || successCount > 0,
  };
}

export type BatchFeedbackUnit = "item" | "episode";

/**
 * Build the global error message after a batch. A single pending item shows the
 * raw error; multiple pending items show the success/failure summary.
 */
export function formatBatchFailureFeedback(params: {
  attemptedCount: number;
  successCount: number;
  failureReasons: readonly string[];
  unit?: BatchFeedbackUnit;
}): string | null {
  const { attemptedCount, successCount, failureReasons } = params;
  if (failureReasons.length === 0) return null;
  const reason = failureReasons[0] || t("common.error");
  if (attemptedCount <= 1) return reason;
  if (params.unit === "episode") {
    return t("hongguo.parse.addPartialFailed", {
      success: successCount,
      failed: failureReasons.length,
      reason,
    });
  }
  return t("room.files.add.partialFailed", {
    success: successCount,
    failed: failureReasons.length,
    reason,
  });
}

export interface BatchNumbering {
  folderName: string;
  width: number;
  nextNumber: number;
  numbers: Record<string, string>;
}

/** Assign zero-padded selection-order prefixes for a batch, kept across retries. */
export function createBatchNumbering(
  folderName: string,
  keys: readonly string[],
): BatchNumbering {
  const width = Math.max(2, String(keys.length).length);
  const numbers: Record<string, string> = {};
  keys.forEach((key, index) => {
    numbers[key] = String(index + 1).padStart(width, "0");
  });
  return {
    folderName,
    width,
    nextNumber: keys.length + 1,
    numbers,
  };
}

export function batchNumberFor(numbering: BatchNumbering, key: string): string {
  const existing = numbering.numbers[key];
  if (existing) return existing;
  const value = String(numbering.nextNumber).padStart(numbering.width, "0");
  numbering.nextNumber += 1;
  numbering.numbers[key] = value;
  return value;
}

export function numberedItemName(prefix: string, base: string, maxLength = 80): string {
  return `${prefix} ${base}`.slice(0, maxLength);
}
