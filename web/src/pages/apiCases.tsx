// 接口用例独立页（G14 的 CASE 落点）：组件本体在 pages/api/ApiCaseView.tsx，自己取数、
// 自己按 api:case:read 判定——与 resourcePools.tsx 同一手法
// （独立页 = 复用登记面本体 + 一层 PageHead，不复制第二份表格）。
//
// D-6 整页权限门（2026-12-12 计划）：读位 api:case:read（case_view_services.py:83 的
// @service perm，请求体内逐条复核同一枚位）。ApiCaseView 内部本有一道同位门，但它是
// 接口管理页内嵌 + 独立页两用的共享组件，那一句 locked 文案没有带 §13.0 冻结的
// 「刷新不会改变结论」句尾，而它不归本轮改动（只 import 不改）——所以整页门落在本页壳：
// 缺位早返回 locked，一请求不打；ApiCaseView 里那道门留着管内嵌场景，两条不冲突。
// 判定走 patternsForProject（服务端 my_perms 优先，系统管理员 "*" 直过），不读 my_role。
//
// 为什么要独立页而不是只在接口管理页里加个筛选：MS 的「接口测试→用例」是一等列表页，
// 跨接口平铺；本仓原先只有「先点开某个接口，再看它的用例」，跨接口的视角没有落点。
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import ApiCaseView from "./api/ApiCaseView";
import EmptyState from "../ui/EmptyState";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";

function GatedApiCases() {
  const { project, user } = useAuth();
  const perms = patternsForProject(project, user?.is_system_admin);
  if (!can(perms, "api:case:read")) {
    return (
      <div className="tp-fill" style={{ padding: "var(--tp-gap-lg)" }} data-testid="apicases-no-gate">
        <EmptyState variant="locked" testId="apicases-no-gate-body"
          title="缺少 api:case:read 权限，接口用例不可见"
          desc="跨接口用例视图读的就是这一枚位（后端逐请求复核同一枚），没有旁路；刷新不会改变结论。" />
      </div>
    );
  }
  return <ApiCaseView />;
}

export default function ApiCasesPage() {
  return (
    <div data-testid="page-api-cases" className="tp-fill-stack">
      <PageHead title="接口用例"
        desc="跨接口平铺的用例列表：用例自己的一份请求覆盖层，判定顺序是接口自带断言之后追加。" />
      <ProjectGate><GatedApiCases /></ProjectGate>
    </div>
  );
}
