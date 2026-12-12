// nextCopyTitle 的口径测试（F-9 复制建单的标题规则，见 defect.ts 注释）。
// 每条腿钉死一个易错点：叠后缀、吞真名、超限后后缀被挤掉。
import { describe, expect, it } from "vitest";

import { DEFECT_COPY_SUFFIX, nextCopyTitle } from "./defect";

describe("nextCopyTitle：缺陷复制的标题后缀", () => {
  it("普通标题追加一层后缀", () => {
    expect(nextCopyTitle("登录失败")).toBe("登录失败（副本）");
  });

  it("已是副本再复制不叠后缀（连点两次仍是「X（副本）」）", () => {
    const once = nextCopyTitle("登录失败");
    expect(nextCopyTitle(once)).toBe(once);
  });

  it("只剥一层：手打真名「演练（副本）」复制后仍同名，双后缀脏数据不递归清洗", () => {
    expect(nextCopyTitle("演练（副本）")).toBe("演练（副本）");
    expect(nextCopyTitle("X（副本）（副本）")).toBe("X（副本）（副本）");
  });

  it("超限先截正文再补后缀：结果恰好 255 且一定带后缀", () => {
    const out = nextCopyTitle("长".repeat(300));
    expect(out.length).toBe(255);
    expect(out.endsWith(DEFECT_COPY_SUFFIX)).toBe(true);
    expect(out.startsWith("长".repeat(251))).toBe(true);
  });

  it("恰好压线的标题不截（255 − 4 = 251 字正文原样保留）", () => {
    const base = "长".repeat(251);
    expect(nextCopyTitle(base)).toBe(base + DEFECT_COPY_SUFFIX);
  });

  it("空标题也有后缀可画——副本身份不靠正文撑", () => {
    expect(nextCopyTitle("")).toBe(DEFECT_COPY_SUFFIX);
  });
});
