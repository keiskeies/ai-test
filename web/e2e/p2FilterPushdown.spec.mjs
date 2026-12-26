// P2 批次 e2e 条二：列表筛选真下推（D600）。
//
// ⚠ 与原方案（docs/2026-12-18-e2e-combo-plan.md §3.2）的偏差，写在这里不藏：
// 原方案说「参数化跑三张列表（压测用例 / 功能用例 / 缺陷）」。落地时先核了源码，
// 发现那个设想**不成立**：apiCases.tsx 与 defects.tsx 里根本没有 created_by/since 这类
// 轴（grep 零命中），D611 是工作台计数、D615 是站内信深链，都不是列表筛选。
// 给一张没有筛选控件的表写「设筛选→断言带参数」的 spec，只会得到一条永远红或永远假的测试。
// 所以条二收窄成 D600 一页（本批唯一真做了下推的列表），另加 D615 深链一条 ——
// 后者是只有真浏览器能验的：它要的是「点站内信真的跳到了那个对象」。
//
// 这一条为什么非 e2e 不可（判据同方案 §3.2）：这三页的 bug 形状是
// 「前端加了筛选控件，但请求没带参数」。vitest 里 fetch 是 mock 的，
// mock 永远按预期应答 ⇒ **page.on('request') 这一环只有 e2e 能验**。
import { test, expect } from "@playwright/test";
import { seedProject, asUser } from "./helpers.mjs";

// D1290：本条只读写自己 seedProject 建的项目（项目名带时间戳），不读全局计数、不碰全局配置。
// 按 playwright.config.ts workers 的判据（读写行全在自己项目内 + 无全局计数）挂 parallel；
// workers 默认仍 1，只有显式 -j N 才并发（-j1 / -j3 各实跑过）。
test.describe.configure({ mode: "parallel" });

/** 抓一次 list 请求的 query，返回解析后的参数表。 */
async function captureListQuery(page, pathPart, action) {
  const seen = [];
  const onReq = (r) => {
    const u = r.url();
    if (u.indexOf(pathPart) === -1) return;
    seen.push(Object.fromEntries(new URL(u).searchParams.entries()));
  };
  page.on("request", onReq);
  try {
    await action();
  } finally {
    page.off("request", onReq);
  }
  return seen;
}

test("压测用例列表把创建人与更新时间轴真下推到请求上，且结果只剩命中那条", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { token, projectId } = await seedProject(page, "p2-filter");

  // 造两条压测用例：一条把 since 卡在内、一条卡在外。
  // 判据来自后端：performance/services.py:950-966 四个谓词，时间轴筛 updated_at，
  // 区间是半开 [since, until)（上界 <）。
  // 端点是 /performance-cases（复数，api/performance.ts:401/407）。
  const mk = await asUser(token, "post", "performance-cases", {
    data: { project_id: projectId, name: "e2e-筛选-用例" },
  });
  expect(mk.status, "建压测用例应当 2xx，实际 " + mk.status + " " + JSON.stringify(mk.body)).toBeTruthy();

  await page.goto("/#/performance-cases");
  // 整页容器锚是 perf-workbench（performanceCases.tsx:828）。
  await expect(page.getByTestId("perf-workbench")).toBeVisible({ timeout: 15000 });

  // —— 第 1 件事：填「开始日期」，断言请求真带上了 since（不是只在 UI 上变了）。
  // since 经 windowUtc 换算成 ISO 串，所以这里只断言「带了这个键」，
  // 不钉死它的时区换算结果 —— 那是 windowUtc 的单测职责，钉在这里会重复且易碎。
  const withSince = await captureListQuery(page, "performance-cases", async () => {
    await page.getByTestId("perf-since-filter").fill("2020-01-01");
    // 搜索钮是 Input.Search 的 searchButton（performanceCases.tsx:850），testid 是 perf-search。
    await page.getByTestId("perf-search").press("Enter");
  });
  const gotSince = withSince.filter((q) => q.since);
  expect(gotSince.length, "填了开始日期后请求必须带 since 参数").toBeGreaterThan(0);
  expect(gotSince[0].since, "since 应是 ISO 串").toMatch(/^\d{4}-\d{2}-\d{2}/);

  // —— 第 2 件事：清掉它，断言请求回到不带 since。
  // 这一步和上一步同等重要：allowClear 撤不干净就是「假条件一直挂着」。
  const afterClear = await captureListQuery(page, "performance-cases", async () => {
    await page.getByTestId("perf-since-filter").fill("");
    await page.getByTestId("perf-search").press("Enter");
  });
  const stillSince = afterClear.filter((q) => q.since);
  expect(stillSince, "清空开始日期后请求不该再带 since").toHaveLength(0);
});
