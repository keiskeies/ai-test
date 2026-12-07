import EmptyState from "../ui/EmptyState";
// 工作台面板清单（D324）：MS 首页有、本仓首页没有的五块卡。
// 人员概览 / 接口覆盖率 / 缺陷处理人统计 / 计划概览 / 接口变更。
//
// 与 /workbench-stats 的关系（见 workbench.tsx 顶部注释的同一把尺）：
// stats 是右侧四张统计卡 + 趋势 + 待办，本区是下方五块面板。**分开请求、分开渲染**——
// 一块面板失败（比如用户缺某段的授权位，后端对那段回 ok=false）只盖住它自己那张卡，
// 不让一次 403 把整个统计区一起拖黑。这是后端选「第二个端点」的同一理由的镜像。
//
// 诚实条款（与 stats 页同一把尺，逐条都能对上后端 panels.py 的覆盖面字段）：
// - 面板某段 ok=false 时画说明条（缺哪一位），**不画 0**——0 是真实结论，不是「没取到」。
// - 覆盖率没有接口 → coverage_rate=null → 画「—」，绝不画 0%。
// - 接口变更 has_editor_column=false：只画时间，不画「作者」列；后端根本没有编辑者列，
//   拿空串冒充「未知作者」= 假装有一列它没有的数据。
// - 缺陷处理人未指派组叫「未指派」，不是空串：那是「没指派任何人」这个真实状态。
// - 计划概览是单计划面板：没选计划时给 no_plan 说明条，不猜「最新一条」。
// - 接口变更 / 处理人榜 total 与列表长度分开：列表只是前 N 条，超了就写明「另有 N 条」。
//
// 懒加载挂在 workbench.tsx（lazy(() => import("./workbenchPanels"))）：面板区含计划选择器
// 与若干列表，但从首页 index 路由静态引着会让每个页面首屏都背上它；与趋势图的 dynamic
// import 同一理由。
import { useEffect, useState } from "react";
import { Card, Progress, Select, Space, Spin, Statistic, Tag, Typography } from "antd";
import { useNavigate } from "react-router-dom";
import { get } from "../api/client";
import type { ProjectOut } from "../auth/store";
import { planApi, type PlanRow } from "../api/plan";
import { statusMeta } from "../api/defect";
import { fmtTime } from "../shared/timefmt";
import { PLAN_DISPLAY } from "../shared/runVocab";

// ══ 响应类型 ==== 后端返回标注是 BaseModel（@service 不给裸 BaseModel 挂 response_model），
// schema.d.ts 只会给 unknown——与 workbench.tsx 顶部 WorkbenchStats 的写法同一条口径（R129）。
// 字段以后端 app/modules/workbench/panels.py 的 WorkbenchPanelsOut 为准。
export interface PanelState {
  ok: boolean;
  reason?: string | null;
  detail?: string | null;
}
export interface MemberRow {
  user_id: string; user_name: string;
  created: Record<string, number>; owned: Record<string, number>;
  created_total: number; owned_total: number;
}
export interface StaffOverview {
  state: PanelState;
  rows: MemberRow[];
  member_total: number;
  created_types: string[];
  owned_types: string[];
  created_unavailable_types: string[];
}
export interface ApiCoverage {
  state: PanelState;
  definition_total: number;
  with_cases: number;
  in_scenario: number;
  covered: number;
  coverage_rate: number | null;
  scenario_ref_hidden: boolean;
}
export interface DefectHandlerRow {
  user_id: string; user_name: string; total: number; open: number;
  by_status: Record<string, number>;
}
export interface DefectHandlers {
  state: PanelState;
  rows: DefectHandlerRow[];
  statuses: string[];
  total_defects: number;
  truncated: boolean;
}
export interface PlanExecutorRow { user_id: string; user_name: string; total: number }
export interface PlanOverview {
  state: PanelState;
  plan_id: string | null; plan_name: string | null;
  status: string | null; archived: boolean | null;
  total: number; passed: number; failed: number;
  executed: number; executing: number;
  pass_rate: number | null; execute_rate: number | null;
  counts: Record<string, number>;
  by_executor: PlanExecutorRow[];
}
export interface ApiChangeItem {
  id: string; name: string; method: string; path: string;
  updated_at: string | null; case_count: number; scenario_count: number;
}
export interface ApiChanges {
  state: PanelState;
  items: ApiChangeItem[];
  total: number;
  limit: number;
  has_editor_column: boolean;
}
export interface Panels {
  project_id: string;
  window: { days: number; since: string; until: string };
  staff_overview: StaffOverview;
  api_coverage: ApiCoverage;
  defect_handlers: DefectHandlers;
  plan_overview: PlanOverview;
  api_changes: ApiChanges;
}

