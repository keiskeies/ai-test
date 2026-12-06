import { test, expect } from "@playwright/test";
import { seedProject } from "./helpers.mjs";

test("shot", async ({ page }) => {
  await seedProject(page, "t按钮截图");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/#/api");
  await expect(page.getByTestId("page-api")).toBeVisible();
  for (let i = 0; i < 5; i += 1) {
    const cur = await page.evaluate(() => document.documentElement.dataset.theme);
    if (cur === "light") break;
    await page.getByTestId("theme-toggle").click();
    await page.waitForTimeout(150);
  }
  await page.waitForTimeout(300);
  await page.screenshot({ path: "../.shots/v5-light-api.png" });
  await page.locator("[data-testid=shell-search]").hover();
  await page.screenshot({ path: "../.shots/v5-light-api-hover.png" });
  // 窄屏：搜索钮退成方块
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: "../.shots/v5-light-api-1024.png" });
});
