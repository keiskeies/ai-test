// D348/B1 哨兵：定位器词表「后端 models.LOCATOR_TYPES ↔ 本仓前端 ELEMENT_TYPES」同源。
//
// 手法照 api/assertionTypes.contract.test.ts：readFileSync 后端源码把集合抠出来当场对，
// 读不到就抛、绝不静默跳过。后端侧的孪生门是 backend/tests/test_d348_locator_parity.py，
// 它钉的是「不许再出现第二份 Python 抄本」+「每个词都得有 _selector 执行分支」。
//
// 前端这一份不是懒：画布要即时反馈，不能等后端 422（见 ui/commands.ts 顶部注释）。
// 但 5 个词的顺序也一起钉，因为 ElementPicker.test.tsx:227 把下拉逐字钉成这个顺序——
// 两边按同一把尺子量，才不会出现「后端加了第 6 种、下拉还是 5 个」。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { ELEMENT_TYPES } from "./commands";

const HERE = dirname(fileURLToPath(import.meta.url));
const BACKEND_MODELS = join(HERE, "../../../backend/app/modules/ui_test/models.py");

const backendSrc = (() => {
  try {
    return readFileSync(BACKEND_MODELS, "utf8");
  } catch {
    throw new Error(
      "读不到后端 ui_test/models.py：" + BACKEND_MODELS + "（定位器词表契约测试不能跳过）",
    );
  }
})();

/** 抠后端 `LOCATOR_TYPES = ("a", "b", …)` 的字面元组。 */
function backendLocatorTypes(): string[] {
  const m = backendSrc.match(/^LOCATOR_TYPES[^=]*=\s*\(([^)]*)\)/m);
  if (!m) throw new Error("后端 models.py 里找不到 LOCATOR_TYPES 字面元组，测试需跟进");
  const got = [...m[1].matchAll(/"([a-z_]+)"/g)].map((x) => x[1]);
  if (got.length === 0) throw new Error("LOCATOR_TYPES 抠出空集合：空词表会让对表恒绿");
  return got;
}

const backendTypes = backendLocatorTypes();
const frontendTypes = ELEMENT_TYPES as readonly string[];

describe("定位器词表前后端同源（D348/B1 哨兵）", () => {
  it("web/src/ui/commands.ts 的 ELEMENT_TYPES == 后端 LOCATOR_TYPES（逐字逐序）", () => {
    expect(frontendTypes.slice()).toEqual(backendTypes.slice());
    expect(new Set(frontendTypes).size).toBe(frontendTypes.length);
  });

  it("前端只有一份声明：除 commands.ts 外不许再出现第二份字面数组", () => {
    // ElementPicker / CommandParams 必须 import，而不是各自 const 一份。
    const pickSrc = readFileSync(join(HERE, "ElementPicker.tsx"), "utf8");
    const paramsSrc = readFileSync(join(HERE, "CommandParams.tsx"), "utf8");
    for (const [name, src] of [["ElementPicker.tsx", pickSrc], ["CommandParams.tsx", paramsSrc]] as const) {
      expect(src, name + " 又自己 const 了一份词表").not.toMatch(/const ELEMENT_TYPES\s*=\s*\[/);
      expect(src, name + " 没 import 词表").toMatch(/from "\.\/commands"/);
    }
  });

  it("正对照：后端加第 6 种类型时本门必须红", () => {
    const mutated = backendSrc.replace(/^LOCATOR_TYPES[^=]*=\s*\(/m, 'LOCATOR_TYPES = ("zzz_probe", ');
    const m = mutated.match(/^LOCATOR_TYPES[^=]*=\s*\(([^)]*)\)/m);
    if (!m) throw new Error("正对照植入失败：改完抠不出元组——本门那条断言是恒绿的");
    const got = [...m[1].matchAll(/"([a-z_]+)"/g)].map((x) => x[1]);
    expect(got[0]).toBe("zzz_probe");
    expect(got).not.toEqual(frontendTypes.slice());
    // 未改的源必须仍然对得上，否则上面那个红是假的
    expect(backendTypes.slice()).toEqual(frontendTypes.slice());
  });
});
