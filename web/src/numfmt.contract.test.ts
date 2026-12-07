// 保留期界值 ↔ 后端 schemas/services 常量 契约门（D420）。
//
// 为什么值得单独一条：页面手抄过一份「1..36500」（taskCenter.tsx:147 的消息文案 +
// 同处范围判断），后端把界值写在三处 Field(ge=1, le=36500) 与 services 的
// _RETENTION_DEFAULT_DAYS。两份手抄 = 后端一改界值，前端校验先放行/先误拦，
// 提示语还继续报旧数字——典型的「绿的，但是撒谎」。这里从后端**源码**当场抠常量对表，
// 模式照 shared/fakeErrorVocab.test.ts / subjectVocab.contract.test.ts：
// 读不到文件一律 throw（跳过的契约测试等于没有契约），抽不到预期形状也 throw。
//
// 统计口径（数什么）：**整份源文件**参与匹配，不剥注释——正则只认
// 「retention 系字段名 = Field(...)」这一行内形状，schemas.py 的 docstring 里
// 虽出现过 le=36500 字样（RetentionCleanupIn 的说明），但它不在 Field( 调用的形状里，
// 不会被误抽；不剥注释反而让「文档写 100 年、代码写 36500」这类自相矛盾由下面的
// 逐处一致性断言兜住（每一处 Field 都必须等于前端常量，docstring 不参与计数）。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  RETENTION_DEFAULT_DAYS, RETENTION_MAX_DAYS, RETENTION_MIN_DAYS, retentionRangeHint,
} from "./shared/numfmt";

const HERE = dirname(fileURLToPath(import.meta.url));
const BACKEND_SCHEMAS = join(HERE, "../../backend/app/modules/taskcenter/schemas.py");
const BACKEND_SERVICES = join(HERE, "../../backend/app/modules/taskcenter/services.py");
// 收口门用：页面本体（数字/单位/界值都不许再手抄回页面里）。
const PAGE_SRC = join(HERE, "../../web/src/pages/taskCenter.tsx");

function read(path: string, label: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    throw new Error("读不到后端 " + label + "：" + path + "（契约测试不能跳过）");
  }
}

const schemasSrc = read(BACKEND_SCHEMAS, "taskcenter/schemas.py");
const servicesSrc = read(BACKEND_SERVICES, "taskcenter/services.py");
/** 抠所有 retention 系字段（retention_days / confirm_retention_days）的 Field 界值。
 *  行内形状：`xxx_retention_days ... = Field(... ge=<n>, le=<m> ...)`，
 *  允许 ge/le 缺省（缺了下面按「少于预期处数」红，不静默）。 */
function retentionBounds(src: string): Array<{ ge: number; le: number; field: string }> {
  const out: Array<{ ge: number; le: number; field: string }> = [];
  const re = /(\w*retention_days)\s*:[^=\n]*=\s*Field\(([^)]*)\)/g;
  for (const m of src.matchAll(re)) {
    const ge = m[2].match(/ge=(\d+)/);
    const le = m[2].match(/le=(\d+)/);
    if (!ge || !le) {
      throw new Error("后端 retention 字段 " + m[1] + " 的 Field 缺 ge/le（界值漂移，测试要跟进）");
    }
    out.push({ ge: Number(ge[1]), le: Number(le[1]), field: m[1] });
  }
  if (out.length < 4) {
    throw new Error("后端只抠到 " + out.length + " 处 retention Field 界值（预期 ≥4："
      + "Preview/Cleanup 的 retention_days+confirm/CleanupIn/SetIn；改名或删了，尺子失效）");
  }
  return out;
}

/** 抠 services.py 的缺省回落值。 */
function defaultDays(src: string): number {
  const m = src.match(/_RETENTION_DEFAULT_DAYS\s*=\s*(\d+)/);
  if (!m) throw new Error("后端 services.py 里找不到 _RETENTION_DEFAULT_DAYS（改名了，测试要跟进）");
  return Number(m[1]);
}

// 抽取在模块顶层跑：抽不到就当场 throw（收集期即红），和读不到文件同一条规矩。
const bounds = retentionBounds(schemasSrc);

