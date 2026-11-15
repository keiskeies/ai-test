// 场景编排占位页（T15）：导航与路由已解锁，页面主体由 T17（列表）/T19（画布）交付。
// T17/T19 契约（替换本文件时必须保留，nav.spec.mjs 钉的就是这两处）：
//   ① 根节点 data-testid="page-scene"；② PageHead 标题「场景编排」。
// 占位文案本身不进断言——不留假功能，也不让后来的任务被占位文案绑架。
import { Card, Typography } from "antd";
import { PageHead } from "../layout/ProjectGate";

export default function ScenesPage() {
  return (
    <div data-testid="page-scene">
      <PageHead title="场景编排" />
      <Card style={{ marginTop: 8 }}>
        <Typography.Text data-testid="scene-placeholder" type="secondary">
          本功能由 1B 后续任务交付（T17 列表模式 / T19 画布工作台）。
        </Typography.Text>
      </Card>
    </div>
  );
}
