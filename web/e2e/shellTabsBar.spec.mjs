// 模块页签条（业主裁定 2026-12-10）的真浏览器量测。
//
// 为什么单开一个 spec 而不是只靠 vitest：这条栏是**版式**——固定段一屏要画 5~7 个标签，
// 挤不挤、有没有把内容区顶出横向滚动、两段界线在不在，jsdom 里没有排版引擎，
// 全是绿的也证不了什么（AGENTS.md §6）。所以这里量真实盒子。
//
// 口径：
//  - 栏住在**顶栏**（业主「顶部不要面包屑，换成 tab」），模块名由侧栏高亮说，条上没有模块名 chip。
//  - 固定段 = 当前模块的可见二级页（navMenu.moduleLeavesFor）。期望名册写在下面：
//    侧栏只画一级模块，叶子没有第二个渲染面可当 oracle，写死名册就是唯一诚实的对照
//    （菜单加项时这里会红，逼一次确认——同 navMenu.test.ts 的计数门）。
//  - 横向溢出 = 整页 scrollWidth 不得大于 clientWidth（栏自己内部滚动是设计内兜底，
//    把内容区顶出横向滚动条才是事故）。
import { test, expect } from "@playwright/test";
import { asUser, seedProject } from "./helpers.mjs";

/** 模块 → 它在页签条固定段上应画的二级页（顺序敏感：栏的顺序读的就是菜单顺序）。 */
const EXPECTED = {
  测试跟踪: ["功能用例", "公共用例库", "缺陷管理", "用例评审", "测试管理首页"],
  任务中心: ["任务中心", "运行记录", "测试计划", "报告中心", "分析", "定时任务"],
};

const barTabs = (page) => page.getByTestId("shell-tabs").locator('[role="tab"]');
const barTitles = (page) => barTabs(page).evaluateAll((ns) => ns.map((n) => n.textContent.trim()));

test("固定段就是当前模块那份二级页，且一条栏不把内容区顶出横向滚动", async ({ page }) => {
  await seedProject(page, "t页签栏");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/#/defects");
  await expect(page.getByTestId("page-defects")).toBeVisible();

  const expected = EXPECTED["测试跟踪"];

  const bar = page.getByTestId("shell-tabs");
  await expect(bar).toBeVisible();
  // 栏在顶栏里、项目选择器右边（不是页框里的一条独立横条）。
  await expect(page.locator(".ant-pro-global-header").getByTestId("shell-tabs")).toBeVisible();
  await expect(page.locator(".ant-pro-global-header").getByTestId("project-switcher")).toBeVisible();
  // 顺序敏感：栏的顺序读的就是菜单顺序，两处顺序不一致同样是"两套真相"的症状。
  expect(await barTitles(page)).toEqual(expected);

  // 固定段一个关闭按钮都不该有（二级页不是"打开的东西"）
  await expect(bar.locator('[data-testid^="shell-tab-close-"]')).toHaveCount(0);
  // 选中项恰好一个，且是当前地址那一项
  await expect(bar.locator('[role="tab"][aria-selected="true"]')).toHaveCount(1);
  await expect(bar.locator('[role="tab"][aria-selected="true"]')).toHaveText("缺陷管理");

  // 版式主断言：整页无横向溢出 + 顶栏让开了侧栏（logo 在侧栏顶部，顶栏从侧栏右缘起）
  const m = await page.evaluate(() => {
    const inner = document.querySelector('[data-testid="shell-tabs"] > div');
    const header = document.querySelector(".ant-layout-header.ant-pro-layout-header");
    const sider = document.querySelector(".ant-pro-sider");
    return {
      docW: document.documentElement.clientWidth,
      docScrollW: document.documentElement.scrollWidth,
      headerX: header?.getBoundingClientRect().x ?? -1,
      siderW: sider?.getBoundingClientRect().width ?? -1,
      innerOverflow: inner ? inner.scrollWidth - inner.clientWidth : -1,
    };
  });
  expect(m.docScrollW, "整页横向溢出 = " + (m.docScrollW - m.docW) + "px").toBeLessThanOrEqual(m.docW);
  expect(m.headerX, "顶栏没让开侧栏，会盖住侧栏顶部的品牌区").toBe(m.siderW);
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
  expect(titles).toEqual(EXPECTED["测试跟踪"]);
  await expect(bar.locator('[data-testid^="shell-tab-close-"]')).toHaveCount(0);
});

test("项目开关关掉一项：页签条同帧少同一项", async ({ page }) => {
  const { token, projectId } = await seedProject(page, "t页签开关");
  const off = await asUser(token, "patch", "project-applications/testplan.enable", {
    data: { project_id: projectId, enabled: false },
  });
  expect(off.ok, JSON.stringify(off.body)).toBeTruthy();

  // 走 UI 导航而不是刷新：侧栏模块表与栏读的是同一份开关缓存，同帧都该变过来
  await page.goto("/#/task-center");
  const bar = page.getByTestId("shell-tabs");
  await expect(bar).toBeVisible();
  const titles = await barTitles(page);
  expect(titles).toEqual(EXPECTED["任务中心"].filter((t) => t !== "测试计划" && t !== "报告中心"));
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
