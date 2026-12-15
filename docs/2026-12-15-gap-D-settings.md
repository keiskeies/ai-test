# 缺口台账 D —— 系统设置 / 工作空间 / 项目设置 / 权限体系 / 通知（逐页逐按钮）

> 总纲与裁定：[`2026-12-15-ms-parity-gap-ledger.md`](2026-12-15-ms-parity-gap-ledger.md)
> 格式范本：[`2026-12-15-gap-C-track.md`](2026-12-15-gap-C-track.md)
> 对照物：`D:/item/metersphere` 源码（MS 前端 `frontend/src/business/settings/*` + `system-setting/*` + `project-management/*`，
> 后端 controller 逐条核读）+ `web/.tmp/ms-live-walkthrough.md`（192.168.1.5 实站，**工作稿散会即失**，
> 结论连 `文件:行` 已搬进本台账）
> 现状物：`web/.tmp/parity/tp-pages.md` + `web/.tmp/parity/tp-surface.md`（`web/scripts/parity/tp_*_scan.py` 生成，可复跑）
> + 逐个 `web/src/pages/*.tsx` 源码核读（机器扫的清单只当索引，**按钮与权限位存在性一律回源码确认**）
> D 号域：**D630–D669**（系统设置 / 工作空间 / 项目设置 / 权限体系 / 通知 / 公共服务界面面）。
> 第三方（认证源 LDAP/CAS/OAuth2、钉钉/企微/飞书机器人、Jenkins、GitLab/SVN、Jira/禅道/Tapd 同步、
> Kafka/Prometheus、插件包上传）一律 `不做`、不分配 D 号，见 §5。

## 0. 本台账的口径（先钉死，免得逐条解释）

**① TP 的层级与 MS 不同构，别按 MS 的三级名字找 TP 的页。**
MS 是 `系统(SETTING) → 工作空间(WORKSPACE) → 项目(PROJECT)` 三级实体，权限串前缀就是级别
（`SYSTEM_*` / `WORKSPACE_*` / `PROJECT_*`）。TestPilot 的后端模块是
`iam`（用户/角色/组织/空间/项目/配额）+ `platform_ops`（参数/许可/集成/资源池/插件/仪表盘）+
`project_settings`（应用开关/模板/自定义字段/脚本）+ `project_meta` + `notify` + `audit`，
权限位是 `system:*` / `project:*` / `integration:*` / `resource:*` / `plugin:*` / `model:*` / `notify:*`
这一族（全 236 枚见 §2）。**组织（org）是 TP 多出的一层，MS 没有**；MS 的「工作空间」在 TP
既是一个实体（`/workspaces`）又不像 MS 那样承载环境/项目模板。凡是「MS 在工作空间级、TP 在平台级」
的错位，我按**能力是否存在**判缺口，不按层级名字判。

**② 设置域的入口在 TP 是「四个可见叶子 + 一页 11 分区」，不是侧栏平铺。**
实测（`web/src/layout/navMenu.tsx:165-201` + `web/src/app.tsx:230-304`）：

- 侧栏「系统设置」组可见叶子只有 5 枚：组织 `/orgs`、工作空间 `/workspaces`、用户组 `/user-groups`、
  用户管理 `/system/users`、平台治理 `/platform`。
- 其余 11 个平台级面（模型配置 / 服务集成 / 资源池 / 插件管理 / MCP / Skills / 通知渠道 / 系统参数 /
  审计日志 / 系统仪表盘 / 版本视图）是 `hidden: true` 叶子 —— 路由都在，但**唯一菜单入口**是
  `/platform` 左侧页签（`web/src/settings/platformEntries.tsx:74-138`，11 项逐条自带读门谓词）。
- 侧栏「项目管理」组：项目设置 `/settings`、环境管理 `/environments`、版本管理 `/project-versions`、
  文件管理 `/files`、项目列表 `/projects`。
- `/settings` 内 6 个页签（`web/src/pages/settings.tsx:77-119`）：项目成员 / 角色 / 执行配置 /
  模板与字段 / 缺陷状态 / 消息设置。

**这条形状本身不是缺口**（MS 是把 16 项平铺在设置抽屉左侧，TP 收成两个 SideTabs 壳），
但它有两个可验证的后果，逐条记在下面：入口深度（MS 两次点击到、TP 三次）与 `hidden` 叶子的
重复门禁谓词（`platformEntries.tsx` 逐条**照抄**各页那一行，抄漏一条就是假门或藏能力 —— 见 §6）。

**③ 权限位不许猜。** TP 权限位由 `@service(perm=…)` 生成，实测口径：**236 个权限位、643 个服务里
只有 1 个不带权限**（`web/.tmp/parity/tp-surface.md`，由 `python web/scripts/parity/tp_surface_scan.py`
复跑；REGISTRY 只在 `create_app()` 之后才满，所以只能静态扫）。§2 逐条把 MS 权限串映射到 TP 位。

**④ 前端不渲染而不是置灰。** MS 用 `v-permission` 指令 `removeChild`（社区版 xpack 同样手法），
TP 的口径更严：无权限的按钮不进 DOM、权限门整页画 `StateView kind="locked"`。
所以「TP 无权限时置灰」在这套代码里几乎不可能出现，我也不把它当缺口写。

**⑤ 「填了没人读」的字段不算已实现。** TP 侧已有先例：`systemParameters.tsx:28-33` 明写
`prometheus_url` / `selenium_grid_url` **存下来但不接执行器与监控源**，并有测试钉住这两句改口。
本台账遇到这种字段一律记成「界面有把手、后端无读者」，归到 §6 疑点而不是 §3 缺口
（补读者属于功能工程，不是界面复刻）。

## 1. 逐页对账表

### A. 系统设置

对账基线：MS `system-setting/frontend/src/router/modules/setting.js` 全文 17 条子路由
（`:10-116`，逐条含 `meta.permissions`），这是**系统设置域完整入口清单**，下面的 A 段逐条走它。

| MS 页面/页签 | MS 上的动作（按钮级） | MS 权限（`meta.permissions`） | TestPilot 对应页 | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| **A1. 系统参数设置** `#/setting/systemparametersetting` 共 6 页签（`SystemParameterSetting.vue:3-30`） | — | `SYSTEM_SETTING:READ` | `/settings/system-parameters`（1 页无页签，`pages/systemParameters.tsx`） | TP 只有「基本配置」一块 | 页签面差异全在下面逐条 | — | — |
| 同上 · 页签 1「基本配置」`BaseSetting.vue:8-25` | 站点 URL / Prometheus / Selenium Grid / 帮助文档 四个输入 + 编辑→保存→取消三态（`:5-9`，`v-permission="SYSTEM_SETTING:READ+EDIT"` 只挂「编辑」钮，保存/取消靠显隐态） | `SYSTEM_SETTING:READ+EDIT` | 同名四字段 `sysparam-site_url/prometheus_url/selenium_grid_url/help_url` + `sysparam-save` / `sysparam-reset`（`systemParameters.tsx:104-135`），另有 MS 没有的**效果预览**（`:114-126` 实时展示分享链接与 Mock 地址会变成什么） | 字段与写门一致，且 TP 多一层「保存前预览」 | 无 | — | — |
| 同上 · 页签 2「邮箱服务」`EmailSetting.vue:8-80`（SMTP host/port/account/password/from/测试收件人 + SSL/TLS 开关 + **「测试连接」按钮** `:73`） | 测试连接 / 编辑 / 保存 / 取消 | `SYSTEM_SETTING:READ+EDIT` | `/notify/channels` 的 `EMAIL` 渠道类型（`pages/notifyChannels.tsx:121-126`：`smtp_host`/`smtp_port`/`from_addr`/`to_addr`/`username`/`password`），且**「测试发送」比 MS 更实** —— 真发一条出站消息并回写 `last_send`（含延迟与错误原文，`:181-189`），MS 的「测试连接」只连不投 | 形状不同：MS 是「平台唯一一台 SMTP」，TP 是「N 条邮箱渠道」；缺 **SSL/TLS 显式开关**（TP 按端口推断「465 自动 SSL、其余 STARTTLS」，写在 `:122` 的 placeholder 里，遇到非标端口/强制 STARTTLS 的服务器没有逃生口） | 邮箱渠道补 SSL/TLS 显式档 | D630 | P2 |
| 同上 · 页签 3「LDAP」`LdapSetting.vue` | — | `SYSTEM_SETTING:READ+EDIT` | 无 | **不做** | — | — | 不做 |
| 同上 · 页签 4「模块开关」`MsModule.vue:7-46`（工作台 / 测试跟踪 / 接口测试 / UI 测试 / 性能测试 / 报表 **六个 `el-switch`**，改动即 `ModuleEvent.$emit(MODULE_CHANGE)` 全局生效） | 六个开关逐个即时保存（`update(kind)` `:106`） | `SYSTEM_SETTING:READ+EDIT` | 无平台级模块开关。TP 的应用开关在**项目级**：`/settings` → 执行配置 → `ProjectSettingsTab`（写位 `project:application:update`） | **缺平台级「关掉整个模块」**：MS 管理员能一次让全站不见性能测试；TP 只能一个一个项目去点开关，且没有「平台层强制关」这一档（项目开了就开） | 平台级模块启停（六档，落 `/settings/system-parameters` 新增一块或 `/platform` 新分区） | D631 | P1 |
| 同上 · 页签 5「界面显示」`MxDisplay.vue` | — | `SYSTEM_SETTING:READ+EDIT` + `hasLicense()` | 无 | **不做**（企业版 xpack，社区版 `v-if="hasLicense()"` 不渲染） | — | — | 不做 |
| 同上 · 页签 6「认证源」`MxAuth.vue` | — | `SYSTEM_SETTING:READ+EDIT` + `hasLicense()` | 无 | **不做**（企业版 + 第三方认证源） | — | — | 不做 |
| **A2. 用户管理** `#/setting/user` `system/user/User.vue` | 新建用户（`SYSTEM_USER:READ+CREATE`）/ 批量导入（`UserImport.vue`）/ 搜索 / 列：ID·姓名·组·邮箱·状态(可排序)·创建时间(可排序)·**来源 source** / 行内 `编辑` `重置密码` `删除` + 行首批量启停 | `SYSTEM_USER:READ` | `/system/users`（`settings/UsersTab.tsx`，451 行） | 大体已有且**多处更强**：批量导入向导 `UserImportWizard.tsx`、批量启用/停用、批量「加入项目/组织/工作空间」三件（`:79`、`:364-366`，MS 无）、导出所选 | 缺 **列「来源 source」**（MS `User.vue:47` 显示用户来自本地还是 LDAP…）—— TP 只有 `LOCAL` 一种来源，画一列恒等值没有信息 | 无（来源列 TP 恒单值，不判缺口；若将来接认证源再补） | — |
| 同上 · 改密码 | 行内「重置密码」弹窗两项（新密码 + 确认密码，`User.vue:76-80`），受 `SYSTEM_USER:READ+EDIT_PASSWORD` 门 | `SYSTEM_USER:READ+EDIT_PASSWORD` | `pw-modal`（`UsersTab.tsx:415-435`：姓名 + 邮箱 + 可选新密码，另有 MS 没有的「重置密码走线下渠道」如实提示） | 已有（TP 位 = `system:user:update`，**没有独立的改密位**，见 §2 逐条对账） | 无 | — | — |
| **A3. 工作空间（系统级）** `#/setting/systemworkspace` `system/SystemWorkspace.vue` | 新建/编辑/删除空间 + 行内成员、项目入口 | `SYSTEM_WORKSPACE:READ` | `/workspaces`（`settings/WorkspaceTab.tsx` + `QuotaTab.tsx` 两页签） | 已有，且配额与空间同页（TP 自选形状，见页头注 `pages/workspaces.tsx:1-13`） | 逐按钮已在 B 段核完（B2 矩阵 / B3 成员 / B5 配额 / B8 项目列表） | 见 B 段 | — |
| **A4. 用户组（系统级）** `#/setting/usergroup` `system/group/UserGroup.vue` + `EditPermission.vue` | 新建/编辑/删除用户组 + **权限矩阵逐格勾选**（`EditPermission.vue`，按模块分组的全选/反选 + 保存）+ 组内成员 `GroupMember.vue` | `SYSTEM_GROUP:READ` | `/user-groups`（`settings/UserGroupsTab.tsx`）+ `/settings` → 角色（`settings/RolesTab.tsx`） | **已逐格核**（B2 行）：矩阵本身不比 MS 弱且数据源在后端；缺的是**作用域档**（工作空间级没有矩阵） | 见 B2 | D634 | P1 |
| **A5. 测试资源池** `#/setting/testresourcepool` `system/pool/TestResourcePool.vue`（846 行，MS 最大的一页） | 新建/编辑/复制/删除 + 每台池 `APP`/`API`/`PERF` 三类节点（Master/Node 增删、启停、并发数）+ 可用性探测 | `SYSTEM_TEST_POOL:READ` | `/resource-pools`（`pages/resourcePools.tsx`，读门 `resource:pool:read`，**裸 can，普通成员可读**） | **TP 的资源池不是 MS 的执行机池**（业主口径：先看 models 再判）→ 已核，结论在 §6 Q1（三层：`capacity` 全仓零读者 / 行本身是配额一格且创建入口已接线 / `run_info.resource_pool_id` 注释自述恒 null） | 不判缺（已如实告知，非假门） | — | — |
| **A6. 工作空间配额（系统级）** `#/setting/workspace/quota` `system/quota/MxWorkspaceQuota.vue` | 默认配额 + 逐空间配额编辑（`EditQuota.vue`：项目数/接口用例数/场景数/…） | `SYSTEM_QUOTA:READ` | `/workspaces` → 配额页签（`settings/QuotaTab.tsx`，写位 `system:workspace:quota:manage`） | 已有 | 面已有；**项是否与 MS 同尺不可证** → §6 Q3 | 不占号 | — |
| **A7. 许可证** `#/setting/license` `system/license/MxLicense.vue` | 上传 `license` 文件 + 有效期 + 模块清单（整页 xpack） | `SYSTEM_AUTH:READ` + `hasLicense()` | `/settings/system-parameters` 底部 `LicenseSection`（`settings/LicenseSection.tsx:41-67`：edition/licensed/enforced/features/note 只读上屏） | 已有只读面；**不做上传**（TP 后端恒「社区版不校验许可、不因许可拒绝功能」，`enforced=false` 的准确说法已被测试钉住） | 无 | — | — |
| **A8. 插件管理** `#/setting/plugin` `system/plugin/PluginConfig.vue` + `JarConfig.vue` | **上传 jar** / 启用停用 / 删除 / 脚本查看 | `SYSTEM_PLUGIN:READ` | `/plugins`（登记制：`plugin:plugin:*` 四位齐） | 上传 jar 已在总纲 §2 **裁定不做**（`platform_ops/models.py:66` 类注释：无动态装载点） | 无（只补登记表单字段完备度，属批次 1 已派事项） | — | 不做 |
| **A9. 操作日志（系统级）** `#/setting/operatingLog/system` `system/log/OperatingLog.vue` | 筛选五项：**时间区间 / 用户 / 工作空间 / 项目 / 操作类型 + 操作对象**（`:12-88`）；查询 + 重置；列：时间·用户·**工作空间**·项目·类型·对象·名称 + 行内「详情」；`名称`列可点**跳到那条资源**（`clickResource` `:241-256`） | `SYSTEM_OPERATING_LOG:READ` | `/system/audit-logs`（`settings/AuditTab.tsx`）：筛选 = 时间区间 / 操作人 / 入口 / 结果 / 动作关键字；列 = 时间·操作人·入口·动作·结果 + 行内「细节」+ `AuditDiffModal` 变更对照；批量「导出所选」 | **三处实质差异**：① TP 的页面恒按当前项目筛（`pages/auditLogs.tsx:27` 传 `project!.id`），**看不到跨项目全量**，而后端 `audit_list` 的 `project_id` 是可选参数（`app/modules/audit/services.py:106,150`）——界面比后端窄；② 缺「操作类型」下拉与「操作对象」筛选；③ 缺结果行的**下钻到那条资源** | 审计日志「全平台 / 按项目」两档 + 缺的两个筛选项 | D632 | P1 |
| 同上（下钻） | `名称` 列 `el-link` → `getUrl(resource)` 跳用例/接口/缺陷详情 | 同上 | 无（TP `动作` 列是 mono 纯文本，不可点） | 缺下钻 | 审计行下钻到被操作资源 | D633 | P2 |
| **A10. 工作台首页** `#/setting/dashboard` `SettingHome.vue`（122 行，仅一个「进入项目」跳转 `:68`） | — | — | `/`（工作台）与 `/project/home` | 已有等价面 | 无 | — | — |
| **A11. 模型配置**（MS 无此页，MS 的 AI 能力不在社区版系统设置里） | — | — | `/models`（`pages/modelConfig.tsx`，714 行） | TP 自有面，无 MS 对照物 → 按**自有完备度**审（§6 记疑点，不硬凑 MS 对照） | 见 §6 Q2 | — | — |


