// layoutSweepTrack.spec.mjs —— §L44 表格版式尺七页量测轨。
//
// 量什么：三档视口 TIERS=[1680,1440,1280]（layoutRulers.mjs:12）下这七张列表页——
//   横向溢出 0px、首屏可见列 ≤8、单元格不竖排、表头不竖排（四条软断言，
//   layoutRulers.mjs:236-241）；硬档 rows>0（:205）/正对照 delta≥250（:217-218）/
//   堆叠哨兵（:219-223）/列数尺（:225-226）/条带哨兵（:229-233）由 sweep 内部断言。
//
// ┌────────────┬──────────────────────┬─────────────────────────┬────────────────────────────┐
// │ 页         │ 路由（App.tsx 行号） │ 根 testId（页面行号）   │ rows>0 的分母（播种端点）  │
// ├────────────┼──────────────────────┼─────────────────────────┼────────────────────────────┤
// │ 缺陷       │ /#/defects（155）    │ page-defects            │ POST /defects（201）       │
// │            │                      │ (defects.tsx:1011)      │ (defect/services.py:385)   │
// │ 测试计划   │ /#/plans（153）      │ page-plans              │ POST /plans（201）         │
// │            │                      │ (plans.tsx:1090)        │ (testplan/services.py:745) │
// │ 用例评审   │ /#/reviews（169）    │ page-case-reviews       │ POST /case-reviews（201）  │
// │            │                      │ (caseReviews.tsx:671)   │ (review/services.py:567)   │
// │ 功能用例   │ /#/functional/cases  │ page-functional-cases   │ POST /functional-cases     │
// │            │  （App.tsx:162）     │ (functionalCases.tsx:   │ （201，functional/         │
// │            │                      │  1664）                 │  services.py:562）         │
// │ 公共用例库 │ /#/public-cases      │ page-public-cases       │ POST /public-libraries     │
// │            │  （App.tsx:267）     │ (publicCases.tsx:295)   │ （201，publiccase/         │
// │            │                      │                         │  services.py:201）         │
// │ 项目版本   │ /#/project-versions  │ page-project-versions   │ POST /project-versions     │
// │            │  （App.tsx:269）     │ (projectVersions.tsx:   │ （201，versioning/         │
// │            │                      │  409）                  │  services.py:181）         │
// │ 版本视图   │ /#/version-view      │ page-version-view       │ ★ 不走 sweep，见下         │
// │            │  （App.tsx:288）     │ (versionView.tsx:192)   │                            │
// └────────────┴──────────────────────┴─────────────────────────┴────────────────────────────┘
// 状态码口径：router 层没有显式状态码（router.py 只是 create_service_router 的通用挂载），
// 全部从 backend/app/modules/*/services.py 的 @service(http={...}) 引（行号如上）。
// 行号以 2026-12-10 工作区为准；caseReviews.tsx 当时有一笔未提交的 narrowCols 收列改动
// （1280 档中文竖排的修复），本文件引它的行号按改动后的工作区数。
//
// # 「第一张 .ant-table-content 是不是要量的那张」——measure() 只读页面第一张表
//   （layoutRulers.mjs:37 querySelector）。逐页排查过全部 <Table>/AdminTable 挂载点：
//   - defects：全页唯一表格在列表主体（defects.tsx:785）；RowDetailDrawer
//     （defects.tsx:937，open={preview !== null} :938；RowDetailDrawer.tsx 全文 "Table"
//     零命中——grep 计数 0）与 DefectFormDrawer（:955，open={formOpen}）、两个
//     ModalShell（:974/:987）全是交互态才开，干净 goto 后不在 DOM。
//   - plans：全页唯一表格是 AdminTable（plans.tsx:1013）；左侧模块树是 antd Tree
//     （Tree 来自 plans.tsx:19 的 antd import），Tree 不渲染 .ant-table-content。
//   - reviews：全页唯一表格在列表主体（caseReviews.tsx:521）；左侧 ModuleTree 是
//     antd Tree（api/ModuleTree.tsx:412 <Tree），不是表。
//   - functional/cases：第一步用例表（functionalCases.tsx:1249）；步骤编辑弹窗里的
//     Table（functionalCases.tsx:322）在 DrawerShell 内且 destroyOnHidden
//     （functionalCases.tsx:291）——没点开就不在 DOM。干净 goto 后第一张 = 用例表。
//   - public-cases：第一步库列表（publicCases.tsx:345）；库内条目表
//     （publicCases.tsx:190）在 LibraryDrawer 里，只在 detailId !== null 才挂
//     （publicCases.tsx:447-448）且 destroyOnHidden（publicCases.tsx:131）。
//     干净 goto 后第一张 = 库列表。
//   - project-versions：全页唯一表格（projectVersions.tsx:301 的 antd Table）。
//
// # 版本视图为什么不进 sweep（业主疑「要带查询参数」——读码后证伪，两个都不是）
//   ① versionView.tsx 全文没有任何 Table/AdminTable：加载态是 antd Spin（:111），
//     数据区是 Descriptions（:118）+ .tp-vv-asset 卡片网格（:138-143，data-testid
//     "vv-asset-"+a.key 由 overview.assets 驱动；key 恒含 api_definition——后端
//     ASSET_META 写死五类，versioning/services.py:34-38，overview 对每类各出一条
//     VersionAssetOut，services.py:168-170）。页面上不存在 .ant-table-content
//     ⇒ measure() 恒 null（layoutRulers.mjs:37-38），sweep 的 rows>0 硬断言（:205-206）
//     必红——这是「尺子失明」，不是版式失败。
//   ② 也没有查询参数要带：页面不读 useSearchParams（versionView.tsx 全文零命中；
//     version_id 只是它往外跳时带的参数，:156 nav(a.route + "?version_id=...")）。
//     进入页自己在 :63-75 拉版本清单并默认选中 latest（或第一条，:68-70），再拉
//     overview（:54）。plain goto 即到位。
//   因此按 layoutParity.spec.mjs:199-208 对 /#/system/dashboard 的同款非表格口径量：
//   parkBallAway + testId 可见 + documentElement 的 scrollWidth ≤ clientWidth。
//
// # 条带哨兵（barCtl：注入 40px 块后容器须长高 ≥35，layoutRulers.mjs:116 选容器、
//   :133-142 注入判据）为什么六页都挂得起来：六页的工具条都在
//   <ListPanel toolbar={...}> 里（defects.tsx:669、plans.tsx:947、caseReviews.tsx:447、
//   functionalCases.tsx:1096、publicCases.tsx:298、projectVersions.tsx:259），
//   ListPanel 只要 toolbar 非空就渲染 .tp-panel-toolbar（ListPanel.tsx:33），且它在
//   DOM 里先于表格——querySelector 拿到的第一个就是它。工具条内部再渲染 .tp-filterbar
//   （ListToolbar.tsx:554 / ui/Toolbar.tsx:18）。左侧模块树（api/ModuleTree.tsx）
//   没有 .tp-filterbar（该类名零命中，它用 tp-modtree-*），不会截胡。
//   .tp-panel-toolbar 是普通块、块级子项排在后面，注入必长高（机制与判据
//   layoutRulers.mjs:124-127 已写明）。
//
// # 堆叠哨兵（stackCtl）为什么六页都不会「尺子没处自证」：它要 tbody 里存在去空白后
//   ≥6 字符的单元格（layoutRulers.mjs:87-88）。六页都有 fmtTime 时间列，形状
//   "YYYY-MM-DD HH:mm[:ss]"（shared/timefmt.ts:60-62），日期段 "2026-07-23" 去空白后
//   10 字符 ≥6——与演示名长无关，行在哨兵就在：defects 名行副行（defects.tsx:833）、
//   plans 起列（plans.tsx:821）、reviews 更新列（caseReviews.tsx:606）、
//   functional 更新列（functionalCases.tsx:1375）、public-cases 库表时间列
//   （publicCases.tsx:387）、project-versions 时间列（projectVersions.tsx:344）。
//
// # 播种的唯一性与可见性口径（本轮全新项目内仍要避开的坑）
//   - plans：同项目 name 唯一（testplan/models.py:50 UniqueConstraint
//     uq_plan_record_project_name），名字带 6 位时间戳后缀；后缀做法沿用
//     layoutParity.spec.mjs:166 的 Date.now().toString(36).slice(-6) 先例。
//   - project-versions：同项目 name 唯一（versioning/models.py:16
//     uq_project_version_name）。先 GET 清单把读路径 _ensure_default 自动补的 v1.0.0
//     逼出来再 POST 带后缀名——「第一次 list 才补、POST 自己不补」这条口径是
//     versionChain.spec.mjs:187-189 的注释钉死的（实跑踩过）。
//   - public-libraries：库名无唯一约束（publiccase/models.py 的 UniqueConstraint 只有
//     授权表 uq_public_case_grant，:68）。列表可见性口径「public 全可见 / restricted
//     需授权 / 自己归属」（publiccase/services.py:159 的 list description）——
//     别的项目的 public 库会常驻我的列表（读数变宽但版式尺照样量）；restricted 只可能
//     归属本项目才出现在列表里，那是别的工具没清场的行——直接判红点名，不静默删
//     （AGENTS.md §4：删不是自己造的数据属破坏性动作）。
//   - defects/reviews/functional-cases：同项目无名称唯一约束（项目内唯一序列是 num），
//     跨 run 只累积背景行；本轮各投 2 条，够 rows>0 与哨兵。
import { test, expect } from "@playwright/test";
import { APP } from "./frontLane.mjs";
import { sweep, TIERS } from "./layoutRulers.mjs";
import { asUser, parkBallAway, seedProject } from "./helpers.mjs";

