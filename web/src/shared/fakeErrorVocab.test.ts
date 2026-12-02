// 误报规则词表 ↔ 后端 `app/shared/fake_error.py` 的 pattern / 文案表 契约测试（D325）。
//
// 为什么值得单独一条：设置页的「匹配方式」下拉少一个值，用户就建不出那条规则；
// 多一个值，提交即 422。这类漂移 e2e 走不到（要点开那个下拉才知道），所以这里
// **从后端源码抠 pattern** 当场对，而不是比对「我记得的词表」。
// 后端文件读不到就直接失败——跳过的契约测试等于没有契约（口径同 runVocab.test.ts）。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { FAKE_ERROR_MATCH_TYPES, FAKE_ERROR_SUBJECTS, fakeErrorLabel } from "./fakeErrorVocab";

const HERE = dirname(fileURLToPath(import.meta.url));
const BACKEND_FE = join(HERE, "../../../backend/app/shared/fake_error.py");

const src = (() => {
  try {
    return readFileSync(BACKEND_FE, "utf8");
  } catch {
    throw new Error("读不到后端 shared/fake_error.py：" + BACKEND_FE + "（词表契约测试不能跳过）");
  }
})();

/** 从源码里抠 `NAME = "^(a|b|c)$"` 形态的 pattern，取值集合。 */
function patternValues(name: string): string[] {
  const m = src.match(new RegExp(name + '\\s*=\\s*"\\^\\(([^)]*)\\)\\$"'));
  if (!m) throw new Error("后端 fake_error.py 里找不到预期 pattern：" + name + "（改名了，测试要跟进）");
  return m[1].split("|");
}

/** 从源码里抠 `NAME: dict[str, str] = {...}` 的键集合。
 *  `[^}]*` 而非惰性 `[\s\S]*?` + `\n}`：SUBJECT_LABELS 是单行字典，后一种写法会越过它的
 *  收尾花括号一路吃到下一个块的 `\n}`，把 MATCH_TYPE_LABELS 的键一起算进来（实测红过）。 */
function dictKeys(name: string): string[] {
  const m = src.match(new RegExp(name + '\\s*:\\s*dict\\[str, str\\]\\s*=\\s*\\{([^}]*)\\}'));
  if (!m) throw new Error("后端 fake_error.py 里找不到预期文案表：" + name + "（改名了，测试要跟进）");
  return [...m[1].matchAll(/"([^"]+)"\s*:/g)].map((x) => x[1]);
}

const subjectPattern = patternValues("SUBJECT_PATTERN");
const matchTypePattern = patternValues("MATCH_TYPE_PATTERN");

describe("误报规则展示词表与后端 pattern 同源", () => {
  it("主体轴：前端能选的，后端 pattern 全都收（多一个就是 422）", () => {
    expect(Object.keys(FAKE_ERROR_SUBJECTS).sort()).toEqual([...subjectPattern].sort());
  });

  it("条件轴：前端能选的，后端 pattern 全都收", () => {
    expect(Object.keys(FAKE_ERROR_MATCH_TYPES).sort()).toEqual([...matchTypePattern].sort());
  });

  it("后端 SUBJECT_LABELS / MATCH_TYPE_LABELS 的键集也必须等于 pattern（两端不许手写漂移）", () => {
    expect(dictKeys("SUBJECT_LABELS").sort()).toEqual([...subjectPattern].sort());
    expect(dictKeys("MATCH_TYPE_LABELS").sort()).toEqual([...matchTypePattern].sort());
  });

  it("每个值都有中文文案，不留空壳", () => {
    for (const [k, v] of Object.entries(FAKE_ERROR_SUBJECTS)) expect(v, k).toBeTruthy();
    for (const [k, v] of Object.entries(FAKE_ERROR_MATCH_TYPES)) expect(v, k).toBeTruthy();
  });

  it("词表外的值渲染原文（宁可生码，不可撒谎）", () => {
    expect(fakeErrorLabel(FAKE_ERROR_MATCH_TYPES, "regex"), "词表内的值要走文案").toBe("正则");
    expect(fakeErrorLabel(FAKE_ERROR_MATCH_TYPES, "sounds_like"), "后端加了词表不认识的值要画原文")
      .toBe("sounds_like");
    // 正对照：兜底不是「返回空串」那种看起来也绿的写法
    expect(fakeErrorLabel(FAKE_ERROR_SUBJECTS, ""), "空值也要照实渲染").toBe("");
  });

  it("环境侧三条开关的键集与后端 FAKE_ERROR_DEFAULTS 同源（EnvPanel 的误报判定 Tab）", () => {
    const m = src.match(/FAKE_ERROR_DEFAULTS:\s*dict\[str,\s*bool\]\s*=\s*\{([^}]*)\}/);
    if (!m) throw new Error("后端 fake_error.py 里找不到 FAKE_ERROR_DEFAULTS（改名了，测试要跟进）");
    const keys = [...m[1].matchAll(/"([^"]+)"\s*:/g)].map((x) => x[1]);
    // 与 EnvPanel.tsx 的 FAKE_ERROR_DEFAULTS 三条开关逐字对齐（那个文件拉了 antd，
    // node 环境导不动，所以这里的期望值是手写的——名字改了这条会红，不会静默）。
    expect(keys.sort()).toEqual(["enabled", "higher_than_error", "higher_than_success"]);
  });
});
