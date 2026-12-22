// D539 哨兵：JSONPath 值断言比较符词表「后端 ASSERT_COMPARATORS ↔ 前端 ASSERT_COMPARATORS」同源。
//
// 手法照 extractSources.contract.test.ts / assertionTypes.contract.test.ts：readFileSync 后端源码
// 抠元组当场对表；读不到就抛、绝不静默跳过。UI 多列一项（后端会静默判 bool 失败）或后端
// 收一项而 UI 选不到（存得进但画不出）都在这里红。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { ASSERT_COMPARATORS } from "./req";

const HERE = dirname(fileURLToPath(import.meta.url));
const BACKEND_ASSERTIONS = join(HERE, "../../../backend/app/shared/assertions.py");
const FRONT_EDITOR = join(HERE, "AssertionEditor.tsx");
const SCENE_EDITOR = join(HERE, "../scene/PropsPanel.tsx");

const backendSrc = (() => {
  try {
    return readFileSync(BACKEND_ASSERTIONS, "utf8");
  } catch {
    throw new Error(
      "读不到后端 shared/assertions.py：" + BACKEND_ASSERTIONS + "（比较符契约测试不能跳过）",
    );
  }
})();

/** 抠后端 `ASSERT_COMPARATORS: tuple[str, ...] = ("a", "b", …)`。 */
function backendComparators(src: string = backendSrc): string[] {
  const m = src.match(/^ASSERT_COMPARATORS[^=]*=\s*\(([^)]*)\)/m);
  if (!m) throw new Error("后端 shared/assertions.py 里找不到 ASSERT_COMPARATORS 字面元组，测试需跟进");
  const got = [...m[1].matchAll(/"([a-z_]+)"/g)].map((x) => x[1]);
  if (got.length === 0) throw new Error("ASSERT_COMPARATORS 抠出空集合：空词表会让对表恒绿");
  return got;
}

const backendValues = backendComparators();
const frontendValues = ASSERT_COMPARATORS.map((s) => s.value);

describe("JSONPath 比较符词表前后端同源（D539 哨兵）", () => {
  it("req.ts 的 ASSERT_COMPARATORS == 后端 ASSERT_COMPARATORS（7 档）", () => {
    expect(frontendValues.slice().sort()).toEqual(backendValues.slice().sort());
    expect(new Set(frontendValues).size).toBe(frontendValues.length);
    expect(frontendValues.length).toBe(7);
    // 缺省比较符必须是 equals：缺键/None 走 equals 才是老数据兼容那条路
    expect(frontendValues).toContain("equals");
    for (const s of ASSERT_COMPARATORS) expect(s.label.trim().length, s.value + " 缺标签").toBeGreaterThan(0);
  });

  it("两处编辑器都从 req.ts import 词表（不各自手抄一份下拉）", () => {
    for (const file of [FRONT_EDITOR, SCENE_EDITOR]) {
      const src = readFileSync(file, "utf8");
      expect(src, file + " 没有用 ASSERT_COMPARATORS").toContain("ASSERT_COMPARATORS");
    }
    const editorSrc = readFileSync(FRONT_EDITOR, "utf8");
    expect(editorSrc).toMatch(/import \{[^}]*ASSERT_COMPARATORS[^}]*\} from "\.\/req"/);
    const sceneSrc = readFileSync(SCENE_EDITOR, "utf8");
    expect(sceneSrc).toMatch(/import \{[^}]*ASSERT_COMPARATORS[^}]*\} from "\.\.\/api\/req"/);
  });

  it("正对照：后端换一个比较符时本门必须红", () => {
    const mutated = backendSrc.replace(/^ASSERT_COMPARATORS[^=]*=\s*\(/m, 'ASSERT_COMPARATORS = ("zzz_probe", ');
    const got = backendComparators(mutated);
    expect(got[0]).toBe("zzz_probe");
    expect(got.slice().sort()).not.toEqual(frontendValues.slice().sort());
    expect(backendValues.slice().sort()).toEqual(frontendValues.slice().sort());
  });
});