// D682 ⑤「标记为已知问题」的判断腿（S-1）。版式在 `StepKnownIssue.tsx`，这里只答四个问题：
// 这一步现在标着吗 / 那颗钮该不该出现 / 它该说什么 / 树里那枚徽标该说哪句。
//
// 抽成纯模块的理由与 `reportDetailState.ts` 同一条：这几条是可达性与文案口径，不是样式。
// 留在 JSX 的三元里就只能靠 DOM 猜，抽出来之后每个分支都能直接喂数据断言
// （见 `knownIssueState.test.ts`）。
//
// ## 为什么「已标过」还让点（不置灰、不隐藏）
//
// 点第二下在后端是**改备注**（幂等，`marked_by` / `marked_at` 保持最早那个人），不是叠一条、
// 也不是 409。所以「已经标了」不是一种不可用状态，而是「这句话还想再说一遍 / 补一句」的入口。
// 反过来办的后果：标了之后想补一句「已提工单 OPS-77」就没地方可补 —— 而先标掉、回头补说明
// 正是这个功能在告警刷屏里的真实用法。后端把重复标记判成幂等改备注的理由写在
// `execution/compare_services.py` 的 `run_step_known_issue_mark` 上，两边走同一条语义。
//
// ## 为什么只对 fail / error 开放
//
// 复用 `reportDetailState.RERUN_STEP_STATUSES`（镜像后端 `scenario/services.py:1518` 的
// `_RERUN_RERUNNABLE = ("fail","error")`），**不另抄一份** `{"fail","error"}`：那是「这一步没过」
// 这个桶在后端的唯一出处，抄第二份就是下一次「一边改了另一边没改」的现场
// （`defectEntryAvailability` 复用它的理由同一条）。
//
// 这条限制不是形式主义，是「已知问题」这四个字的语义：它认的是**这一步的失败**。
// 通过的步骤没有失败可认，标上去的行还照样显示在报告上 —— 一个永远解释不通的徽标。
// `fake_error`（误报）也排除：那一步已被误报规则判成「不是缺陷」，再认一次是重复记录，
// 而且那件事没有操作人可留（判定是规则做的，不是人做的）。
//
// ## 为什么**不**看单步明细的加载态
//
// 隔壁「提缺陷」要等明细（草稿的断言差异来自明细），这条不等：标记写的只有
// (run_id, step_key, row_no) + 一句人话，明细在不在都妨碍不了这句话成立。
// 跟着抄一条 loading 门，就得到一颗在取数期间莫名点不亮、取完自己变亮的钮。

import type { StepKnownIssue } from "../api/report";
import { RERUN_STEP_STATUSES } from "./reportDetailState";

/** 「这一步现在标着吗」的查表键。标记按 (step_key, row_no) 精确寻址（后端复合 PK 的右两列）；
 *  row_no 缺省算 0 —— 那是节点汇总行，也是 `report_get` 折叠后唯一带出来的行号。 */
export function knownIssueKey(stepKey: string, rowNo?: number): string {
  return stepKey + ":" + (rowNo ?? 0);
}

/** 报告载荷里这一行号对应的标记（没有 = undefined，不是 null：调用方要的是「有没有」）。 */
export function markAt(rows: readonly StepKnownIssue[], stepKey: string, rowNo?: number):
  StepKnownIssue | undefined {
  return rows.find((r) => knownIssueKey(r.step_key, r.row_no) === knownIssueKey(stepKey, rowNo));
}

/** 同一个步骤、**任意行号**的标记（树里那枚徽标用它）。
 *
 *  为什么要按 step_key 收而不按 (step_key, 0)：报告页只写 row_no=0（树与右栏都只有折叠后的
 *  节点行），但后端允许标到数据集的某一行（那个坐标与缺陷指针同形，`report_step_detail`
 *  也真能按 row_no 取到那一行）。API 标出来的 row_no>0 若在界面上无处显示，就等于
 *  「有人认过了，但这份报告上看不出来」——那正是这个功能最不该出的错。 */
export function marksForStep(rows: readonly StepKnownIssue[], stepKey: string): StepKnownIssue[] {
  return rows.filter((r) => r.step_key === stepKey)
    .slice()
    .sort((a, b) => a.row_no - b.row_no);
}

/** 树里那枚「已知」徽标的 Tooltip。一条时说那一条，多条时如实说有几行 —— 不把三行压成一句
 *  「已标过」（压掉了就没人知道还有两行被认过，而那是他要不要再看一眼的判断材料）。 */
export function badgeTooltip(marks: readonly StepKnownIssue[]): string {
  const one = (m: StepKnownIssue) => {
    const where = m.row_no > 0 ? "第 " + m.row_no + " 行" : "这一步";
    const who = m.marked_by_name ?? "操作人已不在";
    return where + (m.note ? "：" + m.note : "（没写说明）") + " ——" + who;
  };
  if (marks.length === 0) return "已标为已知问题";
  if (marks.length === 1) return one(marks[0]);
  return "这一步有 " + marks.length + " 行被认成已知问题：" + marks.map(one).join("；");
}

/** 这一步值不值得**新建**一条标记（写权限那一层不在这里 —— 它要的是权限表，这里要的是
 *  「这一步没过」，两件事混成一个入参就会有人只传其中一个）。
 *
 *  返回一个布尔而不是 `{ hidden; reason }`：没有「渲染了但点不动」那一档。
 *  这条判断的唯一依据是选中步的状态（不需要等任何取数），所以永远说不出「为什么现在不能点」
 *  —— 说不出原因的门就不该画出来让人猜，直接不画（同 D421 那笔「420px 空转侧栏」的账：
 *  报告页大部分步骤是通过的，每行挂一颗永远点不亮的钮比少一颗更吵）。 */
export function stepAcceptsKnownIssue(selected: { status: string } | null): boolean {
  return !!selected && RERUN_STEP_STATUSES.has(selected.status);
}

/** 备注长度上限。**与后端 `compare_services.NOTE_MAX_CHARS` 逐字同一个数**：改了这边不改那边，
 *  后果是「界面让人打完、后端整段退回」。上限的出处写在后端那个常量旁边
 *  （挡的是把整段排查记录灌进标记 —— 那该写在缺陷单上，缺陷单才有正文与附件）。 */
export const NOTE_MAX_CHARS = 2000;

/** 超长了要说哪句话；没超长返回 null。不静默截断（后端 422 也不截断：截断是偷偷改人写的话）。 */
export function noteOverflow(note: string): string | null {
  return note.length > NOTE_MAX_CHARS
    ? "这条说明最多 " + NOTE_MAX_CHARS + " 字，现在有 " + note.length
      + " 字 —— 太长的排查记录请写进缺陷单，那里才有正文和附件"
    : null;
}
