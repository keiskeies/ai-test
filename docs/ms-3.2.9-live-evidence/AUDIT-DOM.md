# MeterSphere 3.2.9 在线站点 DOM 实采审计（本轮新采，不引用旧台账）

> 采样时间 2026-12-22（Asia/Shanghai），目标 `http://192.168.1.5:18000`，账号 admin，视口 1440×900，Playwright headless，storageState 复用已登录会话。
> 采集脚本与原始 JSON 在 `web/.tmp/audit-ms-*`（临时，不入库）；截图在 `docs/ms-3.2.9-live-evidence/screenshots/`。
> 本文件的所有数字/文案/列名均来自本轮 DOM 实采；TestPilot 侧对照为 `web/src/**` 源码直读。未引用任何旧台账结论。

## 0. 证据文件与口径

| 证据 | 路径 | 内容 |
|---|---|---|
| 35 路由直达采集 | `web/.tmp/audit-ms-live-dom-routes.json` | module/tab/hash/subTabs/tableHeaders/buttons/placeholders/pagination/tabItems/cardHeads/rowCount |
| 报告页 + 设置子页 | `web/.tmp/audit-ms-live-dom-extra.json` | 16 个 key（含 2 个报告页、13 个设置子页） |
| 二次补采 | `web/.tmp/audit-ms-live-dom-extra2.json` | 系统操作日志、空间配额、项目首页 |
| 顶部二级页签 | `web/.tmp/audit-ms-top-tabs.json` | 8 个一级模块的横向下划线页签 |
| 采集脚本 | `web/.tmp/audit-ms-dom-routes.mjs`、`audit-ms-dom-extra.mjs`、`audit-ms-dom-top-tabs.mjs`、`audit-ms-dom-style.mjs`、`audit-ms-dom-api-report-login.mjs` 等 | 可复跑 |
| 截图（9 张） | `docs/ms-3.2.9-live-evidence/screenshots/` | api-definition / api_home / track_home / workstation_dashboard / ui_automation / performance_home / report_project-statistics / project_home / setting_dashboard |

口径：`tableHeaders` 为 `.el-table__header th` 的 innerText 列表（含首列“全选…”与末列“操作”）；`rowCount` 为 `.el-table__body tr` 数（可能含展开行/占位行，仅作量级参考）；`pagination` 为 `.el-pagination` innerText（原 innerText 多段空白被压成空格，例如“共 231 条 123424 前往页”，可读版为“共 231 条 / 10 条每页 / 前往 1 页”）；`buttons` 含壳层的 Administrator / 默认工作空间，解读时剔除。

## 1. 壳层（1440×900 实测）

| 部位 | 实采 |
|---|---|
| 左侧竖栏 | `.ms-left-aside` 宽 **44px**（截图 1280×800 上呈现约 56px）；8 个一级菜单 `ul.ms-menu-vertical:not(.ms-menu-title) > li.el-menu-item`，文字：**工作台、测试跟踪、接口测试、UI 测试、性能测试、报表统计、项目设置、系统设置** |
| 主色 | `.el-button--primary` computed `backgroundColor = rgb(120, 56, 135)` → **#783887**（`getPropertyValue('--primary_color')` 在 documentElement/body 上本轮读到空串，故以计算样式为准，见 §4） |
| 登录页 | placeholder **`ID or email`** / **`Password`**，按钮 **`Sign In`** |
| 顶栏左 | `项目: KBook` 下拉（内“根据名称搜索”输入框；KBook / 默认项目；创建项目；显示全部） |
| 顶栏右 | 帮助 `?`、铃铛、`默认工作空间 ▾`、语言、`Administrator ▾`；**无面包屑** |
| 二级导航形态 | 每个一级模块下顶部**横向下划线平铺** `<li>` 页签（当前项 `.is-active`），不是可关闭的多页签 |

### 1.1 顶部二级页签（逐模块）

| 一级模块 | 页签（`{active}` 为实采当前项） | 条数 |
|---|---|---|
| 工作台 | 我的仪表盘{active} / 我的待办 / 我的关注 / 我创建的 | 4 |
| 测试跟踪 | 首页{active} / 功能用例 / 用例评审 / 测试计划 / 缺陷管理 / 报告 | 6 |
| 接口测试 | 首页{active} / 接口定义 / 接口自动化 / 测试报告 | 4 |
| UI 测试 | 元素库{active} / UI 自动化 / 测试报告 | 3 |
| 性能测试 | 首页{active} / 测试 / 报告 | 3 |
| 报表统计 | 项目报表{active} | 1 |
| 项目设置 | 项目信息{active} / 项目成员 / 项目环境 / 文件管理 + `更多选项` 折叠（模版管理、消息设置、操作日志、版本管理、应用管理、自定义代码片段；实采带 hidden 且 display:none） | 4 可见 + 6 折叠 |
| 系统设置 | 无顶部 header-menu；走 `.ms-aside-container` 左侧菜单两组：**系统**（用户、工作空间、用户组与权限、测试资源池、系统参数设置、配额管理、授权管理、操作日志、插件管理）与 **工作空间**（成员、服务集成、配额管理、项目管理、环境管理、操作日志） | 9 + 6 |

