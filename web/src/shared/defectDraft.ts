// 「从别处带一段上下文去建缺陷」的中转（S-1 / D682 第 ③ 项：报告页失败步骤提缺陷）。
//
// 为什么走 sessionStorage 而不是查询串（同 agent/cards/previewLink.ts 的裁定，理由在这里
// 同样成立、而且更硬）：预填的正文是一条失败步骤的请求 / 响应 / 断言摘要，
// 响应体几百到几千字是常态。挂在 hash 路由的查询串上有三重坏处：
//   ① URL 长度上限（浏览器 ~2k 起不可靠，网关更早就截），截了就是正文静默缺一块；
//   ② URL 会进浏览器历史、地址栏、别人复制的链接里 —— 把一份可能含生产数据的响应体
//      抄进这些地方，不是分享现场，是漏数据；
//   ③ 抽屉关掉后那些字还在地址栏里，刷一次页面又能弹出同一份草稿，看着像 bug。
// sessionStorage 的语义正好是「本标签页、刷新存活、关标签页即焚」
// （与 layout/shellTabsStore.ts 选它的理由同一条）。
//
// 这里**没有** `from` 之类的来源标注字段：今天只有「执行现场」一种来源，抽屉要说的
// 「来自执行现场」由「有草稿」这件事本身就能讲清。等多一种来源再加判别位，
// 那时它有真实的分叉要管；现在加就是一支永远只走一条边的三元。
//
// 本模块不 import antd / react-router / store：拼文案这件事得能在 node 环境测（同
// api/debugPilot.ts 文件头那条前提 —— 一个 message.success 就够把纯逻辑单测炸在
// `document is not defined`）。
import { PILOT_ROW_LINE_CLIP, clipMarked, describeAssertRow } from "../api/debugPilot";
import { STEP_STATUSES, vocabMeta } from "./runVocab";

export type DefectDraft = {
  title: string;
  description: string;
  /** 指向哪一次执行（写入 `defect.source_run_id`）。 */
  source_run_id: string;
  /** 哪一步；报告页只带 row_no=0 的汇总步，所以行号恒 0（不是「未知」）。 */
  source_step_key: string;
  source_row_no: number;
};

/** 抽屉读草稿的结果。三态必须可分辨：「没带草稿来」和「带坏了」是两句不同的话，
 *  合成一句就会在真出问题时把人指向错误的方向（同 previewLink.ts 的 PreviewRead）。 */
export type DefectDraftRead =
  | { kind: "ok"; draft: DefectDraft }
  | { kind: "missing" }    // 没带草稿（从新建按钮进来的）/ 会话已过期被清
  | { kind: "corrupt" };   // 存的东西解析不出来，或必填字段不是预期形状

/** 只清自己这一条键，别整桶清：sessionStorage 里还住着页签状态与滚动位置。
 *  run 段的意义：同一标签页里从两份报告各提一份缺陷，互不覆盖。 */
export function defectDraftKey(runId: string): string {
  return "tp-defect-draft:" + runId;
}

/** 写入。返回 false = 这份草稿没存住（隐私模式下 setItem 会抛），
 *  调用方据此如实报错，**不许**假装草稿已就绪再让人跳过去撞空态。 */
