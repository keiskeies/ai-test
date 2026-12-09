// G04 ③「执行这组」的 e2e：套件页行内执行入口的**真页面、真投递、真执行**闭环。
//
// 为什么必须有这份 spec：uiSuites.test.tsx 的 29 条腿全在 jsdom——fetch 是桩、
// 没有调度器、没有排版。这里量的是桩永远量不到的三层：
// ① 请求真上线（shape 拦截）；② run_record 真落库且被 e2e 后端的 inline 引擎
//   **真执行到终态**（inline 与 worker 跑同一份引擎，config 里的 R42 注）；
// ③ 回执文案与库里事实对得上（「已入队 N 条」的 N 必须数得到行）。
//
// 口径来源 ledger §L31/§L32：一组 = N 条独立 run（无聚合、无 batch 列）；
// 名单按下这一刻现查、与徽标同谓词；停用逐条进 failed 不炸整批。
import { expect, request, test } from "@playwright/test";
import { APP } from "./frontLane.mjs";
import { asUser, BASE, parkBallAway, seedProject } from "./helpers.mjs";

const TARGET = "http://127.0.0.1:9999";

/** 真能跑通的单步用例：打开靶场健康页——inline 引擎真执行才有终态可断。 */
function openStep() {
  return [{ id: "u1", type: "open", input: TARGET + "/healthz" }];
}

async function mkSuite(token, projectId, name) {
  const r = await asUser(token, "post", "ui-suites", {
    data: { project_id: projectId, name },
  });
  expect(r.status).toBe(201);
  return r.body;
}

async function mkCase(token, projectId, name, suiteId, extra = {}) {
  const r = await asUser(token, "post", "ui-cases", {
    data: { project_id: projectId, name, priority: "P2", steps: openStep(), suite_id: suiteId, ...extra },
  });
  expect(r.status).toBe(201);
  return r.body;
}

/** 项目内 ui_case 的全部执行记录（列表轴就是回执轴：N 条 run 各一行）。 */
async function uiRuns(token, projectId) {
  const r = await asUser(token, "get",
    `runs?project_id=${projectId}&subject_type=ui_case&size=100`);
  expect(r.status).toBe(200);
  return r.body.items;
}

/** 行 ⋯ 是 antd Dropdown（RowActions.tsx:61），菜单项类名是 `ant-dropdown-menu-item`
 *  而不是 `ant-menu-item`——首轮实测就栽在这个类名上（定位器空转到超时）。
 *  菜单项是 body 级 portal：testId 挂在 label 的 span 上（RowActions.tsx:42），
 *  禁用态在外层 li 上——用 has() 从 span 反查宿主 li。 */
function menuItem(page, testId) {
  return page.locator(".ant-dropdown-menu-item").filter({ has: page.getByTestId(testId) }).first();
}

async function clickMenuItem(page, testId) {
  await menuItem(page, testId).click();
}

test("① 真投递真执行：确认框口径 → POST 形状 → N 行 queued → inline 引擎跑到终态", async ({ page }) => {
  test.setTimeout(180_000);
  const { token, projectId } = await seedProject(page, "g04-run");
  const s = await mkSuite(token, projectId, "甲组");
  const c1 = await mkCase(token, projectId, "甲1", s.id);
  const c2 = await mkCase(token, projectId, "甲2", s.id);
  const c3 = await mkCase(token, projectId, "甲3", s.id);

  await page.goto(APP + "/#/ui/suites");
  await expect(page.getByTestId("page-ui-suites")).toBeVisible();
  await parkBallAway(page);
  const row = page.getByRole("row").filter({ hasText: "甲组" });
  await expect(row.getByTestId("ui-suite-case-count")).toHaveText("3");

  // POST 拦截：确认按钮按下前不承诺任何形状，按下后必须看到真实上线的 body
  const posts = [];
  page.on("request", (rq) => {
    if (rq.method() === "POST" && rq.url().includes("/ui-suites/") && rq.url().endsWith("/run")) {
      posts.push({ url: rq.url(), body: JSON.parse(rq.postData() ?? "null") });
    }
  });

  await row.getByTestId("ui-suite-row-actions-more").click();
  await clickMenuItem(page, "ui-suite-row-run-" + s.id);
  const confirm = page.getByTestId("ui-suite-run-confirm");
  await expect(confirm).toBeVisible();
  // 口径三件：数字是当下的 3、「独立执行」（不谎称一次聚合）、「自己保存的环境」（没有环境弹窗）
  await expect(confirm).toContainText("启 3 条独立执行");
  await expect(confirm).toContainText("每条一份执行记录");
  await expect(confirm).toContainText("每条用它自己保存的环境跑");
  await expect(page.getByRole("button", { name: "入队执行" })).toBeVisible();
  await page.getByRole("button", { name: "入队执行" }).click();

  // 界面先给回执（inline 后台还在飞，queued 即回执口径的「已入队」）
  await expect(page.getByText("已入队 3 条独立执行")).toBeVisible();
  expect(posts).toHaveLength(1);
  expect(posts[0].url).toContain(`/ui-suites/${s.id}/run`);
  expect(posts[0].body.project_id).toBe(projectId);
  expect(posts[0].body.suite_id).toBe(s.id);
  // 环境不在这里选：body 里连 env_id 键都不许出现（出现=界面之外藏了一个会撒谎的缺省）
  expect("env_id" in posts[0].body).toBe(false);

  // 库里：恰好 3 行 ui_case 记录，subject 对着组内 3 条（组外/别的套件一条都不捎带）
  const expected = new Set([c1.id, c2.id, c3.id]);
  await expect
    .poll(async () => {
      const items = await uiRuns(token, projectId);
      return items.length === 3 && items.every((x) => expected.has(x.subject_id));
    }, { timeout: 30_000 })
    .toBe(true);

  // inline 引擎真执行（asyncio.create_task 后台飞）：三行全部跑到**通过**。
  // 口径为什么是 passed 而不是「离开 queued」：open 步打的是本地靶场健康页，
  // 跑得通是事实——只断「非 queued」等于把「chromium 起不来 / 页面打不开」这种
  // 真执行失败也当成绿（failed 也是非 queued），那条腿就白测了。
  await expect
    .poll(async () => (await uiRuns(token, projectId)).filter((x) => x.status === "passed").length,
      { timeout: 90_000 })
    .toBe(3);
});

