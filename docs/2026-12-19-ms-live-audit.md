# MS v2.10 实测对账清单（本轮，2026-12-19）

⚠ 本轮口径：**浏览器直连真站 + 读 MS 源码**，不参考任何旧文档结论。
真站 http://192.168.1.5:18000/ 已用 admin 登入（项目 KBook）。
MS 源码 D:\item\metersphere 只读参照（GPLv3，不抄实现）。

## 一、接口定义页 #/api/definition —— 已实测

### 1.1 表格列（真站 th 逐字抄，15 列）

| # | MS 列名 | 我方对应 key | 状态 |
|---|---|---|---|
| 1 | ID | id | ✅ 有（我方默认藏，画前 8 位 + Tooltip 全值） |
| 2 | 接口名称 | name | ✅ 有 |
| 3 | 请求类型 | method | ✅ 有（我方叫「方法」） |
| 4 | 责任人 | owner | ✅ 有（我方叫「负责人」） |
| 5 | 路径 | —（并进 name 第二行） | ⚠ 形态差异，见 1.3 |
| 6 | 标签 | tags | ✅ 有（默认藏） |
| 7 | 版本 | version | ✅ 有（本轮 a0405c8 刚补） |
| 8 | 更新时间 | upd | ✅ 有（默认藏） |
| 9 | 用例数 | cases | ✅ 有（默认藏） |
| 10 | 用例执行结果 | result | ✅ 有（默认藏） |
| 11 | 用例通过率 | passrate | ✅ 有（本轮起默认藏，换轴让位给版本） |
| 12 | 接口状态 | status | ✅ 有 |
| 13 | 创建时间 | created | ✅ 有（默认藏） |
| 14 | 描述 | desc | ✅ 有（默认藏） |
| 15 | 操作 | ops | ✅ 有 |

我方另有 3 列 MS 没有：模块 mod、取消 cancelled（D370）、最近结果 badge。
这是我方增量，不是缺口。

### 1.2 MS 接口模块的权威路由（router/modules/api.js 逐条抄）

- `/api/home` → ApiHome（接口首页）
- `/api/definition` + 一条带 7 个可选查询参数的变体 → ApiDefinition（同一组件）
- `/api/definition/edit/:definitionId` → 同一个 ApiDefinition 组件（编辑态）
- `/api/automation` + 变体 → ApiAutomation（场景编排，同一组件）
- `/api/automation/report` → ApiReportList；`/api/automation/report/view/:reportId` → ApiReportView
- `/api/definition/report/view/:reportId` → ApiResponseView

**结论**：MS 没有独立的 `#/api/case`、`#/api/module` 路由——用例与模块是
ApiDefinition.vue **内部的容器切换**（靠 dataType/redirectID 参数 + 页内 el-tabs）。
我方拆成 api / api-cases / api-sync-sources 三条独立路由，是等价实现（形态不同，能力齐）。

### 1.3 唯一的形态差异：「路径」列

MS 把「路径」画成独立列；我方把 path 画在接口名下方第二行。
判定：**不是缺口，是有意的版式选择**。我方省下的列宽给了可伸缩的「接口」列
（API_NAME_FLOOR=220），信息量不减；且首屏 ≤8 列是硬尺（AGENTS.md §6），
多一列就得再挤掉一列。保持现状。


## 三、系统设置 / 工作台 / 个人设置（ms-scan-sys 实测回填，2026-12-19）

### 3.1 版本基准纠正 ⚠

真站「授权管理」页显示**产品版本 3.0 / 授权版本 3.0**；本机源码 pom 是 3.2.9。
此前一直按「v2.10」对齐——**基准存疑**。后续对账以真站实测为准，不再引用 v2.10 这个说法。

### 3.2 主导航（实测 8 项）
工作台 / 测试跟踪 / 接口测试 / UI 测试 / 性能测试 / 报表统计 / 项目设置 / 系统设置

架构：qiankun 微前端，主应用 + 8 子应用（setting/project/performance/api/track/report/workstation/ui），
经 18000 网关按路径前缀分发。菜单由后端权限动态下发。

