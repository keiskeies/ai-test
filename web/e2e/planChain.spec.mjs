// 功能用例主链路的语义 e2e（§L39 债务②的第一发）。
//
// 为什么单开这一个文件：全量 ⑦ 已经 149 条绿，但 route 审计里 /functional/cases、
// /reviews、/plans、/plans/:id、/plan-reports/:id **五条路由零触达**——"绿"的分母里
// 没有这条链。报告快照、通过率口径、计划状态机这三处最容易说谎的地方，此前只有
// pytest 与 vitest 各一面之词：jsdom 没有排版引擎、pytest 没有浏览器，两者都看不见
// "点得到却跳错页""列表有行却点不进"这类只有真浏览器能暴露的断口。
//
// 写法上的两条自律：
// · **UI 与 API 各写一半**。第三条用例与整个计划走 UI 现造（真入口），关联/结论/报告
//   的既有事实走 API 复核（UI 绿了不算，库里得真有一条）。全 UI 太脆且慢（同仓教训：
//   27 步纯 UI 链实测 4 分钟），全 API 又测不到 UI。
// · **取数只认后端原值**。断言用的期望值来自 asUser 的接口回执或字面量，绝不从页面
//   上读回来再比给自己看（那是把被测件当预言机）。
import { test, expect } from "@playwright/test";
import { asUser, parkBallAway, pickOption, seedProject } from "./helpers.mjs";
import { APP } from "./frontLane.mjs";

const CASE_A = "主链用例甲";
const CASE_B = "主链用例乙";
const CASE_C = "主链用例丙";

/**
 * 轮询到「params 命中的这一页里存在 match(item) 的行」为止，返回那一行。
 * UI 写完动作后拿它跟后端对账：不假设写请求同步落库，也不从 DOM 抠主键（抠回来的
 * 是被测件自己的输出，比给它看等于用被测件当预言机）。match 用后端字段，不用页面文案。
 */
async function findRow(token, path, params, match, msg) {
  let hit = null;
  await expect.poll(async () => {
    const r = await asUser(token, "get", path, { params });
    if (!r.ok) return false;
    hit = (r.body.items ?? []).find(match) ?? null;
    return hit !== null;
  }, { message: msg ?? "列表里等不到那一行：" + path }).toBe(true);
  return hit;
}