test("② 停用不炸整批：逐条进 failed，界面上是逐条原话不是概括成功，库里行数与 enqueued 相等", async ({ page }) => {
  test.setTimeout(180_000);
  const { token, projectId } = await seedProject(page, "g04-partial");
  const s = await mkSuite(token, projectId, "乙组");
  await mkCase(token, projectId, "乙1", s.id);
  await mkCase(token, projectId, "乙2", s.id);
  const off = await mkCase(token, projectId, "乙停", s.id);
  expect((await asUser(token, "patch", "ui-cases/" + off.id, {
    data: { project_id: projectId, case_id: off.id, enabled: false },
  })).status).toBe(200);

  await page.goto(APP + "/#/ui/suites");
  await parkBallAway(page);
  const row = page.getByRole("row").filter({ hasText: "乙组" });
  // 徽标数到 3：口径是「组内未回收且可见」，停用不是回收，它仍被数
  // （suite_services.py:292 明写「enabled=False 的用例照常计入 case_count、执行时以 failed 逐条现形」）。
  // 这一腿量的正是这对错位：徽标 3、入队 2、没投出去的那条在回执里点名，而不是在徽标里被藏掉。
  await expect(row.getByTestId("ui-suite-case-count")).toHaveText("3");
  await row.getByTestId("ui-suite-row-actions-more").click();
  await clickMenuItem(page, "ui-suite-row-run-" + s.id);
  // 确认框也按 3 报——它说的是「这一刻组内可见的用例」，不是「跑得动的用例」
  await expect(page.getByTestId("ui-suite-run-confirm")).toContainText("启 3 条独立执行");
  await page.getByRole("button", { name: "入队执行" }).click();

  // 有 failed 就绝不报「成功」：warning 模态逐条列后端原话
  const failed = page.getByTestId("ui-suite-run-failed");
  await expect(failed).toBeVisible();
  await expect(failed).toContainText("UI 用例已停用，不能执行（先启用再跑）");
  await expect(failed).toContainText("已入队的 2 条照常执行");
  await expect(page.getByText("已入队 3 条独立执行")).toHaveCount(0);

  // 库里事实：只有 2 行（停用的那条零记录）
  const items = await uiRuns(token, projectId);
  expect(items).toHaveLength(2);
  const subjects = new Set(items.map((x) => x.subject_id));
  expect(subjects.has(off.id)).toBe(false);

  // 回执那句「已入队的 2 条照常执行」不是安慰话：这 2 行得真跑到通过。
  // 不量这一步，「不炸整批」只证明了没崩，没证明剩下的真在跑。
  await expect
    .poll(async () => (await uiRuns(token, projectId)).filter((x) => x.status === "passed").length,
      { timeout: 90_000 })
    .toBe(2);
});

