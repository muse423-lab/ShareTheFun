import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const entriesMock = vi.fn();
const scanMock = vi.fn();
const searchMock = vi.fn();
const listMock = vi.fn();

vi.mock("@/lib/api", () => {
  class MockApiError extends Error {
    readonly status: number;
    readonly code: string;
    constructor(message: string, code = "error", status = 500) {
      super(message);
      this.name = "ApiError";
      this.status = status;
      this.code = code;
    }
  }
  return {
    ApiError: MockApiError,
    api: {
      storage: {
        list: (...args: unknown[]) => listMock(...args),
        entries: (...args: unknown[]) => entriesMock(...args),
        scan: (...args: unknown[]) => scanMock(...args),
        search: (...args: unknown[]) => searchMock(...args),
      },
    },
  };
});

import { ApiError } from "@/lib/api";
import { CloudStoragePicker } from "./CloudStoragePicker";

const WATCH_ROOT = [
  { name: "电影库", path: "vlib/lib1", isDir: true, size: 0, itemType: "library" },
];
const WATCH_LIB = [
  {
    name: "电影A", path: "vplay/m1", isDir: false, size: 10,
    mediaType: "vod", itemType: "movie", duration: 10, container: "mp4",
    hasThumbnail: true,
  },
  {
    name: "剧集一", path: "vdir/lib1/series1", isDir: true, size: 0,
    itemType: "series",
  },
];
const LISTEN_ROOT = [
  { name: "歌曲", path: "mroot/songs", isDir: true, size: 0, itemType: "folder" },
  { name: "专辑", path: "mroot/albums", isDir: true, size: 0, itemType: "folder" },
  { name: "歌单", path: "mroot/playlists", isDir: true, size: 0, itemType: "folder" },
];

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function waitFor(check: () => void, timeout = 3000) {
  const deadline = Date.now() + timeout;
  let lastError: unknown;
  while (Date.now() < deadline) {
    await flush();
    try {
      check();
      return;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("condition not met");
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value",
  )?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("CloudStoragePicker category switch reset", () => {
  let container: HTMLDivElement;
  let root: Root;
  let queryClient: QueryClient;
  const originalActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
    .IS_REACT_ACT_ENVIRONMENT;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 0, gcTime: 0 } },
    });
    entriesMock.mockReset();
    scanMock.mockReset();
    searchMock.mockReset();
    listMock.mockReset();
    listMock.mockResolvedValue({
      items: [
        {
          id: "s1",
          name: "Mock 飞牛",
          type: "fnos",
          endpoint: "http://127.0.0.1:1",
          bucket: "",
          rootPath: "",
          publicBaseUrl: "",
          status: "valid",
          statusMessage: "连接成功",
          referenceCount: 0,
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:00Z",
        },
      ],
    });
    entriesMock.mockImplementation((_id: string, path: string, category: string) => {
      if (category === "listen") {
        return Promise.resolve({ path: path ?? "", items: LISTEN_ROOT });
      }
      if (path === "vlib/lib1") {
        return Promise.resolve({ path, items: WATCH_LIB, breadcrumbs: [{ name: "电影库", path: "vlib/lib1" }] });
      }
      return Promise.resolve({ path: path ?? "", items: WATCH_ROOT });
    });
    scanMock.mockRejectedValue(new ApiError("扫描失败", "cloud_storage_upstream", 502));
    searchMock.mockResolvedValue({
      query: "abc",
      category: "watch",
      offset: 0,
      nextOffset: 1,
      hasMore: false,
      items: [WATCH_LIB[0]],
    });
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    container.remove();
    queryClient.clear();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      originalActEnv;
  });

  it("reloads the new category root and clears path/selection/search/preview/error", async () => {
    const onSelectionChange = vi.fn();
    root = createRoot(container);
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <CloudStoragePicker category="watch" onSelectionChange={onSelectionChange} />
        </QueryClientProvider>,
      );
    });

    await waitFor(() => {
      expect(container.querySelector('[data-stf-cloud-row="vlib/lib1"]')).toBeTruthy();
    });
    expect(entriesMock).toHaveBeenCalledWith("s1", "", "watch");

    // Enter library and select an item.
    await act(async () => {
      const dirButton = container.querySelector(
        '[data-stf-cloud-row="vlib/lib1"] button',
      ) as HTMLButtonElement;
      dirButton.click();
    });
    await waitFor(() => {
      expect(container.querySelector('[data-stf-cloud-row="vplay/m1"]')).toBeTruthy();
    });
    expect(entriesMock).toHaveBeenCalledWith("s1", "vlib/lib1", "watch");

    // Trigger a local scan error (folder preview error state).
    await act(async () => {
      const importButton = Array.from(container.querySelectorAll("button")).find(
        (b) => b.textContent?.includes("导入文件夹"),
      ) as HTMLButtonElement;
      importButton.click();
    });
    await waitFor(() => {
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("扫描失败");
    });

    // Select an item (selection state).
    const checkbox = container.querySelector(
      '[data-stf-cloud-row="vplay/m1"] input[type="checkbox"]',
    ) as HTMLInputElement;
    await act(async () => {
      checkbox.click();
    });
    await waitFor(() => {
      expect(container.textContent).toContain("已选 1 / 200 项");
    });

    // Run a cross-directory search (search input + results state).
    const searchInput = container.querySelector(
      "[data-stf-cloud-search-input]",
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(searchInput, "abc");
    });
    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await waitFor(() => {
      expect(searchMock).toHaveBeenCalled();
      expect(container.querySelector('[data-stf-cloud-row="vplay/m1"]')).toBeTruthy();
    });

    // Switching category on the same picker instance resets all transient
    // state and fetches the listen root.
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <CloudStoragePicker category="listen" onSelectionChange={onSelectionChange} />
        </QueryClientProvider>,
      );
    });
    await waitFor(() => {
      expect(container.querySelector('[data-stf-cloud-row="mroot/songs"]')).toBeTruthy();
    });
    expect(entriesMock).toHaveBeenCalledWith("s1", "", "listen");
    expect(container.querySelector('[data-stf-cloud-row="vplay/m1"]')).toBeNull();
    expect(container.querySelector('[data-stf-cloud-row="vlib/lib1"]')).toBeNull();
    expect(container.querySelector('[data-stf-cloud-folder-preview]')).toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect((container.querySelector("[data-stf-cloud-search-input]") as HTMLInputElement).value).toBe("");
    expect(container.textContent).toContain("已选 0 / 200 项");
    const lastSelection = onSelectionChange.mock.calls.at(-1)?.[0];
    expect(lastSelection?.files ?? []).toEqual([]);
  });
});
