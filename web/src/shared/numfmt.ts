// 数字呈现单一真源（D420）：数字 ↔ 单位的换算、分段、精度、空值哨兵，全部只在这里定义一次。
//
// 为什么要单独一个文件（实测口径，2026-12-08）：
//   · antd `Statistic suffix="%"` 把数字和单位拆成两个 DOM 节点，渲染出「50.00 %」
//     （suffix 自带 margin），而正文里其它地方手写「50%」——同一个百分比两种长相；
//   · `taskCenter.tsx` 曾在页面里私有一版 fmtElapsed（`(ms/1000).toFixed(1)+" s"`），
//     全仓另有 ~10 处手写 toFixed——阈值、精度、数字与单位之间隔不隔空格，每处各定一套；
//   · 「没取到」与「真的 0」在旧代码里共用同一个兜底（`value={x ?? 0}`），把缺数据
//     演成「0 通过 / 0 毫秒」这种假读数（《交互规范》§7.3 明令禁止：0 显示 `0`，
//     `—` 类符号只表示「没取到」）。
// 本文件是三件事的唯一收口：①单位与空格；②分段阈值与精度；③三态（真 0 / 正数 / 没取到）。
// 页面拿到 null/undefined 一律走 NO_DATA，不许 `?? 0` 把缺数据改成假 0。
//
// 组织与注释密度照 `shared/timefmt.ts`：口径写进函数文档，改口径必须先改这里的注释。

/**
 * 「没取到」哨兵。沿用仓库既有约定（`workbench.tsx` / `workbenchPanels.tsx` 的
 * `const NO_DATA = "-";`，D420 裁定「沿用既有 NO_DATA = "-" 约定，不改约定」）。
 * 注意它是**半角连字符**，不是全角破折号「—」——诚实口径的符号不许两套并存，
 * 新代码从本文件导入，不再各页自定。
 */
export const NO_DATA = "-";

/**
 * 百分比（百分点位，0..100 轴）。
 *
 * 入参口径：只吃**已是百分点位**的数（后端 task_summary 的 `pass_rate` 就是
 * `round(passed*100/executed, 2)`，0..100 轴、已定到 2 位小数）。
 * 「0..1 分数 → 百分」是另一根轴，住 `shared/passRate.ts`，两头不许混用。
 *
 * 精度推导：**显示层不再做第二次四舍五入**——后端已 round(…,2)，这里再 toFixed(2)
 * 会把 100 演成「100.00」（假装有精度），把 62.5 演成「62.50%」；显示等于回执，
 * 审计口径下「看到的数」必须就是「后端算出的那一个」。
 * 单位推导：数字与「%」之间**不隔空格**（半角符号跟随数字，CJK 混排惯例；
 * antd suffix 那个 margin 是它自己的排版决定，展示层统一以本函数为准）。
 */
export function fmtPercent(points: number | null | undefined): string {
  if (points === null || points === undefined || Number.isNaN(points)) return NO_DATA;
  return points + "%";
}

/**
 * 时长（毫秒入参）→ 人可读分段。三态：
 *   · null / undefined / NaN → NO_DATA（「没取到」，调用方不许 `?? 0` 演成 0 毫秒）；
 *   · 真 0 → "0 ms"（§7.3：0 显示 0，不画哨兵）；
 *   · 正数 → 分段格式化。
 *
 * 分段阈值推导（数值行为与页面旧版 fmtElapsed 逐字一致，D420 只是把它收进真源）：
 *   · < 1_000 ms：整数毫秒。「亚秒给一位小数秒」会让 900 变「0.9 s」——步骤耗时
 *     本来就常在这一档，ms 是它的自然粒度；
 *   · 1_000 ≤ ms < 60_000：秒、1 位小数。1 位小数使舍入误差 ≤ 50 ms，
 *     对秒级读数（"跑了几秒"）足够，再多位是噪音；
 *   · ≥ 60_000：分钟、1 位小数。任务耗时以分钟计，1 位 min 舍入误差 ≤ 3 s。
 *     已知边界毛刺（如实记录，不是 bug）：59_999 ms 出「60.0 s」而非「1.0 min」，
 *     分段归属左闭右开，旧行为原样保留，改它要走 D420 之外的评审。
 * 单位推导：数字与拉丁字母单位（ms/s/min）之间隔**一个空格**（SI 与 CJK 混排惯例）；
 * 隔几个、隔不隔，只在本函数里定，页面不再手拼 " s"。
 */
export function fmtDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return NO_DATA;
  if (ms < 1_000) return ms + " ms";
  if (ms < 60_000) return (ms / 1_000).toFixed(1) + " s";
  return (ms / 60_000).toFixed(1) + " min";
}

/**
 * 计数（条/个/N）。三态：
 *   · null / undefined / NaN → NO_DATA；
 *   · 真 0 → "0"（§7.3）；正数 → 十进制字面量。
 * 不做千分位：本仓计数栏位（队列长度、归档条数）都是几十到几百的量级，
 * 分组分隔符留给真出现五位数的卡（到时也只改这一个函数）。
 */
export function fmtCount(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return NO_DATA;
  return String(n);
}

// ── 保留期表单语义（D420 第二刀）─────────────────────────────────────────────
// 界值不是前端拍脑袋：三个常量与后端逐字同源，由 numfmt.contract.test.ts 在每次
// 跑测时从 `backend/app/modules/taskcenter/{schemas,services}.py` 源码里抠出来对表。
// 后端常量位置（改名的话契约门会 throw，不会静默绿）：
//   · schemas.py  RetentionPreviewIn/RetentionCleanupIn/RetentionSetIn 各 Field 的 ge=1, le=36500
//   · services.py `_RETENTION_DEFAULT_DAYS = 90`（kv_setting 缺行/非 int 时的回落值）

/** 下界：0 天＝「全删」，永远不许（后端 ge=1）。 */
export const RETENTION_MIN_DAYS = 1;
/**
 * 上界推导（后端 schemas.py 注释同源）：36500 天 = 100 年。防「传 10^9 天把
 * cutoff 推到 1970 年之前，让整份历史静默进『将清理』」这类假绿守卫。
 */
export const RETENTION_MAX_DAYS = 36500;
/** 缺省：蓝图 §8.8 承诺的 90 天（后端 _RETENTION_DEFAULT_DAYS 同值）。 */
export const RETENTION_DEFAULT_DAYS = 90;

/**
 * 界值非法时的提示语。**整句由常量生成**——旧版页面手抄「保留期须为 1..36500 天」，
 * 后端改界值它就成谎话；现在句子只剩一个模板，数字全部来自上面的真源。
 * （文案本体是既有诚实口径，逐字不变，只是不再手抄数字。）
 */
export function retentionRangeHint(): string {
  return "保留期须为 " + RETENTION_MIN_DAYS + ".." + RETENTION_MAX_DAYS + " 天";
}

/**
 * 把输入框里的原始串解析成合法天数；非法（空/非数字/越界）→ null，由调用方画
 * retentionRangeHint()。语义与页面旧版 `parseInt + 范围判断` 逐字一致
 * （整数前缀式解析：「30 天」取 30），只是范围界改为引用真源。
 */
export function parseRetentionDays(raw: string): number | null {
  const d = parseInt(raw, 10);
  if (!Number.isFinite(d) || d < RETENTION_MIN_DAYS || d > RETENTION_MAX_DAYS) return null;
  return d;
}
