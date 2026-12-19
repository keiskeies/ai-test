// §7.2 UI 命令协议的前端内核（1C T15）：类型常量 + 列表 reducer + 本地校验 + 行摘要。
// 纯模块：不含 React/DOM import，全部操作返回新数组不原地改（graphOps.ts 同款纪律）。
// 后端 app/modules/ui_test/commands.py 是最终真相；validateCommands 只服务「保存前
// 即时反馈」。两份实现的防漂锚点是 commands.test.ts 与 test_ui_commands.py 的同名用例表。
import {
  duplicateRowAt, insertAfterRow, moveRow, nextRowId, removeRowAt, updateRowAt,
} from "../shared/stepList";

/** §7.2 命令对象（steps JSON 数组元素，line 389-391）。
 *  G05 扩展字段：if_skip（if 分支长度）、loop_body（循环体长度）、
 *  target_element_id/target_locator（drag 的第二定位器）。协议仍是扁平 JSON，
 *  扩展键走既有 [key: string] 索引签名，老数据零迁移。 */
export interface UiCommand {
  id: string;
  type: string;
  element_id?: string | null;
  inline_locator?: { type: string; value: string } | null;
  input?: string | null;
  timeout_ms?: number | null;
  save_var?: string | null;
  optional?: boolean;
  if_skip?: number | null;
  loop_body?: number | null;
  target_element_id?: string | null;
  target_locator?: { type: string; value: string } | null;
  /** 2026-12：步骤级启停（缺省/true = 启用；false = 执行时落 skip 行不执行）。 */
  enabled?: boolean;
  /** wait_for 的等待状态（visible/exists/hidden/detached/editable/not_editable）。 */
  wait_state?: string | null;
  /** extract 的提取类型（text/value/attr/count/url/title/window_count）。 */
  extract_type?: string | null;
  /** else 的否则分支长度（控制流扁平区间，与 if_skip 同族）。 */
  else_skip?: number | null;
  [key: string]: unknown;
}

// 前 24 种逐字取自蓝图 §7.2 line 393 的枚举串，顺序即原文顺序（与后端 COMMAND_TYPES 同）。
// G05 波次（业主计划 3.3）在**尾部追加** drag/rightclick/dialog_dismiss/if/loop——
// 追加不重排：历史 steps JSON、行摘要、e2e 锚点都按老顺序引用，插入中间是全线震动。
export const COMMAND_TYPES = [
  "open", "click", "dblclick", "input", "clear", "select", "hover", "key", "scroll",
  "wait_element", "wait_text", "sleep", "assert_text", "assert_element", "assert_title",
  "get_text", "get_attr", "screenshot", "js",
  "upload", "download", "switch_frame", "switch_window", "dialog_accept",
  "drag", "rightclick", "dialog_dismiss", "if", "loop",
  // 2026-12：对齐 MS 常用指令/等待变体/扩展断言/提取/控制流（尾部追加，前 29 顺序不动）
  "wait_for", "wait_url", "set_window_size", "extract",
  "assert_value", "assert_in_text", "assert_not_in_text", "assert_not_text",
  "assert_checked", "assert_not_checked", "assert_editable", "assert_not_editable",
  "else", "while", "foreach",
] as const;
export type CommandType = (typeof COMMAND_TYPES)[number];

/** R101 曾拦的 5 种在 G05 波次全部开放（执行核给了真实实现）。空表保留而不删键：
 *  CommandParams 按成员关系渲染 disabled 选项，留空是零破坏的向后兼容——
 *  「现在没有任何被拦的命令」由 blocked_1c_is_empty 用例钉住。 */
export const BLOCKED_1C: Record<string, string> = {};

/** 定位器词表（词表唯一真值后端 models.LOCATOR_TYPES，locatorTypes 契约门钉同源）：
 *  前 5 种是 R100/D2 一期；2026-12 追加 7 种对齐 MS 的 11 种定位类型（保留本地 text）。 */
export const ELEMENT_TYPES = [
  "id", "css", "xpath", "text", "name",
  "class_name", "tag_name", "link_text", "partial_link_text", "label", "value", "index",
] as const;
export type ElementType = (typeof ELEMENT_TYPES)[number];

/** 需要定位器的命令（与后端 LOCATOR_REQUIRED 同表）：基础 16 种 + 2026-12 扩展断言/
 *  等待变体。drag 的定位器是拖拽**源**，目标走 target_element_id/target_locator；
 *  switch_frame/extract 按条件消费定位器（见 validateCommands 分支）。 */
export const LOCATOR_REQUIRED = [
  "click", "dblclick", "input", "clear", "select", "hover", "rightclick", "drag",
  "wait_element", "wait_text", "assert_text", "assert_element",
  "get_text", "get_attr", "upload", "download",
  "wait_for", "assert_value", "assert_in_text", "assert_not_in_text", "assert_not_text",
  "assert_checked", "assert_not_checked", "assert_editable", "assert_not_editable",
] as const;
/** 「必须有值」的命令（与后端 INPUT_REQUIRED 同表）。loop 的轮数由 bad_loop_count 报。 */
export const INPUT_REQUIRED = ["input", "key", "select", "js", "assert_text", "assert_title",
  "upload", "if", "assert_value", "assert_in_text", "assert_not_in_text", "assert_not_text",
  "set_window_size", "wait_url", "while", "foreach"] as const;

