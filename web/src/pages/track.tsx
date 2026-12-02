// 测试管理首页统计（D388 / MS TrackController 只读投影面，对位 §210.58）。
//
// 三条只读 slice，一次 Promise.allSettled，逐段渲染。每段两种「没取到」都画说明条、不画 0：
// - HTTP rejected（请求失败）→「未加载」；
// - 后端 state.ok=false（缺某内容权限位，回「空 + 点名」不 403）→ 画后端给的 detail。
// 一块卡降级不拖垮整页（workbench 面板同形）。
//
// 三条 slice：缺陷概览（BugStatistics 的诚实投影；本周新建是项目全域、非「我的贡献」）／
// 四类用例关联概览（内部 6 类 subject_type，前端只显 4 类、如实回显不假装）／
// 计划里失败态的用例（失败判定走后端 FAILING_STATUSES 尺，前端不重抄）。
//
// 诚实条款（§210.58 假缺口四条）：不画「每计划 bug 数」（本仓 defect_case_link 无 plan_id）、
// 不画 failureTimes（无累计列）、六类→四类如实映射、this_week 走项目全域。
// perm 门在**页内**（`can(perms, "track:read")`，同 analysis 不在路由层）。
import { useCallback, useEffect, useState } from "react";
import { Card, Col, Empty, Row, Space, Table, Tag, Typography } from "antd";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import {
  trackApi, type TrackBugOut, type TrackFailedOut, type TrackRelevanceOut, type TrackSectionState,
} from "../api/track";

/** 一段 slice 的「没取到」文案：请求失败优先，其次后端点名，都没有则 null（画正常数据）。 */
function degradeText(failed: boolean, state: TrackSectionState | undefined): string | null {
  if (failed) return "未加载（本次请求失败）——以上不代表 0";
  if (state && !state.ok) return state.detail ?? "缺权限位，该段不可见";
  return null;
}