### B. 工作空间 / 团队 / 用户组（权限矩阵逐格对）

MS 侧本段入口在同一个 `setting.js` 里但 `meta.workspace: true`（`:45-98`）：成员 `member`、
服务集成 `serviceintegration`、空间配额 `project/quota`、项目 `project/:type`、空间环境 `wsenvlist`、
空间日志 `operatingLog/workspace`。

| MS 页面/页签 | MS 上的动作 | MS 权限 | TestPilot 对应页 | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| **B1. 组织**（MS 无此实体） | — | — | `/orgs`（`settings/OrgTab.tsx` 449 行 + `OrgGroupDrawer.tsx`） | TP 自有层，无对照物；组管理位是 `Checkbox.Group` 的封闭档位（`OrgGroupDrawer.tsx:211-214`，词表 `ORG_CAP_OPTIONS` 来自 `api/org`，不在前端硬编码 ✓） | 无（本台账不审自有面的完备度，见 §6 Q2） | — | — |
| **B2. 用户组 · 权限矩阵** `#/setting/usergroup` → `EditPermission.vue` | 三列表格（一级菜单 / 二级菜单 / 权限复选组 `GroupPermission.vue`）+ **每行行尾一个「全选」checkbox**（`handleSelectAll` `:212-214`）+ 底部 取消 / 保存；xpack 位在 `hasLicense()` 下从 `tableData` 里 **splice 掉**（`:140-143`，社区版真拿不到） | `SYSTEM_GROUP:READ`(+`UPDATE`) | **两套并存**：① `/settings` → 角色（`settings/RolesTab.tsx`）：antd `Tree checkable`，数据源**后端** `GET /role-perm-tree`（= `REGISTRY.perm_points()` 运行时投影，`:84`），新建/编辑/删除/从模板克隆四件齐；② `/user-groups`（`UserGroupsTab.tsx`）：组织用户组，只有「管理位」几个档位 | **矩阵本身不比 MS 弱**（Tree 半选态覆盖 MS 的行级全选，且数据源是后端而不是前端词表 → 后端加位自动出现）。真正的缺口在**作用域缺一档**：MS 的用户组有 `SYSTEM_GROUP` / `WORKSPACE_GROUP` / `PROJECT_GROUP` 三级，同一条矩阵复用三次；TP 只有「项目级自定义角色」有矩阵，**工作空间级没有** | 工作空间级自定义用户组与权限矩阵 | D634 | P1 |
| 同上 · 矩阵形状 | 一级/二级菜单是**独立两列 + 可横向滚动**，权限格按「READ / READ+UPDATE / READ+CREATE / READ+DELETE / …」逐个动词铺开 | — | 两级 Tree，父节点是**权限前缀族**不是菜单（`RolesTab.tsx:42-50` 的 `leavesOnly` 明说「父节点 key 是前缀族不是位」） | 形状不同但信息量等价；**但**：TP 树上看不到「这是哪个菜单的位」——236 个位按前缀分组，`api:def:*` 与 `api:case:*` 会分成两个父节点，而 MS 把它们归在同一行「接口测试」下。找一枚位要自己按前缀找 | 权限树按**菜单**分组（而不是按权限前缀） | D635 | P2 |
| **B3. 空间成员** `#/setting/member` `workspace/member/WorkspaceMember.vue:14-40` | 勾选列 + `ShowMoreBtn` 批量加人（受 `WORKSPACE_PROJECT_MANAGER:READ+ADD_USER`）；列 = ID / 用户名 / 邮箱 / **手机** / **用户组（多选）** / 操作（`EditMember` 弹窗字段：用户名·邮箱·手机·`groupIds` 多选 `:51-73`） | `WORKSPACE_USER:READ` | `/workspaces` 行 ⋮ →「成员」抽屉（`WorkspaceTab.tsx:344-372`）：按账号输入**逐个**添加 + 角色下拉 + 移出。**批量加人到空间这一条已有**，但入口不在本页：`/system/users` 的批量菜单 → `UserBatchAddModal`（`settings/UserBatchAddModal.tsx:43` 的 `project|org|workspace` 三选一，候选逐行判权，管不了的整条不给选） | 抽屉内**无批量入口**（要在用户管理页勾选后再来，两个入口相隔一次导航）；只有两档硬编码角色 `WORKSPACE_ROLES = (WORKSPACE_ADMIN, WORKSPACE_MEMBER)`（`backend/app/modules/iam/models.py:39`）；缺 邮箱列 / 按角色筛 | 空间成员抽屉补批量添加与邮箱列、角色筛 | D636 | P2 |
| **B4. 服务集成** `#/setting/serviceintegration` `workspace/integration/ServiceIntegration.vue`（Tab 下挂 `TapdSetting` / `AzureDevopsSetting` / `BugManagement` / `PlatformConfig` / jenkins） | 逐个平台填凭据 + 校验 | `WORKSPACE_SERVICE:READ` | `/integrations`（`pages/integrations.tsx`，`integration:integration:*` 四位齐） | 名字撞车但**内容不同**：MS 这一页 100% 是第三方（TAPD/Azure DevOps/Jira/Jenkins…）；TP 的「服务集成」是自有凭据登记（总纲 §1 明确点名 `integration_*` **不是**第三方集成）。**MS 该页整体不做** | — | — | 不做 |
| **B5. 空间配额** `#/setting/workspace/quota` `MxWorkspaceQuota.vue` + `EditQuota.vue` + `DefaultQuota.vue` | 平台默认配额 + 逐空间覆盖 + 逐空间重置回默认 | `SYSTEM_QUOTA:READ` | `/workspaces` → 配额页签（`settings/QuotaTab.tsx` 302 行，写位 `system:workspace:quota:manage`） | 已有（含默认值与逐空间覆盖两面） | 面已有；**项是否与 MS 同尺不可证** → §6 Q3 | 不占号 | — |
| **B6. 空间环境管理** `#/setting/wsenvlist` `workspace/environment/EnvironmentManage.vue`（+ `EnvironmentGroupList.vue` 环境分组 + `WsEnvironmentImport.vue` 导入） | 环境分组树（新建/改名/删除）+ 环境列表 + **环境跨项目复制/导入** + 行内编辑 | `WORKSPACE_PROJECT_ENVIRONMENT:READ` | `/environments`（项目级）+ `settings/EnvGroupsPanel.tsx`；权限位 `env:config:*` + `env:group:*` | **作用域差一档**：MS 环境可挂在空间级供多项目共用，TP 环境恒属一个项目。缺「把一个环境复制到别的项目」 | 环境跨项目复制 | D637 | P2 |
| **B7. 操作日志（空间级）** `#/setting/operatingLog/workspace` | 同 A9 少一列（`isSystem` 为假时不画「工作空间」列，`OperatingLog.vue:114`） | `WORKSPACE_OPERATING_LOG:READ` | 同 `/system/audit-logs`（同一页同一筛选项） | TP **只有一页审计**，靠当前项目隐式定域 → 见 D632 | 已由 D632 覆盖 | D632 | P1 |
| **B8. 空间项目列表** `#/setting/project/:type` `workspace/project/MsProject.vue:15-80` | 名称（链接进项目）/ 描述 / **成员（链接弹成员表）** / 创建人 / 创建时间 / **更新时间** / 操作（行内一枚「环境配置」按钮 `:73`，受 `WORKSPACE_PROJECT_MANAGER:READ+ENVIRONMENT_CONFIG`） | `WORKSPACE_PROJECT_MANAGER:READ` | `/projects`（`pages/projects.tsx`）：名称（链接进 `/projects/:id/home`）/ 描述 / 成员数 / 创建人 / **我的角色**（MS 无此列）/ 状态 / 回收站视图（恢复·彻底删除） | 大体已有；缺「更新时间」列（小），缺行内直达「环境配置」（TP 环境是独立菜单页，不算缺）。**成员列 MS 可点开成员清单，TP 只是数字** | 项目列表成员数可点开成员清单 | D638 | P2 |
| 同上 · 新建/编辑项目弹窗 `EditProject.vue` | 逐字段已核 → C 段 C1（缺「归属组织」；第三方模板下拉不做） | — | `projects-create-btn` / 重命名 | 见 C 段 | — | — | — |


### C. 项目设置

MS 侧入口 = `project-management/frontend/src/router/modules/project.js` 的 13 条子路由
（`home` / `member` / `usergroup` / `env` / `file/manager` / `log` / `code/segment` / `file/manage` /
`app` / `template` / `messagesettings` / `version` / `errorreportlibrary`），左侧菜单在
`business/head/ProjectHeaderMenus.vue`。TestPilot 对应 `/settings` 的 6 页签 + 4 个独立菜单页。

