# MeterSphere v2.10 完整功能复刻：优化设计与开发计划

> **For agentic workers:** 本文件是程序级实施计划。执行时按 Phase/Task 顺序推进，每个任务独立提交；步骤可用 `- [ ]` 勾选跟踪。开工前先读“执行纪律”与“设计决策”，不要跳读任务卡。

**Goal:** 在现有 TestPilot 上补齐 MeterSphere 2.10 的完整功能面与高感知交互，做到逐页可对照、动作有真实数据链路。

**Architecture:** 保留 React + Ant Design + FastAPI 现有架构与执行引擎；对齐 MS 的信息架构、字段口径与交互顺序；新增工作空间兼容层、计划分类型视图、UI 场景层、JMX 场景导入、报表构建器与全局页签。

**Tech Stack:** React 18 + TypeScript + Ant Design + Vite（web/）；FastAPI + SQLAlchemy + Alembic + Celery + httpx + Playwright（backend/）；vitest + pytest + Playwright e2e。

**Spec:** 本文件（无其他 spec 依赖）。

> 日期：2026-12-08  
> 基线一：`http://192.168.1.5:18000/`（MeterSphere 2.10，admin 实测点查）  
> 基线二：`G:\meterspher`（v2.10 源码，只读参照）  
> 基线三：本仓库 `D:\item\ai-test`（前端 `web/` + 后端 `backend/`）  
> 本计划只以本次实测与两边源码为依据，**未引用仓库内历史审计文档的结论**。

---

## Global Constraints

- 唯一工作区 `D:/item/ai-test`、分支 `main`；不建 worktree、不开 slot。
- 5173 只允许一个 `vite dev`；后端只用 `backend/scripts/dev_backend.py`；e2e 自起自收 8321/5321。
- 每个任务小步提交；提交前 `cd web && npx tsc -b && npx vitest run`，后端改动加 `pytest`。
- 布局改动必须在真浏览器量：首屏可见列 ≤ 8，横向溢出 = 0；jsdom 不算数。
- 诚实口径：空/错误/无权限不得用 0 冒充；`data-testid` 与“共 N 条”类文案冻结。
- 写中文文件后 `grep -c $'\ufffd' <文件>` 必须为 0。
- MS 仓库 GPLv3：只读参照，不复制代码；接口/字段/文案可对齐，实现独立。
- 破坏性动作（删库、reset、杀非自己进程、push）先取得业主同意。

---

## 0. 结论先行

### 0.1 一句话判断

本项目不是“从零复刻”，后端执行引擎、环境、接口/场景、功能用例、评审、缺陷、计划、报告、通知、审计、资源池等大量能力**已经真实存在**；真正缺的是 **MeterSphere 的“外壳层”和五块结构性能力**：

1. **工作空间层**（system → workspace → project，成员/配额/隔离）；
2. **测试计划的“按类型查看 + 报告统计”完整面**（功能/接口/UI/性能四类用例 + 计划报告预览）；
3. **UI 自动化的“场景层”**（元素库之外，MS 的主入口是 UI 场景/指令，不是单条 UI 用例）；
4. **性能测试的“场景化/JMX”**（线程组、CSV、资源文件、引用接口场景、压力/高级配置）；
5. **报表统计的“报告构建器”**（全屏图表/表格、轴配置、保存/导出、历史报表）。

外加一圈高感知的“壳”组件：**全局多页签、项目列表/项目首页、测试跟踪首页完整面板、接口首页/CASE 视图、个人 UI 设置、系统参数多页签、配额/用户组**。

### 0.2 工作量结论

- 现状：前端 55 条路由、221 个 vitest 文件（22 个契约门）、38 个 e2e spec；后端 34 个模块、542 个端点、113 张表、368 个测试文件、50 版迁移。
- P0（做到“看起来和用起来都像 MS 的完整产品”）约 **80 人日**；
- 全量 P0+P1+P2 约 **90–92 人日**；
- 单人 + AI 编码：P0 约 **14–16 周**，全量约 **18–20 周**；
- 双人：P0 约 **8 周**，全量约 **9–10 周**。

---

## 1. 验证口径与本次实测边界

### 1.1 实测方法

- 使用真实浏览器登录实例，逐模块点击：工作台、测试跟踪、接口测试、UI 测试、性能测试、报表统计、项目管理、系统设置、个人设置。
- 对列表页记录：工具栏动作、列头、批量操作、空态；对详情页记录：Tab、头部动作、左右栏字段；对弹窗记录：标题、页签、表单字段。
- 对 MS 源码只读核对路由与组件（`api-test/frontend/src/router/modules/api.js`、`report-stat/frontend/src/router/modules/report.js`、`workstation/frontend/src/router/modules/workstation.js` 等），用于确认页面归属，不复制 GPLv3 代码。

### 1.2 实测发现的两个“不要照抄”的点

1. **实例自身有坏接口**：KBook 项目下 `/project/version/get-project-versions/{id}`、`/project/version/enable/{id}` 持续 404，导致用例列表/详情反复弹“服务调用出错”。MS 源码里有版本能力，但这个实例没跑通。
   - 复刻原则：**以源码能力为准，不以实例的 404 行为为准**；不要为了“像”而复刻报错。
2. **MS 自身口径不完全自洽**：同一状态在不同页面可能被算进/排除“已执行”。我们的报告口径必须在一处定义、全站复用，不能抄两套。

### 1.3 本计划的“完成”定义

不是“页面上有个按钮”，而是：

- 每个 MS 页面在本项目有**明确对应页面**，或列入“明确不做”；
- 每个动作有**真实数据链路**（无死按钮、无假空态）；
- 权限位、审计、错误/空/加载态齐全；
- 关键路径有 vitest + pytest + Playwright e2e；
- 布局在真实浏览器量过（列宽合计 ≤ 容器宽，首屏可见列 ≤ 8）。

---

## 2. MeterSphere 2.10 功能地图（2026-12-08 实测）

### 2.1 一级模块（左侧图标栏，8 个）

| 序 | 模块 | 二级导航（实测） |
|---|---|---|
| 1 | 工作台 | 我的仪表盘、我的待办、我的关注、我创建的 |
| 2 | 测试跟踪 | 首页、功能用例、用例评审、测试计划、缺陷管理、报告 |
| 3 | 接口测试 | 首页、接口定义、接口自动化、测试报告 |
| 4 | UI 测试 | 元素库、UI 自动化、测试报告 |
| 5 | 性能测试 | 首页、测试、报告 |
| 6 | 报表统计 | 项目报表 |
| 7 | 项目管理 | 项目信息、项目成员、项目环境、文件管理、模版管理、消息设置、操作日志、版本管理、应用管理、自定义代码片段 |
| 8 | 系统设置 | 系统、用户、工作空间（成员/服务集成/配额/项目管理/环境管理/操作日志）、用户组与权限、测试资源池、系统参数设置、配额管理、授权管理、操作日志、插件管理 |

### 2.2 各模块实测要点

#### 工作台

- 仪表盘按资产类型给“我的待办 / 我的关注”计数：功能用例、测试计划、用例评审、缺陷、接口定义、接口用例、接口自动化、性能测试。
- 另有“我创建的用例 / 我创建的缺陷”。

#### 测试跟踪

- **首页**：用例数量统计（P0/P1/P2）、评审率、评审通过率、关联用例统计（性能/UI/接口/场景）、覆盖率、测试计划遗留缺陷、用例责任人分布、失败用例 TOP10、待我评审/我创建的评审、运行中的定时任务。
- **功能用例**：左树（公共用例库、全部用例、未规划用例、模块、回收站）；工具栏（创建用例、导入）；视图（列表/筛选/列设置/密度）；列（ID、名称、评审结果、标签、所属模块、更新时间、创建人、创建时间、描述、执行结果、责任人、等级、状态）；行操作（查看/复制/删除）；回收站；批量编辑、批量关联需求、导出 Excel、Excel/脑图导入。
- **功能用例详情**：Tab = 用例详情、关联测试用例、关联缺陷、依赖关系、评论、变更记录；头部 = 编辑、关注、更多；右栏 = ID、模块、责任人、等级、状态、关联需求、标签；正文 = 前置条件、步骤表、备注、附件、评论。
- **用例评审**：列表（评审名称、评审人、项目、模块、创建人、状态、创建/截止时间、标签、用例数、通过率、操作）；详情（列表/脑图切换、开始评审、关联用例、高级搜索、评审人/评审结果列）。
- **测试计划**：列表（名称、状态、测试阶段、测试进度、项目、模块、计划/实际起止、标签、定时任务、通过率、创建人、功能/接口/场景/UI/性能用例数、责任人）；详情顶部 5 个页签：**功能测试用例 / 接口测试用例 / UI 测试用例 / 性能测试用例 / 报告统计**。
  - 功能：全部用例、列表/脑图、我的用例、关联测试用例、高级搜索；列含缺陷、执行人、责任人、执行结果、评审结果、用例状态。
  - 接口：接口用例/场景用例两个子视图；列含路径、运行环境。
  - UI：全部场景；列含步骤数、通过率、运行环境。
  - 性能：名称、项目、创建人、执行结果、报告。
  - 报告统计：分享、保存、导出、配置；概览（测试时间、资源池、运行环境、测试总数、完成率、通过率）、报告总结（可编辑）、分类型统计、测试结果/缺陷列表/所有/失败/阻塞/跳过、目录锚点。
