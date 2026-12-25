// 项目首页（G10，路由 /projects/:id/home）：**按 :id 看任意项目**的首页，不依赖顶栏
// 「当前项目」——这是从项目列表点进来的落地页，此刻的 current project 可能还是另一个项目，
// 所以本页所有取数都显式带 project_id，不读 useAuth().project，也不套 ProjectGate
// （ProjectGate 的语义是「本页数据挂在当前项目下」，与这里相反）。
//
// 数据源（全部核过后端源码）：
// · GET /projects/{id}         详情（ensure_member：非成员 403 → 画 locked，不演数据）。
// · GET /workbench-stats?project_id=  perm workbench:read（workbench/services.py:291）。
//   silent 请求：失败不弹 toast，页面自己说「未加载……不是 0」（workbench.tsx 同口径）。
// · 环境组 / 公共脚本计数走 api/projectAssets（GET /env-groups、/public-scripts 无分页，
//   items.length 就是真实计数）；各按自己的权限位（env:group:read / project:script:read）
//   决定拉不拉——缺位就画「缺权限位」，不拉请求也不画 0。
//
// 诚实口径：通过率 null →「-」不画 0%；runs_7d=0 是「没发生」（空态），0–1 有效分母日是
// 「不够画」（trendDensity 的 single 档）；「我最近编辑」的覆盖面按 my_recent_edits_types 如实标注。
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { Alert, Button, Card, List, Space, Spin, Tag, Tooltip, Typography } from "antd";
import { InfoCircleOutlined, PlusOutlined, TeamOutlined, UsergroupOutlined, ApiOutlined,
  FolderOutlined, CodeOutlined, FileTextOutlined, MobileOutlined, EditOutlined } from "../ui/icons";
