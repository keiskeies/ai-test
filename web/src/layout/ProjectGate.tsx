// 项目作用域页面的统一外壳：未选项目 → 诚实引导（不演假数据）；选了就渲染子内容。
import { Button, Card, Empty } from "antd";
import { useNavigate } from "react-router-dom";
import type { ReactNode } from "react";
import { useAuth } from "../auth/store";

export function PageHead({ title, extra }: { title: string; extra?: ReactNode }) {
  return (
    <div className="tp-page-head">
      <span className="tp-page-title">{title}</span>
      <span style={{ flex: 1 }} />
      {extra}
    </div>
  );
}

export default function ProjectGate({ children }: { children: ReactNode }) {
  const { project } = useAuth();
  const nav = useNavigate();
  if (!project) {
    return (
      <div data-testid="no-project">
        <Card style={{ marginTop: 8 }}>
          <Empty description="先在工作台选项目" image={Empty.PRESENTED_IMAGE_SIMPLE}>
            <Button type="primary" data-testid="no-project-goto" onClick={() => nav("/")}>
              去工作台选项目
            </Button>
          </Empty>
        </Card>
      </div>
    );
  }
  return <>{children}</>;
}
