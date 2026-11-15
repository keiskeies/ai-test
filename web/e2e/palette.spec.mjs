// Ctrl+K 全局快捷查找（T22，§11.4.19/R51）：居中浮层三路搜（定义/用例/场景），
// ↑↓ 选择、Enter 直达（hash 路由断言）、Esc 关闭；后端 search_assets 是数据源，
// 前端不装假结果——没搜到就分节说「无匹配」。
import { expect, test } from "@playwright/test";
import { asUser, seedProject } from "./helpers.mjs";

async function seedAssets(token, projectId) {
  const defA = await asUser(token, "post", "api-definitions", { data: {
    project_id: projectId, name: "查询订单A", method: "GET", path: "/order/a",
    request: { method: "GET", url: "http://127.0.0.1:9999/order/a" },
  } });
  expect(defA.status).toBe(201);
  const defB = await asUser(token, "post", "api-definitions", { data: {
    project_id: projectId, name: "查询订单B", method: "GET", path: "/order/b",
    request: { method: "GET", url: "http://127.0.0.1:9999/order/b" },
  } });
  expect(defB.status).toBe(201);
  const c = await asUser(token, "post", "api-cases", { data: {
    project_id: projectId, definition_id: defA.body.id, name: "登录冒烟用例", priority: "P1",
  } });
  expect(c.status).toBe(201);
  const sc = await asUser(token, "post", "scenarios", { data: {
    project_id: projectId, name: "下单回归场景", priority: "P2",
    step_graph: { version: 1, nodes: [
      { key: "s1", kind: "sleep", name: "等待", config: { ms: 10 } },
    ] },
    variables: {}, fail_fast: true, project_public: true,
  } });
  expect(sc.status).toBe(201);
  return { defA: defA.body.id, defB: defB.body.id, caseId: c.body.id, scenarioId: sc.body.id };
}

async function openPalette(page) {
  await page.keyboard.press("Control+k");
  await expect(page.getByTestId("palette-overlay")).toBeVisible();
}

test("Ctrl+K：搜定义分组命中两条 → ↓ 移焦 → Enter 跳定义详情（hash 路由）", async ({ page }) => {
  test.setTimeout(120_000);
  const { token, projectId } = await seedProject(page, "t22pal");
  const ids = await seedAssets(token, projectId);
  await page.goto("http://127.0.0.1:5173/#/scene");
  await expect(page.getByTestId("page-scene")).toBeVisible();

  await openPalette(page);
  await page.getByTestId("palette-input").fill("订单");
  // 两组定义命中；用例/场景组各自说「无匹配」（空结果分节提示，不是整屏空白）
  const defItems = page.locator("[data-testid='palette-item'][data-kind='definition']");
  await expect(defItems).toHaveCount(2);
  await expect(page.locator("[data-testid='palette-group'][data-kind='case']"))
    .toContainText("无匹配");
  await expect(page.locator("[data-testid='palette-group'][data-kind='scenario']"))
    .toContainText("无匹配");
  // 默认首项即焦点（Enter 直接可走），↓ 移到第二项。
  // 不钉「第二项=查询订单B」：后端按 id（uuid）排序，创建顺序≠展示顺序——
  // 取第二项实际显示的名字去验 Enter 的落点，测的是「Enter 打开焦点项」而不是排序实现。
  await expect(defItems.first()).toHaveAttribute("data-active", "true");
  await page.getByTestId("palette-input").press("ArrowDown");
  await expect(defItems.nth(1)).toHaveAttribute("data-active", "true");
  const activeName = (await defItems.nth(1).innerText()).trim();
  expect(activeName.length).toBeGreaterThan(0);
  await page.getByTestId("palette-input").press("Enter");

  await expect(page).toHaveURL(/#\/api\?def=/);
  await expect(page.getByTestId("api-detail-drawer")).toBeVisible();
  await expect(page.getByTestId("palette-overlay")).toBeHidden();
  // 抽屉开的正是焦点那一条
  await expect(page.locator(".ant-drawer-title")).toContainText(activeName.slice(0, 5));
  void ids.defA;
});

test("Enter 用例跳所属定义详情并开用例页签；场景跳编辑器；Esc 关闭；搜索框点击同样打开", async ({ page }) => {
  test.setTimeout(120_000);
  const { token, projectId } = await seedProject(page, "t22pal2");
  const ids = await seedAssets(token, projectId);
  await page.goto("http://127.0.0.1:5173/#/reports");
  await expect(page.getByTestId("page-reports")).toBeVisible();

  // 用例：副行要带所属定义名（同名用例分不出是谁家的）
  await openPalette(page);
  await page.getByTestId("palette-input").fill("冒烟");
  const caseItem = page.locator("[data-testid='palette-item'][data-kind='case']");
  await expect(caseItem).toHaveCount(1);
  await expect(caseItem).toContainText("登录冒烟用例");
  await expect(caseItem).toContainText("查询订单A");
  await page.getByTestId("palette-input").press("Enter");
  await expect(page).toHaveURL(new RegExp("#/api\\?def=" + ids.defA));
  await expect(page.getByTestId("api-detail-drawer")).toBeVisible();
  await expect(page.getByTestId("case-panel")).toBeVisible();
  await expect(page.getByTestId("case-row")).toContainText("登录冒烟用例");

  // 场景：Enter → 场景编辑器路由
  await openPalette(page);
  await page.getByTestId("palette-input").fill("回归");
  const scItem = page.locator("[data-testid='palette-item'][data-kind='scenario']");
  await expect(scItem).toHaveCount(1);
  await page.getByTestId("palette-input").press("Enter");
  await expect(page).toHaveURL(new RegExp("#/scene/" + ids.scenarioId));
  await expect(page.getByTestId("page-scene-editor")).toBeVisible();

  // Esc 关闭；Esc 后页面恢复可操作
  await openPalette(page);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("palette-overlay")).toBeHidden();

  // 顶栏搜索框不再是 disabled 摆设：点击同样唤起浮层
  await page.getByTestId("shell-search").click();
  await expect(page.getByTestId("palette-overlay")).toBeVisible();
});

