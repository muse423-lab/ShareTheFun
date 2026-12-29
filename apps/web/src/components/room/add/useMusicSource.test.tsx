import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const filesMock = vi.fn();
const createFolderMock = vi.fn();
const createItemMock = vi.fn();
const neteaseSearchMock = vi.fn();
const neteaseResolveMock = vi.fn();
const qqSearchMock = vi.fn();
const qqResolveMock = vi.fn();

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
      netease: {
        search: (...args: unknown[]) => neteaseSearchMock(...args),
        resolve: (...args: unknown[]) => neteaseResolveMock(...args),
      },
      qqmusic: {
        search: (...args: unknown[]) => qqSearchMock(...args),
        resolve: (...args: unknown[]) => qqResolveMock(...args),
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
  type NeteaseResolveResponse,
  type NeteaseSearchItem,
  type NeteaseSong,
  type QqResolveResponse,
  type QqSearchItem,
  type QqSong,
  type RoomFile,
  type RoomFolderCreateRequest,
  type RoomItemCreateRequest,
} from "@/lib/api";
import type { AddSourceContext } from "./types";
import { neteaseMusicAdapter, qqMusicAdapter } from "./musicAdapters";
import { useMusicSource } from "./useMusicSource";

function song(id: number, name = `歌曲${id}`) {
  return {
    id,
    name,
    artists: `歌手${id}`,
    album: "专辑",
    cover: "",
    duration: 100 + id,
    fee: 0,
    vip: false,
    playable: true,
  };
}

function qqSong(index: number): QqSong {
  return {
    mid: `mid${String(index).padStart(6, "0")}`,
    name: `QQ歌曲${index}`,
    artists: `QQ歌手${index}`,
    album: "专辑",
    cover: "",
    duration: 120,
    vip: false,
  };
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
    mediaType: i % 5 === 0 ? "lyric" : "audio",
    url: "https://example.com/a.mp3",
    duration: 0,
    direct: false,
    source: "url",
    createdAt: "2026-12-25T00:00:00Z",
  }));
}

type Controller = ReturnType<
  typeof useMusicSource<NeteaseSong, NeteaseResolveResponse, NeteaseSearchItem>
>;

type QqController = ReturnType<
  typeof useMusicSource<QqSong, QqResolveResponse, QqSearchItem>
>;

function TestHarness({
  ctx,
  controllerRef,
}: {
  ctx: AddSourceContext;
  controllerRef: { current: Controller };
}) {
  const controller = useMusicSource(neteaseMusicAdapter, ctx);
  controllerRef.current = controller;
  return null;
}

function QqTestHarness({
  ctx,
  controllerRef,
}: {
  ctx: AddSourceContext;
  controllerRef: { current: QqController };
}) {
  const controller = useMusicSource(qqMusicAdapter, ctx);
  controllerRef.current = controller;
  return null;
}