test("③ 空组是死按钮：点了要给解释，不该发出请求；组里一进一出按钮跟着活", async ({ page }) => {
  test.setTimeout(120_000);
  const { token, projectId } = await seedProject(page, "g04-empty");
  const s = await mkSuite(token, projectId, "空组");

  await page.goto(APP + "/#/ui/suites");
  await parkBallAway(page);
  const row = page.getByRole("row").filter({ hasText: "空组" });
  await row.getByTestId("ui-suite-row-actions-more").click();
  const item = menuItem(page, "ui-suite-row-run-" + s.id);
  await expect(item).toBeVisible(); // 入口在（隐藏不是禁用），但点不动
  await expect(item).toHaveClass(/ant-dropdown-menu-item-disabled/);
  // Tooltip 要 hover 到禁用项上才现身：说清「为什么点不动」而不是悄悄收掉入口
  await item.hover();
  await expect(page.getByText("这个套件里现在没有可见的用例")).toBeVisible();

  // 编进一条 → 刷新 → 按钮活了；再移出 → 刷新 → 又死回去（case_count 与名单同源同谓词）
  const c = await mkCase(token, projectId, "空组员", s.id);
  await page.reload();
  await page.getByRole("row").filter({ hasText: "空组" })
    .getByTestId("ui-suite-row-actions-more").click();
  await expect(page.getByTestId("ui-suite-row-run-" + s.id)).toBeVisible();
  await clickMenuItem(page, "ui-suite-row-run-" + s.id);
  await page.getByRole("button", { name: "入队执行" }).click();
  await expect(page.getByText("已入队 1 条独立执行")).toBeVisible();

  expect((await asUser(token, "patch", "ui-cases/" + c.id, {
    data: { project_id: projectId, case_id: c.id, suite_id: null, suite_set: true },
  })).status).toBe(200);
  await page.reload();
  const row2 = page.getByRole("row").filter({ hasText: "空组" });
  await expect(row2.getByTestId("ui-suite-case-count")).toHaveText("0");
  await row2.getByTestId("ui-suite-row-actions-more").click();
  await expect(menuItem(page, "ui-suite-row-run-" + s.id)).toHaveClass(/ant-dropdown-menu-item-disabled/);
});

test("④ 回收站里的套件：UI 没有执行入口，API 硬闯 409 且原话上屏、零投递", async ({ page }) => {
  test.setTimeout(120_000);
  const { token, projectId } = await seedProject(page, "g04-recycled");
  const s = await mkSuite(token, projectId, "要回收");
  await mkCase(token, projectId, "组员", s.id);
  expect((await asUser(token, "post", `ui-suites/${s.id}/delete`, {
    data: { project_id: projectId },
  })).status).toBe(200);

  await page.goto(APP + "/#/ui/suites");
  await parkBallAway(page);
  await page.getByTestId("ui-suite-recycled").click();
  const row = page.getByRole("row").filter({ hasText: "要回收" });
  await expect(row).toBeVisible();
  // 回收行的行操作只有 恢复/彻底删除——「执行这组」整项不渲染（回收是「暂时不看」不是「能跑」）
  await expect(row.getByTestId("ui-suite-restore")).toBeVisible();
  await row.getByTestId("ui-suite-row-actions-more").click();
  await expect(page.getByTestId("ui-suite-row-run-" + s.id)).toHaveCount(0);
  await page.keyboard.press("Escape");

  // 老链接/API 硬闯：409 不是 404（数据在回收站，把可修复的状态说成不存在是谎）
  const hard = await asUser(token, "post", `ui-suites/${s.id}/run`, {
    data: { project_id: projectId, suite_id: s.id },
  });
  expect(hard.status).toBe(409);
  expect(JSON.stringify(hard.body)).toContain("回收站里的套件不能跑");
  expect(await uiRuns(token, projectId)).toHaveLength(0);
});

