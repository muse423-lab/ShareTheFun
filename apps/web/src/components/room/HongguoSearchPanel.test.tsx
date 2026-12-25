import { describe, expect, it } from "vitest";

import {
  hongguoEpisodeKey,
  hongguoItemName,
  hongguoPageUrl,
} from "./HongguoSearchPanel";

describe("hongguoItemName", () => {
  it("builds the standard drama title + episode name", () => {
    expect(hongguoItemName("重生之都市神医", 2)).toBe("重生之都市神医 第2集");
    expect(hongguoItemName("  重生之都市神医  ", 1)).toBe("重生之都市神医 第1集");
  });

  it("falls back to 红果短剧 when the drama title is empty", () => {
    expect(hongguoItemName("", 4)).toBe("红果短剧 第4集");
    expect(hongguoItemName("   ", 12)).toBe("红果短剧 第12集");
  });

  it("truncates a long drama title to 80 Unicode code points and keeps the episode suffix", () => {
    const title = "长".repeat(90);
    const name = hongguoItemName(title, 12);
    expect(Array.from(name).length).toBe(80);
    expect(name.endsWith(" 第12集")).toBe(true);
    // Suffix " 第12集" is 5 code points (space, 第, 1, 2, 集).
    expect(name.slice(0, -" 第12集".length)).toBe("长".repeat(75));
  });

  it("keeps the suffix intact for multibyte characters and high episode numbers", () => {
    const name = hongguoItemName("😀".repeat(100), 1234);
    expect(Array.from(name).length).toBe(80);
    expect(name.endsWith(" 第1234集")).toBe(true);
  });
});

describe("hongguoPageUrl", () => {
  it("returns the normalized page URL with encoded segments", () => {
    expect(hongguoPageUrl("hg-1001", "hg-1001-ep-2")).toBe(
      "https://www.hongguo.com/drama/hg-1001?episode=hg-1001-ep-2",
    );
    expect(hongguoPageUrl("id/with space", "ep?x=1")).toBe(
      "https://www.hongguo.com/drama/id%2Fwith%20space?episode=ep%3Fx%3D1",
    );
  });
});

describe("hongguoEpisodeKey", () => {
  it("combines drama and episode ids uniquely", () => {
    expect(hongguoEpisodeKey("hg-1001", "ep-1")).toBe("hg-1001:ep-1");
    expect(hongguoEpisodeKey("hg-1001", "ep-1")).not.toBe(
      hongguoEpisodeKey("hg-1001", "ep-2"),
    );
  });
});
