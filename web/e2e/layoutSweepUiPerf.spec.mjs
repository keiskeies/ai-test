// layoutSweepUiPerf.spec.mjs —— §L44 表格版式尺四页：UI 元素库 / UI 用例 / 性能用例 / 性能报告。
//
// 量什么：三档视口（layoutRulers.mjs:12 TIERS = 1680/1440/1280）下这 4 张列表页——
// 横向溢出 0px、首屏可见列 ≤8、单元格不竖排、表头不竖排。硬档（rows>0 分母、溢出尺
// +300 正对照、竖排尺 10px 盒自证、列数>0、工具栏 40px 自证）全部由 sweep() 内部执行
// （layoutRulers.mjs:188-247），本文件只负责两件事：**把分母喂进去**、**说清每页第一张
// .ant-table-content 是不是要量的那张**（measure() 只读全页第一张，layoutRulers.mjs:37）。
//
// ┌──────────┬─────────────────────────┬───────────────────────────┬──────────────────────────────────┐
// │ 页       │ 路由                    │ 根 testId                 │ rows>0 的分母（播种端点）        │
// ├──────────┼─────────────────────────┼───────────────────────────┼──────────────────────────────────┤
// │ UI 元素  │ /#/ui/elements          │ page-ui-elements          │ POST /ui-elements（201，         │
// │          │                         │ （uiElements.tsx:782）    │ element_services.py:256）×3      │
// │ UI 用例  │ /#/ui/cases             │ page-ui-cases             │ POST /ui-suites（201，           │
// │          │                         │ （uiCases.tsx:1000）      │ suite_services.py:124）+         │
// │          │                         │                           │ POST /ui-cases（201，            │
// │          │                         │                           │ case_services.py:486）×3         │
// │ 性能用例 │ /#/performance-cases    │ page-performance-cases    │ POST /performance-cases          │
// │          │                         │ （performanceCases.tsx:541）│ （201，services.py:416）×1     │
// │ 性能报告 │ /#/performance-reports  │ page-performance-reports  │ POST /performance-cases/         │
// │          │                         │ （performanceReports.tsx:325）│ {id}/run（services.py:723，   │
// │          │                         │                           │ 同步落终态，见下「同步执行」）×1 │
// └──────────┴─────────────────────────┴───────────────────────────┴──────────────────────────────────┘
//
// 路由字面量的出处：App.tsx:228/229/255/260（path "ui/elements"、"ui/cases"、
// "performance-cases"、"performance-reports"）；应用挂 HashRouter（本仓 e2e 一律
// `APP + "/#/…"`，layoutParity.spec.mjs:91-95 同款）。
//
// 取数口径（每页「列表读的是哪条 GET」）：
// - /#/ui/elements：GET /ui-elements（api/ui.ts:102，页面查询在 uiElements.tsx:195——
//   正常视图不带 recycled 参数，播种的 3 条都在默认视图里）。
// - /#/ui/cases：GET /ui-cases（api/ui.ts:135，页面 uiCases.tsx:270；默认视图不带
//   module_id/suite_id/unfiled 过滤——三轴守卫 uiCases.tsx:255-261 未选时键根本不发）。
// - /#/performance-cases：GET /performance-cases（api/performance.ts:313）。
// - /#/performance-reports：GET /performance-runs 游标循环拉全量后按 created_at 倒排
//   （performanceReports.tsx:154-171 → perfApi.runs api/performance.ts:340）。
//   状态码口径：全部从 backend/app/modules/*/services|*_services.py 的
//   @service(http={…, "status": 201}) 引，router 层没有显式状态码。
//
// # 「第一张 .ant-table-content 是不是要量的那张」——逐页排查过全部表挂载点
// - ui/elements：全页唯一 AdminTable（uiElements.tsx:483，grep "<Table" 全文件 0 命中）；
//   新建/编辑抽屉 destroyOnHidden（uiElements.tsx:755），没点开不在 DOM；左侧模块树
//   src/api/ModuleTree.tsx 是 antd Tree，零 Table/零 Tabs（uiElements.tsx 全文无 Tabs import）。
// - ui/cases：全页唯一 AdminTable（uiCases.tsx:776，grep "<Table" 0 命中）；ModuleTree 同上。
// - performance-cases：全页唯一 AdminTable（performanceCases.tsx:389）；PerfCreateTabs 的
//   Tabs（performance/PerfCreateTabs.tsx:501）只在新建弹窗 open={createOpen}
//   （performanceCases.tsx:135/508）里挂，干净 goto 后不在 DOM。
// - performance-reports：主列表 AdminTable（performanceReports.tsx:299）是全页第一张；
//   另一张 <Table>（:121）在 CompareModal 内，而 CompareModal 只在选中两行点「对比」后
//   才渲染（performanceReports.tsx:318 `compareIds && <CompareModal …>`，ModalShell open
//   恒真但挂载受 :318 短路控制）——干净 goto 后 DOM 里只有主列表一张表。
//
// # 同步执行：性能报告的分母为什么 POST run 之后就是终态
// perf 的执行腿是同步 in-process 的（services.py:720-739，perfChain.spec.mjs:12-16 已证并
// 依赖过同一事实）：POST /performance-cases/{id}/run 阻塞 duration 秒、落库即终态、没有
// queued 中间态，e2e 的 webServer 不需要 Celery。靶场 = 第二个 webServer
// （scripts/target_app.py，:9999，playwright.config.ts 起）；时长取 1s 下限（perfChain.spec.mjs:12，
// 体形夹具在 :61-64）。
// 即便如此仍对 GET /performance-runs 上 expect.poll 兜一层底（异步投影不 sleep）。
//
// # 接口页 MOCK 签（/#/api 详情抽屉里的 Mock 表）：诚实跳过，本文件不量，待业主裁定
// 不是「没试」，是读码后判定**量了必是假绿**：
// 1) MOCK 签确实可达——行点开详情抽屉（api.tsx:1510 DrawerShell，destroyOnHidden size="xl"，
//    未传 getContainer ⇒ antd Drawer 默认 portal 到 document.body，排在 #root 之后），
//    抽屉内 MOCK 按钮 data-testid="detail-tab-mock"（api.tsx:1828）置 tab="mock"，
//    随后渲染 data-testid="detail-mock" 的 ApiMockTab（api.tsx:1951-1952），
//    其表为 AdminTable testId="apimock-table"（pages/api/ApiMockTab.tsx:299）。
// 2) 但 measure() 读的是**全页第一个** document.querySelector(".ant-table-content")
//    （layoutRulers.mjs:37），工具栏尺读的第一个 .tp-panel-toolbar/.tp-filterbar
//    （layoutRulers.mjs:116/131）——抽屉里的表排在 body 末尾，两个 first-match 都会落在
//    **抽屉底下那张 /#/api 接口定义列表**上。sweep 会记录一组「描述错了对象」的读数
//    并以 apimock 的名义出表，这正是尺子纪律禁的冒名/假绿。layoutRulers 不许改，
//    按任务口径「不要硬凑、不要改源码」→ 标注诚实跳过。
// 3) /#/api 那张底表本身不是漏网：layoutParity.spec.mjs:91 已把它作为基线扫过。
//    若业主裁定要量 Mock 表，需要 ruler 侧支持作用域限定（如 measure(page, scope) 传
//    抽屉容器）或给 ApiMockTab 的表单独提供首表判定——那是 layoutRulers/页面的源码改动，
//    不在本文件权限内。
//
// # 播种唯一性：seedProject 每 run 新项目（helpers.mjs:9），项目内唯一约束
//   （ui_element (project_id,name) models.py:51、ui_case models.py:98、ui_suite models.py:83）
//   跨 run 不冲突；本轮每表只投 3 条，跨 run 累积只会让表更宽，不会撞唯一键。
// # 名字 ≥6 字的口径沿袭 layoutParity.spec.mjs:242（竖排尺自证要找整段无空格 ≥6 字符的
//   格子，layoutRulers.mjs:87-88；时间列 "YYYY-MM-DD HH:mm:ss" 恒满足，名字长是双保险）。
import { expect, test } from "@playwright/test";
// 不 import APP：四页的 goto 全在 sweep() 内部（layoutRulers.mjs:195），本文件不直接导航。
import { asUser, seedProject } from "./helpers.mjs";
import { sweep } from "./layoutRulers.mjs";

