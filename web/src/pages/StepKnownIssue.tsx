// D682 ⑤「标记为已知问题」的**这一行的控件**（S-1）：一颗钮 +（标过之后）一条说明 + 树里一枚徽标。
//
// 判断住在 `./knownIssueState`（纯模块、有单测），本文件只画；权限位那一层（`api:run:update`
// 缺位 ⇒ 整颗钮不渲染）住在宿主 `reportDetail.tsx`，与「提缺陷」那颗钮同处、同一口径 ——
// 写入口隐藏不是禁用（`uiCaseDetail.tsx:13` 那条纪律），而它由宿主判是因为宿主才拿着 perms。
//
// ## 为什么标过之后是「一条说明」而不是一个弹窗
//
// 后端存的是一句人话 + 谁在什么时候认的，不是一份需要并排看的资料（那是隔壁
// 「上次成功对照」弹窗的活）。而且标过之后这条结论**必须第一眼可见**：标记最要紧的读者是
// 下一个打开这份报告的人，他要立刻看到「这一步的失败有人认过了、为什么认」，
// 而不是先去点一颗钮才知道。所以：没标 ⇒ 只有钮；标过 ⇒ 说明直接摆出来。
//
// ## 为什么撤销不叫「删除」，也不做二次确认
//
// 后端那条腿是 `effect="destructive"` 的 DELETE（删这一行），但用户做的事是**撤销自己的认定**，
// 不是删数据 —— 措辞跟着用户的动词走（同「取消收藏」不叫「删除收藏关系」）。
// 它可撤销、可重标，两边都幂等（后端由 tests/test_d682_step_known_issue.py ④⑤ 钉住），
// 为一个随时能反悔的动作插一道「确定吗？」，是把确认成本摊给每一次正确使用。
// 同时这里也**不写**「撤销后这次失败重新计入通过率」那种话：后端从来没动过通过率与执行状态
// （业主 2026-12-15 裁「新列不改口径」），写了就是假的因果，会教坏读的人。
import { useEffect, useState } from "react";
import { Alert, Button, Input, Space, Tag, Tooltip, Typography, message } from "antd";
import { BookmarkOutlined, CloseOutlined } from "../ui/icons";
import ModalShell from "../ui/ModalShell";
import { reportApi, type StepKnownIssue } from "../api/report";
import { ApiErr } from "../api/client";
import { fmtTime } from "../shared/timefmt";
import { badgeTooltip, knownIssueKey, marksForStep, noteOverflow, stepAcceptsKnownIssue } from "./knownIssueState";

/** 把错误信封翻成人话。只认 `code`，不去正则匹配中文 message（同 reportDetail.tsx:93 的
 *  `stepFailureOf` 口径：中文句子改一个字就让判据失效）。
 *  这里只多认 `archived` 一种：明细已过保留期时后端拒标记（409），而它的下一步动作与
 *  「你没指对」完全不同 —— 前者是「这一步标不了了」，后者是「这一步本来没明细」。 */
function failureText(e: unknown): string {
  if (e instanceof ApiErr && e.code === "archived") {
    return "这一步的明细已过报告保留期，标不上了";
  }
  return e instanceof ApiErr ? e.message : "操作失败，请稍后重试";
}

/** 谁标的 · 什么时候。姓名优先；查不到姓名时显示「操作人已不在」而不是把 id 顶上来 ——
 *  这一格是给人读的，后端也是同一口径（id 留在数据里，不许在界面上冒充名字）。 */
function markerLine(m: StepKnownIssue): string {
  return (m.marked_by_name ?? "操作人已不在")
    + (m.marked_at ? " · " + (fmtTime(m.marked_at) ?? m.marked_at) : "");
}

/** 标 / 销这一行的已知问题标记。`mark` 由宿主从报告载荷的 `known_issues` 查表后传进来：
 *  真相只有那一份，标/销成功后宿主重拉报告 ⇒ 这颗钮、右栏说明、左树徽标同时换态，
 *  不会出现「右栏说标了、树里没徽标」这种两处各说一套的界面。 */
