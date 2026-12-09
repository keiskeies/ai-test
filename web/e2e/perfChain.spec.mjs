// 性能域主链 e2e：建用例 → 真跑 → 首页计数 → 报告列表 → 报告详情 → 空态诚实性 → 404 → 项目首页。
//
// 来历：§L40 触达审计里 performance / performance-reports / performance-reports/:runId /
// projects/:id/home 四条路由此前 e2e 零触达（perfCopy.spec 只覆盖用例列表页的复制弹窗）。
// 和 planChain 立同两条自纪律：**UI 与 API 各写一半**（页面负责导航与操作，期望值只认
// asUser 回执或字面量，绝不从页面上读回来再断言页面）；**取数只认后端原值**。
//
// 为什么真跑得起来（不是碰运气）：perf 的执行腿是**同步 in-process** 的——
// POST /performance-cases/{id}/run 在本进程用 httpx 真并发打到 duration 截止才落库，
// perf_run 落库即终态、没有 queued 中间态（services.py:720-739），所以 e2e 的
// webServer 不需要 Celery。靶场是第二个 webServer（scripts/target_app.py，:9999，
// playwright.config.ts 起）。时长取 1s 下限：run 会把请求阻塞住 duration 秒，别拿 60s 自虐。
import { expect, test } from "@playwright/test";
import { asUser, seedProject } from "./helpers.mjs";
import { APP } from "./frontLane.mjs";

// 靶场健康端点：GET 必 200，断言 type=status_code expected=200 必过 ⇒ run 终态必是 passed。
// （passed 的判定是 total>0 且 failed+error=0，services.py:285-290；把口径押在断言上而不是
// 押在"靶场今天心情好"上，才是可复现的期望值。）
const PERF_URL = "http://127.0.0.1:9999/healthz";

const uniq = (tag) => "主链压测" + tag + "-" + Date.now().toString(36);