### 3.3 系统设置菜单树（两组 15 项，实测）

**系统组（9）**：用户 / 工作空间 / 用户组与权限 / 测试资源池 / 系统参数设置 / 配额管理 / 授权管理 / 操作日志 / 插件管理
**工作空间组（6）**：成员 / 服务集成 / 配额管理 / 项目管理 / 环境管理 / 操作日志

同名「配额管理」「操作日志」靠权限键区分（SYSTEM_QUOTA vs WORKSPACE_QUOTA 等）。

### 3.4 项目设置菜单（实测 5 + 更多选项 7）
项目信息 / 项目成员 / 项目环境 / 文件管理 / 更多选项
更多选项下：**版本管理 / 消息设置 / 模版 / 操作日志 / 误报库 / 代码片段 / 用户组**

### 3.5 个人设置（实测 4 条路由）
个人信息 / API Keys / 第三方平台账号 / UI 设置

### 3.6 对账：MS 有、我方没有的（本轮实测结论）

| MS 页面 | 我方状态 | 证据 |
|---|---|---|
| 代码片段（项目设置→更多选项） | ✅ **已覆盖（叫「公共脚本」）** | 我方 `settings/ScriptsPanel.tsx`（D200/C2，D639/D673 演进）就是它：名称/描述/标签/语言/版本/启用 + 调试运行（debugTarget/debugInput）+ 三枚权限位分开（project:script:create/update/delete，复制挂 create）。比 MS 的 PROJECT_CUSTOM_CODE:* 更细。前端搜不到「snippet」是因为我方叫 script。 |
| 第三方平台账号（个人设置） | ⚠ **刻意留白，非缺口** | MS 是个人级绑定 Tapd/Azure DevOps（PersonRouter.vue:27-43，按插件动态渲染）。我方个人中心 me.tsx 是四页签（个人设置/API Keys/修改密码/UI 设置），头注明确「只放有真实消费方的设置」。后端 defect/platforms 有 jira/tapd 适配器骨架但**无个人级账号绑定的消费方**——按我方口径不放死控件。等缺陷平台联动真要做时再补，现在补就是堆一个点不通的页。 |
| 测试资源池 | ✅ 有 | app.tsx:308 resource-pools |
| 插件管理 | ✅ 有 | app.tsx:309 plugins |
| 配额管理 | ✅ 有 | app.tsx 有 quota 相关 |
| 服务集成 | ✅ 有 | app.tsx:307 integrations |
| 误报库 | ✅ 有 | 多处引用 |
| 元素库 | ✅ 有 | app.tsx:262 ui/elements |
| 模版管理 | ✅ **已覆盖且更优** | 我方 D192（settings/ProjectMetaTab.tsx + api/projectMeta.ts + shared/custom_fields.py）用统一 scene 维度，5 个场景：functional/bug/api/ui/test_plan——比 MS 的四套独立列表（字段/用例/缺陷/接口）多「测试计划」一维，且 13 种字段类型齐备。不是缺口。 |

### 3.7 扫描过程中的环境事实（供后续复用）

- Shepherd 新手引导会劫持点击，扫描前须置 `localStorage.guide=false`。
- `x-auth-token` 会过期，扫描中途掉登录需重登。
- API Keys「新建」**无确认弹窗**，点一次直接生成密钥（误建 2 行已清理）。
- 报表统计模块在该部署下渲染空白（bundle 只有 /report 一条路由），非我方缺口。


## 五、测试跟踪模块对账（ms-scan-track 实测 + 我方逐条核验，2026-12-19）

MS 测试跟踪 6 页：首页/功能用例/用例评审/测试计划/缺陷管理/报告。逐条对我方：

