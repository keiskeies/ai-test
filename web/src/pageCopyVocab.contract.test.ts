// 页头/说明位不许漏后端实现名（C-1，2026-12-13 计划 §C-1）——读源码的契约门。
//
// 计划 §C-1 要「页头说明去工程话」，并给了验收正则
// `run_record|Celery|keyset|_id|权限位:|:read|:update`。**那条正则不许照抄**：实测全站带 desc 的
// 说明位 150 处，它只命中 2 处，而它自己点名的 9 处站点的真实病灶它一条都不认（`已接线`、
// `只读投影`、`装载点`、`门控`、`MS 全量`、`auth:self`、`创建者列`、`worker` 全不在里面）。
// 照抄的落地形状＝门永远绿 + 9 处原话照抄 = **假绿**，比没有门更坏（它给出「这条口径已守」的假凭据）。
// 本门的词表由 `web/.tmp/c1-gate-final.py` 逐条量出来的命中站点反推，不是照着计划猜的。
//
// ## 为什么是这两条规则
//
// A. **后端实现名**（表名 / 列名 / 字段名 / 函数名 / 队列名 / 中间件名 / 迁移工具名）与
//    **只有写这个后端的人才懂的内部动词**（已接线、只读投影、装载点、门控、MS 全量）。
//    判据不是「这个词难不难」，而是「用户读了这句能不能因此多做/少做一件事」：
//    「数据来自 run_record 与 Celery 实际队列」读完不知道能做什么，把 run_record 换成「执行记录」
//    信息量不变而读者面更小 —— 这类词**只泄漏、不交流**。
//    作用域＝五类说明位的 `desc`。作用域必须含 `<DetailPage>`：`ui/DetailPage.tsx:28` 把 `desc`
//    原样转给 `<PageHead>`，只扫 `<PageHead` 字面量的门会让**每一个详情页**绕过它。
//    （同类旁路实测：同样的话说成 `StatBlock.hint` 就出门，见下面「已知残留」。）
// B. **权限位代码字面量**（`api:case:read` 这类）只作用域在页头。位名该出现在「没权限」那一屏
//    （`StateView kind="locked"` 的 desc 里，那是用户需要拿去找管理员的东西），
//    不该出现在页面介绍里 —— 介绍页讲「这页能做什么」，不讲「这页挂在哪枚位上」。
//    locked 空态**故意不管 B**：那里写位名是产品口径，不是泄漏。
//
// ## 刻意**不**禁的词（每条都有账，别顺手加回来）
//
// - `同源` / `回写`：被 `pageLayout.contract.test.ts:331-332` **逐字冻结**
//   （「（与详情页同源，空计划的 0/0 画「—」而非 0%）」「「最近结果」只记正式执行（调试是过程，
//   不回写结论）」）。一条门去要求改另一条门冻结的原话 = 两条门互斥，红的永远是我这条。
//   实质判断也支持保留：这两词在本仓已经是**口径术语**（口径句子的组成部分），不是实现名。
// - `权限位`（用户可见 18 处）/ `管理位`（9 处）：产品词表里的中文名词，用户看得懂、
//   且 locked 态必须说清缺的是哪枚位。禁它等于把「缺什么权限」这句必要的话也禁掉。
// - `不鉴权`（`pages/mock.tsx:555`）：这是**必须让用户看见的安全事实**（公开 Mock 入口不带鉴权，
//   用户据此决定往里放不放真数据）。把安全边界写成含糊好话是反模式。
// - `（GET /xxx）`（全站 12 处，如 `systemDashboard.tsx:38`「每个数字只有一个出处
//   （GET /system/dashboard）」）：它绑的是「这个数字的出处」这条诚实口径，属**口径声明**。
//   （我一度写进规则，量完撤回：它会误伤 12 处最好的写法。）
// - `cron`：用户自己要在表单里填 cron（`schedules.tsx:649` 的 placeholder 就是 `0 2 * * *`）。
//
// ## 零容忍，不建基线
//
// 这两条是**口径**不是存量债：留 baseline 等于声明「新增一处工程话是允许的」。本门落地时
// 13 处命中已全部改掉（改动清单见进度台账），所以基线就是 0。改完又冒出来 → 红，这是设计目的。
//
// ## 注释不算违规（必须剥注释）
//
// 本仓规矩是「注释里写清 path:line 与实现名」（`AGENTS.md` / `CLAUDE.md`），所以
// 「实现名只准出现在注释、不准出现在用户串」正是想要的状态。不剥注释，这条门会判
// 「记录自己修过什么」为违规 —— 于是大家开始删注释，那是比工程话更贵的副作用。
//
// jsdom 不排版也不渲染没被测的页面，所以全部从源码断言（读不到就抛，不 skip）。
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = dirname(fileURLToPath(import.meta.url));

function tsxFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) tsxFiles(p, out);
    // 测试自己排除：测试里的说明位是夹具，不是产品口径；本门的词表也住在测试里。
    else if (/\.tsx$/.test(p) && !/\.test\.tsx$/.test(p)) out.push(p);
  }
  return out;
}

/** 剥块注释与 JSX 的 `{// …}` 行注释，**保留换行**（行号还得算得出来）。
 *  与 `emptyStateActions.contract.test.ts:44` 同一把尺子，两份必须同尺 —— 否则同一句
 *  注释在一道门里算违规、在另一道里不算，排查时会先怀疑代码。 */
const stripComments = (s: string): string =>
  s
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\{\s*\/\/[^\n]*/g, (m) => m.replace(/[^\n]/g, " "));

/** 说明位：五个组件的 `desc`。词汇表来源是各自的 props（`PageHead:19` / `DetailPage:16` /
 *  `EmptyState:22` / `StateView:21` / `DrawerShell:23`，都叫 `desc?: ReactNode`）。 */
const DESC_TAGS = ["<PageHead", "<DetailPage", "<EmptyState", "<StateView", "<DrawerShell"] as const;
/** 规则 B 的额外作用域：只有页头算「介绍页」。 */
const HEAD_TAGS = new Set<string>(["<PageHead", "<DetailPage"]);

/** 规则 A：后端实现名 + 内部黑话。键名里的分类是给报错用的，让人一眼知道为什么红。 */
const RULE_A: Record<string, RegExp> = {
  "表名 run_record": /\brun_record\b/,
  "列名 创建者列": /创建者列/,
  "取数算法名 keyset": /\bkeyset\b/,
  "载荷字段名 my_perms/my_role": /\bmy_(?:perms|role)\b/,
  "后端函数名 ensure_*": /\bensure_[a-z_]+\b/,
  "后端端点名 auth:self": /\bauth:self\b/,
  "队列实现 Celery": /\bCelery\b/,
  "进程名 worker": /\bworker\b/,
  "中间件 Redis": /\bRedis\b/,
  "推送实现 SSE": /\bSSE\b/,
  "迁移工具 alembic": /\balembic\b/,
  "内部动词 已接线": /已接线/,
  "内部名词 只读投影": /只读投影/,
  "内部名词 装载点": /装载点/,
  "内部名词 门控": /门控/,
  "内部计划口径 MS 全量": /MS 全量/,
};

/** 规则 B：权限位代码字面量（`api:case:read` / `system:org:group:manage` 同形）。 */
const RULE_B: Record<string, RegExp> = {
  "权限位代码字面量": /\b[a-z][a-z_]*:[a-z_:*]+:[a-z_*]+\b/,
};

interface Violation {
  file: string;
  line: number;
  tag: string;
  rule: string;
  word: string;
  text: string;
}

/** 取属性值原文：字符串字面量给内容，`{…}` 给花括号内的原文。 */
function attrText(attrs: string, name: string): string | null {
  const key = name + "=";
  const at = attrs.indexOf(" " + key);
  if (at < 0) return null;
  let k = at + 1 + key.length;
  while (attrs[k] === " " || attrs[k] === "\n") k += 1;
  if (attrs[k] === '"') {
    const end = attrs.indexOf('"', k + 1);
    return end < 0 ? null : attrs.slice(k + 1, end);
  }
  if (attrs[k] !== "{") return null;
  let depth = 0;
  for (let j = k; j < attrs.length; j += 1) {
    if (attrs[j] === "{") depth += 1;
    else if (attrs[j] === "}") {
      depth -= 1;
      if (depth === 0) return attrs.slice(k + 1, j);
    }
  }
  return null;
}

/** 一次走完全部门标签，按顺序产出每个说明位的 `{tag, desc 原文}`。
 *  违规判定与「说明位总数」必须共用这一把尺子：两份计数器一旦漂移，
 *  阳性对照会在门已经扫不到东西时仍然报「扫到了 150 处」。 */
function descSites(src: string): Array<{ tag: string; line: number; text: string }> {
  const out: Array<{ tag: string; line: number; text: string }> = [];
  const body = stripComments(src);
  let i = 0;
  for (;;) {
    let at = -1;
    let tag = "";
    for (const t of DESC_TAGS) {
      const p = body.indexOf(t, i);
      if (p >= 0 && (at < 0 || p < at)) { at = p; tag = t; }
    }
    if (at < 0) return out;
    let depth = 0;
    let end = -1;
    let quote: string | null = null;
    for (let j = at + tag.length; j < body.length; j += 1) {
      const c = body[j];
      if (quote) {
        if (c === quote) quote = null;
        continue;
      }
      if (c === '"' || c === "'") quote = c;
      else if (c === "{") depth += 1;
      else if (c === "}") depth -= 1;
      else if (c === ">" && depth === 0) { end = j; break; }
    }
    if (end < 0) return out;
    const raw = attrText(body.slice(at + tag.length, end), "desc");
    if (raw) out.push({ tag: tag.slice(1), line: body.slice(0, at).split("\n").length, text: raw.replace(/\s+/g, " ").trim() });
    i = end + 1;
  }
}

