import { describe, expect, it } from "vitest";
import { t } from "./index";

describe("i18n t()", () => {
  it("returns zh-CN copy", () => {
    expect(t("auth.tab.login")).toBe("登录");
    expect(t("brand.name")).toBe("ShareTheFun");
  });

  it("interpolates variables", () => {
    expect(t("home.greeting", { name: "小樱" })).toBe("晚上好，小樱");
  });

  it("provides the unified add-flow copy keys", () => {
    expect(
      t("room.files.add.partialFailed", {
        success: 2,
        failed: 1,
        reason: "服务端失败",
      }),
    ).toBe("成功添加 2 项，1 项添加失败：服务端失败");
    expect(
      t("room.files.capacityTruncatedTarget", { selected: 3, remaining: 1 }),
    ).toBe("已选 3 项，目标目录只能再添加 1 项，超出部分不会添加");
    expect(t("room.files.capacityFull")).toContain("500");
  });
});