| MS 页面/页签 | MS 上的动作 | MS 权限 | TestPilot 对应页 | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| **C1. 项目基本属性** `home/ProjectHome.vue` + `home/EditProject.vue:7-70` | 新建/编辑项目弹窗字段：名称 / **第三方平台下拉**（第三方，不做）/ **用例模板** / **缺陷模板**（+「使用第三方模板」勾选）/ **接口模板** / 描述 /（选第三方后追加 TAPD·Azure 字段） | `WORKSPACE_PROJECT_MANAGER:READ+UPDATE` | `pages/projects.tsx:394-423`（新建 + 重命名两个弹窗，字段只有 **名称 + 描述**）；项目首页 `/projects/:id/home` | **模板绑定不是缺口**（我第一遍误判成缺口，核对后撤回，理由留档防重踩）：MS 在项目表单里选「这个项目用哪套模板」，TP 用两件事合起来覆盖同一需求 —— ① 模板表里的「设默认」是**项目 + 场景**粒度（`project_meta/services.py:402-421`：同场景其余模板自动取消默认），② 建缺陷/用例的表单里本来就有模板下拉（`pages/defects.tsx:276-281` 的 `defect-field-template`，默认值取 `prefill?.template_id ?? items.find(is_default)`，`:165-171`）。所以「项目级选默认模板」在 TP = 设置页设默认，形状不同但能力在。**真正缺的是组织归属**：后端 `ProjectIn` 收 `organization_id`（`iam/schemas.py:197-201`），但**全仓前端 `organization_id` 零引用**（实测 grep 零命中），新建项目恒落默认组织，要归到别的组织得先去 `/projects` 建、再去 `/orgs` 用 `orgApi.assignProject` 移一次（`settings/OrgTab.tsx:211-215`） | 新建项目弹窗缺「归属组织」选择器（两站地变一步） | D639 | P2 |
| **C2. 项目成员** `menu/member/Member.vue` | 添加成员（多选 + 用户组）/ 行内改组 / 移出 / 批量 | `PROJECT_MEMBER:READ` | `/settings` → 项目成员（`settings/MembersTab.tsx`）：添加（账号搜索 + 角色下拉）、角色**行内下拉直改**（`:141-147`）、移出、批量移出、批量导出、高级搜索按角色筛、保存视图 | 已有且比 MS 顺（行内直改 vs MS 弹窗） | 无 | — | — |
| **C3. 项目用户组** `menu/user.group/UserGroup.vue` | 项目级用户组的整套矩阵（同 B2 的 `EditPermission`） | `PROJECT_GROUP:READ` | `/settings` → 角色（`RolesTab.tsx`）：内置模板卡（克隆）+ 自定义角色卡（编辑/删除）+ 权限 Tree | 已有（TP 叫「角色」，作用域=项目，位 `iam:role:*`） | 无（作用域缺档在 B2/D634 计过，不重复计号） | — | — |
| **C4. 应用管理** `menu/appmanage/AppManage.vue`（5 页签：我的工作台 / 测试跟踪 / 接口 / UI / 性能） | **9 个即时开关 + 1 个单选**：`CASE_PUBLIC`、`CASE_CUSTOM_NUM`、`RE_REVIEW`、`URL_REPEATABLE`、`SCENARIO_CUSTOM_NUM`、`API_QUICK_MENU`（radio：debug/api）、`UI_QUICK_MENU`（radio：local/remote）、`CLEAN_UI_REPORT`、`CLEAN_LOAD_REPORT`（逐个 `switchChange(key,$event)` 即时保存）+ `ReviewerConfig.vue`（评审人配置）+ `TimingItem.vue` | `PROJECT_APPLICATION:*` | `/settings` → 执行配置（`settings/ProjectSettingsTab.tsx:179` 的 `app-{key}` 开关组），词表在**后端** `project_settings/models.py:15-39` 的 `APPLICATIONS` 共 **7 项**：`functional.re_review` / `api.test` / `ui.test` / `testplan.enable` / `mock.enable` / `share.enable` / `minder.enable` | **两套词表几乎不相交**，且差异是**有意设计**：TP 的每条开关旁边都有「真消费方」注释（`models.py:16-24` 逐条列出落点文件，并明写「原 `bug.sync` 三方同步开关已删（D318）：没有同步器就没有读者，留着等于替不存在的功能作承诺」）。MS 侧的 `CASE_CUSTOM_NUM`（用例自定义编号）**TP 有后端无界面**：`project:num:write` 只被 `project_meta/services.py:93` 的 `project_num_next` 用于发号，没有「编号前缀/起始值」的配置面 | 缺「自定义编号规则」配置面（前缀 + 位数 + 起始值），MS `CASE_CUSTOM_NUM` 是这条能力的界面 | D640 | P2 |
| 同上 · 模块启停 | 应用管理里的 `api.test` / `ui.test` 等本身就是模块开关 | — | TP `api.test` / `ui.test` / `testplan.enable` / `mock.enable` 直接驱动侧栏 `LEAF_APP`（`models.py:19`） | **TP 更强**：MS 关开关只隐藏页签，TP 直接把菜单叶子摘掉 | 无 | — | — |
| **C5. 模板管理** `menu/template/TemplateSetting.vue:3-15`（**4 页签**：自定义字段 / 用例模板 / 缺陷模板 / 接口模板） | 每页签一张表：新建/编辑/复制/删除/设默认 + **表单设计器**（`FieldTemplateEdit.vue` + `TestCaseTemplateEdit.vue:40` 引 `vuedraggable` → **字段拖拽排序 + 左侧组件栏拖入**（`ext/TemplateComponentBar.vue`）+ 必填勾选 + 显示位置） | `PROJECT_TEMPLATE_FIELD:READ` 族 | `/settings` → 模板与字段（`settings/ProjectMetaTab.tsx`）：**5 页签**（场景词表 `api/projectMeta.ts:7-13`：功能用例 / 缺陷 / 接口 / UI / 测试计划 —— **比 MS 多两档**）；模板表 + 字段表；行 ⋮ 有 编辑 / **设默认** / **复制到项目** / 删除；系统模板禁改名禁删（`:443-444` 注释：摆一个必被 409 拒的钮=假门） | 页签面 TP 更多（多 UI + 测试计划两档），但**编辑器形状弱一档**：TP 模板 = 「勾选字段加入模板 + `sort` 数字排序」，MS = **拖拽**（拖入组件栏 + 拖动调序）。字段数量排序靠输入数字，改一次顺序要点开编辑弹窗 | 模板表单设计器的拖拽排序与就地调序 | D641 | P2 |
| **C6. 自定义字段 · 类型词表逐项对** | 14 种类型（`framework/sdk-parent/frontend/src/utils/table-constants.js:5-20` `CUSTOM_FIELD_TYPE_OPTION`） | `PROJECT_TEMPLATE_FIELD:READ+CREATE` | TP **13 种**：真值在后端 `app/shared/custom_fields.py:27-30` 的 `FIELD_TYPES`，前端 `web/src/api/projectMeta.ts:19-33` 是**手抄镜像**（该文件 `:1-3` 头注自述「类型手写并逐字对齐 schemas.py，词表与 `backend/app/shared/custom_fields.py` 同源」） | **逐项对**：`input`✓ `textarea`✓ `select`✓ `multipleSelect`→`multiple_select`✓ `radio`✓ `checkbox`✓ `member`→`member`✓ `multipleMember`→`multiple_member`✓ `date`✓ `datetime`✓ `int`✓ `float`✓ `multipleInput`→`multiple_input`✓ / **`richText` ✗**（实测 `richText`/`rich_text` 在 `web/src` + `backend/app` **全仓零命中** ⇒ 整条链都没有，不是「后端有前端漏画」） | 缺 `richText` 富文本类型（`OPTION_TYPES` 与 `MULTI_TYPES` 都不含它是对的，缺的是类型本身 + 渲染/展示/筛选三处分流 + 读侧 HTML 净化） | D642 | P1 |
| **C7. 文件管理** `menu/file/FileManage.vue`（`list/` `edit/` `header/` `module/` `quote/` 子件） | 模块树 + 列表 + 上传（多文件）+ 新建/编辑/预览/下载/删除 + **引用查看**（`quote/`）+ 表头设置 + 批量 | `PROJECT_FILE:READ` | `/files`（`pages/files.tsx`，权限 `file:folder:*` + `file:file:*` + `file:attachment:*` 共 9 位） | 已有；后端 `PROJECT_FILE:MOVE` 已由 `FileUpdateIn.folder_id + folder_set` 覆盖（总纲 §2），批量操作缺位在 D681（批次 0，界面侧随它） | 已由 D681 覆盖，不重复计号 | — | — |
| **C8. 环境管理** `menu/environment/EnvironmentList.vue` | 环境 CRUD + **环境分组** + 复制/导入 + 请求参数（全局/项目/服务三级头）+ 数据库配置 + **Mock 期望** + UI 关联（`components/ui-related/`） | `PROJECT_ENVIRONMENT:READ` | `/environments`（`pages/environments.tsx` + `settings/EnvGroupsPanel.tsx`，位 `env:config:*` / `env:group:*`） | 已有；「环境跨项目复制」缺 → 已在 B6/D637 计号 | 见 D637 | D637 | P2 |
| **C9. 项目日志** `menu/log/Log.vue` | 同 A9 结构（项目级） | `PROJECT_OPERATING_LOG:READ` | `/system/audit-logs`（当前项目那一屏） | 同 D632（TP 只有一页、按当前项目定域） | 见 D632 | D632 | P1 |
| **C10. 公共脚本** `menu/function/CustomFunction.vue` | 新建（`PROJECT_CUSTOM_CODE:READ+CREATE`）/ **行内复制**（`:49` `@exec="handleCopy"`，受 `READ+COPY`）/ 编辑 / 删除 / **试运行**（`FunctionRun.vue`）；列 = 名称 / 描述 / **标签 tags** / 语言(可筛) / 创建时间 | `PROJECT_CUSTOM_CODE:READ` | `/settings` → 执行配置内的脚本面板（`settings/ScriptsPanel.tsx`，位 `project:script:*`）：列 = 名称 / 语言 / **版本** / 启用 / 说明；行 ⋮ = 编辑 / 删除 | 缺两件事：① **行内复制**（后端缺位已记批次 0 的 D673，界面把手随它）；② **试运行** —— MS 有 `FunctionRun.vue` 能就地跑一段脚本看返回值，TP 面板只有 CRUD，脚本写错要跑到用例里才发现。TP 另多出 MS 没有的「版本」列与「启用」开关 | 公共脚本就地试运行（含入参与返回展示） | D643 | P2 |
| 同上 · 标签 | 有 `tags` 列与筛选 | — | 无标签维度 | 缺标签 | 并入 D643 同批（同一张表同一处改） | D643 | P2 |
| **C11. 版本管理** `menu/version/MxProjectVersion.vue` | 版本 CRUD + 设为最新 + 启用开关 + 版本描述 | `PROJECT_VERSION:READ`（+ `hasLicense()` 才给全部按钮） | `/project-versions`（`pages/projectVersions.tsx`，位 `project:version:*`）+ `/version-view`（跨模块按版本看资产，MS 无此页） | 已有，TP 另有版本视图 | 无 | — | — |
| **C12. 误报库** `menu/errorreportlibrary/ErrorReportLibrary.vue` | 规则 CRUD + 启停 | `PROJECT_ERROR_REPORT_LIBRARY:READ` | 同 `/settings` → 执行配置（`ProjectSettingsTab.tsx:78-110`：名称 / **主体轴 subject** / **匹配方式 match_type** / 启用 / pattern），词表与后端 pattern 同源（`fakeErrorVocab.test.ts` 对表） | 已有且比 MS 细（两轴词表 + 执行链有真读者，见 `project_settings/models.py:54-58`） | 无 | — | — |
| **C13. 消息设置** `menu/notification/MessageSettings.vue`（外层再套 `TaskNotification` / `ScheduleTaskNotification`，按 api/track/ui/performance 四目录分事件） | 逐事件配「收件人 + 渠道 + 模板」，第三方渠道占多数 | `PROJECT_MESSAGE_READ` | `/settings` → 消息设置（`settings/NotifySubscriptionTab.tsx`）：对象下拉 + 事件下拉（已订阅的标注出来）+ 渠道多选 + **接收人分「按角色 / 项目成员」两组**（`:196-208`）+ 行 ⋮ **预览 / 测试发送 / 删除** + 启用开关 | 已有，且**多于 MS 社区版可用面**（MS 那些渠道大多第三方；TP 的「预览」与「测试发送」是实打实能用的把手） | 无 | — | — |


### D. 权限体系的界面面（登录 / 改密 / 会话 / token / 审计导出）

MS 本段没有独立路由，散在 `setting.js` 的 `personsetting` / `apikeys`（`:55-68`，`meta.person: true`
+ `meta.roles` 白名单）与顶栏。

