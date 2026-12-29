import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const filesMock = vi.fn();
const createFolderMock = vi.fn();
const createItemMock = vi.fn();
const searchMock = vi.fn();
const episodesMock = vi.fn();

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
        search: (...args: unknown[]) => searchMock(...args),
        episodes: (...args: unknown[]) => episodesMock(...args),
      },
      rooms: {
        files: (...args: unknown[]) => filesMock(...args),
        createFolder: (...args: unknown[]) => createFolderMock(...args),
        createItem: (...args: unknown[]) => createItemMock(...args),
      },
    },
  };
});

import {
  ApiError,
  type HongguoDrama,
  type HongguoEpisode,
  type HongguoEpisodesResponse,
  type RoomFile,
  type RoomFolderCreateRequest,
  type RoomItemCreateRequest,
} from "@/lib/api";
import type { AddSourceContext } from "./types";
import { useHongguoSource } from "./useHongguoSource";

function drama(id: string, title = "剧名"): HongguoDrama {
  return { id, title, cover: null, totalEpisodes: 2 };
}

function episode(number: number): HongguoEpisode {
  return { id: `e${number}`, number, title: null, duration: 60, locked: false };
}

function folder(id: string, name: string, parentId: string | null = null): RoomFile {
  return {
    id,
    roomId: "room-1",
    parentId,
    kind: "folder",
    name,
    category: "watch",
    mediaType: "",
    url: "",
    duration: 0,
    direct: false,
    source: "url",
    createdAt: "2026-12-25T00:00:00Z",
  };
}

type Controller = ReturnType<typeof useHongguoSource>;

function Harness({
  ctx,
  controllerRef,
}: {
  ctx: AddSourceContext;
  controllerRef: { current: Controller };
}) {
  const controller = useHongguoSource(ctx);
  controllerRef.current = controller;
  return null;
}