## 2. 逐页 DOM 实采

### 2.1 工作台（4 页）

| 页 | URL | 表格 TH（列） | 按钮 | 搜索 placeholder | 分页 / 行 |
|---|---|---|---|---|---|
| 我的仪表盘 | `#/workstation/dashboard` | 无表 | 列表、仪表盘 | — | 我的待办 8 项计数；我的关注全 0；“我创建的用例”“我创建的缺陷” |
| 我的待办 | `#/workstation/upcoming` | 11：ID / 名称 / 评审结果 / 标签 / 版本 / 所属模块 / 更新时间 / 创建人 / 创建时间 / 用例描述 / 执行结果 | 列表、仪表盘 | 请输入关键字进行过滤、请选择 | 共 12 条；rowCount 10；页签 8 项：功能用例 / 测试计划 / 用例评审 / 缺陷管理 / 接口定义 / 接口用例 / 接口自动化 / 性能测试；另有 全部项目 / KBook / 默认项目 下拉 |
| 我的关注 | `#/workstation/focus` | 同上 11 列 | 同上 | 同上 | 共 0 条，暂无数据 |
| 我创建的 | `#/workstation/creation` | 同上 11 列 | 同上 | 同上 | 共 12 条 |

### 2.2 测试跟踪（6 页）

| 页 | URL | TH 数 + 列 | 按钮 | 搜索 placeholder | 分页 / 行 |
|---|---|---|---|---|---|
| 首页 | `#/track/home` | 无静态表（实时任务表 6 列：序号 / 名称 / 任务类型 / 运行规则 / 任务状态 / 下次执行时间 / 创建人，1 条） | 待我评审 / 我创建的评审 | — | 4 张卡：用例数量统计、关联用例数量统计、测试计划遗留缺陷统计、用例责任人分布；正文：评审率 100.0%、评审通过率 75.0%、覆盖率 0.0%、遗留率 100.0%；“过去7天测试计划失败用例TOP 10”（排名 / 用例名称 / 用例类型 / 所属测试计划 / 失败次数，暂无数据）；“用例评审”（序号 / 名称 / 状态 / 创建人 / 评审人 / 结果分布）；“运行中的定时任务” |
| 功能用例 | `#/track/case/all` | 15：ID / 用例名称 / 评审结果 / 标签 / 所属模块 / 更新时间 / 创建人 / 创建时间 / 用例描述 / 执行结果 / 责任人 / 用例等级 / 用例状态 / 操作（+全选列） | 创建用例、导入、查看、复制、删除 | 搜索模块、通过ID或名称搜索、请选择 | 共 12 条；左树：公共用例库(0) / 全部用例(12) / 未规划用例(0) / 01-认证登录(6) / 02-图书与评论(2) / 03-首页与内容(2) / 04-Mock挡板(1) / 05-前端页面(1) / 回收站 |
| 用例评审 | `#/track/review/all` | 13：评审名称 / 评审人 / 所属项目 / 所属模块 / 创建人 / 状态 / 创建时间 / 截止时间 / 标签 / 用例数 / 通过率 / 操作（+全选列） | 创建用例评审；高级搜索 | 搜索模块、根据名称搜索、请选择 | 共 1 条；左树 全部评审(1) / 未规划模块(1) |
| 测试计划 | `#/track/plan/all` | 22：名称 / 状态 / 测试阶段 / 测试进度 / 所属项目 / 所属模块 / 计划开始 / 计划结束 / 实际开始 / 实际结束 / 标签 / 定时任务 / 通过率 / 创建人 / 功能用例数 / 接口用例数 / 场景用例数 / UI 场景用例数 / 性能用例数 / 责任人 / 操作（+选择列） | 创建测试计划、已结束；高级搜索 | 搜索模块、根据名称搜索、请选择 | 共 1 条 |
| 缺陷管理 | `#/track/issue/all` | 14：缺陷ID / 缺陷标题 / 缺陷平台 / 创建人 / 缺陷来源 / 缺陷描述 / 用例数 / 创建时间 / 更新时间 / 严重程度 / 处理人 / 状态 / 操作（+全选列） | 创建缺陷、导入、导出、预览；高级搜索 | 通过ID或名称搜索、请选择 | 共 9 条 |
| 报告 | `#/track/testPlan/reportList`（旧 hash `#/track/report/all` 为空壳） | 10：名称 / 测试计划名称 / 创建人 / 创建时间 / 触发方式 / 状态 / 运行耗时(s) / 通过率 / 操作（+全选列） | 高级搜索 | 根据名称搜索、请选择 | 共 3 条 |