export function scanCopy(src: string, file: string): Violation[] {
  const out: Violation[] = [];
  for (const site of descSites(src)) {
    const table: Record<string, RegExp> = HEAD_TAGS.has("<" + site.tag) ? { ...RULE_A, ...RULE_B } : { ...RULE_A };
    for (const [rule, rx] of Object.entries(table)) {
      const m = rx.exec(site.text);
      if (m) {
        out.push({ file, line: site.line, tag: site.tag, rule, word: m[0], text: site.text });
      }
    }
  }
  return out;
}

function allFiles(): string[] {
  return tsxFiles(SRC).sort();
}

describe("页头与空态说明不许漏后端实现名（C-1）", () => {
  const files = allFiles();
  it("确实扫到了文件（读不到源码就红，不给假绿的机会）", () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it("说明位里不出现后端实现名 / 内部黑话 / 页头权限位代码", () => {
    const bad: Violation[] = [];
    let sites = 0;
    for (const p of files) {
      const src = readFileSync(p, "utf8");
      const rel = relative(SRC, p).split(sep).join("/");
      sites += descSites(src).length;
      bad.push(...scanCopy(src, rel));
    }
    // 阳性对照：扫描器自己是可执行的。它一旦因为改坏而扫不到任何东西，上面那 150 处会掉，
    // 这条先红 —— 否则「门绿了」和「门坏了」长得一模一样（本仓踩过 R64 那种假绿）。
    expect(sites, "说明位数量为 0 ⇒ 扫描器坏了，不是文案变干净了").toBeGreaterThan(120);
    expect(
      bad.map((b) => `${b.file}:${b.line} ${b.tag}.desc [${b.rule}] «${b.word}»\n        ${b.text}`),
      `说明位漏了后端实现名。改法：换成用户视角一句话（做什么 / 数字从哪个页面口径来），`
      + `实现口径写进紧邻的注释里（注释不算违规）。\n`
      + `注意别撞上 pageLayout.contract.test.ts 冻结的口径句，也别禁「权限位/管理位/不鉴权`
      + `/（GET /xxx）/同源/回写」—— 理由见本文件表头。`,
    ).toEqual([]);
  });
});

describe("C-1 门的自我验证（阳性对照）", () => {
  it("规则 A 认得计划点名的原话（这条红了＝词表被删坏，不是文案变干净）", () => {
    const hit = scanCopy(
      `<PageHead title="任务中心"\n        desc="排队位次、运行中任务、停止与重跑；数据来自 run_record 与 Celery 实际队列。" />`,
      "fixture.tsx",
    );
    expect(hit.map((h) => h.word)).toEqual(["run_record", "Celery"]);
    expect(hit[0].rule).toBe("表名 run_record");
  });

  it("规则 B 只在页头认权限位代码，locked 空态里写位名不算违规", () => {
    const head = scanCopy(`<PageHead title="接口用例" desc="需要 api:case:read 才能看。" />`, "fixture.tsx");
    expect(head.map((h) => h.rule)).toEqual(["权限位代码字面量"]);
    const locked = scanCopy(
      `<StateView kind="locked" desc="功能用例需要 api:case:read，缺这枚位时这一页不请求任何数据。" />`,
      "fixture.tsx",
    );
    expect(locked).toEqual([]);
  });

  it("注释里的实现名不算违规（本仓要求注释写 path:line 与实现名）", () => {
    expect(scanCopy(`{/* 口径与 run_record 表同源 */}\n      <PageHead title="X" desc="看谁在排队。" />`, "f.tsx")).toEqual([]);
    expect(scanCopy(`// desc 里以前写着 Celery\n<PageHead title="X" desc="看谁在排队。" />`, "f.tsx")).toEqual([]);
  });

  it("拼接串里的实现名一样扫得到（notifyInbox 的真实形状）", () => {
    const hit = scanCopy(
      `<EmptyState variant="locked"\n          desc={"收件箱按登录人归属（后端 auth:self + receiver 逐行过滤）；" + "重新登录前刷新不会改变结论。"} />`,
      "fixture.tsx",
    );
    expect(hit.map((h) => h.word)).toEqual(["auth:self"]);
  });

  it("DetailPage 转出去的 desc 也扫（ui/DetailPage.tsx:28 的旁路）", () => {
    const hit = scanCopy(`<DetailPage testId="d" title="X" desc="只读投影，计数与列表同源。" />`, "fixture.tsx");
    expect(hit.map((h) => h.rule)).toEqual(["内部名词 只读投影"]);
  });
});
