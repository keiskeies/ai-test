// 接口测试首页（Phase 2.1 / 差距 G14：MS「接口测试→概览」的诚实投影）。
//
// 骨架照 pages/track.tsx：缺位/取失败一律画说明条，绝不画 0；率类 null（分母 0）画「—」。
// 与 track 的区别：track 是 11 条 slice 各自请求，本页后端就一个 GET /api-home 聚合端点，
// 所以「请求失败」是页面级一条说明条，而「缺内容权限位」仍是**段级**降级——后端在
// 同一份响应里逐段给 state.ok / detail（缺 api:case:read / scenario:read / api:run:read
// 的段回 null + 点名，不 403），段与段互不拖累。
//
// 同源红线（后端 home_services.py 文件头）：每格数字与对应列表默认视图同尺，口径登记在
// *_note 出参里——前端**原样上屏**，不重抄、不改写（重抄就是第二份真相，必漂）。
// 失败率的分母口径同理走 fail_rate.note（后端词表唯一真源）。
//
// 时间窗档位 1/7/30/90 的依据：后端 HomeIn.days = Field(default=7, ge=1, le=90)——
// 档位是这条 ge/le 的子集（默认 7 对齐后端默认）；页面上不出现 90 之外的档，就不会发出必 422 的请求。
// perm 门在**页内**（can(perms, "api:def:read")，track/analysis 同形，不在路由层）。
import { useCallback, useEffect, useState } from "react";
import { Button, Card, Select, Space, Table, Tag, Typography } from "antd";
import { useNavigate } from "react-router-dom";
import { ReloadOutlined } from "../ui/icons";
import EmptyState from "../ui/EmptyState";
import { FilterBar } from "../ui/Toolbar";
import StatBlock from "../ui/StatBlock";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { apiHomeApi, type ApiHomeOut, type HomeScheduleItem, type HomeSectionState } from "../api/apiHome";
import { homeDrillHref } from "../shared/homeDrilldown";
import { useVersionOptionsFetch } from "../shared/versionOptions";
import { scheduleSubjectLabel } from "../shared/scheduleSubject";
import { fmtTime } from "../shared/timefmt";

/** 一段的「没取到」文案（track.tsx degradeText 同形）：请求失败优先，其次后端点名，都没有则 null。 */
function degradeText(failed: boolean, state: HomeSectionState | undefined): string | null {
  if (failed) return "未加载（本次请求失败）——以上不代表 0";
  if (state && !state.ok) return state.detail ?? "缺权限位，该段不可见";
  return null;
}

/** 率的画法：null（分母 0，「没有分母」）→「—」；有值 → 一位小数百分比。「—」≠ 0%。 */
function rateText(rate: number | null): string {
  return rate === null ? "—" : (rate * 100).toFixed(1);
}

// 后端 _RECENT_LIMIT = 50（home_services.py）：total 按全量报、items 裁到这条线。
// 这个数字镜像的是后端常量，页脚那句「展示最近 N 条」据此说真话。
const RECENT_LIMIT = 50;

// 时间窗档位：见文件头（后端 ge=1 le=90，默认 7）。
const DAY_OPTIONS = [1, 7, 30, 90];