| MS 面 | MS 上的动作 | MS 权限 | TestPilot 对应 | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| **D1. 登录** | 账号 + 密码 + （企业版）认证源快捷登录 | 匿名 | `/login`（`pages/login.tsx:55-65`，只有账号 + 密码两枚必填） | 已有；认证源不做 | 无 | — | — |
| **D2. 个人设置** `metersphere-frontend/…/personal/PersonSetting.vue` | 姓名 / 邮箱 / **手机** / 语言 /（`PlatformAccountConfig` = 第三方平台账号绑定，不做） | 本人 | `/me` → 个人设置（`pages/me.tsx:127-140`：`me-name` + `me-email`） | 缺 **语言/界面语言**（TP 前端是纯中文产品，没有 i18n 语言轴，不判缺口）；缺 **手机**（TP 用户模型没有 phone 字段 —— 且 TP 通知不发到手机，缺字段是后端模型事实，不是界面漏画） | 无（两条都不成立，见 §6 Q4） | — | — |
| **D3. 改密码** `personal/PasswordInfo.vue` | 旧密码 + 新密码 + 确认 | 本人 | `layout/ChangePasswordModal.tsx:49-67`：旧密码 + 新密码（**`min: 8`**）+ 确认；入口两处（`/me` 的「修改密码」页签 + shell 头像菜单，同一个组件不抄第二份） | 已有；另有一段 MS 没有的**如实说明**（`me.tsx:222-225`：改密不吊销已签发的 JWT 与 API Key，要立刻踢会话只能等过期） | 无 | — | — |
| **D4. 会话** | 无界面（MS 靠 `logout` + 过期跳登录） | 本人 | `api/client.ts:32-68`：401 → 单次 `/auth/refresh`（HttpOnly Cookie）→ 重试原请求，**并发 401 共享同一次 refresh**；`auth/store.ts:55-60` 登出清 Cookie | 已有且严于 MS；access 2h / refresh 7d 在 `backend/app/core/config.py:60-62` | **缺「我的登录设备/会话」列表与逐个下线**（MS 也没有 → 这是自有完备度问题，按 §0 口径不判缺口，只记 §6 Q4） | — | — |
| **D5. API Keys** `personal/ApiKeys.vue` | 创建（`generateKey`）/ **行内启停 switch**（`status` 列 ACTIVE/DISABLED，`:36-44`，可**停用后再启用**）/ **Secret Key 点开可见可反复复制**（`:21-35` `showSecretKey`）/ 删除 | `meta.roles` 白名单（`:66`，非权限位） | `/me` → API Keys（`me.tsx:188-215`）：签发（名称 + **可选过期时间** `:260`）/ 明文**只签发展示一次**（`:265-276`）/ 列 = 名称·前缀·创建时间·**最近使用**·**过期**·状态 / 行内「吊销」 | **形状不同且 TP 更安全**：TP 明文不可回看（MS 的 secretKey 随时可展开=一次泄露永久有效）；TP 有「最近使用 / 过期」两列 MS 没有。**差异点**：TP 只有终态「吊销」，**没有 MS 的「停用 ↔ 启用」**（吊销不可逆，想临时停一个 CI Key 只能重签） | API Key 临时停用 / 恢复（与不可逆的吊销分开） | D644 | P2 |
| **D6. 审计日志筛选与导出** | 见 A9（筛选项 5 项 + 详情 + 下钻） | `SYSTEM_OPERATING_LOG:READ` | `/system/audit-logs` | TP 多「入口 / 结果」两枚筛选与「导出所选 CSV」，少「操作类型 / 操作对象 / 跨项目」 | 见 D632 / D633 | D632 | P1 |
| **D7. 用户禁用对会话的即时性** | MS 停用用户后该用户会话立即失效（后端拦截） | `SYSTEM_USER:READ+UPDATE` | TP `system:user:disable` + `UsersTab.tsx:164-167` 启停；但按 D3 那段说明，**已签发的 JWT 在有效期内仍可用** | 缺「禁用即吊销会话」的能力（access 是无状态 JWT，服务端没有会话登记表可失效） | 无（这是**令牌模型**决定的，不是界面漏把手；改它=引入会话表，属独立工程，记 §6 Q5） | — | — |

### E. 通知中心与通知模板

MS 侧两块：项目内「消息设置」（`menu/notification/`，见 C13）与**站内消息中心**（顶栏铃铛 +
`workstation` 的工作空间消息）。实站实录（`ms-live-walkthrough.md:173-179`）：消息设置页有
`创建新通知` 一枚 + 五张分组卡（测试跟踪 33 / 接口 20 / UI 8 / 性能 9 / Jenkins 4 条通知模板）。

| MS 面 | MS 上的动作 | TestPilot 对应 | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|
| **E1. 站内消息中心**（顶栏铃铛，未读数 + 下拉面板 + 查看全部） | 未读/已读两态、逐条已读、全部已读、点消息**跳到对象**、按项目筛（v3 才有 `/un-read/{projectId}`） | `/messages`（`pages/notifyInbox.tsx`，从顶栏铃铛进入；不包 `ProjectGate`，归属人是登录人） | 已有且更完备：`status` 页签 + **事件筛选**（词表 = 后端 `INBOX_EVENTS`，含只进盒子不可订阅的 `REPLY`，`:35-40`）+ 关键词 + 批量标记已读 + 批量删除 + **未读数单一来源**（`shared/inboxStore.ts`，每次写操作回读后端真数，不本地 -1 猜，`:13-14`）+ 深链 `deepLinkFor()` | 无 | — | — |
| **E2. 通知模板（逐事件模板正文）** | 每个事件一条可编辑模板（标题/正文模板），第三方渠道占绝大多数；`创建新通知` | `/settings` → 消息设置（订阅 = 对象 + 事件 + 渠道 + 接收人，**没有正文模板**） | **缺正文模板**：TP 的通知文案由 `messageText()` 前端现拼（`api/notifyInbox`，注释声明「文案由 `messageText()` 现拼，深链由 `deepLinkFor()` 给」），**用户改不了一个字**，也无法加自己的字段（如「执行人」「失败原因摘要」）。事件集合本身在 `INBOX_EVENTS` / `OBJECT_TYPES` 里是封闭词表，界面不可增删 | 通知正文模板（逐事件可编辑 + 变量占位符） | D645 | P2 |
| **E3. 事件词表的规模** | 五组分计 74 条通知模板（33+20+8+9+4，含第三方渠道专用） | TP `INBOX_EVENTS`（收件箱侧）+ 订阅侧 `OBJECT_TYPES` × 事件 | 事件面比 MS 小一个量级 —— 但 MS 的 74 条里第三方渠道专用占多数，**扣除后与 TP 同量级**；逐条枚举属于 E 域与本域交叉，**且两边词表不同构**（MS 是「模块 × 事件 × 渠道」笛卡尔积，TP 是「对象 × 事件」两轴 + 渠道正交），**硬映射会造出假缺口** → 本轮**主动不做**，判据见 §6 Q6 | 不占号（理由已给） | — |
| **E4. 定时任务通知** `notification/ScheduleTaskNotification.vue` | 定时任务跑完给谁发 | TP `/schedules`（`pages/schedules.tsx`）+ `schedule:task:*`；订阅侧 `notify-sub-object` 词表含计划/报告 | 已有（总纲 §2 已裁定「定时能力是通用调度器而非每模块一套端点」，通知也共用订阅面） | 无 | — | — |
| **E5. 通知渠道管理** | — | `/notify/channels`（`pages/notifyChannels.tsx` 706 行）：类型词表 `WEBHOOK`/`DINGTALK`/`WECOM`/`FEISHU`/`EMAIL`（`:76-80`）、行 ⋮ 编辑/删除、批量删除、**导出所选**、逐渠道「测试发送」回写 `last_send`（✓延迟 / ✗失败 + 错误原文） | **TP 侧存在三个第三方渠道档位**（钉钉/企微/飞书机器人），按业主第 1 条它们属「不做」范围 → 见 §5 清单第 6 条：这是**已存在**的实现，本台账不判缺口、不派删除任务，只把它标成「不在对齐范围，别拿它当已交付能力对外承诺」 | — | — | 不做 |


### F. 公共服务（平台治理 11 分区里的能力面）

| MS 页面 | MS 上的动作 | MS 权限 | TestPilot 对应 | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| **F1. 服务集成**（MS 无同名页；最接近的是 B4 的第三方页，不做） | — | — | `/integrations`（`settings/PlatformOpsTab.tsx:114-190` 的 `IntegrationsSection`）：`kind` 词表 = 后端 `platform_ops/models.py:24` 的 `INTEGRATION_KINDS = ("github","gitlab","gitee")`；列 = 名称 / 平台 / base_url / **令牌（只回显末 4 位，`has_token`）** / 启用 / 行 ⋮ 编辑·删除 | 已有。**「测试连通」不做**：`platform_ops/models.py:5-7` 明写理由（MS 那按钮要服务器主动打用户填的 URL = SSRF 面，做它得先开域名白名单 + 禁内网校验） | 无（缺连通测试是有安全依据的裁定，不是漏把手；若要做，前置是白名单方案，见 §6 Q7） | — | — |
| **F2. 资源池** `system/pool/TestResourcePool.vue`（846 行：三类节点池 APP/API/PERF，Master + Node 增删、启停、并发数、探活） | 新建/编辑/复制/删除 + 节点管理 + 可用性探测 | `SYSTEM_TEST_POOL:READ` | `/resource-pools`（`PlatformOpsTab.tsx:271-336` 的 `PoolsSection`）：列 = 名称 / 类型(`POOL_KINDS = api/ui/adb/local`) / **容量(1–1000)** / 说明 / 启用；行 ⋮ 编辑·删除 | **不是同一种东西**（业主口径：先看 models）。`platform_ops/models.py:8-9`：「`resource_pool` 只登记容量与启停；**调度器仍是一个 Celery worker**。有行不等于有消费者」；页面 desc 也把这句话说给用户（`pages/resourcePools.tsx:25`「填大它不会让任务跑得更快」）。所以 MS 的「节点池 + Master/Node + 探活」**在 TP 没有对应的物理实体** —— 补这套 = 先做分布式执行机，属独立工程，**不在界面复刻范围** | 无（不判缺；缺的是执行机集群本身，见 §6 Q1） | — | — |
| **F3. 插件管理** `system/plugin/PluginConfig.vue` + `JarConfig.vue` | **上传 jar** / 启停 / 删除 / 脚本查看 | `SYSTEM_PLUGIN:READ` | `/plugins`（`PlatformOpsTab.tsx:390+`）：名称 / `kind`(`PLUGIN_KINDS = protocol/assertion`) / 版本 / 说明 / 配置 JSON / 启用 | 上传 jar **裁定不做**（`platform_ops/models.py:10-12`：没有装载点，协议与断言硬编码在 `shared/assertions.py`）；登记表单字段已齐（kind 走后端词表，不在前端硬编码 ✓ —— 总纲 §2 给批次 1 的那条已满足） | 无 | — | 不做 |
| **F4. MCP 服务 / Skills**（MS 无） | — | — | `/settings/mcp`（`settings/McpTab.tsx`，位 `mcp:server:read/manage`）、`/settings/skills`（`SkillTab.tsx`，位 `skill:manage`） | TP 自有 Agent 扩展面 | 无 | — | — |
| **F5. 系统仪表盘** `SettingHome.vue:1-30`（**三枚计数**：系统用户数 / 工作空间数 / 项目数，一屏三行字） | 只有读数，无按钮 | `SYSTEM_*`（组件内 `hasPermissions` 分段控制 `:53-60`） | `/system/dashboard`（`settings/SystemDashboardTab.tsx:82-122`）：**三张卡**「平台资产」/「今日」/「渠道健康」+ 刷新 | TP 多于 MS（MS 只有 3 个数，TP 另有今日执行与渠道健康两卡）；数字全由 `GET /system/dashboard` 给，页面一个数不重算 | 无 | — | — |
| **F6. 任务中心 / 定时任务清单**（MS 无独立任务中心页；定时散在各模块 + `quartz` 管理） | — | — | `/task-center`（`pages/taskCenter.tsx` 623 行：运行/排队/停止/重跑 + **报告保留期清理**（预览 + 设天数 + 清理三件 `:398-438`）+ 通过率统计条）；`/schedules`（`pages/schedules.tsx` 6 档 `subject_type` 与后端 `SUBJECT_TYPES` 同尺 `:114-121`） | TP 独有整页；`schedule:task:*` 与 `task:center:{read,manage,run,stop}` 六位齐 | 无 | — | — |
| **F7. 模型 / LLM 配置**（MS 社区版无此页） | — | — | `/models`（`pages/modelConfig.tsx` 714 行，位 `model:cfg:{read,create,update,delete}` + `model:usage:read`） | TP 自有面；有「默认位 + 能力位 + 用量」三类，位面齐全 | 无对照物，不判缺口 → §6 Q2 | — | — |


## 2. 权限位逐条对账（实测，不猜）

**口径与复跑**：MS 侧权限串从 `web/.tmp/parity/ms-endpoints.md` 机械抽取
（`python web/scripts/parity/ms_endpoint_scan.py`，按权限前缀聚合动作后缀），本域 22 个前缀
（合计 300+ 端点标注）；TP 侧从 `@service(perm=…)` 静态扫描
（`python web/scripts/parity/tp_surface_scan.py` → `web/.tmp/parity/tp-surface.md`）。
本轮我另外**独立重跑了一遍交叉核对**，三个数与总纲一致并可复现：
**`@service` 643 个、权限位 236 枚（我这遍数到 237，多出的 1 枚是 `filelib/routes.py:29` 的
`FILE_CREATE_PERM = "file:file:create"` 常量——它走裸 router 所以 `@service` 扫不到，见下面「两处实测更正」②）、
不带权限的 `@service` 恰好 1 个（`analysis/services.py`，是 `perm=` 换行写法导致的扫描残差，不是真的裸服务）**。
**REGISTRY 只在 `create_app()` 之后才满** —— 所以只能静态扫；手写 python 探 `REGISTRY` 会拿到空的（踩过）。