### 2.3 接口测试（4 页）

| 页 | URL | TH 数 + 列 | 按钮 | 搜索 placeholder | 分页 / 行 |
|---|---|---|---|---|---|
| 首页 | `#/api/home` | 4 张计数卡；表：过去7天有更新的接口（ID / 名称 / 状态 / 路径 / 更新时间 / 关联CASE / 关联场景，暂无数据）；运行中的定时任务（ID / 名称 / 任务类型 / 运行规则 / 任务状态 / 下次执行时间 / 创建人） | — | 默认最新版本、请选择 | 接口数量 231（HTTP 231，本周 +0）、接口覆盖率 4.8%、接口完成率 0.0%、接口用例 12（本周执行 0 / 历史 39）、用例执行率 100%、用例通过率 16.7%、场景 1（本周 2 / 历史 16）、场景覆盖率 1.7%、场景执行率 100%、执行通过率 0.0%、场景定时任务 1 |
| 接口定义 | `#/api/definition` | 16：ID / 接口名称 / 请求类型 / 责任人 / 路径 / 标签 / 版本 / 更新时间 / 用例数 / 用例执行结果 / 用例通过率 / 接口状态 / 创建时间 / 描述 / 操作（+全选列） | API / CASE / 文档 三视图；快捷调试、创建接口、关闭所有标签；更多操作 | 请选择、搜索模块、运行环境、根据 ID/名称/标签/路径 搜索 | 共 231 条；左树：回收站 0、全部接口 231、未规划接口 0、认证 8 / 书评 7 / 账户管理 2 / 图书 13 等；回收站 5 |
| 接口自动化 | `#/api/automation` | 17：ID / 场景名称 / 用例等级 / 状态 / 标签 / 版本 / 创建人 / 责任人 / 运行环境 / 更新时间 / 步骤数 / 执行结果 / 通过率 / 创建时间 / 定时任务 / 操作（+全选列） | 场景列表 / 创建场景 / 关闭所有标签；更多操作 | 搜索模块、根据 ID/名称/标签 搜索、请选择 | 共 1 条；左树 全部场景 1 |
| 测试报告 | `#/api/automation/report`（`#/api/report/all` 空壳） | 9：名称 / 报告类型 / 创建人 / 创建时间 / 结束时间 / 触发方式 / 状态 / 操作（+全选列） | 场景 / 用例 两个切换段；高级搜索 | （占位 input 为空） | 共 17 条；样例 `KBook-接口冒烟-2026-12-22 02:30:00`、独立/场景/Administrator/2026-12-22 02:30:00/定时任务/Error |

### 2.4 UI 测试（3 页）

| 页 | URL | TH 数 + 列 | 按钮 | 搜索 placeholder | 分页 / 行 |
|---|---|---|---|---|---|
| 元素库 | `#/ui/element` | 12：ID / 元素名称 / 定位类型 / 元素定位 / 描述 / 所属模块 / 创建人 / 创建时间 / 更新人 / 更新时间 / 操作（+全选列） | 更多操作、创建元素 | 搜索模块、根据名称搜索、请选择 | 共 22 条；左树 全部元素 22 / 未规划元素 22 |
| UI 自动化 | `#/ui/automation` | 16：ID / 场景名称 / 用例等级 / 状态 / 标签 / 创建人 / 责任人 / 运行环境 / 最后更新时间 / 步骤数 / 执行结果 / 通过率 / 创建时间 / 定时任务 / 操作（+全选列） | 自动化列表 / 创建场景 / 创建指令 / 关闭所有标签；更多操作；场景、指令 | 搜索模块、根据 ID/名称/标签 搜索、请选择 | 共 5 条；左树 全部场景 5 / 未规划场景 5 |
| 测试报告 | `#/ui/report`（`#/ui/report/all` 空壳） | 9：名称 / 报告类型 / 创建人 / 创建时间 / 结束时间 / 触发方式 / 状态 / 操作（+全选列） | 高级搜索 | 根据名称搜索、请选择 | 共 5 条 |

### 2.5 性能测试（3 页）

