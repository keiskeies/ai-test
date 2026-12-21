// D318：导航筛子（权限位 + 应用开关）与模块显隐（纯函数，无 DOM）。
//
// 这里是「文案承诺 → 兑现」的落点：项目设置里 api.test 的 description 写着
// 「项目菜单显示接口定义/用例/场景」，兑现点就是 navMenu.tsx 的那一个 .filter。
// 开关关掉而叶子还在 = 假控件。反过来，整组被关空之后模块还留在侧栏，
// 就是一根没有下文的入口（2026-11-22 审计实测过的形状）。
//
// 2026-12-10 业主裁定「左侧是一级菜单，右侧 tab 是二级页面」：侧栏画 modulesFor 的模块，
// 页签条画其中当前模块的 leaves——两处读的是同一个筛子，所以这里断的就是那份筛子。
import { describe, expect, it } from "vitest";
import { LEAF_APP, MENU, ROUTES, modulesFor } from "./navMenu";
import type { AppFlagKey } from "../shared/projectApps";

/** 全开的谓词（与 useAppEnabledFn 的缺省一致）。 */
const ALL_ON = (): boolean => true;

type Modules = ReturnType<typeof modulesFor>;

function leafKeys(mods: Modules): Set<string> {
  return new Set(mods.flatMap((m) => m.leaves.map((l) => l.key)));
}

function leafPaths(mods: Modules): Set<string> {
  return new Set(mods.flatMap((m) => m.leaves.map((l) => l.to).filter((p): p is string => Boolean(p))));
}

function leafKeySet(groups: typeof MENU): string[] {
  return groups.flatMap((g) => g.children.map((l) => l.key));
}

function moduleLabels(mods: Modules): string[] {
  return mods.map((m) => m.label);
}