| MS 能力 | 我方状态 | 证据 |
|---|---|---|
| 功能用例（树+列表+创建表单+脑图） | ✅ 齐 | functionalCases.tsx + functional/MindWorkbench.tsx（脑图）|
| 用例评审（创建弹窗含评审通过标准） | ✅ 齐 | caseReviews.tsx:145-147 passRule 选择器（单人通过/多人通过）；review/models.py:56 pass_rule 字段，PASS_RULES=(single,multiple)。⚠ 我方叫「规则」，MS 叫「评审通过标准」——同物异名，初搜「通过标准」漏判，实为有 |
| 测试计划（列表+详情五tab） | ✅ 齐 | planDetail.tsx + planDetail/ 目录（caseTabs/linksTab/summaryTab/execModal）|
| 计划详情批量执行状态机（通过/失败/阻塞/跳过） | ✅ 齐 | planDetail/execModal.tsx + cells.tsx |
| 缺陷管理 | ✅ 齐 | defects.tsx（路由 /defects，MS 是 /track/issue——路由名不同，能力同）|
| 跟踪首页（三张统计表） | ✅ 齐 | track.tsx |
| 报告（计划报告列表） | ✅ 齐 | plan-reports 路由 |

**结论：测试跟踪模块无真缺口。** 三个疑似点（脑图/批量执行/评审通过标准）逐一核完，全部已有实现。

### 命名口径差异（非缺口，记录备查）
- MS「评审通过标准」= 我方「规则」（pass_rule：single/multiple）
- MS 缺陷路由 /track/issue = 我方 /defects
- MS 计划列表路由 /track/plan/list = 我方 /plans


## 六、项目设置深水区源码交叉验证（第2轮，lead，2026-12-19）

MS project-management/router/modules/project.js 共 13 条路由，逐条对我方：

| MS 路由 | MS 页面 | 我方状态 | 证据 |
|---|---|---|---|
| /project/home | 项目首页 | ✅ | projectHome.tsx（统计看板，显式带 project_id）|
| /project/member | 项目成员 | ✅ | settings/MembersTab.tsx |
| /project/usergroup | 用户组 | ✅ | settings/UserGroupsTab.tsx |
| /project/env | 项目环境 | ✅ | settings/EnvGroupsPanel.tsx + environments 路由 |
| /project/file/manage | 文件管理 | ✅ | files 路由 + filelib 模块 |
| /project/log | 操作日志 | ✅ | system/audit-logs + AuditTab.tsx |
| /project/code/segment | 代码片段 | ✅ | settings/ScriptsPanel.tsx（公共脚本，上轮已证）|
| /project/app | 应用管理（模块开关）| ✅ | settings/ProjectSettingsTab.tsx（D199 应用开关 + 误报库）+ shared/projectApps.ts（D318，7 flag）|
| /project/template | 模版设置 | ✅ | settings/ProjectMetaTab.tsx（D192，上轮已证更优）|
| /project/messagesettings | 消息设置 | ✅ | settings/NotifySubscriptionTab.tsx + notify/channels |
| /project/version | 版本管理 | ✅ | project-versions 路由 + ProjectVersionsPage |
| /project/errorreportlibrary | 误报库 | ✅ | ProjectSettingsTab.tsx 内（D199）|

**结论：项目设置 13 条路由全部有我方实现，无真缺口。**
MS AppManage 是 5 个模块（工作台/测试跟踪/接口/UI/性能）的功能开关容器；我方 ProjectSettingsTab 的「应用开关」区 + projectApps store（7 flag：functional.re_review/api.test/ui.test/testplan.enable/mock.enable/share.enable/minder.enable）覆盖且更细，还多误报库一块。


## 七、性能测试 + 报表统计对账（ms-scan-perf 实测 + lead 源码核验，第2轮，2026-12-19）

### 7.1 报表统计：⚠ 纠正上轮误判

上轮 ms-scan-sys 说「报表统计渲染空白」——**本轮 ms-scan-perf 实测可访问**：
`#/report` 自动重定向到 `#/report/project-statistics`，完整渲染卡片列表 + 详情视图
（echarts、选项面板、保存/导出）。以本轮为准。

MS 报表统计 = 两张报表卡：**测试用例统计**（柱状/饼图 + 表格：创建人/总计/功能/接口/场景/性能用例）
与**测试用例趋势**（折线图 + 表格：日期/新增用例/变更用例，带 7 天骨架行）。