- **缺陷管理**：列表（缺陷 ID、标题、平台、创建人、来源、描述、用例数、创建/更新时间、严重程度、处理人、状态、操作）；创建/导入/导出/预览；详情（标题、严重程度、处理人、状态、富文本、关联用例/附件/评论、关注、保存/返回）。
- **报告**：列表（名称、测试计划、创建人、创建时间、触发方式、状态、耗时、通过率、操作）；详情（分享、导出、报告总结、目录）。

#### 接口测试

- **接口定义**：协议选择（HTTP）、运行环境、API/CASE/文档 三种视图、回收站、模块树、搜索、高级搜索；列（ID、名称、请求类型、责任人、路径、标签、版本、更新时间、用例数、用例执行结果、用例通过率、接口状态、创建时间、描述）；行操作（运行/编辑/复制/删除/更多）。
- **接口编辑**：页内多页签（接口列表 + 编辑接口-xxx）；详情 Tab = **API / TEST / CASE / MOCK**；基础信息（名称、责任人、模块、状态、标签、描述）；请求参数（请求头、QUERY、REST、请求体、认证配置、其他设置）；响应内容（响应头、响应体、状态码）；关注、变更记录、保存。
- **接口自动化**：场景列表（ID、名称、等级、状态、标签、版本、创建人、责任人、运行环境、更新时间、步骤数、执行结果、通过率、创建时间、定时任务）；场景编辑（步骤列表、场景变量、共享 Cookie、失败继续、运行环境、调试、保存、调试历史、变更记录；步骤面板含请求头/QUERY/REST/请求体/认证/其他/前置/后置/断言规则；响应内容）。
- **测试报告**：场景/用例两种报告；列（名称、报告类型、创建人、创建/结束时间、触发方式、状态）。
- **导入格式**（源码核对 `ApiImport.vue`）：MeterSphere、Postman、Swagger、HAR、JMeter。

#### UI 测试

- **元素库**：ID、元素名称、定位类型、定位值、描述、模块、创建/更新人、时间；创建元素。
- **UI 自动化**：场景/指令两种视图；列（ID、名称、等级、状态、标签、创建人、责任人、运行环境、最后更新时间、步骤数、执行结果、通过率、创建时间、定时任务）。
- **UI 场景编辑**：左栏基础信息/场景步骤；顶部步骤总数、场景变量、性能模式、浏览器选择（chrome）、运行环境、后端调试、保存；步骤详情（名称、步骤类型、URL/元素/输入值、追加页面、高级设置：前置操作/后置操作/错误处理/其他设置）；右侧指令面板 7 类：**浏览器操作、弹窗操作、元素操作、鼠标操作、输入操作、流程控制、UI 列表导入**。
- **测试报告**：名称、报告类型、创建人、创建/结束时间、触发方式、状态。

#### 性能测试

- **首页**：测试/报告概览、测试日历、运行中的任务。
- **测试**：创建测试；列表（ID、名称、创建人、创建/更新时间、报告、状态）。
- **创建测试**：测试名称；页签 **场景配置 / 压力配置 / 高级配置**；场景列表（线程组、CSVDataSet、Enable/Disable）；**加载 JMX 文件**、**引用接口自动化场景**；资源文件（最多 50 个）；保存/保存并执行；SCHEDULER 下次执行时间。
- **报告**：名称、创建人、并发数、响应(s)、TPS、开始/结束、执行时长、触发方式、状态。

#### 报表统计

- 项目报表：报表类型下拉（测试跟踪）；卡片（测试用例统计、测试用例趋势）；点开为全屏抽屉。
- 报告详情：保存、导出、全部报表/我的报表、图表/表格切换、水平轴/纵向轴系列选择、时间范围、创建人明细表。
- 源码另有历史报表、企业报表/邮件预览（`HistoryReportData.vue`、`ProjectReport.vue`、`EmailPreview.vue`）。

#### 项目管理

- 项目信息（描述、管理员、创建人、成员数、创建时间 + 快捷卡）。
- 项目成员：添加成员；列（ID、姓名、邮箱、电话、用户组）。
- 项目环境：创建/导入/导出；列（项目、环境名称、环境域名）。
  - 环境弹窗页签：**通用配置、HTTP 配置、数据库配置、TCP 配置、证书配置、全局前置脚本、全局后置脚本、全局认证配置、全局断言**；通用配置含 Hosts、连接/响应超时、变量表。
- 文件管理：我的文件/所有文件/模块；添加文件；列（文件名、类型、路径、描述、标签、创建/更新人、时间）。
- 模版管理：用例模版/缺陷模版/接口模版；字段（名称、使用场景、类型、备注、是否系统字段）。
- 消息设置：测试跟踪/接口测试/UI 测试/性能测试/Jenkins 五类任务通知，各带“通知数”。
- 操作日志：时间、操作人、项目、操作类型、操作对象、标题、详情。
- 版本管理：启用版本管理；创建版本；列（版本、状态、最新版、发布/开始/结束时间）。
- 应用管理：工作台/测试跟踪/接口/UI/性能模块开关、公共用例库、自定义用例 ID、定时清理报告、报告分享有效期、重新提审。
- 自定义代码片段：名称、描述、标签、脚本语言、创建时间。

#### 系统设置

- 系统仪表盘：用户/工作空间/项目计数。
- 用户：创建/导入；列（ID、名称、用户组、邮箱、状态、创建时间、来源）。
- 工作空间：成员、服务集成、配额管理、项目管理、环境管理、操作日志。
- 用户组与权限：名称、所属类型（系统/工作空间/项目）、成员数、应用范围、时间、操作人、描述；创建用户组。
- 测试资源池：名称、描述、类型、启停、时间；创建资源池。
- 系统参数设置：基本配置、邮件设置、LDAP 设置、模块管理、显示设置、认证设置。
- 配额管理：工作空间默认配额 + 配额列表（接口数、性能数、并发、压测时长、资源池、启用模块、VUM、成员数、项目数）。
- 授权管理：序列号、客户、授权时间、产品/版本、授权数量、状态。
- 操作日志：时间、操作人、工作空间、项目、类型、对象、标题、详情。
- 插件管理：上传；名称、jar、插件 ID、创建人、时间、授权版本。

#### 个人设置

- Tab：个人设置（ID/姓名/邮箱/电话）、API Keys、修改密码、UI 设置（本地 selenium-server 地址）。
- 头像菜单：个人信息、关于、帮助文档、API 文档、退出系统。

### 2.3 壳层交互（高感知，必须单列）

- 左侧模块图标栏 + 顶部二级菜单（项目选择器在最左）。
- **页面多页签**：列表页固定一个页签，打开详情/编辑会新增页签，可关闭，切回保留状态。
- 列表三件套：视图切换、高级搜索、列设置；密度切换；回收站；批量条。
- 行操作：MS 用图标 + 更多；危险操作红色。
- 关注（星标）、变更记录、评论、附件、分享链接。
- 全屏报告抽屉 + 目录锚点。
- UI 指令面板（分类 + 搜索 + 点击插入）。
- 空态/加载/错误态：MS 部分页面做得一般；我们应保留自己的“诚实空态”标准。

---

## 3. 本项目现状地图（按模块）

### 3.1 总量

| 维度 | 现状 | 证据 |
|---|---|---|
| 前端路由 | 55 条（createHashRouter） | `web/src/app.tsx:105-241` |
| 侧栏 IA | 8 组 + 任务中心；平台治理收进“项目设置→平台管理” | `web/src/layout/navMenu.tsx` |
| 复用组件 | 46 个（ListPanel/BulkBar/RowActions/EmptyState/MasterDetail/DetailPage/StatBlock/DrawerShell/Attachments/CaseComments/CaseRelations/CustomFields/ElementPicker/CommandParams…） | `web/src/ui/` |
| 列表工具 | 视图/高级搜索/列设置/保存视图 | `web/src/shared/listToolbar/ListToolbar.tsx` |
| 前端测试 | 221 个测试文件，22 个契约测试 | `web/vitest.config.ts`、`web/src/**/*.contract.test.ts` |
| e2e | 38 个 spec | `web/playwright.config.ts`、`web/e2e/` |
| 后端模块 | 34 个模块目录 | `backend/app/modules/` |
| 后端端点 | 542 个（`@service` 五合一投影 + 手写路由） | `backend/app/main.py`、`backend/app/core/service.py` |
| 数据表 | 113 张；50 版迁移 | `backend/migrations/versions/` |
| 后端测试 | 368 个测试文件 | `backend/tests/` |
| 执行引擎 | 接口 httpx、场景 23/23 步骤、UI Playwright、ADB、性能 asyncio、Celery 调度 | `backend/app/modules/execution/`、`scenario/engine/`、`performance/services.py` |