test("功能用例 → 计划 → 执行结论 → 报告快照：四页走穿且每个数都对得上", async ({ page }) => {
  // 六次导航 + 懒载 chunk + 一次报告生成：默认 30s 会在中途误红。
  test.setTimeout(240_000);
  const { token, projectId } = await seedProject(page, "chain主链");
  const planName = "主链计划" + Date.now().toString(36).slice(-6);

  // ── 造数：两条走 API（它们是背景板），第三条留给 UI 现造 ──────────────
  const seed = async (name) => {
    const r = await asUser(token, "post", "functional-cases", {
      data: { project_id: projectId, name, priority: "P2" },
    });
    expect(r.status, name + " 没建出来：" + JSON.stringify(r.body)).toBe(201);
    return r.body;
  };
  const caseA = await seed(CASE_A);
  const caseB = await seed(CASE_B);

  // ── ① /functional/cases：认出背景板，再在 UI 里真造第三条 ─────────────
  await page.goto(APP + "/#/functional/cases");
  await expect(page.getByTestId("page-functional-cases")).toBeVisible();
  // 本页关键词框是页面自己的 lead（fc-filter-keyword），**不是** lt-quick：只有接了
  // ListToolbar `quickSearch` 的页面才画 lt-quick，而本页把关键词常驻在 lead 位。
  // Input.Search 是「回车/放大镜才提交」，fill 不发请求。
  const caseSearch = page.getByTestId("fc-filter-keyword");
  await caseSearch.fill("主链用例");
  await caseSearch.press("Enter");
  // fc-row-name 是**静态 testid**（不带 id，见 functionalCases.tsx:1312 名称列），多行必撞
  // 严格模式——一律先 filter 再用，不许裸 select testid。
  await expect(page.getByTestId("fc-row-name").filter({ hasText: CASE_A })).toBeVisible();
  await expect(page.getByTestId("fc-row-name").filter({ hasText: CASE_B })).toBeVisible();

  await page.getByTestId("fc-new").click();
  await page.getByTestId("fc-field-name").fill(CASE_C);
  // 抽屉打开时并行拉「版本 + 模板」，模板落定才 setTemplateId。提交门是
  // `if (!templateId) message.warning("还没有可用模板")`——抢在水合前点保存会得到一句
  // 本地拦截，用户以为坏了。等下拉真出东西再提交：测的是"人等的那一下确实有结果"。
  // 空项目也有默认模板（project_meta._ensure_default_template 在 list 时自动补建）。
  const tpl = page.getByTestId("fc-field-template");
  await expect.poll(async () => tpl.locator(".ant-select-selection-item").innerText()
    .catch(() => ""),
  { message: "模板下拉一直是空的：新建项目的系统默认模板没兜住" }).toContain("默认");
  await page.getByTestId("fc-save").click();
  await expect(page.getByTestId("page-functional-cases")).toBeVisible();
  // UI 建的那条以库里的账为准（拿 id 给后面几步用，不从表格行里抠）。
  const caseC = await findRow(token, "functional-cases",
    { project_id: projectId, keyword: CASE_C, size: 200 },
    (x) => x.name === CASE_C, "UI 建的第三条用例没进库");
  expect(caseC.id).toBeTruthy();

  // ── ② /plans：UI 建计划 + 「列表行点进去 = 计划详情」 ─────────────────
  await page.goto(APP + "/#/plans");
  await expect(page.getByTestId("page-plans")).toBeVisible();
  await page.getByTestId("plans-create").click();
  await page.getByTestId("plan-field-name").fill(planName);
  await page.getByTestId("plan-save").click();
  // GET /plans 没有 keyword 这个入参（PlanListIn 里就没有；pydantic 静默丢掉未知 query），
  // UI 把关键词塞进 filter JSON。这里直接按项目列全部、用 name 认那一行——不装模作样
  // 传一个后端根本不认的 keyword。
  const plan = await findRow(token, "plans", { project_id: projectId, size: 200 },
    (x) => x.name === planName, "UI 建的计划没进库");

  // 这一页接了 quickSearch，所以 lt-quick 在这里存在（快捷词进条件组 → filter JSON 参数）
  await page.getByTestId("lt-quick").fill(planName);
  await page.getByTestId("lt-quick").press("Enter");
  // plans-row-<id> 是真链接（plans.tsx:709）。用 .click() 而不是 goto：这一跳是「列表 →
  // 详情」唯一入口，goto 绕过就永远测不到链接前缀写错（/plan/ 少个 s 这种错单测看不见）。
  await page.getByTestId("plans-row-" + plan.id).click();
  await expect(page.getByTestId("page-plan-detail")).toBeVisible();
  await expect.poll(() => page.url()).toContain("/plans/" + plan.id);
  await parkBallAway(page);
  // 空计划的率：分母是关联总数，0 条时两率都是 0，**不是 100%**（_rates 的判据：
  // 「空集合全部已执行」在逻辑上是空真、在界面上是说谎）。这一条防"空计划显示全过"那类假绿。
  await expect(page.getByTestId("plan-detail-pass-rate")).toHaveAttribute("data-rate", "0");
  await expect(page.getByTestId("plan-detail-execute-rate")).toHaveAttribute("data-rate", "0");
  await expect(page.getByTestId("plan-detail-links")).toBeVisible();

  // ── ③ 关联用例页签：UI 加两条关联，走 picker 真入口 ───────────────────
  const addLink = async (subjectId, subjectName) => {
    await page.getByTestId("plan-link-create").click();
    await expect(page.getByTestId("plan-picker-submit")).toBeVisible();
    // picker 每次打开重置成 api_case（linkPicker.tsx:117 的 open effect），必须手动切。
    // 选项文案是「功能用例（functional_case）」，pickOption 按子串命中 functional_case。
    await page.getByTestId("plan-picker-type").click();
    await pickOption(page, "functional_case");
    // functional_case 在 PICKERS 里是 **serverSearch: true** ⇒ 搜索框喂后端 keyword，
    // 而后端只 LIKE name/description（functional/services.py:531）。按 id 筛必空。
    await page.getByTestId("plan-picker-search").fill(subjectName);
    const row = page.getByTestId("plan-picker-row-" + subjectId);
    await expect(row, "picker 清单里找不到 " + subjectName).toBeVisible();
    await row.click();
    await page.getByTestId("plan-picker-submit").click();
    await expect(page.getByTestId("plan-picker-submit")).toBeHidden();
  };
  await addLink(caseA.id, CASE_A);
  await addLink(caseB.id, CASE_B);
  const links = await asUser(token, "get", `plans/${plan.id}/case-links`,
    { params: { project_id: projectId, size: 200 } });
  expect(links.ok, JSON.stringify(links.body)).toBeTruthy();
  expect(links.body.total, "库里关联数对不上 UI 加的两条").toBe(2);
  // 用例 id → 关联 id 的换算：UI 那三个 testid 全用 link_id，而脚本手里攥着的是用例 id。
  const linkOf = (subjectId) => {
    const hit = links.body.items.find((it) => it.subject_id === subjectId);
    expect(hit, "库里的关联缺了 subject_id=" + subjectId).toBeTruthy();
    return hit.id;
  };
  await expect(page.getByTestId("plan-link-row-" + linkOf(caseA.id))).toBeVisible();
  await expect(page.getByTestId("plan-link-row-" + linkOf(caseB.id))).toBeVisible();

  // ── ④ 执行结论：一过一败 ⇒ 通过率落回 1/2 ────────────────────────────
  const exec = async (subjectId, result) => {
    const linkId = linkOf(subjectId);
    await page.getByTestId("plan-func-exec-" + linkId).click();
    // 等**弹窗内的确认键**而不是 plan-func-exec-modal：那个 testid 落在 antd 的
    // ant-modal-root 包裹层上，实测（2026-12-09）弹窗开着、a11y 树里 dialog 与按钮都在，
    // 这个根节点上 toBeVisible 仍连读 14 次 hidden——包裹层没有可判定的盒子。等 ok 键。
    await expect(page.getByTestId("plan-func-exec-ok")).toBeVisible();
    // 弹窗默认结论就是 pass（execModal 的 useState）：选 pass 时不动下拉，选 fail 才点
    // ——少一次无谓开合，也让"默认值是 pass"这个事实在代码里留有读者。
    if (result !== "pass") {
      await page.getByTestId("plan-func-exec-result").click();
      await pickOption(page, "失败");
    }
    await page.getByTestId("plan-func-exec-ok").click();
    // 关闭断言同样落在 ok 键上：execModal 带 destroyOnHidden，关闭 = 节点整棵移出 DOM，
    // 对不存在的元素 toBeHidden 判真；而根节点的 testid 永远"看不见"，等它毫无意义。
    await expect(page.getByTestId("plan-func-exec-ok")).toBeHidden();
    await expect(page.getByTestId("plan-func-result-" + linkId))
      .toHaveAttribute("data-result", result, { timeout: 20_000 });
  };
  await exec(caseA.id, "pass");
  await exec(caseB.id, "fail");
  // 结论写没写进库，不看 toast 也不看表格颜色，看接口原值（两条必须同时在）。
  await expect.poll(async () => {
    const r = await asUser(token, "get", `plans/${plan.id}/functional-cases`,
      { params: { project_id: projectId, size: 200 } });
    if (!r.ok) return false;
    const byId = new Map(r.body.items.map((it) => [it.link_id, it.result]));
    return byId.get(linkOf(caseA.id)) === "pass" && byId.get(linkOf(caseB.id)) === "fail";
  }, { message: "两条结论没同时落库" }).toBe(true);
  // 状态卡是现算的另一出口：一过一败 ⇒ 通过率 0.5、执行率 1.0。
  await expect(page.getByTestId("plan-detail-pass-rate"))
    .toHaveAttribute("data-rate", "0.5", { timeout: 20_000 });
  await expect(page.getByTestId("plan-detail-execute-rate"))
    .toHaveAttribute("data-rate", "1", { timeout: 20_000 });

  // ── ⑤ 报告：UI 生成 → UI 进详情 → 数字与实时态逐字同源 ────────────────
  // 报告页签 forceRender 但**未激活时是隐藏的**（planDetail.tsx:316）——先点页签让它现形，
  // 否则点隐藏的 plan-report-generate 会 intercept pointer events 到超时。
  await page.getByTestId("plan-tab-reports").click();
  await page.getByTestId("plan-report-generate").click();
  // 报告是生成时刻的定格快照：默认名 = 计划名 + " 报告"，但这里不靠名字认（改名会碎），
  // 新计划新报告，第一份就是它。
  const report = await findRow(token, `plans/${plan.id}/reports`,
    { project_id: projectId, size: 50 }, () => true, "UI 生成的报告没进库");
  await parkBallAway(page); // plan-report-open-* 在 fixed-right 操作列，先让球挪开
  await expect(page.getByTestId("plan-report-open-" + report.id)).toBeVisible();
  await page.getByTestId("plan-report-open-" + report.id).click();
  await expect(page.getByTestId("page-plan-report-detail")).toBeVisible();
  await expect.poll(() => page.url()).toContain("/plan-reports/" + report.id);
  // 详情页读的是快照：计数与两率 = 生成时刻的实时态；data-rate 是后端原值
  // （页面零除法，见 planReportDetail.tsx——naive 复算在这里必红）。
  await expect(page.getByTestId("plan-report-detail-total")).toHaveText("2");
  await expect(page.getByTestId("plan-report-detail-passed")).toHaveText("1");
  await expect(page.getByTestId("plan-report-detail-failed")).toHaveText("1");
  await expect(page.getByTestId("plan-report-detail-pass-rate"))
    .toHaveAttribute("data-rate", "0.5");
  await expect(page.getByTestId("plan-report-detail-execute-rate"))
    .toHaveAttribute("data-rate", "1");
  const items = await asUser(token, "get", `plan-reports/${report.id}/items`,
    { params: { project_id: projectId, size: 50 } });
  expect(items.ok, JSON.stringify(items.body)).toBeTruthy();
  expect(items.body.total).toBe(2);
  for (const it of items.body.items) {
    // data-result 直接回声 items 里的原值：不翻译词表、不复算，只证明"画的=库里那一个"。
    await expect(page.getByTestId("plan-report-item-result-" + it.id))
      .toHaveAttribute("data-result", it.result);
  }

  // ── ⑥ 快照语义：生成报告后再改判，报告必须一个字都不动 ────────────────
  // 这是"报告"这一存在的全部理由。若哪天有人把读取路径接成实时 join，这条立刻红。
  const linkB = linkOf(caseB.id);
  await page.goto(APP + "/#/plans/" + plan.id);
  await expect(page.getByTestId("page-plan-detail")).toBeVisible();
  await parkBallAway(page);
  await page.getByTestId("plan-func-exec-" + linkB).click();
  // 同 exec()：等 ok 键，不等 ant-modal-root（见上面那条注释）。
  await expect(page.getByTestId("plan-func-exec-ok")).toBeVisible();
  await page.getByTestId("plan-func-exec-result").click();
  await pickOption(page, "通过");
  await page.getByTestId("plan-func-exec-ok").click();
  await expect(page.getByTestId("plan-func-result-" + linkB))
    .toHaveAttribute("data-result", "pass", { timeout: 20_000 });
  // 实时态改判成立后，回头读**同一份报告**：仍是 1 败、仍是 0.5（快照没被写活）。
  const frozen = await asUser(token, "get", `plan-reports/${report.id}`,
    { params: { project_id: projectId } });
  expect(frozen.ok, JSON.stringify(frozen.body)).toBeTruthy();
  expect(frozen.body.failed, "计划改判后报告跟着变了：快照被写成了实时视图").toBe(1);
  expect(frozen.body.pass_rate, "通过率随实时态漂移：读取路径被接成了现算").toBe(0.5);
  // 而实时态那一侧必须真的动了（否则上面那个"没动"是因为整条链没写成功，是假绿）。
  const live = await asUser(token, "get", `plans/${plan.id}/status`,
    { params: { project_id: projectId } });
  expect(live.ok, JSON.stringify(live.body)).toBeTruthy();
  expect(live.body.pass_rate, "改判没生效：那上一条快照断言就成了假绿").toBe(1);
  // 详情页与列表页是现算展示态的两个出口：两条都跑完且全过 = 已完成。
  await expect(page.getByTestId("plan-detail-display-status")).toHaveText("已完成");
  await page.goto(APP + "/#/plans");
  await expect(page.getByTestId("page-plans")).toBeVisible();
  // plans-status-<id> 走 POST /plan-status-batch 回投的现算态（PlanOut 本身没有 status 列）。
  await expect(page.getByTestId("plans-status-" + plan.id)).toHaveText("已完成", { timeout: 20_000 });
});

