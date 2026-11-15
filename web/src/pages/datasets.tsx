// 数据集（1A 骨架，Task 14/15/16 填充）：仅保证 IA 可达 + 诚实空态。
import ProjectGate, { PageHead } from "../layout/ProjectGate";

export default function DatasetsPage() {
  return (
    <div data-testid="page-datasets">
      <PageHead title="数据集" />
      <ProjectGate>
        <div style={{ marginTop: 8 }}>数据集与用例编排（含 CSV 粘贴）在 Task 15 交付。</div>
      </ProjectGate>
    </div>
  );
}
