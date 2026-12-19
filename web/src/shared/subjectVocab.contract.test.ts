// subject_type 三簇词表的「前端抄本 ↔ 后端权威」契约测试（D364）。
//
// 为什么必须从源码抠、而不是把后端词表再抄一遍进来当期望值：抄一遍就是第四份抄本，
// 后端加了值它不会红，只会让这条测试跟着变绿——这正是 §177.4 那类「同名不同轴」的温床。
// 读不到后端文件一律 throw（同 runVocab.test.ts:22 的口径）：跳过的契约测试等于没有契约。
//
// 三簇各自成腿，不并成一个全局 SUBJECT_TYPES（测绘见台账 §189.2）：
//   A 可排进计划   = testplan/schemas.py PLAN_LINK_SUBJECT_TYPES
//   R 资产反查轴   = scenario/graph.py      REF_KINDS
//   E 可被运行/统计 = execution/services.py  SUBJECT_TYPE_PATTERN
// 三簇成员互不相等，并集会造出「计划能收 perf_case 但计划状态机没人算它」这种谎。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { REF_KINDS } from "../scene/stepTypes";

const HERE = dirname(fileURLToPath(import.meta.url));
const BACKEND_PLAN_SCH = join(HERE, "../../../backend/app/modules/testplan/schemas.py");
const BACKEND_GRAPH = join(HERE, "../../../backend/app/modules/scenario/graph.py");
const BACKEND_EXEC_SVC = join(HERE, "../../../backend/app/modules/execution/services.py");
// 2026-12-03：LINK_TYPE_ORDER 随 planDetail 拆分迁到 planDetail/cells.tsx。
// 契约跟着常量走，不是跟着"页面文件"走——读旧路径会拿到空集合，那才是最坏的结果（恒绿）。
const PAGE_PLAN = join(HERE, "../pages/planDetail/cells.tsx");
const PAGE_WORKBENCH = join(HERE, "../pages/workbench.tsx");

function read(path: string, who: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    throw new Error("读不到" + who + "：" + path + "（词表契约测试不能跳过）");
  }
}

const planSch = read(BACKEND_PLAN_SCH, "后端 testplan/schemas.py");
const graph = read(BACKEND_GRAPH, "后端 scenario/graph.py");
const execSvc = read(BACKEND_EXEC_SVC, "后端 execution/services.py");
const planPage = read(PAGE_PLAN, "前端 pages/planDetail/cells.tsx");
const workbenchPage = read(PAGE_WORKBENCH, "前端 pages/workbench.tsx");
// D616：定时任务展示名词表 + 接口首页的四类子集（两处后端真源）。
const BACKEND_SCHED_SVC = join(HERE, "../../../backend/app/modules/schedule/service.py");
const BACKEND_API_HOME = join(HERE, "../../../backend/app/modules/api_test/home_services.py");
const FRONT_SCHED_SUBJECT = join(HERE, "scheduleSubject.ts");

/** 后端 `NAME = ("a", "b")` / `NAME = frozenset({"a", "b"})` / `NAME: Final = {...}` 都收。
 *  只认「一处顶层定义」的**第一个**括号内容：词表形状若被重写成推导式，这里拿不到字面量
 *  就 throw，绝不让它退化成空集合去和前端比（空集合是恒绿的最省事写法）。 */
function backendSet(src: string, name: string): string[] {
  const m = src.match(new RegExp(name + "\\s*(?::[^=\\n]+)?=\\s*(?:frozenset|set|tuple|list)?\\s*\\(?\\s*\\{?([^)\\n]*)\\}?\\s*\\)"));
  if (!m) throw new Error("后端源码里找不到字面量词表 " + name + "（形状变了，门要人工重写）");
  const vals = [...m[1].matchAll(/"([a-z_]+)"/g)].map((x) => x[1]);
  if (vals.length < 2) throw new Error("词表 " + name + " 只抠出 " + vals.length + " 个成员 ⇒ 尺子失效");
  return vals;
}

/** 后端 `NAME = "^(a|b|c)$"`（runVocab.test.ts:27 同款，那里已双向验证过，见其 :65 正对照）。 */
function backendPattern(src: string, name: string): string[] {
  const m = src.match(new RegExp(name + ' = "\\^\\(([^)]*)\\)\\$"'));
  if (!m) throw new Error("后端源码里找不到 pattern " + name + "（形状变了，门要人工重写）");
  return m[1].split("|");
}

