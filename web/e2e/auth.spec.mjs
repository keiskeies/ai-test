import { test, expect } from "@playwright/test";

const uniq = Date.now().toString(36);

// 第三轮 e2e 精简：把原来的「错误口令 → 错误提示」并进这条开头——同一条登录页、
// 同一个 admin 账号，只是口令先错一次再改对。省掉一次起浏览器 + goto /login。
test("登录 → 错误口令不给进 → 正确口令 → 项目列表 → 新建项目 → 切换 → 刷新仍保持", async ({ page }) => {
  await page.goto("/");
  await page.waitForURL("**/login");
  // 登录页可见锚：品牌 h1/h3 都在 aria-hidden/被 CSS 隐藏的区块里，只有「登录」h2 确定可见
  await expect(page.getByRole("heading", { name: "登录", level: 2 })).toBeVisible();

  // ① 错误口令：报错但留在登录页（原独立用例「错误口令 → 错误提示，不落工作台」）。
  await page.getByTestId("login-account").fill("admin");
  await page.getByTestId("login-password").fill("wrong-password");
  await page.getByTestId("login-submit").click();
  await expect(page.locator(".ant-message")).toContainText(/账号或密码|unauthorized/);
  await expect(page).toHaveURL(/login/);

  // ② 改对口令：同一条登录页接着走完原来的主流程。
  await page.getByTestId("login-account").fill("admin");
  await page.getByTestId("login-password").fill("E2e@Pass123");
  await page.getByTestId("login-submit").click();

  await expect(page).not.toHaveURL(/login/);
  await expect(page.getByTestId("workbench")).toBeVisible();

  const name = "e2e项目-" + uniq;
  await page.getByTestId("project-create").click();
  await page.getByTestId("project-name").fill(name);
  await page.getByTestId("project-name").press("Enter");
  await expect(page.getByTestId("project-list").getByText(name, { exact: true })).toBeVisible();

  const name2 = "e2e项目B-" + uniq;
  await page.getByTestId("project-create").click();
  await page.getByTestId("project-name").fill(name2);
  await page.getByTestId("project-name").press("Enter");
  await page.getByTestId("project-list").getByText(name, { exact: true }).click();

  await expect(page.getByTestId("project-switcher")).toContainText(name);

  await page.reload();
  await expect(page.getByTestId("project-switcher")).toContainText(name);

  await page.getByTestId("user-menu").click();
  await page.getByTestId("logout").click();
  await page.waitForURL("**/login");
});