/** wait_for 的等待状态词表（对齐 MS wait_for_ele_* 六种）。 */
export const WAIT_STATES = ["visible", "exists", "hidden", "detached", "editable", "not_editable"] as const;
/** extract 的提取类型词表（元素信息 + 窗口信息）。 */
export const EXTRACT_TYPES = ["text", "value", "attr", "count", "url", "title", "window_count"] as const;
export const EXTRACT_LOCATOR_TYPES = ["text", "value", "attr", "count"] as const;
/** set_window_size 的输入格式：宽 x 高（正整数像素）。与后端 WINDOW_SIZE_RE 同式。 */
export const WINDOW_SIZE_RE = /^\s*(\d+)\s*[xX]\s*(\d+)\s*$/;
/** 控制命令 → 作用域长度字段（与后端 _CONTROL_FIELD 同表）。 */
export const CONTROL_TYPES = ["if", "else", "loop", "while", "foreach"] as const;
export const CONTROL_FIELD: Record<string, string> = {
  if: "if_skip", else: "else_skip", loop: "loop_body", while: "loop_body", foreach: "loop_body",
};

/** 循环轮数上限（与后端 MAX_LOOP_COUNT 同）。设计依据：UI 循环对象是一页列表的行操作，
 *  一页分页尺寸 20/50 的两倍余量；更大的量级属于参数化场景回放。防死循环写进库。 */
export const MAX_LOOP_COUNT = 100;

/** 指令面板 7 分类，分类名逐字取自业主对齐计划 line 133。归属口径=动作作用在什么上。
 *  「UI 列表导入」一期是空组（实体在元素库/场景视图的导入入口，不是 step 命令）——
 *  保留空条目是诚实的「分类存在、暂无命令」。 */
export const COMMAND_CATEGORIES: { key: string; label: string; types: readonly string[] }[] = [
  { key: "browser", label: "浏览器操作", types: ["open", "sleep", "js", "screenshot", "switch_frame", "switch_window", "set_window_size", "wait_url"] },
  { key: "dialog", label: "弹窗操作", types: ["dialog_accept", "dialog_dismiss"] },
  { key: "element", label: "元素操作", types: ["wait_element", "wait_text", "wait_for", "assert_element", "assert_text", "assert_title", "assert_value", "assert_in_text", "assert_not_in_text", "assert_not_text", "assert_checked", "assert_not_checked", "assert_editable", "assert_not_editable", "extract", "get_text", "get_attr", "upload", "download"] },
  { key: "mouse", label: "鼠标操作", types: ["click", "dblclick", "rightclick", "hover", "scroll", "drag"] },
  { key: "input", label: "输入操作", types: ["input", "clear", "select", "key"] },
  { key: "flow", label: "流程控制", types: ["if", "else", "loop", "while", "foreach"] },
  { key: "list_import", label: "UI 列表导入", types: [] },
];

/** G05 插入面板的「命令名 + 一句话说明」：面板行与工具条下拉的 searchText 用。
 *  只补说明，命令名与参数 schema 一字不动（冻结口径）；键必须恰好覆盖 COMMAND_TYPES，
 *  漏一个由 commands.test.ts 的 command_hints_cover_every_type 红给你看。 */
export const COMMAND_HINTS: Record<string, string> = {
  open: "打开 URL，进入目标页面", click: "单击元素", dblclick: "双击元素",
  input: "往输入框填入文本", clear: "清空输入框内容",
  select: "选择下拉框选项", hover: "悬停到元素上", key: "发送键盘按键",
  scroll: "滚动页面或元素",
  wait_element: "等元素出现再继续", wait_text: "等文本出现再继续", sleep: "固定等待若干毫秒",
  assert_text: "断言元素上有指定文本", assert_element: "断言元素存在", assert_title: "断言页面标题",
  get_text: "读元素文本存进变量", get_attr: "读元素属性存进变量", screenshot: "给当前页面截图",
  js: "在页面里执行一段 JS",
  upload: "给文件输入元素上传文件", download: "触发元素下载并等文件落地", switch_frame: "切入 iframe，top 回主文档",
  switch_window: "切换到最新窗口", dialog_accept: "接受原生弹窗（alert/confirm）",
  drag: "把源元素拖到目标元素上", rightclick: "右键单击元素", dialog_dismiss: "取消/关闭原生弹窗",
  if: "条件成立才执行其后 N 条", loop: "把其后 N 条重复执行指定轮数",
  wait_for: "等元素进入指定状态（存在/显示/隐藏/可编辑等）", wait_url: "等页面地址包含指定子串",
  set_window_size: "设置浏览器窗口宽高（像素）", extract: "提取元素/窗口信息存进变量",
  assert_value: "断言元素值等于期望", assert_in_text: "断言元素文本包含期望",
  assert_not_in_text: "断言元素文本不包含期望", assert_not_text: "断言元素文本不等于期望",
  assert_checked: "断言复选/单选框已选中", assert_not_checked: "断言复选/单选框未选中",
  assert_editable: "断言元素可编辑", assert_not_editable: "断言元素不可编辑",
  else: "if 不成立时执行否则分支", while: "条件成立时重复执行其后 loop_body 条",
  foreach: "遍历数据源，每项赋给变量并执行其后 loop_body 条",
};

