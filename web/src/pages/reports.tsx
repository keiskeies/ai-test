// 报告中心占位页（T15）：导航与路由已解锁，页面主体由 T22 交付（列表 + 三栏详情）。
// T22 契约（替换本文件时必须保留，nav.spec.mjs 钉的就是这两处）：
//   ① 根节点 data-testid="page-reports"；② PageHead 标题「报告中心」。
// 数据面已就绪：api/report.ts 的 reportApi 对着 T12 的 /reports 路由。
import { Card, Typography } from "antd";
import { PageHead } from "../layout/ProjectGate";

export default function ReportsPage() {
  return (
    <div data-testid="page-reports">
      <PageHead title="报告中心" />
      <Card style={{ marginTop: 8 }}>
        <Typography.Text data-testid="reports-placeholder" type="secondary">
          本功能由 1B 后续任务交付（T22 报告列表 / 详情三栏）。
        </Typography.Text>
      </Card>
    </div>
  );
}
