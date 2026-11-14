// T15 将实现事件流试验台；T14 仅占位路由。
import { Card, Typography } from "antd";

export default function Bench() {
  return (
    <div data-testid="bench">
      <div className="tp-page-head"><span className="tp-page-title">Pilot 试验台</span></div>
      <Card>
        <Typography.Text type="secondary">对话试验台即将上线（T15）。</Typography.Text>
      </Card>
    </div>
  );
}
