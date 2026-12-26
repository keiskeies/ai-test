// F-4：功能用例详情的「关联测试用例」卡（D292 建卡，本轮补成计划验收描述的样子）。
//
// 这张卡此前是个半成品：只有「类型 / 对象 / 操作」三列、「解除」点一下就删、
// 「关联」要人手敲 `subject_id` 字符串、`catch { setItems([]) }`（原 :27-29）把请求失败
// 画成「还没有关联」——四条口径一条都不成立（详见计划 §0 的对账表）。本轮修的就是这些。
//
// 「选对象」的弹窗独立成件（`./AutomationLinkPicker`）：本卡认「关联关系」，
// 那一件只认「挑几条某类资产出来」，两件事各自测试。
//
// 两处对计划验收项的**有意偏离**，都写在这里而不是埋在实现细节里：
// 1. **计划写「状态」列，这里画的是「最近执行」而不是对象状态。** 四类对象的「状态」语义
//    各不相同（接口/UI/ADB 用例有 `enabled`、scenario 有 `status`、回收态是另一字段），
//    而 `AutomationLinkOut`（`functional/schemas.py:520-527`）一个都不带——列表端点是
//    `functional/services.py:1795-1822` 现查对象表回填 `subject_name`，没有回填状态。
//    与其编一个取不到的字段，不如老实给一个取得到的事实：合并成一列，列名就叫「最近执行」。
// 2. **「打开」四类里，`api_case` 那一条跳的是 `/api?def=…&tab=case&case=…` 而不是
//    计划 §4 测试项写的 `/api-cases` 前缀**：`src/pages/apiCases.tsx` 只是 `ApiCaseView`
//    的壳，不读任何 query 参数，跳过去等于把人丢进一整页用例里让他自己找（裁定全文见
//    本文件 `open()` 的注释）。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { Button, Modal, Space, Table, Tag, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table/interface";
import { ApiErr, get } from "../api/client";
import { functionalApi, type AutomationLink } from "../api/functional";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { PLAN_SUBJECT_TYPES, STATUSES, SUBJECT_TYPES, vocabMeta } from "../shared/runVocab";
import { fmtTime } from "../shared/timefmt";
import type { Page, RunRow } from "../api/api";
import EmptyState from "./EmptyState";
import RowActions from "./RowActions";
import AutomationLinkPicker, {
  READ_PERM, SUBJECTS, linkErrText, type AutomationSubjectType,
} from "./AutomationLinkPicker";

/** 徽标分片宽度。依据抄 `pages/api.tsx:126`（同一口径的先例，那张卡的行徽标走的就是
 *  `GET /runs?…&size=1`，见其注释「每请求轻、请求数多」的容量锚点段）：本卡在详情页里，
 *  关联数量天然比列表页的 100 行档位小得多，取同一个 10 换「波次延迟 × 行数」与
 *  「瞬时并发」的同一平衡点，不重新发明一套。 */
const RUN_BADGE_CHUNK = 10;

/** 「最近执行」一格可能落的四种态，互斥（同 `api.tsx` 徽标的三态 + 派生 pending）：
 *  - `pending`：这一行还没被任何完整批次覆盖，值取数中——画「正在取最近结果」。
 *  - `none`：请求成功、`items` 为空——这四类对象都有真实写入点，「没有 run 记录」就是真没跑过。
 *  - `unknown`：请求失败——画「没取到」而不是「未执行」，否则是拿失败冒充一个数据结论。
 *  - 有值：`status` 是 `runVocab.STATUSES` 的键（查不到原样输出，不编中文）。 */
type RunCell = { none: true } | { unknown: true } | { status: string; at: string | null };
type RunCells = Record<string, RunCell>;

/** 「有结果」那一支：状态词 + 时刻。状态词查不到词表时由 `vocabMeta` 原样输出码值
 *  （宁可生码，不可编中文，见 `shared/runVocab.ts` 表头）。 */
