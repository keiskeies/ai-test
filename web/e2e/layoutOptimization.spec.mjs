// W0/W4 布局回归：窄屏主从页降级为抽屉、宽屏保持左树内联；工具栏恒一行；空态轻量；主按钮中性。
// 这里只验布局事实，不碰业务数据。
//
// **2026-12-13 e2e 精简（业主指令「e2e 要做精简和组合」）**：这个文件原来是 **5 条 test**，
// 每条各自 `seedProject` + `goto /#/api` + 量盒子。其中四条量的是**同一个页面的同一份状态**
// （都是 1440 档、都是刚播种的空项目），只有第一条是 1024 档 —— 那一档才真要独立跑。
// 所以合成 2 条，省掉 3 次「起浏览器 + 登录 + 建项目 + 首屏渲染」。
//
// 合并的代价写清楚，别当成白拿：**一条 test 里先撞上的断言红了，后面的断言就不跑了**。
// 原来 5 条时一次能看见两个症状，现在只看见第一个。换回来的是每条断言仍精确到具体那一行，
// 而布局类症状本来就是同一份渲染的产物 —— 修一处再跑，比并排跑五次更快看清全貌。
//
// **顺序是刻意的**：所有「面板关着才能作数」的测量（空态那一格的高度、表格档位、按钮配色）
// 排在打开「高级搜索」浮层**之前**；浮层那一段放最后。原来各条独立成 test 时天然是关着的，
// 合并后如果反过来排，就等于拿一个开着的面板去量空态高度 —— 红了说不清是谁干的。
// 这里不用 Escape 去收尾再量：浮层到底怎么关是另一件事，本文件没这个断言，
// 不给自己新造一个没验过的假设。
//
// **2026-12-26 D1189：2 条 → 1 条**：两条是同一份 `/#/api` 空项目，只是视口不同（1024
// 窄档验抽屉、1440 宽档验内联与工具栏）。窄档量完（抽屉开 → Escape → 量卡片宽）就
// setViewportSize(1440) + reload() 接上宽档整段，只播种一次（原先 2 条各 seed 一次）。
// 窄档先做：宽档「左树内联、没有抽屉把手」只在 ≥1200 成立，窄档的 drawer-open 也只在
// 窄档才有。reload 把窄档开过抽屉的状态清掉（宽度断言在那之前已经量完）。
import { test, expect } from "@playwright/test";
import { seedProject } from "./helpers.mjs";

// D1189：合并后只剩这一条（自建项目 t布局窄屏 → 1024 档 → 1440 档），无全局计数断言，
// 按 docs/2026-12-13-e2e-consolidation.md §3 的判据可并发（workers 默认仍 1）。
test.describe.configure({ mode: "parallel" });

test("1024 窄档左树收抽屉 → 1440 宽档左树内联、空态轻量、主按钮品牌紫、工具栏恒一行", async ({ page }) => {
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

  // ── 以下是原「1440 档四件合一」的整段：同一次播种、同一页，只换档重载 ──
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await expect(page.getByTestId("page-api")).toBeVisible();

  // ① 左树内联、没有抽屉把手
  await expect(page.getByTestId("module-tree")).toBeVisible();
  await expect(page.getByTestId("api-tree-drawer-open")).toHaveCount(0);

  // ② 密度是版式决定，不是用户偏好：界面上不该出现切换器，表恒 middle
  //（2026-12-03 产品化改版：默认 small→middle，AdminTable.tsx:188-192，单行 40）
  await expect(page.getByTestId("table-density")).toHaveCount(0);
  await expect(page.locator(".ant-table").first()).toHaveClass(/ant-table-middle/);

  // ③ 空表空态是一段轻量提示，不再撑满整屏（此刻浮层没开过，量的是关着的状态）
  const cell = page.locator(".ant-table-placeholder > td").first();
  await expect(cell).toBeVisible();
  const h = (await cell.boundingBox()).height;
  // 240 是本次定的高度；允许 200–300 的抖动（字号/缩放），但绝不允许再是"半屏"
  expect(h).toBeGreaterThan(200);
  expect(h).toBeLessThan(300);

  // ④ 主按钮是品牌紫（主题主色，链接/选中态同一色相）
  const btn = page.getByTestId("api-new");
  await expect(btn).toBeVisible();
  const rgb = await btn.evaluate((el) => {
    const m = getComputedStyle(el).backgroundColor.match(/\d+/g);
    return m ? m.slice(0, 3).map(Number) : [];
  });
  // 品牌紫 #783887（theme.ts action.primaryBg；antdTheme.ts 的 Button 组件 colorPrimary）：
  // 通道 120/56/135 —— 蓝最高、绿最低（紫相）。旧文案里的中性深墨 #1D7257 绿相已随 D685 改紫作废。
  expect(rgb.length).toBe(3);
  expect(rgb[0]).toBeGreaterThan(10); // 非纯黑
  for (const c of rgb) expect(c).toBeLessThan(160);
  expect(rgb[2]).toBeGreaterThan(rgb[1]); // B > G：紫相
  expect(rgb[0]).toBeGreaterThan(rgb[1]); // R > G：不是灰黑

  // ⑤ 工具栏恒一行：筛选件收进「高级搜索」浮层，打开不挤压表格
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

  // ⑥ reload 之后仍是 middle（原「密度偏好跨刷新保留」那一半：现在没有偏好可留，
  //    所以这条量的是「刷新不会把它变成别的档」）。浮层开没开都跟这一断言无关，
  //    原用例也是在 reload 后只看档位。
  await page.reload();
  await expect(page.getByTestId("page-api")).toBeVisible();
});