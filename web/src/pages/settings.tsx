// 系统设置（1A 骨架，Task 14/15/16 填充）：仅保证 IA 可达 + 诚实空态。
import ProjectGate, { PageHead } from "../layout/ProjectGate";

export default function SettingsPage() {
  return (
    <div data-testid="page-settings">
      <PageHead title="系统设置" />
      <ProjectGate>
        <div style={{ marginTop: 8 }}>成员 / 用户角色 / 模型配置 / 审计在 Task 16 交付。</div>
      </ProjectGate>
    </div>
  );
}
