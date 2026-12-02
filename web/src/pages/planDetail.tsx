// 测试计划详情页（D183 步 6b，§11.1 任务中心「测试计划」下钻；后端 app/modules/testplan/ 为准）。
//
// 本页六条命门口径（写错就是假门/谎数，逐条对后端）：
// ① 数字只进不出：四态 / 两个率 / 六个计数**全部从 GET /plans/{id}/status 直读直画**——
//    页面一条除法都不做。_rates（services.py:548）是唯一算式；TS 里再写一份
//    passed÷total 正是后端 M5/P3 变异要杀的「第二算式」形状（判据 2/3，测试钉渲染值
//    == fixture 的 pass_rate/execute_rate，fixture 特意让 naive 除法得出不同的数）。
//    空计划 0.0 照画 0%，不是 1.0。百分号化（round(rate*100)）只是展示形状，不是重算。
// ② 分页关联行 join /status 现算结论的**唯一键是 link_id == PlanLinkOut.id**
//    （services.py:605-606 现核）。status.links 覆盖全部关联、本页只画一页——join 不上
//    是跨页常态，画「—」，绝不现算一个结论填上（没答过的问题不许编）。
// ③ 「执行中」不在 LINK_RESULTS 词表里：_link_result 对 executed==0 **恒回 none——
//    正在跑的那条也算 none**（services.py:520-526）。所以渲染顺序是 executing 优先：
//    {executed:false, executing:true} 画「执行中」，**不画「未执行」**；executed 与
//    executing 同真两个 Tag 并排——结论 Tag 永远不独自扛「跑没跑过」这句话（裁定口径）。
// ④ 权限位：读门 testplan:plan:read——无 :read **不发一条请求**（schedules.tsx:777-784
//    同款）；撞 403 走 PermEmpty（D38，只读后端原话）；404/410（不存在/别项目）把后端
//    原话逐字上屏（reportDetail.tsx:81 同码同处理）。关联/报告两节各按 link:read /
//    report:read 分流——缺位明说，不演空表；归档走 **:manage** 且只对未归档计划渲染
//    （终态无反归档）；写钮缺位一律不渲染。env 下拉要 env:config:read：缺位时关联行
//    的 env 列退化为只读（有 id 画短 id，没 id 明说「沿用对象默认」，不是「无环境」）。
// ⑤ 分页 = 页码制（current/size，两个子列表各一份 useState；不进 URL、不进 localStorage）。
//    请求永远不带 cursor——plan_link_list / plan_report_list 的裁决（schemas.py:111-117/241-246）。
//    load 读 current/pageSize 并把它们放进依赖、自己绝不写（D127 回路守卫）。
// ⑥ 「加关联」选择器：后端四个 subject 列表里**只有 /scenarios 支持服务端 keyword**
//    （api/ui/adb 的入参实测没有 keyword）——搜索框因此明说是「在本页已加载的 N 条里筛」，
//    绝不摆一个假装全库搜索的框（§13 纪律 1）；「按 ID 直接关联」输入框是长尾出口，
//    后端校验 id（不存在/跨项目/回收站 → 404 原话直出，不翻译）。缺对象读权限的类型
//    明说「读不到清单≠项目里没有」并保留 ID 通路，不渲染空列表冒充「没有用例」。
// 挂账（后端刀，本刀不做）：api/ui/adb 三个对象列表补服务端 keyword + 统一分页形状。
// 6c 已落地：报告名列是**真链接**——/plan-reports/:id 路由与 <a onClick=nav>、planDetail.test.tsx
// 第⑨条同批翻（6a ⑬ 的同款纪律：catch-all `{path:"*"}` 弹回工作台这把锁随路由消失，入口与测试
// 不许只翻一半）。报告页本体见 pages/planReportDetail.tsx。
// 契约（nav.spec 钉）：根节点 data-testid="page-plan-detail" + PageHead 标题「计划详情」。
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  Alert, Button, Card, Descriptions, Drawer, Input, Modal, Segmented, Select, Space, Spin, Table,
  Tabs, Tag, Tooltip, Typography, message,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { ArrowDownOutlined, ArrowUpOutlined, PlusOutlined, ReloadOutlined, StarOutlined } from "../ui/icons";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr, get } from "../api/client";
import PermEmpty from "../components/PermEmpty";
import { planApi, type PlanDetail, type PlanLinkRow, type PlanLinkUpdateBody, type PlanReportListRow,
  type PlanStatusOut,
  type PlanFunctionalCaseRow, type PlanFunctionalResult, type PlanBugRow,
  type PlanFunctionalHistoryRow, type PlanExecuteResult, type PlanMinderTree, type PlanMinderCase } from "../api/plan";
import { statusMeta as defectStatusMeta } from "../api/defect";
import { functionalApi } from "../api/functional";
import type { MinderCase } from "../api/functional";
import { useAppEnabled } from "../shared/projectApps";
import CaseMindmap from "../api/CaseMindmap";
import type { CaseRow, EnvRow, MemberRow, Page } from "../api/api";
import type { components } from "../api/schema";
import { sceneApi } from "../api/scene";
import { uiApi } from "../api/ui";
import { adbCaseApi } from "../api/adbCase";
import { perfApi } from "../api/performance";
import { fmtTime } from "../shared/timefmt";
import { ListPager } from "../shared/listPagination";
import { LINK_RESULTS, PLAN_SUBJECT_TYPES, vocabMeta } from "../shared/runVocab";
// ratePct 不再各页各写一份：小数→百分数这条算式先前在 4 个文件里各有副本，
// 断言只钉得住其中一处时，改坏另一处照样全绿（6b V1 变异的形状）。见 shared/passRate.ts。
import { ratePct } from "../shared/passRate";
import { planDisplayMeta } from "./plans";
import { PassRing } from "./reports";
import { tpv } from "../theme";

// PlanStatusOut 用 api/plan 的加宽版（含 D325 的 fake_error 真字段），不再本页另起一个
// `components["schemas"]` 别名——那等于手写第二份契约，真字段会在这里查不出来。
type PlanLinkStatusOut = components["schemas"]["PlanLinkStatusOut"];

/** 名单外的 id 截断显示（宁可生码，不留白、不编名——schedules.tsx:296 同款）。 */
function shortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) + "…" : id;
}

/** 后端/网络原话直出块（plans.tsx EchoBlock 同款：原话是证据，不许翻译）。 */
function EchoBlock({ text, testid }: { text: string; testid?: string }) {
  return (
    <pre data-testid={testid} style={{ whiteSpace: "pre-wrap", wordBreak: "break-all",
      background: tpv.bg.layout, padding: 12, borderRadius: 6, margin: 0 }}>{text}</pre>
  );
}

/** 「沿用对象默认」的人话：env_id 为空 ≠「无环境」——执行时回落到 subject 自己的环境
 *  （后端建关联时抄 subject_env，services.py:386-389）。把空说成「无环境」是说错。 */
const ENV_INHERIT = "沿用对象默认";

/** D300：关联用例类型过滤的**展示序**（MS 计划详情的页签序：功能 → 接口 → 场景 → UI → 性能）。
 *  词表本身归后端（schemas.PLAN_LINK_SUBJECT_TYPES），这里只管排班；集合相等的门在
 *  `web/src/shared/subjectVocab.contract.test.ts`（A 簇腿，两边源码现抠）。
 *  `planDetail.test.tsx:1152` 只数它自写的六个 testid、不读本数组 ⇒ 后端加一类不会红。 */
const LINK_TYPE_ORDER = ["functional_case", "api_case", "scenario", "ui_case", "adb_case", "perf_case"] as const;

// ── 关联结论单元（口径 ②③ 的渲染落点） ──────────────────────────────────────

function LinkResultCell({ st, rowId }: { st: PlanLinkStatusOut | undefined; rowId: string }) {
  if (!st) {
    // join 不上 ≠ 未执行：status 覆盖全部关联、列表只画一页，跨页行本来就不在 links 里。
    // 这里只有一支笔可下：「—」+ 一句为什么。
    return (
      <Tooltip title="GET /status 本轮没报这条关联的结论（status 覆盖全部关联，本页只画其中一页，跨页时这很正常）。后端没答过，就不编一个结论上来。">
        <Typography.Text type="secondary" data-testid={"plan-link-result-" + rowId}
          data-result="unknown">—</Typography.Text>
      </Tooltip>
    );
  }
  const res = vocabMeta(LINK_RESULTS, st.result);
  return (
    // 外层用原生 span：data-* 要落在测试能押的节点上，antd 组件不保证转发未知 prop
    // （PassRing 的同款教训，reports.tsx:34）。
    <span data-testid={"plan-link-result-" + rowId}
      data-result={st.result} data-executing={String(st.executing)}
      style={{ display: "inline-flex", gap: 4 }}>
      {st.executing && <Tag color="processing" data-testid="plan-link-executing">执行中</Tag>}
      {/* executing 时结论 Tag 不独自代表「跑没跑过」；executed=false 且正在跑时 none 那条
          谎（「未执行」）根本不画——口径 ③。 */}
      {(!st.executing || st.executed) && <Tag color={res.color}>{res.label}</Tag>}
    </span>
  );
}

// ── D204：功能用例的人工结论（四值；与后端 models.PLAN_FUNCTIONAL_RESULTS 对齐） ──

const FUNC_RESULTS: Record<PlanFunctionalResult, { label: string; color: string }> = {
  pass: { label: "通过", color: "success" },
  fail: { label: "失败", color: "error" },
  blocked: { label: "阻塞", color: "warning" },
  skip: { label: "跳过", color: "default" },
};

/** 功能用例行画**精确**结论（none 画「未执行」）。
 *  为什么不复用 LinkResultCell：/status 只有 passed/failed 两轴（通过率口径），
 *  把 blocked 画成「未通过」会让界面看不出是阻塞；这一格读的是 functional-cases 的
 *  原值 result，status 那格照旧只答「通过率口径下算不算过」。 */
function FuncResultCell({ row, linkId }: { row: PlanFunctionalCaseRow | undefined; linkId: string }) {
  if (!row) {
    return (
      <Tooltip title="这条功能用例的结论没取到（GET /functional-cases 失败，或它不在本轮前 200 条里）。后端没答过，不编一个结论。">
        <Typography.Text type="secondary" data-testid={"plan-func-result-" + linkId}
          data-result="unknown">—</Typography.Text>
      </Tooltip>
    );
  }
  if (!row.executed) {
    return <Tag data-testid={"plan-func-result-" + linkId} data-result="none">未执行</Tag>;
  }
  const m = FUNC_RESULTS[row.result as PlanFunctionalResult];
  return (
    <Tag color={m?.color ?? "default"} data-testid={"plan-func-result-" + linkId}
      data-result={row.result} title={row.comment ?? undefined}>
      {m?.label ?? row.result}
    </Tag>
  );
}

