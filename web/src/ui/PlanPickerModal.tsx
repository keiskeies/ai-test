// F-11：在**对象那一侧**把用例挂进测试计划 —— 场景 / UI / ADB 三张列表的批量菜单共用这一个弹窗。
//
// 为什么要有它：此前「挂进计划」只能从计划那一侧发起（计划详情 → 加关联，
// `pages/planDetail/linkPicker.tsx`）。用户在场景列表勾了 20 个场景，得切走、找到那个计划、
// 进去、再把这 20 个找回来 —— 主线反了。这个弹窗反过来问「挂到哪」：对象已经选好，只选一个计划。
//
// 弹窗自己不读全局身份：三张列表各自把 `patternsForProject(...)` 的结果传进来（`perms` prop），
// 所以 `ui/` 下没有组件偷偷认识 `../auth/store`（`ui/AutomationLinkPicker.tsx` 接受 `linkedIds`
// 而不自己查，同一个口径）。组件内只发两类请求：计划清单 + 环境清单，都在下面各自的 gate 里。
//
// 单选计划的理由（本仓第一处 radio 表格，所以把话写在组件里）：
// 批量 = N 条对象 × 1 个计划。放开多选就得到「N 条 × M 个计划」的部分失败 ——
// 第 3 条在 A 计划挂上了、在 B 计划被挡（已在计划中），toast 怎么写都是谎：
// 一句「成功 1 条失败 1 条」分不清是哪一条在哪个计划上失败。
// 后端契约也是单 plan_id（PlanLinkBatchCreateIn），多选自始至终没有对应的端点。
import { useEffect, useState } from "react";
import { Alert, Button, Select, Space, Spin, Table, Tag, Tooltip, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table/interface";
import { ApiErr, get } from "../api/client";
import { planApi } from "../api/plan";
import type { PlanRow } from "../api/plan";
import type { EnvRow, Page } from "../api/api";
import { can } from "../auth/perms";
import { PLAN_SUBJECT_TYPES, vocabMeta } from "../shared/runVocab";
import { columnsScrollX } from "../shared/listFilters";
import { fmtTime } from "../shared/timefmt";
import { ListPager } from "../shared/listPagination";
import EmptyState from "./EmptyState";
import ModalShell from "./ModalShell";
import ScrollArea from "./ScrollArea";
import { SELECT_COL_WIDTH } from "./useRowSelect";
// ENV_INHERIT 复用计划侧那份（pages/planDetail/cells.tsx:30），不写第二份「沿用默认」——
// 那句话是要与 linkPicker / linksTab 逐字同形的口径句，抄一份就早晚分叉。
import { ENV_INHERIT } from "../pages/planDetail/cells";

// 跳过原因的词表：后端只给码（reason 四值，`backend/app/modules/testplan/schemas.py` 的
// `PLAN_LINK_SKIP_REASONS`），人话在前端这一处出，不散进 onClick。
// 查不到就原样输出原码（`vocabMeta` 同一条纪律：把没见过的东西演成「认识的话」是说谎，
// 渲染生码才诚实且可诊断）。
// subject_disabled 是第四支，不是笔误：后端刻意不把「已停用」并进 subject_missing ——
// 停用是能改回来的状态，报成「对象不存在」等于把还能启用的东西说成数据没了
// （单条版对同一件事说的是另一句 409，见 api/plan.ts 的 PlanLinkBatchAddOut 注释）。
const SKIP_REASONS: Record<string, { label: string }> = {
  already_linked: { label: "已在计划中" },
  subject_missing: { label: "对象不存在或不属于本项目" },
  duplicate_in_request: { label: "本次提交里重复" },
  subject_disabled: { label: "已停用，先在用例里启用" },
};

/** skipped[] 按 reason 分组成一句话：`2 条已在计划中、1 条本次提交里重复`。
 *  不列 subject_id —— 那批 id 用户刚亲手勾过，uuid 铺在 toast 里只读不认；
 *  detail（后端原话）也不进 toast：一句话装不下 M 条原话，要看细节的人去计划详情
 *  的关联列表看真挂上了哪几条。
 *  查表兜底手写 `?? reason`（不借 vocabMeta：那一份的返回形状带 Tag 的 color，
 *  跳过原因只是 toast 里的一段文字，不画徽标，塞个用不上的 color 字段只会让人以为有）。 */
export function groupSkipped(skipped: Array<{ reason: string }>): string {
  const counts = new Map<string, number>();
  for (const s of skipped) counts.set(s.reason, (counts.get(s.reason) ?? 0) + 1);
  return [...counts.entries()]
    .map(([reason, n]) => `${n} 条${SKIP_REASONS[reason]?.label ?? reason}`)
    .join("、");
}

/** 计划起止一格两值。两个都缺才画 `—`；只缺一个说缺的那个（「结束未填」），
 *  不画 `2026-11-01 ~ —` 那种看起来像渲染坏了的形状。
 *  日期轴走 `fmtTime(..., { seconds: false })` 再截到天：本仓时间口径只有一处真相
 *  （`shared/timefmt.ts`），这里不手写 `toLocaleDateString()` —— 那会把 UTC 钟点当本地钟点，
 *  scenes.tsx 更新时间列那句注释记的就是这笔学费（早 8 小时）。 */
export function plannedRange(r: PlanRow): string {
  const a = fmtTime(r.planned_start, { seconds: false });
  const b = fmtTime(r.planned_end, { seconds: false });
  if (!a && !b) return "—";
  if (!a) return `结束 ${b!.slice(0, 10)}`;
  if (!b) return `开始 ${a.slice(0, 10)} · 结束未填`;
  return `${a.slice(0, 10)} ~ ${b.slice(0, 10)}`;
}

export interface PlanPickerModalProps {
  open: boolean;
  projectId: string;
  /** 当前项目的生效权限模式（页面用 `patternsForProject(project, user?.is_system_admin)` 现算）。
   *  弹窗只从这份模式判 `testplan:plan:read`（要不要拉清单）与 `env:config:read`（要不要摆 env 栏）。 */
  perms: string[];
  /** 这一批对象的类型（`scenario` / `ui_case` / `adb_case`），只用来在标题里说清在挂什么。
   *  中文名查既有的 `PLAN_SUBJECT_TYPES` —— 本文件**不新建任何 subject 常量**：
   *  那份抄本与后端 PLAN_LINK_SUBJECT_TYPES 的对表门在 `shared/subjectVocab.contract.test.ts`，
   *  再抄一份 = 第四份抄本，后端加值时没人红。 */
  subjectType: string;
  /** 待挂入的对象 id。页面给的永远是**具体 id**（跨页「选择所有数据」在前端实体化，
   *  上限 MAX_SELECT_ALL=500 与后端 max_length=500 天然同尺），所以这里不收筛选条件。 */
  subjectIds: string[];
  /** 「这批是全选筛出来的」：只影响标题里的说法，不改变送出去的 payload。 */
  scope?: "page" | "all";
  onClose: () => void;
  /** 挂上了至少一条之后回调（N = 真挂上的条数）。页面在这里清选择 + reload ——
   *  不清选择的话用户下一次点批量会以为没挂上、再挂一遍，然后挨一句「已在计划中」。 */
  onDone: (createdCount: number, planName: string) => void;
  /** 提交中/提交结束上报（页面据此把批量菜单 `busy` 置起再落下，防连点二次提交）。
   *  弹窗自己拥有 submit，页面观察不到，所以由这里上报而不是让页面猜一个 busy。 */
  onSubmittingChange?: (busy: boolean) => void;
  /** 测试锚点前缀（三张列表各带自己的名字，如 `scene` / `ui-case` / `adb-case`）。 */
  testId?: string;
}

export default function PlanPickerModal({
  open, projectId, perms, subjectType, subjectIds, scope = "page",
  onClose, onDone, onSubmittingChange, testId = "plan-pick",
}: PlanPickerModalProps) {
  const [rows, setRows] = useState<PlanRow[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [current, setCurrent] = useState(1);
  // 50 = 后端 PlanListIn 的 size 默认（pages/plans.tsx 同一句理由：起步不钳不漂）。
  const [pageSize, setPageSize] = useState(50);
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  /** 「重试」的信号量：页码没变时靠它让取数 effect 再跑一次。 */
  const [retryTick, setRetryTick] = useState(0);
  const [picked, setPicked] = useState<PlanRow | null>(null);
  const [envId, setEnvId] = useState<string | undefined>(undefined);
  const [envs, setEnvs] = useState<EnvRow[]>([]);
  const [envsError, setEnvsError] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const canReadPlans = can(perms, "testplan:plan:read");
  const canEnvRead = can(perms, "env:config:read");
  const subjectLabel = vocabMeta(PLAN_SUBJECT_TYPES, subjectType).label;

  // 每次打开把上一次的选中/环境/页码/错误全部清掉：留着「上一次选的那个计划」去按这一批
  // 是另一个 bug 的源头（和 AutomationLinkPicker 不换 resetKey 会留着上一类勾选同形）。
  // 刻意**不**依赖 subjectIds —— 提交部分失败后弹窗保持打开，那时数组不该重置状态。
  useEffect(() => {
    if (!open) return;
    setPicked(null); setEnvId(undefined);
    setCurrent(1); setListError(null); setSubmitError(null);
  }, [open]);

  // 计划清单：只在真的打开、且读得动计划时发（没读位就是不请求，全站口径）。
  useEffect(() => {
    if (!open || !canReadPlans) return;
    let dead = false;
    setLoading(true);
    setListError(null);
    planApi.list({ project_id: projectId, current, size: pageSize }).then(
      (r) => {
        if (dead) return;
        setRows(r.items);
        // total 只从响应来，永不由 items.length 客户端现攒；缺键 → null → ListPager 整块不渲染。
        setTotal(r.total ?? null);
      },
      (e: unknown) => {
        if (dead) return;
        setRows([]); setTotal(null);
        setListError(e instanceof ApiErr ? e.message : "计划清单没取到");
      },
    ).finally(() => { if (!dead) setLoading(false); });
    return () => { dead = true; };
  }, [open, canReadPlans, projectId, current, pageSize, retryTick]);

  // 环境清单只在「真的会摆 env 控件」时发（口径逐字仿 pages/planDetail/linksTab.tsx 的 gate）：
  // 缺 env:config:read 就不摆下拉、也就不该有这条请求。
  useEffect(() => {
    if (!open || !canEnvRead) return;
    let dead = false;
    void (async () => {
      try {
        const r = await get<Page<EnvRow>>(
          "/envs?project_id=" + encodeURIComponent(projectId) + "&size=200", { silent: true });
        if (dead) return;
        setEnvs(r.items); setEnvsError(false);
      } catch {
        if (dead) return;
        setEnvs([]); setEnvsError(true);
      }
    })();
    return () => { dead = true; };
  }, [open, canEnvRead, projectId]);

  const columns: ColumnsType<PlanRow> = [
    // 行级锚点一律带 `row.id`（口径同 ui/reportColumns.tsx 的 cellId：「锚点在 render 里才
    // 拿得到行，在列定义层算锚点等于宣布这一列每行同一个 id —— 那是重复的 DOM id，不是锚点」）。
    // 不带行标识的话渲染 N 行就有 N 个同名 testid，e2e 只能钉住「表里随便有一行」，
    // 逐行可寻址能力整个失去。单例锚点（-submit / -list-error / -none …）不带后缀。
    // 名称列不给 width：columnsScrollX 把「剩下的那一截」全给唯一没宽度的列
    // （shared/listFilters.ts 的 columnsScrollX），这一列自己吃掉弹窗富余宽度。
    // 列集 = 名称/状态/责任人/计划起止（本车道裁定）：不做「所属项目」列（弹窗是项目内的，
    // 每条都说同一句话 = 占宽度的噪音），不做实际起止两列（挂入这一步不消费实际时间，
    // 计划没跑时那两列全列「—」= 用 4 列宽换一句「还没跑」）。
    { title: "名称", dataIndex: "name", key: "name",
      render: (v: string, r) => (
        <Typography.Text className="tp-text-sm" ellipsis={{ tooltip: v }}
          data-testid={testId + "-plan-name-" + r.id}>
          {v || "（没有名字）"}
        </Typography.Text>) },
    // 状态列只画 PlanRow 真有的东西：archived（真实布尔列）。
    // 不许在这里拼「未开始/进行中/已完成」—— 库里没那一列，_plan_display 现算只从
    // GET /plans/{id}/status 出口给，逐行拉就是 N+1 请求 + 给列表编一个它没给过的数
    // （api/plan.ts 的 list 注释原文）。拿不到的就不画：未归档那一格是 `—` + 一句为什么。
    { title: "状态", key: "status", width: 96, render: (_: unknown, r) => (r.archived
      ? <Tooltip title="已归档，不能再挂入用例（归档是终态，没有反归档这条路）">
        <Tag color="orange" data-testid={testId + "-archived-" + r.id}>已归档</Tag>
      </Tooltip>
      : <Tooltip title="计划列表不返回展示态，这一格只回答归档与否">
        <Typography.Text type="secondary" data-testid={testId + "-archived-" + r.id}>—</Typography.Text>
      </Tooltip>) },
    { title: "责任人", dataIndex: "owner_name", key: "owner_name", width: 110, ellipsis: true,
      render: (v: string | null | undefined, r) => (v
        ? <span data-testid={testId + "-owner-" + r.id}>{v}</span>
        : <Typography.Text type="secondary" data-testid={testId + "-owner-" + r.id}>—</Typography.Text>) },
    { title: "计划起止", key: "planned", width: 220,
      render: (_: unknown, r) => (
        <Typography.Text className="tp-text-sm" data-testid={testId + "-planned-" + r.id}>
          {plannedRange(r)}
        </Typography.Text>) },
  ];
  // 表宽现算，不写死（scrollX.contract.test.ts 对全站的要求）：写死的数字在窄屏上不缩，
  // 溢出照旧。勾选列（这里是 radio 列）是 antd 自己加宽度的，不写进这笔账就会挤爆名称列。
  const scrollX = columnsScrollX(columns, SELECT_COL_WIDTH, 160);

  async function submit(): Promise<void> {
    if (!picked || subjectIds.length === 0) return;
    setSubmitting(true);
    onSubmittingChange?.(true);
    setSubmitError(null);
    try {
      // 没选环境就**整个省略 env_id 这个键**（逐字仿 linkPicker.tsx 的 submit）：
      // 省略 = 后端逐条抄对象自己的默认环境；发 null 是另一回事。
      const body: Parameters<typeof planApi.batchAddLinks>[1] = {
        project_id: projectId,
        plan_id: picked.id,
        subject_type: subjectType,
        subject_ids: subjectIds,
      };
      if (envId) body.env_id = envId;
      const out = await planApi.batchAddLinks(picked.id, body);
      const created = out.created;
      const skipped = out.skipped ?? [];
      const planName = picked.name;
      if (created > 0 && skipped.length === 0) {
        message.success(`已把 ${created} 条挂入计划「${planName}」`);
        onDone(created, planName);
      } else if (created > 0) {
        // 部分成功：说清几条挂上、几条没挂上及原因，然后关窗（挂上的那些已经落库了）。
        message.warning(`已挂入 ${created} 条，${skipped.length} 条没挂上：${groupSkipped(skipped)}`);
        onDone(created, planName);
      } else if (skipped.length > 0) {
        // 一条都没挂上 → 弹窗**不关**：结果不该被丢在已关闭的弹窗后面，
        // 用户要的就是就地换个计划或换批选择。
        message.warning(`一条都没挂上：${groupSkipped(skipped)}`);
      } else {
        // created=0 且 skipped=0：契约产不出这个形状，出现了就不许静默成功。
        setSubmitError("后端没有回应结果，请刷新后到计划里确认");
      }
    } catch (e: unknown) {
      // client 已经 toast 过；原地再留一条是把「为什么弹窗还开着」说在同一屏上
      // （createLink 撞 409 的 toast + 原地双报先例）。归档计划的 409 already_archived
      // 是终态，那句原话比任何翻译都有用。
      setSubmitError(e instanceof ApiErr ? e.message : "提交失败");
    } finally {
      setSubmitting(false);
      onSubmittingChange?.(false);
    }
  }

  const listEmpty = loading && rows.length === 0
    // 首帧不说「没有」：请求还在路上就说没有，是替一个还没回来的答案下结论
    // （口径同 ui/AutomationLinkPicker.tsx 的 locale.emptyText，也同本页 plan-picker-loading）。
    ? <Spin size="small" data-testid={testId + "-loading"} />
    : !canReadPlans
      // 三态不混用：无权限说「看不到」并给位名（那是用户拿去找管理员的话），不是「没有」。
      // variant="locked" 与 first/filtered 的区别由 EmptyState 自己画（锁形、不暗示重试）。
      ? <EmptyState compact variant="locked" title="看不到这个项目的测试计划"
        desc={"需要 testplan:plan:read 才能列出计划。缺这枚位时这里一条都不列——"
          + "这不代表项目里没有计划。"}
        testId={testId + "-empty"} />
      // 「这个项目还没有测试计划」是查完之后的答案，而「建一个计划」不在这个弹窗的职责里
      // （本轮裁定：不做「去新建计划」跳转——弹窗的任务是选已有计划；且跳转目标必须被
      // app.tsx 路由表接住，那是 navTargets 门管的事）。没有可能就地按的钮就不摆假钮，
      // 所以这一格是说明文字而不是 EmptyState first —— 形状照
      // ui/AutomationLinkPicker.tsx 给「查完之后的答案」那一站的先例。
      : <Typography.Text type="secondary" className="tp-text-sm" data-testid={testId + "-none"}>
        这个项目还没有测试计划。计划要先建好才有得选——建完回到这里就能把这一批挂进去。
      </Typography.Text>;

  // size 的账写在旁边（本仓规矩：数字要有依据）。这张表自己声明的最小表宽 =
  // 勾选列 32 + 名称底线 160 + 状态 96 + 责任人 110 + 计划起止 220 = **618**
  // （columnsScrollX 现算；真浏览器实测渲染成 658，因为名称列拿到的是 200 而非底线 160）。
  // md=640 扣掉弹窗内边距后放不下 ⇒ 「计划起止」这一列在任何视口都得横向滚动才看得见，
  // 而它是用户挑计划的判据之一，藏在滚动后面不成立 ⇒ 与全站其余带表弹窗同用 lg
  // （caseReviews / mock / modelConfig / performanceReports… 都是 size="lg"）。
  // 实测（.tmp/p41-f11.mjs，改动前后各跑一次，两档视口）：
  //   改前 md：1024 档 tableOver=116、可放 542 < 需 658；640 档 over=132 ⇒ 计划起止那列被藏住
  //   改后 lg：1024 档 over=0、可放 742 ≥ 658 ✅；640 档仍 over=132 —— 但 640 **在本仓支持范围外**
  //   （全站最窄支持档是 1024：styles.css `@media (min-width: 1024px)`、门禁 TIERS=[1680,1440,1280]），
  //   antd Modal 的 max-width 会把弹窗夹回屏内（两档 modalInViewport 都 true），不会撑破页面。
  return (
    <ModalShell open={open} onCancel={onClose} size="lg" centered destroyOnHidden
      title={subjectIds.length + " 条" + subjectLabel
        + (scope === "all" ? "（当前筛选下的全部）" : "") + "挂到哪个计划"}
      desc="单选一个计划。"
      footer={(
        <>
          <Button data-testid={testId + "-cancel"} onClick={onClose}>取消</Button>
          <Button type="primary" loading={submitting} disabled={!picked}
            data-testid={testId + "-submit"} onClick={() => void submit()}>
            挂入计划
          </Button>
        </>
      )}>
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        {listError && (
          // 取不到 ≠ 没有：错误态说「没取到」并给重试，空态说「还没有」并说怎么创建。
          <Alert type="error" showIcon data-testid={testId + "-list-error"}
            message="计划清单没取到" description={listError}
            action={<Button size="small" data-testid={testId + "-list-retry"}
              onClick={() => { setListError(null); setRetryTick((n) => n + 1); }}>
              重试
            </Button>} />
        )}
        {!listError && (
          // 局部滚动走 ScrollArea（C0）：上限 + 渐隐 + 滚动阴影，不手写 maxHeight/overflow
          // （用法同 linkPicker.tsx 的可关联对象清单）。
          <ScrollArea testId={testId + "-list"} label="计划清单" maxHeight={320}>
            <Table<PlanRow> rowKey="id" size="small" columns={columns} dataSource={rows}
              pagination={false} scroll={{ x: scrollX }}
              locale={{ emptyText: listEmpty }}
              data-testid={testId + "-table"}
              // 单选（radio）。已归档不可选并把原因写在行上（不是只灰不给话）：
              // 后端 409 already_archived 是终态、没有反归档端点，这是「永久挂不进」，
              // 不是「暂时不能选」——所以话说成永久的。
              rowSelection={{ type: "radio", selectedRowKeys: picked ? [picked.id] : [],
                getCheckboxProps: (r) => (r.archived
                  ? { disabled: true, title: "已归档，不能再挂入用例" }
                  : {}),
                onChange: (_keys, selectedRows) => setPicked(selectedRows[0] ?? null) }}
              // 点行=选中是省一次精确点 radio 的手感；归档行不接这个 onClick（否则
              // 「灰了但点得动」比灰掉更让人困惑）。
              onRow={(r) => (r.archived ? {} : { onClick: () => setPicked(r) })} />
          </ScrollArea>
        )}
        <div>
          <Typography.Text strong>执行环境覆盖（可选）</Typography.Text>
          {canEnvRead ? (
            <Select data-testid={testId + "-env"} allowClear style={{ width: "100%" }}
              value={envId}
              placeholder={envsError ? "环境清单没取到（可刷新页面重试）" : "不选 = " + ENV_INHERIT}
              onChange={(v: string | undefined) => setEnvId(v)}
              options={envs.map((e) => ({ value: e.id, label: e.name }))} />
          ) : (
            // 缺 env:config:read：不摆一个永远空的假下拉；不覆盖 = 后端抄对象默认。
            // 这句与 linkPicker.tsx 的缺位说明逐字同形（同一件事在两个入口不能说两种话）。
            <Typography.Text className="tp-text-sm" type="secondary" style={{ display: "block" }}
              data-testid={testId + "-env-note"}>
              没有 env:config:read 权限，这里不提供环境覆盖——挂入后沿用对象自己的默认环境。
            </Typography.Text>
          )}
        </div>
        {/* 「共 N 条」只在 N 来自服务端 total 时出现；缺 total 连这句带 pager 都不画 ——
            这条判据本来就由 ListPager 自己实现（`shared/listPagination.tsx`：total 为 null 整块不
            渲染，有值时经 antd `showTotal` 印「共 N 条」）。这里原先**又自己写了一遍同一句**，
            于是同一行出现两次「共 2 条」（真浏览器实测 640 与 1024 两档都双写：
            `.tmp/p41-f11.mjs`）。手写那份的 `data-testid` 全站零引用（grep 过 src/ e2e/ scripts/），
            一并去掉；句子一个字没改，只是不再由本组件负责画 —— 与本仓「一句话只有一个出处」
            同向（`shared/listPagination.tsx` 头部就是为这件事写的）。 */}
        {total != null && (
          <ListPager current={current} pageSize={pageSize} total={total}
            onPage={setCurrent} onPageSize={(s) => { setPageSize(s); setCurrent(1); }} />
        )}
        {submitError && (
          <Alert type="error" showIcon data-testid={testId + "-submit-error"}
            message="后端拒绝（原话回显）" description={submitError} />
        )}
      </Space>
    </ModalShell>
  );
}
