// 用户组独立页（G3 / 计划 6.4）：把「组织 → 用户组」这条只藏在行菜单里的路径摆平。
//
// 不套 ProjectGate：用户组挂在组织下，授权由后端 org_group_list 逐请求复核该组织的
// 「管用户组」位（系统管理员 / ORG_ADMIN / 持位组员），组织管理员（非系统管理员）必须
// 进得来——D270 的组织页当年就是被 isSysAdmin 挡成死路的。
//
// D-6 整页权限门（2026-12-12 计划）：本页没有项目级权限位可门（perm 逐组织动态判定），
// 门径 = 先拉一次组织清单（/system/orgs/query，登录后恒 200，返回我自己的组织，
// 不会被 403——authz 口径见 api/org.ts 头注），再按 my_perms 判：
// - 系统管理员直接放行（is_system_admin 布尔，不比对 my_role 字符串）；
// - 任一组织带「管用户组」位 → 放行（ORG_ADMIN 与持位组员都从这里过，D270 教训保住）；
// - 一个组织都没有 → 也放行，交给 UserGroupsTab 自己的「还没有组织」引导空态
//   （那句话说的是「平台没有组织」，不是「你没权限」，locked 演它反倒在撒谎）；
// - 有组织但处处缺位 → 整页 locked，一记组列表请求都不打。
// 组织清单这里打一次是门径的决策输入，UserGroupsTab 挂载后还会按自己的口径再拉一次：
// 它不归本轮改动（只 import 不改），不为了省一记轻量 POST 去给它开 props 面。
// 取组织失败走 error + 重试（§13.0：没取到 ≠ 没权限，两条句子不许互演）。
import { useEffect, useState } from "react";
import { Button } from "antd";
import { PageHead } from "../layout/ProjectGate";
import UserGroupsTab from "../settings/UserGroupsTab";
import EmptyState from "../ui/EmptyState";
import { useAuth } from "../auth/store";
import { ORG_CAP, hasCap, orgApi, type OrgItem } from "../api/org";

function UserGroupsGate() {
  const { user } = useAuth();
  // orgs === null 只在「还没取到」时成立；取到空数组是有组织的对岸（一个组织都没有），
  // 两者不许合并成一个 falsy 判断——那就是把「没取到」演成「查无此人」。
  const [orgs, setOrgs] = useState<OrgItem[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let dead = false;
    orgApi.list()
      .then((r) => { if (!dead) { setOrgs(r.items); setErr(null); } })
      .catch((e) => { if (!dead) setErr((e as Error).message); });
    return () => { dead = true; };
  }, [tick]);

  if (err) {
    return (
      <div className="tp-fill" style={{ padding: "var(--tp-gap-lg)" }} data-testid="user-groups-gate-error">
        <EmptyState variant="error" testId="user-groups-gate-error-body"
          title="组织清单没取到，先别下「没有权限」的结论"
          desc={err + "——取不到组织只说明这一问没成，不说明你没位；点重试再问一次。"}
          primary={<Button type="primary" data-testid="user-groups-gate-retry"
            onClick={() => setTick((t) => t + 1)}>重试</Button>} />
      </div>
    );
  }
  if (orgs === null) return null;

  const bypass = user?.is_system_admin === true;
  if (!bypass && orgs.length > 0 && !orgs.some((o) => hasCap(o, ORG_CAP.group))) {
    return (
      <div className="tp-fill" style={{ padding: "var(--tp-gap-lg)" }} data-testid="user-groups-no-gate">
        <EmptyState variant="locked" testId="user-groups-no-gate-body"
          title="缺少「管用户组」权限，用户组页不可见"
          desc={"用户组按组织授权（system:org:group:manage），后端逐请求复核你在所选组织的管理位；"
            + "你在名下任何组织都不持有这枚位，刷新不会改变结论。"} />
      </div>
    );
  }
  return <UserGroupsTab />;
}

export default function UserGroupsPage() {
  return (
    <div data-testid="page-user-groups" className="tp-fill-stack">
      <PageHead title="用户组"
        desc="按组织批量授权：一个组可持多枚管理位，组员随组获得这些位；没有管理位的组是只读组。" />
      <div className="tp-fill tp-fill-body">
        <UserGroupsGate />
      </div>
    </div>
  );
}
