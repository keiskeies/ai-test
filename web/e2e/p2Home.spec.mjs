// P2 批次 e2e 条一：首页三块 + 报表打印（D616 / D618 / D610 + 分享页不白屏）
//
// 为什么这四步值得过 e2e（判据见 docs/2026-12-18-e2e-combo-plan.md §3.1）：
// 1. D616 那个 bug 的形状是「段缺失时整页崩」——vitest 里夹具是手写的，永远缺不到点上，
//    只有真后端返回的 HomeScheduleBlock 才是真相。
// 2. D618 的 RECENT_LIMIT 与 updated_at 排序是真后端行为，单测用假数据验不出来。
// 3. D610 打印走 Blob 下载，jsdom 里根本没有下载链路。
// 4. 分享页白屏（ff53d89，lazy 没包 Suspense）契约门只能验源码形状，
//    验不出「点进去真的画出来了」。
//
// 同步跑：四步共用同一次登录与同一个项目，在同一个 page 里顺序跑，不并行。
import { test, expect } from "@playwright/test";
import { seedProject, asUser } from "./helpers.mjs";

// D1290：本条只读写自己 seedProject 建的项目（项目名带时间戳），不读全局计数、不碰全局配置。
// 按 playwright.config.ts workers 的判据（读写行全在自己项目内 + 无全局计数）挂 parallel；
// workers 默认仍 1，只有显式 -j N 才并发（-j1 / -j3 各实跑过）。
test.describe.configure({ mode: "parallel" });