| MS 权限前缀（端点数） | MS 动作后缀全集 | TestPilot 对应位 | 判定 |
|---|---|---|---|
| `SYSTEM_USER`（26） | READ / CREATE / DELETE / EDIT / **EDIT_PASSWORD** | `system:user:{read,create,update,disable}` | **等价**，两处不同：① MS 的 `EDIT` 与 `EDIT_PASSWORD` 是分开的两枚（改密要单独授权），TP 合并进 `system:user:update`（见 `UsersTab.tsx:415-435` 那个「编辑用户」弹窗：姓名 + 邮箱 + 可选新密码同一张表单）；② **TP 多一枚 `system:user:disable`**（启停单独授权，MS 的启停混在 EDIT 里）。**不判缺口**：合并比拆分更粗但不错位，拆细要动内置角色模板，属权限模型重构不属界面复刻 |
| `SYSTEM_WORKSPACE`（10） | READ / CREATE / DELETE / EDIT | `system:workspace:{read,create,update,delete}` + `system:workspace:member:manage` | **等价且 TP 多一枚成员管理位** |
| `SYSTEM_GROUP`（27） | READ / CREATE / DELETE / EDIT / **SETTING_PERMISSION** | `iam:role:{read,create,update,delete}`（作用域=项目；`role_perm_tree` 供矩阵数据源） | **界面等价，作用域缺档** → D634。MS 的 `SETTING_PERMISSION`（单独授权「能不能改这组的权限」）TP 没有独立位：能 `iam:role:update` 就能改权限集，两件事在同一枚位里 |
| `SYSTEM_SETTING`（17） | READ / EDIT | `system:info:{read,update}`（系统参数四键）+ `system:audit:read` | **部分**：READ/EDIT 形状一致。MS 这枚位罩着基本配置 + 邮件 + LDAP + 模块开关 + 显示 + 认证源六块，TP 只有基本配置有写手 → 模块开关缺界面 = **D631** |
| `SYSTEM_QUOTA`（8）/ `WORKSPACE_QUOTA`（4） | READ / EDIT | `system:workspace:quota:manage`（**一枚管读写**，`quota_default_get`/`update` + `workspace_quota_*` 六个服务共用） | **等价**（TP 读写不分家；`QuotaTab.tsx` 的行编辑门 `canEditRow` 用的就是这一枚）。配额项见 §6 Q3 |
| `SYSTEM_TEST_POOL`（6） | READ / CREATE / DELETE（**无 EDIT**，MS 只能删了重建） | `resource:pool:{read,create,update,delete}` | **TP 更全**（多 `update`）。执行机池本身不属界面复刻 → F2 |
| `SYSTEM_PLUGIN`（4） | READ / DEL / UPLOAD | `plugin:plugin:{read,create,update,delete}` | 位齐；`UPLOAD` **裁定不做**（§5 第 5 条） |
| `SYSTEM_OPERATING_LOG`（5）/ `WORKSPACE_OPERATING_LOG`（3）/ `PROJECT_OPERATING_LOG` | READ（三级各一枚） | **只有一枚 `system:audit:read`** | **缺作用域**：MS 三级各有位、三级各有页；TP 一页一位、按当前项目隐式定域 → **D632** |
| `WORKSPACE_USER`（10） | READ / CREATE / DELETE | `system:workspace:member:manage` | 等价（空间成员增删改并入管理位） |
| `WORKSPACE_PROJECT_MANAGER`（37，本域最大） | READ / CREATE / EDIT / DELETE / **ADD_USER** / **DELETE_USER** | `system:workspace:*` + `project:member:manage` + `project:{update,delete}` | 拆法不同但覆盖齐；「项目在工作空间之间移动」TP **有且是改归属**（`workspace_project_assign`，`iam/workspace_services.py:352-380`：`proj.workspace_id = ws.id`，非系统管理员不能抢别空间的项目，只从无空间进空间时计配额）→ 逐条核读过程见 §6 Q8，**不缺** |
| `WORKSPACE_PROJECT_ENVIRONMENT`（9） | READ / CREATE / DELETE / EDIT / **COPY** / **COPY_GROUP** / **IMPORT** / CREATE_GROUP / DELETE_GROUP | `env:config:{read,create,update,delete}` + `env:group:{read,create,update,delete}` | **缺 COPY / COPY_GROUP / IMPORT 三个动作位**（跨项目/跨空间复制环境与分组、环境导入）→ **D637** |
| `WORKSPACE_SERVICE`（5） | READ / EDIT | `integration:integration:{read,create,update,delete}` | **名字撞车、内容无关**：MS 那枚罩第三方平台凭据（不做），TP 罩自有 code 平台登记。位齐 |
| `PROJECT_USER`（14）/ `PROJECT_MANAGER`（7） | READ / CREATE / EDIT / DELETE / ADD_USER / DELETE_USER | `project:member:manage`（`routes.py:131-136` 手写路由 + `project_services.py:353` 的 `require_perm`） | 等价（增删改并入一枚管理位，与 MS 的 ADD_USER/DELETE_USER 分档是粗细之差） |
| `PROJECT_GROUP`（20） | READ / CREATE / DELETE / EDIT / SETTING_PERMISSION | `iam:role:*` | 等价（同 `SYSTEM_GROUP` 行） |
| `PROJECT_APP_MANAGER`（仅 1：`READ+EDIT`） | EDIT（**MS 连 READ 位都不给**，页面靠模块级 READ 兜） | `project:application:{read,update}` | **TP 更规整**（读写两位齐备，且 `settings.tsx:54-55` 的写门同时要求 `project:application:update` **与** `project:fake_error:create` 才给整块编辑权） |
| `PROJECT_TEMPLATE`（36） | READ / CUSTOM / CASE_TEMPLATE / ISSUE_TEMPLATE / API_TEMPLATE | `project:template:{read,create,update,delete}` | **等价**：MS 按「场景」切四枚位（一类模板一枚），TP 按「动作」切四枚位（读写改删各一枚）+ 场景走参数（`SCENES` 五档）。**类型缺 `richText` 是能力缺口不是权限缺口** → D642 |
| `PROJECT_CUSTOM_CODE`（6） | CREATE / DELETE / EDIT / **COPY** | `project:script:{read,create,update,delete}` | **缺 COPY** —— 已在总纲 §2 批次 0 的 **D673**（`public_script_copy`），界面把手随它（C10） |
| `PROJECT_ENVIRONMENT`（10） | READ / CREATE / DELETE / EDIT / COPY / COPY_GROUP / CREATE_GROUP / DELETE_GROUP / IMPORT / EDIT_GROUP | `env:config:*` + `env:group:*` | 同 `WORKSPACE_PROJECT_ENVIRONMENT` 行 → D637 |
| `PROJECT_FILE`（21） | READ / FILE / JAR / UPLOAD / MOVE / … | `file:file:{read,update,delete}` + `file:folder:{read,create,update,delete}` + `file:attachment:{read,create,delete}` + **`file:file:create`** | 等价（见下面「两处实测更正」②） |
| `PROJECT_MESSAGE`（4） | READ / EDIT / DELETE | `notify:subscription:{read,create,update,delete}` | **TP 更细**（四位 vs MS 三位）；另有平台级 `notify:channel:{read,create,update,delete}` 对应 MS 的 `SYSTEM_SETTING`（邮件） |
| `PROJECT_ENTERPRISE_REPORT` | （报表，xpack） | `analysis:{read,update}` | 不属本域；xpack 位见 §5 |

**两处实测更正（本轮扫出来的，都带出处）**：

① **`project:create` 这枚权限位不存在**，而 MS 有 `WORKSPACE_PROJECT_MANAGER:READ+CREATE`。
TP 的「新建项目」是**手写 router**：`app/modules/iam/routes.py:102` → `project_services.create_project`
（`project_services.py:137-159`），体内**只有同名 409 查重 + `_resolve_org_for_new_project` 的组织成员校验**
（`:162-176`，指定了组织才查成员资格；`organization_id=None` 时直接落默认组织，不查任何位）。
前端 `pages/projects.tsx:355` 的「新建项目」按钮**也没有权限门**（同页 `:284-285` 的归档/删除都是按行判位，
只有这一枚是无条件渲染）。`tests/test_projects.py:11-19` 钉的口径是「任意用户建项目 → 自己是
`PROJECT_ADMIN`」——**这是写下来的设计**（普通成员能开新项目），不是漏检。
本台账**不判它缺口**（MS 那枚位属于 MS 的三级权限模型，TP 的模型是「项目=个人可开的容器，权限在项目内生效」），
但把它记在这里防止下一个人当 bug 修：**要加位就得同时改 `routes.py`、`project_services.py`、
`pages/projects.tsx:355`、`tests/test_projects.py` 四处**。

② **`file:file:create` 是「裸 router 端点也要有权限位」的既有解法**（`filelib/routes.py:6` 的注释
明写「`file:file:create` 曾在树下不存在——上传住手写 router，`@service` 投影不到它」，`:39` 用一个
`NotImplementedError` 的空注册体只为把位投影进权限树，`:67` 才真 `ctx.require`）。
这条是**范本**：将来给项目 CRUD（①）或任何手写路由补位时照它做，别新造一套。
我这次全仓交叉扫（后端 `perm="…"` 全集 × 前端 `can(perms, "…")` 全集）的结果是
**前端引用 180 枚、后端 237 枚，前端引用而后端不存在的只有 2 个字符串，其中
`api:def:manage` 只出现在 `web/src/auth/perms.test.ts:76` 的一条负例断言里（故意拿一个不存在的位测拒绝逻辑）**
—— 也就是说**没有真实的悬空权限引用**。这个数值得留在台账里：它是「TP 权限位面是闭合的」这条判断的证据。


## 3. 缺口清单（按优先级）

计号规则：**本轮占用 D630–D646 共 17 号，连号、无跳段、无重号；D647–D669 本轮未用**
（域内还有余量，下一个可用号是 **D647**）。
号是按**走页顺序**（A→B→C→D→E→F 顺扫）发的，不是按优先级发的，所以 P0 是 D646 而不是 D630；
唯一破例是 **D646 本身**：它写在 §1 表格落盘之后，若插回 A9 段就得把 D633–D645 全体挪号，
而 §1 与 §2 表里那些 `见 D6xx` 的引用会跟着错位 —— 所以它**追加在号段末尾**，
不重排。**别按号段读优先级。**
P2 里凡标「并 Dx」的都不另占号（同一张表同一处改，拆开只会造成两次冲突）。

### P0（阻断主流程）— 1 条

**D646 · 审计页按项目筛，导致全部平台级写操作在唯一那页审计里看不见，而空态把「筛不到」解释成「没发生」**
- 机制（三段拼起来才是缺陷，单看任何一段都像设计）：
  ① `audit_log` 表**没有项目列** —— `audit/models.py` 全文只有
  id / ts / user_id / entry / action / target / ok / diff / ip，项目归属靠 `target` 列**约定成 project_id**；
  ② `target` 由路由包装层猜：`core/service.py:524` 的
  `target = str(merged.get("project_id") or "")` —— **入参与路径里都没有 `project_id` 的写服务，
  `target` 落空串**；
  ③ 界面**无条件**按当前项目筛：`pages/auditLogs.tsx:27` 的 `projectId={project!.id}`
  → `settings/AuditTab.tsx:52` 的 `project_id: projectId` → 后端当硬 `WHERE`
  （`audit/services.py:159-160`，`stmt.where(AuditLog.target == payload.project_id)`）。
- **实测规模**（探针 `backend/.tmp/parity_d_audit_probe.py`，纯 ast 扫源码、不连库，可复跑）：
  写类 / 破坏类 `@service` 共 **397** 个，其中 `http=None`（不开路由，不参与此事）**6** 个；
  路由上能取到 `project_id` 的 **336** 个；**取不到的 50 个**；另有 **5 个语义按项目但键名不是
  `project_id`**（`project_template_copy` 的 `source_project_id` + `target_project_id`、
  `org_project_assign` / `org_project_unassign` / `workspace_project_assign` /
  `workspace_project_unassign` 的 `target_project_id`）—— 这 5 个是**真错**：
  跨项目复制模板这件事在**源项目和目标项目两档筛选下都看不见**。
- 那 50 个的性质要分开说，别一锅端成「50 个 bug」：它们**绝大多数本来就是平台级**
  （`user_*` / `org_*` / `workspace_*` / `model_*` / `mcp_server_*` /
  `notify_channel_*` / `system_parameters_update` / `retention_set` /
  `quota_default_update` / `personal_*` / `password_change_self` / `skill_*`）。
  **它们不该被项目筛选命中，这部分是对的。** 问题在另一面：
  **`/system/audit-logs` 是 TP 唯一的一页审计**（实测 `AuditTab` 全站只有 `auditLogs.tsx:27`
  一个引用者），所以「管理员改了一台模型配置 / 建了一个用户 / 改了系统参数」这类事
  在 TP 的审计界面里**没有任何一屏能查到**。
- 为什么算 P0：`/system/audit-logs` 的页头（`auditLogs.tsx:37`）明写
  「**GET 不落审计，空列表说明这段时间没有写操作**」。在这套筛选下这句话是**错的**，
  而它给的是业主最依赖的那个结论（有没有人动过东西）。项目档位筛不到的时候，界面把
  「没查到」重新包装成「没发生」—— 与 §0-③「填了没人读」、口径纪律「拿不到总数不画数字」
  同族，且这里更糟：不是不画，是**画了一句反向的话**。审计是业主核查人与 Pilot 的镜子
  （`audit/services.py:136` 的注释原话「审计是业主核查 Pilot 的镜子」），镜子照不到一半的房间还报「房间是空的」。
- 修法（三个候选，**要先与业主裁定走哪条**，按侵入性从小到大）：
  (a) **只把界面诚实化**（纯界面、半天）：`AuditTab` 默认查全量、项目档位改成显式可选项，
  选中时在表上方如实标注「只显示带项目标记的记录」；同步改 `auditLogs.tsx:37` 的页头句 ——
  **这句是 `pageLayout` / 文案门盯的冻结文案吗？不是**（它不在 `pageCopyVocab` 管的「共 N 条」
  那类清单里），但仍要逐字改而不是顺手改写，因为 `AuditTab.test.tsx` 有 30+ 条用例盯着这页文案。
  (b) **补 project 列 + 迁移**（终态）：`audit_log` 加 `project_id` 列（带索引）+ 回填 +
  写入口**显式**收项目上下文而不是猜入参；那 5 个键名错位的服务同时受益。
  (c) **服务名 → 域前缀映射**在查询侧扩筛：`audit_list` 加 `action IN (...)`，零迁移，
  但要一张随新模块自动更新的映射表，且天然漏掉手写 router 端点（`iam/routes.py` 那批），
  我不推荐当终态。
  **推荐 (a) 先行 + (b) 收尾**。(a) 立刻止住误导，(b) 才是能下钻的前提（见 D633）。
  **不许**只改文案不改筛选默认值 —— 那等于把「筛不到」换个说法继续报成「没有」。
