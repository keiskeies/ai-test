// D318：menuRoutes 的两条筛子（权限位 + 应用开关）与分组显隐（纯函数，无 DOM）。
//
// 这里是「文案承诺 → 兑现」的落点：项目设置里 api.test 的 description 写着
// 「项目菜单显示接口定义/用例/场景」，兑现点就是 navMenu.tsx 的那一个 .filter。
// 开关关掉而叶子还在 = 假控件。反过来，整组被关空之后还留一根组标题，
// 就是一根没有下文的分隔线（2026-11-22 审计实测过的形状）。
import { describe, expect, it } from "vitest";
import { LEAF_APP, MENU, ROUTES, menuRoutes } from "./navMenu";
import type { AppFlagKey } from "../shared/projectApps";

/** 全开的谓词（与 useAppEnabledFn 的缺省一致）。 */
const ALL_ON = (): boolean => true;

function pathsOf(routes: ReturnType<typeof menuRoutes>): Set<string> {
  return new Set(routes.flatMap((g) => g.children?.map((c) => c.path) ?? []));
}

function groupTitles(routes: ReturnType<typeof menuRoutes>): string[] {
  return routes.map((g) => g.name as string);
}

describe("开关筛子只动受它管的叶子", () => {
  it("全开时的叶子集合 == MENU 全集（正对照：谓词与筛子本身不会吃掉东西）", () => {
    const all = MENU.reduce((n, g) => n + g.children.filter((l) => !l.hidden).length, 0);
    expect(pathsOf(menuRoutes(true, ALL_ON)).size).toBe(all);
  });

  it("关掉 api.test：接口管理 + 场景编排消失，数据集/Mock 不受它管", () => {
    const off = (k: AppFlagKey) => k !== "api.test";
    const ps = pathsOf(menuRoutes(true, off));
    expect(ps.has(ROUTES.api)).toBe(false);
    expect(ps.has(ROUTES.scene)).toBe(false);
    // G14：接口首页同挂这个开关——模块停了还展示它的存量计数就是假入口。
    expect(LEAF_APP["api-home"], "接口首页丢了 api.test 映射就会在模块停用后留守").toBe("api.test");
    expect(ps.has(ROUTES["api-home"])).toBe(false);
    expect(ps.has(ROUTES.mock)).toBe(true);         // mock 由 mock.enable 管，这个谓词里它是开的
    // 裁定口径（navMenu.tsx LEAF_APP 注释）：数据集/运行记录/任务中心/定时任务不挂这个开关。
    // 场景里已选的数据集仍要看得懂、在途与历史的运行记录仍要查得到——
    // 拿一个模块的开关顺手拿走另一个模块的历史，是假开关的反面。这条断言钉的就是没顺手拿。
    expect(ps.has(ROUTES.datasets)).toBe(true);
    expect(ps.has(ROUTES.runs)).toBe(true);
    expect(ps.has(ROUTES["task-center"])).toBe(true);
    expect(ps.has(ROUTES.cron)).toBe(true);
  });

  it("关掉 testplan.enable：测试计划 + 报告中心消失，同组的任务中心/运行记录/定时任务留下", () => {
    const off = (k: AppFlagKey) => k !== "testplan.enable";
    const ps = pathsOf(menuRoutes(true, off));
    expect(ps.has(ROUTES.plans)).toBe(false);
    expect(ps.has(ROUTES.reports)).toBe(false);
    expect(ps.has(ROUTES["task-center"])).toBe(true);
    expect(ps.has(ROUTES.runs)).toBe(true);
    expect(groupTitles(menuRoutes(true, off))).toContain("任务中心");
  });

  it("谓词缺省（不传）= 一律显示：菜单在开关还没读到时该画全", () => {
    const all = MENU.reduce((n, g) => n + g.children.filter((l) => !l.hidden).length, 0);
    expect(pathsOf(menuRoutes(true)).size).toBe(all);
  });

  it("谓词只对映射过的叶子被调用，且每个映射键都真被问到", () => {
    const asked: string[] = [];
    menuRoutes(true, (k) => { asked.push(k); return false; });
    const unmapped = MENU.flatMap((g) => g.children).filter((l) => !LEAF_APP[l.key]).map((l) => l.key);
    for (const key of ["datasets", "runs", "task-center", "cron", "adb-devices", "adb-cases"]) {
      expect(unmapped, key + " 何时挂上开关的？口径见 LEAF_APP 注释").toContain(key);
    }
    // api-home + api + api-cases + api-sync + scene 同挂 api.test → 问五次（G14 先加接口首页、
    // 再加接口用例；G15 加同步源。挂这个开关的理由写在 LEAF_APP 注释里：开关关掉还画存量列表就是假入口）。
    // 这条计数门是故意的：往某个开关下挂新叶子时必须当场在这里加一个数，逼一次确认。
    expect(asked.filter((k) => k === "api.test")).toHaveLength(5);
    expect(new Set(asked).size).toBe(new Set(Object.values(LEAF_APP)).size);
  });
});

