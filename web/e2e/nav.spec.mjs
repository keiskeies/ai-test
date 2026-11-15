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

  // 禁用项：点了不跳（诚实原则——UI 测试 1C 开放 / ADB 测试 1D 开放）
  const before = page.url();
  await page.getByTestId("nav-ui-elements").click();
  await page.getByTestId("nav-adb-devices").click();
  expect(page.url()).toBe(before);
});