### 3.2 逐域判定

| 领域 | 我们的实现 | 判定 |
|---|---|---|
| 工作台 | `/` 工作台：我的待办、通过率趋势、最近执行、我最近编辑、卡片设置 | 部分：缺“我的关注/我创建的”独立页、按类型计数 |
| 测试跟踪首页 | `/track`：缺陷概览、用例关联概览、失败用例 TOP | 部分：缺用例统计、评审率/通过率/覆盖率、责任人分布、待评审、运行中定时 |
| 功能用例 | `/functional/cases` + `functionalCaseDetail`：13 列、批量、回收站、Excel/xmind、自定义字段、附件、关联、评论、关注、变更 | 接近：缺脑图工作视图、详情“关联缺陷/依赖关系”Tab、版本历史 |
| 公共用例库 | `/public-cases` + libraries/grants/copy | 对齐 |
| 用例评审 | `/reviews` + 详情（列表/脑图、关联用例、批量评审、关注） | 接近：缺“开始评审”流程化与结果分布细节 |
| 测试计划 | `/plans` + 详情 4 Tab（关联用例/功能脑图/计划缺陷/计划报告） | 部分：缺接口/UI/性能分类型 Tab、报告统计预览 |
| 缺陷 | `/defects` + 详情（关联用例/变更/评论）、Excel 导入导出、缺陷流 | 接近：缺外部平台（Jira/禅道/TAPD）同步 |
| 报告中心 | `/reports` + 详情（步骤/断言/失败分桶/分享） | 接近：缺报告总结编辑/目录锚点/分享有效期管理 |
| 接口定义 | `/api` 主从两栏、协议编辑器、调试、定义/用例/引用三 Tab、关注、回收站、文档视图、OpenAPI 导入导出、同步源、Mock | 接近：缺接口首页、CASE 视图、单接口 MOCK Tab、MS/Postman/HAR/JMeter 导入、Swagger URL 定时同步 |
| 场景编排 | `/scene` 多标签、xyflow 画布、23 步、批量运行/复制/移动/恢复/导出、重跑失败、修订 | 强：交互形态与 MS 不同（画布 vs 步骤列表），能力大多对齐 |
| 环境 | `/environments` + EnvPanel：变量、Hosts、HTTP/TCP/DB、证书、全局脚本、全局断言/提取 | 对齐 |
| UI 测试 | `/ui/elements`、`/ui/cases`、详情步骤 + 调试 | 部分：缺场景/指令双视图、命令面板分类、场景变量、性能模式、多浏览器、UI 报告 |
| 性能测试 | `/performance-cases`（单请求 + 并发/时长/爬坡/思考时间）、`/performance-reports` | 部分：缺 JMX/线程组/CSV/资源文件/引用接口场景/压力与高级配置 |
| 报表统计 | `/analysis` 4 卡（趋势、交叉分析、计划通过率、报表存档） | 部分：缺全屏报告构建器、图表/表格/轴配置、历史报表、我的/全部 |
| 项目管理 | 顶栏项目切换、工作台新建项目；设置页：成员/角色/执行配置/模板与字段/缺陷状态/消息设置/平台管理；另有环境、版本、文件、组织、用户 | 部分：缺项目列表、项目信息/归档、项目首页 |
| 系统设置 | 用户、组织、角色、资源池、服务集成、插件、系统参数（基本）、审计、授权、模型/MCP/Skills | 部分：缺工作空间、配额、用户组应用范围、系统参数其余页签、系统仪表盘、插件上传安装 |
| 个人中心 | `/me`：资料、主题、资产、API Key | 部分：缺修改密码、UI 设置（selenium）、关注中心 |
| 通知 | 通知渠道、订阅、站内信 | 接近：缺工作空间级/项目级消息模板与接收人细化 |
| 全局壳 | 项目切换、面包屑、命令面板、主题 | 部分：缺页面多页签、工作空间切换、帮助/API 文档入口 |
| 我方独有 | ADB 设备测试、AI Agent、模型/MCP/Skills、真多协议执行 | 保留，不因复刻删除 |

---

## 4. 差距清单（P0 / P1 / P2）

> 优先级按“用户一眼看出不像 MS / 业务闭环缺失”排序；人日为单人估算（含测试）。

### 4.1 P0：不补就不算“完整复刻”

| ID | 差距 | MS 证据 | 我方现状 | 影响 | 人日 |
|---|---|---|---|---|---|
| G01 | 工作空间层（成员、项目归属、配额、隔离） | 系统设置→工作空间；登录返回 workspace | 仅 workspace 表，无实现；组织只分组 | 权限/配额/项目治理全悬空 | 8–10 |
| G02 | 计划详情按类型分 Tab（功能/接口/UI/性能） | 计划详情顶部 5 页签 | 只有“关联用例/功能脑图/缺陷/报告” | 计划无法承载接口/UI/性能用例 | 4 |
| G03 | 计划“报告统计”预览 | 概览/报告总结/分类型/失败/阻塞/跳过/目录 | 只有计划报告列表/详情 | 计划闭环缺最后一屏 | 4 |
| G04 | UI 自动化场景层（场景/指令双视图、步骤高级设置、性能模式、多浏览器、后端调试） | UI 自动化列表与编辑器 | 只有单条 UI 用例 + 步骤 | UI 测试入口形态与 MS 不一致 | 8–10 |
| G05 | UI 命令面板分类 + 阻塞命令 | 7 类指令面板；上传/下载/切 frame/切窗口/弹窗 | 24 命令，5 个显式 BLOCKED，无流程控制 | UI 场景表达力不足 | 6 |
| G06 | UI 测试报告列表/详情 | 名称/类型/触发/状态 | 无独立 UI 报告面 | UI 执行结果无处看 | 3 |
| G07 | 性能 JMX 场景导入（线程组/CSV/资源文件） | 创建测试→加载 JMX/引用接口场景 | 单请求模型 | 无法承接存量 JMX | 8–10 |
| G08 | 性能压力/高级配置 + 资源池绑定 | 场景配置/压力配置/高级配置 | 并发/时长/爬坡/思考时间 | 压测模型过窄 | 5 |
| G09 | 报表统计报告构建器 | 全屏抽屉、图表/表格、轴、保存/导出、我的/全部、历史 | 4 张只读卡 + 存档 | 报表域差距最大 | 7–9 |
| G10 | 项目列表/项目信息/归档/项目首页 | 项目管理 10 个子页 | 只有项目切换与新建 | 无项目治理入口 | 5 |
| G11 | 系统设置缺口：工作空间页、配额、用户组应用范围、系统参数多页签、插件上传、系统仪表盘 | 系统设置 9+6 项 | 部分页面存在，缺口集中 | 平台治理不完整 | 10–12 |
| G12 | 全局多页签路由 | 列表/详情多页签，可关闭 | 仅场景编辑器内部多标签 | 高感知“壳”差异 | 4–5 |
| G13 | 测试跟踪首页完整面板 | 用例统计/评审率/通过率/覆盖率/责任人分布/待评审/运行中定时 | 3 块（缺陷/关联/失败 TOP） | 首页信息密度不足 | 4 |
| G14 | 接口首页 + CASE 视图 + 单接口 MOCK Tab | 接口首页；API/CASE/文档；API/TEST/CASE/MOCK | 列表/文档/关注/回收；定义/用例/引用 | 接口域入口与对象面缺 | 4 |
| G15 | 接口导入格式矩阵 + Swagger URL 定时同步 | MeterSphere/Postman/Swagger/HAR/JMeter；URL 同步任务 | OpenAPI3/Swagger2 文件导入 | 迁移成本高 | 5–6 |
| G16 | 功能用例脑图工作视图 + 关联缺陷/依赖关系 Tab + 版本历史 | 用例详情 6 Tab；MS 脑图工作视图 | 脑图多在计划/评审；详情缺 2 Tab | 用例工作流不完整 | 5 |
| G17 | 个人设置补齐：修改密码、UI 设置（selenium）、关注中心 | 个人设置 4 Tab | 资料/主题/API Key | 个人面缺口 | 3 |

### 4.2 P1：完整度与体验

> **本表是 2026-12-08 的排期估算，不是当前待办**。此后业主已裁掉其中三行，**照本表开工前先看**
> `docs/2026-12-14-metersphere-parity-ledger.md` §6.5：**G20**（缺陷外部同步，含 TAPD）
> 与 **G24 的 LDAP/认证源页签** 属第三方 → 裁定不做；**G30**（报表定时邮件/企业报表）
> 属 §12 明确不做，业主 2026-12-15 就本项单独裁定「继续不做」。**G31** 同表另有裁定（v2.10 整个没有）。
> 相应人日已从「还差多少」的统计里摘掉，不要再按本表累加。

