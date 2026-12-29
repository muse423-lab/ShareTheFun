import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const filesMock = vi.fn();
const createFolderMock = vi.fn();
const createItemMock = vi.fn();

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
      rooms: {
        files: (...args: unknown[]) => filesMock(...args),
        createFolder: (...args: unknown[]) => createFolderMock(...args),
        createItem: (...args: unknown[]) => createItemMock(...args),
      },
    },
  };
});

import type { RoomFile, RoomFolderCreateRequest } from "@/lib/api";
import type { CloudPickerFile, CloudPickerSelection } from "../CloudStoragePicker";
import type { AddSourceContext } from "./types";
import { useCloudSource } from "./useCloudSource";

type Controller = ReturnType<typeof useCloudSource>;

function Harness({
  ctx,
  controllerRef,
}: {
  ctx: AddSourceContext;
  controllerRef: { current: Controller };
}) {
  const controller = useCloudSource(ctx);
  controllerRef.current = controller;
  return null;
}

function folder(id: string, name: string, parentId: string | null = null): RoomFile {
  return {
    id,
    roomId: "room-1",
    parentId,
    kind: "folder",
    name,
    category: "listen",
    mediaType: "",
    url: "",
    duration: 0,
    direct: false,
    source: "url",
    createdAt: "2026-12-25T00:00:00Z",
  };
}

function fillDir(prefix: string, count: number, parentId: string | null): RoomFile[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-${i}`,
    roomId: "room-1",
    parentId,
    kind: "item" as const,
    name: `${prefix} ${i}`,
    category: "listen" as const,
    mediaType: "audio",
    url: "https://example.com/a.mp3",
    duration: 0,
    direct: false,
    source: "url",
    createdAt: "2026-12-25T00:00:00Z",
  }));
}

function pickerFiles(count: number): CloudPickerFile[] {
  return Array.from({ length: count }, (_, i) => ({
    remotePath: `/music/track-${i}.mp3`,
    name: `track-${i}.mp3`,
    mediaType: "audio" as const,
    direct: false,
  }));
}

describe("useCloudSource without listen capacity limit", () => {
  let container: HTMLDivElement;
  let root: Root;
  let filesState: RoomFile[];
  let controllerRef: { current: Controller };
  const originalActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
    .IS_REACT_ACT_ENVIRONMENT;

  async function mount() {
    let busy = false;
    const ctx: AddSourceContext = {
      open: true,
      initialMode: "cloud",
      code: "ROOM1",
      category: "listen",
      parentId: null,
      folderCache: new Map<string, string>(),
      onCreated: vi.fn(),
      onOpenChange: vi.fn(),
      setError: vi.fn(),
      beginBusy: () => {
        if (busy) return false;
        busy = true;
        return true;
      },
      endBusy: () => {
        busy = false;
      },
      isBusy: () => busy,
      setProgress: vi.fn(),
      fetchLatestFiles: async () => filesState,
    };
    root = createRoot(container);
    await act(async () => {
      root.render(<Harness ctx={ctx} controllerRef={controllerRef} />);
    });
    return ctx;
  }

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    controllerRef = { current: null as unknown as Controller };
    filesState = [];
    filesMock.mockReset();
    createFolderMock.mockReset();
    createItemMock.mockReset();
    filesMock.mockImplementation(async () => ({ items: filesState }));
    let nextFolder = 0;
    createFolderMock.mockImplementation(async (_code: string, body: RoomFolderCreateRequest) => {
      nextFolder += 1;
      const created = folder(`folder-${nextFolder}`, body.name, body.parentId ?? null);
      filesState = [...filesState, created];
      return created;
    });
    createItemMock.mockImplementation(async () => ({ id: "created" }));
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    container.remove();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      originalActEnv;
  });

  it("submits every selected cloud file when the listen directory already has 500 entries", async () => {
    filesState = fillDir("root", 500, null);
    const ctx = await mount();
    const selection: CloudPickerSelection = {
      storageId: "s1",
      storageName: "云盘",
      kind: "files",
      files: pickerFiles(3),
    };
    await act(async () => {
      controllerRef.current.handleSelectionChange(selection);
    });
    await act(async () => {
      await controllerRef.current.submit();
    });

    expect(createItemMock).toHaveBeenCalledTimes(3);
    expect(ctx.setError).toHaveBeenLastCalledWith(null);
    expect(ctx.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("imports a cloud folder into a full existing target folder without truncation", async () => {
    filesState = [
      folder("existing-folder", "云存储"),
      ...fillDir("t", 500, "existing-folder"),
    ];
    const ctx = await mount();
    const selection: CloudPickerSelection = {
      storageId: "s1",
      storageName: "云盘",
      kind: "folder",
      folderName: "云存储",
      files: pickerFiles(3),
    };
    await act(async () => {
      controllerRef.current.handleSelectionChange(selection);
    });
    await act(async () => {
      await controllerRef.current.submit();
    });

    expect(createFolderMock).not.toHaveBeenCalled();
    expect(createItemMock).toHaveBeenCalledTimes(3);
    for (const call of createItemMock.mock.calls) {
      expect(call[1]).toMatchObject({ parentId: "existing-folder" });
    }
    expect(ctx.setError).toHaveBeenLastCalledWith(null);
    expect(ctx.onOpenChange).toHaveBeenCalledWith(false);
  });
});