test("评审页：建完当场落进详情页，回列表还认得它", async ({ page }) => {
  test.setTimeout(120_000);
  const { token, projectId } = await seedProject(page, "chain评审");
  const name = "主链评审" + Date.now().toString(36).slice(-6);
  await page.goto(APP + "/#/reviews");
  await expect(page.getByTestId("page-case-reviews")).toBeVisible();
  await page.getByTestId("review-new").click();
  await page.getByTestId("review-field-name").fill(name);
  await page.getByTestId("review-save").click();
  // caseReviews 的 onSaved 拿到 id 后 nav("/reviews/"+id)：这一跳是「创建（只填名字）
  // → 详情页规划用例」两步入场（D296），没跳过去就是入口断了。
  await expect(page.getByTestId("page-case-review-detail")).toBeVisible();
  await expect.poll(() => page.url()).toMatch(/\/reviews\/[0-9a-zA-Z-]{8,}/);
  const reviewId = page.url().split("/reviews/")[1];
  const back = await asUser(token, "get", "case-reviews/" + reviewId,
    { params: { project_id: projectId } });
  expect(back.ok, JSON.stringify(back.body)).toBeTruthy();
  expect(back.body.name).toBe(name);
  // 回列表：这一跳证明详情页的返回路径没把项目上下文丢掉，也证明新行真的进了列表页。
  await page.goBack();
  await expect(page.getByTestId("page-case-reviews")).toBeVisible();
  // 本页关键词框同样是页面自己的 lead（review-filter-keyword），没有 lt-quick。
  await page.getByTestId("review-filter-keyword").fill(name);
  await page.getByTestId("review-filter-keyword").press("Enter");
  // review-row-name 也是静态 testid，多行必须 filter。
  await expect(page.getByTestId("review-row-name").filter({ hasText: name })).toBeVisible();
});