| ID | 差距 | 说明 | 人日 |
|---|---|---|---|
| G18 | 工作台“我的关注/我创建的”独立页 | 目前只有“我的待办”和列表内“我关注的”过滤 | 3 |
| G19 | 通知中心/消息设置细化 | 事件轴、模板、接收人、工作空间级 | 3 |
| G20 | 缺陷平台与外部同步（Jira/禅道/TAPD） | 当前仅 Local；先做只读同步 | 6–8 |
| G21 | 计划报告分享/总结编辑/目录/有效期 | 计划报告详情已有骨架 | 3 |
| G22 | 接口引用关系图/批量运营 | 已有引用反查；缺图与批量移动/批量执行 | 4 |
| G23 | 评审“开始评审”流程与结果分布 | 批量评审已有，缺流程化界面 | 2 |
| G24 | 系统参数：邮件/LDAP/模块管理/显示/认证 | 当前仅基本配置 | 5 |
| G25 | 配额管理（成员/项目/接口/性能/并发/VUM） | 仅 org_cap_check | 5 |
| G26 | 用户组“应用范围/成员”治理 | 角色/模板已有，缺 MS 用户组语义 | 4 |
| G27 | 插件上传/安装/授权版本 | 目前插件登记与启停 | 3 |
| G28 | UI 阻塞命令 5 个 + 流程控制 + 拖拽/右键/弹窗 dismiss | 引擎已具备大部分底层能力 | 5 |
| G29 | 性能报告详情（并发/响应/TPS/分位/错误/趋势） | 已有基础报告 | 4 |
| G30 | 报表定时邮件/企业报表 | MS 源码有 EmailPreview | 4 |
| G31 | 用例版本历史（同 ref 多版本） | 项目版本已有，用例版本未做 | 4 |
| G32 | 模板跨项目复制 | 模板与字段已有 | 3 |

### 4.3 P2：壳层与打磨

| ID | 差距 | 人日 |
|---|---|---|
| G33 | 密度/主题/语言/i18n 全站一致 | 4 |
| G34 | 帮助文档/API 文档入口 | 1 |
| G35 | 全局回收站视图统一（接口/场景/用例/缺陷/计划） | 3 |
| G36 | 列表列设置/保存视图在全部列表统一 | 3 |
| G37 | 无障碍与键盘操作 | 3 |
| G38 | 性能与首屏（大列表虚拟化、报告懒加载） | 4 |

---

## 5. 设计决策（先定，避免返工）

### D1 结构对齐、视觉保留

- 信息架构、页面命名、字段口径、交互顺序对齐 MS；
- 视觉继续使用本仓库 Ant Design + `tp-*` token，不引入 Element UI，不复制 Vue 组件源码；
- MS 为 GPLv3，只读参照，代码一行不抄。

### D2 工作空间：先兼容，后隔离

- **推荐方案 B（兼容层）**：把现有“组织”作为工作空间面，新增 workspace → project 归属与成员/配额；默认工作空间回填；先做“可见/可切换/可配额”，暂不做行级租户隔离。
- 方案 A（完整隔离）成本高、回归面大，列为 P2 可选项。
- 结果：G01 从 8–10 人日降到 5–6 人日，且不阻塞其他域。

### D3 测试计划：复用已有 case-link，不加第二套关联表

- `plan_case_link` 已有 `subject_type/subject_id`；按类型分 Tab 只是查询与展示分流；
- 计数、执行、报告都从同一关联表出，禁止另建“计划接口用例表”。

### D4 UI 测试：把 `ui_case` 当“场景”，不另起一套引擎

- 现有 `ui_case.steps` 就是场景步骤；新增 `browser`、`performance_mode`、`variables`、`suite_id` 等字段；
- “指令视图”是同一模型的另一种列表投影；
- 命令执行仍走 `execution/ui_core.py`，只补命令与参数，不 fork 引擎。

### D5 性能测试：JMX 导入 → 内部模型 → 现有 asyncio 引擎

- 先实现 JMX 子集：ThreadGroup、HTTPSampler、CSVDataSet、Assertion、Duration/ramp；
- 明确“保真矩阵”：哪些 JMX 元素支持、哪些忽略、哪些拒绝；
- 不默认引入 JMeter 运行时（部署/许可/资源成本）；如客户强依赖 JMX 语义，再挂“JMeter 执行器”插件。

### D6 报表统计：通用报告定义，不做重型 BI

- 报告定义 = 数据集 + 维度 + 指标 + 图表类型 + 筛选；
- 图表/表格同源；保存的是“查询+展示配置”，不是快照；
- 历史报表单独存快照，二者不混。

### D7 全局多页签：URL 仍是真相

- 页签只是导航历史的可视化；刷新后按 URL 恢复；
- 页签状态存 sessionStorage；关闭页签不丢未保存内容时给确认；
- 先覆盖列表/详情，不覆盖登录/分享页。

### D8 项目管理：新增“项目列表 + 项目首页”，保留设置页

- `/projects` 列表 + `/projects/:id/home`；
- 现有 `/settings` 的 Tab 保留，首页卡片深链到对应 Tab，避免重造。

### D9 配额：先软后硬

- 先展示与超限告警，硬拦截按模块逐步开启；
- 所有配额检查集中在一个 `quota.check()`，禁止散落 if。

### D10 明确不抄

- MS 实例的 404 接口；
- 两套“已执行/已测”口径；
- 空态用 0 冒充“没数据”；
- 组件库混用、任意像素值；
- 为了像 MS 而删掉我们的 ADB/AI/契约门。

---

## 6. 数据与接口设计

### 6.1 工作空间（G01）

- 表：`workspace`（已有）、新增 `workspace_member`、`workspace_quota`；`project.workspace_id`（可空，回填默认）。
- API：`/workspaces` CRUD、`/workspaces/{id}/members`、`/workspaces/{id}/projects`、`/workspaces/{id}/quotas`、`/workspaces/{id}/summary`。
- 权限点：`workspace:read/create/update/delete`、`workspace:member:manage`、`workspace:quota:manage`。
- 迁移：`0051_workspace_layer`，默认工作空间 = 现有组织；回填所有项目；保留 org 字段双读。
- 验收：切换工作空间只影响项目列表与治理页；不改变现有项目内数据可见性（兼容期）。

### 6.2 计划分类型（G02/G03）

- 复用 `plan_case_link(subject_type, subject_id)`；类型：functional/api/api_scenario/ui/performance。
- API：`GET /plans/{id}/cases?type=`、`GET /plans/{id}/summary`、`GET /plans/{id}/report-preview`。
- 前端：`planDetail.tsx` 顶部 5 个 Tab；每个 Tab 复用一个通用 `PlanCaseTable`，列配置按类型注入。
- 报告预览：复用 `planReportDetail` 的 section 组件，抽 `PlanReportSections`，列表页与预览共用。

### 6.3 UI 场景层（G04–G06）

- `ui_case` 增列：`browser`、`performance_mode`、`variables(JSON)`、`suite_id`、`step_groups(JSON)`（可选）。
- 新增 `ui_suite`（可选，先不做）；“指令视图”= 按 `steps` 展开的只读列表。
- API：`GET /ui-cases?view=scene|command`、`POST /ui-cases/{id}/debug`（已有）、`GET /ui-reports`。
- 报告：复用 `run_record` + `ui` 过滤；新增 UI 报告列表页。
- 命令：补 `upload/download/switch_frame/switch_window/dialog_accept`、`drag/rightclick/dialog_dismiss`、`if/loop`；前后端命令表同一份测试表钉住。

### 6.4 性能 JMX（G07/G08）

- `perf_case` 增列：`source`（request/jmx/scenario）、`jmx_file_id`、`thread_groups(JSON)`、`csv_files(JSON)`、`source_scenario_id`。
- API：`POST /performance-cases/import-jmx`（预览 + 提交）、`POST /performance-cases/from-scenario`。
- 解析：JMX → 内部模型（线程组、sampler、CSV、断言、时长/ramp）；不支持的节点在预览里逐条列出。
- 执行：线程组映射为并发池；CSV 映射为数据集；断言复用现有断言器。

### 6.5 报表构建器（G09）

- 表：`report_definition`（name, dataset, dimensions, measures, chart_type, filters, owner, scope, created_at）。
- API：`/analysis/report-definitions` CRUD、`/analysis/report-definitions/{id}/data`、`/analysis/report-definitions/{id}/export`、`/analysis/report-history`。
- 前端：全屏 `ReportDrawer` + `ReportChartTable` + `AxisConfig` + `SaveAsDialog`。
- 数据集先覆盖：用例（功能/接口/场景/性能/UI）、计划、执行结果、缺陷。

### 6.6 项目与系统治理（G10/G11）

- `/projects` 列表 + `/projects/:id/home`；项目信息编辑、归档、删除（软删）。
- 系统设置新增：`/setting/dashboard`、`/setting/workspace/*`、`/setting/quota`、`/setting/system-parameters`（多页签）、`/setting/usergroup`、`/setting/license`、`/setting/plugin`。
- 用户组：`user_group`（scope: system/workspace/project）+ `user_group_member` + `user_group_permission`；与现有角色模板并存，做映射而不是替换。

