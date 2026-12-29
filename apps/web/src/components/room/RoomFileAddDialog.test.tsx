import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const configMock = vi.fn();
const filesMock = vi.fn();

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
      hongguo: {
        config: (...args: unknown[]) => configMock(...args),
        search: vi.fn(),
        episodes: vi.fn(),
      },
      rooms: {
        files: (...args: unknown[]) => filesMock(...args),
        createItem: vi.fn(),
        createFolder: vi.fn(),
        uploadRelay: vi.fn(),
      },
      netease: { search: vi.fn(), resolve: vi.fn() },
      qqmusic: { search: vi.fn(), resolve: vi.fn() },
      bilibili: { search: vi.fn(), resolve: vi.fn() },
      iptv: { channels: vi.fn() },
      storage: { list: vi.fn() },
    },
  };
});

import { RoomFileAddDialog } from "./RoomFileAddDialog";

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value",
  )?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("RoomFileAddDialog shell", () => {
  let container: HTMLDivElement;
  let root: Root;
  const originalActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
    .IS_REACT_ACT_ENVIRONMENT;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    configMock.mockReset();
    configMock.mockResolvedValue({ enabled: false });
    filesMock.mockReset();
    filesMock.mockResolvedValue({ items: [] });
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    container.remove();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      originalActEnv;
  });

  it("does not render listen capacity UI for listen directories", async () => {
    root = createRoot(container);
    await act(async () => {
      root.render(
        <RoomFileAddDialog
          open
          onOpenChange={() => {}}
          code="ROOM1"
          category="listen"
          parentId={null}
          initialMode="link"
          onCreated={() => {}}
        />,
      );
    });
    expect(document.querySelector("[data-stf-listen-capacity]")).toBeNull();
    expect(document.querySelector("[data-stf-listen-truncated]")).toBeNull();
    expect(document.body.textContent).not.toContain("还可添加");
    expect(document.body.textContent).not.toContain("已满 500 项");
  });

  it("renders the entry tab, keeps tab state in-session, and resets on reopen", async () => {
    root = createRoot(container);
    const renderDialog = async (open: boolean) => {
      await act(async () => {
        root.render(
          <RoomFileAddDialog
            open={open}
            onOpenChange={() => {}}
            code="ROOM1"
            category="watch"
            parentId={null}
            initialMode="link"
            onCreated={() => {}}
          />,
        );
      });
    };

    await renderDialog(true);
    const nameInput = document.querySelector("#file-add-name") as HTMLInputElement;
    const urlInput = document.querySelector("#file-add-url") as HTMLInputElement;
    expect(nameInput).toBeTruthy();
    expect(urlInput).toBeTruthy();
    expect(document.querySelector('[aria-label="关闭"]')).toBeTruthy();
    expect(document.body.textContent).toContain("媒体链接");

    await act(async () => {
      setInputValue(urlInput, "https://example.com/a.mp4");
    });
    await act(async () => {
      setInputValue(nameInput, "我的视频");
    });
    expect(urlInput.value).toBe("https://example.com/a.mp4");

    // Switching tabs preserves shared/link state (bilibili tab active then back).
    const biliTab = Array.from(document.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "B站视频",
    ) as HTMLButtonElement;
    await act(async () => {
      biliTab.click();
    });
    expect(document.querySelector("#file-add-name")).toBeNull();
    const linkTab = Array.from(document.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "媒体链接",
    ) as HTMLButtonElement;
    await act(async () => {
      linkTab.click();
    });
    expect((document.querySelector("#file-add-url") as HTMLInputElement).value).toBe(
      "https://example.com/a.mp4",
    );
    expect((document.querySelector("#file-add-name") as HTMLInputElement).value).toBe(
      "我的视频",
    );

    // Close and reopen resets everything to the blank entry form.
    await renderDialog(false);
    await renderDialog(true);
    expect((document.querySelector("#file-add-name") as HTMLInputElement).value).toBe("");
    expect((document.querySelector("#file-add-url") as HTMLInputElement).value).toBe("");
  });
});
