import { test, expect } from "@playwright/test";
import { seedProject } from "./helpers.mjs";

const uniq = Date.now().toString(36);

// 导航形状（2026-12-10 业主裁定「左侧是一级菜单，右侧 tab 是各个二级页面」）：
// 侧栏只画一级模块（testid = nav-module-<组 key>），二级页面在页签条固定段上
// （叶子自己的 nav-* 锚点跟着搬过去了）。所以点某个二级页面前，先点它所属的模块
// ——页签条固定段画的是**当前模块**的二级项，站在别的模块里它不在 DOM 上。
const NAV_MODULE = {
  "nav-home": "g-work",
  "nav-api": "g-api", "nav-datasets": "g-api", "nav-mock": "g-api", "nav-scene": "g-api",
  "nav-ui-elements": "g-ui", "nav-ui-cases": "g-ui",
  "nav-adb-devices": "g-adb", "nav-adb-cases": "g-adb",
  "nav-defects": "g-tracking", "nav-cases": "g-tracking", "nav-reviews": "g-tracking",
  "nav-files": "g-sys", "nav-settings": "g-sys",
  "nav-runs": "g-task", "nav-plans": "g-task", "nav-task-center": "g-task",
  "nav-reports": "g-task", "nav-cron": "g-task",
};

/** 先点模块进它那一组，再点页签条上的二级项。 */
async function navLeaf(page, testid) {
  const mod = NAV_MODULE[testid];
  if (mod) await page.getByTestId("nav-module-" + mod).click();
  await page.getByTestId(testid).click();
}