const MAX_ID_LENGTH = 40; // 同后端：id 写进 run_step_result.step_key（R102）
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const SAVE_VAR_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

// §6.3 括号里的中文命令名（§11.4.12 行摘要用，与后端 _LABELS 同表）。
// T16 起导出：CommandParams 的下拉选项名必须与摘要同一张表，两处各写一份迟早漂。
// 键顺序 = 后端 _LABELS 键顺序 = 命令面板插入顺序（INSERTABLE_UI 由 Object.keys 生成）。
export const LABELS: Record<string, string> = {
  open: "打开", click: "点击", dblclick: "双击", input: "输入", clear: "清除",
  select: "选择", hover: "悬停", key: "按键", scroll: "滚动",
  wait_element: "等待元素", wait_text: "等待文本", sleep: "等待时间",
  assert_text: "断言文本", assert_element: "断言元素", assert_title: "断言标题",
  get_text: "获取文本", get_attr: "获取属性", screenshot: "截图", js: "执行JS",
  upload: "上传", download: "下载", switch_frame: "切frame",
  switch_window: "切窗口", dialog_accept: "处理弹窗",
  drag: "拖拽", rightclick: "右键", dialog_dismiss: "关闭弹窗",
  if: "如果", loop: "循环",
  wait_for: "等待状态", wait_url: "等待地址", set_window_size: "设置窗口大小", extract: "数据提取",
  assert_value: "断言值", assert_in_text: "断言包含", assert_not_in_text: "断言不包含",
  assert_not_text: "断言文本不等", assert_checked: "断言选中", assert_not_checked: "断言未选中",
  assert_editable: "断言可编辑", assert_not_editable: "断言不可编辑",
  else: "否则", while: "当循环", foreach: "遍历",
};

/** 可插入清单（§11.4.12 的「+ 添加命令」下拉）：按 BLOCKED_1C 成员关系滤掉未开放的命令
 *  ——插进去就是一条存不了的命令。G05 起该表为空，全部命令可插；留着这层 filter 是为了
 *  将来某条命令回炉时前端零改动。老数据坏了由 CommandParams 的 disabled 下拉 + 保存期 422 兜住。
 *  位置注意：必须在 LABELS 之后——这是模块加载期求值的表达式，写前面是 TDZ 崩溃。 */
export const INSERTABLE_UI: readonly string[] = Object.keys(LABELS).filter((t) => !BLOCKED_1C[t]);

// —— 列表操作（1D T9 起委托 shared/stepList 内核：与 adb/commands.ts 共用一份实现；
//  下标非法一律返回等值新数组，绝不抛。签名不变——孪生测试与页面 import 一行不改。）——

/** 新建一条命令底稿：id 留空由调用方用 nextId 分配；需要 input 的类型给空串占位；
 *  G05 扩展字段给 null 占位（if_skip/loop_body/drag 第二定位器由 CommandParams 的
 *  对应控件填，D541 起这些控件已落地，null=未给）。 */
export function newCommand(type: string): UiCommand {
  const cmd: UiCommand = {
    id: "", type, element_id: null, inline_locator: null,
    input: null, timeout_ms: null, save_var: null, optional: false,
  };
  if ((INPUT_REQUIRED as readonly string[]).includes(type)) cmd.input = "";
  if (type === "if") cmd.if_skip = null;
  if (type === "loop") cmd.loop_body = null;
  if (type === "else") cmd.else_skip = null;
  if (type === "while" || type === "foreach") cmd.loop_body = null;
  if (type === "foreach") cmd.save_var = null;
  if (type === "wait_for") cmd.wait_state = null;
  if (type === "extract") cmd.extract_type = null;
  if (type === "drag") { cmd.target_element_id = null; cmd.target_locator = null; }
  return cmd;
}

/** 在 index 之后插入 cmd；index 越界裁到 [0, len]（插到末尾/开头仍是有义操作）。 */
export function insertAfter(list: UiCommand[], index: number, cmd: UiCommand): UiCommand[] {
  return insertAfterRow(list, index, { ...cmd });
}

/** 删除 index 位；越界返回等值新数组。 */
export function removeAt(list: UiCommand[], index: number): UiCommand[] {
  return removeRowAt(list, index);
}

