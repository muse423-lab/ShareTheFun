import { describe, expect, it } from "vitest";

import {
  biliSearchKey,
  isBilibiliParseInput,
  isHongguoUrlInput,
  isNeteaseParseInput,
  isQqParseInput,
  looksLikeBilibili,
  looksLikeNetease,
  looksLikeQQMusic,
  pageHint,
  stripExt,
} from "./add-source-input";

describe("source input detection", () => {
  it("recognizes Bilibili links and IDs", () => {
    expect(looksLikeBilibili("https://www.bilibili.com/video/BV1xx411c7mD")).toBe(true);
    expect(looksLikeBilibili("BV1xx411c7mD")).toBe(true);
    expect(looksLikeBilibili("ss12345")).toBe(true);
    expect(looksLikeBilibili("hello")).toBe(false);
    expect(isBilibiliParseInput("https://example.com/a.mp4")).toBe(true);
    expect(isBilibiliParseInput("关键词")).toBe(false);
  });

  it("recognizes NetEase links and ids", () => {
    expect(looksLikeNetease("123456")).toBe(true);
    expect(looksLikeNetease("https://music.163.com/song?id=123")).toBe(true);
    expect(looksLikeNetease("https://example.com/a.mp3")).toBe(false);
    expect(isNeteaseParseInput("https://example.com/x")).toBe(true);
  });

  it("recognizes QQ Music links/mids while keeping keywords as searches", () => {
    expect(looksLikeQQMusic("https://y.qq.com/n/ryqq/songDetail/abc123")).toBe(true);
    expect(looksLikeQQMusic("0039MnYb0qxYhV")).toBe(true);
    expect(looksLikeQQMusic("周杰伦")).toBe(false);
    expect(isQqParseInput("123456")).toBe(true);
    expect(isQqParseInput("hello world")).toBe(false);
  });

  it("handles Hongguo URL guard and page hints", () => {
    expect(isHongguoUrlInput("看这个 https://example.com/drama/1")).toBe(true);
    expect(isHongguoUrlInput("关键词")).toBe(false);
    expect(pageHint("https://www.bilibili.com/video/BV1?p=3")).toBe(3);
    expect(pageHint("BV1")).toBe(1);
  });

  it("extracts search keys and strips extensions", () => {
    expect(
      biliSearchKey({
        kind: "video",
        title: "t",
        cover: "",
        author: "",
        bvid: "BV1",
      }),
    ).toBe("video:BV1");
    expect(
      biliSearchKey({
        kind: "live",
        title: "t",
        cover: "",
        author: "",
        liveRoomId: 42,
      }),
    ).toBe("live:42");
    expect(stripExt("Song.mp3")).toBe("Song");
    expect(stripExt("noext")).toBe("noext");
  });
});
