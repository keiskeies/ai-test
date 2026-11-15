// 运行记录（1A 骨架，Task 14/15/16 填充）：仅保证 IA 可达 + 诚实空态。
import ProjectGate, { PageHead } from "../layout/ProjectGate";

export default function RunsPage() {
  return (
    <div data-testid="page-runs">
      <PageHead title="运行记录" />
      <ProjectGate>
        <div style={{ marginTop: 8 }}>运行记录列表与详情抽屉在 Task 16 交付。</div>
      </ProjectGate>
    </div>
  );
}