function FuncExecModal({ open, row, planId, projectId, onClose, onDone }: {
  open: boolean;
  row: PlanLinkRow | null;
  planId: string;
  projectId: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [result, setResult] = useState<PlanFunctionalResult>("pass");
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (open) { setResult("pass"); setComment(""); setErr(null); }
  }, [open]);

  async function submit(): Promise<void> {
    if (!row) return;
    setBusy(true); setErr(null);
    try {
      await planApi.executeFunctional(planId, {
        project_id: projectId, link_ids: [row.id], result,
        comment: comment.trim() || undefined,
      });
      onDone();
    } catch (e: unknown) {
      setErr(e instanceof ApiErr ? e.message : "结论没写成功");
    } finally { setBusy(false); }
  }

  return (
    <Modal open={open} onCancel={onClose} centered width={480} destroyOnHidden
      title={`记录执行结论——${row?.subject_name ?? ""}`}
      okText="保存结论" cancelText="取消" confirmLoading={busy}
      okButtonProps={{ "data-testid": "plan-func-exec-ok" }}
      onOk={() => void submit()}>
      <Space direction="vertical" size={12} style={{ width: "100%" }}>
        <div>
          <Typography.Text strong>结论</Typography.Text>
          <Select<PlanFunctionalResult> data-testid="plan-func-exec-result"
            style={{ width: "100%" }} value={result}
            onChange={(v) => setResult(v)}
            options={(Object.keys(FUNC_RESULTS) as PlanFunctionalResult[]).map((k) => ({
              value: k, label: FUNC_RESULTS[k].label,
            }))} />
        </div>
        <div>
          <Typography.Text strong>备注（可选）</Typography.Text>
          <Input.TextArea data-testid="plan-func-exec-comment" rows={3} value={comment}
            maxLength={2000} onChange={(e) => setComment(e.target.value)}
            placeholder="失败/阻塞时写清原因与现场，例如：登录接口 500，工单 #123" />
        </div>
        <Typography.Text className="tp-text-sm" type="secondary">
          每次保存都会覆盖当前结论并追加一条历史；计划状态与通过率随之现算。
        </Typography.Text>
        {err && (
          <Alert type="error" showIcon data-testid="plan-func-exec-error"
            message="后端拒绝（原话回显）" description={<EchoBlock text={err} />} />
        )}
      </Space>
    </Modal>
  );
}

// ── 「加关联」选择器（口径 ⑥） ───────────────────────────────────────────────

interface PickerRow {
  id: string; name: string;
  /** D306：UI/ADB 用例的启用态（只有这两类有这列传上来）。false = 后端 plan_link_create 会
   *  以 409 subject_disabled 拒绝入列——行上先标出来，别让用户点了「挂入计划」才挨一句拒绝。 */
  disabled?: boolean;
}

/** 四种 subject 的读法：perm 位逐条对后端注册表现核
 *  （api:case:read / scenario:read / ui:case:read / adb:case:read / functional:case:read），
 *  fetch 全部 recycled=false + size=200（200 是各端点 size 上限，不是拍的）；scenario 与
 *  functional_case 的入参模型有 keyword（实测 schemas.CaseListIn），其余三个没有——
 *  传了也会被 pydantic 静默丢掉，摆了就是假门。 */
const PICKERS: Record<string, { perm: string; serverSearch: boolean;
  fetch: (pid: string, keyword?: string) => Promise<PickerRow[]> }> = {
  api_case: {
    perm: "api:case:read", serverSearch: false,
    fetch: async (pid) => {
      const r = await get<Page<CaseRow>>("/api-cases?" + new URLSearchParams(
        { project_id: pid, recycled: "false", size: "200" }).toString(), { silent: true });
      return r.items.map((c) => ({ id: c.id, name: c.name }));
    },
  },
  scenario: {
    perm: "scenario:read", serverSearch: true,
    fetch: async (pid, kw) => {
      const r = await sceneApi.list({ project_id: pid, recycled: false, size: 200,
        keyword: kw || undefined });
      return r.items.map((s) => ({ id: s.id, name: s.name }));
    },
  },
  ui_case: {
    perm: "ui:case:read", serverSearch: false,
    fetch: async (pid) => {
      const r = await uiApi.listCases({ project_id: pid, recycled: false, size: 200 });
      return r.items.map((c) => ({ id: c.id, name: c.name, disabled: !c.enabled }));
    },
  },
  adb_case: {
    perm: "adb:case:read", serverSearch: false,
    fetch: async (pid) => {
      const r = await adbCaseApi.listCases({ project_id: pid, recycled: false, size: 200 });
      return r.items.map((c) => ({ id: c.id, name: c.name, disabled: !c.enabled }));
    },
  },
  functional_case: {
    perm: "functional:case:read", serverSearch: true,
    fetch: async (pid, kw) => {
      const r = await functionalApi.listCases({ project_id: pid, recycled: false,
        current: 1, size: 200, keyword: kw || undefined });
      return r.items.map((c) => ({ id: c.id, name: c.name }));
    },
  },
  // D340：性能用例进计划（读侧）。回收站同样排除；perf_case 没有 enabled 停用开关
  // （_subject 对 perf 不读 enabled，回收站=status!=normal 已拦），所以不标 disabled。
  perf_case: {
    perm: "performance:case:read", serverSearch: false,
    fetch: async (pid) => {
      const r = await perfApi.list(pid, { recycled: false, size: 200 });
      return r.items.map((c) => ({ id: c.id, name: c.name }));
    },
  },
};

type PickerList =
  | { kind: "loading" }
  | { kind: "denied"; perm: string }
  | { kind: "error"; msg: string }
  | { kind: "ok"; rows: PickerRow[] };