function ApiHomeBody() {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const noGate = !can(perms, "api:def:read");
  const nav = useNavigate();

  const [days, setDays] = useState(7);   // 默认 7 = 后端 HomeIn 缺省，首屏两侧同一把尺
  // P1-10：版本选择（None=全部版本）。候选走 shared/versionOptions 的唯一一份；
  // 开关关掉 / 无权限 → 候选为空 → 控件不出现（与列表页同一行为）。
  const versionOpts = useVersionOptionsFetch(pid);
  const [versionId, setVersionId] = useState<string | null>(null);
  const [data, setData] = useState<ApiHomeOut | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (noGate) return;   // 没有进门位就不打请求：画一句说明，不拿 0 冒充实测
    setLoading(true); setFailed(false);
    try {
      setData(await apiHomeApi.home(pid, days, versionId));
    } catch {
      setData(null); setFailed(true);
    } finally { setLoading(false); }
  }, [pid, days, versionId, noGate]);

  useEffect(() => { void load(); }, [load]);

  if (noGate) {
    return (
      <Card size="small" data-testid="apihome-no-gate">
        <EmptyState variant="locked" testId="apihome-no-gate-body"
          title="缺少 api:def:read 权限，本页统计不可见" />
      </Card>
    );
  }

  return (
    <div data-testid="apihome-body">
      {/* 统计窗口 = 影响「看到什么」→ 左段；刷新 = 动作 → 右段（Toolbar.tsx:5-8 的分区口径，
          与 reports.tsx 的「九个筛选件 + 刷新」同形）。原先用裸 <Space> 时这一条不挂
          .tp-filterbar，§9.3 的工具栏尺在这页没有出处（barCtl=null 会让 sweep 直接停）。 */}
      <FilterBar actions={(
        <Button size="small" icon={<ReloadOutlined />} data-testid="apihome-reload"
          loading={loading} onClick={() => void load()}>刷新</Button>
      )}>
        <Typography.Text className="tp-text-sm" type="secondary">统计窗口</Typography.Text>
        <Select data-testid="apihome-days" size="small" style={{ width: 120 }} value={days}
          onChange={(v) => setDays(v)}
          options={DAY_OPTIONS.map((d) => ({ value: d, label: `近 ${d} 天` }))} />
        {versionOpts.length > 0 && (
          <>
            <Typography.Text className="tp-text-sm" type="secondary">版本</Typography.Text>
            <Select data-testid="apihome-version" size="small" style={{ width: 170 }} allowClear
              placeholder="全部版本" value={versionId ?? undefined}
              onChange={(v) => setVersionId(v ?? null)}
              options={versionOpts.map((v) => ({
                value: v.id, label: v.name + (v.latest ? "（最新）" : ""),
              }))} />
          </>
        )}
      </FilterBar>

      {failed && (
        <Card size="small" style={{ marginBottom: 12 }}>
          <Typography.Text type="secondary" className="tp-text-sm" data-testid="apihome-degrade">
            未加载（本次请求失败）——以上不代表 0
          </Typography.Text>
        </Card>
      )}

      {data && (
        <>
          {/* ── counts：数字与列表默认视图同源；口径（*_note）逐格上屏，不藏 tooltip（D10）── */}
          <Card size="small" title="数量总览" data-testid="apihome-counts" style={{ marginBottom: 12 }}
            extra={<Typography.Text type="secondary" className="tp-text-sm">
              与各自列表页默认视图同源（口径见下）
            </Typography.Text>}>
            {/* D617：三格数字下钻（台账 §2.2.5 首批）。to 只给「点了真能筛出对的东西」的格：
                三格的目标页默认视图与本页计数同口径（后端 home_services.py 同源红线），所以
                落点零条件即可对上；写端统一走 shared/homeDrilldown（不许手拼 '?drill='）。
                无权限的格不给 to：接口用例格缺 api:case:read 时 data.cases===null，场景格缺
                scenario:read 时 data.scenarios===null——那种格画「—」也不画把手（本仓口径：
                无权限的入口不渲染，不是点了没反应）。 */}
            <div className="tp-statstrip" data-testid="apihome-counts-strip">
              <StatBlock size="md" label="接口定义" value={data.definitions} testId="apihome-def-count"
                to={versionId ? undefined : homeDrillHref("api_def")} />
              <StatBlock size="md" label="接口用例"
                value={data.cases === null ? "—" : data.cases} testId="apihome-case-count"
                to={data.cases === null || versionId ? undefined : homeDrillHref("api_case")} />
              <StatBlock size="md" label="场景"
                value={data.scenarios === null ? "—" : data.scenarios} testId="apihome-scenario-count"
                to={data.scenarios === null || versionId ? undefined : homeDrillHref("scenario")} />
            </div>
            {versionId && (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="apihome-version-note"
                style={{ display: "block", marginTop: 4 }}>
                当前按所选版本统计；下钻目标页默认是全部版本视图，选择版本时不提供下钻。
              </Typography.Text>
            )}
            {(() => {
              // 缺 api:case:read：cases=None，后端在 state 里点名（画 detail，不画 0）。
              const d = degradeText(false, data.state);
              return d ? (
                <Typography.Text type="secondary" className="tp-text-sm" data-testid="apihome-counts-degrade">
                  {d}
                </Typography.Text>
              ) : null;
            })()}
            <Space direction="vertical" size={2} style={{ marginTop: 8 }}>
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="apihome-note-definitions">
                接口定义：{data.definitions_note}
              </Typography.Text>
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="apihome-note-cases">
                接口用例：{data.cases_note}
              </Typography.Text>
              {/* 缺 scenario:read 时后端把 scenarios_note 整句换成「缺 scenario:read」点名——原样上屏即可。 */}
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="apihome-note-scenarios">
                场景：{data.scenarios_note}
              </Typography.Text>
            </Space>
          </Card>

          {/* ── P1-10 仪表盘：覆盖率 / 完成率（分母为 0 或缺权限位一律画「—」，不画 0%）── */}
          <Card size="small" title="覆盖率与完成率" data-testid="apihome-dashboard" style={{ marginBottom: 12 }}
            extra={<Typography.Text type="secondary" className="tp-text-sm">
              {versionId ? "按所选版本口径" : "全部版本口径"}
            </Typography.Text>}>
            <div className="tp-statstrip" data-testid="apihome-dashboard-strip">
              <StatBlock size="md" label="接口完成率"
                value={rateText(data.completion_rate ?? null)}
                unit={data.completion_rate == null ? undefined : "%"}
                testId="apihome-completion-rate" />
              <StatBlock size="md" label="已完成接口"
                value={data.completed == null ? "—" : data.completed} testId="apihome-completed-count" />
              <StatBlock size="md" label="接口覆盖率"
                value={rateText(data.coverage_rate ?? null)}
                unit={data.coverage_rate == null ? undefined : "%"}
                testId="apihome-coverage-rate" />
              <StatBlock size="md" label="有用例的接口"
                value={data.covered_definitions == null ? "—" : data.covered_definitions}
                testId="apihome-covered-count" />
            </div>
            <Space direction="vertical" size={2} style={{ marginTop: 8 }}>
              {data.completion_note && (
                <Typography.Text type="secondary" className="tp-text-sm" data-testid="apihome-note-completion">
                  {data.completion_note}
                </Typography.Text>
              )}
              {data.coverage_note && (
                <Typography.Text type="secondary" className="tp-text-sm" data-testid="apihome-note-coverage">
                  {data.coverage_note}
                </Typography.Text>
              )}
            </Space>
          </Card>

          {/* ── recent：窗口内更新的接口定义（更新时间降序是这一格的专属尺，见后端注释）── */}
          <Card size="small" title="最近更新" data-testid="apihome-recent" style={{ marginBottom: 12 }}
            extra={<Typography.Text type="secondary" className="tp-text-sm">
              近 {data.recent.days} 天内有更新、且与你可见的接口定义
            </Typography.Text>}>
            {(() => {
              const d = degradeText(false, data.recent.state);
              return d ? (
                <Typography.Text type="secondary" className="tp-text-sm" data-testid="apihome-recent-degrade">
                  {d}
                </Typography.Text>
              ) : data.recent.items.length === 0 ? (
                <EmptyState variant="first" testId="apihome-recent-empty"
                  title={`近 ${data.recent.days} 天没有更新过的接口定义`}
                  primary={(
                    <Button size="small" type="primary" data-testid="apihome-recent-go"
                      onClick={() => nav("/api")}>去接口管理</Button>
                  )} />
              ) : (
                <>
                  <Table data-testid="apihome-recent-table" size="small" rowKey={(r) => r.id}
                    pagination={false} dataSource={data.recent.items}
                    columns={[
                      { title: "名称", dataIndex: "name", key: "n" },
                      { title: "方法", dataIndex: "method", key: "m", width: 90,
                        render: (m: string) => <Tag>{m}</Tag> },
                      { title: "路径", dataIndex: "path", key: "p", className: "tp-mono" },
                      { title: "更新时间", dataIndex: "updated_at", key: "u", width: 170,
                        render: (v: string | null) => fmtTime(v) ?? "—" },
                    ]} />
                  {/* total 全量、items 裁到 50（后端 _RECENT_LIMIT）——裁切必须说出口，榜外不是 0。 */}
                  <Typography.Text type="secondary" className="tp-text-sm" data-testid="apihome-recent-total">
                    共 {data.recent.total} 条
                    {data.recent.total > data.recent.items.length
                      ? `（展示最近 ${data.recent.items.length} 条，单页上限 ${RECENT_LIMIT}，榜外的仍在总数里）`
                      : ""}
                  </Typography.Text>
                </>
              );
            })()}
          </Card>

          {/* ── fail rate：窗口内 api_case 非 debug 运行；分母口径（note）进正文不藏 tooltip ── */}
          <Card size="small" title="窗口内失败率" data-testid="apihome-failrate"
            extra={<Typography.Text type="secondary" className="tp-text-sm">
              近 {data.fail_rate.window_days} 天 · 接口用例运行（不含调试）
            </Typography.Text>}>
            {(() => {
              const d = degradeText(false, data.fail_rate.state);
              if (d) {
                return (
                  <Typography.Text type="secondary" className="tp-text-sm" data-testid="apihome-failrate-degrade">
                    {d}
                  </Typography.Text>
                );
              }
              const fr = data.fail_rate;
              return (
                <>
                  <div className="tp-statstrip" data-testid="apihome-failrate-strip">
                    <StatBlock size="md" label="失败次数"
                      value={fr.failed === null ? "—" : fr.failed} testId="apihome-fr-failed" />
                    <StatBlock size="md" label="分母（窗口内可计运行）"
                      value={fr.total === null ? "—" : fr.total} testId="apihome-fr-total" />
                    <StatBlock size="md" label="失败率" value={rateText(fr.rate)}
                      unit={fr.rate === null ? undefined : "%"} testId="apihome-fr-rate" />
                  </div>
                  {/* 分母口径 = 后端 note 原文（词表真源在后端，前端不重抄）。 */}
                  <Typography.Text type="secondary" className="tp-text-sm" data-testid="apihome-failrate-note">
                    {fr.note}
                  </Typography.Text>
                  {fr.total === null && (
                    <Typography.Text type="secondary" className="tp-text-sm" data-testid="apihome-failrate-none"
                      style={{ display: "block" }}>
                      窗口内没有可计的运行，无率可画，「—」不代表 0%。
                    </Typography.Text>
                  )}
                </>
              );
            })()}
          </Card>

          {/* ── D616 定时任务：计数 + 已启用清单。放在失败率之前：它是「资产在不在跑」,
              比「跑得准不准」先该被看到。 ── */}
          {!data.schedules ? (
            /* 老响应 / 老缓存里没有这一段：**画「没取到」，不崩整页**。见 api/apiHome.ts 的
               schedules 注释 —— 一张新卡片打崩整页，比少一张卡糟得多。 */
            <Card size="small" title="定时任务" data-testid="apihome-schedules">
              <Typography.Text type="secondary" className="tp-text-sm"
                data-testid="apihome-schedules-missing">
                这一段没有取到
              </Typography.Text>
            </Card>
          ) : (
          <Card size="small" title="定时任务" data-testid="apihome-schedules"
            extra={<Typography.Text type="secondary" className="tp-text-sm">
              {/* 「已启用」不是「运行中」：Beat 每轮读 enabled 行现算 crontab，
                  行本身没有 running 态。把配置态说成运行态是撒谎。 */}
              已启用 {data.schedules.enabled} / 共 {data.schedules.total}
            </Typography.Text>}>
            {(() => {
              const d = degradeText(false, data.schedules.state);
              if (d) {
                return (
                  <Typography.Text type="secondary" className="tp-text-sm" data-testid="apihome-schedules-degrade">
                    {d}
                  </Typography.Text>
                );
              }
              const s = data.schedules;
              if (s.total === 0) {
                // 取到但为空：说怎么创建，不画一张空表（空表 + 表头 = 让人以为有数据没加载出来）。
                return (
                  <Typography.Text type="secondary" className="tp-text-sm" data-testid="apihome-schedules-empty">
                    本项目还没有接口侧的定时任务（场景 / 计划 / 计划报告 / 压测用例四类）。
                  </Typography.Text>
                );
              }
              return (
                <>
                  <Table<HomeScheduleItem>
                    size="small" rowKey="id" pagination={false}
                    columns={[
                      { title: "名称", dataIndex: "name", key: "n" },
                      // 主体类型走词表，不在页面里另写一份中文（shared/subjectVocab）。
                      { title: "主体", dataIndex: "subject_type", key: "t",
                        render: (v: string) => scheduleSubjectLabel(v) },
                      { title: "执行计划", dataIndex: "cron", key: "c",
                        render: (v: string) => <code>{v}</code> },
                    ]}
                    dataSource={s.items}
                  />
                  {/* 口径原文照上屏；停用数只在 >0 时说一句，避免 0 个停用也要念一遍。 */}
                  <Typography.Text type="secondary" className="tp-text-sm" data-testid="apihome-schedules-note">
                    {s.note}
                  </Typography.Text>
                  {s.total - s.enabled > 0 && (
                    <Typography.Text type="secondary" className="tp-text-sm"
                      data-testid="apihome-schedules-disabled" style={{ display: "block" }}>
                      另有 {s.total - s.enabled} 个已停用，未列入上表。
                    </Typography.Text>
                  )}
                </>
              );
            })()}
          </Card>
          )}
        </>
      )}


      {!data && !failed && !loading && (
        <Typography.Text type="secondary" className="tp-text-sm" data-testid="apihome-idle">
          尚未取数。
        </Typography.Text>
      )}
    </div>
  );
}

export default function ApiHomePage() {
  return (
    <div data-testid="page-api-home" className="tp-fill-stack">
      <PageHead title="接口测试首页"
        desc="接口定义/用例/场景计数、覆盖率与完成率、最近更新与窗口内失败率（只读聚合，数字与列表默认视图同源，口径逐格写在页面上）。" />
      <ProjectGate>
        <ApiHomeBody />
      </ProjectGate>
    </div>
  );
}
