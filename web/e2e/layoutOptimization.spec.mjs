// W0/W4 布局回归：窄屏主从页降级为抽屉、宽屏保持 288px 左树；
// 密度偏好跨刷新保留。这里只验布局事实，不碰业务数据。
import { test, expect } from "@playwright/test";
import { seedProject } from "./helpers.mjs";

test("≤1200 主从页左树收抽屉，列表不被固定 288px 挤窄", async ({ page }) => {
  await seedProject(page, "t布局窄屏");
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto("/#/api");
  await expect(page.getByTestId("page-api")).toBeVisible();
  await expect(page.getByTestId("api-tree-drawer-open")).toBeVisible();
  await expect(page.getByTestId("module-tree")).toHaveCount(0);
  await page.getByTestId("api-tree-drawer-open").click();
  await expect(page.getByTestId("module-tree")).toBeVisible();
  await page.keyboard.press("Escape");
  const widths = await page.evaluate(() => ({
    body: document.documentElement.clientWidth,
    card: (document.querySelector(".tp-tablecard")?.getBoundingClientRect().width ?? 0),
  }));
  expect(widths.card).toBeGreaterThan(widths.body - 400);
});

test("1440 左树内联；列表恒为紧凑档（没有密度开关）", async ({ page }) => {
  await seedProject(page, "t布局宽屏");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/#/api");
  await expect(page.getByTestId("page-api")).toBeVisible();
  await expect(page.getByTestId("module-tree")).toBeVisible();
  await expect(page.getByTestId("api-tree-drawer-open")).toHaveCount(0);
  // 密度是版式决定，不是用户偏好：界面上不该出现切换器，表恒 middle
  //（2026-12-03 产品化改版：默认 small→middle，AdminTable.tsx:188-192，单行 40）
  await expect(page.getByTestId("table-density")).toHaveCount(0);
  await expect(page.locator(".ant-table").first()).toHaveClass(/ant-table-middle/);
  await page.reload();
  await expect(page.getByTestId("page-api")).toBeVisible();
  await expect(page.locator(".ant-table").first()).toHaveClass(/ant-table-middle/);
});

// ── 2026-12-02「不像商业软件」三件（业主点名的具体症状）──────────────────────────
// ① 筛选条 3 行吃 100px；② 空态占满整屏；③ 主按钮是最饱和的亮绿。
// 三条都是"看起来"的问题，所以断言也用真实的盒子与计算样式，不用源码文本。

test("1440 工具栏恒一行：筛选件收进「高级搜索」浮层，打开不挤压表格", async ({ page }) => {
  await seedProject(page, "t布局筛选");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/#/api");
  await expect(page.getByTestId("page-api")).toBeVisible();

  const bar = page.getByTestId("list-toolbar");
  const table = page.locator(".tp-tablecard").first();
  const collapsed = (await bar.boundingBox()).height;
  const tableBefore = (await table.boundingBox()).height;
  // 一行 = 30 控件 + 上下留白，56 是"两行"的下限（原先 3 行实测 100+）
  expect(collapsed).toBeLessThan(56);
  // 主搜索位（lead，ListToolbar.tsx:246 注释）恒在工具栏最前、不进折叠弹层：
  // 收进「高级搜索」的是条件/预设件，不是搜索框本身。因此搜索恒可见，没有隐藏态。
  await expect(page.getByTestId("api-search")).toBeVisible();

  await page.getByTestId("lt-search").click();
  await expect(page.getByTestId("api-search")).toBeVisible();
  // 浮层（2026-12-05 二次裁定）：打开面板后工具栏与表格高度都不许变——
  // 就地展开会在条件多时把表格挤没，这条就是那个回归的哨兵。
  const expanded = (await bar.boundingBox()).height;
  expect(expanded).toBeLessThan(collapsed + 2);
  const tableAfter = (await table.boundingBox()).height;
  expect(Math.abs(tableAfter - tableBefore)).toBeLessThan(2);
  await expect(page.getByTestId("lt-panel")).toBeVisible();
});

test("空表空态是一段 240px 的轻量提示，不再撑满整屏", async ({ page }) => {
  await seedProject(page, "t布局空态");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/#/api");
  await expect(page.getByTestId("page-api")).toBeVisible();
  const cell = page.locator(".ant-table-placeholder > td").first();
  await expect(cell).toBeVisible();
  const h = (await cell.boundingBox()).height;
  // 240 是本次定的高度；允许 200–300 的抖动（字号/缩放），但绝不允许再是"半屏"
  expect(h).toBeGreaterThan(200);
  expect(h).toBeLessThan(300);
});

test("主按钮是中性深墨（品牌绿只留在链接与选中态）", async ({ page }) => {
  await seedProject(page, "t布局按钮");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/#/api");
  const btn = page.getByTestId("api-new");
  await expect(btn).toBeVisible();
  const rgb = await btn.evaluate((el) => {
    const m = getComputedStyle(el).backgroundColor.match(/\d+/g);
    return m ? m.slice(0, 3).map(Number) : [];
  });
  // 中性深墨 #1D7257（antdTheme.ts:333-339 组件级 colorPrimary = t.action.primaryBg）：
  // G 通道 114 在 100–130 之间（不是亮绿 #2BA47D 的 164，也不是黑），且 G > R（留绿相）。
  expect(rgb.length).toBe(3);
  expect(rgb[0]).toBeGreaterThan(10); // 非纯黑
  for (const c of rgb) expect(c).toBeLessThan(160);
  expect(rgb[1]).toBeGreaterThan(rgb[0]); // G > R：仍是绿相，不是灰黑
});