describe("useMusicSource batch workflow", () => {
  let container: HTMLDivElement;
  let root: Root;
  let filesState: RoomFile[];
  let controllerRef: { current: Controller };
  let qqControllerRef: { current: QqController };
  const originalActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
    .IS_REACT_ACT_ENVIRONMENT;

  async function flush() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  async function mount(
    overrides: Partial<AddSourceContext> = {},
    variant: "netease" | "qq" = "netease",
  ) {
    const ctx: AddSourceContext = {
      open: true,
      initialMode: "netease",
      code: "ROOM1",
      category: "listen",
      parentId: null,
      folderCache: new Map<string, string>(),
      onCreated: vi.fn(),
      onOpenChange: vi.fn(),
      setError: vi.fn(),
      beginBusy: (() => {
        let busy = false;
        return () => {
          if (busy) return false;
          busy = true;
          return true;
        };
      })(),
      endBusy: vi.fn(),
      isBusy: () => false,
      setProgress: vi.fn(),
      fetchLatestFiles: async () => filesState,
      ...overrides,
    };
    // Use a shared busy flag for this ctx.
    let busy = false;
    ctx.beginBusy = () => {
      if (busy) return false;
      busy = true;
      return true;
    };
    ctx.endBusy = () => {
      busy = false;
    };
    ctx.isBusy = () => busy;
    root = createRoot(container);
    await act(async () => {
      root.render(
        variant === "qq" ? (
          <QqTestHarness ctx={ctx} controllerRef={qqControllerRef} />
        ) : (
          <TestHarness ctx={ctx} controllerRef={controllerRef} />
        ),
      );
    });
    await flush();
    return ctx;
  }

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    controllerRef = { current: null as unknown as Controller };
    qqControllerRef = { current: null as unknown as QqController };
    filesState = [];
    filesMock.mockReset();
    createFolderMock.mockReset();
    createItemMock.mockReset();
    neteaseSearchMock.mockReset();
    neteaseResolveMock.mockReset();
    qqSearchMock.mockReset();
    qqResolveMock.mockReset();
    filesMock.mockImplementation(async () => ({ items: filesState }));
    let nextFolder = 0;
    createFolderMock.mockImplementation(async (_code: string, body: RoomFolderCreateRequest) => {
      nextFolder += 1;
      const created = folder(`folder-${nextFolder}`, body.name, body.parentId ?? null);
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
        category: "listen",
        mediaType: "audio",
        url: body.url,
        duration: body.duration,
        direct: body.direct ?? false,
        source: body.source ?? "url",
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

  async function searchAndSelect(ids: number[], query = "周杰伦") {
    neteaseSearchMock.mockResolvedValue({
      items: ids.map((id) => ({ kind: "song", song: song(id) })),
      page: 1,
      hasMore: false,
    });
    await act(async () => {
      await controllerRef.current.runSearch(query, "song", 1, false);
    });
    await flush();
    await act(async () => {
      for (const id of ids) controllerRef.current.toggle(String(id));
    });
    await flush();
  }

  it("creates a folder, reports partial failure, retries only failed items into the same folder", async () => {
    const ctx = await mount();
    await searchAndSelect([1, 2]);
    expect(controllerRef.current.selectedCount).toBe(2);

    // Per-item direct override on song 1 must survive retry.
    await act(async () => {
      controllerRef.current.toggleMode("1");
    });

    let posts = 0;
    createItemMock.mockImplementation(async (_code: string, body: RoomItemCreateRequest) => {
      posts += 1;
      if (posts === 1) throw new ApiError("失败条目", "internal_error", 500);
      filesState = [...filesState, folder("item-2", body.name, body.parentId ?? null)];
      return filesState[filesState.length - 1];
    });

    await act(async () => {
      await controllerRef.current.addSelected();
    });
    await flush();

    expect(createFolderMock).toHaveBeenCalledTimes(1);
    expect(createFolderMock.mock.calls[0][1]).toEqual({
      name: "周杰伦",
      parentId: null,
      category: "listen",
    });
    expect(createItemMock).toHaveBeenCalledTimes(2);
    expect(createItemMock.mock.calls[0][1]).toMatchObject({
      name: "01 歌曲1 - 歌手1",
      parentId: "folder-1",
      direct: true,
      source: "netease",
    });
    expect(createItemMock.mock.calls[1][1]).toMatchObject({
      name: "02 歌曲2 - 歌手2",
      parentId: "folder-1",
      direct: false,
    });
    expect(ctx.setError).toHaveBeenLastCalledWith(
      "成功添加 1 项，1 项添加失败：失败条目",
    );
    expect(ctx.onOpenChange).not.toHaveBeenCalled();
    expect(controllerRef.current.selectedCount).toBe(1);
    expect(controllerRef.current.selections["1"]).toMatchObject({
      selected: true,
      mode: "direct",
    });
    expect(controllerRef.current.selections["2"]).toBeUndefined();
    expect(ctx.onCreated).toHaveBeenCalledTimes(1);

    // Retry only the failed song, keep the remembered folder and prefix, reuse
    // the cached folder without creating a duplicate.
    createItemMock.mockClear();
    await act(async () => {
      await controllerRef.current.addSelected();
    });
    await flush();
    expect(createFolderMock).toHaveBeenCalledTimes(1);
    expect(createItemMock).toHaveBeenCalledTimes(1);
    expect(createItemMock.mock.calls[0][1]).toMatchObject({
      name: "01 歌曲1 - 歌手1",
      parentId: "folder-1",
      direct: true,
    });
    expect(ctx.onCreated).toHaveBeenCalledTimes(2);
    expect(ctx.onOpenChange).toHaveBeenCalledWith(false);
    expect(controllerRef.current.selectedCount).toBe(0);
  });

  it("reuses an existing target folder and adds every selected song past 500 entries", async () => {
    filesState = [
      folder("existing-folder", "歌单"),
      ...fillDir("t", 499, "existing-folder"),
    ];
    const ctx = await mount();
    await searchAndSelect([1, 2, 3], "歌单");
    expect(controllerRef.current.selectedCount).toBe(3);

    await act(async () => {
      await controllerRef.current.addSelected();
    });
    await flush();

    expect(createFolderMock).not.toHaveBeenCalled();
    expect(createItemMock).toHaveBeenCalledTimes(3);
    expect(createItemMock.mock.calls[0][1]).toMatchObject({
      name: "01 歌曲1 - 歌手1",
      parentId: "existing-folder",
    });
    expect(createItemMock.mock.calls[2][1]).toMatchObject({
      name: "03 歌曲3 - 歌手3",
      parentId: "existing-folder",
    });
    expect(controllerRef.current.selectedCount).toBe(0);
    expect(ctx.setError).toHaveBeenLastCalledWith(null);
    expect(ctx.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("adds selected songs even when the current directory has 500 entries", async () => {
    filesState = fillDir("root", 500, null);
    const ctx = await mount();
    await searchAndSelect([1, 2], "周杰伦");
    await act(async () => {
      await controllerRef.current.addSelected();
    });
    await flush();
    expect(ctx.setError).toHaveBeenLastCalledWith(null);
    expect(createFolderMock).toHaveBeenCalledTimes(1);
    expect(createItemMock).toHaveBeenCalledTimes(2);
    expect(ctx.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("selects and submits more than 500 NetEase songs without truncation", async () => {
    const ids = Array.from({ length: 510 }, (_, i) => i + 1);
    neteaseSearchMock.mockResolvedValue({
      items: ids.map((id) => ({ kind: "song", song: song(id) })),
      page: 1,
      hasMore: false,
    });
    const ctx = await mount();
    await act(async () => {
      await controllerRef.current.runSearch("大批量", "song", 1, false);
    });
    await flush();
    await act(async () => {
      controllerRef.current.toggleAll(ids.map(String), true);
    });
    await flush();
    expect(controllerRef.current.selectedCount).toBe(510);

    await act(async () => {
      await controllerRef.current.addSelected();
    });
    await flush();
    expect(createFolderMock).toHaveBeenCalledTimes(1);
    expect(createItemMock).toHaveBeenCalledTimes(510);
    expect(ctx.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("selects and submits a QQ playlist with more than 200 songs", async () => {
    const songs = Array.from({ length: 230 }, (_, i) => qqSong(i + 1));
    qqResolveMock.mockResolvedValue({
      kind: "playlist",
      name: "超大歌单",
      creator: "",
      cover: "",
      total: songs.length,
      songs,
    });
    const ctx = await mount({}, "qq");
    await act(async () => {
      await qqControllerRef.current.parse("https://y.qq.com/n/ryqq/playlist/123");
    });
    await flush();
    expect(qqControllerRef.current.selectedCount).toBe(1);

    const keys = songs.map((s) => s.mid);
    await act(async () => {
      qqControllerRef.current.toggleAll(keys, true);
    });
    await flush();
    expect(qqControllerRef.current.selectedCount).toBe(230);

    await act(async () => {
      await qqControllerRef.current.addSelected();
    });
    await flush();
    expect(createFolderMock).toHaveBeenCalledTimes(1);
    expect(createItemMock).toHaveBeenCalledTimes(230);
    expect(ctx.onOpenChange).toHaveBeenCalledWith(false);
  });
});
