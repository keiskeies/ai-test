// D422 失败类型词表 ↔ 后端 `backend/app/shared/failure_kind.py` 契约测试（D425）。
//
// 为什么值得单独一条：「解释这次失败」草稿里的类型标签与建议话术直接喂给 Pilot 和
// 用户——后端改了归因口径（加一类、改一句建议）而前端投影没跟，草稿就开始拿旧话术
// 解释新类型，这种漂移 e2e 走不到、vitest 组件测试也测不出，只能从后端源码当场抠表。
// 后端 docstring 明写 FAILURE_KIND_PATTERN 就是留给这里对表的锚。
// 读不到后端文件直接 throw——跳过的契约测试等于没有契约（口径同 runVocab.test.ts）。
//
// 【真源端】后端 failure_kind.py 是唯一真源；本文件的比对方向是「前端投影 == 后端」，
// 红了的修法永远是改 failureVocab.ts，不是反向。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  FAILURE_KIND_LABELS, FAILURE_KIND_ORDER, FAILURE_KIND_SUGGESTIONS,
  FAILURE_UNKNOWN_KEY, FAILURE_UNKNOWN_LABEL, FAILURE_UNKNOWN_SUGGESTION,
  WRITTEN_STATUSES, failureKindLabel, failureKindSuggestion,
} from "./failureVocab";

const HERE = dirname(fileURLToPath(import.meta.url));
const BACKEND_FK = join(HERE, "../../../backend/app/shared/failure_kind.py");
const BACKEND_FS = join(HERE, "../../../backend/app/modules/execution/failure_services.py");

function readOrThrow(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    throw new Error("读不到后端源文件：" + path + "（词表契约测试不能跳过）");
  }
}

// ---------------------------------------------------------------------------
// 抠表函数：全部吃「源码字符串」作参数，而不是闭包读模块级 src——
// 阳性对照要用**内存里的假源码**喂同一把尺子（往源码里加/删一个键，对表必须红）。
// 「0 发现」在植入正对照打红之前只是对尺子的假设（本仓红线）。
// ---------------------------------------------------------------------------

/** 抠 `NAME = ("..|.." "..|..")` 的括号隐式拼接 pattern，取 `^(a|b|c)$` 的交替值。
 *  后端 FAILURE_KIND_PATTERN 是三行隐式拼接（fakeErrorVocab 的单行正则在这里抠不动，
 *  实测形态见 failure_kind.py:33-35），所以先把引号段全部拼回来再解交替。
 *  引号段逐对匹配（`"[^"]*"` 反复）而不是 `[^)]*`：pattern 值里自带右括号（收尾的 `$`
 *  前面那个），`[^)]*` 会把它剪断（本地实测红过）。
 *  抠不到必须 throw，不许退化成空集合（空集合与空集合相等＝恒绿的尺子比没有尺子更坏）。 */
function patternKeys(src: string, name: string): string[] {
  const m = src.match(new RegExp("\\b" + name + "\\s*=\\s*\\(\\s*((?:\\s*\"[^\"]*\")+)(?:\\s|\\n)*\\)"));
  if (!m) throw new Error("后端源码里找不到预期 pattern：" + name + "（改名/改形态了，测试要跟进）");
  const joined = [...m[1].matchAll(/"([^"]*)"/g)].map((x) => x[1]).join("");
  const alt = joined.match(/^\^\((.*)\)\$/);
  if (!alt) throw new Error(name + " 不是预期的 ^(a|b|c)$ 形态，抠法要跟进");
  return alt[1].split("|");
}

/** 抠 `NAME: tuple[str, ...] = (..)` 或 `NAME = (..)` 的引号项（保序）。 */
function tupleItems(src: string, name: string): string[] {
  const m = src.match(new RegExp("\\b" + name + "(?::\\s*tuple\\[[^\\]]*\\])?\\s*=\\s*\\(([^)]*)\\)"));
  if (!m) throw new Error("后端源码里找不到预期元组：" + name + "（改名/改形态了，测试要跟进）");
  return [...m[1].matchAll(/"([^"]*)"/g)].map((x) => x[1]);
}

/** 抠 `NAME: dict[str, str] = {...}` 成键→值映射（值里不含 `}`，`[^}]*` 收得拢；
 *  不用惰性 [\s\S]*?——fakeErrorVocab.test.ts:32 注释记录了它越界吃下一个块的教训）。 */
function dictPairs(src: string, name: string): Map<string, string> {
  const m = src.match(new RegExp(name + "\\s*:\\s*dict\\[str, str\\]\\s*=\\s*\\{([^}]*)\\}"));
  if (!m) throw new Error("后端源码里找不到预期文案表：" + name + "（改名/改形态了，测试要跟进）");
  return new Map([...m[1].matchAll(/"([^"]+)"\s*:\s*"([^"]*)"/g)].map((x) => [x[1], x[2]]));
}

