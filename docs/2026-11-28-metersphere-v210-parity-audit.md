# MeterSphere v2.10 基线全量差集审计（2026-11-28）

## 0. 这一刀为什么要重做一遍差集

业主给的基线是 **http://192.168.1.5:18000/** 与源码 `G:\meterspher`。两处独立取证都证明这条基线是
**MeterSphere v2.10 LTS**，不是我们之前 40+ 轮台账引用的 **v3.6.10-lts（`D:\item\metersphere`）**：

- `G:\meterspher\pom.xml` 的 `<revision>` 是 `2.10`；模块布局是 v2 的
  `api-test / test-track / performance-test / ui-test / report-stat / project-management /
  system-setting / workstation / framework / node-controller`（v3 已经拆成 `backend/services/*` + `frontend/`）。
- 实例前端 bundle 指纹 `app.38564a04.js` 与 v2.10 的 Vue2 + element-ui 结构一致（v3 是 Vue3）。

**所以本文重写差集，并把旧台账里「按 v3 口径判过的结论」逐条重判**（§4）。v3 目录
`D:\item\metersphere` 只在需要交叉印证时引用，不再作为「MS 有/无」的裁判。

取证口径：
- MS 侧 = `G:\meterspher` 源码 + 实例登录响应里 `data.groupPermissions` 的**在线权限字典**
  （229 个权限 ID / 46 类资源）。源码里存在但在线字典没有的（`Enterprise*`、`xpack`）归「企业版」。
- **v2.10 的目录约定**（与 v3 完全不同，引用前先对一遍）：Java 根是 `<模块>/backend/src/main/java`
  （`framework` 例外，是 `sdk-parent/sdk`），控制器在 `io/metersphere/controller/**`
  （**不是** `io.metersphere.track.*` 那类包名）；前端在每个模块自己的 `<模块>/frontend/src/`
  下（接口域是 `api-test/frontend/src/business/{definition,automation,report}/…`，环境组件在
  `framework/sdk-parent/frontend/src/components/environment/`），v3 的 `frontend/src/views/**` 路径在此不适用。
  本文出现的 `.vue`/`.js` 文件名本轮逐个 `find` 验过存在（17 个全命中），但**行号未逐个复核**，
  取用前自己 `grep -n` 一次；Java 侧行号全部当场 `grep -n` 重验。
- 我们侧 = `@service(` 声明（482 个，其中 468 个带 `http=` ⇒ 468 个 HTTP 端点）+ 48 个导航项
  + 48 个页面文件 + 迁移头 0069。
- 本文每条 **Java** MS 引用都是本轮**当场 `grep -n` 重验**的行号（不是回忆、不是沿用旧台账）；
  前端文件只保证存在性（见上条）。
- GPLv3：MS 源码只读，本文只记「MS 在哪个文件第几行有这个端点」，不复制任何代码。

## 1. 判据：什么算「没复刻」

沿用第八道差集的口径，本文每条标注：

- `[块]` 整块能力缺失（一个实体/一类端点族我们完全没有对应承载）
- `[列]` 词表/字段比 MS 窄（承载在，但取值集合不全 ⇒ 真数据进来会 422 或静默丢）
- `[形]` 形似神不似（有同名交互，但 MS 那一侧的语义/覆盖面更宽）
- `[死控]` 我们自己的 UI 上有控件、有承诺文案，但没有消费者（第八道「文案承诺→兑现」）
- `[无承载]` 明确不做：企业版专属 / 需要 JMeter+Kafka+MinIO 等本机没有的基础设施 / 第三方 SaaS

## 2. `[块]` 整块能力缺口 A1–A15（按影响排序；接口域另见 §2B 的 A16–A24）

> **〔2026-11-29 收盘十八：本节状态戳。下面 24 个小节里，只有 A16 一节写了「已完成」，**而本轮逐条回树验出 **8 个 A 项早已交付**（A1 A5 A7 A8 A9 A20 A22 A23，取证见台账 §156.2；第 9 条 A16 本节自己早已标注完成 ⇒ **A1–A24 共 24 项 = 已交付 9 + 整项裁不做/不是缺口 5 + 仍开放 10，三项相加正好穷尽**），另有 A21 一节自己已勘误成「不是缺口」——**两者不是一回事，混在一起数就是没分母的计数**。**读本节之前先看这张表**，否则会重新规划已经做完的活——这正是 §151 那个「手抄的缺什么清单，代码往前走它不往前走」的病，只是这次长在节标题上。每条后面是**代码位置**，不是任务编号：*
>
> - **已交付**：A1 收件箱（`notify/models.py:163 NotifyInbox`、`notify/inbox_services.py:88 GET /notify-inbox`、`web/src/app.tsx:37`）＋ REPLY（`defect/services.py:107`、投递 `:1040`）· A5 文件往返腿（`functional/xmind_codec.py`，注册 `main.py:191`）· A7 评审关注＋批量移动（`review/services.py:672 review_follow`、`:723 review_batch_move` → `POST /case-reviews/batch-move`）· A8 缺陷 Excel 导入（`defect/routes.py:146 import-template`、`:167 POST /defects/import`）· A9 需求关联（`functional/models.py:89 demand_id`）· A20 子场景（`scenario/engine/handlers.py:1396 HANDLERS` 16 个 kind、`:1412 "scenario": h_scenario`）· A21（本节 `:441` 已自行勘误，不是缺口）· A22 批量运营三缺（`api_test/services.py:787`、`:855`、`case_services.py:415 api_case_batch_run`）· A23 关注人三类（`api_test/models.py:94`、`:110`、`scenario/models.py:96`，一条迁移 `migrations/versions/0075_api_follower.py` 的 `_TABLES` 建三张）
> - **词表/死控类已交付**：B1＋B11（`ui_test/commands.py:44 ELEMENT_TYPES = LOCATOR_TYPES` 是别名不是第二份真值、`engine/handlers.py:816 EXTRACT_SOURCES`）、C1 主题（`web/src/pages/me.tsx:16 useTheme`）
> - **不是缺口 / 整项裁不做（5）**：A21（上面自己已勘误：`Scenario.common_assertions` 端到端已在）· A24（本节 `### A24` 下面收盘十二已裁「不做、移进 §6」——**我第一版状态戳把它列进「仍开放」了，那就是同一个文档里上下两行自相矛盾**，见台账 §156.3） · A4（§7 项 13 早已裁不做：`ui_test/models.py` 无 `UiScenario`／`ui_scenario` 是**现状**不是缺口） · A10（§7 项 13：`versioning/models.py` 只有 `project_version`/`project_version_setting`，那是项目版本不是用例版本） · A14（§7 项 13：`grep -i quota` 在 `backend/app/modules` **0 命中**，单实例没有配额诉求） ——**这三条我第一版状态戳全留在「仍开放」里，而本文 §7 项 13 白纸黑字裁过不做：一份文档上下两行自相矛盾的第二例**（第一例是 A24），见台账 §157
> - **仍开放（10，逐条当场 `grep` 过缺口仍在；箭头后是已订的 D 号——10 条全部早有归属，本轮没有新订号）**：A2（`测试分析` 全仓 0 命中）→ **D343** · A3 → **D340** · A6（评审/计划无 minder，`CaseMindmap.tsx` 只挂在 `functionalCases.tsx`）→ **D342** · A11 → **D346** · A12 → **D344** · A13 → **D335** · A17 → **D345** · A18 → **D341** · A15（`schemas.py:833 IMPORT_SOURCES = {openapi3, swagger2, postman}` 仍是三种）→ **D347**（第二腿「吃 MS 自有导出包」裁不做，见 §152.2） · A19（`report_*` 只有 `report_list`/`report_get`/`report_step_detail`）→ **只剩 D349 一条腿**：标题里的改名/删除/导出三腿自收盘十八起一并定档，取证见 A19 节末与 §7 项 13。〔**本戳第一版写「裁不做 2 + 仍开放 13」是错的**：分子分母都对，桶边界错——三条已裁不做的算进开放、A19 的三腿没定档。**穷尽式的每一项必须先查裁定表再进桶，不能只看「代码里搜不到」就判开放**。〕

### A1 站内信收件箱 —— 通知域的地基缺口

MS：`framework/sdk-parent/sdk/.../notice/controller/NotificationController.java`
`:22 list/all/{goPage}/{pageSize}`、`:28 list/read`、`:34 list/unread`、`:40 get/{id}`、
`:45 read/{id}`、`:50 read/all`、`:55 count` —— 7 个端点，顶栏铃铛 + 消息中心页。

我们：`notify` 模块只有**出站**订阅（`notify_subscription_*` 4 个服务，
`backend/app/modules/notify/models.py:56` 事件词表、`:78` 对象词表），**没有任何入站收件记录**。

这不是「少一个铃铛」：D321 裁 REPLY 不做、D322 只开功能用例一类对象，两条裁定的**前提**都写着
「现在没有收件箱」（`backend/app/modules/defect/services.py:1019` 原话：「若将来做 REPLY，
前置是被回复者的站内信收件箱（现在没有）」）。所以 A1 是 D320 余部的**唯一硬阻塞**，也是
「评论/回复/指派类订阅只能靠 webhook 出去、站内看不到」的根因。 〔**2026-11-29 收盘十八更正**：本小节上面「**没有任何入站收件记录**」那句、以及它下面当作证据引的那条源码注释**都已过期**——D329 已落地收件箱（`notify/models.py:163 NotifyInbox`、`inbox_services.py:88 GET /notify-inbox`、`web/src/app.tsx:37` 铃铛与消息中心），D331 已落地 REPLY（`defect/services.py:107 DEFECT_EVENT_REPLY`、`:1040` 走 `inbox_event` 只写盒子）。**:54 那处 `file:line` 引的注释今天全仓已不存在**（`grep -rn` 该注释原文只剩本文档 1 处命中），而同一文件 `:1025` 新写的注释明确记录「原先这段注释写的是『回复不发，与 MS 同裁』，那条取证是错的（台账 §129.1 已推翻）」——**代码往前走、改了那段注释，文档没跟着走**。所以「唯一硬阻塞」这句话的**前提**是我自己后来的工作拆掉的，结论过期但当时不假。取证见台账 §156.2。〕

在线权限字典印证：`SYSTEM_NOTIFICATION:READ`（未读/已读列表）在实例里是活的。

### A2 测试分析 + 用例数交叉分析 + 历史报表存档（report-stat 整域）

MS：`report-stat/backend/.../controller/` 下 7 个控制器 —— `TestAnalysisController.java`
（测试分析：缺陷趋势/用例关联趋势/计划通过率趋势）、`TestCaseCountController.java`
（用例数交叉分析表 + 趋势图）、`HistoryReportController.java`（报表定时存档 + 分享入口）、
`ReportStatShareController.java`、`ReportResourceController.java`、`PageRedirectController.java`；
`EnterpriseTestReportController.java` 属企业版（在线字典 0 条 `ENTERPRISE_REPORT` 权限 ⇒ 排除）。

我们：**零命中** —— 全仓 `grep -rln "测试分析|analysis"` 在 `web/src/pages/`、`backend/app/modules/`
都是空。在线字典里 `PROJECT_REPORT_ANALYSIS:READ` 是活的（社区功能，非企业）。

现有最接近的是 `workbench_panels`（D324 五块面板）和 `plan_report_*`（单次计划快照）。差别是：
workbench 是「当下概览」，plan_report 是「单计划快照」，MS 的 report-stat 是**跨计划/跨版本的时间序列**
（趋势、周版本对比、报表存档邮件）。这是唯一一个「我们完全没有的 MS 一级菜单」。 〔**2026-11-29 收盘十七更正**：本句的「唯一一个」没有分母，见台账 §154.1。我当时把 report-stat 当成唯一整块缺失的一级菜单，却没有穷尽 MS 的模块清单。本轮按 `grep -rl '@RestController'` 逐目录数出 **163** 个控制器（我第一次只数了 8 个目录＝151 个，漏掉 `workstation` 7 与 `node-controller` 5，因为 `ls` 输出被截断在 30 行）。其中「参数化变量」一族两侧根本没有共同形状（MS 5 种 CONSTANT/LIST/CSV/COUNTER/RANDOM，`VariableList.vue:31-35`；我们只有 `shared/vars.py:45 merge_vars` 的常量分层映射），它不是一级菜单 ⇒「唯一缺失的一级菜单」这句话**结论恰好没错、推理是错的**，而正是这句没分母的结论让我一天没去看非菜单类缺口。真缺口见 D351-D353（台账 §154.2）。〕

> **2026-11-28 A2 勘误（台账 §139.1，`G:\meterspher` 读行，GPLv3 只读不抄，只记 `file:line`）：
> 上面这段有三处过度陈述，全是我自己写的时候没读码。**「MS 有 X」也要取证，不只是「我们有」**。
> ① 我把 `TestAnalysisController` 写成「缺陷趋势/用例关联趋势/计划通过率趋势」——真读
> `TestAnalysisService.java:29-30`，两条序列写死成 `ADD="新增用例"`、`UPDATE="修改用例"`，
> `:58`/`:60` 只调 `countCaseByTypeAndRequest("create"|"update")`；整个控制器只有一个
> `:20-21 /getReport`，**没有缺陷、没有计划、没有通过率**。我把报表中心整体的印象按到了这一个控制器上。
> ② 「唯一一个我们完全没有的时间序列」半错：我们已有真日序列（`workbench/services.py:240`
> 按 `coalesce(started_at, created_at)`、`:268-273` 吐 `DailyPoint`），`plan_report` 也是不可变
> 快照序列（`testplan/models.py:292-294`）。真缺的是**跨计划/跨项目聚合 UI** 与**用例数那根轴**。
> ③ 「报表存档」存的不是数据：`ReportStatisticsWithBLOBs.java:13-15` 两个 JSON 是查询条件 +
> 图表配置，`timeType=="dynamicTime"` 时 `selectById` 重新实时查
> （`ReportStatisticsService.java:86-93`、`:301-303`）；邮件/无头截图那条属我在上面排除的企业版
> （`SendReportJob.java:31`）。
> 
> **另一头的结论：MS 也不存快照**（report-stat 全域无 stat/snapshot 表、无定时写入者），
> 它的「修改用例」按 `t.update_time` 分组且带 `WHERE create_time != update_time`
> ⇒ 量的是「今天最后被改动的行」，与我的 `updated_at` 撞同一堵墙。⇒ **MS 的数据基础并不比我们好**，
> 所以 D343 的诚实边界是「凡用 `updated_at` 画的线必须把口径写在图上」，而**缺陷状态趋势与
> 用例存量趋势两边都画不出来**：我们没有缺陷状态历史表（`defect_status*` 三张是流程配置不是历史），
> `audit_log` 成功侧 `diff` 只有 `{"produced": …}`（`core/service.py:512`）、`target` 是 project_id。
> 逐图族可算性分档与 D343 范围见台账 **§139.3 / §139.4**。

**2026-11-28 裁定（订号 D343，测绘与裁定见台账 §139.3/§139.4）**：做四条只读端点 ——
`/analysis/case-trend`（对位 `TestAnalysisController`，「按最后改动时间」这条**必须把口径写在图上**）、
`/analysis/case-count`（`TestCaseCountController` 那种**交叉表**，不假装是趋势）、
`/analysis/plan-trend`（**我方扩展**：MS 没有，我们靠追加式 `plan_functional_exec_history` 有）、
`/analysis/saved-reports`（存查询配置 + 展示配置、实时重查，**不发邮件**）。
**明确不做并写明理由**：缺陷状态趋势与用例存量趋势（无数据源，硬做＝画一张暗示它有数据的图）、
快照作业、邮件与无头截图、企业版报表。

### A3 性能用例进不了测试计划 + 性能没有定时

MS：`performance-test/backend/.../plan/controller/TestPlanLoadCaseController.java`
（33 个 mapping：关联/取消关联/批量关联/执行/批量执行/报告关联/排序/筛选…）；
`PerformanceTestController.java:258 /list/schedule/{goPage}/{pageSize}`、`:265 /list/schedule`
（性能场景定时执行）。

我们：`backend/app/modules/testplan/schemas.py:271`
`PLAN_LINK_SUBJECT_TYPES = ("api_case","scenario","ui_case","adb_case","functional_case")`
—— **没有性能类型**；`backend/app/modules/schedule/service.py:81`
`SUBJECT_TYPES = ("scenario","plan","plan_report")` —— 也没有 `perf_case`。
`perf_case_run` 只能手点。

注：`web/src/pages/planDetail.tsx:88-91` 的注释写着 MS 标签页顺序是「功能→接口→场景→UI→性能」，
但同一文件 `:88` 的 `LINK_TYPE_ORDER` 末位是 `adb_case`，标签由 `PLAN_SUBJECT_TYPES[t].label`
现取（`:1348-1355`）⇒ 实际渲染的是 ADB 不是性能。**注释误导，但不是死控**（渲染一致，只是说明文字与代码不符）。

### A4 UI 用例没有场景层（UiScenario）

MS：`ui-test/backend/.../base/domain/UiScenario.java:5` 实体存在；场景相关控制器
`plan/controller/TestPlanUiScenarioCaseController.java`（类声明 `:45`、`@RequestMapping` `:43`、33 个 mapping，
UI 场景进计划，**社区包**）+ `xpack/controller/UiAutomationController.java:70`（场景本体，51 个 mapping，
`:483 /scenario/schedule`）、`UiScenarioModuleController.java:21`、`UiScenarioReportController.java:33`、
`UiScheduleController.java:21`（`:28 /create`、`:57 /status/update`）。
**〔收盘七五勘误〕** 本段原写 `xpack/controller/UiScenario*Controller.java` 是**通配符、站不住**：
v2.10 里**没有 `UiScenarioController.java`**（`rglob` 0 命中）——「场景本体」的真名是 `UiAutomationController.java`。
且「定时在 xpack」只对了一半：**作业体全在社区包**（`commons/constants/ScheduleGroup.java:5` 的 `UI_SCENARIO_TEST`、
`sechedule/UiScenarioTestJob.java:31 :35`、`service/UiScheduleService.java`），xpack 只掐 HTTP 写入口
⇒ **#56 D380 的「MS 有这能力」前提成立**。逐文件取证见台账 §210.25.3。