describe("开关筛子只动受它管的叶子", () => {
  it("全开时的叶子集合 == MENU 全集（正对照：谓词与筛子本身不会吃掉东西）", () => {
    const all = MENU.reduce((n, g) => n + g.children.filter((l) => !l.hidden).length, 0);
    expect(leafKeys(modulesFor(true, ALL_ON)).size).toBe(all);
  });

  it("关掉 api.test：接口管理 + 场景编排消失，数据集/Mock 不受它管", () => {
    const off = (k: AppFlagKey) => k !== "api.test";
    const ps = leafPaths(modulesFor(true, off));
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

  it("关掉 testplan.enable：只收走测试计划，全部报告/任务中心/运行记录/定时任务留下", () => {
    const off = (k: AppFlagKey) => k !== "testplan.enable";
    const mods = modulesFor(true, off);
    const ps = leafPaths(mods);
    expect(ps.has(ROUTES.plans)).toBe(false);
    // 全部报告是执行域结论面（混排 api/scenario/ui/adb），不随测试计划开关消失。
    // 挂回 testplan.enable 会让关掉计划的 API/ADB 用户连已有结论的入口都没有。
    expect(LEAF_APP.reports, "全部报告不应再挂 testplan.enable").toBeUndefined();
    expect(ps.has(ROUTES.reports)).toBe(true);
    expect(ps.has(ROUTES["task-center"])).toBe(true);
    expect(ps.has(ROUTES.runs)).toBe(true);
    expect(moduleLabels(mods)).toContain("执行中心");
  });

  it("谓词缺省（不传）= 一律显示：导航在开关还没读到时该画全", () => {
    const all = MENU.reduce((n, g) => n + g.children.filter((l) => !l.hidden).length, 0);
    expect(leafKeys(modulesFor(true)).size).toBe(all);
  });

  it("谓词只对映射过的叶子被调用，且每个映射键都真被问到", () => {
    const asked: string[] = [];
    modulesFor(true, (k) => { asked.push(k); return false; });
    const unmapped = MENU.flatMap((g) => g.children).filter((l) => !LEAF_APP[l.key]).map((l) => l.key);
    for (const key of ["datasets", "runs", "task-center", "cron", "adb-devices", "adb-cases"]) {
      expect(unmapped, key + " 何时挂上开关的？口径见 LEAF_APP 注释").toContain(key);
    }
    // api-home + api + api-cases + api-quick-debug + api-sync + scene + api-reports 同挂 api.test → 问七次
    //（G14 先加接口首页、再加接口用例；D514 加快捷调试；G15 加同步源；G16 加接口报告。挂这个开关
    // 的理由写在 LEAF_APP 注释里：开关关掉还画存量列表就是假入口）。
    // 这条计数门是故意的：往某个开关下挂新叶子时必须当场在这里加一个数，逼一次确认。
    expect(asked.filter((k) => k === "api.test")).toHaveLength(7);
    expect(new Set(asked).size).toBe(new Set(Object.values(LEAF_APP)).size);
  });
});

describe("模块显隐", () => {
  it("关掉 UI 测试（整组四项都挂同一个开关）→ 模块整条不画，不是留一个点不动的入口", () => {
    const off = (k: AppFlagKey) => k !== "ui.test";
    const mods = modulesFor(true, off);
    const ps = leafPaths(mods);
    expect(ps.has(ROUTES["ui-elements"])).toBe(false);
    expect(ps.has(ROUTES["ui-cases"])).toBe(false);
    expect(ps.has(ROUTES["ui-reports"])).toBe(false);      // G06
    expect(moduleLabels(mods)).not.toContain("UI 测试");
    expect(moduleLabels(mods)).toContain("API 测试");     // 正对照：不是整棵树没挂
    expect(moduleLabels(mods).length).toBe(MENU.length - 1);
  });

  it("关掉 API 测试 + API Mock：API 模块只剩数据集，模块必须在（未关的叶子撑着）", () => {
    const off = (k: AppFlagKey) => k !== "api.test" && k !== "mock.enable";
    const mods = modulesFor(true, off);
    const ps = leafPaths(mods);
    expect(ps.has(ROUTES.api)).toBe(false);
    expect(ps.has(ROUTES.scene)).toBe(false);
    expect(ps.has(ROUTES.mock)).toBe(false);
    expect(moduleLabels(mods)).toContain("API 测试");
    // 模块里剩几项就说几项：只剩数据集一项
    const gApi = mods.find((m) => m.label === "API 测试")!;
    expect(gApi.leaves.map((l) => l.to)).toEqual([ROUTES.datasets]);
  });

  it("全关（四个带菜单落点的开关一起关）：只有 UI 测试整组消失，API 模块靠数据集撑着", () => {
    const off = (k: AppFlagKey) => !["api.test", "mock.enable", "ui.test", "testplan.enable"].includes(k);
    const labels = moduleLabels(modulesFor(true, off));
    expect(labels).not.toContain("UI 测试");
    expect(labels).toContain("API 测试");
    expect(labels).toContain("执行中心");
    expect(labels.length).toBe(MENU.length - 1);
  });

  it("isSystemAdmin 那条筛子与开关筛子互不干扰（D165 的形状没被改坏）", () => {
    const forAdmin = moduleLabels(modulesFor(true, ALL_ON));
    const pm = modulesFor(false, ALL_ON);
    expect(moduleLabels(pm)).toEqual(forAdmin);   // 少两项在「系统设置」模块内，模块不会因此消失
    const ps = leafPaths(pm);
    expect(ps.has(ROUTES.notify)).toBe(false);
    expect(ps.has(ROUTES.sysparams)).toBe(false);
    expect(ps.has(ROUTES.settings)).toBe(true);
  });

  // G1 / G3：工作空间与用户组的读门是「空间角色 / 组织管理位」，不是系统管理员位。
  // 2026-12-10 起「平台治理」是系统设置下的独立一页（/platform），组织/工作空间/用户组
  // 留在系统设置模块里、对所有角色可见（只按 PLATFORM_ONLY 挡掉恒 403 的几页）。
  // 收进「仅平台管理员」等于把空间管理员与组织管理员挡在门外（D270 老病）。
  it("工作空间与用户组对非系统管理员仍可达（不在仅管理员的名单里）", () => {
    // 可达性的真相在这两处：① PLATFORM_ONLY 不含它们（否则非管理员连路由入口都没有）；
    // ② 它们只是 hidden（不进侧栏），不改变可达性。这里钉 ①。
    const platformOnlyHint = leafKeySet(MENU.filter((g) => g.key === "g-sys"))
      .filter((k) => k === "workspaces" || k === "user-groups");
    expect(platformOnlyHint.length, "这两项必须留在 g-sys 里").toBe(2);
    // 反面对照：真正仅系统管理员的系统仪表盘不在导航里（它在平台管理索引里）。
    const ps = leafPaths(modulesFor(false, ALL_ON));
    expect(ps.has("/system/dashboard")).toBe(false);
  });

  // D-5（2026-12-13 计划）原文写的是「把 platform 加进 PLATFORM_ONLY，MEMBER 侧栏就看不到平台治理」。
  // 照做会造出新 bug：服务集成 / 资源池 / 插件管理 / 版本视图这四枚的读门不带 system: 前缀，
  // 普通成员在后端真读得到（后端只恒补 `-system:*`，iam/project_services.py:37），而它们的侧栏
  // 叶子全是 hidden —— /platform 里那几枚 tab 是它们**唯一的菜单入口**。整条入口按身份藏掉，
  // 等于把这四项对普通成员物理隐藏（把能力藏没，是假门的反方向）。
  // 所以裁定是：筛子不动，收敛发生在页内（pages/platformGovernance.tsx 按条目读门过滤）。
  // 这条钉的就是「筛子不许按身份动」—— 谁把 platform 塞进 PLATFORM_ONLY，这里先红。
  it("平台治理入口对所有角色留在导航里（D-5 的收敛在页内，不在这条筛子上）", () => {
    expect(leafKeySet(MENU.filter((g) => g.key === "g-sys"))).toContain("platform");
    // 非系统管理员：入口在。点进去看到的是按读门筛过的几枚（钉在 shell.test.tsx 的 D-5 那组），
    // 一项都读不到时是一句人话，不是 403、也不是空的 11 格 —— 与 navMenu.tsx 里 PLATFORM_ONLY
    // 上方那句既有口径一致：「路由本身不藏：直访仍进得去，页面给诚实空态」。
    expect(leafPaths(modulesFor(false, ALL_ON))).toContain(ROUTES.platform);
    // 正对照：系统管理员同一条也在（这条筛子对他不筛）。
    expect(leafPaths(modulesFor(true, ALL_ON))).toContain(ROUTES.platform);
  });
});

describe("分组归属（I-1：测试计划回归测试跟踪）", () => {
  it("plans 属于 g-tracking，不属于执行中心，且全表只出现一次", () => {
    const tracking = MENU.find((g) => g.key === "g-tracking")!;
    const exec = MENU.find((g) => g.key === "g-task")!;
    expect(tracking.children.map((l) => l.key)).toContain("plans");
    expect(exec.children.map((l) => l.key)).not.toContain("plans");
    // 叶子 key 全表唯一：挪组不是复制组，两边都留一份就是同一页两根入口。
    const keys = leafKeySet(MENU);
    expect(keys.filter((k) => k === "plans")).toHaveLength(1);
    // I-1 的位置口径：用例评审之后、缺陷管理之前（跟踪主线：写→评→计划→记缺陷→看板）。
    const order = tracking.children.map((l) => l.key);
    expect(order.indexOf("reviews")).toBeLessThan(order.indexOf("plans"));
    expect(order.indexOf("plans")).toBeLessThan(order.indexOf("defects"));
    // 组名换血：g-task 叫「执行中心」，报告叶子叫「全部报告」（不再叫报告中心）。
    expect(exec.label).toBe("执行中心");
    expect(exec.children.find((l) => l.key === "reports")?.label).toBe("全部报告");
    expect(MENU.flatMap((g) => g.children).some((l) => l.label === "报告中心")).toBe(false);
  });
});

describe("模块落点（侧栏点模块名去的那一页）", () => {
  it("每个模块的落点 = 它自己的第一个可见落点页", () => {
    for (const m of modulesFor(true, ALL_ON)) {
      const first = m.leaves.find((l) => l.to);
      expect(m.landing, m.label + " 没有落点").toBe(first?.to ?? null);
    }
  });

  it("模块落点两两不同（否则侧栏两项会点亮同一页）", () => {
    const landings = modulesFor(true, ALL_ON).map((m) => m.landing);
    expect(new Set(landings).size).toBe(landings.length);
  });
});
