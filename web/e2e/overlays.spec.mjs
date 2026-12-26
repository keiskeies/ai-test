import { test, expect } from "@playwright/test";
import { seedProject } from "./helpers.mjs";

// D1189：只读自己的项目 + 全局浮层不会改平台配置（改密码弹窗只打开后取消），无全局计数
// 断言，按 docs/2026-12-13-e2e-consolidation.md §3 判据可并发。
test.describe.configure({ mode: "parallel" });

async function expectPopupInViewport(page, popup) {
  await expect(popup).toBeVisible();
  const box = await popup.boundingBox();
  expect(box).not.toBeNull();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize().width + 1);
  expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize().height + 1);
  const receivesPointer = await popup.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return hit === el || el.contains(hit);
  });
  expect(receivesPointer).toBe(true);
}

async function documentWidths(page) {
  return page.evaluate(() => ({
    client: document.documentElement.clientWidth,
    scroll: document.documentElement.scrollWidth,
  }));
}

test("顶栏与全局浮层点击后立即可见，且不撑出页面滚动条", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await seedProject(page, "header-overlay");
  await page.goto("/");
  await expect(page.getByTestId("workbench")).toBeVisible();

  const before = await documentWidths(page);
  expect(before.scroll).toBeLessThanOrEqual(before.client);

  await page.getByTestId("project-switcher").locator(".ant-select-selector").click();
  const projectDropdown = page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden)").last();
  await expectPopupInViewport(page, projectDropdown);
  await expect(projectDropdown).toHaveCSS("opacity", "1");
  await expect(projectDropdown).toHaveCSS("animation-duration", "0s");
  await expect(projectDropdown).toHaveCSS("transition-duration", "0s");
  await page.keyboard.press("Escape");
  await expect(projectDropdown).toBeHidden();

  // 业主裁定（c6cc9f9）后 ThemeToggle 是纯双态钮、无 Tooltip；顶栏唯一带 Tooltip 的
  // 件是全局搜索钮（shell.tsx:299）——它的提示浮层也需要在视口内且不撑出滚动条。
  await page.getByTestId("shell-search").hover();
  const tooltip = page.locator(".ant-tooltip:not(.ant-tooltip-hidden)").last();
  await expectPopupInViewport(page, tooltip);
  await page.mouse.move(0, 200);
  await expect(tooltip).toBeHidden();

  await page.getByTestId("user-menu").last().click();
  const userDropdown = page.locator(".ant-dropdown:not(.ant-dropdown-hidden)").last();
  await expectPopupInViewport(page, userDropdown);
  await userDropdown.getByTestId("menu-change-password").click();
  const modal = page.getByRole("dialog", { name: "修改密码" });
  await expectPopupInViewport(page, modal);
  await modal.getByRole("button", { name: /取\s*消/ }).click();
  await expect(modal).toBeHidden();

  const after = await documentWidths(page);
  expect(after.scroll).toBeLessThanOrEqual(after.client);
  expect(after.scroll).toBe(before.scroll);
});