test.describe("性能域主链", () => {
  test("建用例(UI) → 真跑(API) → 首页/列表/详情三页数字对得上 → 404 说真话 → 项目首页", async ({ page }) => {
    test.setTimeout(180_000);
    const { token, projectId, project } = await seedProject(page, "perf主链");
    const projectName = project.name;

    // ── ① UI 建用例：表单走 UI，落库回执只认 API ─────────────────────────────
    // 为什么必须 UI 建一条：本域此前没有任何浏览器证据，"表单填得进去、存得下来"这件事
    // 本身就该钉；API 再 seed 一条是为了让**计数**有分母（UI 那条也在分母里，见下）。
    const caseA = uniq("甲");
    await page.goto(APP + "/#/performance-cases");
    await expect(page.getByTestId("perf-workbench")).toBeVisible();
    await page.getByTestId("perf-new").click();
    await expect(page.getByTestId("perf-tab-manual")).toBeVisible();
    await page.getByTestId("perf-form-name").fill(caseA);
    await page.getByTestId("perf-form-url").fill(PERF_URL);
    // 默认并发 10 / 时长 5s（EMPTY_DRAFT）——run 阻塞 duration 秒，压到下限 1/1。
    await page.getByTestId("perf-form-concurrency").fill("1");
    await page.getByTestId("perf-form-duration").fill("1");
    // 等壳内真控件可交互，不等弹窗 testid（wait-point-shell-rule：ModalShell 的 testid
    // 落在 antd 包裹层上，那个包裹层没有可判定的盒子，等它必假红）。
    await page.getByTestId("perf-save").click();
    let created = null;
    await expect.poll(async () => {
      const r = await asUser(token, "get", "performance-cases", {
        params: { project_id: projectId, keyword: caseA, size: 200 },
      });
      if (!r.ok) return false;
      created = (r.body.items ?? []).find((x) => x.name === caseA) ?? null;
      return created !== null;
    }, { message: "UI 建的性能用例在列表里等不到" }).toBe(true);
    // 等提交真正收尾（列表刷新完成）再往下走，避免下一步在旧列表上筛空。
    await expect(page.getByRole("row").filter({ hasText: caseA })).toBeVisible();

    // API 再补一条并各跑一次：报告列表要能证「筛一条出来」的过滤是真过滤，一条做不到。
    const caseB = uniq("乙");
    const rb = await asUser(token, "post", "performance-cases", {
      data: {
        project_id: projectId, name: caseB, method: "GET", url: PERF_URL,
        assertions: [{ type: "status_code", expected: 200 }],
        concurrency: 1, duration_seconds: 1, timeout_ms: 2000,
      },
    });
    expect(rb.status, "API 造性能用例失败：" + JSON.stringify(rb.body)).toBe(201);

    // ── ② 真跑：run 同步返回终态回执（run_id + total_requests 都是后端原话） ──
    const runA = await asUser(token, "post", `performance-cases/${created.id}/run`, {
      data: { project_id: projectId, case_id: created.id },
    });
    expect(runA.ok, "用例甲执行失败：" + JSON.stringify(runA.body)).toBeTruthy();
    expect(runA.body.total_requests).toBeGreaterThan(0);
    const runB = await asUser(token, "post", `performance-cases/${rb.body.id}/run`, {
      data: { project_id: projectId, case_id: rb.body.id },
    });
    expect(runB.ok, "用例乙执行失败：" + JSON.stringify(runB.body)).toBeTruthy();

    // ── ③ 性能首页：计数只认 API 回执，页面只许与回执同值 ─────────────────────
    const runsAll = await asUser(token, "get", "performance-runs", {
      params: { project_id: projectId, size: 200 },
    });
    expect(runsAll.ok).toBeTruthy();
    // 本项目的 run 恰是刚跑的两条——顺带钉住「报告列表按项目隔离」这条口径。
    expect(runsAll.body.items.length).toBe(2);
    await page.goto(APP + "/#/performance");
    await expect(page.getByTestId("page-performance-home")).toBeVisible();
    await expect(page.getByTestId("perf-home-reports-total")).toContainText("2");
    await expect(page.getByTestId("perf-home-cases-total")).toContainText("2");
    // 状态标签：两条都 passed ⇒ 只应有一枚 passed 标签、没有 failed/error 的格子。
    await expect(page.getByTestId("perf-home-status-passed")).toBeVisible();
    await expect(page.getByTestId("perf-home-status-failed")).toHaveCount(0);
    // 「运行中」段必须画 note 说清"恒无数据源"，不许画一个假的「运行中：0」。
    await expect(page.getByTestId("perf-home-running-note")).toBeVisible();

    // ── ④ 报告列表：筛 caseA 只剩 A 的行（证过滤真生效）→ 点行进详情 ──────────
    // 直接 goto 而不点侧栏：性能测试三个入口都在「性能测试」折叠子菜单里（navMenu.tsx:103-112），
    // 点叶子要先开组——那是 nav.spec 钉的事，本规格要钉的是「列表页与详情读同一行 perf_run」。
    // perf-open-reports 那枚按钮在**用例列表页**工具栏上，此刻人在首页，也不该点它。
    await page.goto(APP + "/#/performance-reports");
    await expect(page.getByTestId("page-performance-reports")).toBeVisible();
    // 列表行的用例列是 link 按钮，行本身没有 perf-report-row-<id> 这种键——用名字筛行。
    const rowA = page.getByRole("row").filter({ hasText: caseA });
    const rowB = page.getByRole("row").filter({ hasText: caseB });
    await expect(rowA).toBeVisible();
    await expect(rowB).toBeVisible();
    // 报告列表的搜索框没有 data-testid（只有 placeholder「用例名称」与 aria 语义）：
    // 用 placeholder 定位，不为此改冻结的诚实口径页面。
    await page.getByPlaceholder("用例名称").fill(caseA);
    await expect(rowA).toBeVisible();
    // 反方向也断：B 的行必须消失。只断 A 在是空断言（列表本来就全在时照样绿）。
    await expect(rowB).toHaveCount(0);
    await page.getByTestId("perf-report-open").click();
    await expect(page).toHaveURL(new RegExp("/performance-reports/" + runA.body.run_id));

    // ── ⑤ 报告详情：每个数与 GET detail 的回执逐项对 ───────────────────────────
    await expect(page.getByTestId("perf-report-detail")).toBeVisible();
    const detail = await asUser(token, "get", `performance-reports/${runA.body.run_id}/detail`, {
      params: { project_id: projectId },
    });
    expect(detail.ok).toBeTruthy();
    // 两个数够钉住"详情读的是同一行 perf_run、没有二次计算"（perfReport.tsx 头注的同源红线）。
    // 比的是数不是串：antd Statistic 按 locale 打千分位（实测 "1,522"），把期望写成
    // "1,522" 等于用一遍 antd 的格式化逻辑去验 antd——剥掉分隔符后按数值比才是对后端回执负责。
    const shownTotal = await page.getByTestId("perf-stat-total")
      .locator(".ant-statistic-content-value").innerText();
    expect(Number(shownTotal.replace(/[,\s]/g, ""))).toBe(detail.body.total_requests);
    await expect(page.getByTestId("perf-stat-actual")).toBeVisible();
    // 1s 时长的真采样必有柱子——空图（perf-chart-empty）那条腿留给⑥说明的另一种真话。
    await expect(page.getByTestId("perf-rps-chart")).toBeVisible();
    // total>0 且零错误 ⇒ 必须走"这是测量结果"那句，不许落到"没有分母"那句。
    await expect(page.getByTestId("perf-errdist-clean")).toBeVisible();
    await expect(page.getByTestId("perf-errdist-empty")).toHaveCount(0);

    // ── ⑥ 诚实性：不存在的 run → 页面画 404 态而不是空壳 ────────────────────
    await page.goto(APP + "/#/performance-reports/" + "00000000-0000-4000-8000-000000000000");
    await expect(page.getByTestId("perf-report-notfound")).toBeVisible();
    // 另一种诚实态（total=0 的 run 不画假分位、不画没分母的 0% 柱）本规格**不测**：
    // 执行腿永远造不出 total=0（要么有请求要么算 error），只能直插 perf_run，而那条腿
    // 后端 pytest 已经用直插钉过（test_e2_perf_report_detail.py）。浏览器层再开一条插库
    // 通道只为换个断言位置，不值；这里只钉页面独有的 404 分支。

    // ── ⑦ 项目首页：列表点进去，URL 与页面都认这个 projectId ──────────────────
    // 先按名字筛：GET /projects 是 keyset 分页且后端不收 keyword，页面取全量本地筛
    // （projects.tsx:8）——e2e 库常驻，本轮之后已攒了几十条项目，不筛就是赌新行在第一页。
    await page.goto(APP + "/#/projects");
    await expect(page.getByTestId("page-projects")).toBeVisible();
    await page.getByTestId("projects-keyword").fill(projectName);
    await page.getByTestId("proj-open-" + projectId).click();
    await expect(page.getByTestId("page-project-home")).toBeVisible();
    await expect(page).toHaveURL(new RegExp("/projects/" + projectId + "/home"));
  });
});
