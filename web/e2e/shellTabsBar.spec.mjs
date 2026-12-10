// 模块页签条（业主裁定 2026-12-10「如果做 tab，就将二级菜单都放进来」）的真浏览器量测。
//
// 为什么单开一个 spec 而不是只靠 vitest：这条栏是**版式**——固定段一屏要画 5~7 个标签，
// 挤不挤、有没有把内容区顶出横向滚动、模块名与两段界线在不在，jsdom 里没有排版引擎，
// 全是绿的也证不了什么（AGENTS.md §6）。所以这里量真实盒子。
//
// 口径：
//  - 固定段 = 侧栏当前组可见叶子的**同一份**：期望值从侧栏 DOM 现读，不写死菜单名册。
//    写死就成了第二套真相——菜单加项时这条会跟着改，那就没在验"同一份"了。
//  - 横向溢出 = 整页 scrollWidth 不得大于 clientWidth（栏自己内部滚动是设计内兜底，
//    把内容区顶出横向滚动条才是事故）。
import { test, expect } from "@playwright/test";
import { asUser, seedProject } from "./helpers.mjs";

/** 侧栏里指定组当前可见的叶子名（DOM 顺序），作为固定段的期望 oracle。 */
async function sidebarLeaves(page, group) {
  const title = page.locator(".ant-menu-submenu-title", { hasText: group });
  await expect(title).toBeVisible();
  if ((await title.getAttribute("aria-expanded")) !== "true") await title.click();
  const open = page.locator(".ant-menu-submenu-open").filter({
    has: page.locator(".ant-menu-submenu-title", { hasText: group }),
  });
  await expect(open).toHaveCount(1);
  const names = [];
  for (const n of await open.locator("ul.ant-menu-sub > li.ant-menu-item").all()) {
    const t = (await n.textContent())?.trim();
    if (t) names.push(t);
  }
  return names;
}

const barTabs = (page) => page.getByTestId("shell-tabs").locator('[role="tab"]');
const barTitles = (page) => barTabs(page).evaluateAll((ns) => ns.map((n) => n.textContent.trim()));

test("固定段就是侧栏当前组那份菜单，且一条栏不把内容区顶出横向滚动", async ({ page }) => {
  await seedProject(page, "t页签栏");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/#/defects");
  await expect(page.getByTestId("page-defects")).toBeVisible();

  const expected = await sidebarLeaves(page, "测试跟踪");
  expect(expected.length, "侧栏这一组应有可见叶子").toBeGreaterThan(3);

  const bar = page.getByTestId("shell-tabs");
  await expect(bar).toBeVisible();
  await expect(bar.getByTestId("shell-tabs-module")).toHaveText("测试跟踪");
  // 顺序敏感：栏的顺序读的就是菜单顺序，两处顺序不一致同样是"两套真相"的症状。
  expect(await barTitles(page)).toEqual(expected);

  // 固定段一个关闭按钮都不该有（菜单项不是"打开的东西"）
  await expect(bar.locator('[data-testid^="shell-tab-close-"]')).toHaveCount(0);
  // 选中项恰好一个，且是当前地址那一项
  await expect(bar.locator('[role="tab"][aria-selected="true"]')).toHaveCount(1);
  await expect(bar.locator('[role="tab"][aria-selected="true"]')).toHaveText("缺陷管理");

  // 版式主断言：整页无横向溢出
  const m = await page.evaluate(() => {
    const inner = document.querySelector('[data-testid="shell-tabs"] > div');
    return {
      docW: document.documentElement.clientWidth,
      docScrollW: document.documentElement.scrollWidth,
      barW: document.querySelector('[data-testid="shell-tabs"]')?.getBoundingClientRect().width ?? 0,
      contentW: document.querySelector(".tp-content")?.getBoundingClientRect().width ?? 0,
      innerOverflow: inner ? inner.scrollWidth - inner.clientWidth : -1,
    };
  });
  expect(m.docScrollW, "整页横向溢出 = " + (m.docScrollW - m.docW) + "px").toBeLessThanOrEqual(m.docW);
  // 栏是壳层的边：靠 styles.css 的负 margin 铺满内容区，不该比内容区窄
  expect(m.barW).toBeGreaterThanOrEqual(m.contentW - 1);
  // 内部横向滚动是设计内兜底：允许 >0，但那时整页仍不许溢出（上面已断）
  expect(m.innerOverflow).toBeGreaterThanOrEqual(0);
});