describe("useHongguoSource folder and retry behavior", () => {
  let container: HTMLDivElement;
  let root: Root;
  let filesState: RoomFile[];
  let controllerRef: { current: Controller };
  const originalActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
    .IS_REACT_ACT_ENVIRONMENT;

  async function flush() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  async function waitFor(check: () => void, timeout = 2000) {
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

  async function mount(overrides: Partial<AddSourceContext> = {}) {
    let busy = false;
    const ctx: AddSourceContext = {
      open: true,
      initialMode: "hongguo",
      code: "ROOM1",
      category: "watch",
      parentId: null,
      folderCache: new Map<string, string>(),
      onCreated: vi.fn(),
      onOpenChange: vi.fn(),
      onPlayCreated: vi.fn(),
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
      ...overrides,
    };
    root = createRoot(container);
    await act(async () => {
      root.render(<Harness ctx={ctx} controllerRef={controllerRef} />);
    });
    await flush();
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
    searchMock.mockReset();
    episodesMock.mockReset();
    filesMock.mockImplementation(async () => ({ items: filesState }));
    let folderSeq = 0;
    createFolderMock.mockImplementation(async (_code: string, body: RoomFolderCreateRequest) => {
      folderSeq += 1;
      const created = folder(`folder-${folderSeq}`, body.name, body.parentId ?? null);
      filesState = [...filesState, created];
      return created;
    });
    createItemMock.mockImplementation(async (_code: string, body: RoomItemCreateRequest) => {
      const created: RoomFile = {
        id: `item-${filesState.length}`,
        roomId: "room-1",
        parentId: body.parentId ?? null,
        kind: "item",
        name: body.name,
        category: "watch",
        mediaType: "vod",
        url: body.url,
        duration: body.duration,
        direct: false,
        source: "hongguo",
        hongguoDramaId: body.hongguoDramaId ?? null,
        hongguoEpisodeId: body.hongguoEpisodeId ?? null,
        createdAt: "2026-12-25T00:00:00Z",
      };
      filesState = [...filesState, created];
      return created;
    });
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    container.remove();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      originalActEnv;
  });

  async function prepareSearchAndEpisodes(dramaItem: HongguoDrama) {
    searchMock.mockResolvedValue({
      items: [dramaItem],
      page: 1,
      hasMore: false,
    });
    const episodes: HongguoEpisodesResponse = {
      dramaId: dramaItem.id,
      title: dramaItem.title,
      cover: null,
      description: null,
      episodes: [episode(1), episode(2)],
    };
    episodesMock.mockResolvedValue(episodes);
    await act(async () => {
      controllerRef.current.updateInput("题材");
    });
    await flush();
    await act(async () => {
      controllerRef.current.searchClick();
    });
    await waitFor(() => {
      expect(controllerRef.current.search?.items).toHaveLength(1);
    });
    await act(async () => {
      await controllerRef.current.loadEpisodes(dramaItem.id);
    });
    await flush();
    return episodes;
  }

  it("retries folder creation without sending item requests on the failed folder attempt", async () => {
    const ctx = await mount();
    const d = drama("d1", "重生之剧");
    const episodes = await prepareSearchAndEpisodes(d);
    await act(async () => {
      controllerRef.current.toggleEpisode("d1", episodes.episodes[0]);
      controllerRef.current.toggleEpisode("d1", episodes.episodes[1]);
    });
    await flush();
    expect(controllerRef.current.selectedCount).toBe(2);

    let failFolder = true;
    createFolderMock.mockImplementation(async (_code: string, body: RoomFolderCreateRequest) => {
      if (failFolder) {
        failFolder = false;
        throw new ApiError("目录创建失败", "internal_error", 500);
      }
      const created = folder("f-created", body.name, body.parentId ?? null);
      filesState = [...filesState, created];
      return created;
    });

    await act(async () => {
      await controllerRef.current.addSelected();
    });
    await flush();
    expect(createFolderMock).toHaveBeenCalledTimes(1);
    expect(createItemMock).not.toHaveBeenCalled();
    expect(ctx.setError).toHaveBeenLastCalledWith("目录创建失败");
    expect(ctx.onCreated).not.toHaveBeenCalled();
    expect(controllerRef.current.selectedCount).toBe(2);

    await act(async () => {
      await controllerRef.current.addSelected();
    });
    await flush();
    expect(createFolderMock).toHaveBeenCalledTimes(2);
    expect(createFolderMock.mock.calls[1][1]).toEqual({
      name: "重生之剧",
      parentId: null,
      category: "watch",
    });
    expect(createItemMock).toHaveBeenCalledTimes(2);
    for (const call of createItemMock.mock.calls) {
      expect(call[1]).toMatchObject({
        parentId: "f-created",
        source: "hongguo",
        direct: false,
        hongguoDramaId: "d1",
      });
    }
    expect(createItemMock.mock.calls[0][1].name).toBe("重生之剧 第1集");
    expect(createItemMock.mock.calls[1][1].name).toBe("重生之剧 第2集");
    expect(ctx.onCreated).toHaveBeenCalledTimes(1);
    expect(ctx.onOpenChange).toHaveBeenCalledWith(false);
    expect(controllerRef.current.selectedCount).toBe(0);
  });

  it("reuses the current directory when its name matches the drama and reports summary failures", async () => {
    filesState = [folder("p1", "同名剧", null)];
    const ctx = await mount({ parentId: "p1", parentName: " 同名剧 " });
    const d = drama("d1", "同名剧");
    const episodes = await prepareSearchAndEpisodes(d);

    // Single add-and-play goes straight into the current same-name folder.
    await act(async () => {
      await controllerRef.current.addPlay("d1", episodes.episodes[0]);
    });
    await flush();
    expect(createFolderMock).not.toHaveBeenCalled();
    expect(createItemMock).toHaveBeenCalledTimes(1);
    expect(createItemMock.mock.calls[0][1]).toMatchObject({
      name: "同名剧 第1集",
      parentId: "p1",
      direct: false,
      hongguoDramaId: "d1",
      hongguoEpisodeId: "e1",
    });
    expect(ctx.onPlayCreated).toHaveBeenCalledTimes(1);
    expect(ctx.onOpenChange).toHaveBeenCalledWith(false);

    // Batch of two with one failure reports the 集 summary and keeps the failed row.
    createItemMock.mockClear();
    (ctx.setError as unknown as { mockClear: () => void }).mockClear();
    await act(async () => {
      controllerRef.current.toggleEpisode("d1", episodes.episodes[0]);
      controllerRef.current.toggleEpisode("d1", episodes.episodes[1]);
    });
    await flush();
    let posts = 0;
    createItemMock.mockImplementation(async (_code: string, body: RoomItemCreateRequest) => {
      posts += 1;
      if (posts === 1) throw new ApiError("集失败", "internal_error", 500);
      const created: RoomFile = {
        id: "item-ok",
        roomId: "room-1",
        parentId: body.parentId ?? null,
        kind: "item",
        name: body.name,
        category: "watch",
        mediaType: "vod",
        url: body.url,
        duration: body.duration,
        direct: false,
        source: "hongguo",
        createdAt: "2026-12-25T00:00:00Z",
      };
      filesState = [...filesState, created];
      return created;
    });
    await act(async () => {
      await controllerRef.current.addSelected();
    });
    await flush();
    expect(ctx.setError).toHaveBeenLastCalledWith(
      "成功添加 1 集，1 集添加失败：集失败",
    );
    expect(controllerRef.current.selectedCount).toBe(1);
    await act(async () => {
      controllerRef.current.toggleEpisode("d1", episodes.episodes[0]);
    });
    await flush();
    // After removing the failed row and adding a fresh selection, clean up.
    expect(controllerRef.current.selectedCount).toBe(0);
  });
});