import { get } from "../api/client";
import { projectsApi, type ProjectMemberRow, type ProjectRow } from "../api/projects";
import { projectAssetsApi } from "../api/projectAssets";
import { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import EmptyState from "../ui/EmptyState";
import StatBlock from "../ui/StatBlock";
import { fmtTime } from "../shared/timefmt";
import { fmtCount, NO_DATA } from "../shared/numfmt";
import { trendDensity, trendSparseNote, TREND_CALIBER_TIP } from "./workbenchTrendRules";
import { STATUSES, SUBJECT_TYPES, vocabMeta } from "../shared/runVocab";
import type { WorkbenchStats } from "./workbench";

// 懒加载与 workbench.tsx 同一理由（bundle 纪律）：echarts 不進首屏 chunk。
const WorkbenchTrend = lazy(() => import("./workbenchTrend"));

/** 与 workbench.tsx:110 fmtRate 同口径（null →「-」，绝不 0%）；不 import 过来是为了
 *  不把整页 workbench（含 ImportWizard/待办区）拖进本页 chunk。两处同一把尺：
 *  (rate * 100).toFixed(1) + "%"。 */
function fmtRate(rate: number | null | undefined): string {
  if (rate === null || rate === undefined || Number.isNaN(rate)) return NO_DATA;
  return (rate * 100).toFixed(1) + "%";
}

const ASSET_TYPE_NAMES: Record<string, string> = {
  api_definition: "接口", api_case: "用例", scenario: "场景", ui_case: "UI 用例", adb_case: "ADB",
};
const ASSET_TYPE_ORDER = ["api_definition", "api_case", "scenario", "ui_case", "adb_case"];
// 与 projects.tsx 同一张展示兜底表（权限判定仍走 my_perms，不从这里推）。
const ROLE_NAMES: Record<string, string> = {
  SYSTEM_ADMIN: "系统管理员", PROJECT_ADMIN: "项目管理员", MEMBER: "测试工程师", READONLY: "只读",
};

// 与 workbench.tsx:246 同表：只有这两类在本仓有可跳转的详情页；未知类型画纯文本不给死链。
const EDIT_ROUTES: Record<string, string> = { scenario: "/scene/", ui_case: "/ui/cases/" };

/** 「覆盖范围」附注：只点名没进本榜的类别，由后端下发的 types 推（workbench.tsx:126 同式）。 */
function editScopeNote(types: string[]): string {
  const off = ASSET_TYPE_ORDER.filter((t) => !types.includes(t)).map((t) => ASSET_TYPE_NAMES[t]);
  return off.length ? `（${off.join(" / ")} 未进本榜）` : "";
}

function Section({ title, tip, children }: { title: string; tip?: string; children: ReactNode }) {
  return (
    <Card size="small" style={{ marginBottom: "var(--tp-gap-md)" }}
      title={tip ? (
        <Space size={6}>
          {title}
          <Tooltip title={tip}>
            <Button size="small" type="text" aria-label="口径说明" icon={<InfoCircleOutlined />} />
          </Tooltip>
        </Space>
      ) : title}>
      {children}
    </Card>
  );
}

export default function ProjectHomePage() {
  const { id } = useParams<{ id: string }>();
  const nav = useNavigate();
  const { user } = useAuth();
  const isSysAdmin = Boolean(user?.is_system_admin);

  const [project, setProject] = useState<ProjectRow | null>(null);
  // detailState：loading / ok / forbidden（403，非成员）/ error（其它失败）
  const [detailState, setDetailState] = useState<"loading" | "ok" | "forbidden" | "error">("loading");
  const [stats, setStats] = useState<WorkbenchStats | null>(null);
  const [statsFailed, setStatsFailed] = useState(false);
  const [envCount, setEnvCount] = useState<number | null>(null);
  const [scriptCount, setScriptCount] = useState<number | null>(null);
  // D847：MS 项目信息卡上有一行「管理员」。本仓 ProjectOut 没有 admin 字段，只能从
  // 真实成员表里按 PROJECT_ADMIN 角色找；取不到就画「—」，不拿创建人冒充管理员。
  const [adminNames, setAdminNames] = useState<string[] | null>(null);
  const switchProject = useAuth((s) => s.setProject);

  const loadDetail = useCallback(async () => {
    if (!id) return;
    setDetailState("loading");
    try {
      setProject(await projectsApi.get(id));
      setDetailState("ok");
    } catch (e) {
      setProject(null);
      setDetailState((e as { status?: number }).status === 403 ? "forbidden" : "error");
    }
  }, [id]);
  useEffect(() => { void loadDetail(); }, [loadDetail]);

  const perms = patternsForProject(project, isSysAdmin);
  const canStats = detailState === "ok" && can(perms, "workbench:read");
  const canEnv = detailState === "ok" && can(perms, "env:group:read");
  const canScript = detailState === "ok" && can(perms, "project:script:read");

  const loadStats = useCallback(async () => {
    if (!id || !canStats) return;
    setStatsFailed(false);
    try {
      setStats(await get<WorkbenchStats>("/workbench-stats" + "?project_id=" + encodeURIComponent(id), { silent: true }));
    } catch {
      setStats(null); setStatsFailed(true);
    }
  }, [id, canStats]);
  useEffect(() => { void loadStats(); }, [loadStats]);

  const loadCounts = useCallback(async () => {
    if (!id) return;
    if (canEnv) {
      try { setEnvCount((await projectAssetsApi.envGroups(id)).items.length); } catch { setEnvCount(null); }
    }
    if (canScript) {
      try { setScriptCount((await projectAssetsApi.scripts(id)).items.length); } catch { setScriptCount(null); }
    }
  }, [id, canEnv, canScript]);
  useEffect(() => { void loadCounts(); }, [loadCounts]);

  useEffect(() => {
    if (detailState !== "ok" || !id) return;
    let alive = true;
    projectsApi.members(id).then((r) => {
      if (!alive) return;
      const admins = (r.items as ProjectMemberRow[])
        .filter((m) => m.role_code === "PROJECT_ADMIN")
        .map((m) => m.name || m.account);
      setAdminNames(admins);
    }).catch(() => { if (alive) setAdminNames(null); });
    return () => { alive = false; };
  }, [detailState, id]);

  // 若本页看的恰好是当前项目，同步刷新顶栏快照不是本页职责——不做，避免和 ProjectGate
  // 的持久化（tp_project）抢写。

  const validRateDays = useMemo(
    () => (stats ? stats.daily.filter((d) => d.pass_rate !== null).length : 0),
    [stats]);
  const density = trendDensity(validRateDays);
  // C-5「失败 TOP1」副行的对象类型：只认载荷里真有的 subject_type，经共用词表
  // shared/runVocab 的 SUBJECT_TYPES 翻译（未知码原样生码，宁可生码不可撒谎）。
  // **当前后端载荷没有这个字段**（TopFailScenario 只有 id/name/fail_count，
  // workbench/services.py:72-75），且聚合只数 stype=="scenario" 的行（:341）——
  // 所以今天副行画不出类型。不许写死「场景」二字代替：那是把后端一条 if 的巧合
  // 说成数据事实，聚合口径一改（或换真带类型的载荷）这行字就开始撒谎。
  // 后端的 subject_type 字段与 workbench.tsx 那半的标题统一都是 NEEDS SHARED（见上报）。
  const topFailType = (stats?.top_fail as { subject_type?: string } | null | undefined)?.subject_type;
  const totalAssets = stats
    ? ASSET_TYPE_ORDER.reduce((acc, t) => acc + stats.assets[t as keyof WorkbenchStats["assets"]], 0)
    : null;

  if (detailState === "loading") {
    return (
      <div data-testid="page-project-home" className="tp-fill-stack">
        <PageHead title="项目首页" />
        <Spin data-testid="ph-loading" style={{ display: "block", margin: "80px auto" }} />
      </div>
    );
  }
  if (detailState === "forbidden") {
    return (
      <div data-testid="page-project-home" className="tp-fill-stack">
        <PageHead title="项目首页" />
        <Card size="small" data-testid="ph-forbidden-card">
          <EmptyState variant="locked" testId="ph-forbidden" title="你不是这个项目的成员，首页不可见"
            desc="首页只对项目成员开放：后端逐请求核对你的成员身份，不是「权限没给到」，这里也不展示任何数字。" />
          <div style={{ marginTop: "var(--tp-gap-sm)" }}>
            <Button data-testid="ph-back-to-projects" onClick={() => nav("/projects")}>回项目列表</Button>
          </div>
        </Card>
      </div>
    );
  }
  if (detailState === "error") {
    return (
      <div data-testid="page-project-home" className="tp-fill-stack">
        <PageHead title="项目首页" />
        <Card size="small" data-testid="ph-error-card">
          <EmptyState variant="error" testId="ph-error" title="项目详情没取到，不是项目不存在"
            desc="网络或后端异常都会走到这里；「-」在本页一律表示没取到，不是 0。"
            primary={<Button size="small" type="primary" data-testid="ph-retry" onClick={() => void loadDetail()}>重试</Button>} />
        </Card>
      </div>
    );
  }

  const p = project!;
  // 本页是按 URL 里的 :id 打开的项目；点右侧入口去的是「当前项目」页（设置/环境/文件），
  // 所以先把顶栏当前项目切到这个项目，否则会打开另一个项目的资料——那是错人错账。
  const openProjectPage = (to: string) => {
    switchProject({ id: p.id, name: p.name, description: p.description ?? null, status: p.status,
      my_role: p.my_role ?? "", my_perms: p.my_perms ?? [] });
    nav(to);
  };
  return (
    <div data-testid="page-project-home" className="tp-fill-stack">
      <PageHead title={`项目首页 · ${p.name}`}
        desc={p.description ?? "本页按 URL 里的项目 ID 取数，不跟随顶栏当前项目。"} />
      <div className="tp-fill tp-fill-body" style={{ overflowY: "auto" }}>
        {p.archived && (
          <Alert type="warning" showIcon style={{ marginBottom: "var(--tp-gap-md)" }} data-testid="ph-archived-banner"
            message="项目已归档：只读态。新建/编辑会被后端 ensure_project_writable 拦下；回项目列表可取消归档。" />
        )}

        {/* D847：对齐 MS 项目首页的「项目信息」版式——左卡项目资料、右卡七条图标入口。
            MS 顶部的 项目信息/项目成员/项目环境/文件管理/更多选项 五视图在本仓已有
            「项目设置」那套（settings.tsx → ProjectSettingsShell），此处不重做第二套页签，
            只把右侧入口接到那些真实页面，并先切当前项目再跳。 */}
        <div data-testid="ph-info-layout"
          style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))",
            gap: "var(--tp-gap-md)", alignItems: "start", marginBottom: "var(--tp-gap-md)" }}>
          <div className="tp-card" data-testid="ph-summary" style={{ padding: "28px 24px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 14 }}>
              <Typography.Text strong data-testid="ph-summary-name"
                style={{ fontSize: 18, color: "var(--tp-primary-600)" }}>{p.name}</Typography.Text>
              {p.archived && <Tag data-testid="ph-summary-archived">已归档</Tag>}
              {can(perms, "project:update") && (
                <Button size="small" type="text" data-testid="ph-edit-project"
                  aria-label="编辑项目" title="编辑项目" icon={<EditOutlined />}
                  onClick={() => nav(`/projects?edit=${encodeURIComponent(p.id)}`)} />
              )}
            </div>
            <div data-testid="ph-summary-desc" style={{ marginBottom: 14, wordBreak: "break-word" }}>
              <Typography.Text type="secondary">项目描述：</Typography.Text>
              <Typography.Text type={p.description ? undefined : "secondary"}>
                {p.description ?? "这个项目还没有填写描述。"}
              </Typography.Text>
            </div>
            <div data-testid="ph-summary-facts" style={{ display: "grid", rowGap: 10 }}>
              <Typography.Text>
                管理员：<Typography.Text data-testid="ph-summary-admin">
                  {adminNames === null ? NO_DATA : (adminNames.length ? adminNames.join("、") : NO_DATA)}
                </Typography.Text>
              </Typography.Text>
              <Typography.Text>
                创建人：<Typography.Text data-testid="ph-summary-creator">{p.created_by_name ?? NO_DATA}</Typography.Text>
              </Typography.Text>
              <Typography.Text>
                项目成员：<Typography.Text data-testid="ph-summary-members">{fmtCount(p.member_count)}</Typography.Text>
              </Typography.Text>
              <Typography.Text>
                创建时间：<Typography.Text data-testid="ph-summary-created">
                  {p.created_at ? (fmtTime(p.created_at) ?? NO_DATA) : NO_DATA}
                </Typography.Text>
              </Typography.Text>
              <Typography.Text type="secondary" className="tp-text-sm">
                我的角色：<Typography.Text data-testid="ph-summary-role">
                  {p.my_role ? (ROLE_NAMES[p.my_role] ?? p.my_role) : NO_DATA}
                </Typography.Text>
              </Typography.Text>
              <Typography.Text type="secondary" className="tp-text-sm">
                项目 ID：<Typography.Text code data-testid="ph-summary-id">{p.id}</Typography.Text>
              </Typography.Text>
            </div>
          </div>

          <div className="tp-card" data-testid="ph-project-entries" style={{ padding: "10px 8px" }}>
            {([
              ['members', '项目成员', '添加项目成员以及项目成员管理', '/settings', '', TeamOutlined],
              ['groups', '用户组与权限', '添加用户组与权限以及全局配置', '/settings?tab=project-user-groups', 'project:user_group:read', UsergroupOutlined],
              ['envs', '项目环境', '项目运行环境以及全局配置', '/environments', 'env:config:read', ApiOutlined],
              ['files', '文件管理', 'jar包以及资源文件管理', '/files', 'file:file:read', FolderOutlined],
              ['snippets', '自定义代码片段', '本仓暂无对应页面', '', '', CodeOutlined],
              ['audit', '操作日志', '项目全部操作过程', '/settings?tab=audit', 'project:audit:read', FileTextOutlined],
              ['apps', '应用管理', '本仓暂无对应页面', '', '', MobileOutlined],
            ] as const).map(([key, title, sub, to, perm, Icon]) => {
              const allowed = perm === "" || can(perms, perm);
              if (!allowed) return null;
              const clickable = to !== "";
              return (
                <button key={key} type="button" data-testid={"ph-entry-" + key}
                  disabled={!clickable} onClick={clickable ? () => openProjectPage(to) : undefined}
                  style={{ display: "flex", alignItems: "center", gap: 12, width: "100%",
                    padding: "12px 12px", background: "none", border: "none",
                    cursor: clickable ? "pointer" : "not-allowed", textAlign: "left",
                    opacity: clickable ? 1 : 0.55 }}>
                  <Icon size={22} style={{ color: "var(--tp-primary-600)", flex: "0 0 auto" }} />
                  <span>
                    <span style={{ display: "block", fontSize: 14, color: "var(--tp-text-1)" }}>{title}</span>
                    <span className="tp-text-sm" style={{ color: "var(--tp-text-3)" }}>{sub}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <Section title="快捷入口" tip="只列当前角色有读取权限的入口；无权限的入口不渲染。">
          <Space size={8} wrap data-testid="ph-quick-entries">
            {([
              ["cases", "功能用例", "/functional/cases", "functional:case:read"],
              ["api", "接口测试", "/api", "api:def:read"],
              ["scene", "场景编排", "/scene", "scenario:read"],
              ["plans", "测试计划", "/plans", "testplan:plan:read"],
              ["defects", "缺陷", "/defects", "defect:defect:read"],
              ["environments", "环境配置", "/environments", "env:config:read"],
              ["versions", "版本管理", "/project-versions", "project:version:read"],
              ["settings", "项目设置", "/settings", ""],
            ] as const).map(([key, label, to, perm]) => (
              (perm === "" || can(perms, perm)) ? (
                <Button key={key} size="small" data-testid={"ph-quick-" + key}
                  onClick={() => nav(to)}>{label}</Button>
              ) : null
            ))}
          </Space>
        </Section>

        <Section title="近 7 天执行与通过率" tip="通过率口径与工作台一致：null（无有效分母）画「-」，不画 0%。">
          {!canStats ? (
            <Typography.Text type="secondary" className="tp-text-sm" data-testid="ph-stats-locked">
              缺少 workbench:read 权限位，本段不请求、不画数。
            </Typography.Text>
          ) : statsFailed ? (
            <Typography.Text type="danger" data-testid="ph-stats-failed" className="tp-text-sm">
              统计未加载（本次请求失败）——以下「{NO_DATA}」表示没取到，不是 0
            </Typography.Text>
          ) : !stats ? (
            <Spin data-testid="ph-stats-loading" />
          ) : (
            <div className="tp-statstrip" data-testid="ph-stat-strip">
              <StatBlock size="md" label="近 7 天执行" value={stats.runs_7d} unit="次"
                hint={`窗口 ${stats.window.days} 天`} testId="ph-runs-7d" />
              <StatBlock size="md" label="近 7 天通过率" value={fmtRate(stats.pass_rate)}
                hint={`有效分母天数 ${validRateDays} / ${stats.window.days}`} testId="ph-pass-rate" />
              <StatBlock size="md" label="资产总数（五类）" value={totalAssets}
                hint={stats.assets
                  ? ASSET_TYPE_ORDER.map((t) => `${ASSET_TYPE_NAMES[t]} ${stats.assets[t as keyof WorkbenchStats["assets"]]}`).join(" · ")
                  : undefined}
                testId="ph-assets-total" />
              <StatBlock size="md" label="失败 TOP1"
                value={stats.top_fail ? stats.top_fail.subject_name : "无"}
                hintTone={stats.top_fail ? "danger" : "default"}
                hint={stats.top_fail
                  ? [topFailType ? vocabMeta(SUBJECT_TYPES, topFailType).label : null,
                     `失败 ${stats.top_fail.fail_count} 次`].filter(Boolean).join(" · ")
                  : "窗口内没有失败记录"}
                testId="ph-top-fail" />
              <StatBlock size="sm" label="环境组"
                value={canEnv ? envCount : NO_DATA}
                hint={canEnv ? (envCount === null ? "没取到，不是 0" : "GET /env-groups 全量计数") : "缺 env:group:read"}
                testId="ph-env-count" />
              <StatBlock size="sm" label="公共脚本"
                value={canScript ? scriptCount : NO_DATA}
                hint={canScript ? (scriptCount === null ? "没取到，不是 0" : "GET /public-scripts 全量计数") : "缺 project:script:read"}
                testId="ph-script-count" />
            </div>
          )}
        </Section>

        {stats && (
          <Section title="近 7 天通过率趋势" tip={TREND_CALIBER_TIP}>
            {statsFailed ? (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="ph-trend-failed">未加载（本次请求失败）——不代表 0</Typography.Text>
            ) : stats.runs_7d === 0 ? (
              <EmptyState compact testId="ph-trend-empty" title="近 7 天还没有执行记录"
                desc="去运行一次场景或用例，这里会出现每日通过率。"
                primary={<Button size="small" type="primary" data-testid="ph-trend-go-runs" onClick={() => nav("/runs")}>查看运行记录</Button>} />
            ) : density === "chart" ? (
              <Suspense fallback={<Spin style={{ display: "block", margin: "40px auto" }} />}>
                <WorkbenchTrend points={stats.daily} />
              </Suspense>
            ) : (
              <div className="tp-trend-sparse" data-testid="ph-trend-sparse">
                <span className="tp-display tp-num">{fmtRate(stats.pass_rate)}</span>
                <span className="tp-text-sm tp-secondary" data-testid="ph-trend-sparse-note">
                  {trendSparseNote(validRateDays)}
                </span>
                <Button type="link" size="small" data-testid="ph-trend-go-runs" onClick={() => nav("/runs")}>
                  查看运行记录
                </Button>
              </div>
            )}
          </Section>
        )}

        <Section title="最近执行">
          {!stats ? (
            <Typography.Text type="secondary" className="tp-text-sm" data-testid="ph-runs-na">
              {statsFailed ? "未加载（本次请求失败）——不代表没有执行" : "未加载"}
            </Typography.Text>
          ) : stats.recent_runs.length === 0 ? (
            <EmptyState compact testId="ph-runs-empty" title="还没有执行记录"
              desc="这个项目里还没有跑过任何东西；去编排一个场景跑一次。"
              primary={<Button size="small" type="primary" icon={<PlusOutlined />} data-testid="ph-runs-go-scene" onClick={() => nav("/scene")}>去场景编排</Button>} />
          ) : (
            <List size="small" dataSource={stats.recent_runs} rowKey={(r) => r.id}
              renderItem={(r) => {
                const stt = vocabMeta(STATUSES, r.status);
                const spt = vocabMeta(SUBJECT_TYPES, r.subject_type);
                return (
                  <List.Item data-testid={`ph-run-${r.id}`}>
                    <Space size={8} wrap>
                      <Tag color={spt.color}>{spt.label}</Tag>
                      <Typography.Text ellipsis style={{ maxWidth: 240 }}>{r.subject_name}</Typography.Text>
                      <Tag color={stt.color}>{stt.label}</Tag>
                      <Typography.Text type="secondary" className="tp-text-sm">
                        {fmtTime(r.started_at, { seconds: false }) ?? NO_DATA}
                        {r.created_by_name ? " · " + r.created_by_name : ""}
                      </Typography.Text>
                    </Space>
                  </List.Item>
                );
              }} />
          )}
        </Section>

        <Section title="我最近编辑">
          {stats && (
            <Typography.Text type="secondary" className="tp-text-sm" data-testid="ph-edits-coverage"
              style={{ display: "block", marginBottom: "var(--tp-gap-xs)" }}>
              覆盖：{(stats.my_recent_edits_types ?? []).map((t) => ASSET_TYPE_NAMES[t] ?? t).join(" / ")}
              {editScopeNote(stats.my_recent_edits_types ?? [])}
            </Typography.Text>
          )}
          {!stats ? (
            <Typography.Text type="secondary" className="tp-text-sm" data-testid="ph-edits-na">
              {statsFailed ? "未加载（本次请求失败）——不代表没有编辑" : "未加载"}
            </Typography.Text>
          ) : stats.my_recent_edits.length === 0 ? (
            <EmptyState compact testId="ph-edits-empty" title="最近没有你编辑的资产"
              desc="「我最近编辑」按当前登录人统计，与谁在这项目里干活无关。"
              primary={<Button size="small" data-testid="ph-edits-close" onClick={() => nav("/projects")}>回项目列表</Button>} />
          ) : (
            <List size="small" dataSource={stats.my_recent_edits} rowKey={(r) => r.type + r.id}
              renderItem={(r) => (
                <List.Item data-testid={`ph-edit-${r.id}`}>
                  <Space size={8}>
                    <Tag>{ASSET_TYPE_NAMES[r.type] ?? r.type}</Tag>
                    {EDIT_ROUTES[r.type] ? (
                      <Typography.Link data-testid={`ph-edit-open-${r.id}`}
                        onClick={() => nav(EDIT_ROUTES[r.type] + r.id)}
                        style={{ maxWidth: 240 }} ellipsis>{r.name}</Typography.Link>
                    ) : (
                      <Typography.Text ellipsis style={{ maxWidth: 240 }}>{r.name}</Typography.Text>
                    )}
                    <Typography.Text type="secondary" className="tp-text-sm">
                      {fmtTime(r.updated_at, { seconds: false }) ?? NO_DATA}
                    </Typography.Text>
                  </Space>
                </List.Item>
              )} />
          )}
        </Section>
      </div>
    </div>
  );
}