### 6.7 全局页签（G12）

- 前端 `ShellTabs`：`{key, path, title, closable}`；`useShellTabs()`；
- 路由变化时按 `pathname` 入栈；关闭后跳相邻页签；
- 仅对 `AppShell` 内路由启用；`/login`、`/share/:token` 不启用。

---

## 7. 开发计划（分阶段任务卡）

> 执行纪律（与 `AGENTS.md` 一致）：唯一工作区 `D:/item/ai-test`、分支 `main`；**不建 worktree**；5173 只许一个 dev；后端只用 `backend/scripts/dev_backend.py`；每个任务小步提交；提交前 `cd web && npx tsc -b && npx vitest run`（后端改动加 `pytest`）；布局改动必须在真浏览器量。

### Phase 0：基线与门禁（3 人日）

**0.1 复刻对照表落地**
- 文件：`docs/2026-12-08-metersphere-full-parity-plan.md`（本文件）+ 新页 `web/src/pages/parity.tsx`（仅开发环境可见）
- 内容：MS 页面 → 我方路由 → 状态（对齐/部分/缺失/不做）→ 证据链接。
- 验收：每个 MS 页面都有状态；无“待定”。

**0.2 测试夹具与门禁**
- 文件：`web/e2e/parity/`、`backend/tests/parity/`
- 内容：登录夹具、项目夹具、计划夹具、接口夹具、UI 夹具、性能夹具。
- 验收：`npx playwright test e2e/parity` 可在本地稳定跑。

**0.3 工作空间设计评审（只出结论，不写业务）**
- 产出：D2 方案 B 的表/迁移/权限/回填清单；评审通过后进入 Phase 6。

### Phase 1：测试跟踪完整化（10 人日）

**1.1 计划详情 5 个类型 Tab**
- 文件：`web/src/pages/planDetail.tsx`（现有 Tab 在 269–297 行）、`web/src/api/plan.ts`、`backend/app/modules/testplan/services.py`、`routes.py`
- 接口：`GET /plans/{id}/cases?type=functional|api|api_scenario|ui|performance`
- 测试：`web/src/pages/planDetail.test.tsx` 增 5 个 Tab 的渲染/空态/权限；`backend/tests/testplan/test_plan_case_types.py`
- 验收：5 个 Tab 均能翻页、筛选、显示计数；无数据时是“当前筛选下没有 X”，不是 0。

**1.2 计划报告统计预览**
- 文件：`planDetail.tsx`、`web/src/pages/planReportDetail.tsx`（抽 `PlanReportSections.tsx`）、`backend/app/modules/testplan/services.py`
- 内容：概览、资源池、运行环境、总数、完成率、通过率、报告总结（可编辑）、分类型统计、测试结果/缺陷/失败/阻塞/跳过、目录锚点。
- 测试：报告数字口径单测（cancelled 只在一处定义）；e2e 打开计划→报告统计→分享/导出。
- 验收：与 MS 同屏信息量；分享链接可用；导出 HTML/PDF 至少一种。

**1.3 测试跟踪首页完整面板**
- 文件：`web/src/pages/track.tsx`、`web/src/api/track.ts`、`backend/app/modules/track/services.py`
- 新增：用例数量（P0/P1/P2）、评审率/通过率、覆盖率、责任人分布、失败 TOP10、待我评审、运行中定时任务。
- 测试：每块独立降级（失败显示“未加载，不代表 0”）；权限不足整页说明。
- 验收：一屏看到 MS 首页同等信息；无横向溢出。

**1.4 功能用例详情补齐**
- 文件：`web/src/pages/functionalCaseDetail.tsx`、`backend/app/modules/functional/`、`defect/`、`objectchange/`
- 新增 Tab：关联缺陷、依赖关系、版本历史；头部关注。
- 测试：Tab 计数、空态、权限；关联缺陷双向。
- 验收：6 个 Tab 与 MS 对齐。

**1.5 功能用例脑图工作视图**
- 文件：`web/src/pages/functionalCases.tsx`、`web/src/shared/minder/`（或复用计划脑图组件）、`backend/app/modules/functional/xmind_routes.py`
- 内容：列表/脑图切换；脑图只读 + 编辑入口；保存回步骤。
- 验收：12 条用例的模块树与脑图节点一致；大用例不卡（节点 > 500 时降级提示）。

**1.6 评审流程化**
- 文件：`web/src/pages/caseReviews.tsx`、`caseReviewDetail.tsx`、`backend/app/modules/review/`
- 内容：开始评审、批量通过/不通过、评审人结果分布、关注。
- 验收：一次评审 12 条用例可全流程走完；结果分布与列表一致。

### Phase 2：接口测试补齐（7 人日）

**2.1 接口首页**
- 文件：`web/src/pages/apiHome.tsx`、`web/src/api/api.ts`、`backend/app/modules/api_test/services.py`
- 内容：接口/用例/场景计数、最近更新、快捷入口、失败率。
- 验收：首页数字与列表总数一致。

**2.2 CASE 视图**
- 文件：`web/src/pages/api.tsx`、`backend/app/modules/api_test/`
- 内容：跨定义的接口用例扁平列表（ID、名称、所属接口、等级、结果、责任人、环境）。
- 验收：可从用例直接跳到所属接口；批量执行。

**2.3 单接口 MOCK Tab**
- 文件：`web/src/pages/api.tsx` 详情抽屉、`backend/app/modules/mock/`
- 内容：为当前接口创建/编辑 Mock 规则、复制 Mock URL、启停。
- 验收：Mock 命中可在调试面板看到。

**2.4 导入格式矩阵 + Swagger URL 定时同步**
- 文件：`backend/app/modules/api_test/importers/`（新增 `postman.py`、`har.py`、`jmeter.py`、`metersphere.py`）、`web/src/api/ImportWizard.tsx`、`backend/app/modules/schedule/`
- 内容：Postman/HAR/JMeter/MeterSphere 导入预览与提交；Swagger URL 定时任务（复用 schedule）。
- 测试：每种格式 1 个夹具 + 往返测试（导入→导出→再导入）。
- 验收：5 种格式均可预览；不支持节点逐条报出，不静默丢。

### Phase 3：UI 测试场景化（14 人日）

**3.1 UI 场景/指令双视图**
- 文件：`web/src/pages/uiCases.tsx`、`backend/app/modules/ui_test/`
- 内容：场景视图（现有）+ 指令视图（按步骤展开）；列补齐等级/标签/环境/步骤数/通过率/定时。
- 验收：同一数据两种视图计数一致。

**3.2 UI 场景编辑器**
- 文件：`web/src/pages/uiCaseDetail.tsx`、`web/src/ui/CommandParams.tsx`、`backend/app/modules/ui_test/models.py`
- 内容：左栏基础信息/场景步骤；顶部步骤总数、场景变量、性能模式、浏览器、运行环境、后端调试、保存；步骤高级设置（前置/后置/错误处理/其他）；变量提取。
- 验收：变量可在后续步骤引用；性能模式有明确提示；浏览器切换生效。

**3.3 指令面板 7 类 + 命令补齐**
- 文件：`web/src/ui/commands.ts`、`backend/app/modules/ui_test/commands.py`、`execution/ui_core.py`
- 内容：浏览器/弹窗/元素/鼠标/输入/流程控制/UI 列表导入；补齐 upload/download/switch_frame/switch_window/dialog_accept、drag/rightclick/dialog_dismiss、if/loop。
- 测试：前后端同一批命令表；每个命令至少 1 个 e2e；不支持的命令保存期 422。
- 验收：24+ 命令全部可用或有明确“不支持”理由。

**3.4 UI 测试报告**
- 文件：`web/src/pages/uiReports.tsx`（新）、`web/src/pages/reports.tsx`（过滤 UI）、`backend/app/modules/execution/report_services.py`
- 内容：列表（名称/类型/触发/状态/耗时/通过率）、详情（步骤/截图/断言/日志）。
- 验收：UI 调试与正式执行分开；截图可下载。

**3.5 元素库强化**
- 文件：`web/src/pages/uiElements.tsx`、`backend/app/modules/ui_test/`
- 内容：定位器校验、引用检查（被哪些步骤使用）、批量移动、重复检测。
- 验收：删除被引用元素时给“被 N 个步骤引用”的阻断。

### Phase 4：性能测试场景化（14 人日）

**4.1 JMX 导入**
- 文件：`backend/app/modules/performance/jmx.py`（新）、`web/src/pages/performanceCases.tsx`、`backend/app/modules/filelib/`
- 内容：上传 JMX → 解析预览（线程组、sampler、CSV、断言、时长/ramp）→ 提交。
- 测试：3 个 JMX 夹具（简单/CSV/多线程组）+ 不支持节点清单。
- 验收：预览与落库一致；不支持节点逐条显示。