| 页 | URL | TH 数 + 列 | 按钮 | 搜索 placeholder | 分页 / 行 |
|---|---|---|---|---|---|
| 首页 | `#/performance/home` | 4 卡：测试 / 报告 / 测试日历 / 运行中的任务；测试表 名称 / 创建时间 / 更新时间 / 状态；报告表 名称 / 创建时间 / 触发方式 / 状态；日历（月份 / 星期）；运行中任务 测试名称 / 运行规则 / 任务状态 / 下次执行时间 / 创建人 / 更新时间 | — | — | 报告表暂无数据 |
| 测试 | `#/performance/test/all` | 9：ID / 名称 / 创建人 / 创建时间 / 更新时间 / 报告 / 状态 / 操作（+全选列） | 创建测试 | 根据名称搜索、请选择 | 共 3 条 |
| 报告 | `#/performance/report/all` | 12：名称 / 创建人 / 并发数 / 响应(s) / TPS / 开始时间 / 结束时间 / 执行时长 / 触发方式 / 状态 / 操作（+全选列） | 高级搜索 | 根据名称搜索、请选择 | 共 0 条 |

### 2.6 报表统计（1 页）

| 页 | URL | 内容 | 其它 |
|---|---|---|---|
| 项目报表 | `#/report/project-statistics` | 正文“报表”+下拉（测试用例统计情况 / 测试用例活动情况）+ 两张卡：**测试用例统计**、**测试用例趋势**；无表 | placeholder 请选择 |

### 2.7 项目设置（4 可见页）

| 页 | URL | TH 数 + 列 | 按钮 | 搜索 placeholder | 分页 / 行 |
|---|---|---|---|---|---|
| 项目信息 | `#/project/home` | 无表 | — | — | 正文：项目描述 kbook…；管理员 Administrator；创建人 Administrator；项目成员 1；创建时间 2026-12-02 16:53:57；右侧入口：项目成员 / 用户组与权限 / 项目环境 / 文件管理 / 自定义代码片段 / 操作日志 / 应用管理 |
| 项目成员 | `#/project/member` | 6：ID / 姓名 / 邮箱 / 电话 / 用户组 / 操作 | 添加成员 | 请选择 | 共 1 条 |
| 项目环境 | `#/project/env` | 4：项目 / 环境名称 / 环境域名 / 操作 | 创建环境、导入、导出 | 根据名称搜索、请选择 | 共 3 条 |
| 文件管理 | `#/project/file/manage` | 10：文件名 / 文件类型 / 文件路径 / 描述 / 标签 / 创建人 / 更新人 / 创建时间 / 更新时间 / 操作 | 添加文件 | 搜索模块、根据名称搜索、请选择 | 共 5 条；左树 我的文件 5 / 所有文件 5 / 默认模块 5 |

### 2.8 系统设置（左侧菜单 15 项，实采 15 页）