test("空结果：三路都无匹配说人话；搜索走真后端（关键词含 LIKE 通配符按字面）", async ({ page }) => {
  test.setTimeout(120_000);
  const { token, projectId } = await seedProject(page, "t22pal3");
  await seedAssets(token, projectId);
  await page.goto("http://127.0.0.1:5173/#/reports");
  await expect(page.getByTestId("page-reports")).toBeVisible();

  await openPalette(page);
  await page.getByTestId("palette-input").fill("不存在的东西");
  await expect(page.getByTestId("palette-empty")).toBeVisible();
  await expect(page.getByTestId("palette-empty")).toContainText("没有匹配");

  // 通配符字面化（后端 services.py 的口径）：搜「%」不能命中任何东西
  await page.getByTestId("palette-input").fill("%");
  await expect(page.getByTestId("palette-empty")).toBeVisible();
});

test("搜索失败 ≠ 没有匹配：搜索端点断供时报「暂时搜不到」，不伪装成空结果", async ({ page }) => {
  test.setTimeout(120_000);
  const { token, projectId } = await seedProject(page, "t22pal4");
  await seedAssets(token, projectId);
  await page.goto("http://127.0.0.1:5173/#/reports");
  await expect(page.getByTestId("page-reports")).toBeVisible();

  // 断供：库里明明有「订单」，但搜索服务没回应——旧实现把失败塞成空结果，
  // 业主会对着真实存在的资产看到「没有匹配」，这是撒谎，必须红给他看
  await page.route("**/search-assets**", (route) => route.abort());
  await openPalette(page);
  await page.getByTestId("palette-input").fill("订单");
  await expect(page.getByTestId("palette-error")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("palette-error")).toContainText("暂时搜不到");
  await expect(page.getByTestId("palette-empty")).toHaveCount(0); // 不许画空结果模板
  // 恢复供给：改一下关键词触发重搜，真结果回来
  await page.unroute("**/search-assets**");
  await page.getByTestId("palette-input").fill("订单 ");
  await page.getByTestId("palette-input").fill("订单");
  await expect(page.getByTestId("palette-error")).toHaveCount(0);
  await expect(page.locator("[data-testid='palette-item'][data-kind='definition']"))
    .toHaveCount(2);
});
