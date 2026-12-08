// G05 前后端 7 分类表的防漂门（parity 契约）。
// 手法照 api/assertionTypes.contract.test.ts（D78）的先例：readFileSync 把后端
// ui_test/commands.py 的 COMMAND_CATEGORIES / COMMAND_TYPES / _LABELS 字面量当场抠出来对，
// 读不到就抛、绝不静默跳过——**比"把后端表手抄进测试再对"更诚实**：手抄件是第三份真相，
// 后端改了抄件不跟着改，门就成了摆设；直读源文件则后端任何改动立刻在这里红。
// 不开新 API 端点：常量不该为测试暴露路由（还要过鉴权/序列化，成本全在错误方向上）。
// 另外钉两个"消费方真的在消费"的源头断言：
//   ① 页面（uiCaseDetail）把 COMMAND_CATEGORIES/COMMAND_HINTS 喂进 descriptor；
//   ② 面板（CommandInsertMenu）不许自带第二张映射——分类字面量只许出现在 commands.ts。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { COMMAND_CATEGORIES, COMMAND_HINTS, COMMAND_TYPES, LABELS } from "./commands";

const HERE = dirname(fileURLToPath(import.meta.url));
const BACKEND_COMMANDS = join(HERE, "../../../backend/app/modules/ui_test/commands.py");
const PANEL_SRC = join(HERE, "./CommandInsertMenu.tsx");
const PAGE_SRC = join(HERE, "../pages/uiCaseDetail.tsx");

const backendSrc = (() => {
  try {
    return readFileSync(BACKEND_COMMANDS, "utf8");
  } catch {
    throw new Error("读不到后端 ui_test/commands.py：" + BACKEND_COMMANDS + "（parity 门不许跳过）");
  }
})();

/** 抠后端 COMMAND_CATEGORIES 元组的每条 {"key":…,"label":…,"types":(…)}。 */
function backendCategories(): { key: string; label: string; types: string[] }[] {
  const block = backendSrc.match(/COMMAND_CATEGORIES[^=]*=\s*\(([\s\S]*?)\n\)/);
  if (!block) throw new Error("后端 commands.py 里找不到 COMMAND_CATEGORIES 字面量，测试需跟进");
  const entries = [...block[1].matchAll(
    /\{"key":\s*"([^"]+)",\s*"label":\s*"([^"]+)",\s*"types":\s*\(([^)]*)\)\}/g)];
  if (entries.length === 0) throw new Error("COMMAND_CATEGORIES 抠不出任何条目，形状变了，测试需跟进");
  return entries.map((m) => ({
    key: m[1], label: m[2], types: [...m[3].matchAll(/"([a-z_0-9]+)"/g)].map((x) => x[1]),
  }));
}

/** 抠后端 COMMAND_TYPES 元组。 */
function backendTypes(): string[] {
  const m = backendSrc.match(/COMMAND_TYPES:\s*tuple\[str,\s*\.\.\.\]\s*=\s*\(([\s\S]*?)\n\)/);
  if (!m) throw new Error("后端 commands.py 里找不到 COMMAND_TYPES 字面量元组，测试需跟进");
  return [...m[1].matchAll(/"([a-z_0-9]+)"/g)].map((x) => x[1]);
}

/** 抠后端 _LABELS 的 key→label（含键序）。 */
function backendLabels(): [string, string][] {
  const m = backendSrc.match(/_LABELS:\s*dict\[str,\s*str\]\s*=\s*\{([\s\S]*?)\n\}/);
  if (!m) throw new Error("后端 commands.py 里找不到 _LABELS 字面量，测试需跟进");
  return [...m[1].matchAll(/"([a-z_0-9]+)":\s*"([^"]+)"/g)].map((x) => [x[1], x[2]]);
}

describe("G05 前后端 7 分类表 parity（后端源文件直读）", () => {
  const be = backendCategories();

  it("分类集合逐字相等：key、label、顺序、每类成员的顺序都不许漂", () => {
    expect(COMMAND_CATEGORIES).toEqual(be);
    // 防"两边一起漂"的第二道闸：源文件里确实只有这一处 COMMAND_CATEGORIES 声明
    expect(backendSrc.match(/COMMAND_CATEGORIES[^=]*=/g)?.length).toBe(1);
  });

  it("COMMAND_TYPES / LABELS 前后端逐字相等（键序=插入顺序的口径靠这条撑住）", () => {
    expect([...COMMAND_TYPES]).toEqual(backendTypes());
    expect(Object.entries(LABELS)).toEqual(backendLabels());
  });

  it("COMMAND_HINTS 恰好覆盖每条命令：非空、单行、不多不少", () => {
    expect(Object.keys(COMMAND_HINTS).sort()).toEqual([...COMMAND_TYPES].sort());
    for (const t of COMMAND_TYPES) {
      const h = COMMAND_HINTS[t];
      expect(h, t + " 缺一句话说明").toBeTruthy();
      expect(h, t + " 的说明必须单行（面板副标题一行的版式契约）").not.toMatch(/[\r\n]/);
    }
  });
});

describe("G05 分类表的消费方钉（常量不许再次成为孤儿）", () => {
  const panelSrc = (() => {
    try {
      return readFileSync(PANEL_SRC, "utf8");
    } catch {
      throw new Error("读不到 ui/CommandInsertMenu.tsx（消费方钉不许跳过）");
    }
  })();
  const pageSrc = (() => {
    try {
      return readFileSync(PAGE_SRC, "utf8");
    } catch {
      throw new Error("读不到 pages/uiCaseDetail.tsx（消费方钉不许跳过）");
    }
  })();

  it("面板自带第二张映射表即红：分类中文 label 字面量不许出现在 CommandInsertMenu.tsx", () => {
    // G05 裁定的反面教材就是"常量对、没人消费"，第二实现点则是它的孪生病：
    // 面板只认 props.categories（真值在 ui/commands.COMMAND_CATEGORIES），抄一份进组件
    // 早晚漂。这里用 7 个分类名做金丝雀——面板里出现任何一个 = 自带了第二张表。
    for (const c of COMMAND_CATEGORIES) {
      expect(panelSrc, `面板里出现了「${c.label}」字面量：它在自带第二张分类表？`)
        .not.toContain(`"${c.label}"`);
      expect(panelSrc).not.toContain(`'${c.label}'`);
    }
  });

  it("页面 descriptor 真的把分类表与说明喂进共用件（回退这行接线这条红）", () => {
    expect(pageSrc).toMatch(/categories:\s*COMMAND_CATEGORIES/);
    expect(pageSrc).toMatch(/descriptions:\s*COMMAND_HINTS/);
    expect(pageSrc).toMatch(/COMMAND_CATEGORIES[^\n]*COMMAND_HINTS|COMMAND_HINTS[^\n]*COMMAND_CATEGORIES/);
  });
});
