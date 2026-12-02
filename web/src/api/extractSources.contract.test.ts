// D348/B11 哨兵：提取来源词表「后端 EXTRACT_SOURCES ↔ 前端 EXTRACT_SOURCES」同源。
//
// 手法照 assertionTypes.contract.test.ts / locatorTypes.contract.test.ts：readFileSync 后端
// 源码抠集合，读不到就抛。这一对特别值得钉：UI 多列一项（比如有人加回 `cookie`）不会有任何
// 前端测试变红，症状是用户选了它、跑起来在运行期报「来源不支持」——错误报在跑之后而不是存之前。
//
// D356：词表本体从 `scenario/engine/handlers.py` 搬到 `app/shared/extract.py`（接口用例的
// 提取器与场景 extract 步骤必须同一份口径，而这两侧唯一都能到达的层是 shared）。
// 抓取路径跟着搬——留旧路径这条门会**抛错**而不是恒绿，这正是抛错比跳过好的地方。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXTRACT_SOURCES } from "./req";

const HERE = dirname(fileURLToPath(import.meta.url));
const BACKEND_EXTRACT = join(HERE, "../../../backend/app/shared/extract.py");

const backendSrc = (() => {
  try {
    return readFileSync(BACKEND_EXTRACT, "utf8");
  } catch {
    throw new Error(
      "读不到后端 shared/extract.py：" + BACKEND_EXTRACT + "（提取来源契约测试不能跳过）",
    );
  }
})();

/** 抠后端 `EXTRACT_SOURCES: tuple[str, ...] = ("a", "b", …)`。 */
function backendSources(): string[] {
  const m = backendSrc.match(/^EXTRACT_SOURCES[^=]*=\s*\(([^)]*)\)/m);
  if (!m) throw new Error("后端 shared/extract.py 里找不到 EXTRACT_SOURCES 字面元组，测试需跟进");
  const got = [...m[1].matchAll(/"([a-z_]+)"/g)].map((x) => x[1]);
  if (got.length === 0) throw new Error("EXTRACT_SOURCES 抠出空集合：空词表会让对表恒绿");
  return got;
}

const backendValues = backendSources();
const frontendValues = EXTRACT_SOURCES.map((s) => s.value);

describe("提取来源词表前后端同源（D348/B11 哨兵）", () => {
  it("req.ts 的 EXTRACT_SOURCES == 后端 EXTRACT_SOURCES", () => {
    expect(frontendValues.slice().sort()).toEqual(backendValues.slice().sort());
    expect(new Set(frontendValues).size).toBe(frontendValues.length);
    // 每项都得有非空中文标签：下拉出空选项等于让人猜
    for (const s of EXTRACT_SOURCES) expect(s.label.trim().length, s.value + " 缺标签").toBeGreaterThan(0);
  });

  it("`cookie`/`url` 是有意缺席的：后端与前端同时不许有", () => {
    // 这两条是一对：只在前端加 = 点了就跑错；只在后端加 = 后端能跑但界面画不出来。
    expect(backendValues).not.toContain("cookie");
    expect(backendValues).not.toContain("url");
    expect(frontendValues).not.toContain("cookie");
    expect(frontendValues).not.toContain("url");
  });

  it("正对照：后端加第 4 种来源时本门必须红", () => {
    const mutated = backendSrc.replace(/^EXTRACT_SOURCES[^=]*=\s*\(/m, 'EXTRACT_SOURCES = ("zzz_probe", ');
    const m = mutated.match(/^EXTRACT_SOURCES[^=]*=\s*\(([^)]*)\)/m);
    if (!m) throw new Error("正对照植入失败：改完抠不出元组——本门是恒绿的");
    const got = [...m[1].matchAll(/"([a-z_]+)"/g)].map((x) => x[1]);
    expect(got[0]).toBe("zzz_probe");
    expect(got.slice().sort()).not.toEqual(frontendValues.slice().sort());
    expect(backendValues.slice().sort()).toEqual(frontendValues.slice().sort());
  });
});
