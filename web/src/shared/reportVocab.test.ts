// 报告类型短词表 ↔ 后端 `REPORT_TYPES` 的同源契约（F-7）。
//
// 为什么不能只写几条「我记得后端发什么」的断言：这张表的唯一价值就是「短词是后端那个
// 全名的另一个写法」。后端加一类报告（或改个名）而这里没跟，界面上那一格会退回全名——
// 不报错、不空、看着像没事，只有列宽会先抗议。所以按 runVocab.test.ts:26-37 的手法
// **从后端源码现抠**：读不到就抛，不静默跳过（跳过的契约测试等于没有契约）。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { REPORT_TYPE_SHORT, reportTypeShort } from "./reportVocab";

const HERE = dirname(fileURLToPath(import.meta.url));
const BACKEND_REPORT_SVC = join(HERE, "../../../backend/app/modules/execution/report_services.py");

const backendSrc = (() => {
  try {
    return readFileSync(BACKEND_REPORT_SVC, "utf8");
  } catch {
    throw new Error("读不到后端 execution/report_services.py：" + BACKEND_REPORT_SVC + "（词表契约测试不能跳过）");
  }
})();

/**
 * 抠后端 `REPORT_TYPES = { "键": "全名", … }` 的**值**（界面上拿到的就是这些全名）。
 * `[^}]*` 到第一个 `}` 收尾：后端那张表是一层扁平 dict（report_services.py:54-62），
 * 里面没有嵌套，所以不会截早。抠不到就抛——改名（比如挪进 schemas.py）要红在这里，
 * 不要红成「前端词表看起来没问题」。
 */
function backendReportTypeValues(): string[] {
  const m = backendSrc.match(/REPORT_TYPES\s*=\s*\{([^}]*)\}/);
  if (!m) throw new Error("后端 report_services.py 里找不到预期字典：REPORT_TYPES");
  const pairs = [...m[1].matchAll(/"([^"]+)"\s*:\s*"([^"]+)"/g)];
  if (pairs.length === 0) throw new Error("REPORT_TYPES 里没抠到任何键值对，正则失效了");
  return pairs.map((p) => p[2]);
}

/** 同一个字典的键（subject_type 码位），用来钉「8 个键塌成 7 个全名」这件事。 */
function backendReportTypeKeys(): string[] {
  const m = backendSrc.match(/REPORT_TYPES\s*=\s*\{([^}]*)\}/);
  if (!m) throw new Error("后端 report_services.py 里找不到预期字典：REPORT_TYPES");
  return [...m[1].matchAll(/"([^"]+)"\s*:\s*"[^"]+"/g)].map((p) => p[1]);
}

const values = backendReportTypeValues();
const keys = backendReportTypeKeys();

describe("报告类型短词表与后端 REPORT_TYPES 同源（F-7）", () => {
  it("前端键集 == 后端发下来的全名集合（少一条就画全名，多一条是前端编的）", () => {
    expect(Object.keys(REPORT_TYPE_SHORT).sort()).toEqual([...new Set(values)].sort());
  });

  it("后端发的每个全名都有短词，且短词不许和全名同名（同名就等于没这张表）", () => {
    for (const full of values) {
      const short = REPORT_TYPE_SHORT[full];
      expect(short, "后端 report_type() 会发「" + full + "」但短词表没有").toBeTruthy();
      expect(short, "短词与全名同名——那一格还是整串全名：" + full).not.toBe(full);
      // 「短」是可判的：短词必须严格短于全名，否则它就不是短词而是一个错别字。
      expect(short.length, "短词不比全名短：" + full + " → " + short).toBeLessThan(full.length);
    }
  });

  it("短词里不含「报告 / 测试」这类体裁词（列里那一格要说的是被测主体，不是文书种类）", () => {
    // 这条钉的是短词的**取词口径**本身：一旦有人把「场景」写回「场景测试」，
    // 「场景 3」就退化成「场景测试 3」——列宽与读感一起坏，而这在快照里不显眼。
    for (const [full, short] of Object.entries(REPORT_TYPE_SHORT)) {
      expect(short, "短词还带着体裁词：" + full + " → " + short).not.toMatch(/报告|测试/);
    }
  });

  it("值不同的两类报告，短词也不许相同（短词表不许再合并一次后端的类别）", () => {
    const shorts = Object.values(REPORT_TYPE_SHORT);
    expect(new Set(shorts).size, "两类报告共用一个短词，列表里分不出来：" + shorts.join("/"))
      .toBe(shorts.length);
  });

  it("后端那张表确实是「键多于值」（api_definition 与 inline 都发接口调试报告）", () => {
    // 这条是对**后端**的事实核对，也是上面「键集 == 去重后的值集」不是巧合的证明：
    // 若哪天后端把 inline 拆成独立全名，这条先红，提示前端要加一条短词。
    // 数字依据：report_services.py:54-62 逐行 8 个键（api_definition 与 inline 同值）。
    expect(keys).toHaveLength(8);
    expect(new Set(values).size, "后端键数与全名数不再差 1，短词表要跟着加一条").toBe(values.length - 1);
    expect(keys.filter((k) => k === "api_definition" || k === "inline")).toEqual(["api_definition", "inline"]);
  });
});

describe("reportTypeShort 的兜底：宁可生码，不可撒谎（同 runVocab 口径）", () => {
  it("查不到的值原样返回，不编短词、不回落成「其他」", () => {
    expect(reportTypeShort("未来报告")).toBe("未来报告");
    expect(reportTypeShort("")).toBe("");
  });

  it("词表外的键撞不到 Object.prototype 成员（索引签名会骗类型检查）", () => {
    // `REPORT_TYPE_SHORT["constructor"]` 在 `Record<string, string>` 下类型是 string，
    // 实际拿到函数；不挡的话那一格渲染出的是函数源码。
    expect(reportTypeShort("constructor")).toBe("constructor");
    expect(reportTypeShort("toString")).toBe("toString");
  });

  it("后端发的每个全名都真能被换成短词（对表走的是同一张表的同一条通路）", () => {
    for (const full of values) {
      const short = reportTypeShort(full);
      expect(short).not.toBe(full);
      expect(short).toBe(REPORT_TYPE_SHORT[full]);
    }
  });
});