我们：`ui_test` 模块服务面是 `ui_case_*`（14）+ `ui_element_*`（8）+ `ui_module_*`（6），
**没有 `ui_scenario_*`**。`scenario` 模块的 `KINDS`
（`backend/app/modules/scenario/graph.py:17-20`）里有 `ui_case` 步骤，所以能用通用场景包 UI 步骤；
缺的是 MS 那个「UI 用例专用场景 + UI 场景报告 + UI 场景进计划」的独立实体层。

**裁定：不做独立实体。** MS 自己把场景本体放在 `xpack`（企业）包里，社区只暴露「UI 场景进计划」；
我们的通用场景已覆盖 UI 步骤编排与执行报告。真实缺口收窄为 A3 同族的「UI 场景/ADB 场景进计划走通用
`scenario` 类型即可」，以及 `LOCATOR_TYPES` 词表（见 §3-B1）。这一条要写下来，否则下轮又会当 `[块]` 重做。

### A5 XMind 导入/导出（功能用例脑图工作视图）

MS：`test-track/backend/.../controller/TestCaseController.java:333
/export/xmind/template/{projectId}/{importType}`、`:346 /export/testcase/xmind`
（+ 配套的 xmind 导入，`importType` 区分模块/覆盖两种模式）。这是 MS 用例维护的主工作方式之一。

我们：全仓 `grep -rn "xmind"`（排除二进制）**零命中**。功能用例只有 Excel 三件套
（`backend/app/modules/functional/routes.py:87 /import-template`、`:103 /export`、`:174 /import`）。
`functional_minder_tree` + `functional_minder_note_*` 是我们已有的脑图**树+备注读写**，
但没有脑图**文件**的导入导出 ⇒ 脑图只能在站内看，无法离线编辑后回填，也无法把外部脑图导进来。

> **2026-11-28 格式取证 + 第三处勘误（`G:\meterspher` 读行，GPLv3 只读不抄，只记 `file:line`）**：
> ① **先纠我自己写的**：上面那句「`importType` 区分模块/覆盖两种模式」是**错的**。真枚举是
> `framework/sdk-parent/sdk/.../excel/utils/ExcelImportType.java:7-9` = `Create` / `Update`，切的是
> **发哪份预制模板**（`TestCaseService.java:1550-1557`：`Update` 给 `xmind_update.xml`，`Create` 再按项目
> 「自定义编号」设置给 `xmind_custom_id.xml` / `xmind_system_id.xml`）。⇒ 真正的语义是
> **导入身份怎么认**（模板带不带 id 列 ⇒ 按编号还是按系统 id 回填），不是「模块 vs 覆盖」。
> 我若照原话实现，会去做一个「覆盖开关」而不是「身份往返」——这一条改了 D339 的实现重心。
> ② **`.xmind` 是真 ZIP**，不是「改了名的 XML」：`XmindParser.java:22-25` 常量 `content.json` /
> `content.xml` / `comments.xml`，`:44-49` 解 ZIP、`:113-125` 有 `content.json` 走 Zen 否则走 8 版旧格式
> ⇒ **两种都收**；导出的 entry 由第三方库写（`pom.xml:50` + `framework/sdk-parent/sdk/pom.xml:349-353`
> `com.github.eljah:xmindjbehaveplugin:0.8`）。**该 jar 属 GPLv3，不进我们依赖**；我们有 stdlib
> `zipfile` + `json` 就够了（`backend/requirements.txt` 除 openpyxl 外无需新增）。
> ③ **节点词表才是互操作的本体**：`XmindExportUtil.java:200-246` 用 `tc[-P0]:名称`、`id:`、`pc:`、`rc:`、
> `tag:` 作子节点标题，步骤是子 topic、预期结果是它的子节点（`:275-306`）；导入侧同一套正则认
> （`XmindCaseParser.java:75-79`，注意 `tc:` / `tc：`／全角冒号都认）。⇒ **口径定：采用同一词表**，
> 这样我们导出的能进 MS、MS 导出的能进我们；这是 A5 唯一能被证伪的「复刻」断言，纯字符串约定、零新依赖。
> ④ **MS 自己的脑图编辑器不读写 `.xmind`**（`MsModuleMinder.vue:297` / `TestCaseMinder.vue:756` 走
> `exportJson()` 发 JSON；`.xmind` 纯服务端，前端只上传下载文件）⇒ **A5（文件）与 A6（视图）确实是两条独立
> 序列化**，共用的是同一棵树和同一词表。我们的底座同理：`web/src/api/CaseMindmap.tsx` 是纯 antd Tree、
> 无第三方脑图库（`package.json` 里的 `@xyflow/react` 只服务场景图）⇒ A6 不必引入 kityminder 那类库。
> ⑤ **我自己上一条的「真难点」当场被取证推翻**：我写「功能用例没有 id 往返」，只看了 Excel 侧每行
> 现发新 `num`（`functional/routes.py:240 _next_num`），没查 `num` 本身的约束——它是 **project 内唯一**
> （`functional/models.py:59`）。⇒ `id:<num>` 就是现成的往返钥匙，**Excel 侧才是没用它的那一方**。
> 所以 A5 的真难点降一档：不是「认不出回到哪条」，而是「按 num 更新 vs 新建」的选择
> （= MS `importType` 的 `Create`/`Update` 真语义，见 ①）。
>
> **2026-11-28 落地状态（D339，台账 §133）**：模板 / 导出 / 导入三个端点已实现，词表按 ③ 的口径
> 落地且**正则由常量拼出**（「加了常量忘了加正则」由静态门先红）。XMind 8（只有 `content.xml`）
> 也认并点名指路，不当空文件。`id:` 只当更新钥匙：命中 = 更新、没命中 = 报错而不是新建一条带该
> 编号的用例——这就是 ① 里 `Create`/`Update` 的真语义。⑤ 那句「`num` 是 project 内唯一、`id:`
> 是现成往返钥匙」也照此实现。**尾巴**：`app/main.py` 故意还没注册这个 router（门禁 ① 在跑时注册
> 会让 golden 路由快照不一致），`exchange.py`（Excel 导入）同缺 `version_id`。

### A6 评审/计划里的脑图工作视图

MS：`TestReviewTestCaseController.java:73 /minder/edit/{reviewId}`、`:81 /list/minder`；
`TestPlanTestCaseController.java:60 /list/minder`、`:139 /minder/edit/{planId}`。
⇒ 评审时和计划执行时都能切到脑图，直接在脑图上标结果/改状态。

我们：`review` 服务面 22 个、`testplan` 服务面里 **`minder` 零命中**
（`grep -rn "minder|脑图" backend/app/modules/review/*.py testplan/*.py` 只命中
`testplan/services.py:140` 一句注释「脑图与批量复制不在此列」）。
⇒ 功能用例本体有脑图（A5 的树），评审/计划上下文没有，用户只能在表格里逐行点。

**2026-11-28 裁定（订号 D342，测绘与裁定见台账 §134）**：补两棵**作用域树** `/plan-minder`、
`/review-minder`（服务端一次给整棵；复用已有 `MinderTree`/`MinderNode` 出参形状与
`CaseMindmap.tsx` 的拖拽 + 便签规则，不另起 DTO）。**写腿不新开端点**——取证：MS 这两个
`minder/edit` 只逐条 `updateByPrimaryKeySelective` 批状态（`TestPlanTestCaseService.java:477-485`
批执行人 + 执行结果、`TestReviewTestCaseService.java:623-648` 批评审结论 + 意见），结构写只存在于
功能用例那一路（`TestCaseController.java:449-453` → `TestCaseService.java:2570`）。⇒
「在脑图上标结果」是复刻目标，「在脑图上建用例 / 移模块」不是：计划与评审的脑图动结构会把
「计划里的用例」与「用例本体」两个概念搅在一起。另记一条有意分歧：MS 后端从不返回组装好的树
（前端拼，`test-track/frontend/src/api/testCase.js:141,156,171`），我们服务端给整棵树是刻意的。

### A7 评审缺：关注（follow）+ 批量移动用例

MS：`TestCaseReviewController.java:73 /follow`、`:163 /edit/follows`、`:170 /batch/move`。

我们：`review_*` 22 个服务里无 follow、无 batch_move（见 §2-A6 的服务面清单）。
对照自身一致性检查：`defect_follow`/`defect_unfollow`、`functional_case_follow`/`_unfollow` 都在，
`functional_minder_note_*` 也在 —— 唯独评审没有关注。评审是 MS 里「关注人」占通知相关人
（`EXECUTOR` = 评审人）的核心场景，A7 与 A1/§4-①是同一根线。

### A8 缺陷没有 Excel 导入（只有导出）

MS：`IssuesController.java:278 /import/template/download/{projectId}`、`:284 /import`、`:292 /export`。

我们：`defect_export` + `defect_export_columns` 有，**`defect_import` 不存在**
（`grep -rhoE 'name="defect_[a-z_]*"'` 全清单 31 项，无 import/template 项），
`web/src/pages/defects.tsx` 里「导入」二字 **0 命中**。
⇒ 功能用例能批量进（Excel 三件套），缺陷不能；从其它系统迁移缺陷必须逐条手录。这是最容易补的一块
（照 `functional/exchange.py` 的 `template_bytes` + import 校验结构即可）。

### A9 需求关联（第三方需求单号绑定）

**旧台账 line 116「MS 走插件 C7」是错的。** MS v2.10 的需求关联是**社区代码**：
`TestCaseController.java:363 @PostMapping("/batch/relate/demand")` →
`TestCaseService.batchRelateDemand`（约 `:3518` 起）把 `demand_id`（选 `"other"` 时再存自由文本
`demand_name`）**直接写在 test_case 行上**；Azure DevOps 走 special-case 校验，不接第三方时纯字符串绑定。