export function writeDefectDraft(runId: string, draft: DefectDraft): boolean {
  try {
    sessionStorage.setItem(defectDraftKey(runId), JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}

/** 读后不删（读两次是 StrictMode 下 effect 双跑的正常形状，删要删在「用完了」那一刻）。 */
export function readDefectDraft(runId: string | null | undefined): DefectDraftRead {
  if (!runId) return { kind: "missing" };
  const raw = (() => {
    try {
      return sessionStorage.getItem(defectDraftKey(runId));
    } catch {
      // 隐私模式等环境读键直接抛 —— 与「没带草稿」同一口径的人话，页面不许白屏
      return null;
    }
  })();
  if (raw === null) return { kind: "missing" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: "corrupt" };
  }
  if (!parsed || typeof parsed !== "object") return { kind: "corrupt" };
  const d = parsed as Record<string, unknown>;
  // 必填判的是「能不能直接塞进输入框和 POST body」：标题 / 正文 / 指针缺任何一样，
  // 这张草稿都是残缺的，画半张不如说「带坏了」。
  if (typeof d.title !== "string" || typeof d.description !== "string"
    || typeof d.source_run_id !== "string" || d.source_run_id === ""
    || typeof d.source_step_key !== "string" || d.source_step_key === ""
    || typeof d.source_row_no !== "number") {
    return { kind: "corrupt" };
  }
  // 逐字段构造，不整体 cast：整体 cast 会把键里多出来的东西（上一个版本存的键、
  // 手工粘进控制台的对象）原样带进 POST body。
  return {
    kind: "ok",
    draft: {
      title: d.title, description: d.description,
      source_run_id: d.source_run_id, source_step_key: d.source_step_key,
      source_row_no: d.source_row_no,
    },
  };
}

/** 提交成功 / 抽屉被明确丢弃后清掉。清失败不报：那时候人已经不在这条路上了。 */
export function clearDefectDraft(runId: string | null | undefined): void {
  if (!runId) return;
  try {
    sessionStorage.removeItem(defectDraftKey(runId));
  } catch {
    /* 同上：存储不可用时本来也没有残留要清 */
  }
}

// ══════════════════ 草稿内容：一条失败步骤 → 标题 + 正文 ══════════════════
//
// 这一半的依赖面与文件头写明的前提一致：只用 api/debugPilot.ts 的三个纯件。
//
// 词表纪律：断言行**不另起话术**，直接复用 api/debugPilot.ts 的 describeAssertRow
// （`[败] 类型 路径 · 期望 … · 实际 …`）—— 同一份断言结果在「让 Pilot 分析」的草稿里
// 和在缺陷正文里长得一样，人才不会对得上号。它内部已按 PILOT_ROW_LINE_CLIP 逐行截断。

/** 标题总额上限。这条线三处同口径钉死：后端
 *  `backend/app/modules/defect/schemas.py` 的 `title: Field(max_length=255)`（超了直接 422）、
 *  `defect/models.py` 的 `String(255)`（库里存不下第 256 个字符）、
 *  表单输入框 `maxLength={255}`（同仓另一处引用这条线的是 api/defect.ts 的 nextCopyTitle）。
 *  草稿是**预填**，人在保存前看得见输入框但看不见这条线是怎么算的 —— 所以必须在生成时就合规，
 *  不许留一条「打开抽屉就是一条保存不了的标题」的路。 */
const TITLE_MAX = 255;

/** 标题里步骤名的额度。步骤名列宽是 `run_step_result.subject_name` 的 String(200)
 *  （execution/models.py），比 255 大，所以必须自己截 —— 否则一个长步骤名就能把
 *  「状态」与「报错」两句全挤出去（实测过一次：400 字的步骤名把前缀本身都顶掉了）。
 *  取 80：足够认出一串中文步骤名，又给后面的状态词与报错留出余量。 */
const DRAFT_STEP_CLIP = 80;

/** 标题里那段报错的额度：255 − 「【」−步骤名 80 − 空格 − 状态词（最长 4 字）−「】」− 空格 ≈ 165，
 *  取 120 留足余量，超限部分由 clipMarked 明说少了多少（不截断说明就是拿半句话冒充整句）。 */
export const DRAFT_ERROR_CLIP = 120;

/** 草稿正文里响应体的额度。断言条数没有上限（用户配多少条就有多少行），
 *  所以正文总额无法先算出来；响应体先按这一档取，整段再由下面的正文兜底截断。
 *  取值依据：本仓唯一的同类先例是 api/debugPilot.ts 的 PILOT_BODY_CLIP = 19500，
 *  那是为了塞进 `MessageIn.content max_length=20000`；缺陷正文的列是
 *  `Text`（`defect/models.py:132`，无长度上限），但把一整份报文原样搬进缺陷正文
 *  对**读缺陷的人**是噪声不是证据 —— 按一屏可读的上限取 8000，并同样留截断标记。 */
export const DRAFT_BODY_CLIP = 8000;

/** 草稿正文的整体上限（响应体之外的段也可能被几十条断言顶穿）。 */
export const DRAFT_MAX = 12000;

export interface DraftStepInput {
  /** 报告页只递 row_no=0 的汇总步（口径同 failedTopKeys），行号原样带进指针。 */
  step_key: string;
  row_no: number;
  status: string;
  /** 步骤名快照（`run_step_result.subject_name`，可空：老数据与容器节点没这个名字）。 */
  subject_name: string | null;
}

export interface DraftRunInput {
  id: string;
  subject_name: string;
  status: string;
  env_name?: string | null;
}

/** detail 里拼草稿用得上的四样；取未知形状一律先判类型，缺键是常态不是异常。 */
export interface DraftDetailInput {
  request?: unknown; response?: unknown; assertions?: unknown; error?: unknown;
}

/** 「这一步压根没有明细」时正文里那一句。为什么需要单独一句而不是让各行自己省略：
 *  `report_step_detail` 对**已归档**的步骤返回 detail=null（保留期把 body 抖掉了，
 *  引用面还在 —— backend/app/modules/execution/report_services.py:438-449），
 *  而「没有断言行」在正文里长得和「有断言但没带出来」一模一样。
 *  读缺陷的人需要知道的是**为什么这块是空的**，不是自己猜（同执行现场卡
 *  「现场已过保留期」不许画假空的那条口径）。 */
const NO_DETAIL_LINE = "步骤明细已过保留期或未取到，这份草稿只带得出指针与报告链接（下方现场报告）。";

/** 状态码：`detail.response` 是 handlers.py 的 `_response_view()`，键是 **status**。 */
function respStatus(response: unknown): number | null {
  if (!response || typeof response !== "object") return null;
  const s = (response as Record<string, unknown>).status;
  return typeof s === "number" ? s : null;
}

/** 响应体逐字（带截断标记）；二进制正文后端给的是 body=null（execution/core.py 的
 *  非文本分支），那时如实说没有，不拿 headers 凑一段假的。 */
function bodyOf(response: unknown): string | null {
  if (!response || typeof response !== "object") return null;
  const b = (response as Record<string, unknown>).body;
  return typeof b === "string" && b !== "" ? b : null;
}

function requestLine(request: unknown): string | null {
  if (!request || typeof request !== "object") return null;
  const r = request as Record<string, unknown>;
  const m = typeof r.method === "string" ? r.method : null;
  const u = typeof r.url === "string" ? r.url : null;
  if (!m && !u) return null;
  return clipMarked([m ?? "", u ?? ""].filter((x) => x !== "").join(" "), PILOT_ROW_LINE_CLIP);
}

/** 一行「哪一步没过」的中文：**直接取 STEP_STATUSES 的 label**（fail → 断言失败、
 *  error → 请求失败），不在这里另写一份句子 —— 词表纪律（CLAUDE.md「词表/枚举进 shared，
 *  不在页面里各写一份」）要求展示词只有一份，手抄的那份一定会漂。
 *  表外值由 vocabMeta 回落成原码（宁可生码，不可撒谎）；本函数的调用方只在
 *  fail / error 两步上出现，所以正常路径永远是那两个词。 */
export function stepFailPhrase(status: string): string {
  return vocabMeta(STEP_STATUSES, status).label;
}

/**
 * 失败步骤 → 缺陷草稿。逐段「宁缺不编」：没值就整行省略（同 buildDebugPilotDraft 的纪律）。
 *
 * 正文刻意**不是**「完整报文」：完整报文的家在报告页，草稿的第一行就带报告链接，
 * 这里只带「够判断 + 够复述」的那一段（断言差异 + 请求行 + 状态码 + 一段响应体）。
 */
export function buildStepDefectDraft(
  run: DraftRunInput, step: DraftStepInput, detail: DraftDetailInput,
): DefectDraft {
  const phrase = stepFailPhrase(step.status);
  // 标题里的步骤名先裁：`subject_name` 列宽 String(200) > 255，不裁的话一个长步骤名
  // 会把后面的状态词与报错全挤掉（连「【」都留不住），标题就成了半截括号。
  const rawName = step.subject_name && step.subject_name !== "" ? step.subject_name : "某一步";
  const stepName = clipTail(rawName, DRAFT_STEP_CLIP);
  const asserts = Array.isArray(detail.assertions) ? (detail.assertions as Row[]) : [];
  const bad = asserts.filter((a) => !a?.passed);
  const err = typeof detail.error === "string" && detail.error !== "" ? detail.error : null;
  const status = respStatus(detail.response);
  const req = requestLine(detail.request);

  // 标题 = 「【哪一步 没过的方式】+ 报错原文」。报错原文最能认出同一个问题，所以排第一顺位；
  // 三段各自有额度（见 TITLE_MAX / DRAFT_STEP_CLIP / DRAFT_ERROR_CLIP 上方的算术），
  // 拼出来必然 ≤255，故这里不再整体截一次 —— 整体截会把结尾的省略号切在半句话上。
  // 兜底 clipTail 仍然包着：万一将来有人放宽上面某个额度，也是截断而不是让后端 422。
  const title = clipTail(
    "【" + stepName + " " + phrase + "】" + (err ? " " + clipTail(err, DRAFT_ERROR_CLIP) : ""),
    TITLE_MAX,
  );

  const lines: string[] = [
    "从执行报告里提的缺陷，现场如下。",
    "",
    "运行对象：" + run.subject_name,
    "运行 ID：" + run.id,
  ];
  if (run.env_name) lines.push("环境：" + run.env_name);
  // 正文里给**没裁过**的步骤名（Text 列不卡长度）：人在标题里看到省略号时，正文有全名。
  lines.push("步骤：" + rawName + "（" + step.step_key + "，状态 " + phrase
    + (step.row_no > 0 ? "，数据集第 " + step.row_no + " 行" : "") + "）");
  // 没有任何可带的现场证据时明说一句（见 NO_DETAIL_LINE 上方：归档步 detail=null）。
  // 判的是「四样证据一样都没有」，不是「断言数组为空」—— 有请求行或报错而断言为空是真形状
  // （HTTP 404 那种失败没配断言），那种情况各行照常逐段出现，不需要这句解释。
  if (!req && status === null && !err && asserts.length === 0) {
    lines.push(NO_DETAIL_LINE);
  }
  if (req) lines.push("请求：" + req);
  if (status !== null) lines.push("状态码：" + status);
  if (err) lines.push("报错：" + clipMarked(err, PILOT_ROW_LINE_CLIP));
  if (asserts.length > 0) {
    lines.push("", "断言结果（共 " + asserts.length + " 条，其中 " + bad.length + " 条未通过）：");
    asserts.forEach((a, i) => lines.push((i + 1) + ". " + describeAssertRow(a ?? {})));
  }
  const body = bodyOf(detail.response);
  if (body !== null) {
    lines.push("", "响应体：");
    lines.push(clipMarked(body, DRAFT_BODY_CLIP));
  }
  lines.push("", "现场报告：#" + reportHashUrl(run.id));
  const draft = lines.join("\n");
  // 整体兜底：断言条数无上限，几十条断言能把正文顶穿。截断必须说明少了多少，
  // 不说明就是拿一段截断的正文冒充完整正文（§13 纪律 1）。
  if (draft.length <= DRAFT_MAX) return {
    title, description: draft,
    source_run_id: run.id, source_step_key: step.step_key, source_row_no: step.row_no,
  };
  const note = "\n…（正文超限，末尾内容未带入：" + (draft.length - DRAFT_MAX) + " 字符，全文见上面的报告链接）";
  return {
    title, description: draft.slice(0, DRAFT_MAX) + note,
    source_run_id: run.id, source_step_key: step.step_key, source_row_no: step.row_no,
  };
}

/** 报告页的站内地址（hash 路由）：草稿会被贴进聊天/工单，`#/` 形态才粘得走。 */
export function reportHashUrl(runId: string): string {
  return "/reports/" + encodeURIComponent(runId);
}

/** 截到 max 并以单个「…」留痕。**为什么不用 clipMarked**：clipMarked 的说明句本身
 *  会让结果比 max 更长（正文里那没问题，正文另有 DRAFT_MAX 整体兜底），而标题的 255
 *  是后端硬门，超一个字符就是 422。被切掉的字数在正文里逐字写着（断言与响应体都在正文），
 *  所以标题这里不需要重复一遍「少了多少」。max ≤ 1 时整段就是一个省略号，不返回负长度切片。 */
function clipTail(s: string, max: number): string {
  if (s.length <= max) return s;
  return max <= 1 ? "…" : s.slice(0, max - 1) + "…";
}

type Row = Record<string, unknown>;

