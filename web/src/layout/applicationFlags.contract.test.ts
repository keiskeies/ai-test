// D318 契约哨兵：前端 LEAF_APP 里用到的每一个开关键，后端必须真有这一项。
//
// 手法照 api/assertionTypes.contract.test.ts：readFileSync 把后端源码抠出来当场对，
// 读不到就抛——跳过的契约测试等于没有契约。
//
// 要防的是「两端各写一份枚举」（第 11 道差集）：后端删掉一个开关而前端 LEAF_APP 里
// 还留着它，后果是那个键永远查不到 → 恒按 fail-open 渲染成「开着」，菜单再也不跟着关。
// 反向（后端新增带菜单落点的开关、前端忘了映射）不在这里强求：并非每个开关都有菜单落点，
// 所以那条只能在设置页与后端的键集之间对（下面第二条钉的就是它）。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { LEAF_APP } from "./navMenu";
import { APP_FLAG_KEYS, type AppFlagKey } from "../shared/projectApps";

const HERE = dirname(fileURLToPath(import.meta.url));
const BACKEND_MODELS = join(HERE, "../../../backend/app/modules/project_settings/models.py");

const backendSrc = (() => {
  try {
    return readFileSync(BACKEND_MODELS, "utf8");
  } catch {
    throw new Error("读不到后端 project_settings/models.py：" + BACKEND_MODELS + "（应用开关契约测试不能跳过）");
  }
})();

/** 抠 APPLICATIONS 元组里的 "key": "..." 字面量。 */
function backendKeys(): string[] {
  const m = backendSrc.match(/APPLICATIONS: tuple\[dict, \.\.\.\] = \(([\s\S]*?)\n\)/);
  if (!m) throw new Error("后端 models.py 里找不到 APPLICATIONS 元组体，测试需跟进");
  return [...m[1].matchAll(/"key":\s*"([a-z_.]+)"/g)].map((x) => x[1]);
}

const backend = backendKeys();

describe("项目应用开关两端同源（D318 哨兵）", () => {
  it("后端 APPLICATIONS 抠得出 7 个键且无重复", () => {
    expect(backend.length).toBe(7);
    expect(new Set(backend).size).toBe(backend.length);
    // 已裁掉的假开关不许回来（没有 Jira/禅道 同步器，开关打开也没人读）
    expect(backend).not.toContain("bug.sync");
  });

  it("前端 AppFlagKey 列表 == 后端键集（设置页画的就是这一份，少一个键 = 那个开关永远改不动）", () => {
    expect(APP_FLAG_KEYS.slice().sort()).toEqual(backend.slice().sort());
  });

  it("LEAF_APP 用到的键都在后端键集里（孤儿键 = 恒按「开着」渲染，菜单再也不关）", () => {
    const orphans = Object.entries(LEAF_APP).filter(([, f]) => !backend.includes(f));
    expect(orphans.map(([k]) => k), "LEAF_APP 里有后端没有的开关").toEqual([]);
  });

  it("菜单落点覆盖三个带菜单文案的开关（api/ui/testplan），mock 也在", () => {
    // 后端这三项的 description 写着「项目菜单显示…」——这句承诺的兑现点就是 LEAF_APP。
    const leafFlags = new Set(Object.values(LEAF_APP));
    const promised: readonly AppFlagKey[] = ["api.test", "ui.test", "testplan.enable", "mock.enable"];
    for (const key of promised) {
      expect(leafFlags.has(key), `${key} 的「项目菜单显示…」文案没人兑现`).toBe(true);
    }
  });
});
