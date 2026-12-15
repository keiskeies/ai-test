// D682 ⑤「上次成功对照」的纯判断（三栏对照的算式，无 React、可单测）。
//
// 为什么单独一个文件：`web/src/**` 里已经有 32 个契约测试**读源码文本**而不渲染组件
// （CLAUDE.md「形状门」一节），组件文件因此越写越厚、真正的判断却测不到。这里把四件事
// 抽出来，它们每一件都能直接喂数据断言，不需要排版引擎：
//   ① 四种取数的状态各自说什么话（`reasonText`）—— 拿不到基线**不许**退化成「没有差异」；
//   ② 对照行（`buildCompareRows`）—— 行序跟着后端的差异行走，不在前端重排；
//   ③ 「这一栏这一项到底有没有内容」（`hasContent`）—— 空对象/空数组是「没落东西」，
//      把它当有内容会画出一栏看着齐全、点开全是 `{}` 的假对照；
//   ④ 正文被裁过（`offloadNote`）—— 外置后的预览只有前 2KB，拿它当全文比就是假差异。
//
// 单位与精度不在这里：耗时一律交 `shared/numfmt.fmtDuration`（`numfmt.contract.test.ts`
// 钉的就是「单位只住 numfmt」），本模块只出「慢了/快了/持平/没法比」这一档**语义**。
import type { CompareField, CompareSide, RunStepCompare } from "../api/report";
import { assertTypeLabel } from "../api/req";
import { cmdLabel } from "../ui/debugRows";
import { fmtDuration, NO_DATA } from "../shared/numfmt";

/** 「没有内容」的哨兵。em dash 与 numfmt 的 `NO_DATA`（半角连字符）刻意不是同一个东西：
 *  `fmtDuration(null)` 的 `-` 讲的是「这个数没取到」，这里的 `—` 讲的是「这一步本来就不产这一项」。
 *  两种画法在报告页已经分别存在（`reportDetail.tsx` 的断言表用 `—`，各耗时列走 NO_DATA），
 *  这里只是沿用，不新造第三种。 */
export const NO_CONTENT = "—";

/** 表内 JSON 的显示行数上限。依据：本弹窗是「差在哪一眼看穿」的对照面，不是报文编辑器
 *  （全文的家在右侧「步骤详情」那两个 CodeEditor，152/160px 高）；按 `styles.css` 的
 *  `.tp-text-sm` 行高 18px 算，8 行 = 144px，正好与那两个编辑器同高，两栏并排时
 *  一段长报文不会把另一栏的同项顶出视野。超出就截尾并说清还有多少行，不折叠、不假装完整。 */
export const CODE_MAX_LINES = 8;

/** 后端 `execution/artifacts.py` 的 offload_detail 留下的替身键（marker dict 的两个判据键）。
 *  为什么前端还要自己认一遍：`CompareSide.offloaded` 的粒度只有 `response` / `response.body` /
 *  `logs` 三个值（后端只给这三样打标），而 `request.body`、`response.headers` 被裁时
 *  `offloaded` 是空的 —— 那种格子照原样画出来，人会拿一段预览去推断「上次五个键、这次只剩
 *  两个，是不是接口改契约了」。预览形状的唯一真相源就是那个 marker。 */
const REF_KEY = "_ref";

/** 这一项有没有内容。判据同后端 `_present`：用假值而不是「是不是 null」，
 *  因为「一边落了 `{}`、另一边落了整份报文」讲的是"那次没发请求"，不是"报文全变了"。 */
export function hasContent(v: unknown): boolean {
  if (v === null || v === undefined) return false;
  if (typeof v === "string") return v !== "";
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object") return Object.keys(v as Record<string, unknown>).length > 0;
  return true;
}

/** 这一**侧**在对照里要画的正文行。行集按数据决定（后端 `_present` 同一条口径）：
 *  UI/ADB 步只有「这一步做了什么」+ 断言，场景/接口步是请求 + 响应 + 断言。
 *  固定四行的后果实测过：D682 那条 UI 缺陷路上会挂着两行永远灰着的「请求体／响应体」，
 *  把「这类执行本来就不产这项」说成「数据好像缺了」。
 *  顺序与后端 `_fields` 逐项同序（操作 → 请求体 → 响应体 → 断言），这样差异列与两栏
 *  按同一张顺序表对上，不靠 key 再查一遍。 */
export function contentKeysOf(side: CompareSide | null | undefined): string[] {
  if (!side) return [];
  const out: string[] = [];
  if (hasContent(side.message)) out.push("message");
  if (hasContent(side.request)) out.push("request");
  if (hasContent(side.response)) out.push("response");
  if (side.assertions.length > 0) out.push("assertions");
  return out;
}

