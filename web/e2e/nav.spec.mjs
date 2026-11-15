import { test, expect } from "@playwright/test";

const uniq = Date.now().toString(36);

test("1A 导航：路由切换 + 诚实禁用项 + 无项目空态", async ({ page }) => {
  await page.goto("/login");
  await page.getByTestId("login-account").fill("admin");
  await page.getByTestId("login-password").fill("E2e@Pass123");
  await page.getByTestId("login-submit").click();
  await expect(page.getByTestId("workbench")).toBeVisible();

  // 未选项目 → 接口管理给引导空态（不演假数据）
  await page.getByTestId("nav-api").click();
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
  await page.getByTestId("nav-api").click();
  await expect(page.getByTestId("no-project")).toHaveCount(0);

  // 其余开放路由
  await page.getByTestId("nav-datasets").click();
  await expect(page).toHaveURL(/#\/datasets/);
  await expect(page.getByTestId("page-datasets")).toBeVisible();
  await page.getByTestId("nav-runs").click();
  await expect(page).toHaveURL(/#\/runs/);
  await expect(page.getByTestId("page-runs")).toBeVisible();
  await page.getByTestId("nav-settings").click();
  await expect(page).toHaveURL(/#\/settings/);
  await expect(page.getByTestId("page-settings")).toBeVisible();

  // 1B 解锁：场景编排 / 报告中心（页面主体由 T17/T22 交付，占位页也钉同样的
  // testid + 标题，替换时断言不放宽；.tp-page-title 即 PageHead 渲染的标题）
  await page.getByTestId("nav-scene").click();
  await expect(page).toHaveURL(/#\/scene/);
  await expect(page.getByTestId("page-scene")).toBeVisible();
  await expect(page.locator(".tp-page-title")).toHaveText("场景编排");
  await page.getByTestId("nav-reports").click();
  await expect(page).toHaveURL(/#\/reports/);
  await expect(page.getByTestId("page-reports")).toBeVisible();
  await expect(page.locator(".tp-page-title")).toHaveText("报告中心");

  // 1C 解锁（T13）：元素库 / UI 用例导航解禁，页面主体由 T14/T17 填充，
  // 骨架页也钉同样的 testid + 标题，替换时断言不放宽（与 1B 占位页同一手法）
  await page.getByTestId("nav-ui-elements").click();
  await expect(page).toHaveURL(/#\/ui\/elements/);
  await expect(page.getByTestId("page-ui-elements")).toBeVisible();
  await expect(page.locator(".tp-page-title")).toHaveText("元素库");
  await page.getByTestId("nav-ui-cases").click();
  await expect(page).toHaveURL(/#\/ui\/cases/);
  await expect(page.getByTestId("page-ui-cases")).toBeVisible();
  await expect(page.locator(".tp-page-title")).toHaveText("UI 用例");

  // 禁用项：点了不跳（诚实原则——ADB 测试 1D 还关着；UI 测试 1C 已在 T13 解禁）
  const before = page.url();
  await page.getByTestId("nav-adb-devices").click();
  expect(page.url()).toBe(before);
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

  // Tooltip 要 hover 才渲染；禁用菜单项照样能触发（antd 只是 not-allowed 光标）
  const tip = page.locator(".ant-tooltip:not(.ant-tooltip-hidden)");
  const expectNote = async (testid, text) => {
    await page.getByTestId(testid).hover();
    await expect(tip.last()).toContainText(text);
  };
  await expectNote("nav-cron", "1E");      // 蓝图 1E：定时 + 通知渠道
  await expectNote("nav-notify", "1E");
  await expectNote("nav-plans", "三期");    // §11.1 目录树「测试计划[三期]」
  await expectNote("nav-mcp", "二期");      // MCP/Skills 确实在二期
  await expectNote("nav-adb-devices", "1D");
  // 假承诺那一处：按钮用的是原生 title 属性（不是 antd Tooltip，Playwright 看不见原生气泡），
  // 所以直接断属性值。不许再说「1A 起开放」。
  const pilot = page.getByRole("button", { name: "让 Pilot 生成" });
  await expect(pilot).toBeDisabled();
  await expect(pilot).toHaveAttribute("title", /1F/);
  await expect(pilot).not.toHaveAttribute("title", /1A 起开放/);
});

