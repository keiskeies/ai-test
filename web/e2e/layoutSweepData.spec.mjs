// 表格版式尺·数据面轮：§L39 欠账里的 6 张列表页 + /#/api MOCK 签抽屉里的绑定规则表，
// 用 layoutRulers.sweep 三档视口量
// （TIERS=[1680,1440,1280]，layoutRulers.mjs:12）。尺子纪律（分母非空、每条尺已知量
// 自证、读数在 finally 出）见 layoutRulers.mjs 头注与 layoutParity.spec.mjs 头注，不重抄。
//
// measure 只读 DOM 里**第一张** .ant-table-content（layoutRulers.mjs:37）——播错表的
// 种子等于没播，所以每页先钉死"第一张表是哪张"，再对着它播种。
//
// · /#/datasets（App.tsx:150，page-datasets 根 datasets.tsx:361）
//   第一张表 = 左列数据集列表（AdminTable datasets.tsx:222）。右列编辑器只在
//   sel !== null 才挂（datasets.tsx:267 三元；sel 初值 null :46，只在 open/粘贴时改
//   :75-77/:83）⇒ plain goto 时首表必是左列表。
//   分母：POST /datasets ×3。页面谓词 GET /datasets?project_id（项目内列表）。
//   201（case_services.py data_set_create 装饰器 "status": 201）；name 项目内唯一否则
//   409（同函数 dup 查询）；rows 每行长度必须 = 列数否则 422（_validate_table）⇒
//   播种行 3 列 3 格。seedProject 每轮新项目 ⇒ 项目内名不跨轮撞。
//
// · /#/files（App.tsx:171，page-files 根 files.tsx:399）
//   第一张表 = 右侧文件列表（AdminTable files.tsx:299）。左列是 Card+ModuleTree
//   （files.tsx:245-246；ModuleTree.tsx 里没有任何 <Table>，grep 实证）⇒ 树不是表。
//   分母：POST /files/upload multipart 一条（filelib/routes.py:55-63，Form
//   project_id/name + File file，裸 APIRouter 默认回 200）。空字节 422 empty_file
//   （routes.py:79-80）⇒ buffer 必须非空。页面默认 selected=null（files.tsx:139）
//   ⇒ 列表不带 folder_id，file_list 不加目录谓词（filelib/services.py:404-407），
//   未归档文件全在列（status 谓词 :403）。文件名无唯一约束 ⇒ 无 409 面。
//
// · /#/task-center（App.tsx:173，page-task-center 根 taskCenter.tsx:620）
//   第一张表 = 页面上唯一的 AdminTable（taskCenter.tsx:498；统计条/保留期区无表）。
//   分母：insertRunDirect 直插 run_record 一条，status="queued"。为什么不用真跑：
//   页面默认 state="active"（taskCenter.tsx:71），后端 active 白名单
//   ACTIVE=("queued","running")（taskcenter/services.py:91，查询 :194-195），
//   inline 真跑秒到终态、默认视图看不见 ⇒ 要么直插排队行（e2e 无 worker 认领，
//   恒留在运行中视图，免 prepare），要么 prepare 切「已结束」。取前者。
//   queued 行的 Redis 位次查询在 Redis 不可用时如实降级（services.py
//   _queue_positions 的 try/except），列表照出。直插先例 runs.spec.mjs:166-170；
//   status 覆盖见 helpers.mjs INSERT_RUN_PY（spec.get("status","passed")）。
//   run 是项目内行、每轮新项目 ⇒ 跨轮无干扰；e2e 库 append-only，runs.spec 同款
//   不清理先例。
//
// · /#/schedules（App.tsx:253，page-schedules 根 schedules.tsx:1104）
//   第一张表 = 页面上唯一的 AdminTable（schedules.tsx:1049）。
//   分母：POST /schedule-tasks ×2 → 201（schedule/service.py 装饰器 "status": 201）。
//   subject_type 只验白名单（service.py _check_subject_type）、subject_id 存期不验
//   存在（notifyChannel.spec.mjs:217 同口径注释「subject 只校验类型，id 存期不校验」）
//   ⇒ scenario + 假 id 即可；cron "0 3 * * *" 是既有播种先例（notifyChannel.spec.mjs:222）。
//   主体列查不到名字时画「Tag + 截断 id」（schedules.tsx:932-949），不是留白——
//   主体格照样给得出 ≥6 字文本，竖排尺有处自证。项目内表，无全局唯一。
//
// · /#/mock（App.tsx:179，page-mock 根 mock.tsx:465）
//   第一张表 = 服务表（AdminTable mock.tsx:258，页面第一张 ListPanel 内）。规则表
//   只在 current 非空才挂（mock.tsx:345 `{current && ...}`），而 load() 自动选中
//   第一个服务（mock.tsx:217）⇒ 播一个服务两张表都有行。
//   分母：POST /mock-services 一条 → 201（mock/services.py:182；名称项目内唯一
//   否则 409 :189）+ POST /mock-rules 一条 → 201（:276。RuleCreateIn 缺省
//   method=GET/match_type=exact/status_code=200，mock/schemas.py:105-118；
//   path 非 regex 必须 / 开头 :121-123）。
//
// · /#/notify/channels（App.tsx:251，page-notify-channels 根 notifyChannels.tsx:648）
//   第一张表 = 页面上唯一的 AdminTable（notifyChannels.tsx:518）。
//   分母：POST /notify-channels 一条 → 201（notify/service.py:102）。
//   **name 全局唯一否则 409**（service.py:109-110 的查重；表无 project_id，列表
//   平台级不分项目——notifyChannel.spec.mjs 头注③）⇒ 名称带 Date.now() 后缀
//   （notifyChannel.spec.mjs:23 同款先例）。config.url 用 e2e 靶场 :9999 的 302
//   端点字面量（notifyChannel.spec.mjs:21 OK_URL 同源；本轮只建不点「测试发送」）。
//   平台级资源 ⇒ sweep 完自删：notifyChannel.spec.mjs 头注③「不给共享 e2e 库留垃圾」+
//   layoutParity.spec.mjs:305-313 平台行自删先例。删除被引用才 409
//   （service.py notify_channel_delete 的 _schedule_refs 闸），本轮渠道 id 是新生成
//   UUID，不可能被任何任务引用。
//
// · /#/api MOCK 签（详情抽屉里的绑定规则表，testId=apimock-table）：量，且必须 scoped 量
//   归属裁定（2026-12-10，leader）：layoutSweepUiPerf.spec.mjs 头注当时按「layoutRulers
//   不许改」判它诚实跳过；量不量的口径归我定——这条腿首跑就抓到真页病：七列定宽 952
//   （ApiMockTab.tsx 200+110+64+72+130+280+96）+「名称」不定宽，装进 xl 抽屉
//   （DrawerShell.tsx:21 定 1000，body padding 20×2 :42）内容宽 960 后 auto 布局把只剩
//   的 8px 全给名称列 ⇒ 8 字名竖成 8 行（stacked=1）、表头「名称」竖排（wrapped=1），
//   三档全红。修法：八列全定宽合计 950 + 长文本 word-break:break-all（见该文件注释）。
//   配套给 layoutRulers 加了可选 scope（补丁③，默认路径逐字不变，layoutParity 基线不动）。
//   第一张表：prepare 开抽屉+切 MOCK 签后，drawer body 里只有 ListPanel 这一张 AdminTable
//   （mockBindingApi 取数后渲染；BoundRuleModal destroyOnHidden 未开不在 DOM）⇒ scope
//   ".ant-drawer-body" 的 first-match 必是 apimock-table。tab 条件渲染互斥（api.tsx:1848/
//   1913/1922/1950），其它签的表不在 DOM。
//   分母：POST /api-definitions 一条（201，closeout.spec.mjs:44 同款 REQ 形状）+
//   POST /mock-rules-for-definition 一条（api_binding_services.py:74 的创建入参 =
//   RuleCreateIn 全字段 + api_definition_id 必填；service_id 显式给，复用上面
//   版式服务甲乙）。抽屉里 200+ 张接口表时按名称定位行再点主操作「详情」
//   （api.tsx:1102-1103 testId=api-detail）。
//
// 名字一律 ≥6 字：竖排尺自证要在真格子里找 ≥6 非空格字符的 td（layoutRulers.mjs:87-88；
// 同口径注释 layoutParity.spec.mjs:242-243）。
import { expect, test } from "@playwright/test";
import { asUser, insertRunDirect, seedProject } from "./helpers.mjs";
import { sweep } from "./layoutRulers.mjs";

