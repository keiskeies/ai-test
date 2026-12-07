// 分析域（D343 / 审计 A2，对位 MS TestAnalysisController + TestCaseCountController）。
//
// 三条只读图 + 一份存档：
// - 用例趋势（created/changed 两条序列，「变更」按最后改动时间计、非改动次数）
// - 用例数交叉表（module / priority / case_status 三维，不是趋势）
// - 计划通过率跨计划序列（**我方扩展**，MS 没有这条）
// - 报表存档（存查询+展示配置，不存数据；删存档不碰领域数据）
//
// 诚实条款：读端点走 silent 请求（client.ts），后端缺内容权限位时返回「空 + 说明」
// 不 403（一块卡降级不拖垮整页）——取不到数就画说明条，不拿 0 冒充实测零值；
// 通过率 null（无有效分母）画「—」不画 0%（「没数据」≠「全挂」）。
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { Button, Card, Col, Input, InputNumber, List, Modal, Popconfirm, Row, Select, Space, Spin, Table, Tag, Typography, message } from "antd";
import { PlusOutlined, ReloadOutlined } from "../ui/icons";
import EmptyState from "../ui/EmptyState";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import {
  analysisApi, type CaseCountDim, type CaseTrendOut, type PlanTrendOut,
  type AnalysisReportItem, type PlanTrendPoint,
} from "../api/analysis";
import { fmtTime } from "../shared/timefmt";

// ECharts 走 lazy（同 workbenchTrend 的理由）：静态引着 echarts 会让每个页面首屏
// main chunk 背着它；按需注册（Line+Bar）真正省的是「进了分析页才付的那份」。
const AnalysisTrendChart = lazy(() => import("./analysisTrendChart"));

const DIM_LABELS: Record<CaseCountDim, string> = {
  module: "按模块", priority: "按优先级", case_status: "按用例状态",
};