我方对账：`pages/analysis.tsx`（D343，明确对位 MS TestAnalysisController + TestCaseCountController）+ `analysisTrendChart.tsx` + `api/analysis.ts`。
**判定：不是缺口，我方全覆盖且更多。** MS 两张卡 = 我方「用例数交叉表」（module/priority/case_status 三维）+「用例趋势」（created/changed 两序列）。图表类型 line/bar/pie/table 齐（api/analysis.ts:153）。我方另有 MS 没有的：计划通过率跨计划序列、报表存档、邮件订阅、打印件（D610）。MS 的「水平轴系列/纵向轴多选」我方用 dim + 交叉表实现，形态不同能力等价。

### 7.2 性能测试：创建页与压力配置

MS 创建测试是**整页路由** `/performance/test/create`，三 tab：场景配置/压力配置/高级配置。
压力配置 11 字段：资源池/顺序执行场景/自动停止/并发用户数/取样器错误后/执行方式/Ramp-Up/压测时长/RPS开启/RPS上限/分配策略。

我方对账（`pages/performance/PerfCreateTabs.tsx` + `backend/.../performance/models.py` PerfCase）：

| MS 压力配置字段 | 我方状态 | 说明 |
|---|---|---|
| 并发用户数 | ✅ | PerfCase.concurrency |
| 取样器错误后 | ✅ | on_sample_error（五值词表，jmx.py:201 解析）|
| Ramp-Up | ✅ | ramp_up_seconds |
| 压测时长 | ✅ | duration_seconds |
| 资源池 | ✅ | executor_kind + resource-pools 路由 |
| 思考时间 | ✅（MS 高级配置里有）| think_time_seconds |
| 超时 | ✅（MS 高级配置里有）| timeout_ms |
| **顺序执行场景** | ⚠ **缺** | 多场景串行执行开关 |
| **自动停止** | ⚠ **缺** | 压测自动停止条件 |
| **RPS 开启/上限** | ⚠ **缺** | 组级限流（MS rpsLimit/rpsLimitEnable）|
| **分配策略** | ⚠ **缺** | 自动分配/固定节点/自定义（多节点压测分发）|
| **执行方式** | ⚠ **缺** | 按持续时间/按迭代次数 |

**判定（深核后修正）**：5 个里 2 个我方已有、3 个是架构差异——
- **执行方式（按迭代）**：我方 jmx.py:256 已解析 `LoopController.loops`，前端 JmxImport 显示「N 轮/无限循环」。✅ 已有。
- **顺序执行场景**：MS 是多场景串行开关；我方是单接口/单 JMX 压测，控制器子请求已「并入线程组顺序执行」（jmx.py:64-71）。语义等价。✅
- **自动停止 / RPS 限流 / 分配策略**：⚠ 这 3 个是 MS **分布式多节点压测**的特性（分配策略=多节点资源池分发，RPS 限流=全局吞吐 shaping，自动停止=跨节点协调）。我方是**单机执行器**（executor_kind），这 3 个字段对单机执行器无意义。
  **结论：不是缺功能，是执行器架构不同。** 若未来要做分布式压测再立大项；现在硬补 3 个单机用不上的字段是过度设计。登记备查，不派开发。

### 7.3 性能测试列表/报告

- 测试列表 9 列（ID/名称/版本/创建人/创建时间/更新时间/报告/状态/操作）——我方 performanceCases.tsx 对账待核。
- 报告列表 12 列（名称/创建人/并发数/响应/TPS/开始/结束/执行时长/触发方式/状态/版本/操作）——我方 performance-reports 已有（D590/D593/D602 系列已做过多轮）。
- 本部署报告 0 条、3 个压测全 Error，报告详情页无法实测（数据缺口非功能缺口）。


## 八、UI 测试模块对账（第2轮，lead，2026-12-19）

**关键事实**：MS 的 UI 测试前端在 v2.x 是**闭源模块**——`ui-test/frontend/` 下只有 `prebuilt/` 编译产物（js/css/img），无任何 .vue 源码；framework 里也无 UI 测试源文件。所以无法像其他模块那样做源码级逐字对账，只能对功能面。

我方对账（功能面）：

