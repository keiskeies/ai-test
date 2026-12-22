// D540 哨兵：提取表达式类型词表「后端 EXTRACT_EXPR_TYPES ↔ 前端 EXTRACT_EXPR_TYPES」同源。
//
// 手法照 assertionComparators.contract.test.ts / extractSources.contract.test.ts：
// readFileSync 后端源码抠元组当场对表；读不到就抛、绝不静默跳过。
// UI 多列一项（后端 ExtractMissing 报「类型不支持」）或后端收一项而 UI 选不到（存得进但画不出）
// 都在这里红。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXTRACT_EXPR_TYPES } from "./req";

const HERE = dirname(fileURLToPath(import.meta.url));
const BACKEND_EXTRACT = join(HERE, "../../../backend/app/shared/extract.py");
const FRONT_EDITOR = join(HERE, "ExtractorListEditor.tsx");

const backendSrc = (() => {
  try {
    return readFileSync(BACKEND_EXTRACT, "utf8");
  } catch {
    throw new Error(
      "读不到后端 shared/extract.py：" + BACKEND_EXTRACT + "（表达式类型契约测试不能跳过）",
    );
  }
})();

/** 抠后端 `EXTRACT_EXPR_TYPES: tuple[str, ...] = ("a", "b", …)`。 */
function backendExprTypes(src: string = backendSrc): string[] {
  const m = src.match(/^EXTRACT_EXPR_TYPES[^=]*=\s*\(([^)]*)\)/m);
  if (!m) throw new Error("后端 shared/extract.py 里找不到 EXTRACT_EXPR_TYPES 字面元组，测试需跟进");
  const got = [...m[1].matchAll(/"([a-z_]+)"/g)].map((x) => x[1]);
  if (got.length === 0) throw new Error("EXTRACT_EXPR_TYPES 抠出空集合：空词表会让对表恒绿");
  return got;
}

const backendValues = backendExprTypes();
const frontendValues = EXTRACT_EXPR_TYPES.map((s) => s.value);

describe("提取表达式类型词表前后端同源（D540 哨兵）", () => {
  it("req.ts 的 EXTRACT_EXPR_TYPES == 后端 EXTRACT_EXPR_TYPES（三档）", () => {
    expect(frontendValues.slice().sort()).toEqual(backendValues.slice().sort());
    expect(new Set(frontendValues).size).toBe(frontendValues.length);
    expect(frontendValues.length).toBe(3);
    // 缺省必须是 jsonpath：缺键的老数据按 JSONPath 解释
    expect(frontendValues).toContain("jsonpath");
    expect(frontendValues).toContain("regex");
    expect(frontendValues).toContain("xpath");
    for (const s of EXTRACT_EXPR_TYPES) expect(s.label.trim().length, s.value + " 缺标签").toBeGreaterThan(0);
  });

  it("提取器编辑器从 req.ts import 词表（不各自手抄一份下拉）", () => {
    const src = readFileSync(FRONT_EDITOR, "utf8");
    expect(src).toMatch(/import \{[^}]*EXTRACT_EXPR_TYPES[^}]*\} from "\.\/req"/);
    expect(src).toContain("options={EXTRACT_EXPR_TYPES}");
  });

  it("正对照：后端换一个类型时本门必须红", () => {
    const mutated = backendSrc.replace(/^EXTRACT_EXPR_TYPES[^=]*=\s*\(/m, 'EXTRACT_EXPR_TYPES = ("zzz_probe", ');
    const got = backendExprTypes(mutated);
    expect(got[0]).toBe("zzz_probe");
    expect(got.slice().sort()).not.toEqual(frontendValues.slice().sort());
    expect(backendValues.slice().sort()).toEqual(frontendValues.slice().sort());
  });
});