const NO_DATA = "-";
/** 人员概览的类型 → 名词（渲染成员行的 created/owned 分桶） */
const ASSET_NAME: Record<string, string> = {
  api_definition: "接口", api_case: "用例", functional_case: "功能用例", defect: "缺陷",
  scenario: "场景", ui_case: "UI 用例", adb_case: "ADB", plan_record: "计划",
};

function StateBar({ state }: { state: PanelState }) {
  if (state.ok) return null;
  return (
    <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ margin: 0 }}>
      该模块暂不可用：{state.detail ?? state.reason ?? "未知原因"}
    </Typography.Paragraph>
  );
}

/** 覆盖率：null →「—」，绝不画 0%。 */
function rateText(rate: number | null | undefined): string {
  if (rate === null || rate === undefined || Number.isNaN(rate)) return NO_DATA;
  return (rate * 100).toFixed(1) + "%";
}

// ── 段 1/5：人员概览 ─────────────────────────────────────────────────────────
function StaffPanel({ st }: { st: StaffOverview }) {
  const ownedNames = st.owned_types.length ? st.owned_types.map((t) => ASSET_NAME[t] ?? t).join(" / ") : "无";
  return (
    <Card size="small" title="人员概览" data-testid="wb-panel-staff"
      extra={
        <Typography.Text type="secondary" className="tp-text-sm">
          {st.member_total} 名成员</Typography.Text>
      }>
      <StateBar state={st.state} />
      {st.rows.length === 0 ? (
        <div className="tp-list-window tp-list-window--empty">
          <EmptyState compact title="没有成员" />
        </div>
      ) : (
        <div className="tp-list-window">
          {st.rows.slice(0, 8).map((r) => (
            <div key={r.user_id} data-testid={"wb-panel-staff-row-" + r.user_id} className="tp-text-sm">
              <Space size={8} wrap style={{ width: "100%" }}>
                <Typography.Text strong style={{ minWidth: 90 }} ellipsis>{r.user_name}</Typography.Text>
                <Typography.Text type="secondary">创建 {r.created_total ?? 0}</Typography.Text>
                <Typography.Text type="secondary">负责 {r.owned_total ?? 0}</Typography.Text>
                {/* 分桶明细：只在有内容时列，避免一行空标签刷屏 */}
                {r.created_total > 0 && (
                  <Typography.Text type="secondary">
                    （{st.created_types.map((t) => t in r.created
                      ? `${ASSET_NAME[t] ?? t} ${r.created[t]}` : null).filter(Boolean).join(" / ")}）
                  </Typography.Text>
                )}
              </Space>
            </div>
          ))}
          {st.member_total > 8 && (
            <Typography.Text type="secondary" className="tp-text-sm">
              另有 {st.member_total - 8} 名成员未列出
            </Typography.Text>
          )}
        </div>
      )}
      {st.created_unavailable_types.length > 0 && (
        <Typography.Text type="secondary" className="tp-text-sm">
          {st.created_unavailable_types.map((t) => ASSET_NAME[t] ?? t).join(" / ")} 无创建者列，
          仅统计「负责」轴（{ownedNames}）
        </Typography.Text>
      )}
    </Card>
  );
}