test("⑤ READONLY：行操作整块不渲染，API 直打 403 点名 ui:case:run", async ({ page }) => {
  test.setTimeout(120_000);
  // 数据必须落在**成员所在的那个项目**里：seedMember 会另起一个项目（它的契约是
  // "给我一个角色，我还你一个干净项目"），拿它配 seedProject 的数据来量只读，
  // 量到的是「空表」而不是「读得到、动不了」——首轮实测就是这么空的。
  // 同 uiCase.spec.mjs ⑥ 的形状：管理员建项目造数据 → 挂 READONLY → 换成他的身份。
  const { token: adminToken, projectId } = await seedProject(page, "g04-ro");
  const s = await mkSuite(adminToken, projectId, "只读组");
  await mkCase(adminToken, projectId, "只读组员", s.id);

  const acct = "g04ro_" + Date.now().toString(36).slice(-5);
  const u = await asUser(adminToken, "post", "system/users", {
    data: { account: acct, name: "只读成员", password: "Member@123" },
  });
  expect(u.status).toBe(201);
  expect((await asUser(adminToken, "put", `projects/${projectId}/members/${u.body.id}`, {
    data: { role_code: "READONLY" },
  })).ok).toBe(true);
  // 成员身份自己登录，项目取**他视角**那一份（my_perms 由服务端下发，按钮显隐跟它走）
  const ctx = await request.newContext({ baseURL: BASE + "/" });
  const lr = await ctx.post("auth/login", { data: { account: acct, password: "Member@123" } });
  expect(lr.ok()).toBeTruthy();
  const roToken = (await lr.json()).token;
  const pv = await ctx.get("projects/" + projectId, { headers: { Authorization: "Bearer " + roToken } });
  expect(pv.ok()).toBeTruthy();
  const roProject = await pv.json();
  await ctx.dispose();
  await page.addInitScript(([tk, pj]) => {
    localStorage.setItem("tp_token", tk);
    localStorage.setItem("tp_project", JSON.stringify(pj));
  }, [roToken, roProject]);

  await page.goto(APP + "/#/ui/suites");
  await expect(page.getByTestId("page-ui-suites")).toBeVisible();
  const row = page.getByRole("row").filter({ hasText: "只读组" });
  await expect(row.getByTestId("ui-suite-case-count")).toHaveText("1"); // 读得到
  // *:read 兜不住 ui:case:run：整块 ⋯ 都不该存在（无权限位不渲染，不是 disabled）
  await expect(row.getByTestId("ui-suite-row-actions")).toHaveCount(0);

  const r = await asUser(roToken, "post", `ui-suites/${s.id}/run`, {
    data: { project_id: projectId, suite_id: s.id },
  });
  expect(r.status).toBe(403);
  expect(JSON.stringify(r.body)).toContain("ui:case:run");
});

test("⑥ 徽标就是取景器：点数字跳到用例页并真按这个套件切片（G04 ①-a/①-b 的跨页那一跳）", async ({ page }) => {
  test.setTimeout(120_000);
  const { token, projectId } = await seedProject(page, "g04-deeplink");
  const s = await mkSuite(token, projectId, "取景组");
  await mkCase(token, projectId, "组内在", s.id);
  await mkCase(token, projectId, "组外在", null);

  await page.goto(APP + "/#/ui/suites");
  await parkBallAway(page);
  const row = page.getByRole("row").filter({ hasText: "取景组" });
  await expect(row.getByTestId("ui-suite-case-count")).toHaveText("1");

  // 这一跳两侧各自有 jsdom 腿（生产者 uiSuites.test.tsx / 消费者 uiCases.test.tsx
  // 的 renderAt），**没有任何一条腿真跳过**：路由名写错、参数名写错、消费端读的不是
  // 那个键，两侧的单测都照样绿，人一点却是死链。
  await row.getByTestId("ui-suite-cases-" + s.id).click();
  await expect(page).toHaveURL(new RegExp("#/ui/cases\\?suite=" + s.id));
  await expect(page.getByTestId("page-ui-cases")).toBeVisible();

  // 落到用例页后必须是「真按这个套件筛过」：表里只剩组内那条，组外那条不露面。
  const kept = page.getByRole("row").filter({ hasText: "组内在" });
  await expect(kept).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "组外在" })).toHaveCount(0);
  // 筛选条也得亮着并说出这个套件——地址变了但筛选条还空着，就是「链接生效」的假话。
  const select = page.getByTestId("ui-case-filter-suite");
  await expect(select).toContainText("取景组");
  // URL 是界面的投影而不是另一份真相：清掉筛选，地址里的 suite 必须跟着消失。
  await select.hover(); // antd 的 ✕ 只在 hover 时现身
  await select.locator(".ant-select-clear").click();
  await expect(page).not.toHaveURL(/suite=/);
});

