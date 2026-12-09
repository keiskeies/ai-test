// 工作台家族主链 e2e：关注页 → 我创建的 → 跟踪面板 → 分析页。
//
// 来历：§L40 触达审计后仍零 e2e 触达的四条路由（workbench/focus、workbench/creation、
// track、analysis）。这四页有一个共同形状值得一次钉住：**页面自己一个数都不算**——
// 数字全是后端回执，而「计数与列表一致」由 follow_queries 那份共享 Select 在结构上保证。
// 所以本规格的期望值一律取自 asUser 回执（或字面量），页面只许与回执同值；页面上读回来的
// 串永不作为另一页的期望值（planChain 立的自纪律，这里再立一遍）。
//
// 四条腿各测一件事，不互相顶：
// ① focus：UI 点关注（写路径真点得动）+ 计数/行/回收态如实画 + 与 /workbench-stats 同源；
// ② creation：defect_total 与 defect_total_7d **两把尺**并排（贡献卡吃后者）；
// ③ track：一个数都不许是 0 的 0——每个数逐项对回执，并把三条「没有分母」的空态钉在
//    「确实没有分母」的那一侧（tk-coverage-rate 画「—」而不是 0%）；
// ④ analysis：换维度=发一次新查询且画的是新维度的桶（默认维=后端默认值 module，页面
//    没拼第二次查询）。
import { expect, test } from "@playwright/test";
import { asUser, pickOption, seedProject } from "./helpers.mjs";
import { APP } from "./frontLane.mjs";

const uniq = (tag) => "工作台链" + tag + "-" + Date.now().toString(36);