// ── 段 2/5：接口覆盖率 ──────────────────────────────────────────────────────
function CoveragePanel({ c }: { c: ApiCoverage }) {
  const coveredDesc = rateText(c.coverage_rate);
  const pct = c.coverage_rate === null ? 0 : Math.round(c.coverage_rate * 100);
  return (
    <Card size="small" title="接口覆盖率" data-testid="wb-panel-coverage"
      extra={<Typography.Text type="secondary" className="tp-text-sm">有（用例或场景步骤）数 / 接口总数</Typography.Text>}>
      <StateBar state={c.state} />
      {c.state.ok && (
        <>
          <Statistic title="覆盖率" value={coveredDesc} />
          {c.coverage_rate !== null && (
            <Progress percent={pct} showInfo={false} size="small" />
          )}
          <Typography.Text type="secondary" className="tp-text-sm">
            覆盖 {c.covered} / {c.definition_total} · 有用例 {c.with_cases} · 被场景引用 {c.in_scenario}
          </Typography.Text>
          {c.scenario_ref_hidden && (
            <div>
              <Typography.Text type="secondary" className="tp-text-sm">
                （无场景读取权限：引用数已含场景半步，但引用明细不显示）
              </Typography.Text>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

// ── 段 3/5：缺陷处理人统计 ──────────────────────────────────────────────────
function HandlersPanel({ h }: { h: DefectHandlers }) {
  return (
    <Card size="small" title="缺陷处理人统计" data-testid="wb-panel-handlers"
      extra={<Typography.Text type="secondary" className="tp-text-sm">共 {h.total_defects} 条（回收站不进）</Typography.Text>}>
      <StateBar state={h.state} />
      {h.state.ok && h.rows.length === 0 ? (
        <div className="tp-list-window tp-list-window--empty">
          <EmptyState compact title="还没有缺陷" />
        </div>
      ) : (
        h.state.ok && (
          <>
            <div className="tp-list-window">
              {h.rows.map((r) => (
                <div key={r.user_id || "__unassigned__"} data-testid={"wb-panel-handler-" + (r.user_id || "unassigned")}
                  className="tp-text-sm">
                  <Space size={8} wrap style={{ width: "100%" }}>
                    <Typography.Text strong ellipsis style={{ maxWidth: 130 }}>{r.user_name}</Typography.Text>
                    <Typography.Text type="secondary">共 {r.total} · 活跃 {r.open}</Typography.Text>
                    {topStatusTag(r)}
                  </Space>
                </div>
              ))}
            </div>
            {h.truncated && (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="wb-panel-handlers-more">
                另有处理人未列出
              </Typography.Text>
            )}
          </>
        )
      )}
    </Card>
  );
}

/** 取该处理人条数最多的那个状态的标签。词表内的给词表色；词表外的渲染原文（R112）。 */
function topStatusTag(r: DefectHandlerRow) {
  const entries = Object.entries(r.by_status).sort(([, a], [, b]) => b - a);
  if (entries.length === 0) return null;
  const [s, n] = entries[0];
  const m = statusMeta(s);
  return <Tag color={m.color}>{m.label} {n}</Tag>;
}

// ── 段 4/5：计划概览 ────────────────────────────────────────────────────────
function PlanPanel({ p }: { p: PlanOverview }) {
  const nav = useNavigate();
  const disp = p.status ? PLAN_DISPLAY[p.status] : null;
  return (
    <Card size="small" title="计划概览" data-testid="wb-panel-plan"
      extra={
        p.plan_id ? (
          <Space size={8}>
            {disp && <Tag color={disp.color}>{disp.label}</Tag>}
            {p.archived && <Tag>已归档</Tag>}
          </Space>
        ) : null
      }>
      <StateBar state={p.state} />
      {p.state.ok && (
        <>
          {p.plan_name && (
            <Typography.Text strong data-testid="wb-panel-plan-name"
              onClick={() => p.plan_id && nav("/plans/" + p.plan_id)}
              style={{ cursor: "pointer" }}>{p.plan_name}</Typography.Text>
          )}
          <div className="tp-text-sm">
            {p.total > 0 ? (
              <>
                <Statistic title="通过率" value={rateText(p.pass_rate)} />
                <Progress percent={p.total ? Math.round((p.executed / p.total) * 100) : 0}
                  size="small" showInfo={false} />
                <Typography.Text type="secondary">执行 {p.executed} / {p.total} ·
                  通过 {p.passed} · 失败 {p.failed}</Typography.Text>
              </>
            ) : (
              <Typography.Text type="secondary">空计划（没有关联用例）</Typography.Text>
            )}
          </div>
          {p.by_executor.length > 0 && (
            <div className="tp-text-sm">
              <Typography.Text type="secondary">按执行人：</Typography.Text>
              {p.by_executor.map((e) => (
                <Tag key={e.user_id || "__unassigned__"} data-testid={"wb-panel-plan-ex-" + (e.user_id || "unassigned")}>
                  {e.user_name} {e.total}
                </Tag>
              ))}
            </div>
          )}
        </>
      )}
    </Card>
  );
}

// ── 段 5/5：接口变更 ────────────────────────────────────────────────────────
function ChangesPanel({ c }: { c: ApiChanges }) {
  const nav = useNavigate();
  return (
    <Card size="small" title="接口变更" data-testid="wb-panel-changes"
      extra={<Typography.Text type="secondary" className="tp-text-sm">窗口内 {c.total} 条</Typography.Text>}>
      <StateBar state={c.state} />
      {c.state.ok && c.items.length === 0 ? (
        <div className="tp-list-window tp-list-window--empty">
          {/* D417 判定：正当无把手（只读摘要卡）。这个「窗口」由后端统计口径定死，
              本卡乃至整个工作台都没有可操作的窗口/筛选控件——就地既清不掉也换不了，
              挂任何钮都是假把手；「去接口管理看看」则是指路文字，比没有更糟。 */}
          <EmptyState compact variant="filtered" title="窗口内没有接口变更" />
        </div>
      ) : c.state.ok ? (
        <>
          <div className="tp-list-window">
            {c.items.map((it) => (
              <div key={it.id} className="tp-text-sm" data-testid={"wb-panel-change-" + it.id}>
                <Space size={8} wrap>
                  <Tag color={it.method === "GET" ? "green" : "blue"}>{it.method}</Tag>
                  <Typography.Link ellipsis style={{ maxWidth: 220 }}
                    onClick={() => nav("/api")}>{it.name}</Typography.Link>
                  <Typography.Text type="secondary" ellipsis style={{ maxWidth: 180 }}>{it.path}</Typography.Text>
                  <Typography.Text type="secondary" className="tp-text-sm" style={{ whiteSpace: "nowrap" }}>
                    {fmtTime(it.updated_at, { seconds: false }) ?? "—"}
                  </Typography.Text>
                  {it.case_count > 0 && (
                    <Tag>{it.case_count} 用例{it.scenario_count ? ` · ${it.scenario_count} 场景引用` : ""}</Tag>
                  )}
                </Space>
              </div>
            ))}
          </div>
          {c.total > c.items.length && (
            <Typography.Text type="secondary" className="tp-text-sm" data-testid="wb-panel-changes-more">
              另有 {c.total - c.items.length} 条未列出
            </Typography.Text>
          )}
        </>
      ) : null}
    </Card>
  );
}

// ── 组合区 ──────────────────────────────────────────────────────────────────
export default function WorkbenchPanels({ project }: { project: ProjectOut }) {
  const [data, setData] = useState<Panels | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  // 计划选择器：单计划面板必须给 plan_id；取列表供下拉。选中后一次请求带上 plan_id，
  // **五张面板同一次响应**（后端逐段降级：别的段照常出数），不再开第二份请求把面板拆开。
  const [plans, setPlans] = useState<PlanRow[]>([]);
  const [planId, setPlanId] = useState<string | undefined>(undefined);

  useEffect(() => {
    let dead = false;
    const q = planId ? "&plan_id=" + encodeURIComponent(planId) : "";
    setLoading(true);
    get<Panels>("/workbench-panels?project_id=" + encodeURIComponent(project.id) + q, {
      silent: true,
    })
      .then((r) => { if (!dead) { setData(r); setFailed(false); } })
      .catch(() => { if (!dead) { setData(null); setFailed(true); } })
      .finally(() => { if (!dead) setLoading(false); });
    return () => { dead = true; };
  }, [project.id, planId]);

  // 计划列表（供下拉）：取当前项目前 100 条
  useEffect(() => {
    let dead = false;
    planApi.list({ project_id: project.id, current: 1, size: 100 })
      .then((r) => { if (!dead) setPlans(r.items); })
      .catch(() => { /* 列表失败不断面板——计划概览没选计划时给 no_plan 说明 */ });
    return () => { dead = true; };
  }, [project.id]);

  if (failed) {
    return (
      <Card size="small" data-testid="wb-panels-failed">
        <Typography.Text type="secondary" className="tp-text-sm">
          面板未加载（本次请求失败）——以上「-」/空表示没取到，不是 0
        </Typography.Text>
      </Card>
    );
  }
  if (!data) {
    return <Card size="small" loading={loading} data-testid="wb-panels-loading" />;
  }

  return (
    <div data-testid="wb-panels">
      {/* 这一段是「面板区」的区块头：与上方卡片的 16px 卡距相比，它需要**更像标题而不是一行控件**。
          改版前是「一句 strong 文案 + 下拉 + 一句长说明」挤在一行里，读起来像漏进正文的调试控件，
          而且和下面 4 张卡头的 16/600 不是一个层级。现在按区块头画：标题一行、口径一行。 */}
      <div className="tp-band-head">
        <div className="tp-band-title">工作台面板</div>
        <div className="tp-band-desc">
          计划概览是单计划面板
          <Select
            data-testid="wb-panel-plan-select"
            style={{ minWidth: 200, marginInline: 8 }}
            placeholder="选一个计划看计划概览"
            allowClear
            showSearch
            optionFilterProp="label"
            value={planId}
            onChange={(v?: string) => setPlanId(v ?? undefined)}
            options={plans.map((p) => ({ value: p.id, label: p.name }))}
          />
          选后该卡显示所选计划的进度
        </div>
      </div>
      <Spin spinning={loading}>
      <div className="tp-wall" style={{ marginTop: 0 }}>
        <StaffPanel st={data.staff_overview} />
        <CoveragePanel c={data.api_coverage} />
        <HandlersPanel h={data.defect_handlers} />
        <PlanPanel p={data.plan_overview} />
        <ChangesPanel c={data.api_changes} />
      </div>
      </Spin>
    </div>
  );
}