describe("保留期界值与后端常量同源", () => {
  it("后端每一处 retention Field 的 ge/le 都等于前端常量（一处漂移即红）", () => {
    // 漂移项单独成表：红的时候 diff 直接指出是哪个字段的哪个界值变了。
    const drifted = bounds
      .filter((b) => b.ge !== RETENTION_MIN_DAYS || b.le !== RETENTION_MAX_DAYS)
      .map((b) => b.field + " ge=" + b.ge + " le=" + b.le
        + "（前端常量 ge=" + RETENTION_MIN_DAYS + " le=" + RETENTION_MAX_DAYS + "，要跟进）");
    expect(drifted).toEqual([]);
    // 阳性对照的反面保险：bounds 若哪天被改成空数组，上面的 toEqual([]) 会假绿。
    expect(bounds.length).toBeGreaterThanOrEqual(4);
  });

  it("缺省 90 天与 services._RETENTION_DEFAULT_DAYS 同源", () => {
    expect(defaultDays(servicesSrc)).toBe(RETENTION_DEFAULT_DAYS);
  });

  it("页面提示语整句由常量生成：taskCenter.tsx 里不再出现手抄的界值与校验式", () => {
    const page = read(PAGE_SRC, "（前端）pages/taskCenter.tsx");
    expect(page).not.toMatch(/36500/);      // 界值只住 numfmt，页面 import 常量
    expect(page).not.toMatch(/toFixed/);    // 单位/精度收口 numfmt，不再页面拼
    expect(page).not.toMatch(/\?\?\s*0\}/); // 概览读数不再 ?? 0（缺数据演假 0）
  });
});

// ── 尺子自身（阳性对照）──────────────────────────────────────────────────────
// 上面全绿有两种可能：常量真的同源 / 抽取器根本没抽到东西。下面往**内存副本**里
// 植入不一致，证明同一把尺子真的会红——不改动磁盘上的后端文件。
describe("尺子自身：植入不一致必须能红（阳性对照）", () => {
  it("植入 le=9999 → 抽取器如实报出 9999，与前端常量比对必失败", () => {
    const mutated = schemasSrc.replace(
      "retention_days: int = Field(ge=1, le=36500)",
      "retention_days: int = Field(ge=1, le=9999)",
    );
    expect(mutated).not.toBe(schemasSrc); // 植入动作本身生效了（后端形状变了要先知道）
    const found = retentionBounds(mutated).find((b) => b.le === 9999);
    expect(found, "植入的 le=9999 没被抽到 = 尺子失效").toBeTruthy();
    // 断言方向与前面对表完全同构：这一步是「会红」的证明，不是可跳过的装饰。
    expect(found!.le).not.toBe(RETENTION_MAX_DAYS);
    expect(bounds.some((b) => b.le === 9999), "真源码里不该有 9999").toBe(false);
  });

  it("植入 ge=0 → 抽出来与 RETENTION_MIN_DAYS 相异（下界同样有人盯）", () => {
    const mutated = schemasSrc.replace(
      "retention_days: int = Field(ge=1, le=36500)",
      "retention_days: int = Field(ge=0, le=36500)",
    );
    const found = retentionBounds(mutated).find((b) => b.ge === 0);
    expect(found).toBeTruthy();
    expect(found!.ge).not.toBe(RETENTION_MIN_DAYS);
  });

  it("植入缺省 = 7 → defaultDays 报 7，对表必失败", () => {
    const mutated = servicesSrc.replace("_RETENTION_DEFAULT_DAYS = 90", "_RETENTION_DEFAULT_DAYS = 7");
    expect(mutated).not.toBe(servicesSrc);
    expect(defaultDays(mutated)).toBe(7);
    expect(defaultDays(mutated)).not.toBe(RETENTION_DEFAULT_DAYS);
  });

  it("抽不到形状 → throw 而不是返回空集（空集会让上面全绿）", () => {
    expect(() => retentionBounds("# 这里没有任何 retention Field")).toThrow();
    expect(() => defaultDays("# 这里没有任何缺省常量")).toThrow();
  });

  it("前端提示语与常量互证：改提示语模板不改成数字来源也照样绿（数字来自常量）", () => {
    // 阳性对照的反面用法：hint 里的数字永远跟常量走，这里把两端同时钉死。
    expect(retentionRangeHint()).toBe(
      "保留期须为 " + RETENTION_MIN_DAYS + ".." + RETENTION_MAX_DAYS + " 天",
    );
  });
});