export default function StepKnownIssueToggle({ projectId, runId, stepKey, rowNo, selected, canWrite, mark, onApplied }: {
  projectId: string;
  runId: string;
  stepKey: string;
  rowNo?: number;
  /** 选中的那一步（报告页的 activeStep0）——「这一步没过」要看它的状态。 */
  selected: { status: string } | null;
  /** 持不持写位（`api:run:update`）。缺位时**写入口不渲染**（隐藏不是禁用），但已标的说明
   *  照样画出来：那一格的读者是「下一个打开报告的人」，他没有写权限也需要知道有人认过了。
   *  三态里「没权限」与「没标过」是两句话，所以这里也不许在无权限时画一句「没人标过」。 */
  canWrite: boolean;
  mark?: StepKnownIssue;
  /** 写成功之后把这一行交回宿主（撤销 = 交回 null）。宿主把它并进 `report.known_issues`，
   *  于是这颗钮、右栏说明、左树徽标同时换态，不会出现「右栏说标了、树里没徽标」。
   *
   *  为什么是**并进响应**而不是重拉一次报告：两个写端点的出参（后端 `KnownIssueOut`）
   *  带的字段与读面的那一行逐字相同（step_key / row_no / note / marked_by / marked_by_name /
   *  marked_at），再拉一次是花一个请求去取已经握在手里的东西。而更硬的理由是副作用：
   *  重拉会换掉 `report.summary_graph` 的对象引用，`reportDetail.tsx:392` 那条
   *  「引用变了才灌画布」的守卫因此必然放行 ⇒ `setActive(null)` ⇒ **人刚标完，右栏的选中步
   *  就没了**。那是用一次刷新换来一个看得见的毛病。 */
  onApplied: (stepKey: string, rowNo: number, row: StepKnownIssue | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  // 三态而不是「字符串 + 一个 open 布尔」：少一个能说谎的组合（开着但没值）。
  // undefined = 表单没开；"" = 开着且还没写。
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const [err, setErr] = useState<string | null>(null);

  // 换一步就丢掉没提交的那段话：否则在 A 步打了一半会跟着人到 B 步，被当成 B 步的说明提交上去。
  useEffect(() => { setDraft(undefined); setErr(null); }, [stepKey, rowNo]);

  const marked = !!mark;
  const tooLong = noteOverflow(draft ?? "");
  const canSubmit = draft !== undefined && !tooLong;
  // 三条判据，各自独立 —— 混成一条就会出「看不见」或「点不动还说不出为什么」：
  // · **新建**标记：持写位 + 这一步没过。通过 / 跳过 / 误报的步骤没有失败可认
  //   （桶复用后端那条，见 `knownIssueState.stepAcceptsKnownIssue`）。
  // · **改 / 撤**已有的标记：持写位 + 标过。**不再看这一步现在是什么状态**，两条理由：
  //   ① 后端两条腿都不校验步骤状态（`_assert_step_exists` 只查行在不在，撤销腿连这个都不查
  //      —— 清掉一条孤儿标记永远是好事），界面比后端更严就是凭空多出一条没人能解释的规则；
  //   ② 标记与「这一步现在没过」本来就是两件事：标记可以打在数据集的某一行上（那个坐标与
  //      缺陷指针同形），而折叠后的节点行显示的是归并状态。若把「现在显示为通过」当成不能改，
  //      就留下一条谁也去不掉、谁也改不了的标记 —— 那正是这个功能最坏的残留状态。
  // · **读**那条说明：只要标过就画。事实存在就得读得到，与这一步什么状态、看的人有没有
  //   写权限都无关（三态纪律里「没权限」与「没这回事」是两句话）。
  const canMark = canWrite && stepAcceptsKnownIssue(selected);
  const canEdit = canWrite && marked;

  // 一块都不画的唯一情形：既不能新建，也没有已经标好的事实要说。
  // 这条 return 在所有 hooks 之后，不违反 hook 规则。
  if (!canMark && !marked) return null;

  const close = () => { setDraft(undefined); setErr(null); };

  const submit = async () => {
    if (draft === undefined || tooLong) return;
    const note = draft.trim() === "" ? null : draft;
    setBusy(true);
    try {
      const out = await reportApi.markKnownIssue({
        project_id: projectId, run_id: runId, step_key: stepKey, row_no: rowNo, note,
      });
      close();
      message.success(marked ? "已更新这一步的已知问题说明" : "已标为已知问题（通过率与执行状态不变）");
      onApplied(out.step_key, out.row_no, {
        step_key: out.step_key, row_no: out.row_no, note: out.note,
        marked_by: out.marked_by ?? "", marked_by_name: out.marked_by_name, marked_at: out.marked_at,
      });
    } catch (e: unknown) {
      // client 已经 toast 过后端原话；这里只把表单留在原地（关掉等于让人重打一遍）
      setErr(failureText(e));
    } finally { setBusy(false); }
  };

  const clear = async () => {
    setBusy(true);
    try {
      const out = await reportApi.clearKnownIssue({
        project_id: projectId, run_id: runId, step_key: stepKey, row_no: rowNo,
      });
      message.success("已撤销这一步的已知问题标记");
      onApplied(out.step_key, out.row_no, null);
    } catch {
      /* client 已 toast */
    } finally { setBusy(false); }
  };

  return (
    <Space direction="vertical" size={6} style={{ width: "100%" }} data-testid="report-step-known-issue"
      data-marked={marked} data-key={knownIssueKey(stepKey, rowNo)}>
      {mark ? (
        // 已标：整块走 warning 色 —— 与运行级报错 Alert（error）、flaky 徽标（orange Tag）
        // 在同一列里可能同时出现，同色就把「这句话是谁说的」抹平了。
        //
        // 备注进 description、不进 message：message 槽只留固定三个词的标题，正文与
        // 署名/时间一起进 description（块级、正常换行、占满卡宽）。
        // 理由是在真浏览器里量的（1680×915，408px 详情卡）：把这条不限长的备注挪进
        // message 槽，它与「已知问题」是**上下堆叠**（该槽 `.ant-alert-message` 算出来
        // 是 display:block，antd 5.29.3 也压根没有 `.ant-alert-title` 这个类），
        // 标题本身仍是正常的 64×20 横排 —— 不会竖排。所以这里防的不是挤压，而是
        // 「标题槽被塞进正文」这个语义错位 + description 自带 ant-alert-with-description
        // 的换行与留白。注释曾写过「message 是 flex、改回去会竖排」，那是没量就下的结论，
        // 已按实测改掉；再挪之前请重量，别信任何一侧的推理。
        <Alert type="warning" showIcon data-testid="report-step-known-issue-note"
          message="已知问题"
          description={
            <Space direction="vertical" size={4} style={{ width: "100%" }}>
              {mark.note ? (
                <Typography.Paragraph className="tp-text-sm"
                  style={{ marginBottom: 0 }} data-testid="report-step-known-issue-text">
                  {mark.note}
                </Typography.Paragraph>
              ) : (
                <Typography.Text className="tp-text-sm" type="secondary">没写说明</Typography.Text>
              )}
              <Space size={6} wrap style={{ width: "100%", justifyContent: "space-between" }}>
                <Typography.Text className="tp-text-xs" type="secondary"
                  data-testid="report-step-known-issue-by">
                  {markerLine(mark)}
                </Typography.Text>
                <Space size={4}>
                  {/* 已标这一支的两个写入口同一条判据（canEdit = 持写位 + 标过），
                      与「这一步现在没过」无关 —— 理由见上面那段。
                      只读角色看到的是**一句没有按钮的结论**，而不是两颗点不动的钮：
                      写入口隐藏不是禁用。 */}
                  {canEdit && (
                    <>
                      <Button size="small" type="text" loading={busy} data-testid="report-step-known-issue-edit"
                        onClick={() => setDraft(mark.note ?? "")}>
                        改说明
                      </Button>
                      <Tooltip title="撤销的只是这条认定。这次执行的结果与通过率本来就没被它改过，所以没有东西要回滚">
                        {/* 外层 span：antd 5.29.3 的 disabled <button> 不吃 mouseEnter（本页另两颗钮同注释） */}
                        <span style={{ display: "inline-block" }}>
                          <Button size="small" type="text" loading={busy} data-testid="report-step-known-issue-clear"
                            icon={<CloseOutlined />} onClick={clear}>
                            撤销
                          </Button>
                        </span>
                      </Tooltip>
                    </>
                  )}
                </Space>
              </Space>
            </Space>
          } />
      ) : (
        <Tooltip title="这一步的失败我们已经知道：记一句谁认的、为什么认（只加这一条说明，通过率与执行状态都不动）">
          <Button size="small" icon={<BookmarkOutlined />} loading={busy}
            data-testid="report-step-known-issue-open" onClick={() => setDraft("")}>
            标记为已知问题
          </Button>
        </Tooltip>
      )}
      {draft !== undefined && (
        <ModalShell open size="sm" centered destroyOnHidden
          title={marked ? "改这一步的已知问题说明" : "标记为已知问题"}
          onCancel={close} data-testid="report-step-known-issue-modal"
          footer={
            <Space>
              <Button onClick={close}>取消</Button>
              {/* 超长时不让人提交，也不静默截断（后端同一立场：422 而不是砍掉尾巴）。
                  输入框不给 maxLength：给了就把「你超了 37 字」这条信息藏起来，
                  只剩一个说不清为什么点不动的确定钮。 */}
              <Button type="primary" loading={busy} disabled={!canSubmit} data-testid="report-step-known-issue-ok"
                onClick={() => void submit()}>
                {marked ? "保存" : "标记"}
              </Button>
            </Space>
          }>
          <Typography.Paragraph type="secondary" className="tp-text-sm">
            只记一句「这一步的失败我们认了」和为什么认。通过率、执行状态、误报判定都不会因此改变
            —— 它是一句给人看的话，不是把这条失败从统计里抹掉的开关。
          </Typography.Paragraph>
          <Input.TextArea rows={3} value={draft} autoFocus
            data-testid="report-step-known-issue-note-input"
            placeholder="例：第三方网关偶发 500，已提工单 OPS-77，非本系统缺陷"
            onChange={(e) => setDraft(e.target.value)} />
          {tooLong && (
            <Typography.Paragraph type="danger" className="tp-text-sm"
              style={{ marginTop: 6, marginBottom: 0 }} data-testid="report-step-known-issue-overflow">
              {tooLong}
            </Typography.Paragraph>
          )}
          {err && (
            <Alert type="error" showIcon style={{ marginTop: 8 }}
              data-testid="report-step-known-issue-error" message={err} />
          )}
        </ModalShell>
      )}
    </Space>
  );
}

/** 左树那枚小徽标。为什么树里也要有：那棵树是这一页的**导航**，人扫它是为了决定先看哪一步，
 *  而「这一步已经有人认过了」正是决定顺序的信息 —— 只在右栏说的话，等于要求他逐步点进去才知道。
 *  入参是这一步的**全部**标记（含数据集行级的那些），理由写在 `knownIssueState.marksForStep`。
 *  颜色选 purple：状态徽标占了 green/orange/red/gold/default（`shared/runVocab.STEP_STATUSES`），
 *  purple 在这一列里没有别的用途（全仓它只出现在「单步重跑」与「全继承」两处，都不在这里）。
 *  位置在状态 Tag 之前：先说「这个不用再查了」，再说它当时是什么结果。 */
export function StepKnownIssueBadge({ rows, stepKey }: { rows: readonly StepKnownIssue[]; stepKey: string }) {
  const marks = marksForStep(rows, stepKey);
  if (marks.length === 0) return null;
  return (
    <Tooltip title={badgeTooltip(marks)}>
      <Tag color="purple" style={{ marginInlineEnd: 0 }} data-testid="report-step-known-badge">已知</Tag>
    </Tooltip>
  );
}