function LinkPickerModal({ open, planId, projectId, perms, canEnvRead, envs, envsError, onClose, onCreated }: {
  open: boolean;
  planId: string;
  projectId: string;
  perms: string[];
  canEnvRead: boolean;
  envs: EnvRow[];
  envsError: boolean;
  onClose: () => void;
  onCreated: (subjectType: string) => void;
}) {
  const [subjectType, setSubjectType] = useState("api_case");
  const [keyword, setKeyword] = useState("");
  const [list, setList] = useState<PickerList>({ kind: "loading" });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [idInput, setIdInput] = useState("");
  const [envId, setEnvId] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // 每次打开重置（上次选的类型/关键词/选中都不该活到下一次）。
  useEffect(() => {
    if (!open) return;
    setSubjectType("api_case"); setKeyword(""); setSelectedId(null);
    setIdInput(""); setEnvId(undefined); setErr(null);
  }, [open]);

  // 非 scenario 类型的 keyword 不进 effect 依赖：客户端过滤不该触发重新请求
  // （触发=每次敲键一条 GET，而那三个端点根本不认 keyword）。
  const serverKeyword = PICKERS[subjectType]?.serverSearch ? keyword : "";

  useEffect(() => {
    if (!open) return;
    const meta = PICKERS[subjectType];
    if (!meta) return;
    if (!can(perms, meta.perm)) { setList({ kind: "denied", perm: meta.perm }); return; }
    let dead = false;
    setList({ kind: "loading" });
    setSelectedId(null);
    meta.fetch(projectId, serverKeyword || undefined).then(
      (rows) => { if (!dead) setList({ kind: "ok", rows }); },
      (e: unknown) => {
        if (dead) return;
        // 服务端也回 403（本地位判定只是第一道）：同一条诚实路。
        if (e instanceof ApiErr && e.status === 403) setList({ kind: "denied", perm: meta.perm });
        else setList({ kind: "error", msg: e instanceof ApiErr ? e.message : "对象列表没取到" });
      },
    );
    return () => { dead = true; };
  }, [open, subjectType, serverKeyword, projectId, perms]);

  const meta = PICKERS[subjectType];
  const loaded = list.kind === "ok" ? list.rows : [];
  const rows = meta?.serverSearch
    ? loaded
    : loaded.filter((r) => keyword === "" || r.name.includes(keyword) || r.id.includes(keyword));
  // D306：选中的是停用用例 → 提交前就说清楚（后端 409 是唯一判据，这里只是不让用户白点一次）
  const pickedDisabled = rows.find((r) => r.id === selectedId)?.disabled === true;

  async function submit(): Promise<void> {
    const sid = (selectedId ?? idInput.trim()) || "";
    if (!sid) { message.warning("从列表选一条，或在「按 ID 直接关联」里填对象 id"); return; }
    setBusy(true);
    setErr(null);
    try {
      // 没选环境就**整个省略 env_id**：省略 = 后端抄 subject 自己的 env（services.py:386-389）；
      // 送 null 语义相同但会让 body 多一个键，按后端口径原样镜像——body 恰好
      // {project_id, subject_type, subject_id}（+ 选了就加 env_id），不夹带计划 id 之类的键。
      const body: Parameters<typeof planApi.createLink>[1] = {
        project_id: projectId, subject_type: subjectType, subject_id: sid,
      };
      if (envId) body.env_id = envId;
      await planApi.createLink(planId, body);
      onCreated(subjectType);
    } catch (e: unknown) {
      if (e instanceof ApiErr) setErr(e.message); // 409 已挂 / 404 不存在·跨项目·回收站：原话直出
    } finally { setBusy(false); }
  }

  return (
    <Modal open={open} onCancel={onClose} width={560} centered destroyOnHidden title="加关联（给计划挂执行对象）"
      okText="挂入计划" okButtonProps={{ loading: busy, "data-testid": "plan-picker-submit" }}
      cancelText="取消" onOk={() => void submit()}>
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        <div>
          <Typography.Text strong>对象类型</Typography.Text>
          <Select data-testid="plan-picker-type" style={{ width: "100%" }} value={subjectType}
            onChange={(v: string) => setSubjectType(v)}
            options={Object.keys(PICKERS).map((t) => ({
              value: t, label: (PLAN_SUBJECT_TYPES[t]?.label ?? t) + "（" + t + "）",
            }))} />
        </div>
        <div>
          <Typography.Text strong>按名称挑</Typography.Text>
          <Input data-testid="plan-picker-search" allowClear value={keyword}
            placeholder="输入名称片段" onChange={(e) => setKeyword(e.target.value)} />
          {/* 诚实标签（纪律 1）：三个列表后端不支持按名搜索——搜索只在已加载的 200 条里生效。 */}
          <Typography.Text className="tp-text-sm" type="secondary" style={{ display: "block", marginTop: 4 }}
            data-testid="plan-picker-filter-note">
            {meta?.serverSearch
              ? `场景支持后端搜索；当前清单 ${loaded.length} 条。`
              : `在本页已加载的 ${loaded.length} 条里筛——这个列表后端不支持按名搜索，筛不到 ≠ 不存在（长尾走「按 ID 直接关联」）。`}
          </Typography.Text>
          {list.kind === "loading" && <Spin size="small" data-testid="plan-picker-loading" style={{ margin: 8 }} />}
          {list.kind === "denied" && (
            // 缺读权限 ≠ 没有对象：明说读不到，并把 ID 通路留在同一屏上。
            <Alert type="warning" showIcon style={{ marginTop: 8 }} data-testid="plan-picker-perm-note"
              message={`没有 ${list.perm} 权限，这个类型的对象清单读不到——这不代表项目里没有`}
              description="可在下方「按 ID 直接关联」填 id 挂入：id 对不对由后端校验，它会原话告诉你为什么不行。" />
          )}
          {list.kind === "error" && (
            <Alert type="error" showIcon style={{ marginTop: 8 }} data-testid="plan-picker-error"
              message="对象列表没取到" description={<EchoBlock text={list.msg} />} />
          )}
          {list.kind === "ok" && (
            <div data-testid="plan-picker-list" style={{ maxHeight: 240, overflow: "auto", marginTop: 8,
              border: "1px solid " + tpv.border, borderRadius: 6 }}>
              {rows.length === 0 ? (
                <Typography.Text className="tp-text-sm" type="secondary" style={{ display: "block", padding: 8 }}>
                  {`已加载的 ${loaded.length} 条里没有匹配项（列表只拉前 200 条且不含回收站）——换关键词，或用「按 ID 直接关联」。`}
                </Typography.Text>
              ) : rows.map((r) => (
                <div key={r.id} data-testid={"plan-picker-row-" + r.id}
                  onClick={() => setSelectedId(r.id)}
                  style={{ display: "flex", gap: 8, alignItems: "center", padding: "4px 8px",
                    cursor: "pointer",
                    background: selectedId === r.id ? tpv.bg.selected : undefined }}>
                  {/* 选中行底色引 theme Token（tpv.bg.selected）——手抄那个同值 hex 会被
                      theme.tokens.test.ts 的棘轮当场拦下（6a 在 tpv.bg.layout 上撞过同款；
                      棘轮连注释一起数，这句里都不许写 hex 原值）。 */}
                  <input type="radio" readOnly checked={selectedId === r.id}
                    style={{ pointerEvents: "none" }} />
                  <Typography.Text className="tp-text-sm" style={{ flex: 1, minWidth: 0 }}
                    ellipsis={{ tooltip: r.name }}>{r.name}</Typography.Text>
                  {/* D306：停用的用例后端拒收（409 subject_disabled），这里先标出来——
                      点进去再挨一句「已停用」是把可预见的状态留给用户自己撞。 */}
                  {r.disabled && (
                    <Tag color="default" data-testid={"plan-picker-disabled-" + r.id} style={{ marginInlineEnd: 0 }}>
                      已停用
                    </Tag>
                  )}
                  <Typography.Text type="secondary" className="tp-text-xs tp-mono">{shortId(r.id)}</Typography.Text>
                </div>
              ))}
            </div>
          )}
        </div>
        <div>
          <Typography.Text strong>按 ID 直接关联（长尾出口）</Typography.Text>
          <Input data-testid="plan-picker-id" value={idInput} allowClear
            placeholder="对象 id——不存在/跨项目/在回收站都会撞回后端原话"
            onChange={(e) => setIdInput(e.target.value)} />
        </div>
        <div>
          <Typography.Text strong>执行环境覆盖（可选）</Typography.Text>
          {canEnvRead ? (
            <Select data-testid="plan-picker-env" allowClear style={{ width: "100%" }}
              value={envId} placeholder={envsError ? "环境清单没取到（可刷新页面重试）" : "不选 = " + ENV_INHERIT}
              onChange={(v: string | undefined) => setEnvId(v)}
              options={envs.map((e) => ({ value: e.id, label: e.name }))} />
          ) : (
            // 缺 env:config:read：不摆一个永远空的假下拉；不覆盖=后端抄 subject 默认。
            <Typography.Text className="tp-text-sm" type="secondary" style={{ display: "block" }}
              data-testid="plan-picker-env-note">
              没有 env:config:read 权限，这里不提供环境覆盖——挂入后沿用对象自己的默认环境。
            </Typography.Text>
          )}
        </div>
        {pickedDisabled && (
          <Alert type="warning" showIcon data-testid="plan-picker-disabled-note"
            message="选中的用例已停用，挂入计划会被拒绝"
            description="停用 = 拒绝入列（业主定调）。先到用例详情里把它启用，再回来挂。" />
        )}
        {err && (
          <Alert type="error" showIcon data-testid="plan-picker-save-error"
            message="后端拒绝（原话回显）" description={<EchoBlock text={err} testid="plan-picker-save-error-text" />} />
        )}
      </Space>
    </Modal>
  );
}

// ── D218：功能用例的结论历史（append-only 流水，页码分页） ─────────────────────
//
// D204 只把每次改判落库，没有入口把旧账摆出来——「历史」这个词在界面上不成立。
// 独立 Drawer 而非塞进记录结论弹窗：弹窗装表单，历史装分页，挤进一个容器必然把
// 「改判」和「翻旧账」混成同一屏。行类型是手写镜像（端点标注 ServiceResult，
// PlanFunctionalHistoryOut 不进 OpenAPI），字段与后端逐字一致。