describe("分组显隐", () => {
  it("关掉 UI 测试（整组三项都挂同一个开关）→ 组标题整条不画，不是留一根分隔线", () => {
    const off = (k: AppFlagKey) => k !== "ui.test";
    const routes = menuRoutes(true, off);
    const ps = pathsOf(routes);
    expect(ps.has(ROUTES["ui-elements"])).toBe(false);
    expect(ps.has(ROUTES["ui-cases"])).toBe(false);
    expect(ps.has(ROUTES["ui-reports"])).toBe(false);      // G06
    expect(groupTitles(routes)).not.toContain("UI 测试");
    expect(groupTitles(routes)).toContain("API 测试");     // 正对照：不是整棵树没挂
    expect(groupTitles(routes).length).toBe(MENU.length - 1);
  });

  it("关掉 API 测试 + API Mock：API 组只剩数据集，标题必须在（未关的叶子撑着）", () => {
    const off = (k: AppFlagKey) => k !== "api.test" && k !== "mock.enable";
    const routes = menuRoutes(true, off);
    const ps = pathsOf(routes);
    expect(ps.has(ROUTES.api)).toBe(false);
    expect(ps.has(ROUTES.scene)).toBe(false);
    expect(ps.has(ROUTES.mock)).toBe(false);
    expect(groupTitles(routes)).toContain("API 测试");
    // 组里剩几项就说几项：只剩数据集一项
    const gApi = routes.find((g) => g.name === "API 测试")!;
    expect(gApi.children?.map((c) => c.path)).toEqual([ROUTES.datasets]);
  });

  it("全关（四个带菜单落点的开关一起关）：只有 UI 测试整组消失，API 组靠数据集撑着", () => {
    const off = (k: AppFlagKey) => !["api.test", "mock.enable", "ui.test", "testplan.enable"].includes(k);
    const titles = groupTitles(menuRoutes(true, off));
    expect(titles).not.toContain("UI 测试");
    expect(titles).toContain("API 测试");
    expect(titles).toContain("任务中心");
    expect(titles.length).toBe(MENU.length - 1);
  });

  it("isSystemAdmin 那条筛子与开关筛子互不干扰（D165 的形状没被改坏）", () => {
    const forAdmin = groupTitles(menuRoutes(true, ALL_ON));
    const pmRoutes = menuRoutes(false, ALL_ON);
    expect(groupTitles(pmRoutes)).toEqual(forAdmin);   // 少两项在「系统设置」组内，组不会因此消失
    const ps = pathsOf(pmRoutes);
    expect(ps.has(ROUTES.notify)).toBe(false);
    expect(ps.has(ROUTES.sysparams)).toBe(false);
    expect(ps.has(ROUTES.settings)).toBe(true);
  });

  // G1 / G3：工作空间与用户组的读门是「空间角色 / 组织管理位」，不是系统管理员位。
  // 它们因此必须是**非 hidden** 且不在 PLATFORM_ONLY 里——收进「平台管理」索引页就等于
  // 把空间管理员与组织管理员挡在门外（D270 组织页当年正是这么变成死路的）。
  it("工作空间与用户组对非系统管理员也在侧栏（不是平台管理员专属索引里的卡片）", () => {
    const ps = pathsOf(menuRoutes(false, ALL_ON));
    expect(ps.has("/workspaces")).toBe(true);
    expect(ps.has("/user-groups")).toBe(true);
    // 反面对照：真正仅系统管理员的系统仪表盘不在侧栏（它在平台管理索引里）。
    expect(ps.has("/system/dashboard")).toBe(false);
  });
});