**4.2 性能创建页三页签**
- 文件：`web/src/pages/performanceCases.tsx`
- 内容：场景配置（JMX/引用接口场景）、压力配置（并发/时长/ramp/思考时间）、高级配置（资源池/超时/失败策略）；资源文件 ≤ 50。
- 验收：三页签与 MS 字段对齐；保存并执行可用。

**4.3 执行映射**
- 文件：`backend/app/modules/performance/services.py`、`backend/app/modules/execution/`
- 内容：线程组→并发池、CSV→数据集、断言复用；采样落 `perf_run_sample`。
- 验收：同一 JMX 的并发曲线与 RPS 可解释；失败样本可定位。

**4.4 性能报告详情**
- 文件：`web/src/pages/performanceReport.tsx`、`backend/app/modules/performance/`
- 内容：并发、响应（avg/p95/p99）、TPS、错误分布、时间序列、资源池/环境。
- 验收：与列表汇总一致；空数据不画 0。

**4.5 性能首页与定时**
- 文件：`web/src/pages/performanceHome.tsx`（新）、`schedules.tsx`、`backend/app/modules/schedule/`
- 内容：测试/报告概览、运行中任务、日历；性能用例定时。
- 验收：定时触发一次并生成报告。

### Phase 5：报表统计（9 人日）

**5.1 报告定义模型/API**
- 文件：`backend/app/modules/analysis/models.py`、`services.py`、`routes.py`；`web/src/api/analysis.ts`
- 接口：CRUD + `/data` + `/export` + `/history`。
- 测试：口径单测（分母、cancelled、null vs 0）。

**5.2 全屏报告构建器**
- 文件：`web/src/pages/analysis.tsx`、新 `web/src/pages/ReportDrawer.tsx`、`ReportChartTable.tsx`
- 内容：图表/表格切换、水平/纵向轴系列、时间范围、保存/另存/导出、我的/全部。
- 验收：一张报告保存后刷新仍在；导出 PNG/CSV。

**5.3 历史报表**
- 文件：`web/src/pages/analysis.tsx`、`backend/app/modules/analysis/`
- 内容：历史快照列表、对比、删除；与“报告定义”分账。
- 验收：快照不随源数据变化。

**5.4 企业报表/邮件 —— 本节已作废（2026-12-15 业主裁定），按 §12 执行**
> 本节与 §12「明确不做」表里「MS 企业版报表邮件/授权强校验」那行**直接冲突**（一处列可选 P1、
> 一处列明确不做）。业主 2026-12-15 裁定：**继续不做**，连「发给自有邮箱渠道」这一变体也不立项。
> 所以本节不再是待办，也不许照它开工；要恢复得由业主重新开口。
> 取证与理由链见 `docs/2026-12-14-metersphere-parity-ledger.md` §6.5 修正④
> （含「§12 写的理由『非 OSS 完整能力』实测为假」这条 —— 裁定成立，但那句理由别引用）。
- ~~文件：`backend/app/modules/analysis/`、`notify/`~~
- ~~内容：定时生成 + 邮件发送 + 预览。~~
- ~~验收：一次定时邮件可收到 HTML。~~

### Phase 6：项目与系统治理（16–18 人日）

**6.1 工作空间层（兼容方案 B）**
- 文件：`backend/app/modules/iam/`、`migrations/versions/0051_workspace_layer.py`、`web/src/pages/settings/WorkspaceTab.tsx`
- 内容：workspace_member、project.workspace_id、默认工作空间回填、切换器、成员/项目列表。
- 验收：切换工作空间只影响治理页与项目列表；现有项目访问不回归。

**6.2 配额管理**
- 文件：`backend/app/modules/iam/`、`web/src/pages/settings/QuotaTab.tsx`
- 内容：默认配额 + 列表 + 编辑 + 软告警 + 硬拦截开关。
- 验收：超限提示可读；关闭硬拦截后不阻断。

**6.3 项目列表/项目首页/归档**
- 文件：`web/src/pages/projects.tsx`（新）、`web/src/pages/projectHome.tsx`（新）、`backend/app/modules/iam/`
- 内容：列表（名称、标识、成员、创建人、归档）、新建/编辑/归档/删除；首页卡片深链到设置 Tab。
- 验收：归档项目不可新建资产但可只读；删除二次确认 + 输入名称。

**6.4 系统设置补齐**
- 文件：`web/src/pages/settings.tsx`、`settings/SystemParamsTab.tsx`、`settings/UserGroupsTab.tsx`、`settings/SystemDashboard.tsx`、`settings/PluginsTab`
- 内容：系统仪表盘、用户组（scope/应用范围/成员）、系统参数（基本/邮件/LDAP/模块/显示/认证）、插件上传/安装/授权。
- 验收：每个页签有保存/回显/错误态；无死控件。

**6.5 项目消息设置与模板**
- 文件：`settings/NotifySubscriptionTab.tsx`、`backend/app/modules/notify/`
- 内容：五类任务通知、事件、接收人、模板；测试发送。
- 验收：一次事件能在站内信与至少一个渠道看到。

### Phase 7：工作台/个人/通知/壳（8 人日）

**7.1 工作台四页**
- 文件：`web/src/pages/workbench.tsx`、新 `workbenchFocus.tsx`、`workbenchCreation.tsx`、`workbenchUpcoming.tsx`
- 内容：仪表盘、待办、关注、我创建的；按类型计数；卡片设置保留。
- 验收：计数与对应列表一致。

**7.2 个人设置四页签**
- 文件：`web/src/pages/me.tsx`
- 内容：个人设置/API Keys/修改密码/UI 设置（selenium）；主题保留。
- 验收：改密后旧密码失效；API Key 只显示一次。

**7.3 通知中心**
- 文件：`web/src/pages/notifyInbox.tsx`、`notifyChannels.tsx`
- 内容：已读/全部已读、事件筛选、渠道测试。
- 验收：未读数与列表一致。

**7.4 全局多页签**
- 文件：`web/src/layout/shell.tsx`、新 `ShellTabs.tsx`
- 内容：列表固定页签、详情新增页签、关闭、刷新恢复。
- 验收：打开 5 个页签不丢状态；关闭当前跳相邻；不包含登录/分享页。

**7.5 帮助/API 文档入口**
- 文件：`shell.tsx`
- 内容：帮助文档、API 文档（可指向 `/api/docs` 或 OpenAPI 页面）。
- 验收：入口可达，不 404。

### Phase 8：打磨与验收（9 人日）

**8.1 密度/主题/语言**
- 验收：两档密度在 5 个核心列表一致；深色无对比度问题。

**8.2 无障碍**
- 验收：核心列表/详情键盘可达；焦点可见；表单 label 完整。

**8.3 性能**
- 验收：5000 条列表滚动不卡；报告首屏 < 2s（本地）。

**8.4 全量对照走查**
- 方法：按第 2 节 MS 页面清单逐页打开，记录“对齐/差异/不做”。
- 产出：走查报告 + 剩余 P2 列表。

**8.5 回归与发布**
- 门禁：`npx tsc -b`、`npx vitest run`、`pytest`、`npx playwright test`；契约测试全绿；无横向溢出。

---

## 8. 前端组件缺口清单（MS 组件 → 我方组件 → 动作）

| MS 组件 | 我方现状 | 动作 |
|---|---|---|
| 模块图标栏 + 顶部二级菜单 | 侧栏分组 + 面包屑 | 保留侧栏，补“模块首页”入口；不强行改壳 |
| 页面多页签 | 场景编辑器内部多标签 | 新增 `ShellTabs` |
| 列表三件套/密度/列设置 | `ListToolbar` 已具备 | 推广到全部列表 |
| 高级搜索构建器 | 已有高级搜索 | 补齐 MS 字段与保存视图 |
| 批量条 | `BulkBar` | 对齐 MS 批量编辑/移动/关联 |
| 行操作（图标/更多） | `RowActions` | 保留，危险项置底 |
| 关注星标 | 多处已有 | 统一 `FollowButton` |
| 变更记录 | `objectchange` + 详情 | 统一 `ChangeHistory` 面板 |
| 评论/附件 | `CaseComments`/`Attachments` | 推广到计划/报告 |
| 全屏报告抽屉 + 目录 | 无 | 新增 `ReportDrawer` + `AnchorMenu` |
| 图表/表格切换 + 轴配置 | 无 | 新增 `ReportChartTable`/`AxisConfig` |
| UI 指令面板 | `CommandParams` | 新增分类面板 + 搜索 + 插入 |
| JMX/线程组/CSV 组件 | 无 | 新增 `JmxPreview`/`ThreadGroupEditor`/`CsvFiles` |
| 计划分类型 Tab | 4 Tab | 新增 `PlanCaseTable` 通用表 |
| 工作空间切换器 | 无 | 新增 `WorkspaceSwitcher` |
| 配额表格/编辑 | 无 | 新增 `QuotaTable` |
| 用户组权限树 | `RolesTab`/`role-perm-tree` | 新增 `UserGroupPermission` 复用树 |
| 系统参数页签组 | 仅基本配置 | 新增 `SystemParamsTabs` |
| 个人 UI 设置 | 主题已有 | 新增 selenium 地址 |
| 历史报表选择器 | 报表存档 | 新增 `ReportHistoryPicker` |