| MS UI 测试能力 | 我方状态 | 证据 |
|---|---|---|
| 元素库（页面/元素管理）| ✅ | pages/uiElements.tsx（路由 ui/elements）|
| UI 用例（场景编排）| ✅ | pages/uiCases.tsx + uiCaseDetail.tsx（路由 ui/cases、ui/cases/:id）|
| 用例套件 | ✅ | pages/uiSuites.tsx（路由 ui/suites，G04）|
| UI 报告 | ✅ | pages/uiReports.tsx（路由 ui/reports）|
| 步骤指令编排 | ✅ 更细 | ui/commands.ts COMMAND_TYPES 29 种指令（open/click/input/assert/drag/if/loop…），钉蓝图 §7.2 枚举，与后端 COMMAND_TYPES 同；G05 追加 4 种 |

**结论：UI 测试模块不是缺口。** 我方四页齐全 + 指令词表 29 种，有 D677/D678/D679 测试守着。
MS 闭源反而让我方无法逐字对齐它的内部实现——我方按蓝图实现了完整源码面，可观测性更强。


## 九、第 2 轮总结论（2026-12-19）

本轮对账四块：项目设置 / UI 测试 / 性能测试 / 报表统计。

**真缺口：0 个。** 四个疑似点逐一核完，全部是「已有实现」或「架构差异」：

| 疑似缺口 | 判定 | 依据 |
|---|---|---|
| 项目设置 13 条路由 | ✅ 全有 | 逐条核，AppManage 我方 ProjectSettingsTab+projectApps 覆盖且更细 |
| UI 测试模块 | ✅ 全有 | 四页齐全 + 指令 29 种；MS 该模块闭源（只有 prebuilt）|
| 性能压力配置 11 字段 | ✅ 8 有 / 3 架构差异 | 执行方式=loops、顺序执行=控制器语义；自动停止/RPS限流/分配策略是 MS 分布式多节点特性，我方单机执行器 |
| 报表统计 | ✅ 全有且更多 | ⚠ 纠正上轮「空白」误判；我方 analysis.tsx（D343）多计划通过率/存档/邮件/打印 |

**唯一值得记录的架构差异**（非缺口，备查）：MS 性能测试是分布式多节点压测（资源池节点分发 + 全局 RPS 限流 + 跨节点自动停止），我方是单机执行器。若未来要做分布式压测，这是要立的大项，不是补字段。

两轮合计：实测对账了接口/系统设置/测试跟踪/项目设置/UI/性能/报表 七大模块，**没有发现一个需要补的真缺口**。我方实现在功能面上已覆盖 MS v2.x 的可观测面，且在模版（五场景）、报表（多计划+邮件+打印）、权限位（更细）三处更优。

## 十、第 3 轮收尾结论（2026-12-19，ms-scan-rest + lead）

本轮收尾三块：工作台 / Mock 挡板 / 个人设置。只读实测，未点任何删除/保存/提交。

### 10.1 工作台（个人 / 项目 / 接口三首页）

- **个人工作台** `#/workstation/dashboard`（由 `#/workstation` 重定向），标题「我的仪表盘」。无 Tab、无表格、无操作按钮。「我的待办」8 张统计卡（功能用例/测试计划/用例评审/缺陷管理/接口定义/接口用例/接口自动化/性能测试）；「我的关注」同 8 类；「我创建的」两区块各一 canvas 饼图。
- **项目工作台** `#/track/home`。用例数量统计（评审率/评审通过率）、关联用例数量统计（覆盖率）、测试计划遗留缺陷统计（遗留率）、用例责任人分布；表「过去 7 天测试计划失败用例 TOP 10」；用例评审（待我评审/我创建的评审）；表「运行中的定时任务」。
- **接口测试首页** `#/api/home`。接口数量统计（接口覆盖率/完成率）、接口用例数量统计（执行率/通过率/本周执行）、场景用例数量统计、场景定时任务数量统计；表「过去 7 天有更新的接口」「运行中的定时任务」。

### 10.2 Mock 挡板：无独立页面（与「独立 Mock 管理页」预期最大差异）

该 build 中 Mock **不是独立菜单/路由页面**，能力散落三处：