// 靶场健康端点：逐字同 perfChain.spec.mjs:20（GET 必 200，断言押在断言上而不是靶场心情上）。
const PERF_URL = "http://127.0.0.1:9999/healthz";

// UI 用例的 steps 夹具：逐字抄 layoutParity.spec.mjs:40 的 openStep（形状被后端验过）。
const openStep = () => [{ id: "u1", type: "open", input: "http://127.0.0.1:9999/healthz" }];

test("§L44 元素库/UI 用例/性能用例/性能报告：三档视口零溢出、首屏 ≤8 列、无文字竖排", async ({ page }) => {
  test.setTimeout(300_000);
  const { token, projectId } = await seedProject(page, "uiperm-量测");

  // ── UI 元素库分母：3 条元素 ────────────────────────────────────────────────
  // 体形逐字对 uiCase.spec.mjs:42 的既有夹具（locator_type "css"，词表
  // LOCATOR_TYPES = id|css|xpath|text|name，ui_test/models.py:29；
  // 字段约束 UiElementCreateIn，ui_test/schemas.py:224-231，project_public 默认 true 不传）。
  for (const [name, locator] of [
    ["登录提交按钮", "#login-submit"],
    ["用户名输入框", "#username"],
    ["验证码展示区", "#captcha-img"],
  ]) {
    const r = await asUser(token, "post", "ui-elements", {
      data: { project_id: projectId, name, locator_type: "css", locator },
    });
    expect(r.status, "UI 元素「" + name + "」播种失败：" + JSON.stringify(r.body)).toBe(201);
  }

  // ── UI 用例分母：套件 + 组内 3 条用例（形状逐字抄 layoutParity.spec.mjs:57-66）──
  const suite = await asUser(token, "post", "ui-suites", {
    data: { project_id: projectId, name: "版式量测组" },
  });
  expect(suite.status, "UI 套件播种失败：" + JSON.stringify(suite.body)).toBe(201);
  for (const n of ["甲", "乙", "丙"]) {
    const r = await asUser(token, "post", "ui-cases", {
      data: {
        project_id: projectId, name: "版式量测用例" + n, priority: "P2",
        steps: openStep(), suite_id: suite.body.id,
      },
    });
    expect(r.status, "UI 用例「版式量测用例" + n + "」播种失败：" + JSON.stringify(r.body)).toBe(201);
  }

  // ── 性能用例分母 + 性能报告分母：1 条用例真跑 1 次 ─────────────────────────
  // 体形逐字抄 perfChain.spec.mjs:61-64（concurrency 1 / duration 1s / timeout 2000，
  // run 会阻塞 duration 秒，别拿大值自虐）。名字带时间戳后缀的做法同 perfChain.spec.mjs:22。
  const caseName = "量测压测-" + Date.now().toString(36);
  const c = await asUser(token, "post", "performance-cases", {
    data: {
      project_id: projectId, name: caseName, method: "GET", url: PERF_URL,
      assertions: [{ type: "status_code", expected: 200 }],
      concurrency: 1, duration_seconds: 1, timeout_ms: 2000,
    },
  });
  expect(c.status, "性能用例播种失败：" + JSON.stringify(c.body)).toBe(201);
  const run = await asUser(token, "post", "performance-cases/" + c.body.id + "/run", {
    data: { project_id: projectId, case_id: c.body.id },
  });
  expect(run.ok, "性能用例真跑失败：" + JSON.stringify(run.body)).toBeTruthy();
  expect(run.body.total_requests, "run 回执 total_requests 应 >0：" + JSON.stringify(run.body))
    .toBeGreaterThan(0);
  // 报告页读的是 GET /performance-runs（游标循环）——同步终态是读码结论，仍用 poll 兜底。
  await expect.poll(async () => {
    const r = await asUser(token, "get", "performance-runs", {
      params: { project_id: projectId, size: 50 },
    });
    return r.ok ? (r.body.items ?? []).length : 0;
  }, { message: "性能报告列表（GET /performance-runs）等不到任何一条 run" }).toBeGreaterThan(0);

  // 四页都不需要 prepare：干净 goto 即到位（头注「第一张表」排查逐条坐实；
  // sweep 的 pages 形状与 prepare 口子见 layoutRulers.mjs:194-200）。
  await sweep(page, [
    { route: "/#/ui/elements", testId: "page-ui-elements", name: "UI 元素" },
    { route: "/#/ui/cases", testId: "page-ui-cases", name: "UI 用例" },
    { route: "/#/performance-cases", testId: "page-performance-cases", name: "性能用例" },
    { route: "/#/performance-reports", testId: "page-performance-reports", name: "性能报告" },
  ], "uiperm");
});