---

## 9. 验收标准（可量化）

### 9.1 功能验收

- MS 第 2 节列出的每个页面，要么有对应页面，要么在“明确不做”清单中且有理由。
- 每个新增动作有真实 API；禁止 `alert()`/假成功。
- 每个列表：空态、加载态、错误态、无权限态齐全；空态文案说明“当前筛选/权限”而不是“没有数据”。
- 每个详情：Tab 计数准确；评论/附件/变更/关注可用。
- 每个导入：预览 → 提交 → 结果；不支持项逐条列出。
- 每个报告：数字有分母说明；cancelled/跳过/阻塞只在 `shared/runVocab` 一处定义。

### 9.2 工程门禁

- `cd web && npx tsc -b` 通过；
- `cd web && npx vitest run` 全绿（含 22 个契约测试）；
- `cd backend && pytest` 全绿（新增迁移有升级/降级测试）；
- `cd web && npx playwright test` 关键路径全绿；
- 新页面均有 `data-testid`；新权限点均注册并同步 `perm_point`；
- 中文文件 `grep -c $'\ufffd'` 为 0。

### 9.3 布局门禁（真浏览器）

- 首屏可见列（含勾选与操作）≤ 8；
- 可见列宽合计 ≤ `.ant-table-content` 的 `clientWidth`；横向溢出 = 0；
- 1680 / 1440 / 1280 三档无文字竖排；
- 页签/工具栏不换行堆叠。

---

## 10. 风险与依赖

| 风险 | 影响 | 对策 |
|---|---|---|
| 工作空间完整隔离回归面大 | 权限/数据错乱 | 先方案 B；行级隔离单独评审 |
| JMX 保真度不足 | 压测结果不可比 | 先做子集 + 保真矩阵；必要时插件化 JMeter |
| MS 实例 404 误导 | 抄错行为 | 以源码与 UI 能力为准，不以实例报错为准 |
| GPLv3 代码污染 | 许可风险 | 只读参照，不复制；接口/字段名可对齐，实现独立 |
| 多 AI 工具并行写同仓 | 覆盖改动 | 小步提交、改前重读、5173 单一主人 |
| UI e2e 资源消耗 | CI 慢/不稳 | 关键路径 e2e；其余 vitest；夹具隔离 |
| 迁移 50→51+ | 升级失败 | 每版迁移含 downgrade 测试；默认工作空间可回滚 |
| 范围蔓延 | 周期失控 | P0 先锁；P1/P2 进 backlog；AI/ADB 不纳入复刻范围 |

---

## 11. 排期建议

| 阶段 | 内容 | 人日 | 依赖 |
|---|---|---|---|
| Phase 0 | 基线与门禁 | 3 | — |
| Phase 1 | 测试跟踪完整化 | 10 | Phase 0 |
| Phase 2 | 接口补齐 | 7 | Phase 0 |
| Phase 3 | UI 场景化 | 14 | Phase 0 |
| Phase 4 | 性能场景化 | 14 | Phase 2（引用接口场景） |
| Phase 5 | 报表统计 | 9 | Phase 1（计划数据） |
| Phase 6 | 项目/系统治理 | 16–18 | Phase 0、D2 评审 |
| Phase 7 | 工作台/个人/壳 | 8 | Phase 6（工作空间切换） |
| Phase 8 | 打磨/验收 | 9 | 全部 |
| **合计** | | **90–92** | |

关键路径：Phase 0 → 1/2/3 → 4/5 → 6 → 7 → 8。

- 单人 + AI：约 18–20 周（P0 约 14–16 周）。
- 双人：约 9–10 周（P0 约 8 周）。
- 建议先做 Phase 1、2、5（用户最容易感知“像 MS”），同时并行 Phase 6 的工作空间设计评审。

---

## 12. 明确不做（本轮）

| 项 | 理由 | 何时再看 |
|---|---|---|
| 完整租户级工作空间隔离 | 回归面大，收益后置 | 多客户/多团队强隔离需求出现 |
| 内置 JMeter 运行时 | 部署/许可/资源成本高 | 客户要求 JMX 100% 保真 |
| MS 企业版报表邮件/授权强校验 | 非 OSS 完整能力 | 商业版需求确认 |
| 复制 MS 的 404 接口 | 是缺陷不是功能 | 永不 |
| 删除 ADB/AI/模型/MCP 等自有能力 | 与复刻无关 | 永不 |

---

## 12.1 接口编辑面逐签对照（2026-12-11 真浏览器实测，D499–D501 之后）

对照方式：MS `#/api/definition` 打开一条用例 → API/CASE/TEST 三签逐页签点开；我方
`#/api` 新建接口抽屉 + 接口详情「用例」签。下表只记**真实看到的**差异，不凭印象。