我们：`backend/app/modules/functional/models.py:4` 与 `services.py:3` 都写着
「附件/**需求关联**仍是后续域」⇒ 从未开工。

⇒ 定性从「豁免（插件）」改成「真实且便宜：一列 + 一个批量端点 + 详情面板一个只读区块」。
`platform_ops` 的 `integration:*` 是 git 仓库集成（github/gitlab/gitee），不是 MS 的服务集成，
不能拿来充当需求关联的承载。

> **⚠ 2026-11-28 D330 开工前裁定改了本条的两个数**（取证见台账 §121）：
> ① **不建 `demand_name`** —— 我们没有需求平台选择器，`demand_id` 就是用户手打的那串字，
> 同时充当标识与显示文本；第二列会是「画得出来、解不出人」的死选项（同 §4-① 否掉 EXECUTOR 的理由）。
> ② **不开新端点** —— 并进已有的 `functional_case_batch_update`（校验、权限、返回形状全都现成），
> 清空走 `demand_id_set` 三态哨兵。审计原文的「一列 + 一个批量端点」按 §121 执行。

### A10 用例版本历史（同 ref 的多版本）

MS：`TestCaseController.java:209 /get/version/{refId}/{versionId}`、`:471 versions/{caseId}`、
`:477 get/{version}/{refId}`、`:483 delete/{version}/{refId}`、`:295 /deletePublic/{versionId}/{refId}`。

我们：`backend/app/modules/functional/models.py:9` 明确「`ref_id`/`version_id`/`public_case` 一律不建」。
`version_*` 服务面（10 个）是**项目版本**（迭代/发布窗口），不是用例版本 —— 两者同名易混，
这轮我一开始就混了一次，靠 `version_usage`/`version_overview` 读回来源才纠正。

**裁定：维持不做（本轮仍不翻案）。** 理由：我们的审计（`audit_list`，含 `diff` 字段）已经覆盖
「谁在什么时候把哪条改成什么」，MS 的用例版本历史主要服务「同一用例跨发布维护多份可执行副本」，
而我们的计划关联是 case_id 直连，引入 ref_id/version_id 要同时改 testplan/execution/review 三域的
主键语义。代价与收益不匹配，且业主没提过多版本诉求。

### A11 模板跨项目复制

MS：`IssueTemplateController.java:81 @PostMapping("/copy")`、`:75 /get/copy/project/{userId}/{workspaceId}`
（从别的项目挑一个模板复制进来）。

我们：`project_template_*` 7 个服务（create/update/delete/get/list/set_default/enable_config/resolve）
**没有 copy**；`role_template_list` 是角色模板，不相关。⇒ 每个新项目要重新配一遍模板字段。

### A12 单条实体的变更时间线

MS：`OperatingLogController.java:40 @PostMapping("/get/source/{goPage}/{pageSize}")`
（按 sourceId 拉某一行的全部操作历史，详情页「历史」标签）。

我们：只有 `audit_list`（列表级，`target` 恒等于 project_id，见
`backend/app/modules/audit/services.py:52`、`:159` 的写入口径说明）⇒ 项目内一屏可查，
但缺陷/用例详情页拉不出「这一条的改动时间线」。

> **2026-11-28 复核（前提成立，但工作量比这段写的多一层；顺带钉 A11）**：
> ① A12 上面这段是对的，`target` 确实恒等 project_id。但**还有第二道闸**：`audit_list` 在
> `audit/services.py:152-154` 有 `if not ctx.is_system_admin: raise 403`，且 `tool=False`——那是 D23 特意加的
> 身份硬门（注释原话「审计是业主核查 Pilot 的镜子」）。⇒ **A12 不能靠「给 audit_list 加个 subject 过滤」实现**，
> 加了项目成员照样 403。要么新开一条按对象的读面（另设 perm，如 `<域>:<资源>:read`），要么把 diff 落一份
> 对象级副本。这是口径决定，不是顺手加个 where。
> ② A11 成立且补上出处：模板住在 **`project_meta`** 模块（`project_meta/services.py` 的 `project_template_*`，
> `app/modules/` 下没有独立 template 模块），`template_copy|copy_template|target_project` 全零命中。
> ③ 顺带把 §7 第 12 项里**能静态判的**都判完：A21 场景级整体断言、A24 API↔API 关联、A2 测试分析
> 三条前提均**成立**（`scenario_assert|overall_assert|global_assert` / `definition_relation|ApiRelation` /
> `analysis|测试分析` 三组 grep 在各自范围内皆零命中）。⇒ 第 12 项的排序不变，只是 A17 那一档先做
> （已被收窄成「给 schedule 加一种主体 + 同步历史」）。

注：`functional_case_comment_*`、`review_case_history`、`plan_functional_case_history`、
`defect_flow_get` 是**业务历史**（结论/流转），不等同操作时间线；两者别互相顶替。

### A13 接口定义被谁引用（引用反查）

MS：`ApiDefinitionController.java:272 @PostMapping("/get-reference/{goPage}/{pageSize}")`
（删定义/删用例前告诉你被哪些场景、哪些计划引用）。

我们：`scenario_references`、`api_case_resolve`、`ui_case_references`、`ui_element_refs` 都有反查，
**`api_definition` 没有**（`grep -rn "api_definition_references|get-reference"` 空）⇒ 删除接口定义时
只能靠场景保存期的引用校验报错，主动排查做不到。

> **2026-11-28 事后勘误（D335 开工前测绘）：上面这段的前提是假的，两条都要改。**
> ① 「`api_definition` 没有反查」不成立，我只是 grep 错了名字。反查有两处，都活着：
> `scenario/services.py:922-957` 的 `GET /scenario-references` **收 `definition_id`**（先把定义展开成
> 它的未回收用例、再按 case ref 扫 `step_graph`，注释还专门解释「拿定义 id 去比 ref 恒不命中＝
> 一个骗人放心删的假空态」）；`api_test/services.py:459-496` 的 `_definition_scenario_refs`
> 在单删/批量删里做定义级保护（409 `referenced_by_scenario`，无 `scenario:read` 时报 count 隐瞒明细）。
> 教训：**「grep 某名字为空」不等于「能力不存在」**——这条我按服务名猜，没按能力找
> （找 `definition_id` 这个入参一次就命中了）。与「引用要看磁盘不看引用它的代码」同族。
> ② MS 那句话里真正没做的只有**计划这一轴**：`plan_case_link` 有 `(subject_type, subject_id,
> project_id)`（`testplan/models.py:154-199`，词表 `PLAN_LINK_SUBJECT_TYPES` 五值，
> `testplan/schemas.py:271`），但**没有任何一处以对象为钥匙查它**——全仓
> `PlanCaseLink.subject_id ==` 只有 2 处命中，两处都带 `plan_id`：
> `services.py:1313-1322`（同计划查重，钥匙是「计划+对象」）、`services.py:2703-2710`
> （计划内「关联缺陷」列表的 join，钥匙还是计划）。⇒「这条场景/用例被哪些**计划**挂着」
> 仍然查不出来（缺的是**不带 plan_id** 的那一轴），回收场景/用例时计划侧零保护。
> ⚠ 我第一版的勘误把它写成「全仓没有任何服务按 `subject_id` 过滤它（grep = 0 命中）」，
> **那句本身又是同一种错**：实测 2 处命中，我只是 grep 得粗（`grep PlanCaseLink ∩ where ∩ subject_id`
> 漏了跨行的 `.where(` 与 join 里的 `and_`）。所以这条的最终形态只能是**「没有以对象为钥匙的
> 反查」**，而不是「没有按该列的过滤」——前者可证伪且成立，后者一 grep 就被推翻。
> 号段 **D335** 已订。

> **2026-11-28 第二处勘误（D335 测绘完，实测先于下笔）：缺口比「少一轴」大，且有一条我早先裁过的分歧要重裁。**
> ① **`functional_case` 两根轴都没有保护**。它是 `PLAN_LINK_SUBJECT_TYPES` 五值之一
> （`testplan/schemas.py:271`），可 `functional/services.py` 里 `referenced_by` / `_refs_of` /
> `PlanCaseLink` **零命中**——场景轴、计划轴都没查。其余四类（`api_case`/`scenario`/`ui_case`/
> `adb_case`）都查了场景轴，但 **`PlanCaseLink` 在 scenario / api_test / ui_test / adb_test /
> functional 五个模块里一次都没 import** ⇒「回收 = 解绑」这句承诺，计划侧五类全裸。
> **〔2026-11-30 勘误 · D335 开工前对盘〕上句的「五值/五类/其余四类」是 2026-11-28 的快照，
> 已被 D340/D366 追过期：`testplan/schemas.py:274` 的 `PLAN_LINK_SUBJECT_TYPES` 今天实测是
> 六值 `("api_case","scenario","ui_case","adb_case","functional_case","perf_case")`——
> `perf_case` 是 D340 收进计划的，D366 把它排进定时。⇒ D335 计划轴要保护的是**六类**、
> 横跨**六个模块**（新增 `performance/`：`grep -rn PlanCaseLink app/modules/performance/`
> 0 命中，`perf_case_delete/restore`（`performance/services.py:416/:434`）连场景轴都不查，
> 且 perf_case 无 purge 出口（软删两态）⇒ 计划轴硬拦落在 delete/restore 上，不是 purge）。
> 实现 D335 一律按六类对盘，别照上面「五类」做窄。号段仍 D335。
> ② **`ui_case_purge` 连场景轴都不查**（`ui_test/case_services.py:385-406`），而 `adb_case_purge`
> 在 `adb_test/case_services.py:346-348` 接了 T8 同款硬拦。UI 侧的 docstring 自己写了后果：
> 「被 force 回收的用例在这里还能物理删掉，把场景步骤留成悬空」，并把选择挂成「等业主定」。
> **按 2026-11-19 的授权，这条现在归我裁：补同款硬拦、不留 force 出口。** 理由不是「ADB 有所以
> UI 也要有」，而是这里根本没有第二个选项——物理删除之后场景那一步的 ref 永久指空，
> 而「保留出口」能换来的只是少点一次解绑，代价是一份不可修的坏数据。
> 改动会牵动 `tests/test_golden_1c.py:350-371`（force 回收后直接 purge），要先在链上解绑——
> 那正是 ADB 侧 `test_scenario_run_adb.py:350` 两段式的既有形状，不是新发明。
> ③ **`ui_case_references` 是反方向的死面**：HTTP 面挂着（`GET /ui-case-references`，
> `ui_test/case_services.py:572-596`），生成类型里有（`web/src/api/schema.d.ts`），
> 但 `web/src/**/*.tsx` 里**除 schema.d.ts 外零引用**（已实测；对照组 `scenario-references`
> 有 `api.tsx` / `PropsPanel.tsx` 三个消费者）。与 §5 的 C1 是同族反面：C1 是「有控件没后端」，
> 这是「有端点没入口」。D335 一并处理：给 UI 用例详情补「被场景引用」块（`ScenarioRefsBlockModal`
> 已在 `web/src/api/CaseList.tsx:28-97`，复用即可），而不是摘掉端点。

### A14 配额（quota）

MS：`QuotaController` 存在，且**社区服务里有真实调用点**（`ApiDefinitionService`、
`PerformanceTestService`、`GroupService`），默认无配额 = 不限制（`BaseQuotaService` quota==null 直接 true）。

我们：全仓无 quota 承载。

**裁定：记为真实缺口但最低优先级。** 单团队私有部署（本仓场景）里配额没有约束对象；
等出现「多租户限额」需求再接，接的时候记得配额要卡在项目/用户组两级而非全局。
（此前一份分报告写成「无承载/xpack」，是漏看了社区调用点，本文更正。）

### A15 接口导入格式：只有 3 种，MS 有 6 种

我们：`backend/app/modules/api_test/import_services.py:19-23`
`_PARSERS = {"openapi3", "swagger2", "postman"}`。

MS：`api-test/backend/.../api/parse/api/` 下 `Swagger2Parser`、`Swagger3Parser`、
`PostmanDefinitionParser`、`HarParser`、`MsDefinitionParser`（自有 JSON）、`JmeterDefinitionParser`；
场景侧另有 `parse/scenario/` 的 `HarScenarioParser`、`MsScenarioParser`、`JMeterParser`。

⇒ 真缺 **HAR**（浏览器录一套请求直接导成接口+场景，MS 用户最常用的路径之一）与
**MS 自有导出文件的再导入**（MS `parse/api/MsDefinitionParser.java` 能吃自己导出的包；我们导出的
是 OpenAPI3，**自家导出→导入的往返已有门**（`backend/tests/test_api_export.py` 的「往返①全冲突零新增」
与「往返②换项目逐字段等值」），所以缺的只是「吃 MS 那台实例导出的自有格式」这一条，不是自家往返不通）。 **〔2026-11-29 裁定：这条腿不做，理由与便宜替代见台账 §152.2——MS 自己能导出 OpenAPI3（`Swagger3Parser.java:735`，调用点 `ApiDefinitionService.java:1576`），迁移走标准格式即可；MS 自有包无公开规格、等价实现只能照抄 GPLv3 分支，且我们 `RequestObject` 存不下那些字段。本轮同时记：此腿此前没进过任何一刀（审计项多子缺口须逐项查归属，§152.3）〕**
JMeter 格式属 `[无承载]`（要 JMeter 引擎）。
分报告还列了 jmx（`parse/api/JmeterDefinitionParser.java`）—— 同属 `[无承载]`。

## 2B. `[块]` 接口域补录（这一域差得比其它域多，单列）

### A16 误报管理没有闭环（接口域最大真实缺口）

> **【已完成 · 2026-11-28 · D325】** 四段一起接完，细节与判据见台账[`2026-11-22-d188-full-replication-ledger.md`] §116。落点：规则匹配的唯一桥 `backend/app/shared/fake_error.py`（新增）；执行期判定两处调用点（`api_test/services.py`、`scenario/engine/handlers.py` 的 `_send`）；结果态 `fake_error` 进 `execution/services.py:RUN_STATUS_PATTERN` 与前端 `runVocab.ts` 三张表；环境开关 `config.fake_error`（`EnvPanel.tsx` 的「误报判定」页签）；报告/计划筛选与列（`runs.tsx`、`reports.tsx`、`planReportDetail.tsx` 的误报格 + 迁移 0070/0071）。**下面这段保留原文**，它是判据的出处，不要删。

MS：误报是**贯穿配置→执行→报告**的一条链，不是一张表 ——
`api-test/.../dto/scenario/environment/EnvironmentConfig.java`（环境上有
`higherThanError`/`higherThanSuccess` 两个开关）、`MsHTTPSamplerProxy.java:375-379`（执行期把
FakeError 配置塞进 sampler）、`:246`（`SampleResult.MS_FAKE_ERROR` 落进结果）、
`commons/enums/ApiReportStatus.java:4`（`PENDING, RUNNING, RERUNNING, ERROR, SUCCESS, **FAKE_ERROR**,
STOPPED, TIMEOUT` —— FAKE_ERROR 是**报告状态枚举的一员**）。

我们：`fake_error_list/get/create/update/delete` 五个服务在（规则 CRUD 齐），
`project_settings/models.py:53-66` 有 `fake_error` 表（pattern/match_type）。但
`grep -rn "fake" backend/app/modules/execution/*.py scenario/engine/*.py api_test/*.py`
**只命中 fakeredis/fake_device 这些测试替身** —— 执行核与引擎**从不消费规则库**，
没有 FAKE_ERROR 结果态、报告侧没有误报列/筛选、环境侧没有开关。

⇒ 定性：`[块]`，而且是「形已建、神全无」那种最容易被误判成已完成的一块。
这是接口域第一优先补的：规则库、执行期判定、结果态、报告筛选四段要一起接，
只接任何一段都是死代码。

### A17 Swagger URL 在线导入 + 定时同步

MS：`ApiDefinitionController.java:235 /schedule/create`、`:241 /schedule/update`、`:247 /get-resource`、
`:253 /schedule/{projectId}`、`:259 /schedule-switch`、`:266 /del-schedule`（定义级定时任务 CRUD/开关）+ 前端 `SwaggerTaskList.vue`、`ApiSchedule.vue`
（填一个 OpenAPI URL，定时拉取覆盖更新，带同步历史与通知）。

我们：`import_services.py:19-23` 的三种格式都**只吃文本/URL 上传的文件**，无 URL 拉取定时同步
（`grep "swagger.*url|定时同步"` 两侧皆空）。注：`api_import_preview` 支持从 URL 取文本
（`import_services.py:26` 那段 trust_env=False 的注释就是这个取数路径），但那是**一次性预览**，
不是 MS 的「定时覆盖 + 同步任务列表」。

> **2026-11-28 D335/D339 排队期复核（测绘，不是勘误——上面那段是对的，我先误判了它）**：
> 我按「`_fetch_url` 存在」就判「① 的前提是假的」，读完本段才发现它自己已经写了「`api_import_preview`
> 支持从 URL 取文本」。**错的我是我 grep 完没读要纠正的那段原文**，与「引用要看磁盘不看引用它的代码」同族。
> 复核得到的真实增益是**口径收窄**，不是推翻：URL 取数（`import_services.py:31-49`，含 `follow_redirects=False`
> + `trust_env=False`）+ 预览（`api_import_preview` `:60`）+ 落库（`api_import_commit` `:100`）三块现成，
> 缺的只有「定时 + 覆盖更新 + 同步任务列表」一条腿——而 `schedule/service.py:81`
> `SUBJECT_TYPES = ("scenario","plan","plan_report")` 里没有导入类主体 ⇒ **A17 的工作量比原文读起来小一档**，
> 它本质是「给 schedule 域加一种主体 + 一份同步历史」，不是「做在线导入」。顺带钉住 A15 的「3 种」：
> 白名单是 `api_test/schemas.py:833` `IMPORT_SOURCES = {"openapi3", "swagger2", "postman"}`（原文只说三种、没给行号）。

### A18 接口文档视图

MS：前端 `ApiDocumentsPage.vue`（面向阅读的文档 Tab）+ `ShareController.java:38,48` 文档分享 +
`ApiDefinitionController.java:362 /document/{id}/{type}` + `ShareController.java:38 /doc/export/…`、`:48 /generate/api/document`。

我们：`share` 支持 `api_doc` 目标（`share/schemas.py:8`），但 `web/src/pages/api.tsx:145` 只有
一个**分享开关**，没有文档渲染 Tab ⇒ 能分享一个 api_doc，但「文档视图」本身没做出来给人看。

### A19 报告重跑只到单步，报告本身不可改名/删除/导出

MS：`ApiScenarioRerunController.java:23 /rerun`、`:30 /rerun/test/plan`（整报告重跑）+ 前端「仅重跑失败」、
`ApiScenarioReportController.java:67 /update`、`:78 /delete`、`:88 /batch/delete`、`:97 /rename`、`ApiReportExport.vue` 导出。

我们：`run_rerun_step`（单步）有，`report_get/report_list/report_step_detail` 有；
改名/删除/导出**没有**，而且是**有意的** —— `web/src/pages/reports.tsx:3-4` 写着诚实条款
「没有批量删除——后端没有报告删除端点（执行记录是审计事实，§14），不做假按钮」。
⇒ 这一条记成**有意分歧**（审计事实不可删），不是遗漏；但「整报告重跑 / 只重跑失败」是纯功能缺口，
`run_rerun_step` 已在，接在上面做批处理即可，属便宜的一条。**〔2026-11-29 更正：这句在本句写下时的未提交工作树上已经不成立——`run_rerun_failed`（只重跑失败，`scenario/services.py:1537`）与`task_rerun`（整跑重跑，`taskcenter/services.py:249`，前端钮 `taskcenter.tsx:273`）都已在树上（前者不在 HEAD，属并行批次，本仓未替它记过账，见台账 §147.1）。该节之后剩下的真缺口只有一条：**重跑出的新 run 不认领 `plan_run_link`**⇒ 计划「自动更新状态」认不出重跑结果，已订 D349，见台账 §147.3〕** 〔2026-11-29 收盘十八：**本节标题里的三腿逐条定档，不再留「改名/删除/导出没有」这种没归属的白。** ①删除＝有意分歧（`reports.tsx:3-4` 诚实条款：执行记录是审计事实，不做假按钮）。②改名＝**裁不做**，理由不是「没人提」而是「结构上不存在这个东西」：`run_record` 没有标题列，`execution/models.py:22 subject_name` 的注释写明「快照名：对象删除后仍可读」，改它＝篡改取证链。③导出＝**裁不做**，交付面导出已由计划报告承载（`testplan/services.py:2544 plan_report_export`，D230），单条 run 没有离线交付需求；且 `reports.tsx` 与 `reportDetail.tsx` 全文 `导出` `改名` `重命名` 三个词 **0 命中**（同一目录 `报告` 9 命中，证明不是 grep 坏了）⇒ 第八道「文案承诺→兑现」在这条上没有承诺可兑现。若将来真要单条 run 附件，接在 D230 那个导出器后面，不要再写第二份序列化器。剩下唯一真缺口＝**D349**（重跑新 run 不认领 `plan_run_link`），已在 backlog。〕

### A20 场景不能引用场景（无子场景复用）

> **【已交付 · 2026-11-28 · D338】子场景端到端已在**：`scenario/graph.py:18-20` 的 `KINDS` 含 `scenario`；执行器 `scenario/engine/handlers.py:1412` 注册 `"scenario": h_scenario`；跨图口径在 `check_scenario_refs()`（`graph.py:22-25` 注释指过去）；前端可选子场景 `web/src/scene/AssetTree.tsx:19` 消费 `subScenarios`。下面那句「场景间无引用是 R52 的 1B 事实」所指的注释在 `web/src` 全树已 0 命中（同域阳性对照：`data-testid` 2290 命中），原文留痕不删。取证见台账 `§161.2`。

MS：前端 `scenario/menu/Menu.js:140`（`scenario_import`）+ `ApiScenarioComponent.vue`。

我们：`web/src/scene/PropsPanel.tsx:227` 注释写死「场景间无引用是 R52 的 1B 事实」；
`scenario/graph.py:17-20` 的 `KINDS` 里也没有 `scenario` 步骤类型 ⇒ 编排无法复用，
大场景只能复制粘贴（`scenario_duplicate`/`scenario_batch_copy` 就是为此存在）。
`MAX_DEPTH = 10`、`MAX_EXPANSION = 500` 这些护栏已经在了，接子场景的容器成本主要在引用校验与
循环引用检测（`scenario_references` 已有反查底座）。

### A21 没有场景级（整体）断言

> **2026-11-28 收盘十二勘误：本行的前提是假的，A21 裁「不做」（台账 §142.1）。**
> 上面「只有逐步断言 ⇒ 整场断言无处表达」只对了后半句。场景级公共断言**端到端已在**：
> 列 `scenario/models.py:36`（注释即「T20b 公共断言（场景级质量门）」）→ 语义按 R88 业主裁定改成
> 「对每一个真正发出请求的步骤逐条求值」（`engine/runner.py:478-482`）→ 入队快照
> `scenario/services.py:1382` → 前端 `web/src/scene/PropsPanel.tsx:208,303` 场景面板
> `data-testid="scene-common-assertions"` → 门 `PropsPanel.test.tsx:211` + `store.saveAssertions.test.ts`。
> 而 MS 那侧我读实了：`Menu.js:120` 是**脑图里可拖入的 `Assertions` 步骤**
> （`click: () => addComponent('Assertions')`），`ScenarioAssertions.vue:34-38` 给它的类型是
> TEXT/REGEX/JSON_PATH/XPath2/DURATION——**全是响应作用域类型，不是运行聚合**；后端
> `grep "scenarioAssertions|SCENARIO_ASSERTION" --include=*.java`（排除 `/target/`）零命中。
> ⇒ 两侧语义等价，**A21 不是缺口**。「整场通过率/总时长阈值」这类真聚合两侧都没有＝新需求，不进这批。
> 残余只有 **XPath2 一种断言类型**，归 B12 词表（那里另有 `lxml` 未声明的前置纪律，见台账 §142.6）。


MS：`Menu.js:120`（`scenario_assertions`）+ `ComponentConfig.vue` —— 对整场运行结果做汇总断言。

我们：`shared/assertions.py:53-127` 只有逐步断言，`scenario/engine/handlers.py:787`
`h_assert` 明确「对**上一步响应**补断言」⇒ 「整场通过率/总时长/末步某字段」这类断言无处表达，
只能靠末步断言近似。

### A22 批量运营三缺：批量编辑、接口用例批量执行、定义批量移模块

> **【已交付 · 2026-11-28 · D332】三腿全在**：`api_definition_batch_update`（`api_test/services.py:787`）、`api_definition_batch_move`（`services.py:861`）、`api_case_batch_run`（**位置在 `api_test/case_services.py:415`，不在 `services.py`**——我本轮就因为只 grep `services.py` 差点误报「批量执行仍缺」，见台账 `§161.3`）。下面那段是交付前的原文，留痕不删。

MS：`ApiDefinitionController.java:279 /batch/edit`、`:287 /edit-batch`、`:296 /copy-batch`；
`ApiTestCaseController.java:165 /batch/edit`、`:172 /edit-batch`、`:237 /batch/run`（配 `ApiCaseBatchRun.vue`）；
`ApiScenarioController.java:286 /batch/edit`、`:295 /batch/copy`、`:303 /batch/update/env`（批量换环境）；`ApiList.vue:367 handleBatchMove`。

我们：`api_definition_batch_*` 只有 delete/restore，`api_case_batch_*` 同样只有 delete/restore
（`grep name="api_(definition|case)_batch_"` 全清单），**无 batch_update、无 batch_run、定义无 batch_move**；
`web/src/api/CaseList.tsx:451-452` 的批量条确实只有回收/恢复。对照：`scenario_batch_move`/
`scenario_batch_copy`/`api_case_resolve` 都在 ⇒ 是覆盖面漏了接口侧，不是机制缺失。

### A23 接口域没有关注人（follow）

> **【已交付 · 2026-11-28 · D333】关注人三类齐**：`api_test/services.py:116` `_followed_def_ids`、`:126` `_def_follower_count`、`:225` 的 `followed_by_me` 过滤、`:391` 详情回答「我关注了没 / 几个人关注」；接口定义/接口用例/场景三类同批（迁移 0075）。下面那句「零命中」是交付前的读数，留痕不删。

MS：`ApiDefinitionController.java:357 /follow/{definitionId}`、`:372 /update/follows/{definitionId}`、
`ApiTestCaseController.java:256 follow/{testId}`、`ApiScenarioController.java:427 /follow/{scenarioId}`、
`:379 /delete/follows/batch`；`ApiTestCaseController`、`ApiScenarioController` 也各有 follow。
MS 的相关人词表里 `FOLLOW_PEOPLE` 就是这一族（§4-①）。

我们：接口/场景侧 follow **零命中**（`api.tsx`、`scenes.tsx`、后端 api_test/scenario 模块）。
⇒ 与 A7（评审无 follow）是同一个形状：defect/functional_case 有，接口域和评审没有。

### A24 接口关联关系图（API↔API 依赖）

MS：`ApiGraphController.java:17 /relationship/graph/{id}/{type}`、`:22 /relationship/graph/condition/{type}`
+ `ApiDefinitionController.java:336 /relationship/{id}/{relationshipType}`、`:341 /relationship/count/{id}`、
`:346 /relationship/relate/{goPage}/{pageSize}`、`:351 /relationship/add` —— 用例间前置依赖关系维护 + 图形化。

我们：只有 `scenario_references`/`ui_case_references` 这类「谁引用了我」的反查，
没有「A 用例依赖 B 用例」的正向关系表与图。与 A13（定义引用反查）可以并成一批做。

> **2026-11-28 收盘十二裁定：A24 不做，移进 §6（台账 §142.5）。**
> 本行原文有个用词错误要先纠：**那些反查不是表**——`scenario_references`（`scenario/services.py:1013`）、
> `ui_case_references`（`ui_test/case_services.py:572`）、`adb_case_references`
> （`adb_test/case_services.py:507`）全是运行时扫 `step_graph` JSON（`_scan_refs`
> `scenario/services.py:1065`，`REF_KINDS` `scenario/graph.py:40`）⇒ 没有表可扩。
> 而正向边表**我们已经有一张且没有消费方**：`functional_case_relation`
> （`functional/models.py:153-171` + `functional/services.py:1248/1280/1321`）是文档性前后置，
> 执行顺序从不读它；api_test 侧零依赖概念（`api_test/models.py:53-70` 只有 `sort`）。
> api 用例间编排已由场景 `step_graph` 表达，再造一张「A 依赖 B」边表**没有执行消费方**、
> 只会与场景图各说一套＝第二个 `Workspace`（B10 同病），也违反我在 A18 立的「同一件事做两份＝
> 第二个真值源」。图组件不是障碍（`@xyflow/react ^12.12.1` + `elkjs ^0.12.1` 已在
> `web/package.json:20-23`，`scene/Canvas.tsx:9` 在用）。**将来若真做「执行前置依赖」那是引擎特性**，
> 届时连 functional 这一轴一起重裁；顺手记一条既有事实：`functional/services.py:1294-1300`
> 的「防环」只挡自环与直接反向边，三元环建得进去——无消费方的表上补真环检测＝给空房装消防栓，
> 等那个「届时」一起做。


### 接口域 `[形]`/`[无承载]`

- 由接口/场景一键转压测（MS `PermissionConstants` 155/172-173 + `ApiScenarioList.vue:415,689`）：
  我们 `performance` 模块与 api_test **无来源关联** ⇒ 真实缺口，排在 A3 之后一起做才划算。
- Jenkins 触发与结果回读、Dubbo/TCP/WebSocket/SQL 多协议定义、参数值生成器
  （`/generator`）⇒ `[无承载]`：前两者要么依赖 CI 平台、要么要新执行器；生成器属锦上添花。
- 场景两版本字段级 diff（MS `v_node_diff.js`，xpack）：我们有 `scenario_revisions` 快照列表，
  缺字段级对比视图 ⇒ 可降级做，优先级低。


## 3. `[列]` 词表/字段比 MS 窄

| # | 位置（我们） | 我们的取值 | MS v2.10 真值 | 影响 |
|---|---|---|---|---|
| B1 | `backend/app/modules/ui_test/models.py:29` `LOCATOR_TYPES` | 5：id/css/xpath/text/name | 13（`ui-test/.../constants/LocateTypeEnum.java`）：PARTIALLINKTEXT/NAME/CLASSNAME/LINKTEXT/TAGNAME/XPATH/INDEX/ELEMENTOBJECT/ID/CSS/VALUE/ELEMENTLOCATOR/LABEL | 从 MS 迁移或写真实页面时 CLASSNAME/LINKTEXT 这类高频定位方式表达不出来 |
| B2 | `backend/app/shared/custom_fields.py:26-29` `FIELD_TYPES` | 13 | 15（`sdk/.../commons/constants/CustomFieldType.java`）：多 `richText`、`cascadingSelect` | 富文本字段与级联选择（MS 缺陷「模块」字段就是 cascadingSelect）无处落 |
| B3 | `backend/app/modules/testplan/schemas.py:271` `PLAN_LINK_SUBJECT_TYPES` | 5 类，无性能 | MS 计划可挂 功能/接口/场景/UI/性能（见 A3） | 见 A3 **〔2026-11-29 补：性能腿仍缺，已排 D340（测绘见台账 §132 表第 6 行）〕** |
| B4 | `backend/app/modules/schedule/service.py:81` `SUBJECT_TYPES` | scenario/plan/plan_report | **MS 可定时的 7 类（按 `setGroup(ScheduleGroup.X)` 调用点实测，非按枚举成员猜）**：接口场景 / 计划 / 性能 / Swagger 同步 / 报告订阅 / 报告清理 / UI 场景 —— **没有「接口用例」这一类** | 见本行末 **2026-11-29 收盘七四勘误**：原「MS 可定时：接口用例」是**我写错的**，据此订的 D350 前提不成立 **〔拆腿后：性能腿 D340+D366 · Swagger 腿 D345 · UI 场景腿 D380 → **收盘七六裁「假缺口」**（按主体类型理解不成立：本仓场景已可含 `ui_case` 步并被定时，把 `ui_case` 加进白名单反而违反 `test_d226_schedule_plan.py:85` 钉住的 `allowed`；真洞改订 **D384**＝run 行的 `env_id` 不参与执行。逐跳取证见台账 §210.26.1/§210.26.2）· 报告清理腿 D381（本轮新订）· 接口用例腿 **裁不做**〕** |
| B5 | `backend/app/modules/share/schemas.py:8` `_TARGET_PATTERN` | report / plan_report / api_doc | **〔2026-11-29 收盘七五补上引证，收盘十九欠的那笔债结掉〕** MS 目标词表不在 `ShareInfoType.java`（那只 `Single/Batch`＝分享**方式**）而在 `framework/sdk-parent/sdk/src/main/java/io/metersphere/commons/constants/ShareType.java:4` = `Single, Batch, PLAN_REPORT, PLAN_DB_REPORT, API_REPORT`；**枚举只有 3 个目标，实际写进去的值有 6 个**（前端字面量 `shareType = ...` 穷尽 grep，剔 `node_modules`）：`PLAN_REPORT` / `PLAN_DB_REPORT` / `API_REPORT` / `UI_REPORT` / `PERFORMANCE_REPORT` / `Batch`(=API 文档)。**场景报告复用 `API_REPORT`、无独立类型**（`UiScenarioReportService.java:853` 写的是 `UI_REPORT`，场景侧复用见 `ApiScenarioReportService.java:515`）。**缺陷、用例分享：MS 也没有**（`test-track/frontend/src/business/issue` 与 `.../business/case` 下 `grep -rln -i share *.vue` 0 命中，阳性对照同形状跑 `.../business/plan` 命中多处） | **原「MS 分享 6 类：…缺陷、用例…」有我一半脑补**。**收窄后的真缺口只有一条**：`PERFORMANCE_REPORT` —— 我们的 `report` 目标经 `share/services.py:62` 的 `tbl` 字典只认 `RUN_RECORD`，而压测跑次在 `perf_run`（`performance/models.py:60`）⇒ **压测报告分享不出去**，而不是功能入口缺失。**〔收盘七五自查订正〕** 本行原写「症状是 404『分享目标不存在』」错：未知 `target_type` 在 `schemas.py:8` 就被拦成 `string_pattern_mismatch` ⇒ **422**（`.tmp/probe_r75_sharesym.log` rc=0）。真正的隐患是**词表有两份且没有门**：`_TARGET_PATTERN` 与 `tbl` 字典今天 `A==B`，只扩 pattern 不改字典 ⇒ `tbl[type]` 抛 `KeyError` ⇒ `errors.py:90` 兜底 ⇒ **500**；所以 D383 的门要写成跨端集合相等（同 D377/D378/D379 那一族），见台账 §210.21 + 勘误 §210.23。缺陷/用例两类**从本行删掉**（对标没有，做它＝造 MS 没有的能力）|
| B6 | `backend/app/modules/notify/models.py:56,78` | 事件 5 × 对象 3 | `NoticeConstants.java` TaskType 19 / Event 17（含评审、计划用例、API、场景、UI、性能各自的 task） | 见 §4-① |
| B7 | `web/src/api/notifySubscription.ts:36` `RecipientPlaceholder` | CREATE_USER/OPERATOR/HANDLE_USER/FOLLOW_PEOPLE | v2.10 `NoticeConstants.RelatedUser`（`:66-71`）：**CREATOR/EXECUTOR/MAINTAINER/FOLLOW_PEOPLE/PROCESSOR** | 见 §4-① —— 我们抄的是 v3 词表；**D329 复核后收窄成「只换 HANDLE_USER→PROCESSOR」**（EXECUTOR/MAINTAINER 的 UI 落点不在我们这三类对象上） **〔2026-11-29 已落地：`notifySubscription.ts:40` 现为 CREATE_USER / OPERATOR / PROCESSOR / FOLLOW_PEOPLE，改名迁移 0073，见台账 §119/§123〕** |
| B8 | `backend/app/modules/api_test/schemas.py:38` `ASSERTION_TYPES` | 7：status_code/json_path_equals/body_contains/header_exists/response_time_lt/script/regex | MS 断言 + 提取器两套（响应/字段/正则/JSONPath/XPath/时长/脚本 + 变量提取） | 我们靠 `script` 兜住；缺 XPath 断言与**声明式提取器**（场景有 `extract` 步骤，单接口用例没有） |
| B9 | `backend/app/modules/functional/models.py` | 无 `demand_id` | `test_case.demand_id` (+`demand_name`) | 见 A9 **〔2026-11-29 已落地：`functional/models.py:89` `demand_id`（D330，台账 §124）。`demand_name` 有意不做——单号本身即显示文本，理由写在 `functional/schemas.py:112`〕** |
| B10 | `backend/app/modules/iam/models.py:59-68` `Workspace` | 建表但零读写（注释「[三期] 启用,一期仅建表」） | MS 项目/模板/权限字典全挂在 workspace 轴上 | 本轮再次确认：`Workspace` 在 `*/modules/*/ *.py` 里除 models 外**零引用** ⇒ 表是死的 |
| B11 | `backend/app/modules/scenario/engine/handlers.py:840-844` 提取器 | 只认 `from="last_response"` + JSONPath（其余来源**显式报错**，不静默） | MS `ApiExtract.vue:35-37`/`ApiExtractCommon.vue:107-114`：来源含 Body/Header/URL/响应码/Cookie，方式含 JSONPath/**正则**/**XPath** | 跨步骤传值只能从响应体 JSON 取；状态码/响应头传值做不到（好消息：报错文案指路 `header_exists`，不是假成功） |
| B12 | `backend/app/shared/assertions.py:56-103` 断言词表 | 7 类，无 XPath、无响应结构（Document）断言 | MS `ApiTestModel.js:98-105` 另有 XPath2 与 Document 结构断言 | 反向补偿：我们的 `header_exists` MS 侧要写脚本；两侧各有缺，别单向当成纯落后 |
| B13 | `backend/app/modules/mock/schemas.py:83-88` Mock 期望 | path（exact/regex）+ status + body + delay | MS `MockConfigController.java:56 /update/expect`、`:96 /test-data`、`:96/:102/:107` TCP 端口开关：请求级 header/参数/body 组合匹配 + 期望级脚本 + TCP mock | 复杂 Mock（按请求头分流）与 TCP Mock 表达不出 |
| B14 | `backend/app/modules/env/schemas.py:91-105` 环境 HTTP 配置 | 4 个 bool 开关 | MS `EnvironmentCommonConfig.vue:56` hosts 域名→IP 绑定、`EnvironmentSSLConfig.vue` 证书、`environment/history/` 环境变更历史回滚 | 联调常用的 hosts 绑定与证书上传无处配；环境改动无历史 |
| B15 | `backend/app/modules/execution/*` 结果态 | 无 FAKE_ERROR | MS `ApiReportStatus.java:4` 八态含 **FAKE_ERROR** | 见 A16，误报闭环的结果态那一格 **〔2026-11-29 已落地：`execution/services.py:27` 的 `RUN_STATUS_PATTERN` 含 `fake_error`，共享判定在 `app/shared/fake_error.py`（D325，台账 §116）〕** |

