import { describe, expect, it } from "vitest";

import { ApiError } from "@/lib/api";
import {
  AddBatchError,
  addErrorMessage,
  batchNumberFor,
  createBatchNumbering,
  formatBatchFailureFeedback,
  numberedItemName,
  runBatchBestEffort,
} from "./add-batch";

describe("addErrorMessage", () => {
  it("prefers server ApiError messages and explicit batch reasons", () => {
    expect(addErrorMessage(new ApiError("服务端错误", "internal_error", 500), "回退")).toBe(
      "服务端错误",
    );
    expect(addErrorMessage(new AddBatchError("文件夹创建失败"), "回退")).toBe(
      "文件夹创建失败",
    );
  });

  it("falls back to the generic copy for unknown errors", () => {
    expect(addErrorMessage(new Error("hidden"), "通用错误")).toBe("通用错误");
    expect(addErrorMessage(null, "通用错误")).toBe("通用错误");
  });
});

describe("runBatchBestEffort", () => {
  it("runs sequentially, continues after failures, and reports successes", async () => {
    const order: string[] = [];
    const succeeded: string[] = [];
    let active = 0;
    const result = await runBatchBestEffort({
      items: ["a", "b", "c"],
      errorFallback: "回退",
      addItem: async (item) => {
        active += 1;
        try {
          expect(active).toBe(1);
          order.push(item);
          await Promise.resolve();
          if (item === "b") throw new ApiError("第二条失败", "internal_error", 500);
          if (item === "c") throw new Error("unknown");
        } finally {
          active -= 1;
        }
      },
      onSuccess: (item) => succeeded.push(item),
    });
    expect(order).toEqual(["a", "b", "c"]);
    expect(result).toEqual({
      successCount: 1,
      failureReasons: ["第二条失败", "回退"],
      createdAny: true,
    });
    expect(succeeded).toEqual(["a"]);
  });

  it("reports folder creation as createdAny even when all items fail", async () => {
    const result = await runBatchBestEffort({
      items: ["a"],
      errorFallback: "回退",
      createdBefore: true,
      addItem: async () => {
        throw new ApiError("失败", "internal_error", 500);
      },
    });
    expect(result.createdAny).toBe(true);
    expect(result.successCount).toBe(0);
    expect(result.failureReasons).toEqual(["失败"]);
  });
});

describe("formatBatchFailureFeedback", () => {
  it("returns null when nothing failed", () => {
    expect(
      formatBatchFailureFeedback({
        attemptedCount: 2,
        successCount: 2,
        failureReasons: [],
      }),
    ).toBeNull();
  });

  it("shows the raw error for a single pending item", () => {
    expect(
      formatBatchFailureFeedback({
        attemptedCount: 1,
        successCount: 0,
        failureReasons: ["服务端失败"],
      }),
    ).toBe("服务端失败");
  });

  it("uses the generic 项 summary for multi-item batches", () => {
    expect(
      formatBatchFailureFeedback({
        attemptedCount: 3,
        successCount: 2,
        failureReasons: ["第二条失败"],
        unit: "item",
      }),
    ).toBe("成功添加 2 项，1 项添加失败：第二条失败");
  });

  it("uses the 集 summary for Hongguo batches", () => {
    expect(
      formatBatchFailureFeedback({
        attemptedCount: 2,
        successCount: 0,
        failureReasons: ["红果失败", "红果失败"],
        unit: "episode",
      }),
    ).toBe("成功添加 0 集，2 集添加失败：红果失败");
  });
});

describe("batch numbering", () => {
  it("keeps selection-order prefixes stable across retries", () => {
    const numbering = createBatchNumbering("歌单", ["a", "b"]);
    expect(batchNumberFor(numbering, "a")).toBe("01");
    expect(batchNumberFor(numbering, "b")).toBe("02");
    expect(batchNumberFor(numbering, "c")).toBe("03");
    expect(batchNumberFor(numbering, "b")).toBe("02");
    expect(numberedItemName("02", "歌曲 - 歌手")).toBe("02 歌曲 - 歌手");
  });

  it("uses three digits for 100+ items and truncates to 80 chars", () => {
    const keys = Array.from({ length: 100 }, (_, i) => `k${i}`);
    const numbering = createBatchNumbering("大歌单", keys);
    expect(batchNumberFor(numbering, "k99")).toBe("100");
    expect(numberedItemName("01", "长".repeat(100))).toHaveLength(80);
  });
});
