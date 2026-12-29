import { act, type ChangeEvent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const uploadRelayMock = vi.fn();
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
        uploadRelay: (...args: unknown[]) => uploadRelayMock(...args),
        createItem: (...args: unknown[]) => createItemMock(...args),
      },
    },
  };
});

vi.mock("@/lib/media-meta", () => ({
  readMediaDuration: vi.fn(async () => 42),
}));

import type { RoomFile } from "@/lib/api";
import type { AddSourceContext } from "./types";
import { useUploadSource } from "./useUploadSource";

type Controller = ReturnType<typeof useUploadSource>;

function Harness({
  ctx,
  controllerRef,
}: {
  ctx: AddSourceContext;
  controllerRef: { current: Controller };
}) {
  const controller = useUploadSource(ctx, "", vi.fn());
  controllerRef.current = controller;
  return null;
}

function fillDir(count: number): RoomFile[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `f-${i}`,
    roomId: "room-1",
    parentId: null,
    kind: "item" as const,
    name: `file ${i}`,
    category: "listen" as const,
    mediaType: "audio",
    url: "https://example.com/a.mp3",
    duration: 0,
    direct: false,
    source: "url",
    createdAt: "2026-12-25T00:00:00Z",
  }));
}

function changeEvent(files: File[]): ChangeEvent<HTMLInputElement> {
  return {
    target: { files, value: "C:\\fakepath\\x" },
  } as unknown as ChangeEvent<HTMLInputElement>;
}

describe("useUploadSource without listen capacity limit", () => {
  let container: HTMLDivElement;
  let root: Root;
  let controllerRef: { current: Controller };
  const originalActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
    .IS_REACT_ACT_ENVIRONMENT;

  async function mount(files: RoomFile[] = []) {
    const fetchLatestFiles = vi.fn(async () => files);
    let busy = false;
    const ctx: AddSourceContext = {
      open: true,
      initialMode: "upload",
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
      fetchLatestFiles,
    };
    root = createRoot(container);
    await act(async () => {
      root.render(<Harness ctx={ctx} controllerRef={controllerRef} />);
    });
    return { ctx, fetchLatestFiles };
  }

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    controllerRef = { current: null as unknown as Controller };
    uploadRelayMock.mockReset();
    createItemMock.mockReset();
    uploadRelayMock.mockImplementation(async (_code: string, file: File) => ({
      url: `https://example.com/relay/${file.name}`,
    }));
    createItemMock.mockResolvedValue(undefined);
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    container.remove();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      originalActEnv;
  });

  it("submits every audio and lyric file without truncating to directory capacity", async () => {
    const { ctx, fetchLatestFiles } = await mount(fillDir(500));
    const audio = [
      new File(["a"], "a.mp3", { type: "audio/mpeg" }),
      new File(["b"], "b.mp3", { type: "audio/mpeg" }),
    ];
    const lyrics = [
      new File(["c"], "a.lrc"),
      new File(["d"], "b.lrc"),
    ];
    await act(async () => {
      controllerRef.current.handleAudioFile(changeEvent(audio));
      controllerRef.current.handleLyricFile(changeEvent(lyrics));
    });

    await act(async () => {
      await controllerRef.current.submitUpload();
    });

    expect(fetchLatestFiles).not.toHaveBeenCalled();
    expect(uploadRelayMock).toHaveBeenCalledTimes(4);
    expect(createItemMock).toHaveBeenCalledTimes(4);
    const mediaTypes = createItemMock.mock.calls.map(
      (call) => (call[1] as { mediaType: string }).mediaType,
    );
    expect(mediaTypes).toEqual(["audio", "audio", "lyric", "lyric"]);
    expect(ctx.setError).toHaveBeenLastCalledWith(null);
    expect(ctx.onOpenChange).toHaveBeenCalledWith(false);
  });
});