- TestPilot 改哪里：`web/src/settings/AuditTab.tsx`（筛选默认值 + 范围段控）+
  `web/src/pages/auditLogs.tsx:27,37` + `backend/app/modules/audit/{models,services}.py`（走 (b) 时）+
  `backend/app/core/service.py:524`（target 推导；`write_audit` 的 16 处显式调用点里
  `schedule/service.py` 那 11 处传的已是真 project_id，是对的，别一起改坏）。
- **撤回两条我第一遍拟在这里的 P0，未占号**（写成条目防止下一个人重新捞起）：
  ①「订阅对象只有三档、接口/场景/UI 用例订不到」——**不成立**：
  `web/src/api/notifySubscription.ts:55-59` 的 `OBJECT_TYPES` 就是三档，
  与 `notify/models.py:78` 的 `SUBSCRIPTION_OBJECT_TYPES` **逐字相等**（且
  `notify/models.py:83-89` 把 TEST_PLAN 只给三条事件的理由写得比我的判断更充分：
  计划状态是每请求现算的、没有落库状态列就没有状态事件）。**没有「建得出来却永不触发」的档位**，
  我原先以为的「下拉里有 disabled 的假档」也实测不存在（`NotifySubscriptionTab.tsx:185` 直接
  map `OBJECT_TYPES`，无 disabled 项）。
  ②「两个测试发送把手是假绿的」——**不成立**：`subscription_services.py:276-340` 的
  `notify_subscription_test_send` 是**真外呼**（逐渠道 `hooks._send_one`、逐渠道回
  `ok`/`latency_ms`/`error`、写 `last_send`），并且**主动复现了生产侧「解不出人就不发」**
  （`:312-320`：给每条渠道一条 `sent=False` + 原因，而不是发一条没有收件人的空消息），
  正文还强制加了 `TEST_BANNER`（`:273`）防止示例内容冒充真实事件。
  示例载荷（`_sample_items`）是**刻意的**，docstring 写清了理由（「载荷只能由服务端拼，
  否则这接口就成了往渠道截图里塞任意话的口子」）—— 那是安全设计，不是偷懒。

### P1（功能缺失）— 5 条

**D631 · 平台级模块开关（六档）**
- 缺什么：MS 系统参数设置第 4 页签 `MsModule.vue:7-46` 是**六个 `el-switch`**（工作台 / 测试跟踪 /
  接口测试 / UI 测试 / 性能测试 / 报表），改动即 `ModuleEvent.$emit(MODULE_CHANGE)` 全站生效
  （`update(kind)` `:106`）。TP 的应用开关只在**项目级**（`/settings` → 执行配置，
  写位 `project:application:update`，词表 `project_settings/models.py:15-39` 的 7 项），
  **没有「平台层强制关」这一档**：想全站停掉性能测试，只能一个一个项目去点，而且新项目出生自带默认开。
- 为什么算 P1 不是 P2：MS 用它做的是**运维级动作**（升级中关模块、按合同放行模块），
  项目级逐个点不是同一件事的慢版本，是另一件事 —— 管不住新建项目。
- TestPilot 改哪里：`platform_ops` 加一块平台级开关（键进 `SYSTEM_PARAMETER_KEYS` 同族或独立表）+
  `systemParameters.tsx` 新增一块 + `layout/navMenu.tsx` 的 `LEAF_APP` 判定叠一层平台档。
  **注意别做成「填了没人读」**：必须同时接到侧栏显隐与路由 `AppShell guard`，否则违反 §0-⑤。

**D632 · 审计日志：全平台 / 按项目两档 + 缺「操作类型」「操作对象」两个筛选项**
- 缺什么：①界面恒按当前项目筛（见 D646 的机制），**看不到跨项目全量**，而后端
  `audit_list` 的 `project_id` 是**可选**参数（`audit/services.py:106,150`）—— **界面比后端窄**；
  ②MS 有「操作类型 + 操作对象」两枚筛选（`OperatingLog.vue:12-88`），TP 的
  `settings/AuditTab.tsx:22-36` 只有 入口 / 结果 / 动作关键字 / 操作人 / 时间区间（多两枚更好的，
  少这两枚；动作关键字是自由文本，MS 的是**枚举下拉**，选错拼写不会有任何提示）。
- 为什么排 D646 之后：筛选项要加在一个**筛得准**的集合上才有意义（D646 是上游）。
  这条本身仍然要做：即便项目维度修好，MS 的「类型/对象」下拉在**审计动作有 643 个**的现实下
  比自由文本必填关键字可用得多。
- TestPilot 改哪里：`AuditTab.tsx` 加「范围」段控（当前项目 / 全平台，后者只在
  `system:audit:read` 下存在，本来后端就硬拦 `ctx.is_system_admin`，`services.py:141-144`）+
  动作分组下拉（分组数据源应是后端投影的服务名清单，不在前端硬编码词表）。

**D634 · 工作空间级自定义用户组与权限矩阵**
- 缺什么：MS 的用户组有 `SYSTEM_GROUP` / `WORKSPACE_GROUP` / `PROJECT_GROUP` **三级**，
  同一条矩阵（`EditPermission.vue`）复用三次。TP 只有**项目级**自定义角色有矩阵
  （`settings/RolesTab.tsx`，Tree 数据源是后端 `GET /role-perm-tree` = `REGISTRY.perm_points()`
  运行时投影，`:84`）；工作空间级只有**两档硬编码角色**
  `WORKSPACE_ROLES = (WORKSPACE_ADMIN, WORKSPACE_MEMBER)`（`iam/models.py:39`），
  空间成员下拉就这两项（`WorkspaceTab.tsx:344-372` 抽屉）。
- 后果：MS 能做到「某人只能在本空间加项目成员，不能建项目」；TP 只有「空间管理员」或「普通成员」，
  中间没有档位。**这是权限模型缺作用域**，不是少画一个下拉。
- TestPilot 改哪里：`iam` 加 `workspace_role`（对照现有 `CustomRole` 的 project 粒度，
  `project_services.py:355-359` 那段角色存在性校验是现成范本）+ `roles.py` 的内置模板 +
  `RolesTab.tsx` 加作用域切换 + `WorkspaceTab.tsx` 成员抽屉的角色下拉改读后端。
  工作量最大的一条 P1，但它是 B2/B3 两行缺口的共同根因。

**D642 · 自定义字段缺 `richText` 类型**
- 缺什么：MS 14 种字段类型（`framework/sdk-parent/frontend/src/utils/table-constants.js:5-20`
  `CUSTOM_FIELD_TYPE_OPTION`，逐项已复核），TP **13 种**。逐项对的结果写在 §1 C6，唯一缺的是 `richText`。
- **词表的真相在两处，不是一处**（这条决定工作量，别只改前端）：
  真值在**后端** `app/shared/custom_fields.py:27-30` 的 `FIELD_TYPES` 元组
  （`web/src/api/projectMeta.ts:1-3` 的头注自述「类型手写并逐字对齐 schemas.py，
  词表与 `backend/app/shared/custom_fields.py` 同源」—— 所以前端那份是**手抄镜像**，
  `projectMeta.ts:19-33` 的 13 项与后端逐字相同）。
  实测 `richText` / `rich_text` 在**全仓（`web/src` + `backend/app`）零命中** ——
  即这不是「后端有前端漏画」，是**整条链都没有这个类型**。
- 为什么算 P1 而不是 P2：缺陷与用例表单是**真读模板字段**的
  （`pages/defects.tsx:130,165,202,212` 走 `projectMetaApi.template` → `custom_fields`），
  缺这个类型 = 「描述里要有一段带格式的富文本、并且作为独立字段可筛可统计」这件事**没有出口**，
  只能塞进 `textarea`（纯文本，格式丢失）。
- TestPilot 改哪里（四处，缺一处就是假类型）：
  ① `backend/app/shared/custom_fields.py` 的 `FIELD_TYPES` + `FIELD_TYPE_LABELS`
  （注意旁边那两个集合：`OPTION_TYPES` 不含它是对的，`MULTI_TYPES` 也不含）；
  ② `app/modules/project_meta/schemas.py` 的校验（若有独立枚举镜像）；
  ③ `web/src/api/projectMeta.ts` 的 `FieldType` 联合类型 + `FIELD_TYPES`；
  ④ **表单渲染 + 列表列展示 + 筛选分支**三处分流（`defects.tsx` 与功能用例表单各一份，
  富文本控件复用站内已有的编辑器，别新造）。
  值存储不用动：`custom_fields.py` 头注定的是「值一律 JSON 存」，富文本就是一段 HTML 串，
  但**读侧要做净化**（渲染别人写的 HTML = XSS 面，这一条必须在验收里被看见）。

**D645 · 通知正文模板不可编辑（逐事件）**
- 缺什么：MS 每个事件一条可编辑模板（标题/正文），TP 的正文由**后端**
  `notify/template.py::render_object_event()` 现拼（收件箱展示那份另由前端
  `api/notifyInbox` 的 `messageText()` 拼 —— 两套渲染，见下面的更正），
  用户在「消息设置」里能配**收件人 / 渠道 / 事件**，**改不了一个字**，也无法加自己的字段。
- 为什么算 P1：订阅面已经把「谁在什么时候收到」做得比 MS 细（`NotifySubscriptionTab.tsx:196-208`
  的接收人分「按角色 / 项目成员」两组，行 ⋮ 还有预览与测试发送），
  唯独「收到的是句什么话」是死的 —— 而 MS 的整个消息设置页存在的理由就是最后这一项。
  另有一条工程性理由：正文有**后端 `template.py` 与前端 `messageText()` 两份**，
  两份的标签词表靠测试钉住逐字一致（`api/notifyInbox.ts:5-10` 的头注说明「`EVENT_LABEL` 只在
  `notifySubscription.ts` 存一份」）。引入用户可编辑模板时必须**同时收敛到一份**，
  否则用户改完模板，外呼正文与收件箱正文会开始漂移。
- TestPilot 改哪里：`notify/models.py` 加模板字段（或独立模板表）+ `template.py` 改为
  「有用户模板用用户的、没有用内置的」+ 渲染前先净化（**模板里不许出现能让渲染抛错的变量名**，
  `template.py` 的 `receiver_names` 口径就是为此而写）+ `NotifySubscriptionTab.tsx` 行 ⋮ 加「编辑正文」
  + 变量占位符词表 = `notify/models.py:101` 的 `RECEIVER_PLACEHOLDERS` 四枚，不在前端硬编码。

### P2（完备度）— 11 条

**D630 · 邮箱渠道缺 SSL/TLS 显式档** — MS `EmailSetting.vue:8-80` 有独立 SSL/TLS 开关；TP
`pages/notifyChannels.tsx:121-126` 按端口推断（「465 自动 SSL、其余 STARTTLS」只写在 placeholder 里），
遇到非标端口或强制 STARTTLS 的服务器**没有逃生口**。改 `notifyChannels.tsx` 的 EMAIL 表单 +
`notify/senders.py` 的 smtplib 分支（显式档优先于端口推断）。
（顺带记一句 TP 更强的地方，免得下一个人反向「对齐」回去：TP 的「测试发送」**真投一条出站邮件**
并回写 `last_send`（含延迟与错误原文），MS 的「测试连接」只连不投。）

**D633 · 审计行下钻到被操作的那条资源** — MS `OperatingLog.vue:241-256` 的 `clickResource` +
`getUrl(resource)` 让「名称」列直达用例/接口/缺陷详情；TP 的 `动作` 列是 mono 纯文本。
**这条我按 P2 而不是 P1 记**，理由要留档：TP 的 `audit_log.target` 现在**恒等于 project_id**
（`core/service.py:524`），拿它做下钻只能跳到项目首页，那不是下钻。要做出 MS 的效果，
前提是 D646 的 (b) 方案把 target 语义拆开（一列项目 + 一列资源），所以它是 D646 的下游，
单独提前做必然返工。改哪里：`AuditTab.tsx` 的 `动作`/新增 `对象` 列 + 一张「对象类型 → 路由」映射
（现成范本：`api/notifyInbox.ts:76-85` 的 `LINK_BY_OBJECT` + `deepLinkFor`，别再写第三份）。

**D635 · 权限树按菜单分组（现在按权限前缀分组）** — `RolesTab.tsx:42-50` 的 `leavesOnly` 明说
「父节点 key 是前缀族不是位」：236 枚位按前缀分，`api:def:*` 与 `api:case:*` 分属两个父节点，
而 MS 把它们归在同一行「接口测试」下（`EditPermission.vue` 的一级/二级菜单两列）。
信息量等价但**找位方式反直觉**：管理员按菜单找，系统按前缀排。
改 `role_perm_tree` 的投影（菜单分组元数据得有个来源 —— `ToolSpec` 上现无菜单字段，
可能要先给 `@service` 补一个可选的分组标注，属后端改动，不要在前端硬编码 236 枚位的归属）。