> **2026-11-29 收盘十九：本表补状态戳。分桶单位是「行」不是「腿」**，B1–B15 = 15 行逐行只进一个桶，
> 拆出来的腿写在行内。先勘误我自己两处：① 前几轮把这张表叫作「`§2B` 的 B 表」，实际它在 `§3` 底下
> （`§2B` 是接口域 A16–A24 那一节，一个 B 号都没有）；② **本戳第一版按腿分桶（6+4+7+1 = 18 大于 15）
> 并且整行漏掉了 B5**——「桶边界」这个病在我写完 §157 勘误的同一轮又复发了一次，取证见台账 §159.1。
> - **整行已结（3）**：B7 `notifySubscription.ts:40` 已换 PROCESSOR（迁移 0073，台账 §119/§123）·
>   B9 `functional/models.py:89` `demand_id`（D330；`demand_name` 有意不做，理由 `functional/schemas.py:112`）·
>   B15 `execution/services.py:27` 含 `fake_error`，判定桥 `app/shared/fake_error.py`（D325）
> - **已订号、未交付（5）**：B3 → D340（性能腿仍缺）· B4 → D340 + D366（性能腿）**＋ D380（UI 场景）
>   ＋ D381（报告清理）**，接口用例那条腿 **收盘七四裁不做**（MS 无此能力，取证见台账 §210.19.6；
>   本仓接口用例已随计划定时：`testplan/services.py:2809-2814` `_PLAN_RUN_SERVICES`）·
>   B5 → D341（与 A18 同一刀，收盘九裁；**收盘七五结掉收盘十九那笔债**：MS 目标词表已取证在
>   `commons/constants/ShareType.java:4` + 前端 6 个 `shareType` 字面量，**缺陷/用例两类 MS 也没有 ⇒ 从本行删除**，
>   收窄后的真缺口只有 `PERFORMANCE_REPORT` 一条：`share/services.py:62` 的 `tbl` 只认
>   `RUN_RECORD`，压测跑次在 `perf_run` ⇒ 分享不出去。**〔收盘七五自查订正〕** 原写「症状是 404
>   「分享目标不存在」」**是错的**：`schemas.py:8` 的 `_TARGET_PATTERN` 会先把未知目标拦成
>   pydantic `string_pattern_mismatch` ⇒ `errors.py:75` ⇒ **422**，那条 404 今天在这条路上到不了
>   （取证 `.tmp/probe_r75_sharesym.log` rc=0：词表两份 `A==B`、半修演示 `KeyError` ⇒ 500）。
>   D341 的 B5 半边按此收窄，且**扩类必须同批改 `tbl` 字典**（否则 `tbl[type]` 的 `KeyError`
>   落 `errors.py:90` 兜底 ⇒ 500）⇒ 编号 D383 留给它，见台账 §210.21 + 勘误 §210.23）·
>   B11 → D348（提取器来源补
>   `header`/`status`，在途）· B12 → D355（XPath2 腿）+ 其「响应结构（Document）」腿**裁不做**，
>   理由只有一条：**我们没有「响应结构」这个东西可断**（取证见 `§6` 新增那条）
> - **本轮补订号（3）**：B8 → **D355**（XPath 断言，与 B12 同一刀）+ **D356**（单接口用例的声明式提取器）·
>   B13 → **D357**（按请求 header/参数组合匹配；TCP mock 不做）· B14 → **D358**（hosts 域名→IP 绑定；
>   证书不做；环境变更历史并进 D344）
> - **整项裁不做（4）**：B1 不扩定位词表（执行分支先行，台账 §143.1）· B2 `richText` /
>   `cascadingSelect`（见 `§6` 末两条）· B6 维持现状（台账 §132.5）· B10 `Workspace` 不做也不删表（`§6`）
> - 相加 3 + 5 + 3 + 4 = **15 = 行数**。⇒ 口径：**穷尽式的分母只能是行**，一行拆多腿时各腿可以
>   进不同结论，但桶计数按行算；桶名里写清「整行」还是「腿」。