/** 同层重排：把 from 移到 toIndex（0-based，语义同 graphOps.reorder：先删后插）。 */
export function move(list: UiCommand[], from: number, toIndex: number): UiCommand[] {
  return moveRow(list, from, toIndex);
}

/** 复制 index 位：换新 id（nextId 口径，不复用已删 id）、插回原位之后。返回 [列表, 新命令]。 */
export function duplicateAt(list: UiCommand[], index: number): [UiCommand[], UiCommand | null] {
  return duplicateRowAt(list, index, "u");
}

/** 合并更新 index 位（浅合并；patch 里给了 inline_locator 就整块换掉）。 */
export function updateAt(list: UiCommand[], index: number, patch: Partial<UiCommand>): UiCommand[] {
  return updateRowAt(list, index, patch);
}

/**
 * 生成下一个命令 id："u" + (已有 uN 的最大 N + 1)，空列表给 "u1"。
 * 刻意取 max+1 而不是最小空位：删除 u2 后新命令拿 u4，**永不复用已删 id**——历史
 * run_step_result.step_key 指向的命令行必须永远唯一（R102/R103 的重跑与追溯前提）。
 */
export function nextId(existing: Iterable<UiCommand | string>): string {
  return nextRowId("u", existing);
}

// —— 本地预检（与后端 validate_commands 同源规则；后端是最终真相）——

export interface UiIssue {
  index: number;
  code: string;
  message: string;
}

function isPlainInt(x: unknown): x is number {
  return typeof x === "number" && Number.isInteger(x);
}

function nonEmptyStr(x: unknown): x is string {
  return typeof x === "string" && x.trim() !== "";
}

/** switch_frame 的回主文档开关：input 为 "top"（忽略大小写与首尾空白）。 */
function isToTop(x: unknown): boolean {
  return typeof x === "string" && x.trim().toLowerCase() === "top";
}

function isPlainPositiveInt(x: unknown): x is number {
  return typeof x === "number" && Number.isInteger(x) && x > 0;
}

/** 循环轮数（后端 _loop_count 的孪生）：int 或纯数字串，1..MAX_LOOP_COUNT；bool 排除。 */
function loopCount(x: unknown): number | null {
  if (typeof x === "boolean") return null;
  let n: number;
  if (typeof x === "number" && Number.isInteger(x)) n = x;
  else if (typeof x === "string" && /^\d+$/.test(x.trim())) n = parseInt(x.trim(), 10);
  else return null;
  return n >= 1 && n <= MAX_LOOP_COUNT ? n : null;
}

/** if/loop 作用域长度；非控制命令或数值非法返回 null（逐条路径已报过坏值）。 */
function controlSpan(step: Record<string, unknown>): number | null {
  const t = step.type;
  const field = typeof t === "string" ? CONTROL_FIELD[t] : undefined;
  if (!field) return null;
  const k = step[field];
  return typeof k === "number" && Number.isInteger(k) && k >= 1 ? k : null;
}

function locatorProblem(loc: unknown, field = "inline_locator"): string | null {
  if (!loc || typeof loc !== "object" || Array.isArray(loc))
    return field + " 必须是 {type, value} 对象，实际是 " + (Array.isArray(loc) ? "array" : typeof loc);
  const l = loc as { type?: unknown; value?: unknown };
  if (!(ELEMENT_TYPES as readonly string[]).includes(l.type as string))
    return field + ".type " + JSON.stringify(l.type ?? "(未填)")
      + " 不是定位器类型；支持（§4.4 表 + MS 11 种，词表唯一真值 models.LOCATOR_TYPES）："
      + ELEMENT_TYPES.join(" / ");
  if (!nonEmptyStr(l.value))
    return field + ".value 不能为空：定位器类型后面得真的写出表达式";
  if (l.type === "index") {
    const raw = l.value as string;
    if (!/^\d+$/.test(raw.trim()) || parseInt(raw.trim(), 10) < 1)
      return field + ".value 为 index 类型时必须是正整数（1 起，文档顺序第 N 个元素）：实际是 "
        + JSON.stringify(l.value);
  }
  return null;
}