/** 这一栏这一格有没有内容（缺侧 = 整栏没有，见 StepCompareModal 的缺栏分支）。 */
export function sideHasContent(side: CompareSide | null | undefined, key: string): boolean {
  if (!side) return false;
  if (key === "message") return hasContent(side.message);
  if (key === "request") return hasContent(side.request);
  if (key === "response") return hasContent(side.response);
  if (key === "assertions") return side.assertions.length > 0;
  if (key === "elapsed") return side.elapsed_ms !== null;
  return false;
}

/** 这一栏这一格被裁过没有。`key` 是差异行的键；marker 可能落在整项上（`response` 整个被替身）
 *  或嵌在里面（`response.body`），两处都认。 */
export function sideOffloaded(side: CompareSide | null | undefined, key: string): boolean {
  if (!side) return false;
  if (key === "response"
    && (side.offloaded.includes("response") || side.offloaded.includes("response.body"))) return true;
  const v = key === "message" ? side.message
    : key === "request" ? side.request : key === "response" ? side.response : null;
  return isOffloadValue(v) || hasOffloadMember(v);
}

/** 值本身就是替身（`{_ref, truncated, bytes, head}`）。两个判据键都要命中：
 *  只看 `_ref` 会把用户自己的 `{"_ref": "订单号"}` 说成预览。 */
function isOffloadValue(v: unknown): boolean {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return typeof o[REF_KEY] === "string" && o["truncated"] === true;
}

/** 替身嵌在**直接**子键里（`response.body` / `request.body`）。只看一层：offload_detail 只替换
 *  顶层大字段，往深处递归会把「body 里恰好有个 head 字段」误判成预览。 */
function hasOffloadMember(v: unknown): boolean {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  return Object.values(v as Record<string, unknown>).some(isOffloadValue);
}

/** 对照表的一行（项 → 两栏 → 差异）。 */
export interface CompareRow {
  key: string;
  label: string;
  /** 差异列的结论三态：`null` = **没法比**，与 false（比过了、一样）是两句话。 */
  changed: boolean | null;
  /** 变了的具体位置（后端原文：顶层键名 / 断言行的对齐键）。 */
  diffKeys: string[];
  /** 「没法比」的那句话，后端原文（前端不另写一份原因，两处各说各话迟早分叉）。 */
  note: string | null;
  /** 任一栏的正文被裁过 → 那一格改说「库内预览」，不当全文。 */
  offloaded: boolean;
  /** 「上次成功」那一栏在本行没有内容（这次有、上次没落到）。 */
  baseMissing: boolean;
  /** 「这次」那一栏在本行没有内容。 */
  curMissing: boolean;
}

/** 项的固定次序：操作 → 请求体 → 响应体 → 断言 → 耗时。与后端 `_fields` 的落行顺序同序
 *  （那边也照这一序 add），差异列与两栏因此按同一张顺序表对上，不靠 key 再查一遍。
 *  为什么行序要由这张表定而不是照抄 `fields` 的顺序：只有一侧有内容的项后端**不出**差异行
 *  （`_fields` 的 add 只在两侧都有内容时落行），照抄 fields 顺序会把这一项补到表尾 ——
 *  于是「请求体」会排在「耗时」后面，同一份数据在两个页面上的读序就不一样了。 */
const ITEM_ORDER = ["message", "request", "response", "assertions", "elapsed"];

/** 对照表的全部行（项 → 两栏 → 差异），顺序见 `ITEM_ORDER`。 */
export function buildCompareRows(cmp: RunStepCompare): CompareRow[] {
  const base = cmp.baseline;
  const cur = cmp.current;
  const fieldOf = new Map(cmp.fields.map((f) => [f.key, f]));
  // 并集：差异行的键 ∪ 两侧的内容键。不补后者就等于把「只有一边有报文」这件事完全藏起来。
  const keys = new Set<string>([...cmp.fields.map((f) => f.key), ...contentKeysOf(base), ...contentKeysOf(cur)]);
  // 已知项按 ITEM_ORDER；表外键（后端以后加的可比项）保持它在 fields 里的相对位置排在最后。
  const order = [...keys].sort((a, b) => rankOf(a, fieldOf) - rankOf(b, fieldOf));
  return order.map((key) => {
    const f: CompareField | undefined = fieldOf.get(key);
    const baseMissing = !sideHasContent(base, key);
    const curMissing = !sideHasContent(cur, key);
    return {
      key,
      label: f?.label ?? key,
      // 没有差异行 = 这一项压根没进比对（只有一侧有内容）。既不能说「一样」也不能说「变了」，
      // 说「没法比」（changed = null），并把原因坐实在 note 上。
      changed: f ? (f.comparable ? f.changed : null) : null,
      diffKeys: f?.diff_keys ?? [],
      // 有差异行就用后端的 note（前端不另写一份原因，两处各说各话迟早分叉）。
      // 没有差异行时这句话**由我们自己量出来的两侧有无决定**，不靠后端沉默去猜：
      //   · 一侧没内容 → 就是「只有一侧落了这项内容」；
      //   · 两侧都有内容却没有行 → 前后端对 `_present` 的口径漂了（后端 `_fields.add` 对
      //     空侧照样会发一行 comparable=false），那是「结果不完整」，硬套上一句是假话。
      note: f?.note ?? (baseMissing !== curMissing ? NOTE_ONE_SIDED : NOTE_NO_ROW),
      offloaded: sideOffloaded(base, key) || sideOffloaded(cur, key),
      baseMissing,
      curMissing,
    };
  });
}

