// 接口管理（1A 骨架，Task 14/15/16 填充）：仅保证 IA 可达 + 诚实空态。
import ProjectGate, { PageHead } from "../layout/ProjectGate";

export default function ApiPage() {
  return (
    <div data-testid="page-api">
      <PageHead title="接口管理" />
      <ProjectGate>
        <div style={{ marginTop: 8 }}>接口管理与模块树在 Task 14 交付。</div>
      </ProjectGate>
    </div>
  );
}
