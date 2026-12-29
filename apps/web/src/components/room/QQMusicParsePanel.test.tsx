import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { QqResolveResponse, QqSong } from "@/lib/api";
import { QQMusicParsePanel, type QQMusicSelection } from "./QQMusicParsePanel";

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

function playlistInfo(songs: QqSong[]): QqResolveResponse {
  return {
    kind: "playlist",
    name: "超大歌单",
    creator: "创建者",
    cover: "",
    total: songs.length,
    songs,
  };
}

describe("QQMusicParsePanel without selection limit", () => {
  let container: HTMLDivElement;
  let root: Root;
  const originalActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
    .IS_REACT_ACT_ENVIRONMENT;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    container.remove();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      originalActEnv;
  });

  async function renderPanel(
    songs: QqSong[],
    selections: Record<string, QQMusicSelection>,
    handlers: {
      onToggle?: (key: string) => void;
      onToggleAll?: (keys: string[], select: boolean) => void;
    } = {},
  ) {
    const onToggle = handlers.onToggle ?? vi.fn();
    const onToggleAll = handlers.onToggleAll ?? vi.fn();
    root = createRoot(container);
    await act(async () => {
      root.render(
        <QQMusicParsePanel
          info={playlistInfo(songs)}
          loading={false}
          error={null}
          busy={false}
          batchMode="proxy"
          onBatchModeChange={vi.fn()}
          selections={selections}
          songs={songs}
          onToggle={onToggle}
          onToggleAll={onToggleAll}
          onToggleMode={vi.fn()}
          onRetry={vi.fn()}
        />,
      );
    });
    return { onToggle, onToggleAll };
  }

  it("selects all songs in a playlist with more than 200 songs", async () => {
    const songs = Array.from({ length: 230 }, (_, i) => qqSong(i + 1));
    const { onToggleAll } = await renderPanel(songs, {});

    expect(container.textContent).toContain("已选 0 首");
    expect(container.textContent).not.toContain("/ 200");
    expect(container.textContent).not.toContain("播放队列最多");

    const selectAll = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "全选",
    ) as HTMLButtonElement;
    expect(selectAll).toBeTruthy();
    await act(async () => {
      selectAll.click();
    });
    expect(onToggleAll).toHaveBeenCalledWith(
      songs.map((song) => song.mid),
      true,
    );
  });

  it("keeps every row selectable after 200 songs are already selected", async () => {
    const songs = Array.from({ length: 230 }, (_, i) => qqSong(i + 1));
    const selections: Record<string, QQMusicSelection> = {};
    for (const song of songs.slice(0, 200)) {
      selections[song.mid] = { selected: true };
    }
    const { onToggle } = await renderPanel(songs, selections);

    expect(container.textContent).toContain("已选 200 首");
    const nextRow = container.querySelector(
      `[data-stf-qqmusic-row="${songs[200].mid}"]`,
    );
    const checkbox = nextRow?.querySelector("input[type=checkbox]") as HTMLInputElement;
    expect(checkbox).toBeTruthy();
    expect(checkbox.disabled).toBe(false);

    await act(async () => {
      checkbox.click();
    });
    expect(onToggle).toHaveBeenCalledWith(songs[200].mid);
  });
});