test.describe("工作台家族主链", () => {
  test("关注页(UI 点关注) → 我创建的两把尺 → 跟踪面板逐项对数 → 分析页换维度", async ({ page }) => {
    test.setTimeout(180_000);
    const { token, projectId } = await seedProject(page, "工作台主链");

    // ── 造数：三条用例（甲乙都关注、丙稍后回收）+ 一个计划 + 一个缺陷 ─────────
    // 关注走 UI 点星（写路径 + 按钮的 data-followed 回显都在页面上），其余走 API：
    // 造数不是被测件，不必每条都演一遍。
    const mkCase = async (priority) => {
      const r = await asUser(token, "post", "functional-cases", {
        data: { project_id: projectId, name: uniq("用例"), priority },
      });
      expect(r.status, "建功能用例失败：" + JSON.stringify(r.body)).toBe(201);
      return r.body;
    };
    const caseA = await mkCase("P0");
    const caseB = await mkCase("P2");
    const caseC = await mkCase("P2");
    const planR = await asUser(token, "post", "plans", {
      data: { project_id: projectId, name: uniq("计划") },
    });
    expect(planR.status, "建计划失败：" + JSON.stringify(planR.body)).toBe(201);
    const plan = planR.body;
    const defectR = await asUser(token, "post", "defects", {
      data: { project_id: projectId, title: uniq("缺陷") },
    });
    expect(defectR.status, "建缺陷失败：" + JSON.stringify(defectR.body)).toBe(201);
    const defect = defectR.body;

    // StatBlock 的 testid 落在**整块**上（含标签与口径行），直接 toHaveText 比的是
    // 「关注计划1」这种拼接串。一律取 .tp-stat-value 那一格——数就是数，标签不算。
    const stat = (id) => page.getByTestId(id).locator(".tp-stat-value");

    // ── ① /workbench/focus：空态自带把手 → UI 点三次关注 → 三个桶都长出一行 ──
    await page.goto(APP + "/#/workbench/focus");
    await expect(page.getByTestId("page-wb-focus")).toBeVisible();
    // 等新项目真取到数（0 是实测回执，不是「还没取到」的占位 -）再断空态——否则空态
    // 那句断言会在数据在途时读到首屏的空 dataSource，绿得没有信息量。
    await expect(stat("focus-total-all")).toHaveText("0");
    // 新项目一个关注都没有：空态不是空白，且自带直达那一页的钮（D417 A′的裁定形状）。
    await expect(page.getByTestId("focus-empty")).toBeVisible();
    await expect(page.getByTestId("focus-empty-go-plan")).toBeVisible();

    // 点星：三张详情页各一次。等 data-followed 真翻面再走——它是回执驱动的现查值，
    // 翻面即证明关注行已落库（不等它，后面读 /workbench-focus 会读到写之前的快照）。
    await page.goto(APP + "/#/plans/" + plan.id);
    await expect(page.getByTestId("plan-detail-follow")).toHaveAttribute("data-followed", "false");
    await page.getByTestId("plan-detail-follow").click();
    await expect(page.getByTestId("plan-detail-follow")).toHaveAttribute("data-followed", "true");
    await page.goto(APP + "/#/functional/cases/" + caseA.id);
    await page.getByTestId("fc-detail-follow").click();
    await expect(page.getByTestId("fc-detail-follow")).toHaveAttribute("data-followed", "1");
    await page.goto(APP + "/#/defects/" + defect.id);
    // 缺陷详情页的星没有 data-followed（只有 type/文案变），所以等文案：「关注（0）」→
    // 「已关注（1）」。等的是回执驱动的现查值，不是动画。
    await page.getByTestId("defect-detail-follow").click();
    await expect(page.getByTestId("defect-detail-follow")).toContainText("已关注（1）");

    // 丙也关注，随后回收——回收态那一行的存在就是「不过滤」口径的证据。
    const followC = await asUser(token, "post", `functional-cases/${caseC.id}/follow`, {
      data: { project_id: projectId, case_id: caseC.id },
    });
    expect(followC.ok, "关注用例丙失败：" + JSON.stringify(followC.body)).toBeTruthy();
    const recycleC = await asUser(token, "post", `functional-cases/${caseC.id}/delete`, {
      data: { project_id: projectId, case_id: caseC.id },
    });
    expect(recycleC.ok, "回收用例丙失败：" + JSON.stringify(recycleC.body)).toBeTruthy();

    const focus = await asUser(token, "get", "workbench-focus", {
      params: { project_id: projectId, page: 1, size: 20 },
    });
    expect(focus.ok).toBeTruthy();
    expect(focus.body.plan_total).toBe(1);
    expect(focus.body.case_total, "回收掉的丙仍该计数（计数吃关注表行数）").toBe(2);
    expect(focus.body.defect_total).toBe(1);
    expect(focus.body.followed_total).toBe(4);

    // 人还停在缺陷详情页（刚点完星），回关注页重新取一次数。
    await page.goto(APP + "/#/workbench/focus");
    // 桶上的数逐项等于回执（同一条 Select，前端不许自己拼过滤条件）。
    await expect(stat("focus-total-plan")).toHaveText("1");
    await expect(stat("focus-total-case")).toHaveText("2");
    await expect(stat("focus-total-defect")).toHaveText("1");
    await expect(stat("focus-total-all")).toHaveText("4");
    // 三个 tab 只挂当前那一张表（`tab === "case" && <Table>`）——首屏是计划页签，
    // 所以先断计划行，再点页签换表。页签名里的数字是后端回执，一并钉住。
    await expect(page.getByTestId("focus-open-plan-" + plan.id)).toBeVisible();
    await page.getByRole("tab", { name: "功能用例 2" }).click();
    await expect(page.getByTestId("focus-open-case-" + caseA.id)).toBeVisible();
    // 「计数 5、列表 4」是这条口径唯一会漏的形状：回收行必须还在表里，只标状态。
    await expect(page.getByTestId("focus-open-case-" + caseC.id)).toBeVisible();
    await expect(page.getByTestId("focus-table").getByText("回收站")).toBeVisible();
    await page.getByRole("tab", { name: "缺陷 1" }).click();
    await expect(page.getByTestId("focus-open-defect-" + defect.id)).toBeVisible();

    // 与工作台贡献卡同源（follow_queries 那份 Select）：卡上 followed_plan 与本页
    // plan_total 必须同值——这条断言钉的是「两处共用谓词」而不是两个页面碰巧都画 1。
    const stats = await asUser(token, "get", "workbench-stats", { params: { project_id: projectId } });
    expect(stats.ok).toBeTruthy();
    expect(stats.body.contribution.followed_plan).toBe(focus.body.plan_total);
    expect(stats.body.contribution.followed_functional_case).toBe(focus.body.case_total);
    expect(stats.body.contribution.followed_total).toBe(focus.body.followed_total);

    // ── ② /workbench/creation：创建数与近 7 天数是同一查询叠一枚 since ───────
    await page.goto(APP + "/#/workbench/creation");
    await expect(page.getByTestId("page-wb-creation")).toBeVisible();
    const created = await asUser(token, "get", "workbench-created", {
      params: { project_id: projectId, page: 1, size: 20 },
    });
    expect(created.ok).toBeTruthy();
    // 甲乙丙里丙在回收站：created_case_src 只算 normal ⇒ 2，与关注页的 2 不是同一个 2。
    expect(created.body.case_total).toBe(2);
    expect(created.body.defect_total).toBe(1);
    expect(created.body.defect_total_7d).toBe(1);
    await expect(stat("creation-total-case")).toHaveText("2");
    await expect(stat("creation-total-defect")).toHaveText("1");
    await expect(stat("creation-total-defect-7d")).toHaveText("1");
    await expect(page.getByTestId("creation-open-case-" + caseA.id)).toBeVisible();
    // 回收的那条不许出现在「我创建的」里（这一侧的口径是 normal，与关注页相反）。
    await expect(page.getByTestId("creation-open-case-" + caseC.id)).toHaveCount(0);
    expect(stats.body.contribution.functional_case_created).toBe(created.body.case_total);
    expect(stats.body.contribution.defect_created_7d).toBe(created.body.defect_total_7d);

    // ── ③ /track：每个数逐项对回执，三条空态钉在「真没有」那一侧 ─────────────
    await page.goto(APP + "/#/track");
    await expect(page.getByTestId("page-track")).toBeVisible();
    const [bug, prio, cov] = await Promise.all([
      asUser(token, "get", "track/bug", { params: { project_id: projectId } }),
      asUser(token, "get", "track/priority", { params: { project_id: projectId } }),
      asUser(token, "get", "track/coverage", { params: { project_id: projectId } }),
    ]);
    for (const r of [bug, prio, cov]) expect(r.ok).toBeTruthy();
    // 缺陷：新建即 new（DEFECT_START_STATUS），非终态 ⇒ 未结=1、本周新建=1（项目全域，
    // 不叠 created_by——这与②那把「我创建的」尺是两件事，别互相顶）。
    expect(bug.body.total).toBe(1);
    expect(bug.body.unclosed).toBe(1);
    expect(bug.body.this_week).toBe(1);
    await expect(stat("tk-bug-total")).toHaveText(String(bug.body.total));
    await expect(stat("tk-bug-unclosed")).toHaveText(String(bug.body.unclosed));
    await expect(stat("tk-bug-week")).toHaveText(String(bug.body.this_week));
    await expect(page.getByTestId("tk-bug-status-new")).toHaveText("new · 1");
    // 等级：词表四档恒出，P0 恰 1（甲），其余是 0 而不是缺格。
    await expect(stat("tk-prio-P0")).toHaveText("1");
    await expect(stat("tk-prio-P1")).toHaveText("0");
    expect(prio.body.buckets.map((b) => b.level)).toEqual(["P0", "P1", "P2", "P3"]);
    expect(prio.body.total).toBe(2);
    await expect(stat("tk-prio-total")).toHaveText("2");
    // 覆盖率：一条自动化都没挂 ⇒ 分母 2、分子 0。率是 0.0%（有分母），与下面那条
    // 「无分母画 —」是两种诚实，别混。
    expect(cov.body.case_total).toBe(2);
    expect(cov.body.covered).toBe(0);
    await expect(stat("tk-coverage-covered")).toHaveText("0");
    await expect(page.getByTestId("tk-coverage-denom")).toContainText("分母＝未回收功能用例 2 条");
    await expect(page.getByTestId("tk-coverage-denom")).not.toContainText("分母为 0");
    // 三条空态（等新项目真没这些形状 ⇒ 先等整页数据落地：tk-bug-total 已是实测数）
    await expect(page.getByTestId("tk-relevance-empty")).toBeVisible();
    await expect(page.getByTestId("tk-failed-empty")).toBeVisible();
    await expect(page.getByTestId("tk-schedule-empty")).toBeVisible();
    // 零分母那张卡的诚实画法：rate=null ⇒ 「—」，不是 0%（评审率分母＝已出结论的用例数）。
    const rrate = await asUser(token, "get", "track/review-rate", { params: { project_id: projectId } });
    expect(rrate.ok).toBeTruthy();
    expect(rrate.body.rate, "新项目没有评审结论 ⇒ rate 必须是 null，不是 0").toBeNull();
    await expect(stat("tk-review-rate")).toHaveText("—");
    await expect(page.getByTestId("tk-review-denom")).toContainText("分母为 0");

    // ── ④ /analysis：默认维=后端默认值，换维度=发一次新查询 ──────────────────
    await page.goto(APP + "/#/analysis");
    await expect(page.getByTestId("page-analysis")).toBeVisible();
    const countModule = await asUser(token, "get", "analysis/case-count", {
      params: { project_id: projectId, dim: "module" },
    });
    expect(countModule.ok).toBeTruthy();
    // 三条用例（含回收的那条不算）都没进模块 ⇒ 后端只回一个「未分类」桶。
    expect(countModule.body.total).toBe(2);
    expect(countModule.body.buckets.map((b) => b.label)).toEqual(["未分类"]);
    await expect(page.getByTestId("an-count-未分类")).toBeVisible();
    await expect(page.getByTestId("an-count-total")).toContainText("共 2 条 · 按模块");
    // 新建过用例 ⇒ 30 天窗口内必有新建点 ⇒ 画的是图，不是「窗口内没有」那句空话。
    await expect(page.getByTestId("an-trend-empty")).toHaveCount(0);
    await expect(page.getByTestId("an-trend-chart")).toBeVisible();
    // 新项目没有计划报告快照 ⇒ 这张卡的空态是真的没数据源。
    await expect(page.getByTestId("an-plan-empty")).toBeVisible();

    await page.getByTestId("an-count-dim").click();
    await pickOption(page, "按优先级");
    const countPrio = await asUser(token, "get", "analysis/case-count", {
      params: { project_id: projectId, dim: "priority" },
    });
    expect(countPrio.ok).toBeTruthy();
    expect(countPrio.body.buckets.map((b) => b.key).sort()).toEqual(["P0", "P2"]);
    // 换维后画的是新维度的桶：模块桶消失、优先级桶出现（两向都断，只断出现的一侧
    // 等于「列表本来就全在」的空断言）。
    await expect(page.getByTestId("an-count-P0")).toBeVisible();
    await expect(page.getByTestId("an-count-P2")).toBeVisible();
    await expect(page.getByTestId("an-count-未分类")).toHaveCount(0);
    await expect(page.getByTestId("an-count-total")).toContainText("共 2 条 · 按优先级");
  });
});