| 菜单 | URL | TH / 内容 | 按钮 | 搜索 placeholder | 分页 / 行 |
|---|---|---|---|---|---|
| 仪表盘 | `#/setting/dashboard` | 卡“系统数据”：系统用户 1 人 / 工作空间 1 个 / 项目 2 个 | — | — | — |
| 用户 | `#/setting/user` | 9：ID / 名称 / 用户组 / 邮箱 / 状态 / 创建时间 / 用户来源 / 操作（+全选列） | 创建用户、导入用户 | 通过ID或名称搜索、请选择 | 共 1 条 |
| 工作空间 | `#/setting/systemworkspace` | 4：名称 / 描述 / 成员 / 操作 | 创建工作空间 | 根据名称搜索、请选择 | 共 1 条 |
| 用户组与权限 | `#/setting/usergroup` | 9：名称 / 所属类型 / 成员 / 应用范围 / 创建时间 / 更新时间 / 操作人 / 描述 / 操作 | 创建用户组 | 根据名称搜索、请选择 | 共 7 条 |
| 测试资源池 | `#/setting/testresourcepool` | 7：名称 / 描述 / 类型 / 启用/禁用 / 创建时间 / 更新时间 / 操作 | 创建资源池 | 根据名称搜索、请选择 | 共 1 条 |
| 系统参数设置 | `#/setting/systemparametersetting` | 6 个 tab：基本配置 / 邮件设置 / LDAP设置 / 模块管理 / 显示设置 / 认证设置；字段：当前站点URL / Prometheus地址 / selenium-grid 地址 / 帮助文档 | 编辑 | 例如：http://localhost:8081、例如:http://ms-prometheus:9090、例如:http://localhost:4444、https://metersphere.io/docs/index.html | 无表 |
| 项目配额 | `#/setting/project/quota` | 12：项目 / 接口测试数量 / 性能测试数量 / 同一时段最大并发数 / 压测时长(秒) / 可用测试资源池 / 启用模块 / 使用默认配额 / 总vum数量 / 消耗vum数量 / 成员数 / 操作；卡“配额列表” | 编辑 | 根据名称搜索、请选择 | 共 2 条 |
| 空间配额 | `#/setting/workspace/quota` | 13：工作空间 / 接口测试数量 / 性能测试数量 / 同一时段最大并发数 / 压测时长(秒) / 可用测试资源池 / 启用模块 / 使用默认配额 / 总vum数量 / 消耗vum数量 / 成员数 / 项目数 / 操作；正文“工作空间默认配额”含 无限制 项 | 编辑 | 根据名称搜索、请选择 | 共 1 条 |
| 授权管理 | `#/setting/license` | 无表：序列号 20cc7142-… / 客户名称 AAA / 授权时间 2199-12-31 / 产品名称 MeterSphere / 产品版本 3.0 / 授权版本 3.0 / 授权数量 2147483647 / 授权状态 有效 / 授权验证 | — | — | — |
| 操作日志（系统） | `#/setting/operatingLog/system` | 8：操作时间 / 操作人 / 工作空间 / 项目 / 操作类型 / 操作对象 / 标题 / 日志详情 | 查询、重置 | 开始、结束、请输入用户 ID, 用户名, 或者 用户邮箱、请选择、操作对象 | 共 34 条 |
| 操作日志（工作空间） | `#/setting/operatingLog/workspace` | 7：操作时间 / 操作人 / 项目 / 操作类型 / 操作对象 / 标题 / 日志详情 | 查询、重置 | 同上（无“工作空间”列） | 共 12 条；行样例：2026-12-22 19:47:14 Administrator KBook 请求记录 接口定义 /api/definition/env/create 查看详情 |
| 插件管理 | `#/setting/plugin` | 7：名称 / jar包 / 插件ID / 创建人 / 更新时间 / 授权版本 / 操作 | 点击上传 | 通过ID或名称搜索 | 暂无数据 |
| 成员 | `#/setting/member` | 6：ID / 姓名 / 邮箱 / 电话 / 用户组 / 操作 | 添加成员 | 根据名称搜索、请选择 | 共 1 条 |
| 服务集成 | `#/setting/serviceintegration` | 无表；tab“项目管理平台”；正文 Basic Auth 账号信息 / API 账号 / API 口令 | 测试连接、编辑、取消集成 | 请输入账号、请输入密码 | — |
| 项目管理 | `#/setting/project/:type` | 7：名称 / 描述 / 成员 / 创建人 / 创建时间 / 更新时间 / 操作 | 创建项目、高级搜索 | 根据名称搜索、请选择 | 共 2 条 |
| 环境管理 | `#/setting/wsenvlist` | 4：环境名称 / 项目 / 环境域名 / 操作；tab：环境列表 / 环境组 | 创建环境、导入、导出 | 根据环境的名称搜索、请选择 | 共 4 条 |

## 3. Top 15 差异（对照 TestPilot 本轮源码）