/** 抠 `NAME = "值"` 或 `NAME = ("片段" "片段")`（引号段拼接），取整串。 */
function strValue(src: string, name: string): string {
  const m = src.match(new RegExp("\\b" + name + "\\s*=\\s*\\(?((?:\\s*\"[^\"]*\")+)\\s*\\)?"));
  if (!m) throw new Error("后端源码里找不到预期字符串常量：" + name + "（改名/改形态了，测试要跟进）");
  return [...m[1].matchAll(/"([^"]*)"/g)].map((x) => x[1]).join("");
}

/** 全量对表：返回不一致清单（空数组 = 两端逐字一致）。
 *  拆成「算清单」而不是「就地 expect」，阳性对照才能拿假源码喂同一把尺子。 */
function mismatches(kindSrc: string, servicesSrc: string): string[] {
  const out: string[] = [];
  const pattern = patternKeys(kindSrc, "FAILURE_KIND_PATTERN");
  const kinds = tupleItems(kindSrc, "FAILURE_KINDS");
  const labels = dictPairs(kindSrc, "FAILURE_KIND_LABELS");
  const suggestions = dictPairs(kindSrc, "FAILURE_KIND_SUGGESTIONS");
  const eq = (what: string, a: readonly string[], b: readonly string[]) => {
    if (a.join("\u0000") !== b.join("\u0000")) {
      out.push(what + "：前端 [" + a.join(", ") + "] ≠ 后端 [" + b.join(", ") + "]");
    }
  };
  const setEq = (what: string, a: readonly string[], b: readonly string[]) => {
    if ([...a].sort().join("\u0000") !== [...b].sort().join("\u0000")) {
      out.push(what + "：前端 [" + [...a].sort().join(", ") + "] ≠ 后端 [" + [...b].sort().join(", ") + "]");
    }
  };
  // 键序：前端投影 == 后端 pattern 键集 == 后端 FAILURE_KINDS 元组（连序一起钉——
  // 后端 docstring：枚举序 = 分布桶固定展示序，「前端不排序」的前提是两边序相同）。
  eq("FAILURE_KIND_ORDER vs 后端 pattern", FAILURE_KIND_ORDER, pattern);
  eq("FAILURE_KIND_ORDER vs 后端 FAILURE_KINDS", FAILURE_KIND_ORDER, kinds);
  // 后端内部自洽（它自己漂了，前端跟着哪边都是错，先让它红）：
  setEq("后端 pattern vs FAILURE_KINDS", pattern, kinds);
  setEq("后端 pattern vs FAILURE_KIND_LABELS 键", pattern, [...labels.keys()]);
  setEq("后端 pattern vs FAILURE_KIND_SUGGESTIONS 键", pattern, [...suggestions.keys()]);
  // 文案逐字：标签与建议对每一个键比全文，差一个标点都算漂（话术即口径）。
  for (const k of FAILURE_KIND_ORDER) {
    if (FAILURE_KIND_LABELS[k] !== labels.get(k)) {
      out.push("标签漂 [" + k + "]：前端「" + FAILURE_KIND_LABELS[k] + "」≠ 后端「" + labels.get(k) + "」");
    }
    if (FAILURE_KIND_SUGGESTIONS[k] !== suggestions.get(k)) {
      out.push("建议漂 [" + k + "]：前端「" + FAILURE_KIND_SUGGESTIONS[k] + "」≠ 后端「" + suggestions.get(k) + "」");
    }
  }
  // 未分类桶：NULL 不是词表键，但展示话术同样两端各抄一份，必须钉。
  eq("UNCLASSIFIED_KEY", [FAILURE_UNKNOWN_KEY], [strValue(kindSrc, "UNCLASSIFIED_KEY")]);
  eq("UNCLASSIFIED_LABEL", [FAILURE_UNKNOWN_LABEL], [strValue(kindSrc, "UNCLASSIFIED_LABEL")]);
  // 未分类桶的建议住在 failure_services.py（NULL 不进键表，话术住在读面端）。
  eq("_UNCLASSIFIED_SUGGESTION", [FAILURE_UNKNOWN_SUGGESTION], [strValue(servicesSrc, "_UNCLASSIFIED_SUGGESTION")]);
  // 「哪些状态会写归因值」的闸。
  eq("WRITTEN_STATUSES", WRITTEN_STATUSES, tupleItems(kindSrc, "WRITTEN_STATUSES"));
  return out;
}

/** 正对照的变异器：替换必须是**实际发生**的。锚点字符串不在源码里就 throw——
 *  否则 replace 空操作，假源码与真源码相同，「阳性」其实从未被注入，正对照自己变哑。 */
function mutated(src: string, from: string, to: string): string {
  if (!src.includes(from)) throw new Error("正对照锚点不在源码里，替换是空操作（这条正对照是假的）：" + from);
  const out = src.replace(from, to);
  if (out === src) throw new Error("替换未改变源码（这条正对照是假的）：" + from);
  return out;
}