**D636 · 空间成员抽屉补批量入口 + 邮箱列 + 角色筛** — MS `WorkspaceMember.vue:14-40` 有勾选列 +
`ShowMoreBtn` 批量加人（受 `WORKSPACE_PROJECT_MANAGER:READ+ADD_USER`）与邮箱/手机列；
TP 的抽屉（`WorkspaceTab.tsx:344-372`）只能按账号**逐个**添加。
**批量能力其实已有，只是入口不在这页**：`/system/users` 的批量菜单 →
`settings/UserBatchAddModal.tsx:43` 的 `project|org|workspace` 三选一（候选逐行判权，
管不了的整条不给选）。所以这条的真实成本是**把已有组件接进抽屉**，不是新写批量。
角色档位受 D634 限制（现在只有两档可选），先做 D634 再做这里的角色筛选。

**D637 · 环境跨项目复制 / 环境组复制** — MS 权限位
`WORKSPACE_PROJECT_ENVIRONMENT:READ+COPY` / `+COPY_GROUP` / `+IMPORT` 三枚在 TP **完全没有对应位**
（TP 只有 `env:config:{read,create,update,delete}` + `env:group:{...}`，见 §2）。
界面侧因此也没有把手。改哪里：`env` 域加复制服务（+ 权限位）→ `/environments` 行 ⋮ + 组行 ⋮。

**D638 · 项目列表「成员数」可点开成员清单** — MS `MsProject.vue:15-80` 的成员列是链接（点开成员表）；
TP `pages/projects.tsx` 只是一个数字。小改：数字挂链接跳 `/settings` → 项目成员（带项目上下文），
或就地开只读抽屉。**别新建第三张成员表** —— 复用 `settings/MembersTab.tsx` 的只读形态。

**D639 · 新建项目弹窗缺「归属组织」选择器** — 后端 `ProjectIn` 收 `organization_id`
（`iam/schemas.py:197-201`），`project_services.py:162-176` 还会校验成员资格；
但**全仓前端 `organization_id` 零引用**（实测 grep 零命中）。后果：新建项目恒落默认组织，
要归到别的组织得先在 `/projects` 建、再去 `/orgs` 用 `orgApi.assignProject`
（`settings/OrgTab.tsx:211-215`）移一次 —— **两站地变成一步**。
改 `pages/projects.tsx:394-423` 的新建弹窗加一枚下拉（候选 = 我所属的组织；
`api/org.ts` 已有列表口）。同一条链的另一半：`tests/test_projects.py:11-19` 钉的是
「任意用户建项目 → 自己是 `PROJECT_ADMIN`」，加了组织选择器就要覆盖
「指定了我不属于的组织」这个分支（后端已经会拒，前端要把错误码翻成人话）。

**D640 · 缺「自定义编号规则」配置面** — MS 应用管理里的 `CASE_CUSTOM_NUM` /
`SCENARIO_CUSTOM_NUM` 是有界面的；TP **有发号器没有配置面**：`project:num:write` 只被
`project_meta/services.py:93` 的 `project_num_next` 用来发号，界面里没有「前缀 / 位数 / 起始值」
任何一项（实测 `/settings` 六个页签里找不到）。改哪里：`project_settings` 加编号规则（键与
`APPLICATIONS` 同族，注意 `models.py:16-24` 那条纪律 —— **每条新配置旁边要写真消费方**）+
`ProjectSettingsTab.tsx` 新增一块。

**D641 · 模板表单设计器的拖拽排序与就地调序** — MS `TestCaseTemplateEdit.vue:40` 引 `vuedraggable`，
左侧 `ext/TemplateComponentBar.vue` 组件栏可拖入、字段可拖动调序；TP 模板编辑是
「勾选字段加入 + `sort` 数字排序」（`settings/ProjectMetaTab.tsx`），改一次顺序要开弹窗改数字。
页签面 TP 反而更多（5 场景 vs MS 4，见 §1 C5）。改 `ProjectMetaTab.tsx` 的字段区
（站内已有画布依赖 `@xyflow/react`，但字段排序用不着图，用 antd 的可拖 table 或轻量 dnd 即可，
**别为排序引入新依赖**）。

**D643 · 公共脚本就地试运行 + 标签维度** — MS `CustomFunction.vue` 有 `FunctionRun.vue`
（就地跑一段脚本看返回值）与 `tags` 列/筛选，行内复制受 `PROJECT_CUSTOM_CODE:READ+COPY`；
TP `settings/ScriptsPanel.tsx` 只有 CRUD + 版本 + 启用（后两件 MS 没有）。
后果：脚本写错要跑到用例里才发现。缺 COPY 已记批次 0 的 **D673**（后端端点），本号只管界面：
行 ⋮ 加「试运行」（入参 + 返回展示，执行必须走 `execution` 里现成的沙箱路径，
**不许在设置页里直接 eval**）。标签与复制把手并到本号（同一张表同一处改）。

**D644 · API Key 临时停用 / 恢复（与不可逆的吊销分开）** — MS `ApiKeys.vue:36-44` 的 `status`
列是 ACTIVE/DISABLED 的 switch，**可停用后再启用**；TP `/me` → API Keys
（`pages/me.tsx:188-215`）只有终态「吊销」。后果：临时停一个 CI Key 只能吊销 + 重签 + 改 CI 配置。
改 `iam` 的 api key 服务加 `disable`/`enable`（+ 校验时认 DISABLED 状态）+ `me.tsx` 行内 switch。
**TP 两处更安全的地方别反向对齐**：明文只签发展示一次（MS 的 `showSecretKey` 随时可展开 =
一次泄露永久有效），且 TP 多「最近使用 / 过期」两列。

### 本轮不占号的判定（写下来防复捞）

- 用户列表的「来源 source」列（MS `User.vue:47`）—— TP 只有 `LOCAL` 一种来源，画一列恒等值
  是装饰不是信息；接认证源时再补（认证源本身见 §5）。
- 个人设置的「语言」与「手机」—— TP 前端是纯中文产品（无 i18n 轴）、用户模型没有 phone 字段且
  通知不发到手机。两条都不是界面漏画，见 §1 D2 与 §6 Q4。
- 「禁用用户即时失效会话」—— 无状态 JWT 决定的，改它等于引入会话表（独立工程），见 §6 Q5。
- 资源池的 Master/Node 与探活、插件 jar 上传、服务集成第三方页 —— 见 §5 与 §1 F1/F2/F3。

## 4. 跨域影响面（设置页里的东西被业务页消费）

本台账只管设置与权限面，但这些把手的**读者在别人的页面上**，改设置域时必须一起验：

| 设置域的把手 | 真读者在哪个域 | 影响 | 关联号 |
|---|---|---|---|
| `/settings` → 模板与字段（模板 + 自定义字段 + 5 场景） | B 域（接口/UI 用例表单）、跟踪域（功能用例）、缺陷页 | 字段类型缺 `richText` 是**跨域缺口**：设置侧加类型只是词表 + 编辑器，业务侧还要加**表单项渲染 + 列表列展示 + 筛选分支**三处（`pages/defects.tsx:130,165,202,212` 走 `projectMetaApi.template` → `custom_fields`，用例侧同形） | D642 |
| `/settings` → 执行配置的应用开关（7 档） | 侧栏菜单（`layout/navMenu.tsx` 的 `LEAF_APP`）、各业务页路由门 | **TP 比 MS 强**：关开关直接摘菜单叶子，不只是隐藏页签；所以加平台级开关（D631）时必须叠在**同一处判定**上，别新开一处判定造成两处漂移 | D631 |
| `/settings` → 执行配置的误报库 | 执行链（`project_settings/models.py:54-58` 声明的读者） | 词表与后端 pattern 同源（`fakeErrorVocab.test.ts` 对表），改词表就是改执行判定 | — |
| `/settings` → 执行配置的公共脚本 | 场景 / 接口用例的断言与前后置 | 「就地试运行」（D643）必须走 `execution` 现成沙箱；**设置页里直接 eval = 新开 RCE 面** | D643 |
| `/environments`（项目设置域的环境 + 环境组） | 接口执行 / UI 执行 / Mock 取请求域名与变量 | 「跨项目复制环境」（D637）是**数据安全动作**：复制过去的是含凭据的配置文件，落点项目的可见范围与源项目不同 → 要按目标项目重新判权，不是复制完就完 | D637 |
| `/settings` → 消息设置（订阅） + `/notify/channels`（渠道） | 缺陷 / 功能用例 / 测试计划的**全部写操作**（`object_event` 的 12 个发射点）；执行链的 run 终态与报告通知（`notify/hooks.py` 两条腿） | 这里是本域**唯一会主动往站外发东西**的地方：改渲染或改解人逻辑，受影响的是三个业务域的每一次写操作，而失败是**静默**的（`subscription_hooks` 口径 ⑤「通知失败不改写『已保存』」，回执不回传业务） | D645 |
| `/settings` → 角色（权限矩阵） + 内置角色模板 | **全站**每一枚按钮的显隐 | 权限模型加作用域（D634）要同时动 `iam/roles.py` 的四条内置模板与 `_project_scoped` 的 `-system:*` 拒绝；`audit/services.py:141-144` 那层「必须是系统管理员身份」的硬门**不许**被新的空间级角色绕过 | D634 |
| `/me` → API Keys | Agent / MCP 入口的鉴权 | 「停用」不是界面开关就完事：签发校验（`iam` 的 api key 校验路径）必须认 DISABLED，否则钮是假的 | D644 |
| `/system/audit-logs` | 无下游（唯一读者是人眼），但它是**业主核查 Pilot 的镜子**（`audit/services.py:136` 注释原话） | 筛选范围一改，`AuditTab.test.tsx` 30+ 条用例与页头那句冻结文案要同步 | D646 |
| `/settings/system-parameters` 的 `site_url` | 分享链接 + Mock 地址拼装（页面 `:114-126` 的效果预览就是这两处） | `prometheus_url` / `selenium_grid_url` **存了不生效**是已裁定的诚实状态（页面自述 + 有测试钉住），不许为了让它「看起来有用」而删掉那句说明 | — |

## 5. 已裁定不做清单（不占 D 号，写死防复捞）

判据来自总纲 §1 三条业主裁定 + §2 的剔除清单。每一条都写「它是什么 + 谁裁的 + 在哪能看到我确认过它」，
这样下一个人不必重新论证一遍。**这 12 条都在 MS 的系统设置/项目设置界面里真实存在**，
所以它们是**很容易被重新捞成「TP 少了一页」**的东西。

1. **认证源（LDAP / CAS / OAuth2 / 网关认证）** —— MS 系统参数设置第 3 页签 `LdapSetting.vue`
   与第 6 页签 `MxAuth.vue`（后者还叠 `hasLicense()`）。总纲 §1-1 点名「认证源（LDAP/CAS/OAuth2/网关）不做」。
   连带影响本台账的两处判定已按此收敛：用户列表的「来源 source」列（TP 恒 `LOCAL`）、
   登录页的第三方快捷登录（`pages/login.tsx:55-65` 只有账号 + 密码）。
2. **第三方通知渠道（钉钉 / 企微 / 飞书机器人）** —— 总纲 §1-1「第三方通知渠道不做」。
   ⚠ **本条特殊**：TP 侧**已经存在**这三档（`pages/notifyChannels.tsx:73-79` 的类型词表含
   `DINGTALK`/`WECOM`/`FEISHU`，`notify/senders.py` 用 httpx 真 POST，`trust_env=False`）。
   本台账**不判缺口、不派删除任务**（删掉是删已交付能力，属业主动作），
   只登记一句：**这三档不在对齐范围内，别拿它当「已对齐 MS」的证据对外承诺**。
3. **MS 的「服务集成」页**（`workspace/integration/ServiceIntegration.vue`：TAPD / Azure DevOps /
   Jira / Jenkins 凭据） —— 总纲 §1-1 + §1 的「注意区分自有功能」。**整页不做**。
   名字撞车要说清楚：TP 的 `/integrations`（`platform_ops` 的 `integration_*`，
   kind = `github`/`gitlab`/`gitee`）是**自有 code 平台凭据登记**，总纲 §1 明确点名它**不是**第三方集成，
   所以「MS 有服务集成页、TP 有 /integrations」这组对照**成立与否按内容判**，已判：内容无关（§1 B4）。
4. **第三方缺陷双向同步（Jira / 禅道 / Tapd / azure-devops / 飞书项目）** —— 总纲 §1-1。
   连带：**项目新建弹窗里那几个第三方模板下拉**（`EditProject.vue:7-70` 的第三方平台 + 第三方模板字段）
   一并「不做」。§1 C1 那条已核对清楚：TP 不缺的是**模板绑定**（用「设默认 + 表单里的模板下拉」两件事覆盖），
   别把第三方的部分误当模板缺失。
5. **插件包上传（jar）** —— 总纲 §2 已把 D680 划入剔除清单。源码依据也在：
   `platform_ops/models.py:10-12` 明写「没有装载点，协议与断言硬编码在 `shared/assertions.py`」。
   TP 的 `/plugins` 是**登记表**（kind 走后端 `PLUGIN_KINDS` 词表），不是装载器。
6. **Jenkins 集成**（MS 工作空间服务集成下的 Jenkins + 4 条 Jenkins 通知模板） —— 总纲 §1-1。
   连带 E3 的 74 条通知模板里那 4 条 Jenkins 专用不参与事件数对比。