/** 本地预检：对命令数组做保存前检查。只产 issue、绝不抛异常、不改入参。 */
export function validateCommands(steps: unknown): UiIssue[] {
  const issues: UiIssue[] = [];
  const push = (index: number, code: string, message: string): void => {
    issues.push({ index, code, message });
  };
  if (!Array.isArray(steps)) {
    push(-1, "bad_step",
      "UI 命令序列必须是 JSON 数组（§7.2 steps），实际是 " + (steps === null ? "null" : typeof steps));
    return issues;
  }
  if (steps.length === 0) {
    push(-1, "empty_steps",
      "命令序列不能为空：空用例跑起来「零步全绿」是假绿，保存期就拦（§7.2/§13 纪律 1）");
    return issues;
  }
  const seen = new Set<string>();
  const dicts: [number, Record<string, unknown>][] = []; // 合法 dict 行，供尾部控制流区间扫描
  steps.forEach((raw: unknown, i: number) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      push(i, "bad_step", "命令必须是 JSON 对象（§7.2），实际是 " + (Array.isArray(raw) ? "array" : typeof raw));
      return;
    }
    const step = raw as Record<string, unknown>;

    const sid = step.id;
    const idOk = typeof sid === "string" && ID_RE.test(sid);
    if (!idOk) {
      push(i, "bad_id", "命令 id " + JSON.stringify(sid ?? "") + " 不合法：只允许字母数字下划线短横线，长 1-"
        + MAX_ID_LENGTH + "（id 会写进 run_step_result.step_key，R102）");
    } else if (seen.has(sid)) {
      push(i, "dup_id", "命令 id " + JSON.stringify(sid) + " 重复；同一用例内必须唯一"
        + "（步骤明细以 id 为行键，R102）");
    } else {
      seen.add(sid);
    }

    const t = step.type;
    if (typeof t !== "string" || !(COMMAND_TYPES as readonly string[]).includes(t)) {
      push(i, "unknown_type", "未知命令类型 " + JSON.stringify(t ?? "") + "；命令全集共 "
        + COMMAND_TYPES.length + " 种：" + COMMAND_TYPES.join("|"));
      return;
    }
    if (BLOCKED_1C[t]) {
      push(i, "command_not_available", t + " 命令要到 " + BLOCKED_1C[t] + " 批次才开放（R101："
        + "文件选择/下载监听/frame 与窗口句柄/原生弹窗各需独立机制，半做等于做假），现在保存会被拒绝");
      return;
    }
    dicts.push([i, step]);

    if ((LOCATOR_REQUIRED as readonly string[]).includes(t)) {
      const eid = step.element_id;
      const loc = step.inline_locator;
      if (eid != null && loc != null) {
        push(i, "both_locators", "element_id 与 inline_locator 二选一（§7.2 line 393）："
          + "两个都给了，运行时不知道听谁的");
      } else if (eid == null && loc == null) {
        push(i, "missing_element_ref", t + " 需要定位目标：选一个元素库元素，"
          + "或用 inline_locator 就地定位");
      } else if (eid == null) {
        const prob = locatorProblem(loc);
        if (prob) push(i, "bad_locator", prob);
      }
    }

    // drag 的第二定位器（拖拽目标）：与主定位器同样的二选一 + 形状校验，同源函数。
    if (t === "drag") {
      const teid = step.target_element_id;
      const tloc = step.target_locator;
      if (teid != null && tloc != null) {
        push(i, "both_locators", "target_element_id 与 target_locator 二选一（拖拽目标与主定位器同规矩）："
          + "两个都给了，运行时不知道听谁的");
      } else if (teid == null && tloc == null) {
        push(i, "missing_element_ref", "drag 需要拖拽目标：选一个元素库元素，"
          + "或用 target_locator 就地定位（源用 element_id/inline_locator，"
          + "目标用 target_element_id/target_locator）");
      } else if (teid == null) {
        const prob = locatorProblem(tloc, "target_locator");
        if (prob) push(i, "bad_locator", prob);
      }
    }

    // switch_frame 的条件定位器：input="top" 回主文档（不需要定位器），否则必须给。
    if (t === "switch_frame" && !isToTop(step.input)
      && step.element_id == null && step.inline_locator == null) {
      push(i, "missing_element_ref", "switch_frame 需要定位要进入的 iframe 元素"
        + "（选元素库元素或 inline_locator 就地定位）；想回主文档把 input 填 top");
    }

    if (t === "wait_for") {
      const ws = step.wait_state;
      if (typeof ws !== "string" || !(WAIT_STATES as readonly string[]).includes(ws)) {
        push(i, "bad_wait_state", "wait_for 必须有 wait_state（等待状态）："
          + WAIT_STATES.join(" / ") + "；实际是 " + JSON.stringify(ws ?? null));
      }
    }

    if (t === "extract") {
      const et = step.extract_type;
      if (typeof et !== "string" || !(EXTRACT_TYPES as readonly string[]).includes(et)) {
        push(i, "bad_extract_type", "extract 必须有 extract_type（提取类型）："
          + EXTRACT_TYPES.join(" / ") + "；实际是 " + JSON.stringify(et ?? null));
      } else if ((EXTRACT_LOCATOR_TYPES as readonly string[]).includes(et)) {
        const eid = step.element_id;
        const loc = step.inline_locator;
        if (eid != null && loc != null) {
          push(i, "both_locators", "element_id 与 inline_locator 二选一（extract 同规矩）："
            + "两个都给了，运行时不知道听谁的");
        } else if (eid == null && loc == null) {
          push(i, "missing_element_ref", "extract 的 extract_type=" + et
            + " 需要定位目标：选一个元素库元素，或用 inline_locator 就地定位");
        } else if (eid == null) {
          const prob = locatorProblem(loc);
          if (prob) push(i, "bad_locator", prob);
        }
        if (et === "attr" && !nonEmptyStr(step.input)) {
          push(i, "missing_input", "extract 的 extract_type=attr 必须在 input 填属性名");
        }
      }
      const svEx = step.save_var;
      if (!nonEmptyStr(svEx)) {
        push(i, "missing_save_var", "extract 必须有 save_var：提取结果要存进的变量名"
          + "（后续命令用 ${变量名} 引用）");
      } else if (!(typeof svEx === "string" && SAVE_VAR_RE.test(svEx))) {
        push(i, "bad_save_var", "save_var " + JSON.stringify(svEx) + " 不是合法变量名");
      }
    }

    if (t === "set_window_size" && nonEmptyStr(step.input)) {
      const rawSz = step.input as string;
      const mSz = WINDOW_SIZE_RE.exec(rawSz);
      if (!mSz || parseInt(mSz[1], 10) <= 0 || parseInt(mSz[2], 10) <= 0) {
        push(i, "bad_window_size", "set_window_size 的 input 必须是 宽x高（正整数像素，"
          + "如 1280x720），实际是 " + JSON.stringify(rawSz));
      }
    }

    const tm = step.timeout_ms;
    if (tm != null && !(isPlainInt(tm) && (tm as number) > 0)) {
      push(i, "bad_timeout", "timeout_ms 给了就必须是正整数毫秒（§7.2 示例 10000），实际是 "
        + JSON.stringify(tm));
    }

    const sv = step.save_var;
    if (sv != null && !(typeof sv === "string" && SAVE_VAR_RE.test(sv))) {
      push(i, "bad_save_var", "save_var " + JSON.stringify(sv) + " 不是合法变量名："
        + "只能是字母/数字/下划线，且不能以数字开头（get_text/get_attr/js/download 的结果要存进变量）");
    }

    // switch_window 可选指定窗口（0 起整数或 last）；不填=最后打开的窗口。
    if (t === "switch_window") {
      const w = step.input;
      if (w != null && w !== "last" && !(isPlainInt(w) && (w as number) >= 0)) {
        push(i, "bad_switch_window", "switch_window 的 input 给窗口序号（0 起整数）"
          + "或 last（最后打开的窗口）；留空同 last。实际是 " + JSON.stringify(w));
      }
    }

    if (t === "if") {
      // 空 input 由 INPUT_REQUIRED 的 missing_input 统一报（if 在其表内）——这里只报分支长度。
      if (!isPlainPositiveInt(step.if_skip)) {
        push(i, "bad_if_skip", "if 必须有 if_skip（正整数）：条件不成立时跳过其后 if_skip 条命令"
          + "——这是扁平数组上的分支长度，N 条之后恢复执行。实际是 " + JSON.stringify(step.if_skip ?? null));
      }
    } else if (t === "loop") {
      if (loopCount(step.input) === null) {
        push(i, "bad_loop_count", "loop 的 input 是轮数：1-" + MAX_LOOP_COUNT
          + " 的整数（数字或纯数字串）。上限是防死循环写进库（每轮还要在整案时限预算内跑完），"
          + "大批量回放属于参数化场景，不归 UI 循环。实际是 " + JSON.stringify(step.input ?? null));
      }
      if (!isPlainPositiveInt(step.loop_body)) {
        push(i, "bad_loop_body", "loop 必须有 loop_body（正整数）：其后 loop_body 条命令构成循环体，"
          + "每轮顺序执行一遍。循环体内命令失败 = 中断整个循环并按 fail_fast 停案"
          + "（该条 optional=true 可豁免）。实际是 " + JSON.stringify(step.loop_body ?? null));
      }
    } else if (t === "else") {
      if (!isPlainPositiveInt(step.else_skip)) {
        push(i, "bad_else_skip", "else 必须有 else_skip（正整数）：否则分支的 else_skip 条命令"
          + "构成 else 体。实际是 " + JSON.stringify(step.else_skip ?? null));
      }
    } else if (t === "while" || t === "foreach") {
      if (!isPlainPositiveInt(step.loop_body)) {
        push(i, "bad_loop_body", t + " 必须有 loop_body（正整数）：其后 loop_body 条命令构成循环体，"
          + "每轮顺序执行一遍。实际是 " + JSON.stringify(step.loop_body ?? null));
      }
      if (t === "foreach") {
        const iv = step.save_var;
        if (!nonEmptyStr(iv)) {
          push(i, "missing_save_var", "foreach 必须有 save_var：当前项要存进的变量名"
            + "（循环体内用 ${变量名} 引用当前项）");
        } else if (!(typeof iv === "string" && SAVE_VAR_RE.test(iv))) {
          push(i, "bad_save_var", "foreach 的 save_var " + JSON.stringify(iv)
            + " 不是合法变量名：只能是字母/数字/下划线，且不能以数字开头");
        }
      }
    }

    if ((INPUT_REQUIRED as readonly string[]).includes(t) && !nonEmptyStr(step.input)) {
      push(i, "missing_input", t + " 必须有 input：" + ({
        input: "要知道往元素里填什么",
        key: "要知道按哪个键（如 Enter）",
        select: "要选哪个选项值",
        js: "要执行什么脚本",
        assert_text: "要断言什么文本",
        assert_title: "要断言什么标题",
        upload: "要知道上传哪个文件（执行机本地路径；远程 worker 模式下文件必须在 worker 机器上存在）",
        if: "要有条件表达式（如 ${count} == 3；不成立时跳过其后 if_skip 条命令）",
        assert_value: "要断言元素值等于什么",
        assert_in_text: "要断言元素文本包含什么",
        assert_not_in_text: "要断言元素文本不包含什么",
        assert_not_text: "要断言元素文本不等于什么",
        set_window_size: "要知道窗口大小，格式 宽x高（像素），如 1280x720",
        wait_url: "要知道等待 URL 包含的子串",
        while: "要有循环条件表达式（成立时重复执行其后 loop_body 条）",
        foreach: "要有数据源表达式（变量/JSON 数组/逗号分隔串），每项赋给 save_var 指定变量",
      } as Record<string, string>)[t]);
    }
  });
  validateControlSpans(steps, dicts, push);
  return issues;
}