function RunTag({ subjectId, cell }: { subjectId: string; cell: { status: string; at: string | null } }) {
  const m = vocabMeta(STATUSES, cell.status);
  return (
    <Space direction="vertical" size={0}>
      <Tag color={m.color} data-testid={`auto-link-run-tag-${subjectId}`}>{m.label}</Tag>
      {cell.at && fmtTime(cell.at, { seconds: false }) && (
        <Typography.Text type="secondary" className="tp-text-xs">{fmtTime(cell.at, { seconds: false })}</Typography.Text>
      )}
    </Space>
  );
}

export default function AutomationLinks({ projectId, caseId, canEdit, onCount }: {
  projectId: string; caseId: string; canEdit: boolean;
  // D1063：把「关联测试用例」的条数回填给详情页的页签角标。null＝这次没取到，父级不画数字。
  onCount?: (n: number | null) => void;
}) {
  const nav = useNavigate();
  const { project, user } = useAuth();
  const perms = patternsForProject(project, user?.is_system_admin);

  const [items, setItems] = useState<AutomationLink[]>([]);
  const [failed, setFailed] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [picking, setPicking] = useState(false);
  const [runs, setRuns] = useState<RunCells>({});
  // 同 api.tsx 的 badgeDoneIds：最近一轮**完整跑完**的 subject_id 指纹（join 成串比较，
  // 不是内容比较——内容相同但换了关联对象，也要重新算一次 pending）。
  const [runDoneIds, setRunDoneIds] = useState<string | null>(null);
  // D1063：回调放进 ref，load 的依赖仍只认 projectId/caseId——否则父级每次渲染
  // 新建的回调会让 useCallback 变脸、useEffect 跟着重发请求。
  const onCountRef = useRef(onCount);
  onCountRef.current = onCount;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await functionalApi.automationLinks(projectId, caseId);
      setItems(r.items);
      setFailed(null);
      // D1063：角标只认服务端回的 total（与列表同一份回执），不拿本地 items 现算。
      onCountRef.current?.(r.total);
    } catch (e) {
      // 这里的 catch 曾经只写 `setItems([])`——把「请求挂了」画成「还没有关联」，
      // 是全卡最要紧的一处谎（`functionalApi.automationLinks` 不是 silent，但那句
      // 全局 toast 一闪而过，屏幕本身仍然说的是「没有」）。失败必须留在这张卡上可见。
      setItems([]);
      setFailed(e instanceof Error && e.message ? e.message : "关联列表没取到");
      // D1063：没取到就不画角标——不能把失败演成「0 条」。
      onCountRef.current?.(null);
    } finally {
      setLoading(false);
    }
  }, [projectId, caseId]);

  useEffect(() => { void load(); }, [load]);

  // 缺口⑤：perf_case 的结论写 `perf_run`、从不写 `run_record`（§173.2 / d340），而「最近执行」
  // 这一格只查 `/runs`（run_record）。给 perf_case 发这一发，结果恒为空 ⇒ 画「未执行」，
  // 那是把「这类对象不走这条执行轴」演成「它没跑过」——本仓最忌的谎。所以 perf_case 的行
  // 不进这批发起，那一格改画「—」并说明原因（见 last_run 列的 perf 分支）。
  const subjectIds = useMemo(() => items.filter((i) => i.subject_type !== "perf_case").map((i) => i.subject_id), [items]);
  const subjectIdKey = subjectIds.join(",");
  const runsPending = runDoneIds !== subjectIdKey;

  useEffect(() => {
    const ids = subjectIdKey ? subjectIdKey.split(",") : [];
    if (!ids.length) return;
    let cancelled = false;
    void (async () => {
      // 片内并发、片间串行；单行失败只落那一行的 unknown，不带崩同片兄弟行
      // ——形状照抄 `pages/api.tsx` 的徽标 effect（那段注释就是这个分片办法的出处）。
      for (let i = 0; i < ids.length; i += RUN_BADGE_CHUNK) {
        if (cancelled) return;
        const chunk = ids.slice(i, i + RUN_BADGE_CHUNK);
        await Promise.all(chunk.map(async (id) => {
          try {
            const r = await get<Page<RunRow>>("/runs?project_id=" + encodeURIComponent(projectId)
              + "&subject_id=" + encodeURIComponent(id) + "&size=1", { silent: true });
            if (cancelled) return;
            const last = r.items[0];
            setRuns((prev) => ({ ...prev, [id]: last
              ? { status: last.status, at: last.created_at ?? null }
              : { none: true } }));
          } catch {
            if (cancelled) return;
            setRuns((prev) => ({ ...prev, [id]: { unknown: true } }));
          }
        }));
      }
      if (!cancelled) setRunDoneIds(subjectIdKey);
    })();
    return () => { cancelled = true; };
    // subjectIdKey 而不是 subjectIds：effect 要的是「这批 id 变了没有」，
    // 数组每次渲染都是新引用，用它会像上面注释里说的那样每帧重跑。
  }, [subjectIdKey, projectId]);

  async function add(picks: Array<{ subjectType: AutomationSubjectType; subjectId: string; name: string }>): Promise<void> {
    setAdding(true);
    let okCount = 0;
    let lastErr = "";
    // 逐条 POST，不按「全成功才刷新」处理：部分成功是真会发生的（挑了 3 条，1 条撞 409），
    // 一次刷新把已经落库的那 2 条画出来才是真的，全部回滚重挑反而是丢工作。
    for (const p of picks) {
      try {
        await functionalApi.addAutomationLink(projectId, caseId, p.subjectType, p.subjectId);
        okCount += 1;
      } catch (e) {
        lastErr = linkErrText(e);
      }
    }
    setAdding(false);
    setPicking(false);
    await load(); // 以服务端回执为准，不做本地乐观插入（同 functionalCaseDetail.tsx:218 的口径）
    if (okCount > 0 && !lastErr) message.success(`已关联 ${okCount} 条`);
    else if (okCount > 0) message.warning(`已关联 ${okCount} 条，另有 1 条：${lastErr}`);
    else if (lastErr) message.error(lastErr);
  }

  function remove(linkId: string, name: string): void {
    Modal.confirm({
      centered: true,
      title: "解除这条关联？",
      content: `只断开「${name}」与本功能用例的关联，不删除那条对象本身。`,
      okText: "解除", cancelText: "取消",
      // testid 给 e2e 与单测用：解除是 destructive 写面，「点一下确认才发 DELETE」
      // 这条必须能被稳定地问到（同 adbCases.tsx:290 的 adb-case-del-ok 口径）。
      okButtonProps: { danger: true, "data-testid": "auto-link-del-ok" } as never,
      onOk: async () => {
        try {
          await functionalApi.deleteAutomationLink(projectId, caseId, linkId);
          await load(); // 同 add()：删除之后以服务端回执为准
          message.success("已解除关联");
        } catch (e) {
          message.error(e instanceof Error && e.message ? e.message : "解除失败");
        }
      },
    });
  }

  /** 「打开」——四个分支各自写一条**可见的字面量前缀**，不包进 helper：
   *  `navTargets.contract.test.ts` 只从 `nav("…")` 的字面量里抽目标再对账路由表，
   *  包一层就会让这几条目标在那条门的分子里隐身（门不会红，但没人再对账过它们）。
   *  四条前缀逐条核实自 `app.tsx` 的路由表：`api`（:153）/ `scene/:id`（:209）/
   *  `ui/cases/:id`（:246）/ `adb/cases/:id`（:258）。 */
  async function open(r: AutomationLink): Promise<void> {
    if (r.subject_type === "scenario") { nav("/scene/" + encodeURIComponent(r.subject_id)); return; }
    if (r.subject_type === "ui_case") { nav("/ui/cases/" + encodeURIComponent(r.subject_id)); return; }
    if (r.subject_type === "adb_case") { nav("/adb/cases/" + encodeURIComponent(r.subject_id)); return; }
    if (r.subject_type === "perf_case") {
      // 缺口⑤：性能用例**没有详情页路由**（app.tsx 只有 `/performance-cases` 列表页，:268），
      // 所以落点只能是列表页，不猜一个不存在的 `/performance-cases/:id`。MS 那边有用例详情页，
      // 本仓没有——这一条是「能跳就跳到最近的真页面」的诚实折中，不是深链。
      nav("/performance-cases"); return;
    }
    if (r.subject_type !== "api_case") {
      // 词表外 = 前后端词表漂移，不是「跳转失败」，也不能猜一个目的地——直说。
      message.warning(`暂不知道「${r.subject_name ?? r.subject_id}」这类对象该在哪里打开`);
      return;
    }
    // api_case 的深链需要 definition_id，而 AutomationLinkOut 不给（schemas.py:520-527）。
    // 「为了一个跳转多打一次请求」比「跳错地方让人自己找」便宜：
    // `/api-cases` 那一页（apiCases.tsx 只是 ApiCaseView 的壳）不读任何 query 参数，
    // 落点只能靠 `/api?def=…&tab=case&case=…` 这条深链（L-4 落地：api/CaseList.tsx 的
    // locateCaseId 认行、标行、滚过去，先例见 pages/api/ApiCaseView.tsx:181 的同款拼法）。
    try {
      const d = await functionalApi.apiCaseDefinition(projectId, r.subject_id);
      nav("/api?def=" + encodeURIComponent(d.definition_id)
        + "&tab=case&case=" + encodeURIComponent(r.subject_id));
    } catch (e) {
      // 403/404 不要跳到一个说不清在哪里的页面：保持原地，说清是哪种取不到。
      const denied = e instanceof ApiErr && (e.status === 403 || e.status === 404);
      message.warning(denied
        ? `「${r.subject_name ?? "这条用例"}」已经删了，或者你没有读它的权限`
        : (e instanceof Error && e.message ? e.message : "这条用例的归属取不到，先不跳"));
    }
  }

  const linkedIds = useMemo(() => new Set(items.map((i) => i.subject_id)), [items]);

  const columns: ColumnsType<AutomationLink> = [
    { title: "类型", dataIndex: "subject_type", key: "type", width: 110,
      // 中文名取自 shared/runVocab.ts 的 SUBJECT_TYPES（本文件此前自己抄了一份
      // TYPE_LABELS，那是第二份真相）。两份的唯一差别：api_case 这里写「接口用例」，
      // 共享词表写「用例」——差 2 个字（删掉「接口」二字，CLAUDE.md 口径纪律要求
      // 「不在页面里各写一份」，以 shared 那份为准）。
      // 缺口⑤：perf_case 不在 SUBJECT_TYPES（压测不写 run_record），它在叠加了功能/性能用例的
      // PLAN_SUBJECT_TYPES 里。先查叠加表、查无再回落基础表（其余四类两边同值）。
      render: (v: string) => (v in PLAN_SUBJECT_TYPES ? vocabMeta(PLAN_SUBJECT_TYPES, v).label : vocabMeta(SUBJECT_TYPES, v).label) },
    { title: "名称", key: "name",
      render: (_, r) => (r.subject_name == null
        // 后端现查对象表回填不到 = 那条对象已经删了（services.py:1795-1822）。
        // 画 subject_id 冒充名字是把「已经删了」说成「它的名字是一串 uuid」。
        // 名字这一格也要能被逐行问到：「不许把裸 id 当名字卖」这条断言的正身是
        // 「这一格里没有出现那串 id」，只对整张表断言会被相邻行的同名文本糊过去。
        ? <Typography.Text type="danger" data-testid={`auto-link-name-${r.id}`}>—（对象已删除）</Typography.Text>
        : <span data-testid={`auto-link-name-${r.id}`}>{r.subject_name}</span>) },
    { title: "最近执行", key: "last_run", width: 150,
      // 每一格一个 cell 锚（外层 span 不带 testid 时，「没取到」那一支的 testid 只在
      // 失败态存在，测试就没法问「这一格现在说的是哪一态」）。四种态必须逐行问得到：
      // 「a1 还在取的时候不许写未执行」这条若按整张表断言会被 a2 的真话（它确实没跑过）判死。
      render: (_, r) => {
        // 缺口⑤：perf_case 不写 run_record（写 perf_run），这一格查的是 /runs ⇒ 查它必空。
        // 与其画「未执行」（把「不走这条执行轴」演成「没跑过」），不如老实画「—」并说明。
        if (r.subject_type === "perf_case") {
          return (
            <span data-testid={`auto-link-run-cell-${r.subject_id}`}>
              <Typography.Text type="secondary" data-testid={`auto-link-run-na-${r.subject_id}`}
                title="性能用例的结论写在压测报告里，不走这条执行记录">—</Typography.Text>
            </span>
          );
        }
        const cell = runs[r.subject_id];
        return (
          <span data-testid={`auto-link-run-cell-${r.subject_id}`}>
            {!cell && runsPending
              ? <Typography.Text type="secondary">正在取最近结果</Typography.Text>
              : !cell || "unknown" in cell
                // unknown/none 都是字面量 true 的属性（`{none: true}` / `{unknown: true}`），
                // 直接 `in` 判定即可命中收窄，不必再 `&& cell.none`——多带一层 && 会让 TS
                // 的收窄在 `if` 结束后停下来（复合条件的否定分支说不清是哪半截假），下面的
                // cell.status 就取不到。!cell 且已过 pending 窗口＝收尾仍无值，同 unknown 处理。
                ? <Typography.Text type="danger">没取到</Typography.Text>
                : "none" in cell
                  ? <Typography.Text type="secondary">未执行</Typography.Text>
                  : <RunTag subjectId={r.subject_id} cell={cell} />}
          </span>
        );
      } },
    { title: "操作", key: "ops", width: 90,
      render: (_, r) => {
        const items2 = canEdit
          ? [{ key: "del", label: "解除", danger: true, separatorBefore: true,
            onClick: () => remove(r.id, r.subject_name ?? r.subject_id),
            testId: `auto-link-del-${r.id}` }]
          : [];
        return (
          <RowActions testId={"auto-link-row-" + r.id}
            primary={{ label: "打开", testId: `auto-link-open-${r.id}`, onClick: () => void open(r) }}
            items={items2} />
        );
      } },
  ];

  // 「关联」这一枚把手什么时候该出现：能编辑 + 至少读得到四类里的一类。
  // 四类全读不到时连把手都不画（点了也只会开一个空弹窗），不是置灰——本仓口径。
  // 位名表与「画不画这一类候选」用的是同一份（AutomationLinkPicker 的 READ_PERM），
  // 不在这边再抄一份位名字面量。
  const anySubjectReadable = useMemo(
    () => SUBJECTS.some((t) => can(perms, READ_PERM[t])),
    [perms],
  );
  const canLink = canEdit && anySubjectReadable;
  const linkButton = canLink ? (
    <Button type="primary" loading={adding} data-testid="auto-link-open-pick"
      onClick={() => setPicking(true)}>关联</Button>
  ) : undefined;

  let body: ReactNode;
  if (failed) {
    body = (
      <EmptyState variant="error" testId="auto-link-failed"
        title="关联列表没取到"
        desc={failed}
        primary={<Button data-testid="auto-link-retry" onClick={() => void load()}>重试</Button>} />
    );
  } else if (!loading && items.length === 0) {
    body = (
      <EmptyState testId="auto-link-empty" variant="first"
        title="还没有关联自动化用例"
        desc="关联之后，计划开启「自动更新状态」才会回填本用例的状态。"
        primary={linkButton} />
    );
  } else {
    body = (
      <Table<AutomationLink> rowKey="id" size="small" columns={columns} dataSource={items}
        pagination={false} loading={loading} data-testid="auto-link-table"
        locale={{ emptyText: null }} />
    );
  }

  return (
    <div data-testid="automation-links">
      <Space style={{ width: "100%", justifyContent: "space-between" }}>
        <Typography.Title level={5} style={{ margin: 0 }}>关联测试用例</Typography.Title>
        {/* 空态里已经画了同一枚「关联」把手；卡片头这里只在**非空**时再画一次，
            避免同一个动作在同一屏里出现两遍（同 emptyStateActions 表头讲的「重复把手」问题）。 */}
        {items.length > 0 ? linkButton : null}
      </Space>
      {body}
      <AutomationLinkPicker open={picking} projectId={projectId} linkedIds={linkedIds}
        onClose={() => setPicking(false)} onSubmit={(picks) => void add(picks)} />
    </div>
  );
}
