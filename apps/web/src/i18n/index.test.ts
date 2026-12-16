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
});