/** 控制命令作用域区间的整体校验（后端 _validate_control_spans 的孪生）：
 *  区间不越界、命令不被两条控制流同时罩住、不嵌套、else 必须紧跟某个 if 分支末尾。 */
function validateControlSpans(
  steps: unknown[], dicts: [number, Record<string, unknown>][],
  push: (index: number, code: string, message: string) => void,
): void {
  const total = steps.length;
  const covered = new Map<number, [number, string]>();
  const byIndex = new Map<number, Record<string, unknown>>(dicts);
  for (const [i, step] of dicts) {
    const t = step.type as string;
    if (!(CONTROL_TYPES as readonly string[]).includes(t)) continue;
    const n = controlSpan(step);
    if (n === null) continue; // 逐条路径已报 bad_if_skip / bad_loop_body / bad_else_skip
    if (t === "else") {
      let attached = false;
      for (const [j, o] of byIndex) {
        const ks = o.if_skip;
        if (o.type === "if" && typeof ks === "number" && Number.isInteger(ks) && ks >= 1
          && j + 1 + ks === i) { attached = true; break; }
      }
      if (!attached) {
        push(i, "orphan_else", "else 必须紧跟在某个 if 的作用域之后（if 下标 + 1 + if_skip == else 下标）："
          + "没有归属 if 的否则分支执行顺序无法确定");
      }
    }
    if (i + n >= total) {
      const word = CONTROL_FIELD[t];
      push(i, "control_scope_overflow", t + " 的作用域越过用例末尾：" + word + "=" + n
        + " 要罩住第 " + (i + 1) + " 到 " + (i + n) + " 条，但全用例只有 " + total
        + " 条命令（下标从 0 起，本条命令在 " + i + " 位）");
      continue;
    }
    for (let j = i + 1; j <= i + n; j++) {
      const owner = covered.get(j);
      if (owner) {
        push(i, "control_scope_overlap", "第 " + j + " 条命令同时落在 " + owner[0] + " 位 "
          + owner[1] + " 和本条 " + t + " 的作用域里：扁平数组上的分支/循环体不许交叉，"
          + "执行顺序无法确定（要并行就拆成两条用例）");
        break;
      }
      covered.set(j, [i, t]);
      const target = steps[j];
      if (target && typeof target === "object" && !Array.isArray(target)) {
        const tt = (target as Record<string, unknown>).type;
        if (typeof tt === "string" && (CONTROL_TYPES as readonly string[]).includes(tt)) {
          push(i, "nested_control", "第 " + j + " 条是 " + tt + "，落在了本条 " + t
            + " 的作用域内：流程控制不嵌套（if/else/loop/while/foreach 之间互不嵌套）。理由：「一条命令一行 run_step_result」的"
            + "记账模型下，嵌套循环的轮数无法如实落账（内层每轮都会覆盖外层的行状态），宁可拒也不记糊");
        }
      }
    }
  }
}