test("1A 导航：路由切换 + 诚实禁用项 + 无项目空态", async ({ page }) => {
  await page.goto("/login");
  await page.getByTestId("login-account").fill("admin");
  await page.getByTestId("login-password").fill("E2e@Pass123");
  await page.getByTestId("login-submit").click();
  await expect(page.getByTestId("workbench")).toBeVisible();

  // 未选项目 → 接口管理给引导空态（不演假数据）
  await navLeaf(page, "nav-api");
  await expect(page).toHaveURL(/#\/api/);
  await expect(page.getByTestId("page-api")).toBeVisible();
  await expect(page.getByTestId("no-project")).toContainText("先在工作台选项目");

  // 去工作台建项目并选中 → 空态消失
  await page.getByTestId("no-project-goto").click();
  await expect(page.getByTestId("workbench")).toBeVisible();
  const name = "e2e-IA-" + uniq;
  await page.getByTestId("project-create").click();
  await page.getByTestId("project-name").fill(name);
  await page.getByTestId("project-name").press("Enter");
  await navLeaf(page, "nav-api");
  await expect(page.getByTestId("no-project")).toHaveCount(0);

  // 其余开放路由
  await navLeaf(page, "nav-datasets");
  await expect(page).toHaveURL(/#\/datasets/);
  await expect(page.getByTestId("page-datasets")).toBeVisible();
  await navLeaf(page, "nav-runs");
  await expect(page).toHaveURL(/#\/runs/);
  await expect(page.getByTestId("page-runs")).toBeVisible();
  // D183 步 6a（2026-11-21）：测试计划解禁（/plans 真页面，testplan 服务面已落地），同法钉。
  await navLeaf(page, "nav-plans");
  await expect(page).toHaveURL(/#\/plans/);
  await expect(page.getByTestId("page-plans")).toBeVisible();
  await expect(page.getByTestId("shell-tabs").locator('[role="tab"][aria-selected="true"]')).toHaveText("测试计划");
  // D191：缺陷管理真页面（测试跟踪一级）。入口、路由、标题三件同批钉。
  await navLeaf(page, "nav-defects");
  await expect(page).toHaveURL(/#\/defects/);
  await expect(page.getByTestId("page-defects")).toBeVisible();
  await expect(page.getByTestId("shell-tabs").locator('[role="tab"][aria-selected="true"]')).toHaveText("缺陷管理");
  // D193：功能用例本体解禁；D194 用例评审入口同批钉。
  await navLeaf(page, "nav-cases");
  await expect(page).toHaveURL(/#\/functional\/cases/);
  await expect(page.getByTestId("page-functional-cases")).toBeVisible();
  await expect(page.getByTestId("shell-tabs").locator('[role="tab"][aria-selected="true"]')).toHaveText("功能用例");
  await navLeaf(page, "nav-reviews");
  await expect(page).toHaveURL(/#\/reviews/);
  await expect(page.getByTestId("page-case-reviews")).toBeVisible();
  await expect(page.getByTestId("shell-tabs").locator('[role="tab"][aria-selected="true"]')).toHaveText("用例评审");
  await navLeaf(page, "nav-files");
  await expect(page).toHaveURL(/#\/files/);
  await expect(page.getByTestId("page-files")).toBeVisible();
  await expect(page.getByTestId("shell-tabs").locator('[role="tab"][aria-selected="true"]')).toHaveText("文件管理");
  await navLeaf(page, "nav-task-center");
  await expect(page).toHaveURL(/#\/task-center/);
  await expect(page.getByTestId("page-task-center")).toBeVisible();
  await expect(page.getByTestId("shell-tabs").locator('[role="tab"][aria-selected="true"]')).toHaveText("任务中心");
  // D318：API Mock 的菜单叶子归项目应用开关 mock.enable 管（默认关）。
  // 此前它恒显示，而设置页那句「项目菜单显示 Mock 服务」从 D199 挂到 D318 没人兑现——
  // 假控件。翻过来的形状钉全链（关着不画 → 在设置页翻开 → 导航当场长出 → 点了真跳）：
  // 单元层各段分别钉过（layout/shell.test.tsx、settings/ProjectSettingsTab.test.tsx、
  // layout/navMenu.test.ts），这里要的是「一个人真点一遍走得通」，
  // 所以翻开关走 UI 而不是 API 后门——后门会把「管理员其实改不动」这种洞演过去。
  // 先站进 API 测试模块：二级项在页签条固定段上，只画当前模块的那一排。
  await page.getByTestId("nav-module-g-api").click();
  await expect(page.getByTestId("nav-mock")).toHaveCount(0);
  await navLeaf(page, "nav-settings");
  await expect(page).toHaveURL(/#\/settings/);
  await expect(page.getByTestId("page-settings")).toBeVisible();
  await page.getByTestId("settings-tabs").locator(".ant-tabs-tab").filter({ hasText: "执行配置" }).click();
  await expect(page.getByTestId("app-mock.enable")).toBeVisible();
  await page.getByTestId("app-mock.enable").click();
  // 控件自己翻过去 = PATCH 已落、setApps 已生效（checked 是受控的，
  // 在途时还是 false）。拿它当屏障，别拿「菜单长出来了」当屏障——
  // 后者会把「PATCH 失败但缓存被写脏」这一格演过去。
  await expect(page.getByTestId("app-mock.enable")).toBeChecked();
  // 不刷新页面：导航跟着缓存变（少了这一步就得让人刷一次才见效）。
  // mock 叶子归「API 测试」模块，而点 nav-settings 后停在 /settings（系统设置模块），
  // 所以先切模块（模块项点下去会落到该模块的落点页），页签条固定段才换成 API 那一排。
  await page.getByTestId("nav-module-g-api").click();
  await expect(page).toHaveURL(/#\/api-home/);
  await expect(page.getByTestId("shell-tabs").getByTestId("nav-mock")).toBeVisible();
  await navLeaf(page, "nav-mock");
  await expect(page).toHaveURL(/#\/mock/);
  await expect(page.getByTestId("page-mock")).toBeVisible();
  await expect(page.getByTestId("shell-tabs").locator('[role="tab"][aria-selected="true"]')).toHaveText("API Mock");

  // 1B 解锁：场景编排 / 报告中心（页面主体由 T17/T22 交付，占位页也钉同样的
  // testid + 标题，替换时断言不放宽；2026-12-10 上面包屑已删，页面名改由顶栏页签条的
  // 当前选中项说，页面正文里不再有标题块）
  await navLeaf(page, "nav-scene");
  await expect(page).toHaveURL(/#\/scene/);
  await expect(page.getByTestId("page-scene")).toBeVisible();
  await expect(page.getByTestId("shell-tabs").locator('[role="tab"][aria-selected="true"]')).toHaveText("场景编排");
  await navLeaf(page, "nav-reports");
  await expect(page).toHaveURL(/#\/reports/);
  await expect(page.getByTestId("page-reports")).toBeVisible();
  await expect(page.getByTestId("shell-tabs").locator('[role="tab"][aria-selected="true"]')).toHaveText("报告中心");

  // 1C 解锁（T13）：元素库 / UI 用例导航解禁，页面主体由 T14/T17 填充，
  // 骨架页也钉同样的 testid + 标题，替换时断言不放宽（与 1B 占位页同一手法）
  await navLeaf(page, "nav-ui-elements");
  await expect(page).toHaveURL(/#\/ui\/elements/);
  await expect(page.getByTestId("page-ui-elements")).toBeVisible();
  await expect(page.getByTestId("shell-tabs").locator('[role="tab"][aria-selected="true"]')).toHaveText("元素库");
  await navLeaf(page, "nav-ui-cases");
  await expect(page).toHaveURL(/#\/ui\/cases/);
  await expect(page.getByTestId("page-ui-cases")).toBeVisible();
  await expect(page.getByTestId("shell-tabs").locator('[role="tab"][aria-selected="true"]')).toHaveText("UI 用例");

  // 1D 解锁（T9）：设备管理 / ADB 用例都开真页面。骨架期也钉同样的 testid + 标题，
  // 与 1B/1C 占位页同一手法。
  await navLeaf(page, "nav-adb-devices");
  await expect(page).toHaveURL(/#\/adb\/devices/);
  await expect(page.getByTestId("page-adb-devices")).toBeVisible();
  await expect(page.getByTestId("shell-tabs").locator('[role="tab"][aria-selected="true"]')).toHaveText("设备管理");

  // T9：ADB 用例页解禁（T7 端点已交付），点了要真跳。
  await navLeaf(page, "nav-adb-cases");
  await expect(page).toHaveURL(/#\/adb\/cases/);
  await expect(page.getByTestId("page-adb-cases")).toBeVisible();
  await expect(page.getByTestId("shell-tabs").locator('[role="tab"][aria-selected="true"]')).toHaveText("ADB 用例");

  // 1E 补记：通知渠道页解禁（后端 1efaf08 落地），同法钉 testid + 标题。
  // 2026-12-03 平台治理页收进「项目设置 → 平台管理」二级导航：通知渠道叶子 hidden，
  // 侧栏不再渲染它，直访路由钉「真入口 + 真页面」。
  await navLeaf(page, "nav-settings");
  await expect(page).toHaveURL(/#\/settings/);
  await page.goto("#/notify/channels");
  await expect(page.getByTestId("page-notify-channels")).toBeVisible();
  await expect(page.getByTestId("shell-tabs").locator('[role="tab"][aria-selected="true"]')).toHaveText("通知渠道");

  // 1E 补记：定时任务页解禁（§11.4.17，schedule 服务面落地），点了要真跳，同法钉。
  await navLeaf(page, "nav-cron");
  await expect(page).toHaveURL(/#\/schedules/);
  await expect(page.getByTestId("page-schedules")).toBeVisible();
  await expect(page.getByTestId("shell-tabs").locator('[role="tab"][aria-selected="true"]')).toHaveText("定时任务");
});

// 批次标注对回蓝图 §14（ledger R69）。这批文案是**只有 Tooltip 才看得见**的一句话，
// 改错了没人会点进去发现——所以钉在 e2e 里。曾经错过三处：定时任务写「三期」（蓝图 1E）、
// 通知渠道写「二期」（蓝图 1E）、工作台「让 Pilot 生成」写「1A 起开放」
// （把 1F 的活说成早已交付，比标错批次更严重：那是假承诺）。
// T13 起 UI 测试两项（元素库/UI 用例）已解禁：Tooltip 与 note 一起删了，这里不再断言。
test("诚实标注：禁用项的批次文案与蓝图一致", async ({ page }) => {
  await page.goto("/login");
  await page.getByTestId("login-account").fill("admin");
  await page.getByTestId("login-password").fill("E2e@Pass123");
  await page.getByTestId("login-submit").click();
  await expect(page.getByTestId("workbench")).toBeVisible();
  // MCP / Skills 是平台治理页（settings.tsx PlatformToolPanel 里 project! 非空才给内容），
  // 未选项目时 ProjectGate 直接给空态引导——先 seed 一个项目把「真入口真页面」钉出来。
  await seedProject(page, "nav诚实标注");

  // 1E 补记：定时任务已开真页面（/schedules），note 与 Tooltip 一起删了，同 notify 的处理，不再断言。
  // 1E 补记：通知渠道已开真页面（/notify/channels），note 与 Tooltip 一起删了，不再断言。
  // D183 步 6a（2026-11-21）：测试计划已开真页面（/plans），note 与 Tooltip 一起删了，
  // 同 schedules/notify 的处理，不再断言——入口与断言同批翻（下方 wb-pilot-generate 同款纪律），
  // 真页面的存在性由本文件 test 1 的 page-plans 四步钉住，不在这条断言里换新文案。
  // D265/D266：MCP 与 Skills 都已交付（/settings/mcp、/settings/skills 真入口），
  // 二期哨兵清零——入口与断言同批翻，别让已交付项继续挂「未开放」。
  // 2026-12-03 平台治理页收进「项目设置 → 平台管理」二级导航：这两枚叶子 hidden，
  // 侧栏不渲染（12-03 后 e2e 从未绿过，这里补上「直访真入口」的钉）。
  // 两路由同构（settings.tsx:162），都渲染 page-settings；页头标题区分（PageHead 只登记
  // 面包屑 meta，不画标题块——正文首行就是工具面板本体，「入口是真路由」由 testid 钉住）。
  await page.goto("#/settings/mcp");
  await expect(page.getByTestId("page-settings")).toBeVisible();
  await expect(page.getByTestId("shell-tabs").locator('[role="tab"][aria-selected="true"]')).toHaveText("MCP 服务");
  await expect(page.getByTestId("mcp-filter")).toBeVisible();
  await page.goto("#/settings/skills");
  await expect(page.getByTestId("page-settings")).toBeVisible();
  await expect(page.getByTestId("shell-tabs").locator('[role="tab"][aria-selected="true"]')).toHaveText("Skills");
  await expect(page.getByTestId("skill-filter")).toBeVisible();
  // D193：功能用例已解禁，灰项断言随入口同批摘除（真页面存在性由 test 1 钉住）。
  // T9 起设备管理 / ADB 用例都已解禁（真路由 /adb/devices、/adb/cases），
  // note 与 Tooltip 一起删了，这里不再断言。
  // 1F T6 兑现：工作台「让 Pilot 生成」哨兵翻真——不再 disabled。
  // 2026-12-04 改版：它不再跳 /bench（那个路由已删），而是就地唤起全局悬浮窗，
  // 人留在工作台。当年钉它是防「1A 起开放」式假承诺（ledger R69）；入口与断言同批翻。
  // 该钮只在工作台页头渲染（workbench.tsx:702）——上面停在 #/settings/skills，
  // 先回到工作台再取它（真入口语义：想用先回工作台）。
  await navLeaf(page, "nav-home");
  await expect(page.getByTestId("workbench")).toBeVisible();
  const pilot = page.getByTestId("wb-pilot-generate");
  await expect(pilot).toBeEnabled();
  await pilot.click();
  await expect(page.getByTestId("pilot-window")).toBeVisible();
  await expect(page.getByTestId("bench")).toBeVisible();
  await expect(page).toHaveURL(/#\/$/); // 不跳页：还站在工作台
});