function AnalysisWorkbench() {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canSave = can(perms, "analysis:update");

  const [days, setDays] = useState(30);
  const [limit, setLimit] = useState(20);
  const [dim, setDim] = useState<CaseCountDim>("module");

  const [trend, setTrend] = useState<CaseTrendOut | null>(null);
  const [trendFailed, setTrendFailed] = useState(false);
  const [plan, setPlan] = useState<PlanTrendOut | null>(null);
  const [planFailed, setPlanFailed] = useState(false);
  const [buckets, setBuckets] = useState<{ key: string; label: string; count: number }[]>([]);
  const [countTotal, setCountTotal] = useState(0);
  const [countFailed, setCountFailed] = useState(false);

  const [reports, setReports] = useState<AnalysisReportItem[]>([]);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setTrendFailed(false); setPlanFailed(false); setCountFailed(false);
    const [t, p, c, rep] = await Promise.allSettled([
      analysisApi.caseTrend(pid, days),
      analysisApi.planTrend(pid, limit),
      analysisApi.caseCount(pid, dim),
      analysisApi.savedReports(pid),
    ]);
    if (t.status === "fulfilled") setTrend(t.value); else setTrend(null);
    setTrendFailed(t.status === "rejected");
    if (p.status === "fulfilled") setPlan(p.value); else setPlan(null);
    setPlanFailed(p.status === "rejected");
    if (c.status === "fulfilled") { setBuckets(c.value.buckets); setCountTotal(c.value.total); }
    else { setBuckets([]); setCountTotal(0); }
    setCountFailed(c.status === "rejected");
    if (rep.status === "fulfilled") setReports(rep.value.items); else setReports([]);
  }, [pid, days, limit, dim]);

  useEffect(() => { void load(); }, [load]);

  async function saveReport() {
    if (!saveName.trim() || saving) return;
    setSaving(true);
    try {
      // 存的是当前视图配置（查询 + 展示），不是数据：重开按这份配置实时重查。
      await analysisApi.saveReport({
        project_id: pid,
        name: saveName.trim(),
        select_option: { chart: "case-trend", days, dim },
        display_option: { planTrendLimit: limit, showPlanTrend: true },
      });
      message.success("报表配置已存档");
      setSaveOpen(false); setSaveName("");
      void load();
    } finally {
      setSaving(false);
    }
  }

  async function delReport(id: string) {
    await analysisApi.deleteReport(pid, id);
    setReports((rs) => rs.filter((r) => r.id !== id));
    message.success("存档已删除");
  }

  return (
    <div data-testid="page-analysis-body">
      <Row gutter={[16, 16]}>
        <Col span={24}>
          <Card size="small" title="用例趋势" data-testid="an-trend"
            extra={(
              <Space>
                <InputNumber min={1} max={365} value={days}
                  onChange={(v) => setDays(Math.min(365, Math.max(1, v ?? 30)))}
                  data-testid="an-trend-days" />
                <Typography.Text type="secondary" className="tp-text-sm">天</Typography.Text>
                <Button icon={<ReloadOutlined />} onClick={() => void load()}
                  data-testid="an-trend-reload" />
              </Space>
            )}>
            <Typography.Text type="secondary" className="tp-text-sm">
              新建 / 变更（「变更」按最后改动时间计，非改动次数）
            </Typography.Text>
            {trendFailed ? (
              <div className="tp-cardfoot-strip" data-testid="an-trend-failed">
                <Typography.Text type="secondary" className="tp-text-sm">
                  用例趋势未加载（本次请求失败）——以上「-」表示没取到，不是 0
                </Typography.Text>
              </div>
            ) : trend && trend.total_created === 0 && trend.total_changed === 0 ? (
              // D417 判定：正当无把手。「窗口」不是筛选器而是卡头常驻的天数控件
              // （an-trend-days，本卡 extra 里无条件渲染，:111 附近）——换窗口就地可换且
              // 那枚控件已在同一屏，空态里再放「放宽窗口」钮要么自造一个魔法天数（假口径），
              // 要么把同一个控件画两遍。窗口内实测 0 条是测量结果，不是等人来清的缺省态。
              <EmptyState testId="an-trend-empty" variant="filtered" title="窗口内没有新建或变更的用例" />
            ) : trend ? (
              <Suspense fallback={<Spin style={{ display: "block", margin: "40px auto" }} />}>
                <AnalysisTrendChart points={trend.points} />
              </Suspense>
            ) : null}
          </Card>
        </Col>

        <Col span={24}>
          <Card size="small" title="用例数交叉分析" data-testid="an-count"
            extra={(
              <Select value={dim} onChange={(v) => setDim(v)} style={{ width: 140 }}
                data-testid="an-count-dim"
                options={([["module", "按模块"], ["priority", "按优先级"], ["case_status", "按用例状态"]] as
                  Array<[CaseCountDim, string]>).map(([v, l]) => ({ value: v, label: l }))} />
            )}>
            {countFailed ? (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="an-count-failed">
                用例数未加载（本次请求失败）——下表为空不是 0
              </Typography.Text>
            ) : buckets.length === 0 ? (
              <EmptyState testId="an-count-empty" title={"当前项目没有用例（" + DIM_LABELS[dim] + "）"} />
            ) : (
              <Row gutter={[16, 16]}>
                {buckets.map((b) => (
                  <Col key={b.key} xs={12} sm={8} lg={6}>
                    <Card size="small" data-testid={"an-count-" + b.key}>
                      <Typography.Text strong>{b.label}</Typography.Text>
                      <Typography.Title level={4} style={{ margin: "4px 0 0" }}>{b.count}</Typography.Title>
                    </Card>
                  </Col>
                ))}
              </Row>
            )}
            {buckets.length > 0 && (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="an-count-total">
                共 {countTotal} 条 · {DIM_LABELS[dim]}
              </Typography.Text>
            )}
          </Card>
        </Col>

        <Col span={24}>
          <Card size="small" title="计划通过率（跨计划序列）" data-testid="an-plan"
            extra={(
              <Space>
                <Tag data-testid="an-plan-extension">我方扩展</Tag>
                <InputNumber min={1} max={200} value={limit}
                  onChange={(v) => setLimit(Math.min(200, Math.max(1, v ?? 20)))}
                  data-testid="an-plan-limit" />
                <Typography.Text type="secondary" className="tp-text-sm">份</Typography.Text>
              </Space>
            )}>
            {planFailed ? (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="an-plan-failed">
                计划通过率未加载（本次请求失败）——下表为空不是 0
              </Typography.Text>
            ) : !plan || plan.points.length === 0 ? (
              <EmptyState testId="an-plan-empty" title="还没有计划报告快照" />
            ) : (
              <Table<PlanTrendPoint> size="small" rowKey={(r) => r.report_id}
                data-testid="an-plan-table"
                pagination={false} dataSource={plan.points}
                columns={[
                  { title: "计划报告", dataIndex: "name", key: "name" },
                  { title: "通过率", key: "rate", width: 110,
                    render: (_, r) =>
                      <Tag data-testid={"an-plan-rate-" + r.report_id}>
                        {r.pass_rate == null ? "—" : (r.pass_rate * 100).toFixed(1) + "%"}
                      </Tag> },
                  { title: "通过 / 总数", key: "pt", width: 110,
                    render: (_, r) => `${r.passed} / ${r.total}` },
                  { title: "未执行", dataIndex: "not_executed", key: "ne", width: 80 },
                  { title: "生成时间", dataIndex: "generated_at", key: "ga", width: 180,
                    render: (_, r) => fmtTime(r.generated_at, { seconds: false }) ?? "—" },
                ]} />
            )}
          </Card>
        </Col>

        <Col span={24}>
          <Card size="small" title="报表存档" data-testid="an-saved"
            extra={(
              <Button type="primary" icon={<PlusOutlined />} disabled={!canSave}
                onClick={() => setSaveOpen(true)} data-testid="an-saved-add">存当前视图</Button>
            )}>
            {reports.length === 0 ? (
              <EmptyState testId="an-saved-empty" title="还没有存档（存的是查询+展示配置，不是数据）" />
            ) : (
              <List size="small" dataSource={reports} rowKey={(r) => r.id}
                data-testid="an-saved-list"
                renderItem={(r) => (
                  <List.Item data-testid={"an-saved-" + r.id}
                    actions={[
                      <Popconfirm key="del" title="删这份存档？（不删它引用的用例/报告）"
                        onConfirm={() => void delReport(r.id)}
                        okText="确认删除" cancelText="取消">
                        <Button size="small" danger disabled={!canSave}
                          data-testid={"an-saved-del-" + r.id}>删</Button>
                      </Popconfirm>,
                    ]}>
                    <Space direction="vertical" size={2}>
                      <Typography.Text strong>{r.name}</Typography.Text>
                      <Typography.Text type="secondary" className="tp-text-sm">
                        存于 {fmtTime(r.created_at, { seconds: false }) ?? "—"}
                      </Typography.Text>
                    </Space>
                  </List.Item>
                )} />
            )}
          </Card>
        </Col>
      </Row>

      <Modal title="存当前视图" open={saveOpen} onOk={() => void saveReport()} okText="存档"
        cancelText="取消" okButtonProps={{ loading: saving, disabled: !saveName.trim() }}
        onCancel={() => setSaveOpen(false)}>
        <Typography.Paragraph type="secondary" className="tp-text-sm">
          存的是当前查询与展示配置（用例趋势 {days} 天 / 交叉表按 {DIM_LABELS[dim]} / 计划趋势 {limit} 份），
          重开时按这份配置实时重查，不存快照数据。
        </Typography.Paragraph>
        <Input placeholder="存档名（必填）" value={saveName} onChange={(e) => setSaveName(e.target.value)}
          data-testid="an-saved-name" maxLength={200} />
      </Modal>
    </div>
  );
}

export default function AnalysisPage() {
  return (
    <div data-testid="page-analysis" className="tp-fill-stack">
      <PageHead title="分析"
        desc="用例趋势、用例数交叉分析与计划通过率跨计划序列（我方扩展）；存的是查询配置，不存快照。" />
      <ProjectGate>
        <AnalysisWorkbench />
      </ProjectGate>
    </div>
  );
}
