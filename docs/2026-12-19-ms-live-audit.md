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

## 二、待三路扫描 agent 回填

- [ ] 接口模块其余页面（用例列表/场景/报告/环境/Mock/文档）
- [ ] 测试跟踪模块（功能用例/评审/缺陷/计划）
- [ ] 系统设置 + 工作台 + 项目成员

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
