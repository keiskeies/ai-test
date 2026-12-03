// 计划状态卡（C1b 第一件，从 planDetail.tsx 抽出）。
//
// 为什么先拆它：这张卡是「后端唯一算式」口径最集中的地方——两个率、八个计数、
// 误报与取消各占一格，还有一条"页面零除法"的说明。它和页签数据无关，只吃 plan + status，
// 单独成文件后，改口径的人不必在 1200 行里找；页体也少 85 行。
import { Alert, Descriptions, Space, Spin, Tag, Typography } from "antd";
import { PassRing } from "../reports";
import { ratePct } from "../../shared/passRate";
import { fmtTime } from "../../shared/timefmt";
import type { PlanDetail, PlanStatusOut } from "../../api/plan";
import SectionCard from "../../ui/SectionCard";
import { EchoBlock } from "./cells";

export interface PlanStatusCardProps {
  plan: PlanDetail;
  status: PlanStatusOut | null;
  statusError: string | null;
  /** 展示态（后端 display_status 的人话 + 色），没取到 status 时为 null；不拿 plan 编一个态。
   *  color 的类型跟着 antd Tag 的预设色走（planDisplayMeta 的返回类型），不能自己收窄成 string。 */
  displayMeta: { label: string; color?: string } | null;
}

export default function PlanStatusCard({
  plan, status, statusError, displayMeta: dm,
}: PlanStatusCardProps) {
  return (
    <SectionCard testId="plan-detail-status-card"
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
    </SectionCard>
  );
}