> **2026-11-28 收盘四复核：这张表有 3 行已经过期（表本身不改，行留着当判据出处）。**
> - **B9 已结（D330 / 审计 A9）**：`functional/models.py:89` 现在有 `demand_id`（`String(120)`、`index=True`），
>   且注释写明「只一列，它同时是标识与显示文本」——MS 的 `demand_name` 是**有意不做**的第二列，不是漏了。
> - **B15 已结（D325 / 审计 A16）**：`execution/services.py:27` `RUN_STATUS_PATTERN` 已含 `fake_error`，
>   判定桥在 `app/shared/fake_error.py`（`services.py:19` import `terminal_status`）。
> - **B7 已落地**：`web/src/api/notifySubscription.ts:40` 现在是 `CREATE_USER|OPERATOR|PROCESSOR|FOLLOW_PEOPLE`，
>   行里那句「收窄成只换 HANDLE_USER→PROCESSOR」已经从提议变成事实。
> **B6 不过期**：实测 `notify/models.py:56` 事件 5 值（D321 从 3 扩来）、`:78` 对象 3 值，与表里写的
> 「事件 5 × 对象 3」一致。**教训同族复现**：写表那天这几列是真的，是我后来又落了三批才让表变旧的——
> 「差集文档是快照不是真相」这条对**我自己刚写的表**同样成立，取数要看磁盘。

> **同日第二刀：B13 / B14 的「现状」列是写错的，不是过期的。** 这两行是我裁定 §7 漏排项时
> 从这张表里抄去用的，抄完才去读码——读回来两处都不对，所以勘误的是**表本身**：
> - **B13**：`mock/schemas.py:83-88` 实为 `match_type / status_code / headers / body / delay_ms /
>   priority`。表里漏了两件要紧的：① 这里的 `headers` 是**响应头**（`services.py:17` 注释自陈
>   「headers/body 是响应内容，没有稳定标量比较语义」），不是「按请求头匹配」；② `match_type`
>   有 **exact / prefix / regex** 三种（`services.py:101-105`），表里只写「exact/regex」。
>   TCP mock 与「请求维度匹配」是两个缺口，不该并在一格里。
> - **B14**：`env/schemas.py:91-105` **不是「4 个 bool」**——那段是 `EnvRuntime` 的 docstring +
>   字段区（vars / headers / timeout_ms / env_name / **domains** / http / fake_error / scripts），
>   http 的键在 `env/services.py:91-93`（follow_redirects / verify_ssl / http2 + Cookie 共享）。
>   更要紧的是**我们早就有 `domains`**：`shared/env_domains.py` 整文件就是它（模块就近 → 默认域名 →
>   缺了抛 `DomainMissing` 报错而非静默发），已接进执行链 `api_test/services.py:956`。
>   结论仍成立但理由要换：MS 的 hosts 是「URL 不动、只换解析目标并保住 Host 头」，我们的是
>   「按模块重写 base URL」，**两个功能不等价**，不是「无处配」。
> **这条比前一条更难看**：前一条是「表被后来的改动跑旧了」，这一条是「表写的那天就没读码」。
> 而且它是我**自己写的表**——自己写过的东西会被当成引用，这比信别人的更容易过关。
> 已在台账 §132.5 同步裁定（B13 排请求维度匹配、TCP 不做；B14 证书不做、环境历史并给 A12）。

> **2026-11-28 收盘十三：B 表尾部三裁落定（B1/B2/B11），15 行全部有裁定（台账 §143）。**
> - **B1 不扩词表**：`_selector`（`execution/ui_core.py:74-87`）只有 5 个分支且落不到就
>   `raise ValueError`（无 css 兜底）——在补执行分支之前把 CLASSNAME/LINKTEXT 塞进枚举＝造一批
>   「存得进去、跑起来必抛」的半死元素。要做的只有把 `commands.py:36` 与
>   `web/src/ui/commands.ts:37` 两份手抄收成引用（同 D341「手抄收成一份真值」的静态门口径）。
>   新定位类型的准入＝同一 PR 里执行分支 + 前端门 + 单测三件齐全。
> - **B2 不扩词表**：现有 13 种端到端全通（校验 `custom_fields.py:82-134`、控件
>   `web/src/ui/CustomFields.tsx:51-121`）。`richText` 与 `cascadingSelect` 裁不做、移进 §6。
> - **B11 只补 `header`/`status`**：来源守卫实为 `handlers.py:840-844`（**本表旧引 `771-777` 是
>   错的，那段是 wait/timer**，已就地只改指针）；`_response_view`（`:161-173`）已带 status +
>   headers，两来源零新增数据；`cookie`/`url` 语义分叉不做。**勘误**：我们的提取规则形状是
>   `{var, from, expr}`（`PropsPanel.tsx:724`），**没有 `method` 字段**——测绘报告那句「来源 6 种/
>   方式 4 种」说的是 MS 的表单，不是我们的。⇒ 与 B1 收口同批，**新开 D348**（无新表、无迁移）**〔D348 已落地 2026-11-29，四腿变异 4/4，台账 §144〕。
> - 至此 B 表 15 行全有裁定：B5 收盘九、B6/B10/B13/B14 收盘五、B12 §142.6（前置＝`lxml` 在
>   `pyproject.toml` 显式声明）、B1/B2/B11 本节；B7/B9/B15 已结。

## 4. 按 v3 口径判过、按 v2.10 必须重判的四条（旧台账更正）

① **通知占位符词表抄错了世代。** `web/src/api/notifySubscription.ts:17-19` 明写「对齐 MS 的
CREATE_USER / OPERATOR / HANDLE_USER / FOLLOW_PEOPLE」，`:94-100` 也按这四个词渲染下拉。
但 **v2.10** 的 `NoticeConstants.RelatedUser`（`:66-71`）是
`CREATOR`（创建人）/ `EXECUTOR`（负责人-评审人）/ `MAINTAINER`（维护人）/
`FOLLOW_PEOPLE`（关注人）/ `PROCESSOR`（处理人）。CREATE_USER / OPERATOR / HANDLE_USER 是
**v3 才有的写法**。⇒ 若将来和 v2.10 实例做数据/模板对齐，订阅配置对不上；且 v2.10 有 `MAINTAINER`
（用例维护人）这个我们完全没有的收件人维度，它恰好是「用例改了要通知维护人」这条高频诉求的承载。 〔**2026-11-29 收盘十八更正**：本句的「完全没有」只对了一半——**MS `maintainer` 这个维度我们有承载位**：`functional/schemas.py:312` 与 `functional/services.py:1038` 都写明「责任人（MS maintainer，D281 有列后…）」，即 `owner` 轴就是它。真正缺的只是**订阅词表里那个占位符**，而这一条台账 §119.1 已经裁过不补（`notify/models.py:101 RECEIVER_PLACEHOLDERS = ("CREATE_USER", "OPERATOR", "PROCESSOR", "FOLLOW_PEOPLE")`，`:96` 注释直指那条裁定）。⇒ 本句应读作「数据有、订阅入口按裁定不开」，不是「维度不存在」；**「完全没有」在这种「一层有一层没有」的维度上永远是错的分母**。见台账 §156.2。〕
**裁定：接 A1 收件箱时一并把词表换成 v2.10 五元（含 MAINTAINER），并在注释里注明基线世代。**

> **⚠ 2026-11-28 D329 复核推翻本条裁定的内容（详见台账 §119.1）**：把 `NoticeConstants.RelatedUser`
> 的五个常量当成「五个都能勾的收件人」是只读枚举不读消费方的结果。逐条取证后：
> `EXECUTOR` 的 UI 落点只有**测试计划**（`TestPlanTaskNotification.vue:356,:387` unshift）；
> `MAINTAINER` 的 UI 落点只有**用例评审**（`TestReviewNotification.vue:188`）；
> `PROCESSOR` 的 UI 落点只有**缺陷**（`DefectTaskNotification.vue:182,:194`）。
> 我们的三类订阅对象是缺陷 / 功能用例 / 计划 ⇒ **该换的是 `HANDLE_USER`→`PROCESSOR` 一个词**，
> `MAINTAINER` 与 `EXECUTOR` 在这三类对象上没有承载列，加进词表就是一道画得出来、解不出人的死选项。
> 另外 `OPERATOR` 在 v2.10 的 `RelatedUser` 里确实不存在，但**这不是漏抄**：v2.10 的正文签名固定是
> `${operator}创建了xxx`（`TestCaseNotification.vue:57`），操作人走模板变量、从不作为收件人选项。
> 我们的 `OPERATOR`（本次操作人）因此是**有意分歧**，注释要把这条写清，否则下轮又当落后重判。

② **看板视图判错了轴。** 旧台账把「看板视图未做」挂在功能用例补列条目下
（`docs/2026-11-24-metersphere-parity-gap.md` §P1 第 6 条）。但 **v2.10 里没有任何看板**
（i18n 与实例在线 bundle 全查 `看板` 零命中）—— 看板是 v3 的形态。
⇒ 按业主给的基线，这一条**不是缺口**，从待办里摘掉；若要做得写成「我们主动超出基线」，别写成「补 MS 缺口」。

③ **需求关联不是插件。** 见 A9，旧台账 line 116 的
「`FunctionalCaseDemandController 6` / 无 / **需求关联，MS 走插件 C7**」整行作废，
v2.10 是社区 `batchRelateDemand` + `test_case.demand_id`。