test("⑦ 「未编组」上线的是 suite_unfiled_only=true，哨兵 __unfiled__ 一个字都不许上线", async ({ page }) => {
  test.setTimeout(120_000);
  const { token, projectId } = await seedProject(page, "g04-unfiled");
  const s = await mkSuite(token, projectId, "有组组");
  await mkCase(token, projectId, "编了组的", s.id);
  const free = await mkCase(token, projectId, "没编组的", null);

  const gets = [];
  page.on("request", (rq) => {
    if (rq.method() === "GET" && rq.url().includes("/ui-cases")) gets.push(rq.url());
  });

  await page.goto(APP + "/#/ui/cases?suite=__unfiled__");
  await expect(page.getByTestId("page-ui-cases")).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "没编组的" })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "编了组的" })).toHaveCount(0);

  // 界面上的保留字只是界面态：任何一条真上线的 GET 都不许带它（带了 = 后端把
  // 它当字面 id 查，等值谓词查不到任何行，于是筛选条亮着、空表说「没有」）。
  expect(gets.length).toBeGreaterThan(0);
  expect(gets.some((u) => u.includes("__unfiled__"))).toBe(false);
  expect(gets.some((u) => u.includes("suite_unfiled_only=true"))).toBe(true);
  // 服务端真按这条谓词切片（不是前端筛的）：直连后端拿同一条用例id
  const r = await asUser(token, "get",
    `ui-cases?project_id=${projectId}&suite_unfiled_only=true&size=100`);
  expect(r.status).toBe(200);
  expect(r.body.items.map((x) => x.id)).toContain(free.id);
});

test("⑧ 深链指向查无此套件的 id：坦白而不是静默清空，清掉后地址与请求一起瘦", async ({ page }) => {
  test.setTimeout(120_000);
  await seedProject(page, "g04-ghost");
  const ghost = "7f0c1a9e-2b3d-4e5f-8a1b-2c3d4e5f6a7b";

  // 这一腿把 §L32 挂账的「ghost-Suite 只有桩级证据」变成真浏览器证据：
  // 老链接/别人分享的 id 过期了，界面不许演「筛完了，一条没有」，要说出认不出这个套件。
  const gets = [];
  page.on("request", (rq) => {
    if (rq.method() === "GET" && rq.url().includes("/ui-cases")) gets.push(rq.url());
  });
  await page.goto(APP + "/#/ui/cases?suite=" + ghost);
  await expect(page.getByTestId("page-ui-cases")).toBeVisible();
  const alert = page.getByTestId("ui-case-suite-missing");
  await expect(alert).toBeVisible();
  await expect(alert).toContainText(ghost.slice(0, 8));

  // 一键清除之后：地址瘦回去、Alert 消失、**新发出去的请求**不再带这个 id。
  // 为什么要"新发的"：只看"现在没有带 ghost 的请求"是恒真的（清除前那些带 ghost 的
  // 请求本来就只在首屏那几条里，不重新数一遍，清除没重新取数也照样绿）。
  const before = gets.length;
  await page.getByTestId("ui-case-suite-missing-clear").click();
  await expect(page).not.toHaveURL(/suite=/);
  await expect(alert).toHaveCount(0);
  await expect
    .poll(() => gets.length > before && !gets.slice(before).some((u) => u.includes(ghost)))
    .toBe(true);
});

test("⑨ 跑完的结论回到用例行上：「未运行」→「通过」是同一次执行的终态回写", async ({ page }) => {
  test.setTimeout(180_000);
  const { token, projectId } = await seedProject(page, "g04-lastresult");
  const s = await mkSuite(token, projectId, "回写组");
  const c = await mkCase(token, projectId, "回写1", s.id);

  // 起跑前：这一列必须是「未运行」。不量这个前置态，下面的「通过」就只是
  // 「页面上恰好有这两个字」——列永远显示「通过」的 bug 也能绿。
  await page.goto(APP + "/#/ui/cases");
  await parkBallAway(page);
  const caseRow = page.getByRole("row").filter({ hasText: "回写1" });
  await expect(caseRow.getByTestId("ui-case-row-name")).toBeVisible();
  await expect(caseRow.getByText("未运行")).toHaveCount(1);

  // 从套件页发起（执行入口只有这一个），等库里到终态
  await page.goto(APP + "/#/ui/suites");
  const suiteRow = page.getByRole("row").filter({ hasText: "回写组" });
  await suiteRow.getByTestId("ui-suite-row-actions-more").click();
  await clickMenuItem(page, "ui-suite-row-run-" + s.id);
  await page.getByRole("button", { name: "入队执行" }).click();
  await expect
    .poll(async () => (await uiRuns(token, projectId))
      .filter((x) => x.subject_id === c.id && x.status === "passed").length,
    { timeout: 90_000 })
    .toBe(1);

  // 回读列表：冗余列 last_run_status（debug_services.py:483-487 的终态回写）
  // 经 UI 渲染成人话「通过」。这一跳是"执行域写的列 → 用例域读出来"的接缝，
  // jsdom 那侧永远只能验桩，所以真浏览器证据只能长在这里。
  await page.goto(APP + "/#/ui/cases");
  const after = page.getByRole("row").filter({ hasText: "回写1" });
  await expect(after.getByText("通过")).toHaveCount(1);
  await expect(after.getByText("未运行")).toHaveCount(0);
});