function TrackBody() {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const noGate = !can(perms, "track:read");

  const [bug, setBug] = useState<TrackBugOut | null>(null);
  const [bugErr, setBugErr] = useState(false);
  const [rel, setRel] = useState<TrackRelevanceOut | null>(null);
  const [relErr, setRelErr] = useState(false);
  const [fail, setFail] = useState<TrackFailedOut | null>(null);
  const [failErr, setFailErr] = useState(false);

  const load = useCallback(async () => {
    if (noGate) return;   // 没有进门位就不打三条：画一句说明，不拿 0 冒充实测
    setBugErr(false); setRelErr(false); setFailErr(false);
    const [b, r, f] = await Promise.allSettled([
      trackApi.bug(pid), trackApi.relevance(pid), trackApi.failedCases(pid),
    ]);
    if (b.status === "fulfilled") setBug(b.value); else setBug(null);
    setBugErr(b.status === "rejected");
    if (r.status === "fulfilled") setRel(r.value); else setRel(null);
    setRelErr(r.status === "rejected");
    if (f.status === "fulfilled") setFail(f.value); else setFail(null);
    setFailErr(f.status === "rejected");
  }, [pid, noGate]);

  useEffect(() => { void load(); }, [load]);

  if (noGate) {
    return (
      <Card size="small" data-testid="track-no-gate">
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE}
          data-testid="track-no-gate-body"
          description="缺少 track:read 权限，本页统计不可见" />
      </Card>
    );
  }

  const bugDeg = degradeText(bugErr, bug?.state);
  const relDeg = degradeText(relErr, rel?.state);
  const failDeg = degradeText(failErr, fail?.state);

  return (
    <div data-testid="track-body">
      <Row gutter={[16, 16]}>
        <Col span={24}>
          <Card size="small" title="缺陷概览" data-testid="tk-bug"
            extra={<Typography.Text type="secondary" className="tp-text-sm">未回收 · 项目全域</Typography.Text>}>
            {bugDeg ? (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-bug-degrade">{bugDeg}</Typography.Text>
            ) : bug && (
              <Row gutter={[16, 16]}>
                <Col xs={12} sm={8} lg={4}>
                  <Card size="small" data-testid="tk-bug-total">
                    <Typography.Text strong>缺陷总数</Typography.Text>
                    <Typography.Title level={4} style={{ margin: "4px 0 0" }}>{bug.total}</Typography.Title>
                  </Card>
                </Col>
                <Col xs={12} sm={8} lg={4}>
                  <Card size="small" data-testid="tk-bug-unclosed">
                    <Typography.Text strong>未结</Typography.Text>
                    <Typography.Title level={4} style={{ margin: "4px 0 0" }}>{bug.unclosed}</Typography.Title>
                  </Card>
                </Col>
                <Col xs={12} sm={8} lg={4}>
                  <Card size="small" data-testid="tk-bug-week">
                    <Typography.Text strong>本周新建</Typography.Text>
                    <Typography.Title level={4} style={{ margin: "4px 0 0" }}>{bug.this_week}</Typography.Title>
                  </Card>
                </Col>
                {bug.statuses.length > 0 && (
                  <Col xs={24} sm={16} lg={12}>
                    <Space size={8} wrap data-testid="tk-bug-statuses">
                      {Object.entries(bug.by_status).sort((x, y) => y[1] - x[1]).map(([s, n]) => (
                        <Tag key={s} data-testid={"tk-bug-status-" + s}>{s} · {n}</Tag>
                      ))}
                    </Space>
                  </Col>
                )}
              </Row>
            )}
          </Card>
        </Col>

        <Col span={24}>
          <Card size="small" title="用例关联概览" data-testid="tk-relevance"
            extra={<Tag data-testid="tk-relevance-note">内部 6 类 · 显 4 类</Tag>}>
            {relDeg ? (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-relevance-degrade">{relDeg}</Typography.Text>
            ) : rel && (rel.buckets.length === 0 && rel.undisplayed.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} data-testid="tk-relevance-empty"
                description="本项目的计划里还没有关联任何用例" />
            ) : (
              <>
                <Row gutter={[16, 16]}>
                  {rel.buckets.map((bk) => (
                    <Col key={bk.type} xs={12} sm={6} lg={3}>
                      <Card size="small" data-testid={"tk-relevance-" + bk.type}>
                        <Typography.Text strong>{bk.label}</Typography.Text>
                        <Typography.Title level={4} style={{ margin: "4px 0 0" }}>{bk.count}</Typography.Title>
                      </Card>
                    </Col>
                  ))}
                </Row>
                {rel.undisplayed.length > 0 && (
                  <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-relevance-undisp">
                    另有内部类型 {rel.undisplayed.join(" / ")} 不在本页四类里（如实回显，不假装能画）
                  </Typography.Text>
                )}
              </>
            ))}
          </Card>
        </Col>

        <Col span={24}>
          <Card size="small" title="计划里失败态的用例" data-testid="tk-failed">
            {failDeg ? (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-failed-degrade">{failDeg}</Typography.Text>
            ) : fail && fail.items.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} data-testid="tk-failed-empty"
                description="当前计划里没有失败态的用例" />
            ) : fail ? (
              <>
                <Table<TrackFailedOut["items"][number]> size="small"
                  rowKey={(row) => row.id}
                  data-testid="tk-failed-table" pagination={{ pageSize: 10 }} dataSource={fail.items}
                  columns={[
                    { title: "类型", dataIndex: "subject_type", key: "t", width: 120,
                      render: (t: string) => <Tag data-testid={"tk-failed-type-" + t}>{t}</Tag> },
                    { title: "用例", dataIndex: "subject_name", key: "n" },
                    { title: "所在计划", dataIndex: "plan_name", key: "p", width: 180 },
                  ]} />
                <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-failed-total">
                  共 {fail.total} 条处于失败态
                </Typography.Text>
              </>
            ) : null}
          </Card>
        </Col>
      </Row>
    </div>
  );
}

export default function TrackPage() {
  return (
    <div data-testid="page-track" className="tp-fill-stack">
      <PageHead title="测试管理首页"
        desc="缺陷概览、四类用例关联概览与计划里失败态的用例（只读投影，非 MS 全量复刻项）。" />
      <ProjectGate>
        <TrackBody />
      </ProjectGate>
    </div>
  );
}