④ **UI 测试整块的「企业版」定性要更精确。** `G:\meterspher\ui-test\...\xpack\controller\`
下是 UiDefinition/UiAutomation(=场景本体)/UiScenarioModule/UiScenarioReport/UiSchedule/UiElement… （企业包；
收盘七五按文件名为准勘正，`UiScenarioController`/`UiReportController` 里的前者不存在、后者在但不承担场景本体），但
`ui-test/.../plan/controller/TestPlanUiScenarioCaseController.java` 在**社区包**，
`LocateTypeEnum`（B1）也在社区常量包里。⇒ 不能整块拿「UI 是 xpack」豁免掉 B1 和定位方式差异；
豁免范围只到「UI 场景实体与 UI 报告」（A4 的裁定）。

## 5. `[死控]` 我们自己的 UI 有控件没消费者

### C1 「我的」页的语言与主题两个选择器是死的

`web/src/pages/me.tsx:22-58` 有 `theme`（默认 `system`）与 `language`（默认 `zh-CN`）两个控件，
`:107-114` 把它们打包进 `prefs:{theme,language}` 存进偏好并 toast 保存成功。但：

- **主题**：真正生效的是 `web/src/ui/themeMode.ts`（localStorage 键 `tp_theme`），
  由 `layout/shell.tsx:109-115` 的 `ThemeToggle` 写。`me.tsx` 存的 `prefs.theme` 没有消费者。
- **语言**：`web/src/app.tsx:222` 硬编码 `<ConfigProvider theme={theme} locale={zhCN}>`，
  全仓无 i18n 资源目录（`web/src` 下无 locale/i18n/lang 目录）。⇒ 选英文不会有任何变化。
- `web/src/pages/me.test.tsx:85` 只断言「存进去能读回来」⇒ **测试全绿而功能无效**，
  是第八道差集最典型的形状（文案承诺「主题/语言」，兑现只有往返存值）。

**裁定（本轮即修，不排队）**：要么接上（主题：写入 `tp_theme` 同一入口；语言：删掉控件，
因为多语言是 `[无承载]` 级工程），要么删控件。我倾向：**主题接通、语言控件删除**，
并给 `me.test.tsx` 补「切主题后 shell 的 data-theme 真的变了」与「页面上不再出现语言选择器」两条断言。

## 6. `[无承载]` 明确不做（含理由）

- 企业版专属：企业报告模板（`EnterpriseTestReportController`，在线字典 0 条 `ENTERPRISE_REPORT` 权限）、
  功能用例脑图企业增强、MFA/LDAP/OAuth/SAML/CAS（社区包内零命中）；UI 场景本体与报告（xpack 包）。
  **〔收盘七六勘误〕** 本行原把「定时」也列进来、并把三者都记成 xpack：
  ①定时作业体其实在社区包（`ScheduleGroup.java:5` + `sechedule/UiScenarioTestJob.java:31`，见本文件 A4 段与台账 §210.25.3）；
  ②本仓这边「场景含 `ui_case` 步骤 → 定时」这条链今天已通（台账 §210.26.1）。
  ⇒ 这一条**只剩「UI 场景本体与报告」是明确不做**，UI 场景的定时能力不由本条排除。
- 基础设施依赖：JMeter 引擎执行、`.jtl`/InfluxDB 指标、节点控制器（`node-controller`）、
  Kafka/MinIO、`gateway`/`eureka` 微服务治理 —— 本机没有这套（memory `project-local-infra-no-docker`
  只落了 MySQL84 + Redis），接了跑不起来。
- 第三方 SaaS 双向同步：`IssuesController` 的 third-part 平台同步、需求平台（Jira/ZenTao/Azure）真实拉取。
  我们只做 A9 的「自由文本单号绑定」，与 MS 未配置平台时的行为一致。
- 工作台式聚合：`workstation` 模块我们已有 `workbench`（D324 五块面板），不再重做。
- 用例版本历史：见 A10 裁定（本轮维持不做）。
- UI 场景独立实体：见 A4 裁定（用通用场景承载，写成主动设计而非缺口）。
- 接口关联关系图 A24：见 A24 收盘（正向边表无执行消费方＝第二个 `Workspace`；场景 `step_graph`
  已承载编排）。**附带一条待办事实**：`functional_case_relation` 的「防环」只挡二阶环
  （`functional/services.py:1294-1300`），若将来真要按拓扑序消费它必须先补真环检测。
- 场景级聚合断言（整场通过率/总时长阈值）：两侧都没有，属新需求不是复刻缺口；场景级公共断言本身
  已在（`Scenario.common_assertions`，见 A21 收盘）。
- 自定义字段 `richText`（B2 裁定不做，台账 §143.2）：全仓无富文本编辑器依赖、无 sanitizer，
  先开富文本＝存储型 XSS 面；准入前置是引 sanitizer 并过设计文档 §13 条款 2 的重依赖评审。
- 自定义字段 `cascadingSelect`（B2 裁定不做，台账 §143.2）：需要层级 option 结构与级联控件，
  我们只有扁平 option（`custom_fields.py:68` `_check_options` 会拒嵌套值），属新需求不是复刻缺口。
- 执行资源池调度（A25，台账 §154.3）：`platform_ops` 的 `ResourcePool`/`Plugin`/`ServiceIntegration` 三张表**零消费方**（`grep -rn 'ResourcePool|resource_pool' backend/app` 排除本模块后 0 命中）。UI 已如实写明「容量是登记值：执行仍由单个后台 worker 消费」（`PlatformOpsTab.tsx:289`），插件侧 `loadable` 恒 false。形状与 §141 的 `Workspace` 同族。MS 那侧资源池真能选节点跑，但本机没有多执行机（memory `project-local-infra-no-docker`）⇒ **裁不做、且不删表**（登记面是「我们没有调度器」这件事的载体）。
- 邮件/LDAP/OAuth/SAML/CAS 配置页（沿用 §6 首条判定，台账 §154.3 复核）：本轮复核确认前端**没有假页签**——`web/src/pages/systemParameters.tsx:3` 与 `:136` 两处明写「不造邮件/LDAP 等带凭据的假页签」。这是 C1 死控的反面：**缺失但有诚实文案**不算缺口，记此防止下一轮当 C 类重新发现一遍。
- JMeter 脚本（`.jmx`）上传与第三方库（`JmeterFileController`、`ApiJMeterFileController`）：`perf_case`（`performance/models.py:27`）是「单接口 + 并发/时长/ramp-up/think-time」模型，**没有 JMX 承载位**（列只有 method/url/headers/body/assertions/concurrency/duration_seconds/ramp_up_seconds/think_time_seconds/timeout_ms/env_id，`grep -n 'Mapped\['` 全量核过）。接 `.jmx`＝先引 JMeter 引擎 ⇒ 属本节「基础设施依赖」那条，维持不做。
- Prometheus 指标查询（`MetricQueryController`、`PrometheusController`）：`prometheus_url` 我们**只存不读**（`platform_ops/models.py:24` 词表 + 前端表单，`grep -rn prometheus_url backend/app` 除词表外 0 命中）。**同页四键里三把都只存不读**：`selenium_grid_url`/`help_url`/`prometheus_url` 后端零消费者，只有 `site_url` 有真消费方（分享链接与 Mock 公开地址按它拼，`web/src/api/systemParams.ts:5-6`）。本机无 Prometheus/InfluxDB ⇒ 维持不做。

- 响应结构（Document）断言（B12 第二腿，2026-11-29 收盘十九裁不做）：`shared/assertions.py` 全文无
  `structured` / `document_assert` / `response_schema`（同文件 `regex` 分支在 `:72`，是这条阴性 grep 的
  阳性对照）。**主因是结构性的，不是「已有替代品」**：MS 的 document 断言绑的是「接口定义里声明的
  响应结构」（`ApiTestModel.js:861` 的 `document` 里 `jsonFollowAPI` / `xmlFollowAPI` 两个开关就是
  「跟随接口定义」），而我们的 `ApiDefinition`（`api_test/models.py:23-37`）**只有 `request` 一列，
  没有任何响应侧字段** ⇒ 没有可跟随的定义结构，这个断言**在本仓没有承载位**。
  次要理由才是替代品：单接口用例的响应校验已由 `json_path_equals` + `script` 覆盖日常需求。
  ⇒ 若将来真要，前置**不是** `lxml`（那只是 XPath 那条腿的依赖，两条腿别混），而是**先给接口定义
  加响应结构模型**（一次模型 + 迁移 + 录入面 + 文档渲染的改动），到那时它就不是「补一个断言类型」
  而是「补一个域」，要单独立项。

## 7. 我的建议排序（供下一刀取用）

**先说明一件事**：接口域（§2B）的差集比第一轮判断大得多，其中 **A16 误报闭环**是「表已建、
执行核从不消费」这种最容易被当成已完成的一块，我把它排在第一梯队。

1. ~~**A16 误报闭环**~~ **〔已完成 2026-11-28 · D325〕**（规则库已有 5 个服务，缺执行期判定 +
   FAKE_ERROR 结果态 + 报告列/筛选 + 环境开关；四段必须一起接，只接一段就是死代码）——
   四段一起接完，取证见台账 §116；本轮另开 **D326**（环境覆写到不了引擎，见台账 §116.6）
2. ~~**A8 缺陷 Excel 导入**~~ **〔已完成 2026-11-28 · D327，取证见台账 §117〕**（最便宜、堵的是真实迁移场景，照 `functional/exchange.py` 现成结构）——
   后端 `defect/exchange.py` + `defect/routes.py`（multipart/文件流走独立 router，理由见其 docstring）
   三条端点 + 前端缺陷页三个入口（下载模板 / 导出 Excel / 导入）；契约 1 禁 defect→functional，
   所以是结构照抄、词表自己长
3. ~~**C1 语言/主题死控**~~ **〔已完成 2026-11-28 · D328，取证见台账 §118〕**主题选择器接通 `themeMode.setPref`（与顶栏 ThemeToggle 同一个 zustand 单例），语言控件删除（`app.tsx:222` 硬编码 `locale={zhCN}`、全仓无 i18n 资源，属 `[无承载]`），`prefs:{theme,language}` 往返一并删；四条变异腿全 APPLIED_RED
4. ~~**A1 站内信收件箱**~~ **〔已完成 2026-11-28 · D329 + D331，取证见台账 §119/§120/§123 与 §129〕**
   顶栏铃铛 + `/messages` 消息中心 + `notify_inbox`（迁移 0072/0073）；余部 REPLY 由 D331 结：
   新增第 4 个钩子 `core.inbox_event`→`notify/inbox_hooks`（不读订阅、收信人由发射点给、永不碰渠道），
   **REPLY 不进 `SUBSCRIPTION_EVENTS`**；顺带把 §4-① 那条词表改名（HANDLE_USER→PROCESSOR，迁移 0073）
   与本文 A1 引的 MS 取证一起更正（v2.10 根本没有「被回复的人」，见台账 §129.1）
5. ~~**A9 需求关联**~~ **〔已完成 2026-11-28 · D330，取证见台账 §124〕**（迁移 0074 落 `demand_id` +
   批量端点；本轮另抓到 `CaseBatchUpdateIn` 漏挂校验器——批量吃空串回 200，是真 bug）
6. ~~**A22 批量运营三缺 + A23/A7 follow 补齐**~~ **〔已完成 2026-11-28 · D332/D333/D334，
   取证见台账 §126/§127/§128〕** 接口侧 `batch_update`/`batch_run`/定义 `batch_move`（D332）、
   接口定义/用例/场景三类关注人（D333，迁移 0075 一条建三表）、评审关注 + 评审 `batch-move`
   （D334，迁移 0076）。A7 那句口径已钉死：**MS 的 `/batch/move` 动的是评审本体挂哪个模块**，
   不是「把用例在评审之间搬」（后者早已由 `review_case_associate` 覆盖，不是缺口）。
7. ~~**A7' 报告整跑重跑 / 只重跑失败**~~ **〔两条腿已在树上 2026-11-29，取证见台账 §147.1：`run_rerun_failed` + `task_rerun`；整跑重跑不认领计划关联这一洞另订 D349，见 §147.3〕**（`run_rerun_step` 已在，批处理即可；
   报告改名/删除/导出**维持不做** —— `reports.tsx:3-4` 的审计事实条款是对的）
8. ~~**A20 场景引用场景**~~ **〔已完成 2026-11-28 · D338，取证见台账 §130〕**
   `scenario` kind 开放（保存期 `check_scenario_refs` 管环/深度/跨项目/回收站四问，执行期
   `handlers.h_scenario` 吃同一把尺）；跨图深度单立成 `MAX_SUB_SCENARIO_DEPTH = 3`，
   与单图 `MAX_DEPTH = 10` 是两把尺；子场景不能改环境/超时/取消信号、变量不回父（有意分歧）；
   反查轴与 `REF_KINDS` 分开（`scenario` 不进资产分桶）
9. ~~**A5 + A6 XMind 导出导入 → 评审/计划脑图**（同一套 minder 底座，先文件再视图）~~ **〔A5 文件腿已落地 2026-11-28 · D339，门禁 ① 退出后收尾，见台账 §133；A6 视图腿订号 D342，裁定「只批状态、不新开结构写端点」见 §134〕**
10. **A3 性能进计划 + B4 定时扩类 + 接口→压测入口**（三者一起做才划算） 〔**2026-11-29 收盘廿五更正：括号里那句「三者一起做才划算」是没读代码写的排序建议，本轮测绘后拆开**——三条腿的前置互不相交：**进计划**＝纯读侧＋词表（仍叫 D340，已收窄）；**定时**＝前置是一个今天不存在的 celery 任务（`grep -c perf app/worker.py` → 0），另订 **D366**；**接口→压测**＝纯写侧复制，另订 **D365**。地基事实（本文 A3 小节没写）：**压测根本不写 `run_record`**，它自带 `perf_run`（`performance/models.py:52`），`execution/services.py:32` 的 `SUBJECT_TYPE_PATTERN` 也没有 `perf_case` ⇒ **只把 `perf_case` 塞进 `PLAN_LINK_SUBJECT_TYPES` 得到的是假功能**：关联建得起、页签画得出，而计划状态读 `run_record`（`testplan/services.py:1903`）⇒ 压测跑一百次那条永远显示「没跑过」。MS 的口径（关联行自带 `loadReportId`+`status`，`TestPlanLoadCaseStatus` 只有 run/error/success）读过了、**裁不抄**（与我们「关联表不复制执行结论」那条不变式冲突）。`perf_case` **不进 `_PLAN_RUN_SERVICES`**：`perf_case_run` 同步跑到 duration 截止（上限 60 s），塞进 `plan_execute` ＝ 一个 HTTP 请求同步串 N×60 秒。同轮另抓到已在树上的 **D364**（`testplan/services.py:2164` 的分类型 `counts` 是第二份手写词表，`:288` 那道 import 断言管不到它）。取证、裁定与残留见台账 **§173**。号段真值：**D339–D366 已占，下一个空号 D367**。〕
11. **A2 测试分析 / 用例数交叉分析**（唯一整块缺失的一级菜单，工作量最大，单独开一批） 〔**2026-11-29 收盘十八更正**：括号里「唯一整块缺失的一级菜单」与 A2 小节末尾那句是**同一句话的第二份手抄**——那一处已在收盘十七就地勘误（结论恰好没错、推理没有分母），**而这一份没人管，又活了两天**。这是第十一道「同一枚举两端手写」的文档形态第二例（第一例＝§151 的差额列）。**同一结论在文档里出现两次，改一处＝制造两处互相矛盾**。⇒ 新口径见台账 §156.4：结论只在**一处**写，其余位置写指针。分母真值：MS 163 个控制器（`grep -rl '@RestController'` 逐目录数，台账 §154.1），report-stat 只是其中一个目录的 6 个。〕
12. **A17 Swagger URL 定时同步、A11 模板复制、A12 单条时间线、A13 + A24 引用反查与关系图、
    A15 HAR 导入、A21 场景级断言、B1/B2/B5/B11/B12 词表**
    （**A13 已按 2026-11-28 测绘改范围并订号 D335**：接口定义那一轴本来就有，真缺的是
    「不带 `plan_id` 的计划反查」，见本文 A13 的事后勘误）
    **〔2026-11-28 收盘十二：本项尾部五裁全部落定，取证见台账 §142〕**
    A17 做＝**D345**（定时管道与覆盖更新全在，只缺「谁存这个 URL」）；A11 做＝**D346**
    （难点是自定义字段克隆 + `field_id` 重映射，不是复制）；A15 只做 HAR→接口定义＝**D347**
    （HAR→场景结构不通：导入器只产 `ApiDefinition`）；A21 **裁不做**（前提假，见该处勘误）；
    A24 **裁不做**、移进 §6；A12 已在收盘十一订 **D344**。B 词表只裁得动 B12（XPath2，
    前置＝`lxml` 先在 `pyproject.toml` 显式声明）；B1/B2/B11 已在**收盘十三**裁完（见 §3 表末那块：
    B1/B2 **不扩词表**、B11 只补 `header`/`status` ⇒ **D348**）。
    ⇒ **本项 12 的 A/B 全部有归属或裁定。号段真值：D339–D348 已占，下一个空号 D349**
    （本行旧写「下一个空号 D348」已被收盘十三取代；迁移号一律 `alembic heads` 现算，见台账 §141.5）。 **〔2026-11-29 收盘十六更正：本项 12 的 A/B 截至收盘十三看似全部有归属，本轮证伪一处——A15 那格「只做 HAR→接口定义」盖住了同一条审计项的第二腿「吃 MS 自有导出包」，它从没进过任何一刀；已就地裁定不做并给出便宜替代（用 MS 自己的 OpenAPI3 导出做互操作 fixture），取证与理由见台账 §152.2。同轮另扫出 B4 的第二腿（接口用例定时）是同源孤儿，已订 D350（§151.2）。口径补一条：一个审计项写了多个子缺口时须逐子项查归属（§152.3）。号段真值：D339–D350 已占（D349＝§147.3 重跑认领计划链接、D350＝§151.2 接口用例定时），下一个空号 D351。〕**
13. 维持不做：A4、A10、A14、A19 的删除腿、§2B 末尾的 `[无承载]` 三项、§6 全部 〔**2026-11-29 收盘十七**：本项 13 的「§6 全部」自本轮起含 A25 资源池调度、LDAP 假页签复核、.jmx 上传、Prometheus 查询四条（取证见台账 §154.3-§154.4）。号段真值：D339–D350 已占，本轮新订 D351（公共脚本接进执行链，§154.2）、D352（场景参数化变量 LIST/COUNTER/RANDOM/CSV）、D353（占位符函数库 `${__*}`），下一个空号 D354。〕〔**2026-11-29 收盘十八**：本项 13 的「A19 的删除腿」扩成「A19 的改名/删除/导出三腿」——改名那条的实底是**根本没有标题列**（`run_record` 只有 `subject_name` 快照名），导出那条由 D230 计划报告导出承载；取证见 A19 节末。号段真值不变：**D339–D353 已占，下一个空号 D354**；本轮**一个新号也没订**（收盘十八只做状态层勘误，10 条开放项全部早有归属，`grep` 见台账 §157.2）。〕〔**2026-11-29 收盘廿六：D352/D353 测绘收盘，落点从「没定位」纠正成「三处同批改」**——§154 留的那条残留「场景变量在前端的落点我没定位」是**一条没有阳性对照的阴性 grep**：编辑面一直在，`git show HEAD:web/src/scene/PropsPanel.tsx | grep -c 变量` → **12**，表格与 testid 齐全（`PropsPanel.tsx:241` 标题「场景变量」、`:242` `scene-var-table` / `var-key-i` / `var-val-i`、`:256` `var-add`「加变量」，保存过滤在 `scene/store.ts:1260`，调试临时层同形状在 `scene/DebugDrawer.tsx:286`）。地基取证：入参 6 处 schema 全是 `dict[str, str]`（`scenario/schemas.py:77/105/206/254/490/565` + `api_test/schemas.py:403`），实测 `variables={"a":123}` → `ValidationError` ⇒ **D352 是三处同批改**（后端词表 + 前端三列 + 保存过滤），只改一半会在入参层 422。**D353 的验收被我原来的假设写错了**：探针实测 `${__uuid()}` 今天是**原样透传**（不报错），裸写 `${__counter}` 才撞 `MissingVar`→422，`$${x}` → `$1`（**没有转义规则**），且 `sub` 单趟 ⇒ 变量值里的占位符不二次展开（这条单趟是既有不变式，加了函数库也不改成双趟：双趟＝把用户存的密码值当模板再解析一次）。裁定：新增 `shared/functions.py`，`__` 前缀认得出但表内没有 ⇒ 新增 `UnknownFunc` 沿 `MissingVar` 同路转 422（静默透传＝把字面量 `${__uuid()}` 当密码发给靶机，是假绿）；验收必须落在 **api/adb/ui/场景四条渲染腿**（`execution/core.py:115`、`adb_core.py:119`、`ui_core.py:121`、`scenario/engine/context.py:122-123`），只给 `functions.py` 写单测属于「单测全绿而某条腿没接线」。**D352 不阻塞 D353**：LIST/COUNTER 是有状态求值器，动手前必须先跑一次 `render` 打点探针定「一次引用算哪一次」（线性 3 步 / 循环 3 轮 / 数据集 3 行三条计数轴，`runner.py:387` 每行从场景层重出发）；探针没跑之前任何 COUNTER 设计都是猜。**新订 D367**：`${...}` 三种归宿（求值／放过／报错）并存后「想写一个字面量 `${prod_host}`」没有表达手段 ⇒ D353 与 D367 同批，一次把词法定成「`__` 命名空间认不出即错／其余放过／显式转义＝字面量」。取证与裁定见台账 **§174**。同轮顺着「COUNTER 的计数轴」又摸到一条已在树上的口径洞并订 **D368**：场景 HTTP 步骤把同一个模板**渲染两次**（`handlers.py:285` 那份只喂 detail、`run_api` → `execution/core.py:115` 那份才是真发出去的；单接口腿只渲染一次且落库的是**未渲染模板**）。今天因为 `render` 是纯函数所以看不出来，但 **D352 的有状态变量与 D353 的 `__time`/`__randomInt` 一落地就会让「报告写的 uuid」与「靶机收到的 uuid」是两个值**——⇒ 顺序裁成 **D368 → D353（含 D367）→ D352**。另：计数轴在纯函数层就能定（一个小请求对象 `render_deep` 就调 6 次 `render`、同一个 `${c}` 占 4 次）⇒ COUNTER 只能按「一次步骤执行」计，装配点是 `handlers.py:270 step_vars`；我原计划等门禁 ① 交树再打点探针，其实不必。取证见台账 **§174.8**。号段真值：**D339–D368 已占（本轮新订 D367、D368），下一个空号 D369**。〕〔2026-11-29 收盘廿六后半：MS 只读测绘回来，三条改写本项口径。**① 名字**——MS 无 `__uuid`/`__randomInt`，拼写是 `${__UUID}`/`${__Random}`/`${__time}`（`constants.js:187/179/157`，`JMETER_FUNC` 分母 **49**，按 `type:`/`name:`/`description:` 三数一致；我第一次数成 47，漏的是 `${__jexl2}`/`${__jexl3}`＝函数名里的数字被我字母类正则截断）；D353 未开工 ⇒ 首批三条直接改 MS 拼写。**② 口径**——MS 不求值函数，`ApiLocalRunner.java:30` 交 `StandardJMeterEngine`，未知函数名在`CompoundVariable.java:217` `return new SimpleVariable(functionName)` **静默降级成变量名**；我们的 `UnknownFunc`→422 是**有意偏离 MS**（透传字面量会原样进密码字段发靶机，MS 那侧由引擎兜底），记账与验收里一律写「比 MS 更严的偏离项」，不许写「对齐 MS」。**③ D352 拆腿**——MS 的 LIST 不是按下标轮换：`ElementUtil.java:799-806`（场景）与 `:825-832`（环境）在装配期 `split(",")` 展开成 `name_1…name_n` 具名变量，引用方写死下标 ⇒ **我 §174.5 那句「LIST/COUNTER 是有状态求值器」LIST 半句作废**，有状态的只有 COUNTER/RANDOM/CSV；于是 **LIST 腿不再被计数轴探针阻塞**，可与 D353 同批或更早。COUNTER 在 MS 是 JMeter `CounterConfig`（`ElementUtil.java:185-205`，`value` 存的是输出格式，四格＝起始/结束/增量/格式），同一变量可挂循环内(`MsLoopController.java:53`)／场景(`MsScenario.java:128`)／单接口(`ElementUtil.java:850`) 三个作用域；RANDOM 是 `RandomVariableConfig`（`:207-226`，`outputFormat=value`、min/max 单列字段）。CSV：`ignoreFirstLine` 写死 false(`:166`)、`recycle` **写死 true**(`:168`) ⇒ MS 场景 CSV **没有「取完即停」选项**；`shareMode` 分 thread(`MsLoopController.java:52`)／group(`MsScenario.java:127`、单接口 `ElementUtil.java:849`)；行游标与 EOF 语义在 JMeter 侧，MS 仓库取不到证。前端侧 MS 每种类型一个弹窗（`EditConstant`/`EditListValue`/`EditCsv`/`EditCounter`/`EditRandom.vue`），且同一枚举在前端**手写两遍**（`VariableList.vue:31-35` 筛选 + `:53-57` 新增下拉，第十一道连 MS 也犯）⇒ 我们的 `scene-var-table` 两列装不下 COUNTER 四格，改造面是「类型下拉＋按类型换参数区」，不是加第三列。号段不变：**D339–D368 已占，下一个空号 D369**。取证见台账 **§174.9**。〕〔2026-11-29 收盘廿六后半（续，§174.10）：D367 的前置取证闭合，**转义只能自定、不许写「对齐 MS」**。纯 python 扫 MS 源 5914 个文件（跳过 target/node_modules/dist/static/.git）：**`$${` 0 处**；阳性对照同一段扫描里非空——`${__` 26 文件 / 162 次、`${__UUID` 4 文件（`constants.js:152` 占 49 次）⇒ MS 仓库内根本没有转义词法，而且 `FunctionParser`/`FunctionUtils` 源码不在仓库（`pom.xml:59` jmeter 5.5 以 JAR 引入）⇒ **JMeter 自己的转义语义在仓库外，证不了，不阻塞 D367**。裁定：`$$` 紧邻 `${` ⇒ 落一个字面美元符并把括号内原样保留；「求值／报错／放过」三归一——① 已注册的 `${__名(参)}` 才求值；② `${__…}` 未注册 ⇒ `UnknownFunc` 报 422（本项是**比 MS 更严的偏离**，见上条）；③ 其余不含双下划线的 `${…}` 一律原样放过；④ 字面量只能靠显式转义得到。**禁止双趟解析**（二次解析用户存值＝新开注入面，现状 `vars.py` 是单趟）。验收三条腿各自非空：`${notAFunc}` 逐字节透传、`${__notRegistered()}` 报 422、`$${x}` 出字面 `${x}`。**迁移须知**：`$${x}` 现状出「美元符＋变量值」，本项会改它的含义。**取证过程中抓到我自己的尺子是坏的**：从 python 子进程传含 `${` 的 grep 模式会静默退化成只剩一个美元符（加 `-o` 打印命中片段才暴露，片段是 `1:$`），同一条命令在 bash 里正确⇒ 宿主身份属于读数，含 `${`/`$`/反斜杠的模式一律走 `-f 模式文件` 或 python 自己扫盘。另勘误我自己 §174.3：`$${x}` 出「美元符＋变量值」的机制我写成「正则替换的反向引用副作用」，实测 x 取 VAL 时出美元符＋VAL，且 `render` 用的是函数式替换 ⇒ 那条机制是**从恰好等于 1 的取值上看出来的假机制**。号段不变：**D339–D368 已占，下一个空号 D369**。取证见台账 **§174.10**。〕〔**同日续（台账 §174.11–§174.15，五条）**：① **渲染腿的真分母只有四条**——`execution/adb_core.py:119`、`execution/ui_core.py:121`、`execution/core.py:115`（真发出那一次，单接口与场景共用）、`scenario/engine/handlers.py:285`（只写报告，即 D368 的洞）；我此前嘴里那句「四条」从没量过，这次数出来还多抓一枚**死门面** `scenario/engine/context.py:119 ctx.render()`（`app/` 里 0 调用点，只有测试喂它）。② **D368 比原先记的大**：同一个「请求」标签下有三种成因——场景步骤**成功**存渲染后的值、**失败**存未渲染的模板（`handlers.py:279,289,296` 对 `:315`，这条不一致今天就存在）、单接口 run 行存未渲染模板；前端三个组件（`runs.tsx:327`、`reportDetail.tsx:841`、`DebugDrawer.tsx:121`）都只写「请求」不标来源 ⇒ 验收要拆标签或带来源。③ 两条挂了四轮的残留当场销账：`plan_case_link` 13 列（10 自有 + 3 mixin）**按设计无状态列**（docstring 自陈「存结论＝存一条会随重跑腐烂的谎」）⇒ D349/D359 的症状只可能来自两条读腿；`test_d322` 的 cancelled 是**阴性且带阳性对照**。④ **D363 的门必须改写**：RunRecord 的 status 字面量只有 `queued/running/error/cancelled`，`passed/failed/fake_error` 没有一处是字面量赋值 ⇒ 我原先计划的「扫字面量子集」对 7 值里的 3 个是死的；改成 run 级枚举集合相等，权威集合用现成的 `taskcenter/schemas.py:11 RUN_STATUSES`，不再抄第三份常量。⑤ **新订 D369**：`app/` 239 个 py 里 2 个带 UTF-8 BOM，被唯一整树扫的 AST 门（`test_d348_locator_parity.py:138`）静默跳过——真吞点是 `:114-116` 的 `except SyntaxError: return False`，**不是** `:139-142` 那个永不触发的 `UnicodeDecodeError` 分支（Python 的 utf-8 解码器不拒绝 BOM）；现状是死覆盖面（两文件词表 0 命中）而非已漏报，但「跳过」在通过消息里没有形状 ⇒ 读盘一律 `utf-8-sig` + 跳过必须有回执（`scanned 239 / parsed 237 / skipped 白名单`）。号段真值更新：**D339–D369 已占，下一个空号 D370**。〕〔**同日续（台账 §174.16–§174.17，两条）**：**① D369 落了一半（故意的一半）**——新建 `backend/tests/test_d369_encoding_hygiene.py`（4 门 `pytest -q` → **4 passed**；`ruff` 绿；`lint-imports` 4 kept/0 broken）：整树 `utf-8-sig` 可解析且断言写成 `parsed == scanned`（跳过必须显形）；BOM 集合**必须等于**白名单且**双向**断言（长新的红、白名单悬空也红）；同一份声明 `utf-8` 读盲／`utf-8-sig` 读见的反向阳性对照；钉住「`utf-8` 解码器不因 BOM 抛错」这条尺子事实。逐腿变异：`MUT-0` 干净树双绿 + `MUT-1/2/3` 各只红该红那道（另三形态 `(False,True)/(True,True)/(False,False)`）。**过程里驱动器自己坏了**：只替换 `APP` 没替换 `BACKEND` ⇒ 基线腿抛 `ValueError`、三条变异全报「新 BOM」——看着像门敏感，实则基线不绿时任何红都不是证据⇒ 变异脚本必须自带 `MUT-0`，且异常与「门红」分开打印。三条既有腿故意没动（2 个 `??` 属 #25 工作面、2 个带未提交改动），另一半原因更硬：pytest 在 collection 阶段 import 完测试模块 ⇒ 现在改 `tests/` 不改变正在跑那轮的执行，但会让 §167.7 的「读数 ↔ 树」对应关系失效（读数对旧源码、树是新源码，以后按读数复现不出来）。**② D362 测绘收盘**——机制成立不是推断：调试腿（`api_test/services.py:1114-1118`）落的`subject_type`/`subject_id` **就是** `_link_results`（`testplan/services.py:1920/1936-1940`）问「跑过没有」的那对键，且 WHERE 只有 `project_id` + 那对键 ⇒ 一次调试点下去 `terminal > 0` ⇒ `executed=True`。**分母比旧记录大**：`workbench/services.py:240-244`（RunRecord 提及 15／debug 谓词 0）也漏，但同文件 `:276` 注释明写「含 debug：工作台是活跃度视角」＝有意，而 `:241` 那份喂通过率/趋势的聚合没表态⇒ 同一个文件两个视角共用一份数据、只有一个写了口径，改法必须分开。**误伤已排查**：`core/service.py:402 trigger_from_entry` ⇒ 计划自身 run 恒为 `manual/schedule/agent`、永不为 debug ⇒ 新谓词只减噪音不动真结论。裁定：计划侧加 `trigger != "debug"` 且**不加** `include_debug` 开关（计划状态只有结论一种读法，开关＝给无第二读法的事实开第二条路），工作台维持含 debug 只补注释。**一条我差点重复订的已裁项**：`webhook` 在 `backend/app/` 0 个写入点，我几乎要据此新开「筛选项画得出但库永无此行」，查前端才发现早已裁并钉住（`web/src/shared/runVocab.ts:35 reserved: true`，`runs.test.tsx:162`／`api.test.tsx:1002-1008`／`runVocab.test.ts:126` 各钉一半）⇒ 规则 51 又一例。另备 D364 同族账：`trigger` 词表手写 5 份（`execution/models.py:25`、`core/service.py:405`、`report_services.py:77`、`execution/services.py:70`、`notify/template.py:23-24`）。号段真值不变：**D339–D369 已占，下一个空号 D370**。〕

14. **§7 原先漏排的六项，2026-11-28 逐条裁定完毕**（取证与裁定见台账 §132.5，其中两条
    顺带更正了 §3 表本身的「现状」列）：**A18 + B5 → D341**（站内接口文档视图，复用
    `build_openapi_doc`，不新增模型）；**B8 拆两刀**（XPath 断言与 B12 同做、声明式提取器单独）；
    **B13 只做**「按请求 header/参数组合匹配」，TCP mock 不做；**B14** 证书不做、
    环境变更历史并给 A12；**B6 维持现状**（扩词表而不扩收件人来源＝造死枚举）；
    **B10 `Workspace` 不做也不删表**，移进 §6 别再每轮重判。

15. **收盘十九：B 表状态戳 + 四条「裁了做却从没订号」的腿**（取证见台账 §159）。收盘十三那句
    「15 行全部有裁定」本轮证伪四条——**裁定在案、执行编号从没存在**：B8 的 XPath 断言 → **D355**；
    B8 拆出的声明式提取器 → **D356**；B13 的按请求 header/参数组合匹配 → **D357**；B14 的 hosts
    域名→IP 绑定 → **D358**（这一腿连「裁」都没有过：收盘五只承认它「确实无处配」，没排号也没裁不做）。
    这是收盘十七那条口径（一个审计项写了多个子缺口须逐子项查归属）的同源复现，这回漏的不是
    「第二腿」而是「裁完做的腿从没回过来订号」。**⇒ 新口径：裁定句里凡出现「做」「排」而不带 D 号，
    该条裁定视为未完成**；今后不写没有号跟着的「排」。B12 的 Document 结构断言本轮裁不做（见 `§6`）。
    号段真值：**D339–D358 已占，下一个空号 D359**（本轮订 D355–D358，跳过 D354——`D356` 曾与十六进制
    色值假命中同形，连它前面那个空号一起让给将来，免得我在同一批里又误读一次）。

开工前提醒（本仓既有约束）：并行会话在工作树里留了 **270 个未提交源码文件**，
`docs/2026-11-22-frontend-design-system.md` 当前也是 MOD 状态 —— 本文只新增这一个文件 + 两处旧文档
更正指针，未触碰他人内容；`--amend`/`reset`/`checkout --` 依旧禁止。

## 同日续（台账 §174.19，收盘廿八）

条目 13 的 D362/D369 两笔已落地并逐腿变异完毕，此处只记**审计层面**新增的两条口径与一处自我更正，细节在台账 §174.19：

- **D362 落地**：`testplan/services.py::_link_results` 的 WHERE 加 `RUN_RECORD.c.trigger != "debug"`（调试点击不再算作计划「已执行」），反射表 `RUN_RECORD` 补 `column("trigger")`；工作台那份 `rows` **维持含 debug**（活跃度视角），只在测试里做**差分断言**（同一枚 debug run：计划 `executed==0`／工作台 `runs_7d==1`）。**本轮没有取 MS 侧的证据**（未贴 `file:line`），所以本条只按**我们自己的缺陷**记账：是我们把「调试」与「计划执行」写进了同一张 `run_record` 才产生的洞——既不写「对齐 MS」，也不写「偏离 MS」，两种说法都需要 MS 侧引用才成立。
- **D369 的新腿是一条结构棘轮，不是编码棘轮**：`tests/` 里 `ast.parse` 被包在接得住 `SyntaxError` 的 `try` 里 ⇒ 红。先量分母再定口径（`read_text(encoding="utf-8")` 72 处 → 喂 `ast.parse` 的 8 处 → 其中包 `try` 的只有 1 处）；`app/shared/sandbox.py:165/182` 同形状但在校验用户脚本，吞语法错误正是职责 ⇒ 本门只管 `tests/`。**这条与复刻覆盖率无关**，属工具链卫生，不写进差集表，只在这里留一句以免下轮误当成缺口去「修」。
- **一处自我更正（审计口径）**：上一轮我在 D348 的注释里写「带 BOM 的 `functional/services.py` 的词表声明一直被漏扫」。实测两种读盘口径命中都是 1，且那两个 BOM 文件里 `LOCATOR_TYPES`/`ELEMENT_TYPES` 出现 **0** 次 ⇒ **现状无漏报**。成立的说法是「旧写法会让**将来**带 BOM 的抄本永远不红」。**差集结论与本轮读数都不受影响**，但这条如果留在文档里，下一轮会把我引向一次不存在的缺口排查。

号段真值不变：**D339–D369 已占，下一个空号 D370**。本轮门禁：② ruff rc=0、③ mypy 31 errors/6 files（与基线逐字一致）、④ lint-imports 4 kept/0 broken、① 重跑中。

## 同日续（台账 §175，收盘廿八的后半：D368 测绘 + 我上一轮那条结论的勘误）

本轮**没有取 MeterSphere 证据**（只读我们自己的码 + 内存探针），所以下面条目既不写「对齐」也不写「偏离」，只写我们自己的缺陷。

- **勘误（先划掉自己）**：上一轮我给 D368 写的「场景 HTTP 步骤同一模板渲染两次 ⇒ 报告值 ≠ 实发值」**在现状下永远绿**。`handlers.py:285` 与 `core.py:115` 是同一个纯函数吃同一份 `step_vars`（`handlers.py:292` 就是 `variables=step_vars`），`shared/vars.py:11` 单趟 `sub`、无随机无时钟 ⇒ 探针读数 `A==B True`。机制没错，**结论里那个具体后果我没取证**（memory 规则 64 同族）。
- **顺手否掉一条我会犯的修法**：把渲染好的 `sent` 往下喂给 `run_api` ⇒ 变量值本身是字面量 `${w}`（`w` 未定义）时当场 `MissingVar: ${w}`。代码里 `handlers.py:255-259` 那段注释早就说了这件事，**注释是对的**。单一真值只能反向做：`core.py` 渲染完把实发那份交出来（`RunResult.sent_request`，构造点只有 `core.py:136/148` 两处）。
- **新查出来的洞（现状即错）**：`run_record.request_snapshot` 一列装三种语义——①接口执行行＝未渲染的请求模板（`api_test/case_services.py:389`、`api_test/services.py:1119`、`:1170`）；②场景调试行＝执行蓝图 `{graph, variables, fail_fast}`（T11 裁定①，`scenario/orchestration.py:198-201` 真把它当蓝图读）；③定时任务出生标记 `{"schedule_task_id": …}`（`schedule/service.py:604` 写、`notify/hooks.py:64/83` 用裸 SQL 读）。⇒ **「把快照改成渲染后请求」不是显示层改动**：②③有机器读者。这条也解释了我先前记的「同一标签三种成因」。
- **用户眼前的错（现状即错）**：同一个「请求」标签下三种成因并存——场景步骤成功存**渲染后**（`handlers.py:315`）、场景步骤失败存**模板**（`:279` 前置脚本失败 / `:289` 缺变量 / `:296`）、单接口 run 行存**模板**；前端两个独立组件各自硬写「请求」二字（`web/src/pages/reportDetail.tsx:841`、`web/src/pages/runs.tsx:327`），谁都不声明展示的是模板还是实发值。⇒ 验收按成因拆标签（实发请求／请求模板），只改一处或只加 tooltip 不算修完。
- **排序理由换掉（这次是可证的）**：D368 仍是 D353 的前置，但**不是因为今天已经不一致**——`__UUID`/`__Random` 一落地，`render` 不再是纯函数，「同输入必同输出」的前提消失，两条腿当场分叉且随机不可复现。
- **门的可判别设计**（写进验收前先答「哪个输入能分开两侧」）：值差分用「变量值本身就是 `${w}`、`w` 未定义」——实发 body 是字面量 `${w}`、detail 必须逐字相同（该条现状即绿，身份＝双趟展开的回归门，不是修复证据）；判别性正对照＝把 `run_api(req,…)` 改成 `run_api(sent,…)` 必须让它红；静态腿除「成功腿不许 `_detail(request=req)`」外，还须证明**植入带 `graph` 键的蓝图仍能写入快照**（阳性对照，防我把门写成「只准存请求」而误伤形状②③）。

号段真值不变：**D339–D369 已占，下一个空号 D370**。门禁 ① 本轮仍在跑，只认 `.d362-g1.exit` + pytest 统计行。

## 同日续（台账 §176，D367/D353 测绘：词法是四态不是三态）

本轮**没有取 MeterSphere 证据**（并行的 MS 取证线尚未回），所以本节只记本仓现状与裁定，不写「对齐」也不写「偏离」；函数名拼写与未知名降级语义等待那条线落地后再对表。

现有 `app/shared/vars.py:11` 的词法对 13 条输入的实测结局（探针 `.tmp/d367_probe.py`，backend/.venv 3.12.9）：求值 3 / 报错 1（只有 `${__UUID}` 这种「括号内全是合法标识符字符」的才报错）/ 放过 8 / **半展开 1**。

- **同一族 `${__*}` 现在有两种结局**：`${__UUID}` → 422，`${__Random(1,100)}` → 原样发出去。分界线是括号里的字符集，与用户意图无关。⇒ D367 必须先落，否则 D353 落地那一刻两类形状同时静默改变行为。
- **半展开是新发现的一格**：`${a${b}}`（b 有值）⇒ `${ay}`，外层壳留着、内层换掉，既非求值也非放过；`is_absolute_url('${ay}')` 仍为 True ⇒ `http://h/${ay}` 会真发出去。
- **词法假设外溢两处**：`env_domains.py:40` 用 `startswith("${")` 判「不参与拼域名」（`\${base_url}/x` 实测 False ⇒ 新增反斜杠转义会把「想发字面量」的请求拖进相对路径桶）；`api_test/schemas.py:96` 变量名 `fullmatch([A-Za-z_][A-Za-z0-9_]*)` 是写侧的同一假设（别拿它校验函数名）。

裁定：D367 口径从「三归一」改成「四归一」（求值／放过／报错／半展开）；`${` 配不上一律报错（新增 `MalformedTpl`，沿 `MissingVar` 的 422 通路），这是**有意偏离**不是免费修 bug——现在能存能跑的 `${`、`${}`、`${1a}`、中文名一律转 422，受影响形状要一次性列出；转义语法暂不裁，但「转义与 `env_domains.py:40` 必须同批改」是硬约束。门的设计与逐腿阳性对照在台账 §176.6。

门禁 ① 本轮仍在跑，只认 `.d362-g1.exit` + pytest 统计行。

## 同日续（台账 §177，2026-11-29 收盘三十）：`cancelled` 的口径——我们**已经**对齐 MS 报表，MS 自己两个面却互相矛盾

MeterSphere v2.10（`G:\meterspher`，`pom.xml:21` `<revision>2.10</revision>`，GPLv3 **只读、只记口径、不抄代码**）。
本轮取证全部直读原文复核，行号即引用点。

### 1. MS 计划报表：`STOPPED` 显式排除在「已执行」之外

`test-track/backend/src/main/java/io/metersphere/plan/utils/TestPlanStatusCalculator.java:71-84`：
`:72` 每条关联无条件进 `caseCount`（分母）；`:74-79` 的「计算执行过的数量」分支用
`!StringUtils.equalsAnyIgnoreCase(status, Underway, Prepare, UN_EXECUTE, ExecuteResult.STOP,
PENDING, **STOPPED**, RUNNING, RERUNNING)` 排除；`:80-82` 只有 `status == successStatus` 才进 `passCount`。
比率在 `plan/service/TestPlanReportService.java:1097-1105`：`executeRate = executeCount / caseCount`、
`passRate = passCount / caseCount`（**分母始终是全部关联**，与我们的 `pass_rate = passed ÷ total` 同口径）。
旁证：`plan/utils/TestPlanReportUtil.java:98-100`、`:126-128` 把 `STOPPED`/`PENDING` 归进 `apiUnExecuteCases`。

⇒ **结论：TestPilot 现状（`cancelled` 不进 `executed`、不进 `passed`、留在分母）与 MS 报表逐字一致。
我上一轮把它记成「复刻缺口」是错的，本轮作废**（台账 §177.2）。

### 2. MS 计划列表页：同一个 `STOPPED` 又被算成「已测」

`plan/service/TestPlanService.java:530-540` `calcExecResultStatus` 只排除 `DataStatus.UNEXECUTE` 与
`DataStatus.PREPARE` ⇒ `STOPPED`（从 `test_plan_api_case.status` 原样读，
`base/mapper/ext/ExtTestPlanApiCaseMapper.xml:330-335`）**计入 `tested`**。
状态枚举本身：`framework/sdk-parent/jmeter/.../enums/ApiReportStatus.java:4`
＝ `PENDING, RUNNING, RERUNNING, ERROR, SUCCESS, FAKE_ERROR, STOPPED, TIMEOUT`（同文件在三处被复制，
`api-test/.../commons/enums/ApiReportStatus.java:4`、`test-track/.../plan/constant/ApiReportStatus.java:4`——
MS 自己也用「同一枚举多处手写」的写法，见台账 §177.6 的手抄面）。停止落库为字面量 `STOPPED`：
`api-test/.../service/ext/ExtApiTaskService.java:109`（接口）/`:117`（场景），批量 SQL
`framework/sdk-parent/sdk/.../base/mapper/ext/BaseTaskMapper.xml:299`、`:317`
`SET status='STOPPED' WHERE status IN ("running","starting","pending")`；
`STOPPED` 是粘的——`ApiScenarioReportService.java:266` 拒绝覆写。

⇒ **MS 报表说「没执行」，列表页说「测过」，两处对同一事实两个答案。** 这不是我方的选择余地，是上游的自相矛盾。

### 3. 我们的取舍（偏离项，写清理由与新误报面）

TestPilot 的 `plan_status` 详情与列表摘要共用同一个 `_link_result`（`testplan/services.py:2054-2094`、
`:2167-2208`），**一条路径同时回答 MS 的两个面**，无法两面各自对齐。

- **裁定：报表口径优先**，列表摘要维持「`cancelled` 不算已执行」。理由：MS 列表页的 `passed` 分子只认
  `Success`（`TestPlanService.java:536`），把「人为终止」算进 `tested` 只会**单向抬高执行率**而不影响通过率。
- **偏离带来的新误报面**：被取消过的计划，我们的列表页执行率会比 MS 低（差异只在有计划被取消时出现）；
  须在 `_link_results` 注释写明归属，避免下一个人当 bug 修回去。
- **MS 真正承诺、我们缺的那一格**：MS 除两个计数器外把每条状态**逐值**记进 `statusResultMap`
  （`TestPlanStatusCalculator.java:85`），`STOPPED` 在报表里自成一格可见。我们的
  `PlanStatusOut`（`testplan/schemas.py:591-620`）/`PlanLinkStatusOut`（`:567-588`）/
  `PlanReportItemOut`（`:681-696`）**都没有 `cancelled` 格** ⇒ 取消过与从没跑过在列表页、详情页、
  生成好的报告三处逐字相同。**这才是本轮的真缺口**（台账 §177.4，D363 收窄到此）。

### 4. 反面教训（对本仓库，不是对 MS）

`api_test/services.py:346-363` 的结论链末腿是 `elif executed: result = "fake_error"`。
⇒ 若把 `cancelled` 直接塞进 `_TERMINAL`（`:267`），只有取消记录的用例会**被报告成「误报」**。
同一个「终态」元组喂两个读者，`testplan` 侧会误判 `passed`、`api_test` 侧会误判 `fake_error`——
**两种不同方向的假绿**。所以词表收口（进 `app/shared/`）的验收不是「凑齐一份常量」，
而是「加一个值时必须逐个读者走一遍分支」（台账 §177.5 第 5/7 条）。

### 5. 本轮门禁

① 仍在跑（写本节时 24%，无 `.d362-g1.exit`）⇒ 全程只读；`app/`、`web/src` 未动。
② ③ ④ ⑤ ⑥ ⑦ 本轮未跑（无源码改动，无需跑）。

## 同日续（台账 §178，2026-11-29 收盘三十续）：`${…}` 函数引擎——**MS 一个词法错误都不报**，实发请求是执行侧交出的 `samplerData`

MeterSphere v2.10（`G:\meterspher`，`pom.xml:21`），GPLv3 **只读、只记口径、不抄代码**。
**证据等级声明**：词法器 `FunctionParser` / `SimpleVariable` 不在树内，只以 `ApacheJMeter_core-5.5.jar`
存在（`pom.xml:59` 钉版本，jar 落在 `node-controller-app/lib/` 与
`api-test/backend/src/main/resources/jmeter/lib/ext/`）。下文 `jar:~Lxx` 的行号来自 jar 内 LineNumberTable，
**控制流由字节码读出、未逐行核对上游源码**，按「近似」引用；`CompoundVariable.java`、`constants.js` 是树内原文，行号可直接引。

### 1. 降级点（我方 422 是偏离，这两行是对照）

`framework/sdk-parent/jmeter/src/main/java/org/apache/jmeter/engine/util/CompoundVariable.java`
三层查找后 `:217` `return new SimpleVariable(functionName);`（本轮直读 `:200-218` 复核）；
`SimpleVariable.toString()`（jar）查不到变量就原样吐 `${名字}`。
失败分支更彻底：`:97-102` 构造器 `catch (InvalidVariableException) → log.debug`；
`:138-141` 执行期同样 `catch → log.debug`。⇒ **MS 把词法错误全吞成 debug 日志，用户永远看到一条发出去的请求。**
TestPilot 的「未知名/畸形 → 422」因此是**有意偏离**，须在 `app/shared/vars.py` 注释写明取舍与代价：
现存写 `${`、`${}`、`${1a}`、中文名 `${密码}` 的用例在 MS 与我们的现状都能跑，新词法下会开始 422
⇒ **开报错腿之前先量存量**（台账 §178.3 把它列成 D367 的新前置）。

### 2. 转义只有反斜杠，且只作用于触发符

`jar:FunctionParser.compileString ~L60-72`：遇 `\` 读下一字符，若 ∈ {`$`, `,`, `\`} 则丢掉反斜杠、
下一字符按字面保留，并把 `previousChar` 重置为空格使紧随的 `{` 无法触发。⇒ `\${__UUID}` 发出字面 `${__UUID}`；
**双花括号不支持**；MS 树内无自研转义（`grep -rln JMETER_FUNC --include=*.java` 只有前端命中）。
⇒ 我们的转义语义自定，但作用点照抄：**只转义 `$`，不转义整个 `${...}`**（否则 `\${a}${b}` 第二处连坐）。

### 3. 畸形四态在 MS 各自的落点

| 输入 | MS | 我们裁定后 |
| --- | --- | --- |
| `${foo` 未闭合 | `jar:~L161-162` warn「Probably an invalid function string」，返回已积累文本**且丢掉 `${` 前缀** | 报错 |
| `${}` 空名 | `getNamedFunction("")` → SimpleVariable → 执行期再吐 `${}` | 报错 |
| `${__Random(1,100}` 缺尾 `}` | `jar:~L131-137` **抛** `InvalidVariableException` → 被 `:97-102`/`:138-141` 吞成 debug | 报错 |
| 参数个数违规 | 各函数 `checkParameterCount(min,max)` 解析期抛，调用方吞（`__UUID` 0-0、`__Random` 2-3、`__time` 0-2、`__timeShift` 4-5、`__counter` 1-2） | 首批三个函数各自校验 |

⇒ **「对齐 MS」在这里意味着什么都不校验**。我们选校验，就得自己承担误报面，所以存量测量是硬前置。

### 4. 实发请求：MS 是**两列**，且渲染值来自执行侧而非报告侧

原始模板：`sdk-parent/domain/.../base/domain/ApiDefinitionWithBLOBs.java:15`（`api_definition.request`）、
`ApiScenarioWithBLOBs.java:13`（`api_scenario.scenario_definition`）；对象层另存原始
（`CompoundVariable.java:41,179` `rawParameters`）。
渲染后实发：`sdk-parent/jmeter/.../jmeter/JMeterBase.java:78-81`
`requestResult.setBody(result.getSamplerData())`（JMeter 自己的 sampler 渲染转储，url/headers 同法）
→ 序列化进 `ApiScenarioReportResultWithBLOBs.java:12 byte[] content` 与
`ApiDefinitionExecResultWithBLOBs.java:13`，经 `api-test/backend/.../MsKafkaListener.java:87` 落库。

⇒ **MS 没有第二次渲染**：实发值是执行侧跑的时候顺手交出的引擎转储。这条同时
① 证实 TestPilot 的 D368 是复刻缺口（我们一列装三种语义），
② 再次否掉「报告侧拿模板再渲染一份」那条修法（台账 §175.5 A 腿的形状与 MS 一致）。

### 5. 有状态函数的真实形状（推翻我上一轮的 COUNTER 粒度假设）

`IterationCounter`（`__counter`）：`AtomicInteger globalCounter` + `ThreadLocal<AtomicInteger> perThreadInt`，
`threadStarted/threadFinished` 复位，值回写 `JMeterVariables`；第一个参数是布尔（`Boolean.parseBoolean`）
⇒ **MS 的计数器有「线程内 / 全局」两种作用域**。一个 run ≈ 一个线程迭代 ⇒ 诚实类比是按 run 计数；
全局那条需要持久载体（Redis/DB），**另开条目**，不与本轮同批。
`SplitFunction`（`__split`）：写 `var_1..var_n` **外加一个存总数的具名变量**进每线程 `JMeterVariables`，
**没有游标** ⇒ 再次证实「MS 的 LIST 是展开成具名变量」，并补一条我该抄的细节：**总数也要落一个具名变量**。
自定义函数（用户上传 jar）：`io/metersphere/utils/CustomizeFunctionUtil.java:26-75`，
在 `CompoundVariable.java:207-216` 参与查找；MS **树内零自研 Function 实现**（`implements Function` 只命中 `CompoundVariable`）。

### 6. 分母 49（本轮我自己数的）

`framework/sdk-parent/frontend/src/utils/constants.js`：`JMETER_FUNC` 起 `:151`、块尾 `]` 在 `:217`，
块内 `name:` 条目 **49**（`awk 'NR>150{if(/^\]/)exit; if(/name:/)n++} END{print n+0}'` → 49）。
踩坑：第一版尺子拿单引号 `name: '` 匹配 → **两侧同报 0**，被同区间「总 `name:` 行＝49」的阳性对照揭穿
（该文件用双引号 `name: "${__threadNum}"`）。⇒ 写 grep 模式前先 `sed -n 'Np'` 抄一行真实文本当母本。

### 7. 本轮门禁

② ruff 0 / ③ mypy **31 errors·6 files＝基线逐字同** / ④ lint-imports `4 kept, 0 broken` /
⑤ eslint 0 errors·7 warnings / ⑥a vitest `168 files`·`2554 tests` passed / ⑥b `tsc --noEmit` 空输出 / ⑧ `0077 (head)`。
**① pytest 写本节时 30%、无 exit 文件＝未取证**；⑦ playwright 未跑。
前置修正：本仓库前端只有一个 `web/tsconfig.json`（`noEmit: true`），**没有** `tsconfig.app.json`；
`npx tsc --noEmit -p tsconfig.app.json` 会拿 `TS5058` 假装类型检查失败，正确命令是不带 `-p` 的那条。

## 同日续（台账 §179，2026-11-29 收盘三十一）：库里 `${` 占位符的**形状存量**量完了——37 个全部落在替换腿、畸形形状 0 条，但分母只有 46 行主体数据

本节是 MS 侧结论的证据补强，不改 §177/§178 的判断，只把「偏离代价」从推测换成读数。
台账侧全文在 `docs/2026-11-22-d188-full-replication-ledger.md` §179。

### 1. 为什么 MS 的「宽容」对我们不等于「可以不做」

MS 对词法错误一律不报（`CompoundVariable.java:97-102`、`:138-141`，未知名在 `:217`
`return new SimpleVariable(functionName)` 静默降级）。我们的 `app/shared/vars.py:29`
是 `_PAT.sub(rep)` + 未定义即 `MissingVar` → 422。这个差异**要不要付兼容代价**，
取决于库里现在有没有「MS 能宽容放过、我们会打死」的内容——上一轮我把它写成待量项，本轮量完：

| 口径 | 读数 |
| --- | --- |
| 候选文本列 / 表 | 724 / 111 |
| 含 `${` 的列 / 行 | 7 / 26 |
| `${` 总数 | 37 |
| 被 `_PAT` 命中（会替换；未定义则 422） | **37** |
| 其中函数形 `${__…}` | **0** |
| `${}` / `${1a}` / `${中文名}` / `${a${b}}` 外层 / 不闭合 | **全部 0** |

分母（同一把尺子，`.tmp/d367_denom.py`）：`api_definition` 4 行、`api_case` 3、`scenario` 5、
`ui_case` 1、`functional_case` 2、`adb_case` 0、`run_record` 31 ⇒ **主体 46 行，其中 20 行含占位符**。

⇒ 三条 MS 相关的裁定：
1. **「我们的 422 会打死存量数据」这个风险在演示库上不存在** ⇒ D367 不需要数据迁移；
   转义与宽容化的理由回到「防止将来」，不是「清理过去」。
2. **库里 `${__` 形状 0 条** ⇒ MS 那 49 个函数（`constants.js` 的 `JMETER_FUNC`，本轮我自己数的，
   必须停在块尾 `]`，越过就数成 65）在我们这边**零存量消费者**：兼容风险低，
   但也意味着 D353 的验收**不能靠回归**，必须自带样本。
3. **37 个 100% 走替换腿** ⇒ 今天没有任何内容靠「原样发出」工作 ⇒ 把未覆盖形状从「原样发出」
   改成「报错／转义」是**纯增量**，不需要开关。

**但**：46 行是演示数据。写进验收的表述定稿为「演示库 0 条 ⇒ 无需迁移；
接入业主真实数据后必须用同一把尺子重跑」，尺子脚本 `.tmp/d367_inventory.py` 随批入库。

### 2. D352 的降级：MS 的 LIST 语义解锁了，我们却没有放变量的地方

MS 的 LIST 是装配期 `split(",")` 展开成具名变量、无游标（§178），我据此写过「D352 的 LIST 腿已解锁」。
本轮按 `%variab%` / `%dataset%` / `%env%` / `%param%` 扫 `information_schema.tables`：

```
变量/环境/数据集相关表: ['environment', 'environment_group', 'environment_group_item', 'system_parameter']
  environment rows=1 cols=[..., config json, ...]
  environment_group rows=0
  environment_group_item rows=0
  system_parameter rows=4
```

**没有任何变量表或数据集表**。`merge_vars`（`app/shared/vars.py:45`）的分层注释写着
「全局→环境→用例→数据集行→调试临时」——**词表接得上，落库接不上**。
⇒ 裁定：「LIST 腿已解锁」**降级为「语义已解锁、存储位置未定」**（新表 / `scenario.step_graph` JSON /
复用 `environment.config`，三种各有读者面代价）。MS 在这条上有独立的数据结构可抄语义（不抄代码，GPLv3），
我们没有——所以 D352 三条腿现在**没有一条前置为 0**。

### 3. 门禁

`.d362-g1.log` mtime 距读数 2 秒、PID 35296 自 05:32:19 存活、进度 33%、无 `.d362-g1.exit`
⇒ ① 未取证、冻结继续；⑦ playwright 仍未跑。六门读数沿用 §178 第 7 节。
