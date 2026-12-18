// homeDrilldown 词表与写端 helper 的口径测试（D617）。
import { describe, expect, it } from "vitest";

import { HOME_DRILLDOWN, homeDrillHref, type HomeDrilldownTarget } from "./homeDrilldown";

const TARGETS: HomeDrilldownTarget[] = ["api_def", "api_case", "scenario"];

describe("homeDrilldown：首页数字下钻词表", () => {
  it("三个目标逐条对上目标页路由（app.tsx 在册）", () => {
    expect(HOME_DRILLDOWN.api_def.route).toBe("/api");
    expect(HOME_DRILLDOWN.api_case.route).toBe("/api-cases");
    expect(HOME_DRILLDOWN.scenario.route).toBe("/scene");
  });

  it("写端 helper 拼出目标页认的 ?drill= 串（不许手拼）", () => {
    expect(homeDrillHref("api_def")).toBe("/api?drill=api_def");
    expect(homeDrillHref("api_case")).toBe("/api-cases?drill=api_case");
    expect(homeDrillHref("scenario")).toBe("/scene?drill=scenario");
  });

  it("词表与写端同源：每个目标的 paramKey 都进了串", () => {
    for (const t of TARGETS) {
      const d = HOME_DRILLDOWN[t];
      expect(homeDrillHref(t)).toContain(d.paramKey + "=");
    }
  });
});