7. **代码库同步（GitLab / SVN）** —— 总纲 §1-1「代码库同步不做」。
   ⚠ 别和 TP 的 `/integrations`（github/gitlab/gitee **凭据登记**）混成一条：登记凭据是有的，
   「从 GitLab 拉用例/回推」这条链不做。
8. **`v-xpack` 企业版特性**（本域内命中四处）：界面显示设置 `MxDisplay.vue`、认证源
   `MxAuth.vue`、许可证上传 `MxLicense.vue`、企业报表 `PROJECT_ENTERPRISE_REPORT` 族 ——
   总纲 §1-1「`v-xpack` 同样不做（MS 前端 `removeChild`，社区版本来就不显示）」。
   注意**区分两种隐藏**：MS 的 xpack 位在 `EditPermission.vue:140-143` 是从 `tableData` 里
   `splice` 掉（社区版真拿不到），不是置灰 —— 所以「社区版看不到」不等于「功能存在但被藏」。
9. **Kafka / Prometheus 数据源**（MS 系统参数里的 Prometheus 地址在 MS 侧是有读者的：
   性能测试实时监控） —— 属第三方基础设施集成。TP 的 `prometheus_url` **存了不生效**是
   已裁定的诚实状态（`systemParameters.tsx:28-33` + 钉住它的测试），按 §0-⑤ 记在 §6 而不是判缺口。
10. **执行机集群（MS 测试资源池的 APP/API/PERF 三类节点 + Master/Node + 探活）** ——
    这不是第三方，但**不属界面复刻**：`platform_ops/models.py:8-9` 定性为
    「`resource_pool` 只登记容量与启停，调度器仍是一个 Celery worker，有行不等于有消费者」。
    补 MS 那套 = 先做分布式执行机，是独立工程；§1 F2 已按此判「不判缺」。
11. **多语言 / i18n**（MS 个人设置的语言页签、全站三语） —— 未在业主裁定里，但 TP 是**纯中文产品**
    （业务语言中文是仓库级口径，见 `CLAUDE.md`），补 i18n 与本域所有文案门（`pageCopyVocab` /
    `pageLayout` 的冻结文案）正面冲突。按「不做」处理并在此留痕，若业主改口径需**整域重审**。
12. **站内信之外的 IM 深链**（企微/钉钉卡片回跳、免登） —— 跟随第 2 条，第三方，不做。

## 6. 疑点与不可证项

标「不可证」的意思是：**我在这一轮的证据面上得不出结论**，不是「我猜有问题」。
每条都写「缺哪份证据 + 谁能答」，别把它当缺陷派出去。

- **Q1 · `/resource-pools` 这张登记表现在有没有任何读者？—— 已结案（本轮实测）**
  结果分三层，**不是「零读者」，也不是「有用」**：
  ① `capacity` 列（就是那个 1–1000 的容量输入）**全仓零读者** ——
  `grep -rn "capacity" backend/app --include=*.py` 在 `platform_ops` 自己的 CRUD 之外**零命中**，
  执行链（`app/modules/execution/`）与 `app/worker.py` 里 `resource_pool` / `ResourcePool`
  **一次都不出现**（实测）。所以页面那句「填大它不会让任务跑得更快」（`pages/resourcePools.tsx:25`）
  不是谦辞，是**事实陈述**，且有 `systemParameters.tsx:28-33` 那族「存了不生效」的同类先例与钉住它的测试。
  ② 但**行本身有读者**：`resource_pool` 是配额的一格（`iam/quota_services.py:42,118,133`
  把它计入用量），且创建入口**已接线**（`shared/quota_gate.py:9-12` 明写
  「缺的那三格现已全部接线（… resource_pool 1 处 = create）」）。
  ③ `testplan/models.py:441-449` 的 `run_info` 快照里预留了 `resource_pool_id`，
  **注释自述「本期恒为 null（计划 §10.1 第 1、2 条裁定『不做』），列先留形」**。
  结论：这是一处**已如实告知**的空档，不是假门（假门的定义是「能设能显示还声称在拦」，
  见 `quota_gate.py:9-11` 自己给的例子）。按 §0-⑤ 留在 §6，**不判 D 号**。
  真要它有读者 = 做执行机调度，即 §5-10 那条，不在界面复刻范围。
- **Q2 · 自有面（模型配置 / MCP / Skills / 组织 / 版本视图 / 任务中心）的完备度按什么审？**
  本台账的对账物是 MS，这些页**没有 MS 对照物**，硬凑对照等于编造缺口。
  我按「位面是否闭合、词表是否来自后端、有没有假门」三条扫过（都过关，见 §1 F4/F6/F7 与 B1），
  但「一个模型配置页该有哪些把手」需要**业主的产品口径**（例如：需不需要模型路由/灰度、
  用量要不要按人拆）。缺的证据：产品需求，不是源码。
- **Q3 · 配额项与 MS 是否同尺？**
  MS 的 `Quota` 域字段（`framework/sdk-parent/domain/src/main/java/io/metersphere/base/domain/Quota.java`）
  是 `api / performance / maxThreads / duration / resourcePool / member / project / vumTotal / vumUsed`；
  TP 侧 `web/src/api/workspaces.ts:91-115` 是 `QUOTA_KEYS` 5 项 + `QUOTA_MODULES` 5 项。
  **形状不同**（MS 有 `vum*` 云资源与 `resourcePool` 绑定，TP 没有，因为 TP 不做云 VUM 也不做执行机池）。
  我没有逐格比数值语义（`project` 在 TP 指项目数还是在 TP 语义下压根没意义）。
  缺的证据：产品口径「TP 要限哪几件事」。谁能答：业主。
- **Q4 · 个人设置为缺姓名/邮箱之外的东西是模型缺字段还是界面漏画？**
  已证：TP `pages/me.tsx:127-140` 只放 `me-name` + `me-email`，用户模型没有 phone 字段
  （`iam` 侧的列我扫过），通知也不发到手机 → **不是漏画**。语言轴见 §5-11。
  仍不可证的：MS 的「手机」有真实用途（MFA / 短信通知在 v3 才有，v2.10 社区版仅展示），
  所以这大概率**永远不做**，但我没有 MS v2.10 里 phone 字段的**用途清单**，
  不敢写成「无用途」。谁能答：需要 MS 后端源码逐处 `getPhone()` 的引用清点。
- **Q5 · 「禁用用户即失效会话」要不要做？**
  已证机制：access 是无状态 JWT，服务端**没有会话登记表**可失效
  （`me.tsx:222-225` 已把这件事写给用户看：改密不吊销已签发的 JWT 与 API Key）。
  做它 = 引入会话表 + 每次请求查表，是**安全模型变更**不是界面复刻。
  缺的证据：业主对「禁用后最长 N 小时仍能调用」的容忍度（N = access 有效期 2h，
  `backend/app/core/config.py:60-62`）。谁能答：业主。
- **Q6 · 事件词表的逐条对齐（74 条 vs TP 的封闭词表）**
  MS 五组分计 74 条（33+20+8+9+4，实站实录 `ms-live-walkthrough.md:173-179`），
  其中第三方渠道与 Jenkins 专用占多数；TP 侧是 `notify/models.py:56` 的 5 个事件 ×
  3 类对象（`SUBSCRIPTION_EVENTS_BY_OBJECT` 里 TEST_PLAN 只有 3 条）= **13 个可订组合**
  + `INBOX_ONLY_EVENTS`（`REPLY` / `RUN_FINISHED`）2 条只进盒子。
  **我不做逐条映射**：MS 的 74 条是按「模块 × 事件 × 渠道」铺开的笛卡尔积，
  TP 是「对象 × 事件」两轴 + 渠道正交，**不同构，硬映射会造出一堆假缺口**（例如把
  「接口用例执行失败-钉钉」映射成 TP 的一个缺失事件）。缺的证据：一个愿意接受
  「TP 的事件粒度比 MS 粗是设计」这个结论的验收口径。谁能答：业主 + B/E 域台账。
- **Q7 · 「服务集成的连通性测试」要不要开白名单做？**
  已证：`platform_ops/models.py:5-7` 明写不做 SSRF 面的理由。若将来要做，
  前置是**域名白名单 + 禁内网解析**，且这条裁定得写进 `platform_ops` 而不是散在注释里。
- **Q8 · 「项目在不同工作空间之间移动」TP 到底支持不支持？—— 已结案：支持，是移动不是授权**
  `iam/workspace_services.py:352-380`（`workspace_project_assign`）就是**改归属**：
  `proj.workspace_id = ws.id`（`:376`），单列 → 一个项目同一时刻只属于一个空间；
  描述行自己写明「**不改变项目成员与数据权限**」（`:353`），也就是它只挪归档位置，
  不动可见人；非系统管理员**不能把别的空间的项目抢过来**（`:367-370` 的 409
  `project_in_other_workspace`，注释还交代了先判归属再判配额的顺序理由）；
  只在「从无空间 → 进空间」时计项目数配额（`:371-375`，换空间不重复计数）。
  组织级同形（`org_project_assign` / `org_project_unassign`）。**所以 MS 的
  `WORKSPACE_PROJECT_MANAGER` 那族「移动项目」不缺**，§2 对应行已按此改口。
  顺带留下的副产品：正是这两个服务的入参叫 `target_project_id` 而不是 `project_id`，
  让我扫出了 D646 里那 5 个「语义按项目但审计筛不到」的服务。
- **Q9 · 若将来要开 `API_CASE` / `SCENARIO` / `UI_CASE` 三类订阅对象，接收人从哪解？**
  （这是在回答一个**尚未提出的问题**，别当成缺口派出去。）
  已知：`notify/subscription_hooks.py` 的分叉只有两处认识「有哪些对象」
  （`_FOLLOWER_SQL` 关注人表、`_ASSIGNEE_KEY` 承办人列），且文件头注已写好漏改的后果。
  `api_test/services.py:1435` 的 `api_case_toggle_favorite` 说明接口用例**有收藏人**可当关注人；
  场景与 UI 用例**有没有等价的表我不知道**。谁能答：B 域台账或直接扫 `ui_test` / `scenario` 的模型。
- **Q10 · `platformEntries.tsx` 逐条照抄各页的读门谓词 —— 已有门，但只钉住 11 枚里的 1 枚**
  （**本轮修正**：我第一遍写的是「没有任何测试钉住两侧一致」，**错了**，实测有。）
  已存在的门：`web/src/layout/shell.test.tsx:427-450`「谓词同源：入口画不画与那一页自己的门
  同真同假（资源池）」—— 它**双向**量（可读 → 入口画 + 那页不喊没权限；不可读 → 入口不画 +
  那页自己说没权限），注释还写明「只量『可读』那一半的话，把 `read` 写成 `() => true` 也不会红」，
  是同真同假不变量的正确写法（`:421-426`）。另有 `:321-332` 钉住四段分组与 11 枚成员清单。
  **缺的部分**：这条不变量**只对 `resource-pools` 一枚成立**，其余 **10 枚**
  （models / integrations / plugins / mcp / skills / notify-channels / system-parameters /
  audit-logs / system-dashboard / version-view）**两侧的谓词各写一份而无人对账** ——
  有人改了某页的门而没改 `platformEntries.tsx` 的 `read`，就得到假门（画了点进去 locked）
  或藏能力（那页其实可读却不见入口），且**测试全绿**。
  性质：**已有正确范本、缺覆盖率**，属前端工程卫生而不是 MS 对账缺口，所以我**没给它 D 号**。
  建议动作（约 20 行，可挂进本域任意一条界面任务）：把 `shell.test.tsx` 那条 `it` 做成
  `PLATFORM_PATHS.forEach(...)` 的参数化用例，逐枚喂「含该页读位 / 不含」两份 perms。
  ⚠ 做之前要先确认每枚的读位都能从该页源码里取到（`version-view` 与 `system-dashboard`
  这类整页 locked 的页有 `data-testid` 可断言，个别页可能要先补 testid —— 那属正常补测）。
- **Q11 · 后端场景词表 6 项、前端 5 项 —— 已结案：不是漂移，别去「补平」**
  实测：`app/shared/custom_fields.py:16` 的 `SCENES` 是 **6** 项
  （`functional / bug / api / ui / test_plan / case_review`），
  而 `web/src/api/projectMeta.ts:7-13` 的 `SCENES` 是 **5** 项（无 `case_review`），
  `settings/ProjectMetaTab.tsx:472` 用它 map 出 5 个页签。
  **这个差是对的**：`case_review` 在 `custom_fields.py` 里**只为发号服务存在** ——
  唯一的用法是 `review/services.py:86` 给 `project_num_next` 传 `scene="case_review"`
  （写 `num_sequence` 表取评审编号），**没有任何地方按 `scene="case_review"` 查模板或字段**（实测 grep）。
  所以设置页**不该**有第 6 个页签：加上去就是「建得出模板却没人读」的假页签
  （§0-⑤ 的镜像形状：那边的错是「填了没人读」，这里的错是「为了数字对齐而开一个没人读的面」）。
  记在这里的原因：6≠5 是下一个做这个对账的人**必然会发现并很可能顺手「修掉」**的东西，
  而它一修就红不了、只会多一个假页签。真要闭合，做法是**把「模板场景」与「发号场景」拆成两份词表**
  （现在 `project_meta/schemas.py:11` 的 `_SCENE_PATTERN` 同时管着模板与 `NumNextIn.scene`，
  两者共用一份元组就是这次差点误判的根因）。