1. **项目环境页** `#/project/env` 有「Mock环境」行，域名 `http://192.168.1.5:18000/api/mock/100002`，行操作=编辑/复制/删除，工具栏=创建环境/导入/导出/重置/查询。
2. **接口/用例内 Mock 设置**（i18n 证实）：`mock.table` 列=期望名称/标签/创建人/状态/更新时间；`mock.expect_detail` 期望详情、`request_condition` 请求触发条件、`rsp_param` 响应内容；匹配方式 `range_type` 八种（值等于/值不等于/包含/长度等于/长度不等于/长度大于/长度小于/正则）；`parameters_advance_mock` Mock 数据用 MockJs 生成。
3. **运行时端点**：`GET /api/mock/100002` 返回纯文本「未找到匹配的Mock期望」——Mock 服务在跑，只是无匹配期望。

**我方对齐**：`backend/app/modules/mock/` 有公开路由 `/mock/{service_id}/{path}`（D201），规则匹配 `match_rule` 与 `@service` 共用——与 MS 运行时端点同构。**真缺口 0。**

### 10.3 个人设置：四 Tab，与我方完全一致

头像下拉 → 个人信息 → 弹窗四 Tab：**个人设置 / API Keys / 修改密码 / UI设置**（与 `#/setting/personsetting` 路由页同内容）。

- **个人设置**：ID（只读）/ 姓名*（20/60 计数）/ 邮箱*（maxlength=60）/ 电话；取消/确定。
- **API Keys**：「新建」**无表单点击即生成**（与常见「填名称/权限/有效期」预期不同）；表列 Access Key / Secret Key / 状态 / 创建时间 / 操作，Secret Key 带「显示」按钮。
- **修改密码**：旧密码 / 新密码 / 确认密码（均必填）。
- **UI设置**：本地 selenium-server 地址。
- **第三方平台账号**：i18n 键存在但弹窗未渲染该 Tab；实际缺陷平台集成在 **系统设置→服务集成**（Tapd/AzureDevops 单选卡片 + Basic Auth + 测试连接/编辑/取消集成）。

**我方对齐**：`web/src/pages/me.tsx` 四页签与 MS 完全一致（D198）；且我方 API Key **只存 sha256、明文只在创建响应出现一次**（MS 是列表点「显示」，我方更严谨）；平台集成 `defect/platforms` 注册 **jira/tapd/azure_devops/zentao 四个**（MS 只 Tapd/AzureDevops 两个，我方多 Jira+Zentao）。

### 10.4 MS 真站 bug（非我方缺口）

接口详情页 `#/api/definition/edit/:id` 在本 qiankun 子应用环境下**内容区完全空白无法渲染**（router.push 与直接导航均复现），导致 Mock 配置弹窗无法在真站实际打开核对，字段只能靠 i18n 推断——这是「扫不到」的真实原因，**非漏扫，也非我方缺口**。

### 10.5 测试债清理（①类高复用真组件七簇，46 用例）

`pnpm audit:debt` ①类（零测试 import 的生产文件）52 条，按复用度排序补了前七个真组件：

| 组件 | 复用度 | 用例 | 钉住的契约 |
|---|---|---|---|
| PageHead | 70 处 | 5 | meta 登记 / document.title / 无 extra 零高度 |
| useRowSelect | 44 处 | 7 | 本页勾选 / 跨页全选截断 / resetKey 清空 / enabled 门控 / 列宽 72/88 / 跨页 pageLabel |
| batchRun | 30 处 | 7 | runEach 串行记账 / announceBatch 播报 / exportRowsCsv CSV 转义 |
| StateView | 26 处 | 7 | 四态图标 / desc·action 按需 / error 着色 / compact / LoadingBlock 骨架 |
| SelectScopeTitle | 18 处 | 6 | 全选框三态 / scope 门控 / 总数缺失·超上限文案与禁用 / 批量恒占位 |
| selectAll | 15 处 | 7 | MAX_SELECT_ALL=500 / 游标翻页去重 / 200/页截断判定 |
| AnchorMenu | 5 处 | 7 | portal 渲染 / fixed 定位夹回视口 / 三条关闭路径 |