/** 前端页面里的局部 `const NAME = ["a", "b"] as const`（没导出，只能读源码）。 */
function frontendList(src: string, name: string, where: string): string[] {
  const m = src.match(new RegExp("const\\s+" + name + "\\s*(?::[^=\\n]+)?=\\s*\\[([^\\]]*)\\]"));
  if (!m) throw new Error(where + " 里找不到字面量数组 " + name + "（形状变了，门要人工重写）");
  const vals = [...m[1].matchAll(/"([a-z_]+)"/g)].map((x) => x[1]);
  if (vals.length < 2) throw new Error(name + " 只抠出 " + vals.length + " 个成员 ⇒ 尺子失效");
  return vals;
}

const A_PLAN = backendSet(planSch, "PLAN_LINK_SUBJECT_TYPES");
const R_REF = backendSet(graph, "REF_KINDS");
const E_PATTERN = backendPattern(execSvc, "SUBJECT_TYPE_PATTERN");

// ── D616 定时任务展示名：键集与接口首页子集 ────────────────────────────────
// 这两条守的是「新增一类定时任务而页面忘了显示它」与「首页四类与后端谓词漂移」。
// 从后端源码抠、不抄期望值——理由同本文件表头。
describe("D616 定时任务展示名与接口首页子集", () => {
  const schedSvc = read(BACKEND_SCHED_SVC, "后端 schedule/service.py");
  const apiHome = read(BACKEND_API_HOME, "后端 api_test/home_services.py");
  const schedFront = read(FRONT_SCHED_SUBJECT, "前端 shared/scheduleSubject.ts");
  const AUTHORITATIVE = backendSet(schedSvc, "SUBJECT_TYPES");

  it("展示名键集 = 后端 SUBJECT_TYPES 全集（多一个=显示后端没有的东西）", () => {
    // 抠 SCHEDULE_SUBJECT_LABEL 的键：形如 `  scenario: "场景",`。
    const blk = schedFront.match(/SCHEDULE_SUBJECT_LABEL[^=]*=\s*\{([\s\S]*?)\n\};/);
    if (!blk) throw new Error("scheduleSubject.ts 里抠不到 SCHEDULE_SUBJECT_LABEL（形状变了，门要人工重写）");
    // 键值对一行可以写多个（`scenario: "场景", plan: "测试计划",`），所以不能锚行首。
    // 第一版用 /^\s+([a-z_]+):/gm 只抠到每行第一个 ⇒ 8 个键抠出 3 个，门照样红但红得
    // 看不出是尺子坏了。改成不锚行首、扫全块。
    const keys = [...blk[1].matchAll(/([a-z_]+)\s*:\s*"[^"]*"/g)].map((x) => x[1]);
    if (keys.length < 2) throw new Error("只抠出 " + keys.length + " 个键 ⇒ 尺子失效");
    expect([...keys].sort()).toEqual([...AUTHORITATIVE].sort());
    // 值不许为空串：空串会在页面上渲染成「空白的一行」，比原码更难报 bug。
    const vals = [...blk[1].matchAll(/[a-z_]+\s*:\s*"([^"]*)"/g)].map((x) => x[1]);
    expect(vals.length, "键数与值数不等 ⇒ 抠取形状不对").toBe(keys.length);
    expect(vals.every((v) => v.length > 0), "展示名有空串").toBe(true);
  });

  it("接口首页四类 = 后端 _SCENARIO_SUBJECTS（谓词漂移会让首页数字与列表对不上）", () => {
    const front = frontendList(schedFront, "API_HOME_SUBJECTS", "shared/scheduleSubject.ts");
    const back = backendSet(apiHome, "_SCENARIO_SUBJECTS");
    // 顺序不钉：首页只做 in_ 判定与计数，不排序，顺序不同不影响任何数字。
    expect([...front].sort()).toEqual([...back].sort());
    // 四类都必须真是合法主体类型——否则首页在数一个后端永远不会写的值，恒为 0 还看着像对的。
    for (const s of front) expect(AUTHORITATIVE, "首页子集里的 " + s + " 不是合法主体类型").toContain(s);
  });
});

describe("subject_type 三簇：前端抄本与后端权威集合相等（D364）", () => {
  it("A 簇｜计划详情的类型页签 = PLAN_LINK_SUBJECT_TYPES 全集（少一个=那类用例在页面上选不到）", () => {
    const order = frontendList(planPage, "LINK_TYPE_ORDER", "planDetail/cells.tsx");
    // 顺序也钉：这是「展示序」，后端加一类时前端要显式排位次，不能让新类型随机插在某处。
    expect([...order].sort()).toEqual([...A_PLAN].sort());
    expect(new Set(order).size, "页签重复会出现两个同名过滤项").toBe(order.length);
    // 这条是本符号在 web 侧唯一的门：`LINK_TYPE_ORDER` 在全部 `web/**/*.test.*` 里 0 命中
    // （2026-11-29 面扫实测），后端加一类而前端不排位次时，除本门外没有第二处会红。
    // 正对照：读的是后端源码，所以它必须能看见 functional_case 这种「后端后加」的成员。
    expect(A_PLAN).toContain("functional_case");
  });

  it("A 簇｜页签序与权威同长（加一类要同时改两处，否则新用例排不进计划页签）", () => {
    expect(frontendList(planPage, "LINK_TYPE_ORDER", "planDetail/cells.tsx").length).toBe(A_PLAN.length);
  });

  it("R 簇｜stepTypes.REF_KINDS = graph.REF_KINDS（抄本少一个=导入导出静默丢步骤）", () => {
    expect([...REF_KINDS].sort()).toEqual([...R_REF].sort());
    // scenario 刻意不在这条轴上（graph.py:37-39 的注释写了理由，:40 才是定义行）：
    // 它走场景↔场景反查。
    // 不钉这一句的话，「顺手把 scenario 加进 REF_KINDS」两端会同时跟着变，门永远绿。
    expect(R_REF).not.toContain("scenario");
    // as const 元组上 `toContain("scenario")` 会被 tsc 拦（"scenario" 不在字面量并集里），
    // 用 includes 断言布尔值：同样强，且不靠类型放宽。
    expect((REF_KINDS as readonly string[]).includes("scenario")).toBe(false);
  });

  it("E 簇｜工作台分节序 = SUBJECT_TYPE_PATTERN 全集（少一节=该类型的最近编辑根本不画）", () => {
    const order = frontendList(workbenchPage, "ASSET_TYPE_ORDER", "workbench.tsx");
    expect([...order].sort()).toEqual([...E_PATTERN].sort());
    // ASSET_TYPE_NAMES 与 ASSET_TYPE_ORDER 也得同域：workbench.tsx:121 拿 names[t] 映射，
    // 有 order 无 names 就画 undefined 进那句「未进本榜」的人话里。
    const block = workbenchPage.match(/const\s+ASSET_TYPE_NAMES\s*:\s*Record<[^>]+>\s*=\s*\{([\s\S]*?)\}/);
    if (!block) throw new Error("workbench.tsx 里找不到 ASSET_TYPE_NAMES（形状变了，门要人工重写）");
    const names = [...block[1].matchAll(/([a-z_]+): "/g)].map((x) => x[1]);
    expect(names.length, "ASSET_TYPE_NAMES 抠出的成员数应覆盖分节序").toBeGreaterThanOrEqual(order.length);
    for (const t of order) expect(names, "ASSET_TYPE_NAMES 缺 " + t).toContain(t);
  });

  it("尺子自身：抠不到必须 throw，不许退化成空集合（空集合与空集合相等＝恒绿）", () => {
    expect(() => backendSet(planSch, "NO_SUCH_VOCAB_XYZ")).toThrow();
    expect(() => backendPattern(execSvc, "NO_SUCH_PATTERN_XYZ")).toThrow();
    expect(() => frontendList(planPage, "NO_SUCH_LIST_XYZ", "planDetail.tsx")).toThrow();
    // 阳性对照：同一把尺子读已知存在的三把词表，成员数与台账 §189.2 的实测一致。
    // D340 起 A 簇（计划权威）是六类（加 perf_case 进计划读侧；§173.2 压测只写 perf_run）。
    // 2026-12-12：ui_scenario 进计划词表 → 七类。
    expect(A_PLAN.length).toBe(7);
    expect(R_REF.length).toBe(3);
    // W1（MeterSphere 复刻）：execution SUBJECT_TYPE_PATTERN 加 ui_scenario（UI 场景实体）= 6。
    expect(E_PATTERN.length).toBe(6);
    // 三簇互不相等＝不许并成一个权威的实证（若哪天真的相等，这条红，说明可以合并了）
    expect(new Set([...A_PLAN].filter((x) => E_PATTERN.includes(x))).size).toBeLessThan(A_PLAN.length);
    expect(new Set([...A_PLAN].filter((x) => R_REF.includes(x))).size).toBeLessThan(A_PLAN.length);
  });
});