test("详情页只加一条可关页签；关掉它回到所属列表页", async ({ page }) => {
  const { token, projectId } = await seedProject(page, "t页签详情");
  const created = await asUser(token, "post", "defects", {
    data: { project_id: projectId, title: "页签栏量测缺陷" },
  });
  expect(created.ok, JSON.stringify(created.body)).toBeTruthy();
  const id = created.body.id;

  await page.goto("/#/defects");
  await expect(page.getByTestId("page-defects")).toBeVisible();
  const fixed = await barTitles(page);

  await page.goto("/#/defects/" + id);
  const bar = page.getByTestId("shell-tabs");
  await expect(bar).toBeVisible();
  const titles = await barTitles(page);
  expect(titles.length, "详情只多一条历史项").toBe(fixed.length + 1);
  // 两段之间那道竖线在（固定段与历史段读起来不该是一排同类标签）
  await expect(bar.locator('span[aria-hidden="true"]')).toHaveCount(1);
  // 菜单落点没有第二个入口：栏里带关闭按钮的项只有详情这一条
  await expect(bar.locator('[data-testid^="shell-tab-close-"]')).toHaveCount(1);
  // 选中项恰好一个（固定段的「缺陷管理」不跟着详情一起亮）
  await expect(bar.locator('[role="tab"][aria-selected="true"]')).toHaveCount(1);

  await bar.locator('[data-testid^="shell-tab-close-"]').first().click();
  await expect(page).toHaveURL(/#\/defects$/);
  await page.waitForFunction(() => !location.hash.includes("/defects/"));
  expect(await barTitles(page)).toEqual(fixed);
});

test("菜单落点绝不进历史段：连续切三个列表页，栏里始终是同一组菜单", async ({ page }) => {
  await seedProject(page, "t页签落点");
  const bar = page.getByTestId("shell-tabs");
  // 必须带 /#：路由是 hash 路由，goto("/defects") 会让应用从根路径起、落回工作台，
  // 断的就不是测试跟踪那一组了（本文件其它用例都写 /#/）。
  for (const path of ["/#/defects", "/#/reviews", "/#/functional/cases"]) {
    await page.goto(path);
    await expect(bar).toBeVisible();
  }
  await expect(page).toHaveURL(/#\/functional\/cases$/);
  const titles = await barTitles(page);
  expect(new Set(titles).size, "同一模块名不该出现两次：" + titles.join("|")).toBe(titles.length);
  // 没累积出第二个模块的菜单，也没多出一条可关项
  expect(titles).toEqual(await sidebarLeaves(page, "测试跟踪"));
  await expect(bar.locator('[data-testid^="shell-tab-close-"]')).toHaveCount(0);
});

test("项目开关关掉一项：侧栏与页签条同帧少同一项", async ({ page }) => {
  const { token, projectId } = await seedProject(page, "t页签开关");
  const off = await asUser(token, "patch", "project-applications/testplan.enable", {
    data: { project_id: projectId, enabled: false },
  });
  expect(off.ok, JSON.stringify(off.body)).toBeTruthy();

  // 走 UI 导航而不是刷新：侧栏与栏读的是同一份开关缓存，同帧都该变过来
  await page.goto("/#/task-center");
  const bar = page.getByTestId("shell-tabs");
  await expect(bar).toBeVisible();
  const titles = await barTitles(page);
  expect(titles).toEqual(await sidebarLeaves(page, "任务中心"));
  expect(titles, "关掉测试计划后不该还画着它").not.toContain("测试计划");
  expect(titles).not.toContain("报告中心");

  // 反证：把开关打开回来，栏同帧多出那一项（少了能验、多了也要能验，否则只是碰巧对上）。
  // 用 reload 而不是走 UI：asUser 那次 PATCH 不是页面发的，等页面的响应会永远等不到。
  const on = await asUser(token, "patch", "project-applications/testplan.enable", {
    data: { project_id: projectId, enabled: true },
  });
  expect(on.ok, JSON.stringify(on.body)).toBeTruthy();
  await page.reload();
  await expect(bar).toBeVisible();
  expect(await barTitles(page)).toContain("测试计划");
});
