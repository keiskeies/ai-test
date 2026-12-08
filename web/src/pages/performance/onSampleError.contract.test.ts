// G08 词表 parity 门：前端 onSampleError.ts 的五个值必须与后端 jmx_schemas.ON_SAMPLE_ERRORS
// 逐字同序同值。防的是两类事故：① 后端加第六值/改名，前端下拉静默少一项（用户永远选不到）；
// ② 前端"顺手"多写一个后端不认的值（提交 422，或更糟——执行侧 fallback 成 continue 撒谎）。
// 同法参照 ui/commandsParity.contract.test.ts（当场读后端源文本，不靠人肉同步）。
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  ON_SAMPLE_ERRORS,
  ON_SAMPLE_ERROR_DEFAULT,
  ON_SAMPLE_ERROR_HINTS,
  ON_SAMPLE_ERROR_LABELS,
  onSampleErrorLabel,
} from "./onSampleError";

const HERE = dirname(fileURLToPath(import.meta.url));
// 本文件在 src/pages/performance/，到仓根要上四层（别照抄 src/ui/ 那扇门的三层）。
const BACKEND_SCHEMAS = join(HERE, "../../../../backend/app/modules/performance/jmx_schemas.py");
const EXECUTOR_SRC = join(HERE, "../../../../backend/app/modules/performance/executor_map.py");

const backendSrc = (() => {
  try {
    return readFileSync(BACKEND_SCHEMAS, "utf8");
  } catch {
    throw new Error("读不到后端 performance/jmx_schemas.py：" + BACKEND_SCHEMAS + "（parity 门不许跳过）");
  }
})();

/** 抠 `ON_SAMPLE_ERRORS = ("a", "b", …)` 的字面量列表。 */
function backendVocab(): string[] {
  const m = backendSrc.match(/ON_SAMPLE_ERRORS\s*=\s*\(([^)]*)\)/);
  if (!m) throw new Error("后端 jmx_schemas.py 里找不到 ON_SAMPLE_ERRORS 元组，词表需跟进");
  const items = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
  if (items.length === 0) throw new Error("ON_SAMPLE_ERRORS 抠不出任何值，形状变了，测试需跟进");
  return items;
}

describe("G08 on_sample_error 词表：前端 = 后端，一字不差", () => {
  it("五值同序同值；Literal 声明位与元组同集合", () => {
    const be = backendVocab();
    expect([...ON_SAMPLE_ERRORS]).toEqual(be);
    const lit = backendSrc.match(/OnSampleError\s*=\s*Literal\[([^\]]*)\]/);
    if (!lit) throw new Error("找不到 OnSampleError Literal 声明，测试需跟进");
    expect([...lit[1].matchAll(/"([^"]+)"/g)].map((x) => x[1])).toEqual(be);
    // 后端源文件里词表只许有一处定义（models/schemas/executor 全部 import 它）
    expect(backendSrc.match(/ON_SAMPLE_ERRORS\s*=/g)?.length).toBe(1);
  });

  it("每个值都有标签与说明，默认值是 continue（JMeter 自己的默认）", () => {
    for (const v of ON_SAMPLE_ERRORS) {
      expect(ON_SAMPLE_ERROR_LABELS[v].length).toBeGreaterThan(0);
      expect(ON_SAMPLE_ERROR_HINTS[v].length).toBeGreaterThan(0);
      // 标签带英文原词：用户手写的 JMX 里就是这个字面量
      expect(ON_SAMPLE_ERROR_LABELS[v]).toContain(v);
    }
    expect(ON_SAMPLE_ERROR_DEFAULT).toBe("continue");
    expect(backendSrc).toMatch(/on_sample_error:\s*OnSampleError\s*=\s*"continue"/);
  });

  it("词表外的值原样显示不吞（后端脏值 fallback continue 是执行口径，不是展示口径）", () => {
    expect(onSampleErrorLabel("stopthread")).toBe(ON_SAMPLE_ERROR_LABELS.stopthread);
    expect(onSampleErrorLabel("fail_fast")).toBe("未知策略（fail_fast）");
  });

  it("说明文案不许与执行注释打架：stoptest 记录在途、stoptestnow 丢弃在途", () => {
    const exec = readFileSync(EXECUTOR_SRC, "utf8");
    // 后端注释里 stoptestnow 的口径词是"不进报表/丢在闸外"，stoptest 是"照记/跑完并记录"
    expect(ON_SAMPLE_ERROR_HINTS.stoptest).toContain("计入报表");
    expect(ON_SAMPLE_ERROR_HINTS.stoptestnow).toContain("不进报表");
    // 两条必须真的不一样：写成同一句 = 下拉里两个选项宣称同一行为，是标签撒谎（台账 L15）
    expect(ON_SAMPLE_ERROR_HINTS.stoptest).not.toBe(ON_SAMPLE_ERROR_HINTS.stoptestnow);
    // 执行侧确实实现了这两个词（词表不是死常量）：stoptestnow 的记录闸必须真在源里
    expect(exec).toContain("stoptestnow");
    expect(exec).toMatch(/stop_now/);
  });
});