| 面 | MS v2.10 实测 | 我方现状 | 结论 |
|---|---|---|---|
| 请求页签 | 请求头/QUERY/REST/请求体/认证配置/其他设置 | 同（参数/请求头/REST/Body/Auth/其他设置） | 对齐 |
| 其他设置 | 连接超时/响应超时/**证书别名**/跟随重定向/**自动重定向** | 分档超时/跟随重定向/**自动重定向**（D506）/连接重试/重定向上限 | 缺「证书别名」单档：我方证书在**环境级**（env 的证书配置，mTLS/CA），请求级不单列。属口径差异，暂不做 |
| 前置操作 | 前置脚本 / 前置SQL / 等待控制器 | 请求级前置脚本（D496）+ 前置 SQL（D503）+ 前置等待（D502） | 对齐 |
| 后置操作 | 后置脚本 / 后置SQL / 提取参数 | 请求级后置脚本 + 后置 SQL（D503）+ 后置等待（D502）+ 提取器（D356） | 对齐 |
| 断言规则 | 同一签内 | 断言签（D497 起可一键生成） | 对齐 |
| 其他信息 | 备注 / 依赖关系（前置接口/后置接口点选其它接口） | 「依赖关系」页签 PRE/POST 两清单（D505） | 对齐；**口径已核实**：MS 这套边不参与执行编排，我方同样只做标注与导航 |
| 列表列 | 15 列（首列 ID = 项目内流水号 `num`） | 15 个可选（默认显 9），**有 ID 列**（UUID 前 8 位，完整值进 Tooltip，默认隐藏） | 口径差异：MS 的 ID 是人读的流水号，我方是 UUID 短写。要对齐得加发号器（新列 + 迁移 + 建接口/用例分配），不是「加一列」那么便宜 |
| 用例列表列 | ID/用例名称/用例等级/API路径/执行结果/状态/标签/版本/创建人/更新时间/创建时间/通过率/运行环境 | 用例/优先级/覆盖/可执行/**执行结果/通过率**（D509）+ 收起态 数据集/追加断言/提取器/版本/创建人/创建时间/更新时间 | **执行结果/通过率已补（D509）**；仍缺 ID（同上 `num`）、状态/标签/API 路径/运行环境四列；多了「覆盖」的可见性 |
| 场景层操作 | （接口自动化画布） | 已有 sleep/SQL/脚本/提取/断言/循环/条件（`scenario/engine/handlers.py` HANDLERS） | 场景层不缺等待与 SQL |

**这一段表格是 2026-12-11 的快照，之后已闭环的**（结论列已就地更新，别按旧快照排活）：

- **D502 请求级前置/后置等待**（`dcd9c8c`）——对上 MS 的「等待控制器」；30s 封顶、200ms
  切片让出事件循环，真浏览器实弹 800ms→923ms。
- **D503 请求级前置/后置 SQL**（`0013019`）——对上 MS 的 JDBC 处理器，复用场景层同一个
  `execute_sql` 与环境 databases；请求只存数据源 id，凭据永远只在环境里。dev MySQL 实弹。
- **D504 用例列表补创建人/创建时间/更新时间**（`23e568a`）——「库里有 ≠ 接口给了」：
  `CaseOut` 从没出过这三个字段，补齐后 join `app_user` 回填人名（账号已删说「已删除 前8位」）。
- **D505 接口依赖关系**（`8402229`）——新表 + PRE/POST 两视图。**顺手纠正本文件此前一处误记**：
  MS 这套边不参与执行编排，做成「自动先跑前置接口」才是假门，故我方只做标注与导航。
- **D506 自动重定向**（本轮）——「其他设置」里与「跟随重定向」并列的第二档补齐。语义口径钉死：
  **自动 = 跟随 + 每一跳留一条证据行**（`type=redirect`，实际形如 `302→ /r/1`，从 `resp.history` 取），
  单开它即自带跟随，两档同开按 auto 走。写成「自动重定向 = 不跟随」是假话。后端**不设互斥校验**：
  `merge_request` 不重过 normalize，覆盖层能合出「定义开跟随 + 用例开自动」，只管单条请求体的门
  拦不住——半截门比不设更糟。真网络三条腿实测：auto → 200 + 两跳痕迹行；只 follow → 200 无跳行；
  都不开 → 停在 302 无跳行。

- **D507 用例列表版本列**（本轮）——后端 D295 起就把 `version_name` 一页一次解析进 `CaseOut`，
  断的是最后一环：`CaseRow` 没这个字段、界面画不出（同 D504「库里有 ≠ 接口给了」家族）。
  口径与功能用例 D295 一致：未绑与版本已删都画「—」，不拿 `version_id` 的 UUID 冒充版本。
  真浏览器实测：绑 v1.0.0 的用例画 `v1.0.0`、未绑画「—」，13 列 `scrollWidth-clientWidth = 0`
  无横滚，「用例」名列宽 66px 与加列前**逐像素相同**（该表无 `scroll.x`，新列只从既有列摊薄，
  不会把名列挤得更窄）。验证用例已 delete + purge。

- **D508 用例列表列设置**（`4f070c1`）——13 列不再一次全画：默认只显 勾选/用例/优先级/覆盖/
  可执行/操作 6 列（守「首屏可见列 ≤ 8」），数据集/追加断言/提取器/版本/创建人/创建时间/
  更新时间 7 列默认收起，工具栏右组尾部「列设置」弹层勾显隐，持久化 `tp.listCols.api_case`。
  `tableLayout=fixed` + `scroll.x=columnsScrollX`：全显态真浏览器实测横滚由
  `.ant-table-content` 兜住、操作列 fix-right、勾选列表头固定，抽屉与整页 overflow 均 0。
  同发落地 2026-12-11 业主定版的批量入口形态：BulkBar 横条废弃，批量 ⋮ 只在表头勾选列一枚
  （`ui/batchMenu.tsx` + `ui/useRowSelect.tsx` 新底座，槽位恒占 24px 防勾首行时列抖动）。
  **默认形状已被 D509 改成 8 根**，本条其余结论（面板 13 项、全显 15 根、横滚兜法）不变。

- **D509 用例列表执行结果 / 通过率两列**（本轮）——对齐 MS 用例列表的 `execResult` / `passRate`。
  口径是**两句话**，不许合成一句：执行结果 = **最近一次** run 的状态，通过率 = **历史全量**
  （分母与 MS `findPassRateByIds` 同款：该用例全部 run_record）。把最新一次结果画进通过率
  （跑绿就 100%）就丢掉「这条用例历史上挂过几次」这句真话。「没跑过」两格画「—」、
  「跑过但一次没过」通过率画 `0%`——后端 `last_run_status=null` 与 `pass_rate=0` 本来可分，
  前端也就不许合并成同一个符号。分子 `pass_passed` 后端 SQL 直接送，前端不许用
  `rate × total` 反推（浮点乘回去会抖，而那个数早就算好了）。结果徽标可点开最近一份报告
  `#/reports/{last_run_id}`（MS 同行为）；后端没给 id 就只画状态不画链接——指向空报告的链接是假门。
  词表外的状态渲染原文（同 `runVocab` 的「宁可生码，不可撒谎」）。
  **真浏览器点出来的两个真 bug**（jsdom 全绿看不到的那类）：点「运行」toast 说「断言未通过」，
  两格还指着「—」——网络日志证实 `POST /run` 200 之后没有 `GET /api-cases`。这两格是后端算的，
  `runOne` 不重拉就永远不改口，而批量执行一直是 `await load()`：同一件事两条路两种口径。
  顺查后端发现 `api_debug` 的 `case_id` 分支照样 `save_run(trigger=debug)` 写用例的 run，
  所以行「调试」同病同修；编辑弹窗里的 `debugDraft` 跑的是没保存的草稿（不带 case_id），
  那条 run 挂在接口名下、不改任何一行的这两格，故不在重拉之列。
  实测：默认视图 ths = 勾选/用例/优先级/覆盖/可执行/执行结果/通过率/操作共 8 根（顶在规范上限），
  列宽合计 974 = 容器 974、横向溢出 0、名列 282px 单行；全显 15 根 th、`.ant-table-content`
  横滚 654px、名列守 220px 下限、操作列 fix-right；行内运行/调试各自把演示用例的 1/2→1/3→1/4
  实时改口，链接落进真实报告详情。
  **顺手定性一处 flake**（不是实现漏洞）：`run_record.created_at` 是 MySQL `DATETIME`（无 fsp，
  按秒四舍五入）、id 是 uuid4（无时序），所以同一秒内的两次执行在我方存储里**分不出先后**；
  MS 的 `api_definition_exec_result.create_time` 是 `bigint(13)` 毫秒戳，能分到毫秒。并列时取
  id 大者只为「同一份数据每次画同一个结果」，它**不代表**那条更晚——实现注释里原先写的
  「结果必须可复现」是机制假话，已改成上面这段真话。测「取最新」的测试跨一秒再跑第二次执行，
  而不是赌存储顺序或把断言放宽成 ∈{passed,failed} 和稀泥。

**待业主裁定的下一步**（按价值/风险排序）：
1. 接口/用例列表补「编号」列——MS 的 ID 是项目内流水号 `num`，我方无发号器，加它要新列 +
   迁移 + 建接口/用例分配，比「加一列」贵；现成的 UUID 短写列已在，只是口径不同；
2. 依赖关系图可视化（D505 已有数据与四支服务，缺的只是画）；
3. 请求级证书别名——与「证书在环境级」的口径冲突，倾向不做，除非要求请求级覆盖。


---

## 附录 A：本次实测页面清单（用于逐页对照验收）

- 工作台：`/workstation/dashboard`、`/workstation/upcoming`、`/workstation/focus`、`/workstation/creation`
- 测试跟踪：`/track/home`、`/track/case/all`、`/track/case/create`、`/track/case/edit/:id`、`/track/review/all`、`/track/review/view/:id`、`/track/plan/all`、`/track/plan/view/:id`、`/track/issue`、`/track/testPlan/reportList`
- 接口：`/api/home`、`/api/definition`、`/api/automation`、`/api/automation/report`
- UI：`/ui/element`、`/ui/automation`、`/ui/report`
- 性能：`/performance/home`、`/performance/test/all`、`/performance/test/create`、`/performance/report/all`
- 报表：`/report/project-statistics`
- 项目：`/project/home`、`/project/member`、`/project/env`、`/project/file/manage`、`/project/template`、`/project/messagesettings`、`/project/log`、`/project/version`、`/project/app`、`/project/code/segment`
- 系统：`/setting/dashboard`、`/setting/user`、`/setting/usergroup`、`/setting/testresourcepool`、`/setting/systemparametersetting`、`/setting/workspace/quota`、`/setting/license`、`/setting/operatingLog/system`、`/setting/plugin`
- 个人：`/setting/user` 个人设置 Tab（个人设置/API Keys/修改密码/UI 设置）

## 附录 B：术语映射

| MS | 本项目 | 说明 |
|---|---|---|
| 工作空间 | 组织（兼容期） | D2 方案 B |
| 测试计划 | 测试计划 | 同一实体 |
| 功能用例 | 功能用例 | 同一实体 |
| 接口定义 / 接口用例 | 接口定义 / 接口用例 | 同一实体 |
| 场景（接口自动化） | 场景 | 画布形态 |
| UI 场景 | UI 用例（steps） | D4 复用 |
| 性能测试 | 性能用例 | D5 扩展 |
| 报告 | 报告中心 / 计划报告 | 两条入口 |
| 项目报表 | 分析 | 扩展为报告构建器 |

## 附录 C：执行时的文件落点（首批）

- 路由/壳：`web/src/app.tsx`、`web/src/layout/shell.tsx`、`web/src/layout/navMenu.tsx`
- 列表通用：`web/src/ui/ListPanel.tsx`、`web/src/shared/listToolbar/ListToolbar.tsx`、`web/src/ui/BulkBar.tsx`、`web/src/ui/RowActions.tsx`
- 计划：`web/src/pages/planDetail.tsx`、`web/src/pages/planReportDetail.tsx`、`backend/app/modules/testplan/`
- 接口：`web/src/pages/api.tsx`、`web/src/api/`、`backend/app/modules/api_test/`
- UI：`web/src/pages/uiCases.tsx`、`web/src/pages/uiCaseDetail.tsx`、`web/src/ui/commands.ts`、`backend/app/modules/ui_test/`
- 性能：`web/src/pages/performanceCases.tsx`、`backend/app/modules/performance/`
- 报表：`web/src/pages/analysis.tsx`、`backend/app/modules/analysis/`
- 治理：`web/src/pages/settings.tsx`、`web/src/settings/`、`backend/app/modules/iam/`
- 迁移：`backend/migrations/versions/0051_workspace_layer.py` 起