test("接口首页定时任务段随建随变，性能首页两块最近列表在，报表打印件不谎称 PDF", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { token, projectId } = await seedProject(page, "p2-home");

  // —— 第 1 步：D616。空项目下定时任务段要画「已启用 0 / 共 0」，而不是整页崩。
  await page.goto("/#/api-home");
  await expect(page.getByTestId("apihome-body")).toBeVisible();
  const schedCard = page.getByTestId("apihome-schedules");
  await expect(schedCard).toBeVisible();
  await expect(schedCard).toContainText("已启用 0 / 共 0");
  // 兜底句是 D616 的回归锚：它一出现就说明 schedules 段没接上（整页崩的那个形状）。
  await expect(page.getByTestId("apihome-schedules-missing")).toHaveCount(0);

  // 建一个定时任务再回来看数变不变。subject_type 用 perf_case：
  // api_test/home_services.py:70 的 _SCENARIO_SUBJECTS 只认这一族，填 ui_case 会被 422 挡回来。
  const created = await asUser(token, "post", "schedule-tasks", {
    data: { project_id: projectId, name: "e2e-定时任务", subject_type: "perf_case",
            subject_id: "e2e-perf-placeholder", cron: "0 3 * * *", enabled: 1 },
  });
  expect(created.status, "建定时任务应当 201，实际 " + created.status + " " + JSON.stringify(created.body)).toBe(201);

  await page.reload();
  await expect(page.getByTestId("apihome-body")).toBeVisible();
  await expect(page.getByTestId("apihome-schedules")).toContainText("已启用 1 / 共 1");
  await expect(page.getByTestId("apihome-schedules-missing")).toHaveCount(0);

  // 收尾删掉（本仓破坏性动作一律 POST /delete，没有 DELETE 方法）。
  // TaskOut 的字段名就叫 id（schemas.py:72），没有 task_id 兜底——写死一个比留个永远走不到的分支诚实。
  const taskId = created.body.id;
  expect(taskId, "建成功的定时任务必须带回 id，否则清不掉").toBeTruthy();
  const del = await asUser(token, "post", "schedule-tasks/" + taskId + "/delete",
    { data: { project_id: projectId, task_id: taskId } });
  expect(del.ok, "删定时任务应当 2xx，实际 " + del.status).toBeTruthy();

  // —— 第 2 步：D618。两块最近列表要在，且各带一条说明数据口径的口径句。
  // 为什么值得过 e2e：RECENT_LIMIT=5（performance/home_services.py:50）与 updated_at
  // 排序是真后端行为；单测喂假数据验不出「限长」与「排序」这两件事。
  await page.goto("/#/performance");
  await expect(page.getByTestId("perf-home-body")).toBeVisible();
  await expect(page.getByTestId("perf-home-recent-cases")).toBeVisible();
  await expect(page.getByTestId("perf-home-recent-runs")).toBeVisible();
  // 新项目里这两块必然取到但为空 ⇒ 走「说怎么创建」那一支（performanceHome.tsx:207-214/258-264）。
  // 这里断言的不是文案本身，而是产品纪律：**取到但为空时不许画一张空列表 + 表头**
  // （那会让人以为还没加载完），也不许走降级支。三条分支互斥，谁亮谁灭必须钉住。
  await expect(page.getByTestId("perf-home-recent-cases-empty")).toBeVisible();
  await expect(page.getByTestId("perf-home-recent-cases-list")).toHaveCount(0);
  await expect(page.getByTestId("perf-home-recent-cases-degrade")).toHaveCount(0);
  await expect(page.getByTestId("perf-home-recent-runs-empty")).toBeVisible();
  await expect(page.getByTestId("perf-home-recent-runs-list")).toHaveCount(0);

  // —— 第 3 步：D610。建报表定义 → 点 ⋮「导出 PDF / 图片」→ 断言提示不谎称已出 PDF。
  // 打印件走 downloadBlob（<a download>，components/ImportWizard.tsx:39），
  // jsdom 里没有这条下载链路；真浏览器的 message 文案才是这句诚实口径的证据。
  const rd = await asUser(token, "post", "analysis/report-definitions", {
    data: { project_id: projectId, name: "e2e-报表", dataset: "cases",
            dimensions: [{ field: "module" }], measures: ["case_count"],
            filters: [], chart_type: "bar" },
  });
  expect(rd.status, "建报表定义应当 2xx，实际 " + rd.status + " " + JSON.stringify(rd.body)).toBeTruthy();
  const defId = rd.body.id ?? rd.body.definition_id;
  expect(defId, "建成功的报表定义必须带回 id，否则清不掉").toBeTruthy();

  await page.goto("/#/analysis");
  // 走**行内 ⋮ 菜单**那颗（analysis.tsx:461-466），不用 role+name：
  // 1. 菜单项自带稳定 testid `an-defs-print-<id>`，不必依赖「先选中某条定义打开弹窗」这个前置；
  // 2. 菜单项文字被 <Tooltip> 包着，getByRole 的 name 匹配会跟着 Tooltip 文案漂。
  // 先等定义表画出来（不是骨架屏）：API 建的定义要靠这次 goto 后的取数才上表。
  await expect(page.getByTestId("an-defs-table")).toBeVisible({ timeout: 15000 });
  // ⋯ 菜单项是 antd Dropdown 懒渲染的，打开前不在 DOM 里 ⇒ 先开菜单再断言。
  await page.getByTestId("an-defs-ops-" + defId + "-more").click();
  await expect(page.getByTestId("an-defs-print-" + defId)).toBeVisible({ timeout: 10000 });
  // RowActions 的 ⋯ 钮 testid 是 `${testId}-more`（ui/RowActions.tsx:65），
  // 菜单项的 testid 直接挂在 <span> 上（同文件 :46）——两颗都能稳定取到。
  await page.getByTestId("an-defs-print-" + defId).click();
  // 这句文案是产品口径、冻结的：明说「已生成 HTML」，不谎称已导出 PDF。
  await expect(page.getByText("已生成 HTML，用浏览器打印（Ctrl+P）另存为 PDF；要图片请截屏"))
    .toBeVisible({ timeout: 15000 });

  // 收尾删掉报表定义（同 schedule：破坏性动作走 POST /delete）。
  const delRd = await asUser(token, "post",
    "analysis/report-definitions/" + defId + "/delete",
    { data: { project_id: projectId, definition_id: defId } });
  expect(delRd.ok, "删报表定义应当 2xx，实际 " + delRd.status).toBeTruthy();

  // —— 第 4 步：分享页不白屏（ff53d89 的回归锚）。
  // 那个 bug 是 lazy 组件没被 <Suspense> 接住 ⇒ 整页白。契约门只能读源码形状，
  // 「点进去真的画出来了」只有真浏览器能验。
  await page.goto("/#/share-manage");
  // 新项目没有分享链接 ⇒ 走空态那一支（shareManage.tsx:156-160），Segmented 不画。
  // 这里只断言「整页画出来了」：page-share-manage 在 Suspense 之外，
  // 白屏（ff53d89 那个 bug）时它压根不出现 —— 这一条就是那个 bug 的回归锚。
  await expect(page.getByTestId("page-share-manage")).toBeVisible({ timeout: 15000 });
  // 四态互斥（shareManage.tsx:139-161）：未开启 / 无权限 / 取数失败 / 空态，
  // 外加 links===null 时的 loading 卡。这里**不断言是哪一态**，只断言
  // 「落进了某一态、且没有永久停在 loading」——本页的回归目标是白屏（整页什么都不画），
  // 不是分享功能本身；把它绑到具体某态会连带把「分享开关」这种项目配置也钉进 e2e。
  const settled = page.locator(
    '[data-testid="share-manage-disabled"], [data-testid="share-manage-noperm"], ' +
    '[data-testid="share-manage-error"], [data-testid="share-manage-empty"], ' +
    '[data-testid="share-scope"]',
  );
  await expect(settled.first()).toBeVisible({ timeout: 20000 });
});