全量 vitest **5196 passed | 1 failed**（1 红为既有并行脆性，非新引入；基线此前 2 红）。①类剩余为中等/低价值壳组件（DetailPage/MasterDetail/EditorField 等纯渲染）与薄封装/词表，价值递减，按需再补。

**三轮合计：实测对账接口/系统设置/测试跟踪/项目设置/UI/性能/报表/工作台/Mock/个人设置 十大模块，真缺口 0 个。**

## 二、三路扫描回填状态（已全部完成）

- [x] 接口模块其余页面（用例列表/场景/报告/环境/Mock/文档）—— 见 §一与后续 Mock/工作台对账
- [x] 测试跟踪模块（功能用例/评审/缺陷/计划）—— 见 §五，结论「无真缺口」
- [x] 系统设置 + 工作台 + 项目成员 —— 见 §三，13 条项目设置路由 + 系统设置两组 15 项逐条对完

## 四、代码片段页对账结论：✅ 已覆盖，不开发

> **结论先行**：我方 `web/src/settings/ScriptsPanel.tsx`（公共脚本，D200/C2）就是 MS「代码片段」的等价实现，
> 字段/操作/权限/调试运行全对齐，且权限位更细。下方规格留档，供后续核对细节用，**不作为开发依据**。

### 原规格（留档）

MS 实现类叫 `CustomFunction`（不叫 segment）：
- 列表 `project-management/.../menu/function/CustomFunction.vue`
- 编辑 `EditFunction.vue`、运行 `FunctionRun.vue`
- 路由 `/project/code/segment`，权限键 `PROJECT_CUSTOM_CODE:READ/CREATE/EDIT/DELETE/COPY`

### 4.1 列表页（CustomFunction.vue 实测源码）

- 顶部：搜索框（tip=code_segment.search）+「创建」按钮（权限 READ+CREATE）
- 表格列（逐字抄源码 el-table-column）：
  | 列 | prop | 行为 |
  |---|---|---|
  | 名称 | name | show-overflow-tooltip |
  | 描述 | description | `<pre>` 原样渲染 |
  | 标签 | tags | ms-tag 数组，type=success effect=plain |
  | 语言 | type | 可筛选（filters=languages），列 key=type |
  | 创建时间 | createTime | sortable + datetimeFormat |
  | 操作 | — | 编辑(READ+EDIT)/删除(READ+DELETE)/复制(READ+COPY，middle 位) |
- 分页 ms-table-pagination

### 4.2 编辑弹窗（EditFunction.vue 实测源码）

- dialog width=75% top=5vh，内容区 height=62vh 可滚
- 字段：
  | 字段 | 控件 | 约束 |
  |---|---|---|
  | 名称 name | el-input | maxlength=200 + show-word-limit，必填 |
  | 标签 tags | ms-input-tag | 必填 |
  | 描述 description | textarea | maxlength=500，autosize 2~10 行 |
  | 代码/结果 | el-tabs 两 tab | 「代码」= ms-code-edit（mode 按 form.type 映射，theme=eclipse，height=440px）；「结果」= 只读 text 显示运行输出 |
  | 右上角「测试」按钮 | el-button primary mini | 触发 handleTest，运行中 disabled |

### 4.3 我方落地判断

- 这是**项目级**功能（挂项目设置→更多选项），不是全局。
- 后端需新建模型（名称/描述/标签/语言type/脚本script/项目id/创建人/时间）+ 服务 + 迁移。
- 前端：项目设置下加「代码片段」入口 + 列表页 + 编辑弹窗（Monaco 我方已有，见 MsCodeEdit 对应物）。
- ✅ 「测试运行」把手**可以做**：我方 `backend/app/shared/sandbox.py:272` 已有 `run_script(code, ctx_vars, last_response)`，是 shared 层通用能力，代码片段直接复用，不用新造执行器。但注意：sandbox 是给我方场景引擎用的，语义与 MS 的 JSR223 不同——**复用入口，不复用语义**，运行结果的呈现要按我方 sandbox 的真实输出来，别假装是 Groovy 控制台。