/** 排序权重：ITEM_ORDER 里的名次；表外键排在已知项之后，且**彼此之间**保持后端 fields 里的顺序
 *  （后端哪天加一项，它落在哪由后端定，这里不另起一套次序）。 */
function rankOf(key: string, fieldOf: Map<string, CompareField>): number {
  const known = ITEM_ORDER.indexOf(key);
  if (known >= 0) return known;
  const idx = [...fieldOf.keys()].indexOf(key);
  return ITEM_ORDER.length + (idx < 0 ? 0 : idx);
}

const NOTE_ONE_SIDED = "只有一侧落了这项内容，没有可比对的另一半。";

/** 两侧都有内容、后端却没为这一项发差异行。正常流程到不了这里（`_fields` 对每个 `_present`
 *  命中的键都发一行），所以它是**前后端对不上**的信号，说成「只有一侧有内容」会把一个真 bug
 *  洗成一句听起来合理的话 —— 与 `reasonText` 里那句「服务回的内容不完整」同一族。 */
const NOTE_NO_ROW = "服务没有为这一项返回比对结果。";

/** 差异列的结论。三态分开说，绝不把「没法比」并进「一样」。
 *  断言那一行单说一句「N 条断言有出入」：它的 diff_keys 装的是**哪些断言**（对齐键），
 *  说成「N 处不同」会让人以为同一条断言变了三次，而实际是三条各变了一次。 */
export function verdictOf(row: CompareRow): { text: string; tone: "changed" | "same" | "unknown" } {
  if (row.changed === null) return { text: "没法比", tone: "unknown" };
  if (!row.changed) return { text: "一样", tone: "same" };
  if (row.key === "assertions") {
    return { text: row.diffKeys.length > 0 ? row.diffKeys.length + " 条断言有出入" : "断言结果不同", tone: "changed" };
  }
  if (row.diffKeys.length > 0) return { text: row.diffKeys.length + " 处不同", tone: "changed" };
  // changed=true 而 diff_keys 空 = 耗时这类「没有键可报」的整值比对（后端把 changed 单独成格
  // 正是为了这一档；拿 diff_keys.length 当结论会让它永远读成「一样」）。
  return { text: "不同", tone: "changed" };
}

/** 耗时那一格的正文（两栏共用）。单位与精度全在 `fmtDuration` 里，这里只补「比上次」的差值。
 *  差值只挂在「这次」那一格：两栏各带一次差值，人要先分辨哪边是基准才能读，
 *  而基准就是左栏那一个数 —— 放一处的语义更清楚，也不会出现两个看起来矛盾的符号。 */
export function elapsedCell(side: CompareSide | null | undefined, deltaMs: number | null, isCurrent: boolean): string {
  if (!side || side.elapsed_ms === null) return NO_DATA;
  const base = fmtDuration(side.elapsed_ms);
  if (!isCurrent || deltaMs === null) return base;
  return base + " · " + elapsedDeltaText(deltaMs);
}

/** 这次比上次快/慢了多少。三档语义，数字交给 fmtDuration（它自己会把 ms 换成 s/min）。
 *  「持平」只在**恰好相等**时说，不设 ±N 的容差：任何容差都是一个没有依据的魔数（纪律 2），
 *  而且分母可能只有 3ms —— 百分比容差在那种基数上会把噪声说成结论，绝对容差会把真回归说成持平。
 *  差 1 毫秒就写「比上次快 1 ms」，让人自己判断它代不值得看。 */
export function elapsedDeltaText(deltaMs: number): string {
  if (deltaMs === 0) return "与上次持平";
  const mag = fmtDuration(Math.abs(deltaMs));
  return deltaMs > 0 ? "比上次慢 " + mag : "比上次快 " + mag;
}

/** 被裁过那一格的说明。后端 `offload_detail` 只留下前 `HEAD_CHARS` 个字符的预览与原始字节数，
 *  而**这两样都没有进 API**（`CompareSide` 只有 offloaded 三个键名 + truncated 布尔），
 *  所以这里既不能报字节数、也不能报「前 2KB」这种抄自后端常量的数字（抄来的数会随阈值漂）——
 *  只说「库里只剩一段预览，全文去那一次报告看制品」，这句不需要任何数字。 */
