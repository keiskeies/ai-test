// `ui/reportColumns.tsx` 的判据（F-7）。
//
// 为什么是 `.test.ts` 而不是 `.test.tsx`：`vitest.config.ts:18` 的 `environmentMatchGlobs`
// 只让 `*.test.tsx` 走 jsdom，`.ts` 跑 node 环境。列定义是**数据**，本文件一条都不需要排版：
// 每个单元格的产物用 React 元素树本身来读（见下面的 `cellText` / `testIdOf`），不渲染成 HTML。
// 这比 jsdom 快一个量级，而且绕开了 antd 在 jsdom 里要 matchMedia/ResizeObserver 桩的那套
// （`pages/performanceCases.test.tsx:8-17` 抄的就是那套桩，本文件不需要它）。
//
// 为什么不用 `renderToStaticMarkup` 再剥标签：剥标签会把 class 与 style 文本混进结果，
// 「屏上零 — 字符」这类断言就会因为 `ant-tag-hidden` 之类的字符串而失真。读 props.children
// 拿到的就是那一格里真正给人看的字。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createElement } from "react";
import { Tag, Typography } from "antd";
import type { ColumnType } from "antd/es/table";
import { describe, expect, it } from "vitest";
import StatusDot from "./StatusDot";
import { NO_DATA } from "../shared/numfmt";
import { TRIGGERS } from "../shared/runVocab";
import { reportColumns, reportColumnKeys } from "./reportColumns";
import type { ReportColumnKey, ReportColumnKind, ReportColumnRow } from "./reportColumns";

const HERE = dirname(fileURLToPath(import.meta.url));
const MODULE_PATH = join(HERE, "reportColumns.tsx");
/** 被测模块的源码文本：几条「源码形状」判据读它（口径同本仓那些 contract 门读源码）。 */
const MODULE_SRC = readFileSync(MODULE_PATH, "utf8");

/**
 * 只留代码、剥掉注释的那份源码 —— 所有「这个字面量不许出现在代码里」的判据读它。
 *
 * 为什么读源码文本而不是只读渲染结果：像「模板不许 import 某一站的私有词表」「不许自己
 * 铺 <Button>」这类判据说的是**实现方式**，渲染一次看不出来（页面喂什么 render 都照样绿）。
 *
 * 为什么这里要剥注释、而 `scrollX.contract.test.ts:92-99` 刻意不剥 `//`：本模块的注释是
 * 中文说明文，里面 U+2014 当破折号用、`<Space>` 与 `plan-report-` 作为**被引用的**反例出现，
 * 判「界面上有没有」时把注释算进来就是假红（同 `emoji.redline.test.ts:44-49` 剥注释的理由：
 * 「注释里的符号不算界面上有」）。scrollX 那条剥 `//` 会有假阴性（`"https://…"` 后面的真违规
 * 被一起削掉），本模块没有那种形状（全文没有同一行「字符串里有 // 且其后还有代码」的写法，
 * 下面 `NO_DOUBLE_SLASH_AFTER_STRING` 那条把前提钉住 —— 哪天写出来了，这条判据要重新想）。
 * 剥法照 `emoji.redline.test.ts:46-49`：`//` 只在行首或前面是空白时算注释。
 */
const CODE_SRC = MODULE_SRC
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .split("\n")
  .map((l) => l.replace(/(^|\s)\/\/.*$/, ""))
  .join("\n");

/** 四站共用的最小行：只有模板认的槽，其余字段各站自带。 */
const ROW: ReportColumnRow = {
  id: "r1",
  name: "登录场景",
  status: "passed",
  trigger: "manual",
  elapsedMs: 1500,
  createdAt: null,
  passRate: 0.625,
  reportType: "场景测试报告",
  caseCount: 3,
};

/** 词表只给一个值：其余 status 走「查不到→原码」那条路，正是各站词表不齐时的真实形状。 */
const STATUS_META = { passed: { label: "通过", color: "green" } };

type Col = ColumnType<ReportColumnRow>;