test("§L44 数据面六页+MOCK 签抽屉：三档视口表尺（数据集/文件/任务中心/定时/Mock/通知渠道/抽屉 Mock 表）", async ({ page }) => {
  test.setTimeout(300_000);
  const { token, projectId } = await seedProject(page, "版式数据面");
  // 全局唯一面只有通知渠道名（notify/service.py:109-110）；后缀先例
  // notifyChannel.spec.mjs:23 / layoutParity.spec.mjs:166。
  const tag = Date.now().toString(36);

  // 数据集：3 条撑稳分母（3 列 3 格，行长度必须等于列数——case_services.py _validate_table）
  for (const n of ["甲", "乙", "丙"]) {
    const r = await asUser(token, "post", "datasets", {
      data: {
        project_id: projectId, name: "版式数据集" + n,
        columns: ["编号", "名称", "备注"],
        rows: [["1", "样例行甲乙", "版式尺分母"]],
      },
    });
    expect(r.status, "数据集播种失败 " + n + "：" + JSON.stringify(r.body)).toBe(201);
  }

  // 文件：multipart 一条（字段名与前端上传器一致 filelib.ts:126-136；buffer 非空——
  // routes.py:79-80 空文件 422）。裸 APIRouter 回 200（routes.py:55 无 status_code）。
  const up = await asUser(token, "post", "files/upload", {
    multipart: {
      project_id: projectId,
      name: "版式上传样例文件.txt",
      file: { name: "layout-sample.txt", mimeType: "text/plain",
        buffer: Buffer.from("layout sweep seed row") },
    },
  });
  expect(up.status, "文件上传播种失败：" + JSON.stringify(up.body)).toBe(200);

  // 任务中心：直插一条 queued run（默认视图 active=("queued","running")，
  // taskcenter/services.py:91；直插是同步的，sweep 的 rows>0 poll 兜最终一致）。
  insertRunDirect({ project_id: projectId, subject_type: "ui_case",
    subject_name: "版式排队任务甲乙", status: "queued" });

  // 定时任务：2 条（subject_id 假值合法——类型白名单之外的存在性不校验；cron 先例
  // notifyChannel.spec.mjs:222）
  for (const n of ["甲", "乙"]) {
    const r = await asUser(token, "post", "schedule-tasks", {
      data: {
        project_id: projectId, name: "版式定时任务" + n,
        subject_type: "scenario", subject_id: "subj-layout-" + tag,
        cron: "0 3 * * *",
      },
    });
    expect(r.status, "定时任务播种失败 " + n + "：" + JSON.stringify(r.body)).toBe(201);
  }

  // Mock：一个服务（首表行）+ 一条规则（load() 自动选中首服务 ⇒ 规则表也有行）
  const svc = await asUser(token, "post", "mock-services", {
    data: { project_id: projectId, name: "版式服务甲乙" },
  });
  expect(svc.status, "Mock 服务播种失败：" + JSON.stringify(svc.body)).toBe(201);
  const rule = await asUser(token, "post", "mock-rules", {
    data: { project_id: projectId, service_id: svc.body.id,
      name: "版式规则甲乙", path: "/layout/sample" },
  });
  expect(rule.status, "Mock 规则播种失败：" + JSON.stringify(rule.body)).toBe(201);

  // MOCK 签抽屉的分母：一条接口定义 + 一条绑到它的规则（绑定轴独立于上面的服务内规则，
  // 归属轴 api_definition_id，见头注）。规则名 ≥6 字，Mock 地址格自带长 URL，稳过竖排自证。
  const def = await asUser(token, "post", "api-definitions", {
    data: { project_id: projectId, name: "版式绑定接口甲乙", method: "GET",
      path: "/layout/sample", request: { method: "GET",
        url: "http://127.0.0.1:9999/healthz", body: { type: "none" },
        assertions: [{ type: "status_code", expected: 200 }] } },
  });
  expect(def.status, "接口定义播种失败：" + JSON.stringify(def.body)).toBe(201);
  const brule = await asUser(token, "post", "mock-rules-for-definition", {
    data: { project_id: projectId, service_id: svc.body.id,
      api_definition_id: def.body.id, name: "版式绑定规则甲乙", path: "/layout/sample" },
  });
  expect(brule.status, "绑定规则播种失败：" + JSON.stringify(brule.body)).toBe(201);

  // 抽屉里那张 MOCK 表：prepare 每档都会执行（sweep 循环内 goto→prepare，
  // layoutRulers.mjs:214-218）——抽屉 destroyOnHidden，每档 sweep 自己 goto 后是干净页，
  // 这里只负责点开（sweep 已导航到 /#/api 并验过 page-api 可见，不再重复 goto）。
  const openMockDrawer = async (p) => {
    const row = p.getByRole("row").filter({ hasText: "版式绑定接口甲乙" });
    await expect(row).toBeVisible();
    await row.getByTestId("api-detail").click();
    await p.getByTestId("detail-tab-mock").click();
    await expect(p.getByTestId("apimock-table")).toBeVisible();
  };

  // 通知渠道：平台级，名称全局唯一（service.py:109-110），url 用 :9999 靶场 302 端点
  const ch = await asUser(token, "post", "notify-channels", {
    data: { name: "版式渠道甲乙-" + tag, type: "WEBHOOK",
      config: { url: "http://127.0.0.1:9999/ui/login" } },
  });
  expect(ch.status, "通知渠道播种失败：" + JSON.stringify(ch.body)).toBe(201);

  await sweep(page, [
    { route: "/#/datasets", testId: "page-datasets", name: "数据集" },
    { route: "/#/files", testId: "page-files", name: "文件" },
    { route: "/#/task-center", testId: "page-task-center", name: "任务中心" },
    { route: "/#/schedules", testId: "page-schedules", name: "定时任务" },
    { route: "/#/mock", testId: "page-mock", name: "Mock" },
    { route: "/#/notify/channels", testId: "page-notify-channels", name: "通知渠道" },
    { route: "/#/api", testId: "page-api", name: "MOCK 签抽屉",
      prepare: openMockDrawer, scope: ".ant-drawer-body" },
  ], "数据面七页");

  // 平台级行收干净（layoutParity.spec.mjs:305-313 先例）；body 形状照页面自己的删除
  // 调用 notifyChannels.tsx:406（channel_id 由路径注入，UI 就是发空对象）。
  expect((await asUser(token, "post",
    "notify-channels/" + ch.body.id + "/delete", { data: {} },
  )).ok, "渠道没删掉，共享 e2e 库会多一行").toBe(true);
});