// —— 行摘要（§11.4.12；前端的唯一真相，后端 summarize 是孪生）——

function short(x: unknown): string {
  return typeof x === "string" ? x : String(x);
}

function elementRef(step: Record<string, unknown>, names: Record<string, string>): string {
  const eid = step.element_id;
  if (typeof eid === "string" && eid !== "") {
    const name = names?.[eid];
    return typeof name === "string" && name !== "" ? name : "元素 " + eid;
  }
  const loc = step.inline_locator;
  if (loc && typeof loc === "object") {
    const l = loc as { type?: unknown; value?: unknown };
    return (typeof l.type === "string" ? l.type : "?") + ":" + (typeof l.value === "string" ? l.value : "?");
  }
  return "";
}

/** drag 目标段（后端 _target_ref 孪生）：target_element_id 优先，退回 target_locator。 */
function targetRef(step: Record<string, unknown>, names: Record<string, string>): string {
  const eid = step.target_element_id;
  if (typeof eid === "string" && eid !== "") {
    const name = names?.[eid];
    return typeof name === "string" && name !== "" ? name : "元素 " + eid;
  }
  const loc = step.target_locator;
  if (loc && typeof loc === "object") {
    const l = loc as { type?: unknown; value?: unknown };
    return (typeof l.type === "string" ? l.type : "?") + ":" + (typeof l.value === "string" ? l.value : "?");
  }
  return "";
}

