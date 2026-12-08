// 接口用例独立页（G14 的 CASE 落点）：组件本体在 pages/api/ApiCaseView.tsx，自己取数、
// 自己按 api:case:read 判定，这里只补页头与外壳——与 resourcePools.tsx 同一手法
// （独立页 = 复用登记面本体 + 一层 PageHead，不复制第二份表格）。
//
// 为什么要独立页而不是只在接口管理页里加个筛选：MS 的「接口测试→用例」是一等列表页，
// 跨接口平铺；本仓原先只有「先点开某个接口，再看它的用例」，跨接口的视角没有落点。
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import ApiCaseView from "./api/ApiCaseView";

export default function ApiCasesPage() {
  return (
    <div data-testid="page-api-cases" className="tp-fill-stack">
      <PageHead title="接口用例"
        desc="跨接口平铺的用例列表：用例自己的一份请求覆盖层，判定顺序是接口自带断言之后追加。" />
      <ProjectGate><ApiCaseView /></ProjectGate>
    </div>
  );
}