/** 同毫秒并发时后缀会撞；6 位 36 进制的做法同 layoutParity.spec.mjs:166。 */
const runTag = () => Date.now().toString(36).slice(-6);

test("layoutSweepTrack：§L44 六张列表页三档版式量测 + 版本视图非表格口径补量", async ({ page }) => {
  // 六页 × 三档 sweep + 版本视图三档，300 秒上限；口径同 layoutParity.spec.mjs:43。
  test.setTimeout(300_000);
  const { token, projectId } = await seedProject(page, "g93-量测轨");
  const tag = runTag();

  // —— 缺陷：POST /defects 201（defect/services.py:385）。必填只有 project_id +
  //   title 1-255（defect/schemas.py DefectCreateIn:82-83）；priority 默认 P2（:85）。
  //   体形口径同 notifySubscription.spec.mjs:142-143。
  for (const what of ["登录回归", "导出乱码"]) {
    const res = await asUser(token, "post", "defects", {
      data: { project_id: projectId, title: `量测缺陷 ${what} ${tag}` },
    });
    expect(res.status, `量测缺陷 ${what} 未落库：${JSON.stringify(res.body)}`).toBe(201);
  }

  // —— 测试计划：POST /plans 201（testplan/services.py:745）。必填 project_id +
  //   name 1-200（testplan/schemas.py PlanCreateIn:22-23）。name 同项目唯一
  //   （models.py:50），带后缀。
  for (const what of ["冒烟", "全量"]) {
    const res = await asUser(token, "post", "plans", {
      data: { project_id: projectId, name: `量测计划${what}-${tag}` },
    });
    expect(res.status, `量测计划 ${what} 未落库：${JSON.stringify(res.body)}`).toBe(201);
  }

  // —— 用例评审：POST /case-reviews 201（review/services.py:567）。必填只有 project_id +
  //   name 1-255（review/schemas.py ReviewCreateIn:97/99）；pass_rule 默认 single（:101），
  //   case_ids/reviewer_ids 默认空数组（:105-106）——空评审建得出来（_validate_cases
  //   对空输入直接返回 []，review/services.py:129-130，没有「至少一条用例」的拦截）。
  for (const what of ["需求评审", "回归评审"]) {
    const res = await asUser(token, "post", "case-reviews", {
      data: { project_id: projectId, name: `量测评审 ${what} ${tag}`, pass_rule: "single" },
    });
    expect(res.status, `量测评审 ${what} 未落库：${JSON.stringify(res.body)}`).toBe(201);
  }

  // —— 功能用例：POST /functional-cases 201（functional/services.py:562）。必填
  //   project_id + name 1-255（functional/schemas.py CaseCreateIn:126/128）；priority
  //   默认 P2（:129）。体形同 planChain.spec.mjs:47-51。
  for (const what of ["登录成功", "登出干净"]) {
    const res = await asUser(token, "post", "functional-cases", {
      data: { project_id: projectId, name: `量测用例 ${what} ${tag}`, priority: "P2" },
    });
    expect(res.status, `量测用例 ${what} 未落库：${JSON.stringify(res.body)}`).toBe(201);
  }

  // —— 公共用例库：POST /public-libraries 201（publiccase/services.py:201）。
  //   必填 project_id + name 1-200（publiccase/schemas.py LibraryCreateIn:56-57）；
  //   visibility 显式写 public（:59 的 Literal，默认也是 public，写死防默认漂移）——
  //   保证在我的列表里必现（可见性口径见头注）。
  for (const what of ["接口库", "UI库"]) {
    const res = await asUser(token, "post", "public-libraries", {
      data: { project_id: projectId, name: `量测公共库 ${what} ${tag}`, visibility: "public" },
    });
    expect(res.status, `量测公共库 ${what} 未落库：${JSON.stringify(res.body)}`).toBe(201);
  }
  // 独占性（读数口径自查，不是清场）：本轮两条必在（rows>0 的分母）；restricted 只可能
  // 归属本项目才出现在列表里（可见性口径，publiccase/services.py:159），真出现了就是
  // 别的工具写的行——直接判红并点名，不许静默删（AGENTS.md §4）。
  {
    const list = await asUser(token, "get", "public-libraries", { params: { project_id: projectId } });
    expect(list.status, `公共库清单没读出来：${JSON.stringify(list.body)}`).toBe(200);
    const items = list.body?.items ?? [];
    const mine = items.filter((it) => String(it.name ?? "").includes(tag));
    expect(mine.length, `本轮播种的公共库只认出 ${mine.length} 条（期望 2）`).toBe(2);
    const leaked = items.filter((it) => it.visibility !== "public");
    expect(leaked.map((it) => `${it.name}(${it.visibility})`),
      "列表里混进非 public 的库，本档读数不再可比").toEqual([]);
  }

  // —— 项目版本：先 GET /project-versions（端点 versioning/services.py:130；GET 读路径
  //   的 _ensure_default 自动补 v1.0.0——「第一次 list 才补、POST 不补」是
  //   versionChain.spec.mjs:187-189 钉死的实跑口径），再 POST 一条带后缀名
  //   （POST 201，services.py:181；name 同项目唯一，models.py:16；必填 project_id +
  //   name 1-100，versioning/schemas.py VersionCreateIn:12-13；体形同
  //   versionChain.spec.mjs:25-28）。
  {
    const first = await asUser(token, "get", "project-versions", { params: { project_id: projectId } });
    expect(first.status, `版本清单没读出来：${JSON.stringify(first.body)}`).toBe(200);
    // v1.0.0 兜底用 poll 等而不是 sleep；15 秒窗同 sweep rows>0 的 poll 窗
    // （layoutRulers.mjs:205）。断言体同 versionChain.spec.mjs:192。
    await expect.poll(async () => {
      const again = await asUser(token, "get", "project-versions", { params: { project_id: projectId } });
      return (again.body?.items ?? []).some((v) => v.name === "v1.0.0");
    }, { timeout: 15_000, message: "读路径的 v1.0.0 兜底没出现" }).toBe(true);
    const res = await asUser(token, "post", "project-versions", {
      data: { project_id: projectId, name: `量测版本-${tag}` },
    });
    expect(res.status, `量测版本未落库：${JSON.stringify(res.body)}`).toBe(201);
  }

  // 六页全部 plain goto（不挂 prepare）：表都在首个视图里。defects/functional-cases
  // 虽然 import 了 useSearchParams，但都是「交互后回写/进场口径」而非必需参数——
  // defects.tsx:425 的 detail 只在 openPreview 后才有值；functionalCases.tsx:459 的
  // version_id 是版本视图页跳转带的筛选用口径（:449-450 注释自证），空 URL = 不筛、
  // 列表全量。其余四页 useSearchParams 零命中。
  // 路由字面量带 /#/ 前缀（hash 路由；APP 唯一来源 frontLane.mjs:33）。
  await sweep(page, [
    { route: "/#/defects", testId: "page-defects", name: "缺陷列表" },
    { route: "/#/plans", testId: "page-plans", name: "测试计划" },
    { route: "/#/reviews", testId: "page-case-reviews", name: "用例评审" },
    { route: "/#/functional/cases", testId: "page-functional-cases", name: "功能用例" },
    { route: "/#/public-cases", testId: "page-public-cases", name: "公共用例库" },
    { route: "/#/project-versions", testId: "page-project-versions", name: "项目版本" },
  ], "§L44 六页量测轨");

  // —— 版本视图：无表格（头注①②），按 layoutParity.spec.mjs:199-208 对 dashboard 的
  //   非表格口径补量：parkBallAway（悬浮球会盖读数，:200 同纪律）→ testId 可见
  //   （:201 同款裸 toBeVisible）→ 文档级 scrollWidth ≤ clientWidth（:203-208 同款
  //   判据与失败消息形状）。档位直接 import sweep 同一份 TIERS（layoutRulers.mjs:12），
  //   不另抄一遍数字；高度 900 = sweep setViewportSize 的高度（layoutRulers.mjs:193）。
  //   数据到位判据：vv-asset-api_definition 可见 = overview 已落地、走出 Spin
  //   （versionView.tsx:110-114 加载态、:138-143 卡片；卡恒在的依据是后端 ASSET_META
  //   写死五类，见头注①；versionChain.spec.mjs:134 对同一元素也是裸 toBeVisible）。
  for (const width of TIERS) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(APP + "/#/version-view");
    await parkBallAway(page);
    await expect(page.getByTestId("page-version-view")).toBeVisible();
    await expect(page.getByTestId("vv-asset-api_definition")).toBeVisible();
    const vv = await page.evaluate(() => ({
      client: document.documentElement.clientWidth,
      scroll: document.documentElement.scrollWidth,
    }));
    expect(vv.scroll, `版本视图撑出文档横向滚动：${vv.scroll} > ${vv.client}`)
      .toBeLessThanOrEqual(vv.client);
  }
});