const colsOf = (kind: ReportColumnKind, extra: { renderActions?: () => null } = {}): Col[] =>
  reportColumns<ReportColumnRow>(kind, { statusMeta: STATUS_META, ...extra }) as Col[];

const colBy = (cols: Col[], key: string): Col => {
  const c = cols.find((x) => x.key === key);
  if (!c) throw new Error("列不存在：" + key);
  return c;
};

/** 列的 render 产物（列必须有 render——没有 render 的列在这些判据里就是缺实现）。 */
const rendered = (cols: Col[], key: string, row: ReportColumnRow = ROW): unknown => {
  const r = colBy(cols, key).render;
  if (typeof r !== "function") throw new Error("列 " + key + " 没有 render 函数");
  // antd 的 render 签名是 (value, record, index)；本模板不读 value（槽名各站不同），
  // 传 undefined 正好钉住这件事：读了 value 的实现在这里就会崩。
  return (r as (v: unknown, row: ReportColumnRow, i: number) => unknown)(undefined, row, 0);
};

/** 递归收出元素树里的全部文本节点 = 这一格给人看的字。 */
function cellText(node: unknown): string {
  if (node == null || node === false || node === true) return "";
  if (typeof node === "string") return node;
  if (typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(cellText).join("");
  const props = (node as { props?: { children?: unknown } }).props;
  return cellText(props?.children);
}

const elType = (node: unknown): unknown => (node as { type?: unknown }).type;

/**
 * 这一格的锚点。两种写法都要认：`<span data-testid=…>` 直接带属性，而 `StatusDot` 的入参名是
 * `testId`（它自己在 `ui/StatusDot.tsx:33` 写成 `data-testid={testId}`）—— 元素树停在组件这一层，
 * 看到的就是 `testId`。只认一种会让 status 那格看起来「没有锚点」，那是尺子的错不是实现的错。
 */
const testIdOf = (node: unknown): unknown => {
  const p = (node as { props?: Record<string, unknown> }).props;
  return p?.["data-testid"] ?? p?.testId;
};

const KEYS = (cols: Col[]): string[] => cols.map((c) => String(c.key));

describe("列 key 序列（判据 1）：同一含义的列在四站相对次序一致，不存在的轴整列不出现", () => {
  // 逐站写死数组而不是「过滤 ORDER」：这张表就是验收口径本身，抄一遍才是钉。
  // 少了/多了一列、换了次序，这里先红，不用等契约门跑全量。
  it("报告中心：全轴八列（首屏 ≤8 的上限就在这条上）", () => {
    expect(KEYS(colsOf("center", { renderActions: () => null })))
      .toEqual(["name", "reportType", "trigger", "status", "pass", "elapsed", "time", "ops"]);
  });

  it("UI 报告：后端不发 report_type → 类型列整列不出现（不是出现但全画哨兵）", () => {
    expect(KEYS(colsOf("ui", { renderActions: () => null })))
      .toEqual(["name", "trigger", "status", "pass", "elapsed", "time", "ops"]);
  });

  it("性能报告：无 trigger、无通过率概念，其余同形", () => {
    expect(KEYS(colsOf("performance", { renderActions: () => null })))
      .toEqual(["name", "status", "elapsed", "time", "ops"]);
  });

  it("计划报告：无 trigger、后端没有耗时项", () => {
    expect(KEYS(colsOf("plan", { renderActions: () => null })))
      .toEqual(["name", "status", "pass", "time", "ops"]);
  });

  it("不给 renderActions 就不出 ops 列（空操作列是一条零信息的白柱）", () => {
    expect(KEYS(colsOf("center"))).not.toContain("ops");
  });

  it("reportColumnKeys 给的是不含 ops 的全列 key（列设置面板的名单里没有操作列）", () => {
    // 与 pages/reports.tsx:209-219 的 REPORT_COL_CHOICES 同一形状：那里也没有 ops。
    expect(reportColumnKeys("center")).toEqual(["name", "reportType", "trigger", "status", "pass", "elapsed", "time"]);
    expect(reportColumnKeys("performance")).toEqual(["name", "status", "elapsed", "time"]);
  });
});

describe("不存在的轴（判据 2）", () => {
  it("performance / plan 两站没有 trigger 列", () => {
    for (const kind of ["performance", "plan"] as const) {
      const keys = KEYS(colsOf(kind, { renderActions: () => null }));
      expect(keys, kind + " 冒出了触发方式列").not.toContain("trigger");
    }
    // 正对照：闸确实在裁列，而不是四站都没有。
    expect(KEYS(colsOf("center"))).toContain("trigger");
  });

  it("performance 没有通过率列（那一页只有 error_rate，是另一把尺）", () => {
    expect(KEYS(colsOf("performance"))).not.toContain("pass");
    expect(colBy(colsOf("center"), "pass").title).toBe("通过率");
  });

  it("plan 没有耗时列（后端没有这一项，画出来是一列恒哨兵）", () => {
    expect(KEYS(colsOf("plan"))).not.toContain("elapsed");
    expect(KEYS(colsOf("performance"))).toContain("elapsed");
  });

  it("时间列标题说的是这一格真装着的数：center/ui 喂 started_at，performance/plan 喂 created_at", () => {
    // 列表响应里 center/ui 只有 started_at（execution/report_services.py:114、
    // ui_test/report_schemas.py:55），给它贴「创建时间」就是主动说错。
    expect(colBy(colsOf("center"), "time").title).toBe("开始时间");
    expect(colBy(colsOf("ui"), "time").title).toBe("开始时间");
    expect(colBy(colsOf("performance"), "time").title).toBe("创建时间");
    expect(colBy(colsOf("plan"), "time").title).toBe("创建时间");
  });
});

describe("耗时三态（判据 3）：没取到 / 真 0 / 正数，三态不混", () => {
  const cells = (elapsedMs: number | null) => cellText(rendered(colsOf("center"), "elapsed", { ...ROW, elapsedMs }));

  it("elapsedMs: null → 哨兵 NO_DATA", () => {
    expect(cells(null)).toBe(NO_DATA);
  });

  it("elapsedMs: 0 → \"0 ms\"（真 0 显示 0，不画哨兵）", () => {
    expect(cells(0)).toBe("0 ms");
  });

  it("正数走 shared/numfmt 的分段（1500 → 1.5 s），不在模板里手拼单位", () => {
    expect(cells(1500)).toBe("1.5 s");
    expect(cells(60_000)).toBe("1.0 min"); // 60_000：numfmt.ts:53 的分段下界
  });

  it("哨兵是 numfmt 的半角 NO_DATA，模板里不许出现全角破折号", () => {
    expect(NO_DATA).toBe("-");
    expect(cells(null)).toBe("-");
    // 源码级再钉一遍（裁定 3）：模板不许出现字面量 "—" / "0s" / "0 秒"。
    expect(CODE_SRC).not.toContain("—"); // U+2014 全角破折号
    expect(CODE_SRC).not.toMatch(/"0s"|'0s'|"0 秒"/);
    expect(MODULE_SRC).toContain("from \"../shared/numfmt\"");
    // 剥注释的前提（见上面注释）：这个模块的代码里根本不出现 //（没有 URL、没有带 // 的正则字面量）。
    // 前提钉住：哪天写出了，剥法会削掉同一行后面的真代码，这批判据要重新想。
    expect(CODE_SRC, "剥注释的前提变了：代码里出现了 //").not.toContain("//");
  });
});

describe("通过率（判据 4）：吃后端 0..1 原值，换算只走 shared/passRate 那一份", () => {
  const cell = (passRate: number | null) => cellText(rendered(colsOf("center"), "pass", { ...ROW, passRate }));

  it("passRate: null → NO_DATA（没结论 ≠ 0%）", () => {
    expect(cell(null)).toBe(NO_DATA);
  });

  it("passRate: 0.625（后端原值）→ \"63%\"，不是 0.625%", () => {
    // 后端两个读面发的都是 0..1 的裸分数（execution/report_services.py:205-209、
    // testplan/services.py:2437），所以这一格的入参就是原值。旧判据钉的是「62.5 → 62.5%」，
    // 那要求调用方先换算 —— 而两个调用面都没换算，直接塞原值会画「0.625%」且模板无声。
    expect(cell(0.625)).toBe("63%");
  });

  it("四舍五入而非截断：0.666 → 67%（口径钉在 shared/passRate.ts:16，这里只验模板接的是它）", () => {
    expect(cell(0.666)).toBe("67%");
  });

  it("整端点：1 → 100%、0 → 0%（0% 是结论，与「-」不是一回事）", () => {
    expect(cell(1)).toBe("100%");
    expect(cell(0)).toBe("0%");
  });

  it("模板自己不做第二份乘法：换算必须是 ratePct（两份算式=6b V1 变异的形状）", () => {
    expect(CODE_SRC).toMatch(/ratePct\(row\.passRate\)/);
    expect(CODE_SRC).not.toMatch(/passRate\s*\*\s*100/);
  });

  it("列头只有「通过率」三个字，不含任何分母口径句（口径由页面写，模板不许统一）", () => {
    const title = colBy(colsOf("center"), "pass").title;
    expect(title).toBe("通过率");
    expect(String(title)).not.toMatch(/分母|跳步|total|skip/);
  });
});

describe("触发方式（判据 5）：徽标查 TRIGGERS 全表，查不到原样输出", () => {
  const triggerCell = (trigger: string | null) => rendered(colsOf("center"), "trigger", { ...ROW, trigger });

  it("webhook 照样渲染（reserved 只裁筛选项，库里存了就得照实画）", () => {
    expect(TRIGGERS.webhook.reserved, "webhook 的 reserved 被摘了——本条判据的前提没了").toBe(true);
    const node = triggerCell("webhook");
    expect(elType(node)).toBe(Tag);
    expect(cellText(node)).toBe(TRIGGERS.webhook.icon + " " + TRIGGERS.webhook.label);
    expect(testIdOf(node)).toBe("report-col-trigger");
  });

  it("词表外的码位：渲染原码 + 陌生标记 icon，不编友好标签", () => {
    const node = triggerCell("brand_new_code");
    expect(cellText(node)).toBe("? brand_new_code");
  });

  it("四个已钉码位的文案与 runs/reports 测试逐字一致（改拼法就红这里）", () => {
    // 期望值从 TRIGGERS 现取，而不是手抄一份中文：模板与词表同源这件事才是判据。
    const icons = ["debug", "manual", "schedule", "agent"].map(
      (t) => cellText(triggerCell(t)),
    );
    expect(icons).toEqual(["debug", "manual", "schedule", "agent"].map((t) => TRIGGERS[t].icon + " " + TRIGGERS[t].label));
  });

  it("这一格确实是徽标（Tag），不是裸文本", () => {
    expect(elType(triggerCell("manual"))).toBe(Tag);
  });

  it("单条 trigger 为 null（后端发了空值）→ 哨兵，不画空徽标", () => {
    expect(cellText(triggerCell(null))).toBe(NO_DATA);
  });

  it("trigger 是空串也只画哨兵：空串徽标会渲染成一枚「? 」（问号加空标签）的假徽标", () => {
    expect(cellText(triggerCell(""))).toBe(NO_DATA);
  });
});

describe("报告类型 = 短词 + 条数（判据 6）", () => {
  const typeCell = (row: Partial<ReportColumnRow>) =>
    rendered(colsOf("center"), "reportType", { ...ROW, ...row });

  it("caseCount 有值 → 「场景 3」", () => {
    expect(cellText(typeCell({ reportType: "场景测试报告", caseCount: 3 }))).toBe("场景 3");
  });

  it("caseCount 为 null → 整格只有短词，屏上零哨兵字符（「场景 —」是假读数）", () => {
    const text = cellText(typeCell({ reportType: "场景测试报告", caseCount: null }));
    expect(text).toBe("场景");
    expect(text).not.toContain(NO_DATA);
  });

  it("caseCount 为 0 → 画「场景 0」，0 是真读数不是缺失", () => {
    // numfmt.ts:8-10 的 §7.3：0 显示 0。写成 `caseCount || null` 就把这条演成缺失。
    expect(cellText(typeCell({ reportType: "场景测试报告", caseCount: 0 }))).toBe("场景 0");
  });

  it("reportType 为 null（后端发空串/缺字段）→ 整格哨兵，不画「undefined」", () => {
    expect(cellText(typeCell({ reportType: null }))).toBe(NO_DATA);
    expect(cellText(typeCell({ reportType: undefined }))).toBe(NO_DATA);
  });

  it("reportType 是空串 → 哨兵（后端 `report_type: str = \"\"` 的默认值就是这个形状）", () => {
    expect(cellText(typeCell({ reportType: "" }))).toBe(NO_DATA);
  });

  it("值缺失时锚点照样在（逐列数格子的判据不能因为某格没值就定位不到）", () => {
    expect(testIdOf(typeCell({ reportType: null }))).toBe("report-col-reportType");
    expect(testIdOf(typeCell({ reportType: "场景测试报告", caseCount: null }))).toBe("report-col-reportType");
  });

  it("词表外的全名原样显示，不编短词", () => {
    expect(cellText(typeCell({ reportType: "未来测试报告", caseCount: null }))).toBe("未来测试报告");
  });

  it("UI / 性能 / 计划三站压根没有类型列（判据 6 的前半句）", () => {
    for (const kind of ["ui", "performance", "plan"] as const) {
      expect(KEYS(colsOf(kind)), kind + " 冒出了报告类型列").not.toContain("reportType");
    }
    expect(KEYS(colsOf("center"))).toContain("reportType");
  });
});

describe("状态列：词表由调用方给，模板不硬编码", () => {
  it("查得到的走词表中文，查不到的原样输出原码", () => {
    expect(elType(rendered(colsOf("center"), "status"))).toBe(StatusDot);
    expect(cellText(rendered(colsOf("center"), "status"))).toBe("通过");
    expect(cellText(rendered(colsOf("center"), "status", { ...ROW, status: "queued_x" }))).toBe("queued_x");
  });

  it("模板源码里没有任何 status→中文 的映射（四站词表各异，硬编码会让一种形状变成隐式前提）", () => {
    expect(CODE_SRC).not.toMatch(/"passed":|'passed':|排队中|断言失败|已归档/);
    // 也不许 import 某一站的私有词表：statusMeta 是唯一入口。
    expect(CODE_SRC).not.toContain("api/performance");
    expect(CODE_SRC).not.toContain("PLAN_DISPLAY");
  });

  it("词表外的那一格色调走 muted（不是绿也不是红：不认识的东西不许表态）", () => {
    const node = rendered(colsOf("center"), "status", { ...ROW, status: "queued_x" });
    expect((node as { props: { tone: string } }).props.tone).toBe("muted");
  });
});

describe("操作列（判据 7）：把契约门里的规则在单测里也钉一遍", () => {
  const withOps = colsOf("center", { renderActions: () => null });

  it("key:\"ops\" 存在且 width ≤ 120（product.contract.test.ts:158-172 同一判据）", () => {
    const ops = colBy(withOps, "ops");
    expect(typeof ops.width).toBe("number");
    expect(Number(ops.width)).toBeLessThanOrEqual(120);
    // 96 的出处：四站现状全是 96（reports.tsx:410 / uiReports.tsx:307 /
    // performanceReports.tsx:237 / planDetail/reportsTab.tsx:155）。
    expect(ops.width).toBe(96);
  });

  it("动作列里不出现 <Space> + ≥2 个 <Button>（product.contract.test.ts:178-198 反模式）", () => {
    // 模板把 render 整个交回调用方，所以这条在**模板源码**上判：模板不许 import 操作件、
    // 不许自己铺按钮。
    expect(CODE_SRC).not.toMatch(/<Space/);
    expect(CODE_SRC).not.toMatch(/<Button/);
    expect(CODE_SRC).not.toContain("ui/RowActions");
  });

  it("ops 钉在右侧（fixed: right），与四站现状一致", () => {
    expect(colBy(withOps, "ops").fixed).toBe("right");
  });

  it("renderActions 的产物落在带 testid 的容器里，页面给的 render 收到整行", () => {
    let seen: ReportColumnRow | null = null;
    const cols = reportColumns<ReportColumnRow>("center", {
      statusMeta: STATUS_META,
      renderActions: (row) => { seen = row; return null; },
    }) as Col[];
    const node = rendered(cols, "ops");
    expect(testIdOf(node)).toBe("report-col-ops");
    expect(seen).toEqual(ROW);
  });
});

describe("testid：前缀 + 列 key（裁定 7）", () => {
  it("缺省前缀产出 report-col-*，每列都有锚点", () => {
    const cols = colsOf("center", { renderActions: () => null });
    for (const key of ["name", "reportType", "trigger", "status", "pass", "elapsed", "time", "ops"]) {
      expect(testIdOf(rendered(cols, key)), key + " 这一格没有锚点").toBe("report-col-" + key);
    }
  });

  it("传 testId 则整站换前缀（模板不写死任何一站自己的身份证）", () => {
    const cols = reportColumns<ReportColumnRow>("plan", {
      statusMeta: STATUS_META,
      testId: "plan-report",
      renderActions: () => null,
    }) as Col[];
    expect(testIdOf(rendered(cols, "name"))).toBe("plan-report-name");
    expect(testIdOf(rendered(cols, "ops"))).toBe("plan-report-ops");
  });

  it("模板源码里不含任何一站的既有前缀（写死就会让四站共用一张身份证）", () => {
    expect(CODE_SRC).not.toMatch(/"reports-row|ui-report-|perf-report-|plan-report-/);
  });
});

describe("名称列与表宽形状", () => {
  it("名称列不写 width（整表唯一的柔性列，宽度下限由调用方在 columnsScrollX 里给）", () => {
    expect(colBy(colsOf("center"), "name").width).toBeUndefined();
  });

  it("模板不导出 scroll 值、也不写死 scroll.x（scrollX.contract.test.ts:58-77）", () => {
    expect(CODE_SRC).not.toMatch(/scroll=\{\{\s*x:/);
    expect(CODE_SRC).not.toMatch(/export const .*(WIDTH|SCROLL)/);
  });

  it("数值列右对齐、文本列不右对齐（小数点不逐行漂移）", () => {
    const cols = colsOf("center");
    expect(colBy(cols, "pass").align).toBe("right");
    expect(colBy(cols, "elapsed").align).toBe("right");
    expect(colBy(cols, "name").align).toBeUndefined();
    expect(colBy(cols, "time").align).toBeUndefined();
  });

  it("数字格外层走 tp-num 等宽类，而不是内联 fontSize（ui/visual.contract.test.ts:45-49 那条 ui 层硬门）", () => {
    expect(CODE_SRC).not.toMatch(/fontSize:\s*\d|borderRadius:\s*\d/);
    expect(elType(rendered(colsOf("center"), "pass"))).toBe(Typography.Text);
  });

  it("模板不渲染空态（全站禁 antd <Empty>，且 emptyStateActions 的空态棘轮是双向的）", () => {
    expect(CODE_SRC).not.toMatch(/<Empty[\s>]/);
    expect(CODE_SRC).not.toContain("ui/EmptyState");
  });
});

describe("时间列", () => {
  const timeCell = (createdAt: string | null) =>
    cellText(rendered(colsOf("center"), "time", { ...ROW, createdAt }));

  it("拿不到时间 → 哨兵，不画一个假时刻（shared/timefmt.ts:45 的口径）", () => {
    expect(timeCell(null)).toBe(NO_DATA);
    expect(timeCell("")).toBe(NO_DATA);
    expect(timeCell("not-a-date")).toBe(NO_DATA);
  });

  it("后端两种时间形状都要吃：裸串与带 +00:00 偏移串显示同一个时刻", () => {
    // shared/timefmt.ts:9-28 记的实际事故：同一行里两种形状并存（列上挂不挂 UtcDateTime）。
    // 手写 fixture 只喂一种会把这条遮住，所以两种都钉。
    expect(timeCell("2026-11-15T03:24:05")).toBe(timeCell("2026-11-15T03:24:05+00:00"));
    expect(timeCell("2026-11-15T03:24:05+00:00")).toBe("2026-11-15 11:24:05");
  });
});

// ── 接线波补的两个可选槽（`renderPass` / `rowTestId`）───────────────────────────
// 这两个槽都是「不补就接不进来」：`rowTestId` 缺位时计划站那三个逐行 id 的锚点
// （`plan-report-row-{id}` / `plan-report-status-{id}` / `plan-report-pass-{id}`，
// `planDetail.test.tsx:522`/`:951`/`:945` 逐字钉着）只能靠模板写死那一站的身份证来实现，
// 而上面那条「模板源码里不含任何一站的既有前缀」明令禁止；`renderPass` 缺位时接线会把
// 已上线的通过率环（`pages/reports.tsx` 的 `PassRing`）换成纯文本 —— 那是视觉回退。
// 于是这一组判据的职责就是把「可选」两字钉实：**给了才生效，没给必须与改造前逐字一致**。
describe("renderPass：通过率那一格可以整格交回页面", () => {
  /** 页面产物的替身：一个自带锚点的元素，形状照 PassRing 那个外层 span（它自带 report-pass-rate）。 */
  const pageNode = createElement("span", { "data-testid": "page-pass" }, "60%");
  const withPass = () =>
    reportColumns<ReportColumnRow>("center", {
      statusMeta: STATUS_META,
      renderPass: (r) => createElement("span", { "data-testid": "page-pass-" + r.id }, "63%"),
    }) as Col[];

  it("给了 renderPass → 那一格就是页面产物本身（模板不包壳，否则同一格两个 data-testid）", () => {
    const cols = reportColumns<ReportColumnRow>("center", {
      statusMeta: STATUS_META,
      renderPass: () => pageNode,
    }) as Col[];
    // 断言**引用相等**而不是 cellText 相同：模板只要在外面再套一层 <span>（哪怕照抄锚点），
    // 这一格在 DOM 里就有两个同名 testid，RTL 的 getByTestId 当场抛错 —— 尺子在源码层就拦住。
    expect(rendered(cols, "pass")).toBe(pageNode);
  });

  it("给了 renderPass → 列的 title/width/align 仍由模板给（统一的是这三样，不是读数外壳）", () => {
    const pass = colBy(withPass(), "pass");
    expect(pass.title).toBe("通过率");
    expect(pass.width).toBe(92);
    expect(pass.align).toBe("right");
  });

  it("给了 renderPass → 整行喂给页面，页面能按行出锚点（计划站 plan-report-pass-{id} 的形状）", () => {
    expect(testIdOf(rendered(withPass(), "pass"))).toBe("page-pass-r1");
  });

  it("没给 renderPass → 仍是 ratePct 文本 + 模板锚点（默认分支不许被接线需求顺手删掉）", () => {
    // 上面「通过率（判据 4）」那组钉的是不传任何新槽时的形状；这条钉的是**接线之后**默认分支
    // 还在：变异 = 把 `opts.renderPass ?? 默认` 写成只有 renderPass、或把默认分支换成 `—`。
    const cols = colsOf("center");
    expect(cellText(rendered(cols, "pass"))).toBe("63%");
    expect(testIdOf(rendered(cols, "pass"))).toBe("report-col-pass");
  });

  it("renderPass 只管通过率列：其余各列不受它存在与否的影响", () => {
    const a = colsOf("center", { renderActions: () => null });
    const b = reportColumns<ReportColumnRow>("center", {
      statusMeta: STATUS_META,
      renderPass: () => pageNode,
      renderActions: () => null,
    }) as Col[];
    for (const key of ["name", "reportType", "trigger", "status", "elapsed", "time", "ops"]) {
      expect(testIdOf(rendered(b, key)), key + " 的锚点被 renderPass 带走了").toBe(testIdOf(rendered(a, key)));
    }
  });
});

describe("rowTestId：逐行锚点（计划站的身份证只能由调用方产出）", () => {
  /** 计划站现状的锚点函数（逐字照 `planDetail/reportsTab.tsx` 改造前的三个 testid 拼法）。 */
  const byRow = (key: ReportColumnKey, row: ReportColumnRow): string =>
    key === "name" ? "x-row-" + row.id : "x-" + key + "-" + row.id;

  const withRowId = () => reportColumns<ReportColumnRow>("center", {
    statusMeta: STATUS_META,
    rowTestId: byRow,
    renderActions: () => null,
    // 通过率那格交回页面：真实接线就是这个形状（环自带锚点），
    // 于是这一圈「每列都有锚点」覆盖了 renderPass 分支。
    renderPass: (r) => createElement("span", { "data-testid": byRow("pass", r) }, "63%"),
  }) as Col[];

  it("给了 rowTestId → 每一格（含 ops）都有锚点，且全部由它产出", () => {
    const cols = withRowId();
    for (const key of ["name", "reportType", "trigger", "status", "pass", "elapsed", "time", "ops"]) {
      const id = testIdOf(rendered(cols, key)) as string | undefined;
      expect(id, key + " 这一格没有锚点").toBeTruthy();
      expect(id, key + " 的锚点没走 rowTestId").toBe(byRow(key as ReportColumnKey, ROW));
    }
  });

  it("给了 rowTestId → 模板缺省前缀一个都不剩（漏一列就是那一列再也定位不到）", () => {
    const cols = withRowId();
    for (const key of ["name", "reportType", "trigger", "status", "pass", "elapsed", "time", "ops"]) {
      expect(testIdOf(rendered(cols, key))).not.toBe("report-col-" + key);
    }
  });

  it("rowTestId 收到整行：不同行的锚点不同（做成「只有前缀可变」时这一条红）", () => {
    const cols = withRowId();
    expect(testIdOf(rendered(cols, "name", { ...ROW, id: "r2" }))).toBe("x-row-r2");
    expect(testIdOf(rendered(cols, "status", { ...ROW, id: "r2" }))).toBe("x-status-r2");
  });

  it("rowTestId 优先于 testId（两个都给时不能一半走前缀一半走函数）", () => {
    const cols = reportColumns<ReportColumnRow>("plan", {
      statusMeta: STATUS_META,
      testId: "prefix",
      rowTestId: byRow,
    }) as Col[];
    for (const key of ["name", "status", "pass", "time"]) {
      expect(testIdOf(rendered(cols, key))).toBe(byRow(key as ReportColumnKey, ROW));
    }
  });

  it("没给 rowTestId → 仍是前缀 + 列 key（回归保护：这条与上面「缺省前缀」那圈互为对照）", () => {
    const cols = reportColumns<ReportColumnRow>("center", {
      statusMeta: STATUS_META,
      renderPass: () => createElement("span", { "data-testid": "page-pass" }, "63%"),
      renderActions: () => null,
    }) as Col[];
    expect(testIdOf(rendered(cols, "name"))).toBe("report-col-name");
    expect(testIdOf(rendered(cols, "ops"))).toBe("report-col-ops");
  });

  it("rowTestId 是模板唯一的逐行锚点入口：源码里没有第二处硬编码 testid", () => {
    // 变异：在某个 render 里直接写 data-testid="report-col-x" 绕过 cellId —— 那样
    // 计划站那一列会静默退回全站共用一个 id（重复 DOM id），而渲染结果看着仍有锚点。
    const uses = (MODULE_SRC.match(/data-testid=\{cellId\(|testId=\{cellId\(/g) ?? []).length;
    const pushes = (CODE_SRC.match(/data-testid=|testId=/g) ?? []).length;
    expect(uses).toBe(pushes);
  });
});

