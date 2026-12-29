import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const entriesMock = vi.fn();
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
        scan: vi.fn(),
        search: vi.fn(),
      },
    },
  };
});

import { CloudStoragePicker } from "./CloudStoragePicker";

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

describe("CloudStoragePicker selection removal and hidden state", () => {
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
    listMock.mockReset();
    entriesMock.mockReset();
    listMock.mockResolvedValue({
      items: [
        {
          id: "s1",
          name: "Mock 云存储",
          type: "minio",
          endpoint: "http://127.0.0.1:1",
          bucket: "b",
          rootPath: "",
          publicBaseUrl: "",
          status: "valid",
          statusMessage: "",
          referenceCount: 0,
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:00Z",
        },
      ],
    });
    entriesMock.mockImplementation((_id: string, path: string) =>
      Promise.resolve({
        path: path ?? "",
        items: path
          ? []
          : [
              {
                name: "movie.mp4",
                path: "movie.mp4",
                isDir: false,
                size: 10,
              },
            ],
      }),
    );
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

  it("removes consumed paths from the active selection and hides without unmount state", async () => {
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
      expect(container.querySelector('[data-stf-cloud-row="movie.mp4"]')).toBeTruthy();
    });

    const checkbox = container.querySelector(
      '[data-stf-cloud-row="movie.mp4"] input[type="checkbox"]',
    ) as HTMLInputElement;
    await act(async () => {
      checkbox.click();
    });
    await waitFor(() => {
      expect(container.textContent).toContain("已选 1 / 200 项");
    });
    expect(onSelectionChange.mock.calls.at(-1)?.[0]?.files).toHaveLength(1);

    // Successful batch paths are removed from the selection and emitted immediately.
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <CloudStoragePicker
            category="watch"
            removal={{ token: 1, paths: ["movie.mp4"] }}
            onSelectionChange={onSelectionChange}
          />
        </QueryClientProvider>,
      );
    });
    await waitFor(() => {
      expect(container.textContent).toContain("已选 0 / 200 项");
    });
    expect(onSelectionChange.mock.calls.at(-1)?.[0]?.files).toEqual([]);
    const updated = container.querySelector(
      '[data-stf-cloud-row="movie.mp4"] input[type="checkbox"]',
    ) as HTMLInputElement;
    expect(updated.checked).toBe(false);

    // Hidden mode keeps the mounted picker out of layout.
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <CloudStoragePicker
            category="watch"
            hidden
            removal={{ token: 1, paths: ["movie.mp4"] }}
            onSelectionChange={onSelectionChange}
          />
        </QueryClientProvider>,
      );
    });
    const picker = container.querySelector("[data-stf-cloud-picker]") as HTMLElement;
    expect(picker.style.display).toBe("none");
  });
});