/** 「命令名 + 关键参数摘要」。对任何输入都返回字符串，绝不抛。 */
export function summary(cmd: unknown, elementNames: Record<string, string>): string {
  if (!cmd || typeof cmd !== "object" || Array.isArray(cmd))
    return "命令（" + (Array.isArray(cmd) ? "array" : cmd === null ? "null" : typeof cmd) + "）";
  const step = cmd as Record<string, unknown>;
  const t = step.type;
  if (typeof t !== "string" || t === "") return "命令（未填类型）";
  const label = LABELS[t] ?? t;
  const hasLocator = step.element_id != null || step.inline_locator != null;
  if ((LOCATOR_REQUIRED as readonly string[]).includes(t) && !hasLocator)
    return label + " （未指定元素）";
  const obj = elementRef(step, elementNames);
  if (t === "input") return label + " " + short(step.input) + (obj ? " → " + obj : "");
  if (t === "sleep") return label + (step.input != null ? " " + short(step.input) + " ms" : " （未填）");
  if (["open", "assert_title", "assert_text", "wait_text", "key", "js", "select"].includes(t))
    return label + (step.input != null ? " " + short(step.input) : " （未填）");
  if (t === "wait_element") return label + " " + (obj || "（未指定元素）");
  if (t === "get_text" || t === "get_attr") {
    const sv = step.save_var;
    return label + " " + (obj || "（未指定元素）")
      + (typeof sv === "string" && sv !== "" ? " → $" + sv : "");
  }
  if (t === "scroll") return label + (step.input != null ? " " + short(step.input) : "");
  // —— G05 新增/解锁（与后端 summarize 的分支逐字同串）——
  if (t === "drag")
    return label + " " + (obj || "（未指定源）") + " → " + (targetRef(step, elementNames) || "（未指定目标）");
  if (t === "upload") return label + " " + short(step.input) + (obj ? " → " + obj : "");
  if (t === "download") {
    const sv = step.save_var;
    return label + " " + (obj || "（未指定元素）")
      + (typeof sv === "string" && sv !== "" ? " → $" + sv : "");
  }
  if (t === "switch_frame") {
    if (isToTop(step.input)) return label + " 回主文档";
    return label + " " + (obj || "（未指定元素）");
  }
  if (t === "switch_window") return label + (nonEmptyStr(step.input) ? " " + short(step.input) : " 最后窗口");
  if (t === "if") {
    const k = step.if_skip;
    return label + " " + short(step.input)
      + (typeof k === "number" && Number.isInteger(k) ? " 跳过 " + k + " 条" : "");
  }
  if (t === "loop") {
    const k = step.loop_body;
    return label + " " + short(step.input) + " 轮"
      + (typeof k === "number" && Number.isInteger(k) ? " × " + k + " 条" : "");
  }
  // —— 2026-12 对齐 MS：等待变体/扩展断言/提取/控制流 ——
  if (t === "wait_for") {
    const st = step.wait_state;
    return label + " " + (obj || "（未指定元素）")
      + (typeof st === "string" && st !== "" ? "（" + st + "）" : "（未指定状态）");
  }
  if (t === "wait_url" || t === "set_window_size") {
    return label + (step.input != null ? " " + short(step.input) : " （未填）");
  }
  if (t === "extract") {
    const et = step.extract_type;
    const sv = step.save_var;
    let head = label + " " + (typeof et === "string" && et !== "" ? et : "（未选类型）");
    if (typeof et === "string" && (EXTRACT_LOCATOR_TYPES as readonly string[]).includes(et) && obj) {
      head += " ← " + obj;
    }
    return head + (typeof sv === "string" && sv !== "" ? " → $" + sv : "");
  }
  if (["assert_value", "assert_in_text", "assert_not_in_text", "assert_not_text"].includes(t)) {
    return label + (step.input != null ? " " + short(step.input) : " （未填）");
  }
  if (t === "else") {
    const k = step.else_skip;
    return label + (typeof k === "number" && Number.isInteger(k) ? "跳过 " + k + " 条" : "");
  }
  if (t === "while") {
    const k = step.loop_body;
    return label + " " + short(step.input) + " 成立时循环"
      + (typeof k === "number" && Number.isInteger(k) ? " × " + k + " 条" : "");
  }
  if (t === "foreach") {
    const k = step.loop_body;
    const sv = step.save_var;
    return label + " " + short(step.input)
      + (typeof sv === "string" && sv !== "" ? " → $" + sv : "")
      + (typeof k === "number" && Number.isInteger(k) ? " × " + k + " 条" : "");
  }
  return label + (obj ? " " + obj : "");
}