function FunctionalHistoryDrawer({ target, planId, projectId, executorName, onClose }: {
  target: PlanLinkRow | null;
  planId: string;
  projectId: string;
  executorName: (uid: string) => string;
  onClose: () => void;
}) {
  const [current, setCurrent] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [rows, setRows] = useState<PlanFunctionalHistoryRow[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  // 换一条用例就回第 1 页（D47-b 的同一纪律：条件变了还停在旧页 = 落在无关切片）
  useEffect(() => { setCurrent(1); }, [target?.id]);

  useEffect(() => {
    if (!target) return;
    let cancelled = false; // 关掉/换行后旧响应不许回填（竞态下会拿 A 的历史画在 B 上）
    setLoading(true);
    setFailed(false);
    planApi.functionalHistory(planId, target.id, {
      project_id: projectId, current, size: pageSize,
    })
      .then((p) => {
        if (cancelled) return;
        setRows(p.items);
        setTotal(p.total ?? null);
      })
      .catch(() => {
        if (cancelled) return;
        // 失败不留谎：列表与总数一起清空，不在空表上挂一条陈旧的「共 N 条」
        setRows([]);
        setTotal(null);
        setFailed(true);
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [target, planId, projectId, current, pageSize]);

  const cols: ColumnsType<PlanFunctionalHistoryRow> = [
    { title: "#", dataIndex: "seq", key: "seq", width: 56 },
    { title: "结论", dataIndex: "result", key: "result", width: 92, render: (v: string) => {
        // 词表外值照原样画（R112）：历史是事实复读，不认识不等于可以改写
        const m = FUNC_RESULTS[v as PlanFunctionalResult];
        return m ? <Tag color={m.color}>{m.label}</Tag> : <Tag>{v}</Tag>;
      } },
    { title: "备注", dataIndex: "comment", key: "comment", render: (v: string | null) => v ?? "—" },
    { title: "执行人", dataIndex: "executed_by", key: "by", width: 110,
      render: (v: string | null) => (v ? executorName(v) : "—") },
    { title: "时间", dataIndex: "created_at", key: "at", width: 168,
      render: (v: string | null) => (
        <Typography.Text className="tp-text-sm">{fmtTime(v) ?? "—"}</Typography.Text>) },
  ];

  return (
    <Drawer open={target !== null} onClose={onClose} width={640} destroyOnClose
      title={"结论历史" + (target?.subject_name ? "——" + target.subject_name : "")}
      data-testid="plan-func-history">
      {failed && (
        <Alert type="error" showIcon style={{ marginBottom: 12 }}
          message="结论历史没取到"
          description="请求失败，表格已清空；这不代表这条用例没有改判记录。" />
      )}
      <Table rowKey="id" size="small" loading={loading} columns={cols} dataSource={rows}
        pagination={false} data-testid="plan-func-history-table" />
      <ListPager current={current} pageSize={pageSize} total={total}
        onPage={(c) => setCurrent(c)}
        onPageSize={(s) => { setPageSize(s); setCurrent(1); }} />
    </Drawer>
  );
}

// ── 页体 ─────────────────────────────────────────────────────────────────────

function Detail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { project, user } = useAuth();
  const projectId = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const mayRead = can(perms, "testplan:plan:read");
  const canLinkRead = can(perms, "testplan:link:read");
  const canLinkCreate = can(perms, "testplan:link:create");
  const canLinkUpdate = can(perms, "testplan:link:update");
  const canLinkDelete = can(perms, "testplan:link:delete");
  const canReportRead = can(perms, "testplan:report:read");
  const canReportCreate = can(perms, "testplan:report:create");
  // D210：改名（:update）与删除（:delete）各按自己的位渲染——缺位不摆钮，不演禁用假门。
  const canReportUpdate = can(perms, "testplan:report:update");
  const canReportDelete = can(perms, "testplan:report:delete");
  // 归档权限位是 :manage——拿 :update 当归档门是 6a 文件头点过的那位最贵的错，这里同尺。
  const canManage = can(perms, "testplan:plan:manage");
  const canEnvRead = can(perms, "env:config:read");
  // D204：人工结论的写门是 testplan:functional:execute（读走 link:read）。
  const canFuncExec = can(perms, "testplan:functional:execute");
  // D225：执行计划是独立权限位（不是 :update）——「改计划配置」与「把计划跑一遍」是两件事。
  const canExecute = can(perms, "testplan:plan:execute");
  // D231：关注是写副作用，门是 :update（后端 plan_follow/plan_unfollow 同一位）；缺位不摆钮。
  const canUpdate = can(perms, "testplan:plan:update");

  // 主读（GET /plans/{id}）的四态：在读 / 读到了 / 403（PermEmpty）/ 404·410（原话）/ 其它失败。
  const [plan, setPlan] = useState<PlanDetail | null>(null);
  // D231：关注钮的忙态（与归档/执行各自独立——互不相干的写动作不共用一个 busy）。
  const [followBusy, setFollowBusy] = useState(false);
  const [planDenied, setPlanDenied] = useState<ApiErr | null>(null);
  const [notFoundMsg, setNotFoundMsg] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [status, setStatus] = useState<PlanStatusOut | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);

  // D225：执行结果的逐条回执（null = 没执行过/已关掉）。投递不等于跑完，
  // 这里只报「投出去几条、几条没投出去及原因」，跑的结果去报告中心看。
  const [execResult, setExecResult] = useState<PlanExecuteResult | null>(null);
  const [execBusy, setExecBusy] = useState(false);

  const [links, setLinks] = useState<PlanLinkRow[]>([]);
  const [linkTotal, setLinkTotal] = useState<number | null>(null);
  const [linkCurrent, setLinkCurrent] = useState(1);
  const [linkPageSize, setLinkPageSize] = useState(50); // = 后端 PlanLinkListIn size 默认
  // D300：关联用例的**类型过滤**（null = 全部）。MS 的计划详情把用例按类型分页签；
  // 本仓的关联是一张混排表 + 服务端分页，所以按类型看必须是**后端过滤**——
  // 拿一页 50 条本地分组会让分页分母不对（页码跳、total 骗人）。
  const [linkType, setLinkType] = useState<string | null>(null);
  const [linksError, setLinksError] = useState<string | null>(null);
  const [busyLinkId, setBusyLinkId] = useState<string | null>(null);
  // D206：勾选行（批量摘除）+ 项目成员名单（执行人下拉；拉不到就画短 id，不编名字）。
  const [picked, setPicked] = useState<string[]>([]);
  const [members, setMembers] = useState<MemberRow[]>([]);
  // 功能用例的**精确结论**（none/pass/fail/blocked/skip）单独取一份：/status 只有
  // passed/failed 两轴，画不出「阻塞」与「跳过」。取不到就画「—」，不拿 status 冒充。
  const [funcMap, setFuncMap] = useState<Map<string, PlanFunctionalCaseRow>>(new Map());
  const [execTarget, setExecTarget] = useState<PlanLinkRow | null>(null);
  // D218：结论历史 Drawer 的目标行（null=关；打开即按这条 link 取第 1 页）
  const [histTarget, setHistTarget] = useState<PlanLinkRow | null>(null);

  const [reports, setReports] = useState<PlanReportListRow[]>([]);
  const [reportTotal, setReportTotal] = useState<number | null>(null);
  const [reportCurrent, setReportCurrent] = useState(1);
  const [reportPageSize, setReportPageSize] = useState(50);
  const [reportsError, setReportsError] = useState<string | null>(null);
  const [reportBusy, setReportBusy] = useState(false);

  // D207：计划缺陷清单（只读聚合；读门同 link:read）。
  const [bugs, setBugs] = useState<PlanBugRow[]>([]);
  const [bugTotal, setBugTotal] = useState<number | null>(null);
  const [bugCurrent, setBugCurrent] = useState(1);
  const [bugPageSize, setBugPageSize] = useState(50);
  const [bugsError, setBugsError] = useState<string | null>(null);

  const [envs, setEnvs] = useState<EnvRow[]>([]);
  const [envsError, setEnvsError] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);

  // D342：计划脑图（作用域树）——受项目开关 minder.enable 管；树上只画本计划挂进的功能
  // 用例与用到的模块子树，批结论走既有 executeFunctional（不新开结构写端点）。
  const minderOn = useAppEnabled(projectId, "minder.enable");
  const [minder, setMinder] = useState<PlanMinderTree | null>(null);
  const [minderError, setMinderError] = useState<string | null>(null);
  const loadMinder = useCallback(async (): Promise<void> => {
    if (!id || !minderOn) return;
    try {
      const t = await planApi.planMinder(projectId, id);
      setMinder(t); setMinderError(null);
    } catch (e: unknown) {
      setMinder(null);
      setMinderError(e instanceof ApiErr ? e.message : "计划脑图没取到");
    }
  }, [id, projectId, minderOn]);
  useEffect(() => {
    if (mayRead && canLinkRead) void loadMinder();
  }, [mayRead, canLinkRead, loadMinder]);
  /** 树上批一条功能用例结论（link_id 是写键）；成功后重取脑图与状态两数同源。 */
  function markPlanCase(raw: MinderCase): void {
    const c = raw as PlanMinderCase;
    if (!plan) return;
    const action = (
      <Select data-testid={"plan-minder-mark-" + c.link_id} style={{ width: 160 }}
        placeholder="结论…"
        options={(Object.keys(FUNC_RESULTS) as PlanFunctionalResult[]).map((k) => ({
          value: k, label: FUNC_RESULTS[k].label,
        }))}
        onChange={(v: PlanFunctionalResult) => void (async () => {
          try {
            await planApi.executeFunctional(plan.id, {
              project_id: projectId, link_ids: [c.link_id], result: v,
            });
            message.success("结论已记录");
            void loadMinder(); void loadStatus();
          } catch { /* toast 已在 client 弹 */ }
        })()} />
    );
    Modal.confirm({
      title: `记录结论——${c.name}`,
      content: action,
      okText: "知道了", cancelText: "取消",
      onOk: () => undefined,
    });
  }
  function planCaseBadge(raw: MinderCase): ReactNode {
    const c = raw as PlanMinderCase;
    if (!c.executed) return <Tag data-testid={"plan-minder-badge-" + c.link_id}>未执行</Tag>;
    const m = FUNC_RESULTS[c.result as PlanFunctionalResult];
    return <Tag color={m?.color ?? "default"} data-testid={"plan-minder-badge-" + c.link_id}>
      {m?.label ?? c.result}</Tag>;
  }

  // load* 一律读 current/pageSize 放进依赖、自己绝不写它们（D127 守卫，plans.tsx 同款）。

  const loadPlan = useCallback(async (): Promise<void> => {
    if (!id) return;
    try {
      const p = await planApi.get(projectId, id);
      setPlan(p); setPlanDenied(null); setNotFoundMsg(null); setLoadError(null);
    } catch (e: unknown) {
      if (e instanceof ApiErr && e.status === 403) setPlanDenied(e);
      else if (e instanceof ApiErr && (e.status === 404 || e.status === 410)) {
        // 跨项目与不存在同码同文案（services._plan），前端不分句、更不翻译。
        setNotFoundMsg(e.message);
      } else setLoadError(e instanceof ApiErr ? e.message : "计划详情加载失败");
    }
  }, [projectId, id]);
  useEffect(() => { if (mayRead) void loadPlan(); }, [mayRead, loadPlan]);

  const loadStatus = useCallback(async (): Promise<void> => {
    if (!id) return;
    try {
      const s = await planApi.status(projectId, id);
      setStatus(s); setStatusError(null);
    } catch (e: unknown) {
      setStatusError(e instanceof ApiErr ? e.message : "实时状态没取到");
    }
  }, [projectId, id]);
  useEffect(() => { if (mayRead) void loadStatus(); }, [mayRead, loadStatus]);

  const loadLinks = useCallback(async (): Promise<void> => {
    if (!id) return;
    try {
      const page = await planApi.listLinks(id,
        { project_id: projectId, current: linkCurrent, size: linkPageSize,
          ...(linkType ? { subject_type: linkType } : {}) });
      setLinks(page.items);
      setLinkTotal(page.total ?? null); // total 只从响应来；缺键 → null → ListPager 整块不渲染
      // 翻页后勾选只剩本页还存在的行：跨页勾选不能悄悄留着一批看不见的 id（批量摘除会误伤）。
      setPicked((prev) => prev.filter((pid) => page.items.some((l) => l.id === pid)));
      setLinksError(null);
    } catch (e: unknown) {
      setLinks([]); setLinkTotal(null);
      setLinksError(e instanceof ApiErr ? e.message : "关联列表加载失败");
    }
  }, [projectId, id, linkCurrent, linkPageSize, linkType]);
  useEffect(() => { if (mayRead && canLinkRead) void loadLinks(); }, [mayRead, canLinkRead, loadLinks]);

  /** D206：执行人下拉的名单（只读页面也拉：没有名单就把「已指派」画成短 id，不编名字）。
   *  拉不到不报错——成员名单是展示增强，不是这一节的读门（读门仍是 link:read）。 */
  const loadMembers = useCallback(async (): Promise<void> => {
    try {
      const r = await get<{ items: MemberRow[] }>(
        "/projects/" + encodeURIComponent(projectId) + "/members", { silent: true });
      setMembers(r.items);
    } catch { setMembers([]); }
  }, [projectId]);
  useEffect(() => {
    if (mayRead && canLinkRead) void loadMembers();
  }, [mayRead, canLinkRead, loadMembers]);

  /** 只在本页**确实有功能用例行**时发这条请求（size 取后端上限 200；本页关联页大小
   *  默认 50，覆盖得住）。失败一律空 Map → 画「—」，不猜结论。 */
  const loadFunctional = useCallback(async (): Promise<void> => {
    if (!id || !links.some((l) => l.subject_type === "functional_case")) {
      setFuncMap(new Map());
      return;
    }
    try {
      const r = await planApi.listFunctional(id,
        { project_id: projectId, current: 1, size: 200 });
      setFuncMap(new Map(r.items.map((x) => [x.link_id, x])));
    } catch {
      setFuncMap(new Map());
    }
  }, [id, projectId, links]);
  useEffect(() => {
    if (mayRead && canLinkRead) void loadFunctional();
  }, [mayRead, canLinkRead, loadFunctional]);

  const loadReports = useCallback(async (): Promise<void> => {
    if (!id) return;
    try {
      const page = await planApi.listReports(id,
        { project_id: projectId, current: reportCurrent, size: reportPageSize });
      setReports(page.items);
      setReportTotal(page.total ?? null);
      setReportsError(null);
    } catch (e: unknown) {
      setReports([]); setReportTotal(null);
      setReportsError(e instanceof ApiErr ? e.message : "报告列表加载失败");
    }
  }, [projectId, id, reportCurrent, reportPageSize]);
  useEffect(() => { if (mayRead && canReportRead) void loadReports(); }, [mayRead, canReportRead, loadReports]);

  const loadBugs = useCallback(async (): Promise<void> => {
    if (!id) return;
    try {
      const page = await planApi.listBugs(id,
        { project_id: projectId, current: bugCurrent, size: bugPageSize });
      setBugs(page.items);
      setBugTotal(page.total ?? null);
      setBugsError(null);
    } catch (e: unknown) {
      setBugs([]); setBugTotal(null);
      setBugsError(e instanceof ApiErr ? e.message : "缺陷清单加载失败");
    }
  }, [projectId, id, bugCurrent, bugPageSize]);
  useEffect(() => { if (mayRead && canLinkRead) void loadBugs(); }, [mayRead, canLinkRead, loadBugs]);

  // 环境清单只在「真的会摆 env 控件」时拉（缺 update 或缺 env 读位就不发这条请求）。
  const loadEnvs = useCallback(async (): Promise<void> => {
    try {
      const r = await get<Page<EnvRow>>("/envs?project_id=" + encodeURIComponent(projectId) + "&size=200",
        { silent: true });
      setEnvs(r.items); setEnvsError(false);
    } catch { setEnvs([]); setEnvsError(true); }
  }, [projectId]);
  useEffect(() => {
    if (mayRead && canEnvRead && (canLinkUpdate || canLinkCreate)) void loadEnvs();
  }, [mayRead, canEnvRead, canLinkUpdate, canLinkCreate, loadEnvs]);

  // join 的唯一键：status.links[i].link_id == PlanLinkOut.id（services.py:605-606 现核）。
  const statusMap = useMemo(
    () => new Map((status?.links ?? []).map((l) => [l.link_id, l])),
    [status],
  );
  const envName = useCallback((envId: string): string =>
    envs.find((e) => e.id === envId)?.name ?? shortId(envId), [envs]);

  // D206：执行人显示名与下拉选项（名单外的 id 画短 id——生码是证据，编名是撒谎）。
  const executorName = useCallback((uid: string): string => {
    const m = members.find((x) => x.user_id === uid);
    return m?.name || m?.account || shortId(uid);
  }, [members]);
  const memberOptions = useMemo(
    () => members.map((m) => ({ value: m.user_id, label: m.name || m.account || shortId(m.user_id) })),
    [members],
  );
  // 排序只在「本页装得下计划内全部关联」时摆把手：后端要求 link_ids 覆盖全部（422 incomplete_sort），
  // 跨页时摆一个只能排前 50 条的把手 = 假门。D300：按类型过滤时同样不摆——重排一个子集
  // 得到的是「这个子集内部的相对序」，回到「全部」时它和别的类型怎么交错，没有答案。
  const canSortLinks = canLinkUpdate && linkTotal !== null && links.length > 1
    && linkTotal === links.length && linkType === null;

  // D300：各类型计数从 /status 的 links 现算——那份明细本来就是全计划的逐条状态，
  // 为页签角标再开一条统计口就是同一个数字两份真相。status 没取到就不带数字（不编 0）。
  const linkTypeCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of status?.links ?? []) m.set(l.subject_type, (m.get(l.subject_type) ?? 0) + 1);
    return m;
  }, [status]);

  // D225：执行计划。不弹二次确认——动作可逆（最多是多跑了几个 run，重跑是常态），
  // 且回执会把「投了谁/没投谁」全列出来，确认框只会挡住真正的信息。
  async function executePlan(): Promise<void> {
    if (!plan || execBusy) return;
    setExecBusy(true);
    try {
      const r = await planApi.execute(plan.id, { project_id: projectId, plan_id: plan.id });
      setExecResult(r);
      // 投递改变了「执行中」的态与逐条结论：状态卡与关联表都必须重取（6b 口径 ⑤）。
      void loadStatus();
      if (canLinkRead) void loadLinks();
    } catch { /* toast 已在 client 弹（403/404/409 都是后端原话） */ }
    finally { setExecBusy(false); }
  }

  // D231：关注/取关。回执里两问都是后端现查的结果（幂等），页面照抄，不在本地 ±1
  // ——「别人也在关注」这件事只有后端答得准。
  async function toggleFollow(): Promise<void> {
    if (!plan || followBusy) return;
    setFollowBusy(true);
    try {
      const out = plan.followed
        ? await planApi.unfollow(plan.id, { project_id: projectId })
        : await planApi.follow(plan.id, { project_id: projectId });
      setPlan({ ...plan, followed: out.following, follower_count: out.follower_count });
      message.success(out.following ? "已关注" : "已取消关注");
    } catch { /* toast 已在 client 弹 */ } finally { setFollowBusy(false); }
  }

  function archiveOne(): void {
    if (!plan) return;
    Modal.confirm({
      title: `归档计划「${plan.name}」？`,
      content: "归档是终态：归档后计划不再参与执行编排，且**没有反归档入口**（重复归档后端会 409）。",
      okText: "归档", okButtonProps: { danger: true, "data-testid": "plan-detail-archive-ok" },
      cancelText: "取消", centered: true,
      onOk: async () => {
        try {
          const next = await planApi.archive(plan.id, { project_id: projectId });
          // 归档回执是 PlanOut（不回答关注两问）：合并保留已读到的 followed/count，
          // 不让归档顺手把星标抹成未关注（那不是后端答的）。
          setPlan((prev) => (prev ? { ...prev, ...next } : next));
          message.success("已归档");
          void loadStatus(); // 展示态是现算的，归档后 status 取 archived
        } catch { /* toast 已在 client 弹 */ }
      },
    });
  }

  function removeLink(row: PlanLinkRow): void {
    Modal.confirm({
      title: `从计划摘除「${row.subject_name}」？`,
      content: "摘挂只删关联行，用例对象本身毫发无损；已生成的报告是快照副本，也不动。",
      okText: "摘除", okButtonProps: { danger: true, "data-testid": "plan-link-remove-ok" },
      cancelText: "取消", centered: true,
      onOk: async () => {
        setBusyLinkId(row.id);
        try {
          await planApi.deleteLink(row.plan_id, row.id, { project_id: projectId });
          message.success("已摘除");
          void loadLinks();
          void loadStatus(); // 分母变了：计数与两个率跟着变
        } catch { /* toast 已在 client 弹 */ } finally { setBusyLinkId(null); }
      },
    });
  }

  /** env 编辑的互斥两路（422「env_id 与 clear_env 不能同时给」由类型堵死，见
   *  PlanLinkUpdateBody）：选了环境发 {env_id}，清空发 {clear_env:true}，永远只带一个。 */
  async function saveLinkEnv(row: PlanLinkRow, next: string | undefined): Promise<void> {
    setBusyLinkId(row.id);
    const body: PlanLinkUpdateBody = next === undefined
      ? { project_id: projectId, clear_env: true }
      : { project_id: projectId, env_id: next };
    try {
      const out = await planApi.updateLink(row.plan_id, row.id, body);
      setLinks((prev) => prev.map((l) => (l.id === out.id ? out : l)));
      message.success("环境已更新");
    } catch { /* toast 已在 client 弹 */ } finally { setBusyLinkId(null); }
  }

  /** D206：指派/取消指派执行人（null = 取消；后端会验「是本项目成员」）。 */
  async function saveLinkExecutor(row: PlanLinkRow, uid: string | undefined): Promise<void> {
    setBusyLinkId(row.id);
    try {
      await planApi.assignLinks(row.plan_id, {
        project_id: projectId, link_ids: [row.id], executor_id: uid ?? null,
      });
      setLinks((prev) => prev.map((l) => (l.id === row.id ? { ...l, executor_id: uid ?? null } : l)));
      message.success(uid ? "执行人已更新" : "已取消指派");
    } catch { /* toast 已在 client 弹 */ } finally { setBusyLinkId(null); }
  }

  /** D206：上移/下移一格——重排本页 id 列表后整批提交（后端要求全覆盖）。 */
  async function moveLink(row: PlanLinkRow, delta: number): Promise<void> {
    const idx = links.findIndex((l) => l.id === row.id);
    const to = idx + delta;
    if (idx < 0 || to < 0 || to >= links.length) return;
    const ids = links.map((l) => l.id);
    [ids[idx], ids[to]] = [ids[to], ids[idx]];
    setBusyLinkId(row.id);
    try {
      await planApi.sortLinks(row.plan_id, { project_id: projectId, link_ids: ids });
      await loadLinks(); // 以服务端返回的权威序重画（不拿本地猜测当结果）
      message.success("顺序已保存");
    } catch { /* toast 已在 client 弹 */ } finally { setBusyLinkId(null); }
  }

  /** D206：批量摘除（勾选行；只删关联行与该行人工结论，用例本体不动）。 */
  function removePicked(): void {
    if (!id || picked.length === 0) return;
    Modal.confirm({
      title: `从计划批量摘除 ${picked.length} 条关联？`,
      content: "只删关联行和这一行的人工结论/历史，用例对象本身毫发无损；已生成的报告是快照副本，也不动。",
      okText: "摘除", okButtonProps: { danger: true, "data-testid": "plan-link-batch-remove-ok" },
      cancelText: "取消", centered: true,
      onOk: async () => {
        try {
          await planApi.batchDeleteLinks(id, { project_id: projectId, link_ids: picked });
          setPicked([]);
          message.success("已摘除");
          void loadLinks();
          void loadStatus(); // 分母变了
        } catch { /* toast 已在 client 弹 */ }
      },
    });
  }

  function generateReport(): void {
    if (!id) return;
    setReportBusy(true);
    planApi.createReport(id, { project_id: projectId })
      .then(() => {
        message.success("报告已生成（当前结论定格为快照）");
        void loadReports();
      })
      .catch(() => { /* 原话已由 client toast */ })
      .finally(() => setReportBusy(false));
  }

  // D210：改名 = 只改标题（后端 plan_report_rename 只写 name 一列），不重新生成、不动快照。
  // 输入框用 Modal.confirm 内联（不引第二套表单组件）；空名在本地拦下（不把一次必然 422 的
  // 请求发出去），失败保持弹窗（Promise.reject）让用户改。
  function renameReport(row: PlanReportListRow): void {
    let next = row.name;
    Modal.confirm({
      centered: true,
      title: `重命名报告「${row.name}」`,
      content: (
        <Input defaultValue={row.name} maxLength={200} data-testid="plan-report-rename-input"
          onChange={(e) => { next = e.target.value; }} />
      ),
      okText: "保存", cancelText: "取消",
      okButtonProps: { "data-testid": "plan-report-rename-ok" } as never,
      onOk: async () => {
        const name = next.trim();
        if (!name) {
          message.error("报告名不能为空");
          return Promise.reject(new Error("empty"));
        }
        try {
          await planApi.renameReport(row.id, { project_id: projectId, name });
          message.success("报告已改名");
          void loadReports();
        } catch {
          return Promise.reject(new Error("rename failed"));
        }
      },
    });
  }

  function removeReport(row: PlanReportListRow): void {
    Modal.confirm({
      centered: true,
      title: `删除报告「${row.name}」？`,
      content: "报告与其全部明细会一起物理删除（后端同事务级联，只删这一份）。不可恢复。",
      okText: "删除", cancelText: "取消",
      okButtonProps: { danger: true, "data-testid": "plan-report-delete-ok" } as never,
      onOk: async () => {
        try {
          await planApi.deleteReport(row.id, { project_id: projectId });
          message.success("报告已删除");
          void loadReports();
        } catch {
          return Promise.reject(new Error("delete failed"));
        }
      },
    });
  }

  const linkColumns: ColumnsType<PlanLinkRow> = [
    { title: "对象", key: "subject",
      render: (_: unknown, r) => (
        <Space size={4} data-testid={"plan-link-row-" + r.id}>
          <Tag style={{ marginInlineEnd: 0 }}
            color={PLAN_SUBJECT_TYPES[r.subject_type]?.color ?? "default"}>
            {PLAN_SUBJECT_TYPES[r.subject_type]?.label ?? r.subject_type}
          </Tag>
          <Typography.Text className="tp-text-sm">{r.subject_name}</Typography.Text>
        </Space>
      ) },
    { title: "对象 id", dataIndex: "subject_id", key: "subject_id", width: 120,
      render: (v: string) => (
        <Typography.Text type="secondary" className="tp-mono tp-text-xs" title={v}>{shortId(v)}</Typography.Text>) },
    { title: "执行人", key: "executor", width: 170,
      render: (_: unknown, r: PlanLinkRow) => {
        const uid = r.executor_id ?? null;
        const label = uid
          ? <span data-testid={"plan-link-executor-" + r.id}>{executorName(uid)}</span>
          : <Typography.Text type="secondary" className="tp-text-sm"
              data-testid={"plan-link-executor-" + r.id}>未指派</Typography.Text>;
        // 没有 link:update 就不摆一个点不动的下拉（只读角色看名字即可）。
        if (!canLinkUpdate) return label;
        return (
          <Select size="small" allowClear data-testid={"plan-link-executor-edit-" + r.id}
            style={{ width: 150 }} value={uid ?? undefined} placeholder="未指派"
            disabled={busyLinkId === r.id} options={memberOptions}
            onChange={(v: string | undefined) => void saveLinkExecutor(r, v)} />
        );
      } },
    // D206 排序把手：只在 canSortLinks（本页覆盖全部关联）时出现——后端要求全覆盖。
    { title: "顺序", key: "sort", width: 96,
      render: (_: unknown, r: PlanLinkRow) => {
        if (!canSortLinks) return null;
        const idx = links.findIndex((l) => l.id === r.id);
        const busy = busyLinkId === r.id;
        return (
          <Space size={2}>
            <Tooltip title={idx <= 0 ? "已在最前" : "上移一格"}>
              <Button size="small" type="text" icon={<ArrowUpOutlined />}
                data-testid={"plan-link-up-" + r.id} disabled={busy || idx <= 0}
                onClick={() => void moveLink(r, -1)} />
            </Tooltip>
            <Tooltip title={idx >= links.length - 1 ? "已在最后" : "下移一格"}>
              <Button size="small" type="text" icon={<ArrowDownOutlined />}
                data-testid={"plan-link-down-" + r.id} disabled={busy || idx >= links.length - 1}
                onClick={() => void moveLink(r, 1)} />
            </Tooltip>
          </Space>
        );
      } },
    { title: "执行结论", key: "result", width: 150,
      render: (_: unknown, r) => r.subject_type === "functional_case"
        ? <FuncResultCell row={funcMap.get(r.id)} linkId={r.id} />
        : <LinkResultCell st={statusMap.get(r.id)} rowId={r.id} /> },
    { title: "环境", key: "env", width: 240,
      render: (_: unknown, r) => {
        const label = r.env_id
          // 有 env id 但清单没取到/查不到名字：画短 id（生码），不编名字（schedules 同款）。
          ? (canEnvRead ? envName(r.env_id) : shortId(r.env_id))
          : <Tooltip title="未单独覆盖：执行时沿用该对象自己的默认环境（后端建关联时抄 subject 的环境）">
              <Typography.Text className="tp-text-sm" type="secondary">{ENV_INHERIT}</Typography.Text>
            </Tooltip>;
        // env 编辑把手同时要求 link:update 与 env:config:read：缺 env 读位时摆一个
        // 永远拉不出选项的空下拉，就是假门（§13 纪律 1）。
        if (!canLinkUpdate || !canEnvRead) return <span data-testid={"plan-link-env-" + r.id}>{label}</span>;
        return (
          <Space size={6} style={{ width: "100%" }}>
            <span className="tp-text-sm" data-testid={"plan-link-env-" + r.id} style={{ maxWidth: 96, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", display: "inline-block" }}>
              {label}
            </span>
            <Select size="small" data-testid={"plan-link-env-edit-" + r.id} allowClear
              style={{ width: 130 }} value={r.env_id ?? undefined}
              disabled={busyLinkId === r.id}
              placeholder={envsError ? "环境清单没取到" : "覆盖…"}
              onChange={(v: string | undefined) => void saveLinkEnv(r, v)}
              options={envs.map((e) => ({ value: e.id, label: e.name }))} />
          </Space>
        );
      } },
    { title: "挂入时间", dataIndex: "created_at", key: "created_at", width: 150,
      render: (v: string | null) => (
        <Typography.Text className="tp-text-sm" data-testid="plan-link-created">
          {fmtTime(v) ?? "—"}
        </Typography.Text>) },
    { title: "操作", key: "ops", width: 240,
      render: (_: unknown, row: PlanLinkRow) => (
        <Space size={6}>
          {/* 功能用例的人工执行入口：权限位 + 归档终态双门（归档后后端 409，不摆假把手）。 */}
          {row.subject_type === "functional_case" && canFuncExec && !plan?.archived && (
            <Button size="small" data-testid={"plan-func-exec-" + row.id}
              onClick={() => setExecTarget(row)}>记录结论</Button>
          )}
          {/* D218：历史入口不看归档/写权限——结论改判后的旧账是事实，只读成员也该看得见 */}
          {row.subject_type === "functional_case" && (
            <Button size="small" data-testid={"plan-func-history-" + row.id}
              onClick={() => setHistTarget(row)}>历史</Button>
          )}
          {canLinkDelete && (
            <Button size="small" danger data-testid={"plan-link-remove-" + row.id}
              disabled={busyLinkId === row.id} onClick={() => removeLink(row)}>摘除</Button>
          )}
        </Space>
      ) },
  ];

  const reportColumns: ColumnsType<PlanReportListRow> = [
    { title: "报告名", dataIndex: "name", key: "name",
      render: (v: string, r) => (
        // 6c 落地：/plan-reports/:id 路由已在 app.tsx（`{path:"plan-reports/:id"}`），
        // 报告名列与 ⑨ 测试同批翻成真链接（plans.tsx 名称列同款形状）。
        <a data-testid={"plan-report-row-" + r.id} onClick={() => nav("/plan-reports/" + r.id)}>{v}</a>
      ) },
    { title: "生成时状态", key: "status", width: 110,
      render: (_: unknown, r) => {
        const m = planDisplayMeta(r.status);
        return <Tag color={m.color} data-testid={"plan-report-status-" + r.id}>{m.label}</Tag>;
      } },
    { title: "通过率", key: "pass", width: 150,
      render: (_: unknown, r) => (
        <Space size={6} data-testid={"plan-report-pass-" + r.id}
          data-rate={String(r.pass_rate)} data-execute-rate={String(r.execute_rate)}>
          <PassRing rate={r.pass_rate} size={30} />
          <span>{ratePct(r.pass_rate)}</span>
        </Space>
      ) },
    { title: "执行率", key: "exec", width: 80,
      render: (_: unknown, r) => <span>{ratePct(r.execute_rate)}</span> },
    { title: "过/败", key: "counts", width: 80,
      render: (_: unknown, r) => (
        <Typography.Text className="tp-text-sm">{r.passed + " / " + r.failed}</Typography.Text>) },
    { title: "生成时间", dataIndex: "created_at", key: "created_at", width: 150,
      render: (v: string | null) => (
        <Typography.Text className="tp-text-sm">{fmtTime(v) ?? "—"}</Typography.Text>) },
  ];
  // D210：操作列只在有 update/delete 其一时出现（两个都缺 = 整列不渲染，不摆空白列）。
  if (canReportUpdate || canReportDelete) {
    reportColumns.push({
      title: "操作", key: "ops", width: 140,
      render: (_: unknown, r: PlanReportListRow) => (
        <Space size={4}>
          {canReportUpdate && (
            <Button size="small" data-testid={"plan-report-rename-" + r.id}
              onClick={() => renameReport(r)}>重命名</Button>
          )}
          {canReportDelete && (
            <Button size="small" danger data-testid={"plan-report-remove-" + r.id}
              onClick={() => removeReport(r)}>删除</Button>
          )}
        </Space>
      ),
    });
  }

  const bugColumns: ColumnsType<PlanBugRow> = [
    { title: "ID", dataIndex: "num", key: "num", width: 90,
      render: (v: number) => <Typography.Text className="tp-text-sm">{v}</Typography.Text> },
    { title: "标题", dataIndex: "title", key: "title",
      render: (v: string, r) => (
        <a data-testid={"plan-bug-row-" + r.id} onClick={() => nav("/defects/" + r.id)}>{v}</a>
      ) },
    { title: "状态", key: "status", width: 100,
      render: (_: unknown, r) => {
        const m = defectStatusMeta(r.status);
        return <Tag color={m.color} data-testid={"plan-bug-status-" + r.id}>{m.label}</Tag>;
      } },
    { title: "优先级", dataIndex: "priority", key: "priority", width: 80 },
    { title: "处理人", key: "handle", width: 120,
      render: (_: unknown, r) => (
        <Typography.Text className="tp-text-sm">
          {r.handle_user_name ?? (r.handle_user_id ? shortId(r.handle_user_id) : "—")}
        </Typography.Text>
      ) },
    { title: "更新时间", dataIndex: "updated_at", key: "updated_at", width: 150,
      render: (v: string | null) => (
        <Typography.Text className="tp-text-sm">{fmtTime(v) ?? "—"}</Typography.Text>) },
  ];

  // 无读权限：什么都渲染不了，也**一条请求都不发**（门在 effect 的 mayRead 上）。
  if (!mayRead) {
    return (
      <Alert type="warning" showIcon style={{ marginTop: 8 }} data-testid="plan-detail-no-read"
        message="当前项目没有 testplan:plan:read 权限"
        description="计划详情（含实时状态）需要读权限，权限位在后端把守。" />
    );
  }
  // D38：撞 403 走权限空页——位名只认后端原话。
  if (planDenied) {
    return <PermEmpty error={planDenied} projectName={project?.name ?? ""} context="查看该测试计划" />;
  }
  if (notFoundMsg) {
    // 「报告没取到」同款（reportDetail.tsx:400）：原话进 description，不 closable。
    return (
      <Alert type="error" showIcon style={{ margin: 24 }} data-testid="plan-detail-not-found"
        message="计划没取到——不存在，或它属于别的项目"
        description={<EchoBlock text={notFoundMsg} testid="plan-detail-not-found-text" />} />
    );
  }
  if (!plan) {
    if (loadError) {
      // 非 closable；重试只在「再试一次真的可能不同」的来路递（D142 口径）——transient 在这里。
      // 404/410 走上面的 notFound 分支，那里**不摆重试**：不存在不是暂时。
      return (
        <div style={{ margin: 24 }}>
          <Alert type="error" showIcon data-testid="plan-detail-load-error"
            message="计划详情加载失败" description={<EchoBlock text={loadError} />} />
          <Button style={{ marginTop: 12 }} data-testid="plan-detail-retry"
            onClick={() => { setLoadError(null); void loadPlan(); void loadStatus(); }}>重试</Button>
        </div>
      );
    }
    return <Spin style={{ display: "block", margin: "20vh auto" }} data-testid="plan-detail-loading" />;
  }

  // 展示态只有 /status 给过这一题的答案：status 没取到时**不画态**（用 archived 这个真实
  // 布尔顶上），不拿 plan 猜一个「未开始」——口径 ① 对态同样成立。
  const dm = status ? planDisplayMeta(status.status) : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <Space style={{ width: "100%", justifyContent: "space-between" }} wrap>
        <Button data-testid="plan-detail-back" onClick={() => nav("/plans")}>返回计划列表</Button>
        <Space>
          {/* D231：关注（写位 :update；缺位不渲染）。星标由 followed 现查结果驱动，
              计数是详情端点现查的 follower_count——读者没有写位也能看到「N 人关注」。 */}
          {canUpdate && (
            <Button loading={followBusy} data-testid="plan-detail-follow"
              data-followed={String(!!plan.followed)}
              icon={<StarOutlined fill={plan.followed ? "currentColor" : "none"}
                style={{ color: plan.followed ? tpv.func.warning : undefined }} />}
              onClick={() => void toggleFollow()}>
              {plan.followed ? "已关注" : "关注"}
            </Button>
          )}
          <Typography.Text className="tp-text-sm" type="secondary"
            data-testid="plan-detail-follower-count">
            {plan.follower_count ?? 0} 人关注
          </Typography.Text>
          <Button icon={<ReloadOutlined />} data-testid="plan-detail-reload"
            onClick={() => {
              void loadPlan(); void loadStatus();
              if (canLinkRead) { void loadLinks(); void loadBugs(); }
              if (canReportRead) void loadReports();
            }}>刷新</Button>
          {/* D225：执行钮只对未归档计划渲染（后端对归档 409；摆一个点了必失败的钮是假门），
              且权限位是独立的 :execute 不是 :update。 */}
          {canExecute && !plan.archived && (
            <Button type="primary" loading={execBusy} data-testid="plan-detail-execute"
              onClick={() => void executePlan()}>执行计划</Button>
          )}
          {/* 归档钮只对未归档计划渲染（终态无反归档——摆了把手就是引人点必失败的假门），
              且权限位是 :manage 不是 :update。 */}
          {canManage && !plan.archived && (
            <Button danger data-testid="plan-detail-archive" onClick={archiveOne}>归档</Button>
          )}
        </Space>
      </Space>

      <Card size="small" data-testid="plan-detail-status-card"
        title={
          <Space wrap size={6}>
            <Typography.Text strong>{plan.name}</Typography.Text>
            {/* 态只有 /status 答过这一题：没取到时不画态（archived 是另一列真实布尔，
                下面的归档 Tag 答它），不拿 plan 编一个「未开始」（口径 ① 对态同样成立）。 */}
            {dm && <Tag color={dm.color} data-testid="plan-detail-display-status">{dm.label}</Tag>}
            {plan.archived
              ? <Tag color="orange" data-testid="plan-detail-archived-tag">已归档</Tag>
              : <Typography.Text className="tp-text-sm" type="secondary">未归档</Typography.Text>}
          </Space>
        }>
        {status ? (
          <>
            <Space size={24} wrap>
              {/* 外壳只挂后端原值（data-rate），百分数**只由 PassRing 从同一个 rate 算一次**。
                  这里先前是自己 `Math.round(status.pass_rate*100)` 再算一遍、和环里那份并存，
                  测试钉的是外壳那个数 ⇒ 有人把 rate 改成 `passed/total` 时外壳跟着变、测试照绿
                  （变异 V1 实测 SURVIVED）。外壳改挂原值后，环是唯一算式，也是唯一断言点。 */}
              <span data-testid="plan-detail-pass-ring" data-rate={String(status.pass_rate)}>
                <PassRing rate={status.pass_rate} size={56} />
              </span>
              <Descriptions size="small" column={4} colon={false} items={[
                // 两个率与六个计数全部直读 /status（口径 ①：页面零除法——data-rate 上钉的是
                // 后端给的原值，测试逐字断言，naive passed/total 复算必红）。
                { key: "pr", label: "通过率", children: (
                  <span data-testid="plan-detail-pass-rate" data-rate={String(status.pass_rate)}>
                    {ratePct(status.pass_rate)}
                  </span>) },
                { key: "er", label: "执行率", children: (
                  <span data-testid="plan-detail-execute-rate" data-rate={String(status.execute_rate)}>
                    {ratePct(status.execute_rate)}
                  </span>) },
                { key: "to", label: "关联总数", children: status.total },
                { key: "ex", label: "已执行", children: status.executed },
                { key: "ig", label: "执行中", children: status.executing },
                { key: "ne", label: "未执行", children: status.not_executed },
                { key: "pa", label: "通过", children: status.passed },
                { key: "fa", label: "未通过", children: status.failed },
                // D325：误报单独一格——它既不计通过也不计失败（executed = 通过 + 未通过 + 误报），
                // 混进「未通过」等于让规则库白配，混进「通过」等于谎报这条过了。
                { key: "fe", label: "误报", children: (
                  <span data-testid="plan-detail-fake-error">{status.fake_error}</span>) },
                // D363：取消单独一格——它不进已执行也不进未通过（executed 口径不动），
                // 但仍占关联总数；藏进「未执行」就看不见取消这件事，画进「未通过」是冤枉。
                { key: "ca", label: "已取消次数", children: (
                  <span data-testid="plan-detail-cancelled">{status.cancelled}</span>) },
              ]} />
            </Space>
            <Typography.Text className="tp-text-sm" type="secondary" style={{ display: "block", marginTop: 8 }}>
              两个率出自后端唯一算式 _rates（分母恒为关联总数；未执行/执行中拉低通过率，
              空计划是 0% 不是 100%）。本页一条除法都不做。
            </Typography.Text>
          </>
        ) : null}
        {/* 计划本体的静态列（PlanOut 真实字段）——与现算数字分区：这些不依赖 /status。 */}
        <Descriptions size="small" column={3} colon={false} style={{ marginTop: status ? 8 : 0 }}
          items={[
            { key: "desc", label: "描述", children: plan.description ?? "—" },
            // D279：阶段/责任人/计划与实际起止（表单可写；没填画「—」，不编默认值）
            { key: "stage", label: "测试阶段", children: (
              <span data-testid="plan-detail-stage">{plan.stage ?? "—"}</span>) },
            { key: "owner", label: "责任人", children: (
              <span data-testid="plan-detail-owner">{plan.owner_name ?? "—"}</span>) },
            { key: "ps", label: "计划开始", children: (
              <span data-testid="plan-detail-planned-start">{fmtTime(plan.planned_start) ?? "—"}</span>) },
            { key: "pe", label: "计划结束", children: (
              <span data-testid="plan-detail-planned-end">{fmtTime(plan.planned_end) ?? "—"}</span>) },
            { key: "as", label: "实际开始", children: (
              <span data-testid="plan-detail-actual-start">{fmtTime(plan.actual_start) ?? "—"}</span>) },
            { key: "ae", label: "实际结束", children: (
              <span data-testid="plan-detail-actual-end">{fmtTime(plan.actual_end) ?? "—"}</span>) },
            { key: "ct", label: "创建时间", children: (
              <span data-testid="plan-detail-created">{fmtTime(plan.created_at) ?? "—"}</span>) },
            { key: "ut", label: "更新时间", children: (
              <span data-testid="plan-detail-updated">{fmtTime(plan.updated_at) ?? "—"}</span>) },
          ]} />
        {status ? null : (
          statusError ? (
            <Alert type="error" showIcon data-testid="plan-detail-status-error"
              message="实时状态没取到（四态与两个率是 /status 现算的，这一屏没有结论可画）"
              description={<EchoBlock text={statusError} />} />
          ) : <Spin size="small" data-testid="plan-detail-status-loading" />
        )}
      </Card>

      {/* D298：MS 的计划详情把「用例 / 缺陷 / 报告」收进页签；本仓原来三张卡纵向堆叠，
          滚到底才知道下面还有报告。这里只换容器：每个页签里仍是原来那张卡，testid 一个不动。
          forceRender 让未激活页签也渲染——四份数据本来就是进页就取的，按需渲染只会让
          「切到报告」多一次白屏，且会把「没有权限」的说明条藏起来。 */}
      <Tabs
        data-testid="plan-detail-tabs"
        items={[
          {
            key: "links",
            label: <span data-testid="plan-tab-links">关联用例</span>,
            forceRender: true,
            children: (
              <>
      {/* ── 关联用例 ── */}
      {canLinkRead ? (
        <Card size="small" title="关联用例" data-testid="plan-detail-links"
          extra={
            <Space size={8}>
              {/* D206：勾选了才出现批量把手（不摆一个永远无效的按钮）。 */}
              {canLinkDelete && picked.length > 0 && (
                <Button danger size="small" data-testid="plan-link-batch-remove"
                  onClick={removePicked}>批量摘除（{picked.length}）</Button>
              )}
              {canLinkCreate && (
                <Button type="primary" size="small" icon={<PlusOutlined />}
                  data-testid="plan-link-create" onClick={() => setPickerOpen(true)}>加关联</Button>
              )}
            </Space>
          }>
          {linksError && (
            <Alert type="error" showIcon style={{ marginBottom: 8 }} data-testid="plan-detail-links-error"
              message="关联列表加载失败" description={<EchoBlock text={linksError} />} />
          )}
          {/* D300：按类型看（MS 计划详情的类型页签）。这是**后端过滤**：
              total 跟着缩，分页脚才会给出真的页数；本地分组会让分母不对。 */}
          <div style={{ marginBottom: 8 }}>
            <Segmented size="small" data-testid="plan-link-type"
              value={linkType ?? "all"}
              onChange={(v) => { setLinkType(v === "all" ? null : String(v)); setLinkCurrent(1); setPicked([]); }}
              options={[
                { value: "all", label: (
                  <span data-testid="plan-link-type-all">
                    全部{status ? " " + status.links.length : ""}
                  </span>) },
                ...LINK_TYPE_ORDER.map((t) => ({
                  value: t,
                  label: (
                    <span data-testid={"plan-link-type-" + t}>
                      {PLAN_SUBJECT_TYPES[t]?.label ?? t}
                      {status ? " " + (linkTypeCounts.get(t) ?? 0) : ""}
                    </span>),
                })),
              ]} />
          </div>
          <Table<PlanLinkRow> size="small" rowKey="id" dataSource={links} columns={linkColumns}
            pagination={false}
            rowSelection={canLinkDelete ? {
              selectedRowKeys: picked,
              onChange: (keys) => setPicked(keys.map(String)),
              getCheckboxProps: (r: PlanLinkRow) => ({ disabled: busyLinkId === r.id }),
            } : undefined}
            locale={{ emptyText: linksError
              ? "没取到关联——原因见上方错误条，点右上角「刷新」重试"
              : linkType
                ? "这个类型在计划里还没有用例（切到「全部」看其他类型）"
                : canLinkCreate ? "还没有关联，点右上角「加关联」" : "还没有关联（你没有 testplan:link:create 权限）" }} />
          {/* 页码与脚注并成一排（卡内脚注格 .tp-cardfoot，口径同列表页）：省下卡体里整整一行。 */}
          <div className="tp-cardfoot">
            <Typography.Text className="tp-cardfoot-note tp-text-sm" type="secondary">
                「执行结论」按 link_id join 实时状态——join 不上画「—」（跨页时是常态，不是没跑过）；
                「执行中」来自 executing 布尔，不混进结论词表。
                「执行人」是指派（executor_id），不是真实执行人（后者见功能结论/报告）；
                排序要求整页装下全部关联，跨页或按类型看时这一列不出把手。
            </Typography.Text>
            <ListPager current={linkCurrent} pageSize={linkPageSize} total={linkTotal}
              onPage={(p) => { setPicked([]); setLinkCurrent(p); }}
              onPageSize={(n) => { setPicked([]); setLinkPageSize(n); }} />
          </div>
        </Card>
      ) : (
        <Alert type="warning" showIcon data-testid="plan-detail-links-noread"
          message="当前项目没有 testplan:link:read 权限"
          description="关联用例清单需要读权限，缺位时这一节整块不演空表。" />
      )}

              </>
            ),
          },
          ...(minderOn ? [{
            key: "minder",
            label: <span data-testid="plan-tab-minder">功能脑图</span>,
            forceRender: true,
            children: (
              <>
      {/* D342：功能脑图（作用域树）——只画本计划挂进的功能用例与用到的模块子树；
          只读结构（canEdit=false，不画模块/便签把手、不拖拽），树上只批执行结论。 */}
      {canLinkRead ? (
        <Card size="small" title="功能脑图" data-testid="plan-detail-minder">
          {minderError && (
            <Alert type="error" showIcon style={{ marginBottom: 8 }} data-testid="plan-detail-minder-error"
              message="计划脑图加载失败" description={<EchoBlock text={minderError} />} />
          )}
          <CaseMindmap projectId={projectId} canEdit={false}
            data={minder ?? undefined}
            caseBadge={(c) => planCaseBadge(c)}
            onMarkResult={canFuncExec && !plan?.archived ? (c) => markPlanCase(c) : undefined}
            onOpenCase={(cid) => nav("/functional/cases/" + cid)} />
        </Card>
      ) : null}
              </>
            ),
          }] : []),
          {
            key: "bugs",
            label: <span data-testid="plan-tab-bugs">计划缺陷</span>,
            forceRender: true,
            children: (
              <>
      {/* ── 计划缺陷（D207：计划内用例关联的缺陷，只读聚合） ── */}
      {canLinkRead ? (
        <Card size="small" title="计划缺陷" data-testid="plan-detail-bugs">
          {bugsError && (
            <Alert type="error" showIcon style={{ marginBottom: 8 }} data-testid="plan-detail-bugs-error"
              message="缺陷清单加载失败" description={<EchoBlock text={bugsError} />} />
          )}
          <Table<PlanBugRow> size="small" rowKey="id" dataSource={bugs} columns={bugColumns}
            pagination={false}
            locale={{ emptyText: bugsError
              ? "没取到缺陷——原因见上方错误条，点右上角「刷新」重试"
              : "这个计划还没有关联缺陷（计划内用例在缺陷详情里关联缺陷后，这里会出现）" }} />
          <div className="tp-cardfoot">
            <Typography.Text className="tp-cardfoot-note tp-text-sm" type="secondary">
                清单按缺陷去重：一条缺陷被计划内多条用例指向也只出一道；只读投影，回收站里的缺陷不出现。
            </Typography.Text>
            <ListPager current={bugCurrent} pageSize={bugPageSize} total={bugTotal}
              onPage={setBugCurrent} onPageSize={setBugPageSize} />
          </div>
        </Card>
      ) : null}

              </>
            ),
          },
          {
            key: "reports",
            label: <span data-testid="plan-tab-reports">计划报告</span>,
            forceRender: true,
            children: (
              <>
      {/* ── 计划报告 ── */}
      {canReportRead ? (
        <Card size="small" title="计划报告" data-testid="plan-detail-reports"
          extra={canReportCreate && (
            <Button size="small" type="primary" loading={reportBusy}
              data-testid="plan-report-generate" onClick={generateReport}>生成报告</Button>
          )}>
          {reportsError && (
            <Alert type="error" showIcon style={{ marginBottom: 8 }} data-testid="plan-detail-reports-error"
              message="报告列表加载失败" description={<EchoBlock text={reportsError} />} />
          )}
          <Table<PlanReportListRow> size="small" rowKey="id" dataSource={reports}
            columns={reportColumns} pagination={false}
            locale={{ emptyText: reportsError
              ? "没取到报告——原因见上方错误条，点右上角「刷新」重试"
              : canReportCreate
                ? "还没有报告——点右上角「生成报告」把当前结论定格成快照"
                : "还没有报告（你没有 testplan:report:create 权限）" }} />
          {/* 页码与脚注并成一排（卡内脚注格 .tp-cardfoot，口径同列表页）：省下卡体里整整一行。 */}
          <div className="tp-cardfoot">
            <Typography.Text className="tp-cardfoot-note tp-text-sm" type="secondary">
                报告是生成时刻的定格快照：此后的执行不动已生成的报告。点报告名进详情页
                （/plan-reports/:id，含明细分页——6c 已落地）。
            </Typography.Text>
            <ListPager current={reportCurrent} pageSize={reportPageSize} total={reportTotal}
              onPage={setReportCurrent} onPageSize={setReportPageSize} />
          </div>
        </Card>
      ) : (
        <Alert type="warning" showIcon data-testid="plan-detail-reports-noread"
          message="当前项目没有 testplan:report:read 权限"
          description="计划报告清单需要读权限，缺位时这一节整块不演空表。" />
      )}
              </>
            ),
          },
        ]}
      />

      {/* D225 执行回执：一条一行，成功与跳过同表（跳过带人话原因）。「投递 ≠ 跑完」
          写在弹层正文里，免得有人等这里出通过率。 */}
      <Modal open={execResult !== null} title="执行计划回执" width={720} centered
        data-testid="plan-execute-modal"
        onCancel={() => setExecResult(null)}
        footer={<Button data-testid="plan-execute-close"
          onClick={() => setExecResult(null)}>知道了</Button>}>
        {execResult && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <Alert
              type={execResult.skipped ? "warning" : "success"} showIcon
              message={`已投递 ${execResult.submitted} 条`
                + (execResult.skipped ? `，${execResult.skipped} 条未投递` : "")}
              description="投递不等于跑完：执行结果去报告中心/任务中心看；未投递的每一条在下面都写了原因。" />
            <Table<PlanExecuteResult["items"][number]> size="small" rowKey="link_id"
              dataSource={execResult.items} pagination={false}
              locale={{ emptyText: "计划里还没有关联用例" }}
              columns={[
                { title: "对象", dataIndex: "subject_name" },
                { title: "类型", dataIndex: "subject_type",
                  render: (t: string) => PLAN_SUBJECT_TYPES[t]?.label ?? t },
                { title: "结果", key: "result",
                  render: (_: unknown, r) => (r.run_id
                    ? <Tag color="blue">已投递</Tag>
                    : <Typography.Text type="secondary">{r.reason ?? "未投递"}</Typography.Text>) },
              ]} />
          </div>
        )}
      </Modal>

      <LinkPickerModal open={pickerOpen} planId={plan.id} projectId={projectId} perms={perms}
        canEnvRead={canEnvRead} envs={envs} envsError={envsError}
        onClose={() => setPickerOpen(false)}
        onCreated={(st) => {
          setPickerOpen(false);
          // D300：正在按类型看、而刚加的不是这一类 → 切到刚加的那一类。
          // 否则「加成功了但列表里没有」会被读成失败。切类型本身会触发重取（依赖变了），
          // 这里不再叠一次 loadLinks——一次写动作只该有一条读请求。
          if (linkType !== null && linkType !== st) { setLinkType(st); setLinkCurrent(1); }
          else void loadLinks();
          void loadStatus(); // 新增一条关联 = 分母变了，状态卡跟着重取
        }} />

      <FuncExecModal open={execTarget !== null} row={execTarget} planId={plan.id}
        projectId={projectId} onClose={() => setExecTarget(null)}
        onDone={() => {
          setExecTarget(null);
          // 结论变了：精确结论（本表）与两率（状态卡）一起重取，两个数字同源不同出口。
          void loadFunctional();
          void loadStatus();
        }} />

      <FunctionalHistoryDrawer target={histTarget} planId={plan.id} projectId={projectId}
        executorName={executorName} onClose={() => setHistTarget(null)} />
    </div>
  );
}

export default function PlanDetailPage() {
  return (
    <div data-testid="page-plan-detail">
      <PageHead title="计划详情" />
      <ProjectGate><Detail /></ProjectGate>
    </div>
  );
}
