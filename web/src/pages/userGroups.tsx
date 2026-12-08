// 用户组独立页（G3 / 计划 6.4）：把「组织 → 用户组」这条只藏在行菜单里的路径摆平。
//
// 不套 ProjectGate、也不设"仅系统管理员"的门：用户组挂在组织下，授权由后端
// org_group_list 逐请求复核该组织的「管用户组」位（系统管理员 / ORG_ADMIN / 持位组员），
// 组织管理员（非系统管理员）必须进得来——D270 的组织页当年就是被 isSysAdmin 挡成死路的。
// 没有那枚位时组件自己如实说"读不到"（UserGroupsTab.loadGroups 里那条分支），
// 而不是发一记必 403 的请求把没权限演成系统报错。
import { PageHead } from "../layout/ProjectGate";
import UserGroupsTab from "../settings/UserGroupsTab";

export default function UserGroupsPage() {
  return (
    <div data-testid="page-user-groups" className="tp-fill-stack">
      <PageHead title="用户组"
        desc="按组织批量授权：一个组可持多枚管理位，组员随组获得这些位；没有管理位的组是只读组。" />
      <div className="tp-fill tp-fill-body">
        <UserGroupsTab />
      </div>
    </div>
  );
}