| # | 级别 | 差异（MS 实采 → TestPilot 现状） | TestPilot 落点 |
|---|---|---|---|
| 1 | P0 | **主题与壳层**：MS 主色 #783887（紫）、左侧 44px 窄竖栏 8 个一级、顶部横向下划线二级页签、无面包屑。TP `theme.ts` primary 为绿色系（primary 500 #2BA47D，action.primaryBg #1D7257），siderW 208 宽文字菜单，ShellTabs = 固定页签 + 可关闭历史标签 + 项目选择器。 | `web/src/theme.ts`、`web/src/layout/shell.tsx`、`web/src/layout/ShellTabs.tsx` |
| 2 | P0 | **缺一级模块“报表统计”**：MS 左侧 8 项含报表统计 → `#/report/project-statistics`「项目报表」，两卡 测试用例统计 / 测试用例趋势 + 下拉（测试用例统计情况 / 测试用例活动情况）。TP `navMenu.tsx` 9 组无“报表统计”一级，仅 `/analysis` 内 Segmented 分析看板 / 项目统计 / 企业报表。 | `web/src/layout/navMenu.tsx`、`web/src/pages/analysis.tsx` |
| 3 | P0 | **接口定义三视图 + 列集**：MS 有 API / CASE / 文档 三 tab、快捷调试 / 关闭所有标签、更多操作、高级搜索（条件组）；16 列含 接口名称 / 请求类型 / 责任人 / 路径 / 标签 / 版本 / 用例数 / 用例执行结果 / 用例通过率 / 接口状态 / 创建时间 / 描述。TP `api.tsx` 为 接口 / 方法 / 模块 / 状态 / 负责人 / 标签 / 描述 / 用例数 / 用例结果 / 取消 / 用例通过率 / 创建时间 / 更新时间 / 最近结果 / 操作；无三视图（只有 文档 抽屉），标题“接口管理”，搜索 placeholder“搜索接口名/路径/标签/说明 / 标签（精确） / 版本”。 | `web/src/pages/api.tsx` |
| 4 | P0 | **测试跟踪首页**：MS 4 张卡 用例数量统计 / 关联用例数量统计 / 测试计划遗留缺陷统计 / 用例责任人分布，指标 评审率 100.0% / 评审通过率 75.0% / 覆盖率 0.0% / 遗留率 100.0%，下方“过去7天测试计划失败用例TOP 10”（排名 / 用例名称 / 用例类型 / 所属测试计划 / 失败次数）、“用例评审”（含 结果分布）、“运行中的定时任务”6 列。TP `track.tsx` 卡为 缺陷概览 / 用例关联概览 / 计划里失败态的用例 / 用例数量按等级 / 自动化覆盖率 / 用例责任人分布 / 用例评审率 / 待我评审 / 评审列表 / 用例维护趋势 / 计划通过率 / 失败执行次数 TOP / 启用中的定时任务；名称与结构不同。 | `web/src/pages/track.tsx` |
| 5 | P1 | **系统设置（左侧菜单 15 项 / 2 组）**：MS 系统组 9 项（用户、工作空间、用户组与权限、测试资源池、系统参数设置、配额管理、授权管理、操作日志、插件管理）+ 工作空间组 6 项（成员、服务集成、配额管理、项目管理、环境管理、操作日志）；仪表盘卡“系统数据 用户 1 / 工作空间 1 / 项目 2”。TP 系统设置菜单分组/命名不同（组织 / 工作空间 / 用户组 / 用户管理 / 平台治理 → 系统仪表盘、审计日志、授权管理、项目配额…），`systemDashboard.tsx` PageHead “系统仪表盘”；同名的“用户组”“资源池”在 TP 是 /user-groups、/resource-pools 独立页（MS 叫 用户组与权限、测试资源池，且在左侧 9 项内直出）。 | `web/src/layout/navMenu.tsx`、`web/src/pages/systemDashboard.tsx` |
| 6 | P1 | **工作台四页签文案**：MS 四个二级页签为 我的仪表盘 / 我的待办 / 我的关注 / 我创建的（各页同顶部 4 tab）。TP 已有 WorkbenchTabs 四链接（已对齐，D705），但 `workbench.tsx` 的 Card 设置仍有 “我的关注与创建” 一块（D238 旧名），且待办内桶用 9 个 tab（待我执行 / 待我评审 / 用例 / 计划 / 缺陷 / 接口 / 接口用例 / 场景 / 压测），MS 待办 8 桶为 功能用例 / 测试计划 / 用例评审 / 缺陷管理 / 接口定义 / 接口用例 / 接口自动化 / 性能测试；MS 待办页还有 列表 / 仪表盘 切换与 全部项目 / KBook / 默认项目 下拉（TP 未见同名控件）。 | `web/src/pages/workbench.tsx`、`workbenchTodo.tsx`、`ui/WorkbenchTabs.tsx` |
| 7 | P1 | **功能用例列集**：MS 15 列含 用例名称 / 评审结果 / 标签 / 所属模块 / 更新时间 / 创建人 / 创建时间 / 用例描述 / 执行结果 / 责任人 / 用例等级 / 用例状态。TP `functionalCases.tsx` 为 ID / 名称 / 评审结果 / 标签 / 优先级 / 用例状态 / 用例类型 / 执行方式 / 版本 / 模块 / 执行结果 / 责任人 / 自定义字段 / 更新人 / 更新时间 / 操作：缺 创建人 / 创建时间 / 用例描述 / 用例等级，多 优先级 / 用例类型 / 执行方式 / 版本 / 自定义字段。 | `web/src/pages/functionalCases.tsx` |
| 8 | P1 | **缺陷管理列集**：MS 14 列 缺陷ID / 缺陷标题 / 缺陷平台 / 创建人 / 缺陷来源 / 缺陷描述 / 用例数 / 创建时间 / 更新时间 / 严重程度 / 处理人 / 状态。TP `defects.tsx` 为 ID / 标题 / 状态 / 优先级 / 严重程度 / 缺陷来源 / 描述 / 创建人 / 平台 / 平台状态 / 标签 / 自定义字段 / 处理人 / 用例数 / 评论 / 关注 / 删除人 / 删除时间 / 更新人 / 更新时间 / 操作：缺 缺陷ID/缺陷描述 列名，多 优先级 / 平台状态 / 评论 / 关注 / 删除人 等。 | `web/src/pages/defects.tsx` |
| 9 | P1 | **测试计划列集**：MS 22 列含 所属项目 / 所属模块 / 定时任务 / 功能用例数 / 接口用例数 / 场景用例数 / UI 场景用例数 / 性能用例数。TP `plans.tsx` 为 名称 / 描述 / 标签 / 状态 / 进度 / 通过率 / 用例数 / 测试阶段 / 责任人 / 计划开始 / 计划结束 / 实际开始 / 实际结束 / 归档 / 创建时间 / 更新时间 / 创建人 / 定时 / 手动状态 / 操作：无名下列出的 5 类用例数、所属项目、所属模块。 | `web/src/pages/plans.tsx` |
| 10 | P1 | **UI 元素库列集**：MS 12 列 ID / 元素名称 / 定位类型 / 元素定位 / 描述 / 所属模块 / 创建人 / 创建时间 / 更新人 / 更新时间 / 操作。TP `uiElements.tsx` 为 名称 / 删除人 / 删除时间 / 定位方式 / 表达式 / 关联用例数 / 更新时间 / 操作：缺 ID / 定位类型 / 所属模块 / 创建人 / 创建时间 / 更新人 / 描述。 | `web/src/pages/uiElements.tsx` |
| 11 | P1 | **UI 场景列集**：MS 16 列 ID / 场景名称 / 用例等级 / 状态 / 标签 / 创建人 / 责任人 / 运行环境 / 最后更新时间 / 步骤数 / 执行结果 / 通过率 / 创建时间 / 定时任务 / 操作。TP `uiScenarios.tsx` 为 名称 / 优先级 / 步骤数 / 更新时间 / 已启用 / 标签 / 负责人 / 最近结果 / 删除人 / 删除时间 / 操作：命名/形状不同（无 ID / 状态 / 运行环境 / 通过率 / 定时任务 列），且 MS 页面有 创建场景 + 创建指令 两按钮与 场景/指令 切换。 | `web/src/pages/uiScenarios.tsx` |
| 12 | P1 | **性能测试 用例/报告列集**：MS 测试列 9：ID / 名称 / 创建人 / 创建时间 / 更新时间 / 报告 / 状态 / 操作；报告 12：名称 / 创建人 / 并发数 / 响应(s) / TPS / 开始时间 / 结束时间 / 执行时长 / 触发方式 / 状态 / 操作。TP `performanceCases.tsx` 列 名称 / 状态 / 并发 / 持续时间 / 创建人 / 报告数 / 版本 / 最近结果 / 操作；`performanceReports.tsx` 列 名称 / 结果 / 触发方式 / 创建时间 / 操作 / 总请求 / 成功 / 失败 / 错误 / RPS / 错误率 / 平均耗时 / P95 / 并发 / 开始时刻 / 结束时刻 / 版本 —— 两页形状均不同。 | `web/src/pages/performanceCases.tsx`、`performanceReports.tsx` |
| 13 | P1 | **测试跟踪 首页/报告 路径与页**：MS 报告页 3 条：`#/track/testPlan/reportList`，10 列 含 测试计划名称 / 运行耗时(s) / 通过率；UI 报告 `#/ui/report` 9 列，API 报告 `#/api/automation/report` 9 列 + 场景/用例切换 + 共 17 条。TP 为 `/plan-reports`、`/ui/reports`、`/api/reports`，列/表与 MS 不同（`planReportRow` 契约另有门）。 | `web/src/app.tsx`、`web/src/pages/planReports.tsx`、`ui/reports`、`api/reports` |
| 14 | P2 | **登录页 placeholder 语言**：MS `ID or email` / `Password` 按钮 `Sign In`；TP `web/src/pages/login.tsx` 为 `账号` / `密码`。 | `web/src/pages/login.tsx` |
| 15 | P2 | **项目设置结构与系统参数 tab**：MS 项目设置 = 4 个顶部 tab（项目信息 / 项目成员 / 项目环境 / 文件管理）+ 更多选项折叠（模版管理 / 消息设置 / 操作日志 / 版本管理 / 应用管理 / 自定义代码片段）；TP 项目管理是 5 个同级菜单页（项目设置 / 环境管理 / 版本管理 / 文件管理 / 项目列表），无 tab + 更多选项。MS 系统参数设置 6 tab：基本配置 / 邮件设置 / LDAP设置 / 模块管理 / 显示设置 / 认证设置；TP `systemParameters.tsx` 页签为 基本配置 / 模块开关 / 显示与品牌 / 全局邮件（4 个，label “模块开关”非“模块管理”），缺 邮件设置 / LDAP设置 / 显示设置 / 认证设置 4 个 MS 页签名（认证源另在 /system/auth-sources）。 | `web/src/layout/navMenu.tsx`、`web/src/pages/projectHome.tsx`、`web/src/pages/settings.tsx` |