const kindSrc = readOrThrow(BACKEND_FK);
const servicesSrc = readOrThrow(BACKEND_FS);

describe("失败类型词表前端投影与后端 failure_kind.py 同源", () => {
  it("真源码过闸：键序 / 键集 / 逐字文案 / 未分类桶 / 写值状态全部一致", () => {
    expect(mismatches(kindSrc, servicesSrc)).toEqual([]);
  });

  it("尺子自身：空源码一律 throw，不退化成空集合恒绿", () => {
    expect(() => patternKeys("", "FAILURE_KIND_PATTERN")).toThrow(/找不到预期 pattern/);
    expect(() => tupleItems("", "FAILURE_KINDS")).toThrow(/找不到预期元组/);
    expect(() => dictPairs("", "FAILURE_KIND_LABELS")).toThrow(/找不到预期文案表/);
    expect(() => strValue("", "UNCLASSIFIED_KEY")).toThrow(/找不到预期字符串常量/);
    // 形态漂（pattern 不再是 ^(a|b|c)$）也要 throw 而不是默默抠出个怪键集：
    expect(() => patternKeys('FAILURE_KIND_PATTERN = ("abc")', "FAILURE_KIND_PATTERN"))
      .toThrow(/不是预期的/);
  });

  // —— 阳性对照（本仓红线：门的「绿」在被假源码打红之前只是对尺子的假设）——
  it("正对照①：后端往 pattern 里加一个新键 → 对表红", () => {
    const fake = mutated(kindSrc, '"^(timeout|', '"^(timeout|quantum_leak|');
    const diff = mismatches(fake, servicesSrc);
    expect(diff.length).toBeGreaterThan(0);
    expect(diff.join("\n")).toContain("FAILURE_KIND_ORDER");
  });

  it("正对照②：后端从 FAILURE_KINDS 元组里删一个键 → 对表红", () => {
    const fake = mutated(kindSrc, '"timeout", "network_error"', '"network_error"');
    const diff = mismatches(fake, servicesSrc);
    expect(diff.length).toBeGreaterThan(0);
    expect(diff.join("\n")).toContain("FAILURE_KIND_ORDER");
  });

  it("正对照③：后端给标签表加一个 pattern 外的键 → 对表红", () => {
    const fake = mutated(kindSrc, '"timeout": "超时",', '"timeout": "超时",\n    "quantum_leak": "量子泄漏",');
    const diff = mismatches(fake, servicesSrc);
    expect(diff.length).toBeGreaterThan(0);
    expect(diff.join("\n")).toContain("FAILURE_KIND_LABELS");
  });

  it("正对照④：后端改一句标签文案（口径漂一个字） → 对表红", () => {
    const fake = mutated(kindSrc, '"timeout": "超时"', '"timeout": "超时了哦"');
    const diff = mismatches(fake, servicesSrc);
    expect(diff.length).toBeGreaterThan(0);
    expect(diff.join("\n")).toContain("标签漂 [timeout]");
  });

  it("正对照⑤：后端改未分类桶话术没同步前端 → 对表红", () => {
    const fake = mutated(kindSrc, '"未分类（存量未判定或信号不足）"', '"未分类（改了）"');
    expect(mismatches(fake, servicesSrc).join("\n")).toContain("UNCLASSIFIED_LABEL");
  });
});

describe("展示兜底纪律（宁可生码，不可撒谎）", () => {
  it("null/undefined（列值 NULL）→ 未分类展示名与未分类建议：NULL ≠ 无失败", () => {
    expect(failureKindLabel(null)).toBe(FAILURE_UNKNOWN_LABEL);
    expect(failureKindLabel(undefined)).toBe(FAILURE_UNKNOWN_LABEL);
    expect(failureKindSuggestion(null)).toBe(FAILURE_UNKNOWN_SUGGESTION);
    expect(failureKindSuggestion(undefined)).toBe(FAILURE_UNKNOWN_SUGGESTION);
  });

  it("词表内的键走文案；词表外的键渲染原文、建议整段给 null（不给没见过的类型编建议）", () => {
    expect(failureKindLabel("timeout")).toBe("超时");
    expect(failureKindLabel("quantum_leak"), "后端加了词表不认识的键要画原文，不回落友好标签")
      .toBe("quantum_leak");
    expect(failureKindSuggestion("quantum_leak")).toBeNull();
    // 正对照：「未分类」展示键不是词表键——label 对 unknown 渲染原文而不是未分类话术，
    // NULL 桶与「值为 unknown 的脏数据」是两回事，兜底不许把后者演成前者。
    expect(failureKindLabel(FAILURE_UNKNOWN_KEY)).toBe(FAILURE_UNKNOWN_KEY);
    // 正对照：兜底不是「返回空串」那种看起来也绿的写法（fakeErrorVocab 同款）。
    expect(failureKindLabel("")).toBe("");
  });
});