export const OFFLOAD_NOTE = "这一项的正文超出报告留存阈值，库里只留下一段预览；完整内容去那一次报告看制品。";

/** 四种状态各自说什么话（面板顶部那一行）。
 *  后端恒 200 且**自带** reason（里面含「往前找了 N 次、各卡在哪道门上」这种只有后端知道的数），
 *  所以照抄后端原文；前端只补后端无从知道的事：这一步是不是命令行（那是报告页自己的树信息）。 */
export function reasonText(cmp: RunStepCompare, extra?: string): string {
  if (cmp.reason) return extra ? cmp.reason + extra : cmp.reason;
  // reason 缺失 = 契约破了。如实说取回来的东西不对，不替后端编一句原因。
  if (cmp.compare_status === "no_step") return "这一步没有可对照的明细。" + (extra ?? "");
  return "对照没取回来（服务回的内容不完整）。";
}

/** 补在 reason 后面的那半句：命令行的事实只有报告页知道（后端的 reason 只能说到「没有明细行」）。 */
export function noStepExtra(isCmdRow: boolean): string | undefined {
  return isCmdRow
    ? "（UI/ADB 用例的命令行不落步骤明细，要对照请选它上面那一行用例。）"
    : undefined;
}

/** 断言行的对齐键 —— 与后端 `_assert_key`（compare_services.py）**同式**：
 *  `type·path`，两个键都没有就退到序号。为什么两侧都要算：差异列只给键名，要把它落回
 *  某一行的原因上，必须能反解出同一个键；抄成两套的后果是差异永远标不到行上。
 *  后端给重复键加 `#n` 后缀（同一条断言出现两次），这里跟着序号做同一件事。 */
export function assertRowKey(row: Record<string, unknown>, idx: number, seen: Map<string, number>): string {
  const parts = ["type", "path"].map((p) => row[p]).filter((v) => v !== null && v !== undefined);
  const raw = parts.length > 0 ? parts.map(String).join("·") : "#" + idx;
  const n = seen.get(raw) ?? 0;
  seen.set(raw, n + 1);
  return n === 0 ? raw : raw + "#" + (n + 1);
}

/** 这一侧的断言行，配上后端差异列能对齐上的键。 */
export function assertRowsWithKeys(side: CompareSide | null | undefined): Array<{ key: string; row: Record<string, unknown> }> {
  if (!side) return [];
  const seen = new Map<string, number>();
  return side.assertions.map((row, i) => ({ key: assertRowKey(row, i, seen), row }));
}

/** 断言类型的中文按**域**取，判据不在本面板另立（同 `defectSceneCard.tsx:261` 那条）：
 *  UI/ADB 步的断言行 type 是命令类型（`assert_element`），它只在 `ui/commands.ts` /
 *  `adb/commands.ts` 两张表里，拿接口域的断言表去认会直出裸码；接口/场景步反之。
 *  查不到就原样出原码（宁可生码，不可撒谎）。调用方把原码同时放进 Tooltip，
 *  因为差异列里后端给的就是原码键 —— 那两处的连线要靠原码认。 */
export function assertTypeOf(kind: string | null | undefined, type: string): string {
  if (kind === "ui_case" || kind === "adb_case") return cmdLabel(kind, type);
  return assertTypeLabel(type);
}

/** 差异列点到的断言键（去掉后端那句「只在这次/只在上次」后缀的部分）。
 *  后端发的是**原码**键，且没有约定过后缀的写法 —— 所以这里不用正则去拆中文：
 *  直接拿本侧算出的对齐键去 diff_keys 里查（`assertRowStruck`），
 *  后缀留在差异列原样显示，前端永不为它编中文映射。 */
export function assertRowStruck(keys: string[], rowKey: string): boolean {
  return keys.some((k) => k === rowKey || k.startsWith(rowKey + " "));
}

/** JSON 正文的表内显示：2 空格缩进 + 截尾。截尾必须说清还剩多少行 ——
 *  只画前 8 行而不说「还有 40 行」，人读到的是「报文就这么长」。 */
export function jsonCellText(v: unknown): { text: string; hiddenLines: number } {
  let raw: string;
  try {
    raw = JSON.stringify(v ?? null, null, 2) ?? "null";
  } catch {
    raw = String(v); // 循环引用等畸形值：如实出原样，不画「—」冒充没有
  }
  const lines = raw.split("\n");
  if (lines.length <= CODE_MAX_LINES) return { text: raw, hiddenLines: 0 };
  return { text: lines.slice(0, CODE_MAX_LINES).join("\n"), hiddenLines: lines.length - CODE_MAX_LINES };
}