### 3.1 其它实采差异（未计入 Top 15）

- **高级搜索入口**：MS 的用例评审 / 测试计划 / 缺陷 / 3 个报告页 / 项目管理等页均有“高级搜索”入口；TP `api.tsx`（D47-a）、`functionalCases.tsx`、`defects.tsx`、`plans.tsx`、`caseReviews.tsx`、`uiElements.tsx` 有高级搜索，但 `uiScenarios.tsx`／`apiHome.tsx` 等未见同名入口。
- **按钮文案**：MS 用“创建用例 / 创建测试计划 / 创建缺陷 / 创建场景 / 创建元素 / 创建资源池 / 更多操作 / 查看 / 预览”；TP 多为“新建接口 / 新建…”。
- **UI 自动化**：MS 有 `创建指令` 按钮与 场景 / 指令 切换；TP `web/src/pages` 未见同名“指令”页（仅 `adbDevices.tsx` 出现同名文本）。
- **API 首页**：MS 数字 接口数量 231 / 接口覆盖率 4.8% / 接口用例 12 / 场景 1；TP 结构对照 `web/src/pages/apiHome.tsx`。

## 4. 口径与局限（必须与数字一起读）

1. **直达 URL 的坑**：`#/track/report/all`、`#/ui/report/all`、`#/api/report/all` 直达为**空壳**（0 表头 0 行）；正确页面通过点击二级页签得到：`#/track/testPlan/reportList`、`#/ui/report`、`#/api/automation/report`。35 路由 JSON 中这三条空壳记录即原始证据，不得把空壳当“MS 无报告页”。
2. **顶部页签取法**：header-menu 的直接查询曾拿到错误节点（`shepherd-project` 的 `.header-menu` 是项目设置菜单）；已改用 `audit-ms-dom-top-tabs.mjs` 重新逐模块点击取活值，写入 `audit-ms-top-tabs.json`。`audit-ms-live-dom-routes.json` 的 `subTabs` 字段为空，不能用。
3. **分页 innerText 拼接**：部分页面的 `.el-pagination` innerText 把“共 N 条 / 每页条数 / 跳页”压成无分隔串（如 `共 231 条 123424 前往页`），本文写可读版；原始 JSON 保留。
4. **空数据**：性能测试 报告 共 0 条；插件管理 暂无数据；API 首页“过去7天有更新的接口”暂无数据；我的关注 共 0 条。这些页的列名/表头仍在，但数字不能当“功能缺失”。
5. **无表页**：项目信息、授权管理、系统设置 dashboard、系统参数设置、服务集成、性能首页（仅卡片）等无 `el-table__header`，diff 用正文/cardHeads。
6. **`--primary_color` 未读得**：`getComputedStyle(document.documentElement|body).getPropertyValue('--primary_color')` 本轮为空串（可能定义在更内层元素或未注入）；主色改用 `.el-button--primary` 的 computed backgroundColor `rgb(120, 56, 135)` 佐证为 #783887。GAP-BASELINE 写的 body CSS var 本轮未复现，不建议引用该说法。
7. **设置子页 key 覆盖**：`audit-ms-live-dom-extra.json` 的 `系统设置/操作日志` 与 `系统设置/配额管理` 两个 key 被后一次点击覆盖（现为 workspace 日志、项目配额）；系统日志与空间配额已在 `audit-ms-live-dom-extra2.json` 重采（分别 #/setting/operatingLog/system 34 条、#/setting/workspace/quota 1 条）。
8. **两次采样的 1280×800 截图**：GAP-BASELINE 的“宽约 56px”来自缩放截图；本轮 1440×900 DOM getBoundingClientRect 实测 **44px**。
9. **本文件是只读审计**：未修改 `web/`、`backend/` 源码；临时产物仅在 `web/.tmp/`（已 gitignore）。本文件与同目录 GAP-BASELINE.md、screenshots 由 lead 以 D708 证据提交入库；GAP-BASELINE §6 是 lead 补的落地后对照（§3 保留实施前快照）。
10. **D 编号**：采写时未占用新号；入库用 D708。同日源码提交号见 `git log --oneline`（D700–D707）。

## 5. 复验

```powershell
# 重新采集（需在线站点可达；storageState 在 web/.tmp/audit-ms-storage.json）
node web/.tmp/audit-ms-dom-routes.mjs
node web/.tmp/audit-ms-dom-extra.mjs
node web/.tmp/audit-ms-dom-top-tabs.mjs
# 看看有没有 U+FFFD
node -e "const s=require('fs').readFileSync('docs/ms-3.2.9-live-evidence/AUDIT-DOM.md','utf8'); console.log(s.split('\uFFFD').length-1)"
```
