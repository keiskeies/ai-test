# 缺口台账 B —— 接口测试 + UI 测试（逐页逐按钮）

> 总纲与裁定：[`2026-12-15-ms-parity-gap-ledger.md`](2026-12-15-ms-parity-gap-ledger.md)
> 对照物：`web/.tmp/inv-ms-fe-api-ui.md`（MS `api-test/frontend/src/**` 逐页清点）+
> `web/.tmp/ms-live-walkthrough.md`（192.168.1.5:18000 实站）—— 这两份是本轮调研的**工作稿**，
> 在 gitignore 目录里，散会即失；本台账已把用到的结论连 `文件:行` 一起搬进来，
> **判据以本台账正文为准，不要去找上面那两个路径**。
> 现状物：`web/.tmp/parity/tp-pages.md`（由 `web/scripts/parity/tp_pages_scan.py` 生成，可复跑）
> + 逐个 `web/src/pages/*.tsx` 源码核读（机器扫的清单只当索引，按钮存在性一律回源码确认）
> 后端缺口底座：`web/scripts/parity/gap_matrix.py` 的机械判定（本台账只为其配界面动作，
> 不重复报同一条能力缺口 —— 接口报告删除 D672 / 接口用例复制 D671 / UI 元素复制 D677 /
> UI 用例复制 D678 / UI 用例导入导出 D679 / 文件库批量 D681 已在总纲 §2，此处只配把手）
> D 号域：**D510–D549**（接口测试 + UI 测试全链）。第三方一律 `不做`、不分配 D 号。
>
> **两条本域特有的前提**（写在这里免得逐条重复）：
>
> 1. **MS 的 `ui-test` 模块没有前端源码**。`D:/item/metersphere/ui-test/frontend/` 下只有
>    `pom.xml` + `prebuilt/`（webpack 产物），`git ls-files ui-test/frontend` 121 个文件全是产物；
>    `pom.xml` 自己写明「Vue 源码未随制品发布」，逐个 `.js.map` 的 `sources` 只含第三方库。
>    所以 UI 测试一侧的 MS 判据只能来自三处**可核证的替代证据**：路由表与接口路径与权限串与
>    i18n key 在压缩产物里是明文（`prebuilt/js/ui-index.d77e36a9.js`）、
>    `ui-test/backend/**/…Controller.java`、`ui-test/backend/src/main/resources/permission.json`。
>    **按钮 DOM 顺序、中文文案、抽屉分节字段、空态文案 —— 在 MS 侧不可证**，
>    涉及处一律明写「MS 未发现」并说明这对补法的影响（按自有完备度补，不许声称「MS 有」）。
> 2. **业主裁定 3**：UI 脚本用**自有格式**，不要求对齐 MS 的 STEP-SCENARIO 结构，
>    对齐的是**能力**（命令类型覆盖、元素复用、失败重试、截图）。「格式不同」不是缺口。

## 1. 逐页对账表

| MS 页面/页签 | MS 上的动作（按钮级，逐个列） | TestPilot 对应页 | 现状 | 缺口 | D 号 | 优先级 | 备注 |
|---|---|---|---|---|---|---|---|
| **A. 接口首页** `#/api/home` | 版本下拉（整行 `hasLicense()` 才渲染） | `/api-home` 时间窗档位 1/7/30/90 | 已有等价轴（时间窗） | 无 | — | — | MS 那枚是 xpack，不做；TP 用时间窗换它 |
| 同上 | 四张卡（接口 / 接口用例 / 场景 / 场景定时），每卡 总数 + 本周新增 + 误报 + 若干 HoverCard | `/api-home` 计数条 `apihome-counts` + 三段 note | 数字面已有（同源口径） | 首页零下钻 | D510 | P1 | MS `ApiHome.vue` 每张卡的每个数字都是 `window.open` 带 `dataSelectRange` 的深链（`covered`/`notCovered`/`executedCount`/`unexecuteCount`/`executionPassCount`/`createdInWeek`/`fakeErrorCount`）；TP `apiHome.tsx` 全文只有两枚把手：`:88` 刷新、`:157` 去接口管理 |
| 同上 | 覆盖率 HoverCard 按协议分档（HTTP/DUBBO/TCP/SQL 各给「已覆盖 / 未覆盖」两个链接） | 无分协议覆盖 | 缺 | 首页按协议分档的覆盖率与下钻 | D511 | P2 | 依赖 D513（协议筛选器）先落地，否则点进去筛不出来 |
| 同上 | 整宽表 A `UpdatedApiList`（列 ID/名称/状态/路径/更新时间/用例数/场景数，行点进详情） | `apihome-recent-table`（名称/方法/路径/更新时间） | 形状更薄 | 无 | — | — | TP 后端 `_RECENT_LIMIT=50` 有真源，页脚如实报数；缺的用例数/场景数列属自有增强，不判 MS 面缺口 |
| 同上 | 整宽表 B `ScheduleTaskList`：列 序号/名称/任务组/运行规则/**状态（内联 `el-switch`，`closeTaskConfirm` 二次确认）**/下次执行时间/创建人 | 无此表（定时只在 `/schedules` 任务中心） | 缺「跑着的定时」在首页可见可关 | 首页「启用中的定时任务」表（含就地开关） | D512 | P2 | 与跟踪域 D583 是同一根把手的两个面（跟踪首页 + 接口首页共用一张表实现）；TP 读侧要新聚合 slice，写侧 `POST /schedules/{id}/enable` 已有 |
| **B. 接口定义列表** `#/api/definition` | 左侧协议下拉 `HTTP / TCP / SQL / DUBBO`（切协议 = 换模块树 + 换列表 + 换筛选项，localStorage 记各协议上次选中模块） | `/api` 无协议选择器 | **筛选轴存在但没有把手**：`api.tsx:358/366/436/462` 一路有 `protocol` 状态并打进 `?protocol=`，`filterProtocol` 唯一写入口是 `:821` 编辑器协议切换时的附带副作用，工具栏里没有协议下拉 | 接口列表协议筛选器（含按协议分模块树） | D513 | P1 | 后端 `GET /api-protocols` 已给词表（`api/protocols.ts:32`，含 `enabled` 位），`api:def` 列表已吃 `protocol` 参数 —— **只差一枚下拉**，是本页最便宜的一条 P1；MS 侧协议还决定列名（TCP 下 method 列改叫「协议」）与「接口文档」页签显隐（仅 HTTP） |
| 同上 | 模块树（每模块计数 + 回收站入口带条数） | `api-tree-drawer-open` → `ModuleTree` 抽屉 | 已有 | 无 | — | — | TP 模块树在抽屉里而非左栏常驻，形状不同；树本身能建/改名/删（`ui:module:*` 同族权限） |
| 同上 | 头部命令：创建接口 / 快捷调试 / 定时同步 / 导入 / 导出（MeterSphere 格式、Swagger3 格式） | `api-new` / `api-more`(导入·全量导出) / `api-doc-view` | 缺「快捷调试」把手、「定时同步」把手、导出格式二选一 | 见 D514 / D515 / D521 | — | — | 「定时同步」在 TP 是一等页 `/api-sync-sources`（G15），不缺能力缺跳转把手 |
| 同上 | 批量条：批量删除 / 批量编辑 / 批量移动 / 批量复制 / 复制版本数据(xpack) / 生成依赖关系图 | 行首竖排 ⋮ 批量菜单（`api.tsx:1443-1470`，`api-batch-bar`）：导出选中 / 批量移动 / 批量编辑 / 批量回收 / 批量恢复 | 缺 **批量复制**、缺 **生成依赖关系图**；「批量删除」= TP「批量回收」(软删，更保守) | 接口批量复制；依赖关系图 | D516 / D517 | P1 / P2 | **行内复制已完成，此处的缺口只剩「批量」这一半**：后端 `api_definition_copy`（D670，`c748254`）+ 行内把手（`67ca8e9`）都已落地，`api.tsx:1134 submitCopy` 是现成调用点、`:1421` 是现成的单项声明，批量只差往 `apiBatchMenu`（`:1443`）的 `items` 里多 push 一项并循环调用 —— 纯把手活，P1 定级理由不变。**落地形态是往那个竖排 ⋮ 菜单里加一项，不是加一条批量条**：`product.contract.test.ts:196-202` 钉着「列表页不许再出现 BulkBar」（`AGENTS.md:80` 那句「批量条统一 `ui/BulkBar.tsx`」已过期，以契约测试为准，见 §5 Q7） |
| 同上 | 行内图标：执行 `RUN` / 编辑 `EDIT_API` / 删除 `DELETE_API` / 复制 `COPY_API` | `RowActions testId="api-row-actions"`（`api.tsx:1407-1428`）：主「详情」+ ⋮「复制」「回收」（回收站态：恢复 / 彻底删除） | **行内复制已完成**（`67ca8e9` + `2fd9b9e`：`api-copy` 在 `:1421`，受 `canCreate` 门控、回收站行不给，弹窗三件 `api-copy-ok/-name/-module` 在 `:2010/:2018/:2024`）；行内**执行**仍缺；行内编辑只在详情内 | 接口行内执行把手 | D518 | P2 | D518 原判的「缺行内复制」这一半已兑现，号**留给仍成立的那一半**：MS 行首有独立 `RUN` 图标，TP 跑一条接口必须先开详情再点 `detail-run`（多一个抽屉）。「编辑」经详情 `detail-edit` 可达，不判缺口。**定级由 P1 降 P2** —— 原 P1 的理由是「后端做完了界面零把手」的纯浪费，那半句随复制落地消失；剩下的只是少一次抽屉 |
| 同上 | 行内 `⋯`：查看引用 / 查看 CASE | 详情抽屉页签 `detail-tab-refs`(场景引用) / `detail-tab-case`(用例) | 已有（多两个页签） | 无 | — | — | TP 详情比 MS 多 MOCK / 变更记录 / 依赖关系三面 |
| 同上 | 列：ID/名称/状态/方法/负责人/路径/标签/版本/更新时间/创建时间/用例数/用例执行结果/用例通过率/描述 | `API_COL_CHOICES`（`api.tsx:69-85`）14 档：ID/接口/方法/模块/状态/负责人/标签/描述/用例数/用例结果/取消/用例通过率/创建时间/更新时间/最近结果 | 已有且更细（多「取消数」「最近结果」两档） | 无 | — | — | 默认可见 8 列内、收起列已合规（`defaultHidden`） |
| 同上 | 高级搜索字段：ID/名称/方法/路径/状态/标签/更新时间/创建时间/负责人/模块/关注人 + 自定义字段 | `ListToolbar` 高级搜索：候选由 `filterValueOptions`（`:380`）给 method/status/module_id，快捷筛五个（关键词/标签精确/版本/环境/我关注的） | 字段面大体在；**负责人没有候选来源** | 高级搜索负责人候选 | D519 | P2 | 后端 `api_def_list` 的 owner 过滤是否入参需回源码定；候选数据源页面已拿得到（成员表在 `api.ts` 的 `MemberRow`），属接线活 |
| 同上 | 批量编辑 `typeArr` = **status / method / userId / tags** | `api-edit-*` 弹窗：可见范围(`api-edit-public`) / 版本(`api-edit-version`) / 标签增(`api-edit-tags-add`) / 标签删(`api-edit-tags-remove`) | **字段集合与 MS 无交集**：TP 有可见范围与版本（MS 没有，MS 的版本走 xpack），但没有状态、方法、负责人 | 批量编辑补状态 / 方法 / 负责人 | D520 | P1 | MS 惯例：批量编辑的可改属性集是复刻最容易漏的对照点。后果：接口批量转「完整」状态、批量改负责人只能逐条开编辑抽屉（`api.tsx:1963-1993` 那个弹窗） |
| 同上 | 导入（数据格式 radio + 导入模块 + 导入模式：增量合并 / 全量覆盖（全量时多一个「覆盖接口」勾选）） | `api-import` → `ImportWizard`，六源（`ImportWizard.tsx:15`）：openapi3 / swagger2 / postman / har / jmeter / **metersphere** | 源比 MS 多；**导入模式（增量 vs 全量覆盖）是否有**→ 疑点 §5 Q1 | 视 Q1 | — | — | MS `ApiImport.vue`（637 行）的模式二选一在社区版是实打实存在的，若 TP 只有增量，则「Swagger 改了想下架旧接口」物理做不到 |
| 同上 | 导出 → MeterSphere 格式 / Swagger3 格式 两项 | `api-export` / 批量「导出选中」→ `POST /api-export` 回 `{openapi}` 写 `.json`（`:392-400`） | **只有一个格式，且导出的东西导回来不成立**：导入侧的 `metersphere` 源吃的是「MS 导出包」，而 TP 导出的是 OpenAPI3 | 导出补「本仓自有包」格式（导出↔导入闭环） | D521 | P1 | 现在想在两个项目/两环境之间搬接口，只能走 OpenAPI（丢断言、丢提取器、丢数据集绑定、丢用例）。这条不是「少一个格式」，是**备份/迁移这条路只搬得动请求骨架** |
| 同上 | 接口文档页签（排序 select / 方法 select / 按接口名搜索 / 批量分享(xpack) / 导出 HTML(xpack)） | `api-doc-view` → `api-doc-drawer`：Collapse 卡片 + `ListPager` | 缺页内三件筛选；两枚 xpack 不做 | 文档抽屉补排序 + 方法筛选 + 名称搜索 | D522 | P2 | `api.tsx:1886-1944` 整段无任何筛选控件；后端 `GET /api-definitions/{id}/document` 形状与列表是否同参需核（§5 Q2）。231 条接口的文档抽屉没有搜索就是靠浏览器 Ctrl+F |
| 同上 | 空态：MS 主体列表**未做**自定义空态（走 el-table 默认） | `api-empty-clear` / `api-new-empty` 两分支（被筛空 vs 真没有） | TP 严于 MS | 无 | — | — | 记此条是防「MS 没有所以不用做」的反向误读：本仓口径是空态三态不混用 |
| **C. 接口详情 / 编辑**（MS 的动态页签 `API / TEST / CASE / MOCK`） | 左上悬浮按钮组切四视图；右上序「星标 → 变更历史 → 版本历史(xpack) → 保存(ctrl+s)」 | 详情抽屉六页签（`detail-tab-def/case/refs/mock/changes/relations`）+ 编辑抽屉 `api-editor-*` | 形状不同（TP 把 MS 的四视图拆成「详情抽屉的页签」+「独立编辑抽屉」） | 无 | — | — | TP 多「变更记录 / 依赖关系」两面；星标在抽屉头部 `api-detail-follow`，保存 `api-save`，Ctrl+S 已实现（`api.tsx:954-969`），未保存拦截已实现（`:742-769` 的 `editorDirty`）—— **这一片的 MS 惯例 TP 是齐的，别再报** |
| 同上 | 左侧基础信息：名称(必填 ≤100) / 负责人(必填) / 模块(必填) / 状态 / 标签 / 描述 + **自定义字段** | `def-name / def-protocol / def-path / def-identity / def-module / def-version / def-owner / def-status / def-public / def-description / def-tags / def-varref` | 基础字段齐（多协议与版本两枚）；**没有自定义字段** | 接口基础信息补自定义字段 | D523 | P2 | TP 有通用件 `web/src/ui/CustomFields.tsx`（功能用例侧在用），接口域整域未接。MS 的惯例是自定义字段五处同现（列 / 搜索 / 批量编辑 / 导出 / 表单）—— **要么五处一起做，要么这条维持 P2 别单点补** |
| 同上 | 「其他信息」两页签：备注（富文本 `FormRichTextItem`）/ 依赖关系（`DependenciesList` + 计数） | 依赖关系 = 独立页签 `detail-tab-relations`（`ApiRelationsTab.tsx:95-140`：前置/后置清单 + 添加 + 移除） | 依赖关系已有（形状不同）；**备注没有富文本** | 接口描述富文本化（贴图） | D524 | P2 | `def-description` 是 `Input.TextArea`（`api.tsx:1751`）。与跟踪域 D558/D581 同族但不同文件，独立计号 |
| 同上 | 依赖关系另有图形面：`RelationshipGraphDrawer`（85% 抽屉 + 导出图片），入口在批量条「生成依赖关系图」 | 只有清单 | 缺图 | 接口依赖关系图（抽屉 + 导出图片） | D517 | P1 | 与接口列表批量条那一项是同一个缺口的两个入口，**只占一个号**；场景侧复用同一件（见 D517 落地说明） |
| **D. 接口用例**（MS 的 `ApiCaseSimpleList` + 底部 60% 用例抽屉） | 批量：批量删除 / **批量编辑** / 批量执行 / 批量同步(xpack) | `case-batch-bar`：批量执行 / 批量回收 / 批量恢复 | 缺 **批量编辑** | 接口用例批量编辑（优先级 / 负责人 / 状态 / 标签） | D525 | P1 | MS `typeArr` = priority + status + userId + tags。TP `CaseList.tsx:977-984` 只有两件；后果：一次改 50 条用例的优先级/责任人要开 50 次单条弹窗（`case-edit`） |
| 同上 | 行内：执行 / 编辑 / **复制 COPY_CASE** / 删除；`⋯`：查看引用 / **执行历史** / 创建性能测试 | `case-row-actions`：主操作 + ⋮（运行 / 调试 / 转压测 / 查看引用 / 编辑 / 回收） | 缺行内**复制**；缺**执行历史**（点最近结果只去最近一份报告）；转压测已有 | 用例复制；用例执行历史（一份用例的历史运行清单） | D526 | P1 | 复制的后端 `api_case_copy` 属总纲 §2 的 D671（未落地），界面把手与它同批。执行历史 TP 只有 `case-exec-link-{id}` → `last_run_id` 单点（`src/api/api.ts:118-126` 注释即此口径），MS 是 `ApiCaseTableExtendBtns` 一根独立把手；TP 报告中心 `/reports` 已能按对象筛，**先把「看这条用例的历史」把手接上，不必新页** |
| 同上 | 列含 `environment`（**用例自己绑定的环境**） | `apicaseview` 与 `CaseList` 都有「环境」列，但值是**最近一次运行的环境快照**（`backend/app/modules/api_test/case_view_services.py:20`/`:72` 原文注明「非用例行上的列」） | 语义不同且不可写：TP 的用例**没有环境槽**，环境挂在工具栏那枚全局 `EnvSelect` 上 | 用例级环境绑定（含批量改环境） | D527 | P1 | 后果比看起来重：同一接口下「A 用例跑生产、B 用例跑沙箱」在本仓做不到，一条用例跑什么环境取决于谁最后动了工具栏那枚全局选择器。要改用例表 + `api_case_run` 的环境优先级，属**跨层改动**，不是加把手 |
| 同上 | 用例抽屉：头部「保存」+「保存并创建」（`v-if="!loaded"`）；条目内优先级 / 状态 / 星标 / 执行 / 标签 | `case-modal`：用例名 / 数据集 / 逐键「取消覆盖」(`case-unset-*`) / 弹窗内调试(`case-modal-debug`) | 形状不同（TP 的抽屉主打「覆盖层」概念，比 MS 更明白）；缺 **保存并创建** | 用例「保存并继续新建」 | D528 | P2 | 建 20 条用例要关 20 次弹窗。TP 的创建弹窗信息量比 MS 大（如实说继承什么），但批量录入的手感照样差 |
| 同上 | 用例高级搜索：ID/名称/优先级/标签/执行结果/更新时间/创建时间/创建人/关注人/路径 | `apicase-search` + `apicase-priority`（独立页 `/api-cases`）；`CaseList` 内嵌态无独立搜索条 | 大体对齐（独立页筛选项更薄：无标签、无时间段） | 无 | — | — | 薄的那截归 §5 Q3 观察，不另计号：同域已有一条「筛选项」类缺口，重复计号会让台账虚高 |
| 同上 | 行里有 Running 时轮询状态（12 s × 最多 12 次） | TP 走 Redis pub/sub + SSE（`app/core/eventbus.py`），seq 真相在库里 | TP 更强 | 无 | — | — | — |
| **E. 快捷调试**（MS 的 TEST 视图：`+` 页签直接开调试） | 「测试」分体下拉：加载用例 / 保存为用例 / 更新接口 / 另存为接口；另有「生成测试数据」；运行中换 STOP | 调试只存在于 **接口编辑抽屉内**（`api-debug`）、**详情定义页签**（`detail-run`）、用例行「调试」(`case-debug`) | 缺**独立调试台**：不带接口身份，粘一段请求就能跑 | **已落地（D514，2026-12-21）**：独立页 `#/api-quick-debug`（`pages/apiQuickDebug.tsx`）+ 菜单叶子「快捷调试」，请求只活在内存里、只有「另存为接口」写档案；运行中换「停止等待」已接（掐的是前端等待，后台执行照旧落运行记录） | D514 | P1 | MS 把它做成页签是因为「先试通再建接口」是真实工作流——`ApiDefinition.addTab` 甚至用项目配置 `/API_QUICK_MENU` 决定 `+` 默认开调试还是新建。**原计划的「可开多张」这条在本仓物理做不到并已改口径**：外壳页签按 pathname 归并（`layout/shellTabsStore.ts:147-150`），同一路径只能有一张，所以落地形状是**单页反复改反复跑 + 另存为接口**，页面文案也不许诺「再开一张」。「加载用例」TP 已有对等物（用例覆盖层），不在此页重复；「生成测试数据」见本表下一行 |
| 同上 | 「加载用例」「另存为接口」「更新接口」三个落库动作 | 只有「保存为用例」(`detail-save-case`，且 `dbg != null && canCreateCase` 才渲染) | 编辑器侧两向已落（下行）；剩场景侧「另存为接口」。「加载用例」编辑器侧无按钮位（用例覆盖层是对等物，口径同 D514 行） | **已落地（D529，2026-12-21）**：编辑抽屉调试结果下方「更新接口」(`debug-act-update`) /「另存为接口」(`debug-act-saveas`)，渲染门与 `detail-save-case` 同族（`result != null` 且（canUpdate 且编辑既有 或 canCreate），两钮都画不出整行不画）；更新走 `persistDefinition` 后按回执重压基线（× 不再弹「未保存」）、响应不丢；另存为不动当前编辑态 | D529 | P2 | 「另存为接口」在 MS 的场景步骤 `StepExtendBtns` 里也有，TP 场景侧同样没有，两处合并一条——**编辑器侧已落，本条只剩场景侧这一处**。「生成测试数据」在 TP 后端**无对应服务**（`grep -rn generator backend/app/modules/api_test/*.py` 零命中），属批次 0 漏网 → 记 §5 Q4，不在这里许诺界面 |
| **F. UI 元素库** `#/ui/element` | 左侧控件模块树（`/ui/element/module/`）+ 头部「更多操作」（创建元素 / 导入 / 导出 / 下载导入模板）+ 回收站 | `/ui/elements`：`ModuleTree` 树 + `ui-element-new` + 批量「导出所选」/「批量彻底删除」/「批量放入回收站」 | 树有、导出有所选；**没有导入、没有下载模板** | 元素库导入 + 下载导入模板 | D530 | P1 | MS 侧证据：`/ui/element/import`、`/ui/element/export`、`/ui/element/export/template/` 三条路径在 `prebuilt/js/ui-*.js` 里明文存在（Controller 侧 `UiElementController` 同名方法），**所以「MS 有导入」可证**；但按钮文案与弹窗字段不可证（本模块无 Vue 源码）→ 补法按自有导入向导形状做（照 `web/src/api/ImportWizard.tsx`），别声称对齐 MS 文案。后果：22 个元素手敲还行，迁移一个既有 Selenium 项目的元素库物理做不到 |
| 同上 | 行内：编辑 / 复制 `PROJECT_UI_ELEMENT:COPY` / 删除 | `ui-element-row-actions`：主「编辑」+ ⋮「回收」（回收站态：恢复 / 彻底删除） | 缺 **复制** | 元素复制（界面把手） | D531 | P2 | 后端 `ui_element_copy` 属总纲 §2 的 D677（P2，未落地）。复制元素的真实价值是「同一控件改定位、留两个版本对比」——与 D532 的批量编辑是一对，同批做手感才成立 |
| 同上 | 批量编辑 `/ui/element/batch/edit`、批量复制 `/ui/element/batch/copy` | 无批量编辑 | 缺 | 元素批量编辑（定位方式 / 模块） | D532 | P2 | 接口/功能用例都各有「批量编辑字段集不全」这条（D520 / 跟踪域 D551），元素库同理：换一次定位方式（比如全站 xpath → css）现在只能逐条开 `ui-element-edit-modal` |
| 同上 | 列：ID / 元素名称 / 定位类型 / 元素定位 / 描述 / 所属模块 / 创建人 / 创建时间 / 更新人 / 更新时间（实站 10 列） | `UI_ELEMENT_COL_CHOICES` 五档（名称/定位方式/表达式/关联用例数/更新时间）+ 回收站两列 | **缺 描述 / 创建人 / 创建时间 三列**；TP 多「关联用例数」一列（MS 没有，是 TP 的引用可见性） | 元素列表补描述与创建信息列 | D533 | P2 | 数据侧要有依据再动：`UiElementListRow` 是否已带 `description`/`created_at` 要先看 `src/api/ui.ts`，缺则先补出参（同 D504 的「库里有 ≠ 接口给了 ≠ 界面画得出」三段论）。实站列表面（`ms-live-walkthrough` §7）是这条的判据 |
| **G. UI 定位器词表** | 定位类型：`xpath` / `id` / `name` / `css` 等在实站可见；i18n 明文另有 `relative_location`（**相对定位**）、`ele_css_attr`（取元素 CSS 属性）、`xpath_locator` | `src/ui/commands.ts:47` `ELEMENT_TYPES = ["id","css","xpath","text","name"]`，与后端 `app/modules/ui_test/models.py:29` `LOCATOR_TYPES` 由 `src/ui/locatorTypes.contract.test.ts:42` 钉死同源 | 五种齐；**没有相对定位、没有「取属性/CSS 属性值」这类派生定位** | 定位器词表扩相对定位 | D534 | P2 | 扩词表**必须同时改两处**（后端元组 + 前端 `ELEMENT_TYPES`），否则 `locatorTypes.contract` 立刻红；这条不是「换个词表」，是执行核要能解析相对定位（`app/modules/execution` 是最底层模块，不许 import 别的 modules）。判据强度：i18n key 明文 = 能力存在，但**表单形状不可证** |
| **H. UI 用例列表** `#/ui/automation`（场景页签） | 场景列（实站 15 列）：ID / 场景名称 / 用例等级 / 状态 / 标签 / 创建人 / 责任人 / 运行环境 / 最后更新时间 / 步骤数 / 执行结果 / 通过率 / 创建时间 / 定时任务 / 操作 | `/ui/cases` 八档（`uiCases.tsx` 的 `UI_CASE_COL_CHOICES`（`grep -n "const UI_CASE_COL_CHOICES" web/src/pages/uiCases.tsx`）：名称/优先级/启用/环境/最近结果/所属套件/负责人/更新时间）+ 回收站两列 | 缺 **标签 / 状态 / 步骤数 / 通过率 / 定时任务** 五列（环境、最近结果、负责人、更新时间有） | UI 用例列表补标签·步骤数·通过率·定时任务四轴 | D535 | P1 | 四条里最重的是 **定时任务**：MS 有 `/ui/automation/schedule/create|update|get|status/update` 四件套（压缩产物明文），TP 的通用调度器 `subject_types`（`app/modules/schedule/service.py:87`）**根本没有 UI 用例这一档** —— 这条要后端加 `subject_type`，不是把手活。通过率与步骤数属读面 join，可先行 |
| 同上 | 批量：批量编辑 / 批量复制 / 批量移动 / 批量删除 / 批量执行 / 批量改环境（`batch/edit`、`batch/copy`、`removeToGcByBatch`、`run/batch`、`batch/update/env`） | `ui-case-batch-*`：移动到模块 / 移入套件 / 移出套件 / 添加到测试计划 / 批量回收 / 批量恢复 | 缺 **批量编辑、批量复制、批量执行、批量改环境** 四项 | UI 用例批量四件 | D536 | P1 | 「批量执行」最痛：TP 有 `ui:case:run` 位、有套件级「执行这组」(`ui-suite-run-confirm`)，但**勾 N 条直接跑**做不到，必须先建一个套件。批量复制的后端 `ui_case_copy`/`ui_case_batch_copy` 属 §2 的 D678 |
| 同上 | 导入 `/ui/automation/import` / 导出 `/ui/automation/export` | 无 | 缺（后端也缺，§2 的 D679） | UI 用例导入导出（界面向导） | D537 | P1 | 注意业主裁定 3：**导入导出格式用自有格式**，不要求能吃 MS 的导出包。这条的价值是「跨项目/跨环境搬 UI 用例」与备份，不是「兼容 MS」 |
| 同上 | 场景编辑器：拖拽排序 `/ui/automation/edit/order`、`check/ref` 引用校验、截图下载 `/ui/automation/download/screenshot`、Grid 连通性校验 `verify/seleniumServer/sys|user` | 排序（`/ui/automation/edit/order` 对应 TP 的套件内排序 `ui-suite-form-sort` + 命令列表拖拽）；引用校验有（`ui-case-row-refs`）；截图有（`ui-report-artifact`） | 大体对齐 | 无 | — | — | **明确不判缺口的三条**：①「TP 命令列表不是 MS 的 STEP-SCENARIO JSON」= 裁定 3 允许；②引用校验与截图 TP 都有；③Grid 校验属服务集成（第三方），见 §4 |
| 同上 | 自定义指令（Custom Command）：独立树 `/ui/scenario/module/custom/list`、独立搜索词表 `UI_CUSTOM_COMMAND_CONFIGS`、页签「创建指令」、指令列（实站：指令名称 / 调试结果） | **整域没有**：TP 的 UI 命令表是封闭词表（`src/ui/commands.ts:105` 的 `LABELS`，由后端 `_LABELS` 同表钉死），没有用户可自建的复合命令对象 | 缺「自定义指令」整块 | UI 自定义指令（可复用复合命令 + 独立模块树 + 调试） | D538 | P1 | 这条是本域最大的一块新能力，不是补把手：要新表 + 新迁移（链头 `0101` 之后）+ 新模块服务 + 前端一棵树 + 命令面板里多一类「来自指令库」。**判据强度**：路由与接口与 i18n 全明文（`custom_command_title` / `create_custom_command` / `command_ref_label` / `instruction_is_referenced`），UI 形状不可证。为什么值得做：没有它，同一个 8 步登录流在每个 UI 用例里复制一份，改一次选择器要改 N 处 |
| 同上 | 指令列有「调试结果」（实站列名原文） | TP 的 `case-debug`（`ui-case-detail.tsx:362` `ui-case-debug`）在单条用例上 | 有等价面（对象不同：MS 调的是指令，TP 调的是用例） | 无 | — | — | 随 D538 一并自然获得 |

## 2. 专项矩阵

### 2.1 接口请求编辑器逐项

> 对照物两侧的真身：MS 的页签本体是 `api-test/frontend/src/business/definition/components/request/http/ApiHttpRequestForm.vue:5-213`
> （**7 个页签**：headers / parameters / rest / body / authConfig / advancedConfig / preOperate / postOperate / assertionsRule，
> 其中后三个 `v-if="showScript"` —— 接口定义编辑器传 `:showScript="false"`（`complete/EditCompleteHTTPApi.vue:105`），
> 所以定义态实画 **6 个**，脚本与断言改由左列 6 枚按钮加进步骤树：`request/components/ApiDefinitionStepButton.vue:3-25`）；
> 本仓的真源是 `web/src/api/req.ts` 的 `RequestObject`（`:132-166`）+ `web/src/api/RequestEditor.tsx:343-575` 的页签表 +
> `web/src/api/ProtocolRequestEditor.tsx:245-253` 的非 HTTP 字段表。**三张表都是「加一项就要改一处」的封闭表，逐项对不重不漏。**
> 本节只判「请求编辑器内部」的缺口；页签之外的界面把手（协议下拉、导出格式…）已在 §1，不重复计号。

| # | MS 的页签/控件 | MS 判据（文件:行） | TestPilot 对照（文件:行） | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| 2.1.1 | Headers 页签（键值表 + 计数徽标 + 「批量添加」） | `ApiHttpRequestForm.vue:7-36`（计数 `:16-18`，`batchAdd` `:22`） | `RequestEditor.tsx:349-356`；`PairTable.tsx:94-110` 批量添加（`-header-batch` / `-batch-input`），解析规则「每行 `名=值` 或整段 JSON」（`PairTable.tsx:43`） | 已有等价物，且多「必填 / 描述 / 启用」三列（`req.ts:240-268` 的五元 Pair，MS 的 KeyValue 没有） | 无 | — | — |
| 2.1.2 | Query 参数页签 | `ApiHttpRequestForm.vue:39-72`（`ms-api-variable :parameters="request.arguments"`） | `RequestEditor.tsx:343-348`（`-param` 前缀，`withMeta withEnable allowBatch`） | 已有等价物 | 无 | — | — |
| 2.1.3 | REST 参数页签 + 「参数列显示配置」齿轮 | `ApiHttpRequestForm.vue:75-108`；齿轮本体 `request/components/ApiParamsConfig.vue:2-13`，写 localStorage `API_PARAMS_SHOW_FIELD`（`:32-34`），候选字段由 `getApiParamsConfigFields` 给（`:5,26`） | `RequestEditor.tsx:357-373`（REST 表 + `"-rest-missing"` 缺参告警 `:364`）；**没有任何「选列」齿轮** | REST 参数**比 MS 更强**（URL 里 `{名称}` 没赋值会当场告警，MS 只在运行时炸）；缺的是齿轮 | **已落地（D546，2026-12-22）**：`PairTable` 表脚多一枚齿轮（`<idPrefix>-cols`，仅当 `withMeta`/`withEnable` 有可收放列且非只读时画，纯两元表不摆假门），浮层里可按表勾掉「启用 / 必填 / 描述」，按 `idPrefix` 存 `tp.pairCols.<idPrefix>` 的隐藏列数组；重新进来读回，全显示/恢复默认是**删键**（不写空集），坏 JSON 与残名回落全显示；藏列只不画那一列，`withMeta`/`withEnable` 的写回宽度不变（改个名不丢必填/描述），描述藏掉后表宽从 520 回落到 420 档。用例 `PairTable.test.tsx` 9 条 | **D546** | P2 |
| 2.1.4 | 请求体 6 档：Form Data / WWW_FORM / JSON / XML / Raw / Binary | `body/ApiBody.vue:3-28`（radio 组）；档位常量 `model/ApiTestModel.js:81-88`（`BODY_TYPE`：KV / FORM_DATA / RAW / WWW_FORM / XML / BINARY / JSON） | `req.ts:24-32` `BODY_TYPES` = none / json / form-data / form / text / xml；契约门 `bodyTypes.contract.test.ts` 与后端 `schemas.RequestBody` 的 Literal 逐项钉死 | **5/6 对齐 + TP 多一档 `none`**（MS 无「显式无 body」）。差别只有一处：MS 的 BINARY 能选文件上传，TP 的 form-data 只有文本字段表（`req.ts:20-23` 注释原文「文件段仍未开」） | 请求体文件上传（binary 档 + form-data 的文件段） | **D544** | P2 |
| 2.1.5 | JSON 档的 **JSON-SCHEMA 开关**（切到可视化 schema 编辑器，可「快速提取」JSON 结构） | `body/ApiBody.vue:55-71`（`el-switch active-value="JSON-SCHEMA"` `:57-63`；`ms-json-code-edit` `:64-70`）；`business/commons/json-schema/JsonSchemaEditor` + `convert/convert.js`（raw→schema 反推）；`json-schema/import/` | TP 的 json 档是**纯代码编辑器**（`RequestEditor.tsx:391-397` 的 `CodeEditor language=json`）；无 schema 表、无 raw→schema 反推 | 缺（整块能力） | JSON Schema 可视化编辑 + 「从正文快速提取结构」 | **D545** | P2 |
| 2.1.6 | XML / Raw 档的编辑器 | `ApiBody.vue:74-81`（`ms-code-edit :mode="'text'"`） | `RequestEditor.tsx:391-397`（`bodyLang(type)` 给 monaco 语言） | 已有等价物（TP 用自托管 monaco，XML 有高亮，MS 的 text 模式没有） | 无 | — | — |
| 2.1.7 | 断言页签的**响应类型**二选一（JSON / XML） | `assertion/ApiAssertions.vue:20-30,172-173`（`assertions.xpathType='xml'`；`ApiAssertionsEdit.vue:144-145` `html/xml` 候选） | 无「响应类型」这一档：XPath 断言固定按 XML 解（`req.ts:197` 注释：HTML 响应后端明确报错「请改用正则或响应包含」） | 语义不同，**TP 是故意的**：不给一个选了也不生效的开关 | 无 | — | — |
| 2.1.8 | 断言类型全集 7 类：Text / Regex / JSONPath / Duration / JSR223 / XPath2 / Document | 常量 `model/ApiTestModel.js:98-105`（`ASSERTION_TYPE`）；渲染分支 `ApiAssertions.vue:23-68`；组件 `assertion/ApiAssertion{Text,Regex,JsonPath,XPath2,Duration,Jsr223}.vue` | `req.ts:199-208` `ASSERT_TYPES` 8 类（status_code / json_path_equals / body_contains / regex / xpath / header_exists / response_time_lt / script），由 `assertionTypes.contract.test.ts` 与后端 `shared/assertions.py:22-24` 同源钉死 | **6/7 对齐**（Document 见 2.1.10）：Text→`body_contains`、Regex→`regex`、JSONPath→`json_path_equals`、Duration→`response_time_lt`、JSR223→`script`、XPath2→`xpath` 一一对上；**TP 多 2 类** —— `status_code`（MS 侧靠 Regex 选 subject=Response Code 绕，`model/ApiTestModel.js:108-112` 的 `ASSERTION_REGEX_SUBJECT` 只有 Response Code / Response Headers / Response Data 三项）与 `header_exists`（同靠 subject=Response Headers，但没有「存在即通过」这一档，只能正则匹配头名） | 无 | — | — |
| 2.1.9 | **JSONPath 断言的比较符 7 选**（CONTAINS / NOT_CONTAINS / EQUALS / NOT_EQUALS / GT / LT / REGEX） | `assertion/ApiAssertionJsonPath.vue:16-30`（7 个 `el-option` 字面量，缺省 `REGEX` `:107-108`） | `json_path_equals` **只有相等**一档（`backend/app/shared/assertions.py:108`；比较口径 `_eq` `:85-90` 做数字归一）。`expected` 只有一个值，没有「不包含」「大于」这些反/序档 | 缺比较符维度：MS 一条 JSONPath 断言能表达 7 种判法，TP 只能表达「等于」 | 值断言的比较符档位（含 不包含 / 大于 / 小于；落点在 `assertions.py` 的 `json_path_equals` 求值 + 编辑器多一列） | **D539** | P1 |
| 2.1.10 | 结构断言（Document）：按 JSON/XML **结构树**逐节点声明类型与期望值 | `ApiAssertions.vue:65-68` + `assertion/document/DocumentHeader`；常量 `ApiTestModel.js:105` `DOCUMENT: 'Document'` | 无。**这是明知故缺**：`req.ts:195` 原文「蓝图 :887 全集里的『结构』仍**故意不收**：它要 JSON Schema（`jsonschema` 不在后端依赖）」 | 缺，但**不许在没有 schema 依赖时补界面** —— 画一个存不进去的树就是假控件 | 随 **D545**（JSON Schema）同批 —— 同一条依赖、同一份 schema 真相，不单占号 | — | — |
| 2.1.11 | 「按本次响应自动补断言」按钮（JSONPath 建议器） | `assertion/ApiJsonPathSuggestButton.vue:5-12`（open / clear 两枚）+ `ApiJsonpathSuggest.vue`；入口在 `components/response/` | `api/DebugPanel.tsx:161-197` `debug-suggest` —— 按本次响应补「状态码 + JSON 里真出现的标量值」，下钻层数与条数有常量（`suggestAssertions.ts` 的 `MAX_DEPTH` / `MAX_SUGGEST`），已有的条目原样留着 | 已有等价物，且口径更保守（只补真出现过的值，不编期望值） | 无 | — | — |
| 2.1.12 | 提取器：表达式类型 3 类（Regex / JSONPath / XPath） | 常量 `ApiTestModel.js:114-118`（`EXTRACT_TYPE`）；校验 `extract/ApiExtractCommon.vue:75-79`（validator 白名单） | `req.ts:229-233` `EXTRACT_SOURCES` = last_response(JSONPath) / header / status；后端 `app/shared/extract.py:26` 同表，`extract_value` `:55-76` 只认这三路 | **只对齐 1/3**（JSONPath）。缺 **Regex 提取** 与 **XPath 提取**。TP 另有 MS 没有的 header / status 两路 | **已落地（D540，2026-12-22）**：`shared/extract.py` 的 `EXTRACT_EXPR_TYPES` 三档 → `extract_value` 按 `expr_type` 分派 jsonpath / regex（`re.search`，有捕获组取 group(1)、无组取整段）/ xpath（lxml，与 xpath 断言同源）；缺省不落键按 jsonpath，老数据同形。用例 `Extractor`、环境 `_validate_extractors`、场景 `graph.validate` 三处白名单同源；证据行带 `expr_type` | **D540** | P1 |
| 2.1.13 | 提取来源 8 选（Body / Request Headers / Body unescaped / Body as a Document / Response Headers / URL / Response Code / Response Message） | `ApiExtractCommon.vue:106-115`（8 项字面量数组） | `EXTRACT_SOURCES` 3 路（见 2.1.12）。其中 `cookie` / `url` 是**裁定不做**：`handlers.py:1271-1272` 原文「那是语义分叉不是补分支（审计 B11 裁定）」 | 4/8 有余（Body / Resp Headers / Resp Code +  TP 的 status）；缺 unescaped / as_document / URL / Message 四路 | 已裁定不做（见 §4 第 16 条），不占号 | — | — |
| 2.1.14 | 前置脚本 / 后置脚本（JSR223，语言可选） | `ApiDefinitionStepButton.vue:3-9`（两枚按钮）→ `JSR223PreProcessor` / `JSR223PostProcessor`（`:46,:53`）；步骤体 `step/JmxStep.vue` `:tab-type="'pre'\|'post'"` | `RequestEditor.tsx:529-544`「前后置脚本」页签（`-script-setup/teardown` + `-script-enabled-*` + `-script-code-*`，`req.ts:105-113`） | 已有等价物。**语言只有一种**：TP 沙箱就是 CPython，`req.ts:96-101` 明写「`language` 同理是后端缺省，前端不替它写键」，所以不给语言下拉（MS 的 JSR223 可挑 groovy/javascript） | 无（「只能写 Python」是裁定级的口径，见 §4 第 14 条） | — | — |
| 2.1.15 | 前置 SQL / 后置 SQL（JDBC 处理器，选数据源 + 语句 + 变量名） | `ApiDefinitionStepButton.vue:11-17` → `JDBCPreProcessor` / `JDBCPostProcessor`（`:60,:66`）；体 `request/database/DatabaseConfig*.vue` | `req.ts:158-160` `pre_sql` / `post_sql`；表单 `RequestEditor.tsx:275-278`（`-ds` / `-sql`）；清洗与边界 `req.ts:370-390`（`max_rows` 1..100000、超时 1..600000，两档都填才落键） | 已有等价物，且比 MS 多显式边界 | 无 | — | — |
| 2.1.16 | 认证配置：**No Auth / Basic Auth / Digest Auth** 三档 | `auth/ApiAuthConfig.vue:99`（`originalOptions: [{No Auth},{Basic Auth},{Digest Auth}]`；Swagger 导入场景退化为两档 `:100`）；另有第二页签「加密」（`:49-60`，`encryptOptions` `:102`，**只有「加密」一个选项 = 上游半成品**） | `req.ts:52` `AuthType = none \| basic \| bearer`；`RequestEditor.tsx:401-426`。**请求级没有 digest**，但**环境级有**：`EnvPanel.tsx:434,1407` 候选含 `digest`，执行核 `app/shared/request_auth.py:16` 四类全支持、`:69-72` 真接 `httpx.DigestAuth`，`:70` 注释原文「Digest 仅作为环境级『全局认证配置』开放（请求级 schema 仍只允许 none/basic/bearer）」 | 3/3 可配，但**分了两层**：Digest 只能在环境里配，单个请求想只对这一个接口用 Digest 做不到。TP 另有 MS 没有的 bearer。**TP 严于 MS 的两点别回退**：口令一律密文（`:412,419` `visibilityToggle`），且不给 MS 那枚只有「加密」一个选项的死下拉 | 请求级 Auth 补 Digest 档（后端 `api_test/schemas.py:191` 的 Literal 加一项 + 编辑器候选同步；执行侧零改动） | **§5 Q16 候补第 8 位** | P2 |
| 2.1.17 | 环境级「全局认证配置」 | `business/environment/components/`（Env 侧同用 AuthManager） | `EnvPanel.tsx:434` 四类候选 / `:1407` digest 项 / `:1415` 凭据区 | 已有等价物，四类齐全 | 无 | — | — |
| 2.1.18 | 其他设置：连接超时 / 响应超时 | `request/http/ApiAdvancedConfig.vue:4-23`（两个 `el-input-number`，上限 `1000*10000000`） | `RequestEditor.tsx:435-449`（`-connect-timeout` / `-response-timeout` + `"-timeout-half"` 半填告警）；口径 `req.ts:353-363`「两个都填才算数」 | 已有等价物，且比 MS 诚实（MS 填一半会静默回退单超时） | 无 | — | — |
| 2.1.19 | 其他设置：跟随重定向 + **自动重定向**（两档互斥，勾一个另一个自动取消） | `ApiAdvancedConfig.vue:31-42`（`followRedirects` / `autoRedirects`）；互斥逻辑 `:57-66` | `req.ts:144,146-150` + `RequestEditor.tsx:463,475`（两个 Switch）。TP 的区分写在 `req.ts:146-149`：`auto_redirects=true` 时「每一跳留一条痕迹（`type=redirect` 的断言行）」 | 已有等价物（两档语义与 MS 一一对上，且 TP 给出跳转证据） | 无 | — | — |
| 2.1.20 | 其他设置：证书别名（`request.alias`） | `ApiAdvancedConfig.vue:25-30` | 无请求级别名字段（`req.ts:132-166` 全表无 alias）；TP 的 SSL 开关在环境级 `EnvPanel.tsx:120-123`（`verify_ssl`） | 缺（双向 TLS 客户端证书这一路在本仓整域未建模） | 缺就缺在**后端没有这个概念**，不是少把手 —— 要 **D544**（文件上传那条，同属「客户端要递东西给对面」这一族）同批定形状，不单占号 | — | — |
| 2.1.21 | TP 自有：连接失败补发次数 | — | `req.ts:151` + `RequestEditor.tsx:485`（封顶 5 次，`:484` 有依据文案） | TP 强于 MS（MS 无请求级重试） | 无 | — | — |
| 2.1.22 | TP 自有：重定向跳数上限 | MS 只有布尔开关 | `req.ts:153-154` + `RequestEditor.tsx:497` | TP 强于 MS | 无 | — | — |
| 2.1.23 | TP 自有：请求级前置/后置等待（对位 MS 场景侧的「等待控制器」） | MS 只在场景层有 `ConstantTimer`（`automation/scenario/component/ConstantTimer.vue:13-21`） | `req.ts:155-157` + `RequestEditor.tsx:507,517`（`-pre-wait` / `-post-wait`，上限 30 秒，`:515` 说明用途） | TP 更强（同一件事不用为等一侧建一个场景步骤） | 无 | — | — |
| 2.1.24 | TP 自有：响应契约（状态码 + 头 + 示例正文，文档面） | MS 的「响应内容」是执行结果只读区（`EditCompleteHTTPApi.vue:110-111` `ms-response-text`） | `req.ts:168-186` + `ResponseEditor.tsx`；`:169-174` 明写「与 Mock 期望不是一回事」 | 形状不同（TP 多一份可编辑的契约文档） | 无 | — | — |
| 2.1.25 | 键值表**右键 / 剪贴板粘贴整列**（MS 走「批量添加」弹窗，见 2.1.1） | `ApiHttpRequestForm.vue:22`（只有弹窗一条路） | `PairTable.tsx:94-110` 同构 | 两侧都只有弹窗，无剪贴板直贴 | 无（要补也是自有增强，不属对齐面） | — | — |
| 2.1.26 | 非 HTTP 协议各开一套请求表单：HTTP / TCP / DUBBO / SQL 四套 | `components/ApiConfig.vue:4-55`（四个 `v-if="currentProtocol === …"` 分支）；`request/{http,tcp,dubbo,database}/BasisParameters.vue` | `ProtocolRequestEditor.tsx:245-253` 一张 `PROTO_FIELDS` 表：**tcp / sql / websocket / ssh / mqtt / amqp / dubbo 七协议**，加协议=往表里加一行（`:6` 原文）；字段渲染器 6 种（`:326-394`） | **TP 覆盖 7 协议 vs MS 4 协议**，且是表驱动不是四套模板。本仓协议词表由后端 `GET /api-protocols` 给（`api/protocols.ts:29-38`，取不到就只画 HTTP「不画一个无法确认可用的协议入口」） | 无 | — | — |
| 2.1.27 | 快捷调试四视图的**响应区**（Body / Head / 断言结果 三分） | `definition/components/response/`（`DebugHttpPage.vue` 等四协议调试体 `debug/`） | `api/DebugPanel.tsx`（2026-12-21 形状细化：上指标行「状态码/响应时间/大小/运行环境」+ 下六页签「响应体/响应头/控制台/断言/提取/请求内容」，`debug-suggest` 保留；缺数据整项不画） | 已有等价物 | 无 | — | — |
| 2.1.28 | 步骤树上的**引用设置 / 混合场景**（把接口/用例按 REF 或 Copy 塞进请求步骤） | `automation/scenario/api/ApiRelevance.vue:147-155`（`save('REF')` / `save('Copy')`）；请求侧步骤 `definition/components/reference/` | 无：TP 的请求编辑器只管一个请求，引用发生在场景层（`scene/AssetTree.tsx:89-104` 拖用例）与用例层（覆盖层） | 形状不同，**不是缺口**：TP 明确禁止在请求里塞子请求（`req.ts:417-420` 原文「提取器不是请求对象的字段」同一条纪律） | 无 | — | — |

**§2.1 小结**（计数由脚本数表得出，不是手记）：**28 行**，判缺口 **6 条**、**并进已有号 2 处**、
「已有等价物 / TP 更强 / 形状不同不是缺口」**20 行**。
- 新占号 **2 条 P1**：**D539**（值断言比较符，2.1.9）/ **D540**（提取器补 Regex + XPath，2.1.12）。
- 新占号 **3 条 P2**：**D544**（请求体文件上传，2.1.4）/ **D545**（JSON Schema 可视化编辑，2.1.5）/
  **D546**（四张键值表的显示列配置，2.1.3）。
- 候补 **1 条 P2**：请求级 Digest（2.1.16）→ **§5 Q16 第 8 位**。
- 不另占号 2 处：2.1.10 结构断言 → 随 **D545**（同一份 schema 真相）；2.1.20 证书别名 → 随 **D544**
  （同属「客户端要递东西给对面」那一族，要一起定形状）。

P1 两条的共同点值得记住：**D539 与 D540 都不是「少个下拉」，是求值器少一条分派** ——
比较符要在 `shared/assertions.py:101-121` 加分支，提取表达式要在 `shared/extract.py:64-78` 加分派；
界面是跟着后端走的那一侧，先动后端才对。反过来说，本节 **10 行判「已有等价物」的都在 键值表 / monaco / 前后置脚本与 SQL /
超时重定向这些两侧同构的地方**，`2.1.26` 那行（TP 七协议 vs MS 四协议、还是表驱动）是本节唯一一处
「MS 侧要加协议得再写一套 Vue 模板」而本仓只加一行表的地方 —— 这类位置以后别再往回改。
号段总账（§3 表尾复核）：**B 域 D510–D549 共 40 号；§1 占 D510–D538（其中 D515 只在第 39 行被指认、
没有自己的行，见 §5 Q21）；§2 三个矩阵分 D539–D549 这 11 个，已用满、不跳号、不重号**。
§2 判得出但**没号可占的缺口共 10 条**，全部列进 **§5 Q16** 并排好候补位（P1 先领号，所以落到候补的这 10 条
全是 P2）；**不越界取跟踪域的 D550–D589**（那条边界 §1 第 52、64 行的备注已在替它说话：跨域同族只互相
指认、不互相占号）。

### 2.2 场景编排画布逐项（业主裁定 2：交互全集）

> **先说清两侧不是同一种东西**，否则这张表会被读成「TP 少了一半控件」：
> MS 的「编排」是 **`el-tree` 竖排步骤列表**（`api-test/frontend/src/business/automation/scenario/EditApiScenario.vue:275-358`，
> 步骤 >200 时切虚拟滚动树 `:274`、`:361-382`），根本没有画布；本仓是 `@xyflow/react` 有向图
> （`web/src/scene/Canvas.tsx:325-341`）**外加一份列表模式**（`web/src/scene/ListMode.tsx`，`scene-mode-list` 切换，
> `SceneEditor.tsx:240-244`）。所以本节的判法不是「MS 有画布我们没有」，而是
> **把 MS 在竖排列表上能做的每一个编排动作列全，逐个问本仓在画布或列表任一模式下做得到吗**。
> 业主对这一节的口径是「对齐**交互全集**」，不是对齐像素。
> 「画布独有的那些（自动布局 / 小地图 / 缩放 / 框选）」MS 侧**没有对位物**，一律标 `TP 自有`，
> 不许反过来算成 MS 的缺口，也不许因为 MS 没有就删掉。
> **号段纪律**（先声明，否则下面的「号段已满」会被读成偷懒）：B 域只有 D510–D549 共 40 个号，
> §1 已占到 **D538**，只剩 **D539–D549 这 11 个号**要摊给 §2 三个矩阵。
> 本节按优先级领号（P1 先领），领完即止；**判得出缺口但没号可占的，一律进 §5 Q16 排候补位**，
> 每条都写清「第几位、P 几、动哪一侧」，绝不擅自越界取跟踪域的 D550–D589
> （那条边界 §1 第 52 行与第 64 行的备注已经在替它说话：跨域同族只互相指认、不互相占号）。
> 同一能力有两个入口的，按 §1 的 D517 纪律**只占一个号**，另一个入口写「随 Dxxx」。

#### 2.2.1 步骤的增（从哪儿加、能加什么）

| # | MS 的把手 | MS 判据（文件:行） | TestPilot 对照（文件:行） | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| 2.2.1a | 悬浮球「+ 添加步骤」→ 弹菜单挑类型 | `EditApiScenario.vue:451-473`（FAB）、`fabClick` `:1526-1537`；菜单表 `menu/Menu.js:17-159`（14 个平铺入口） | 顶栏「+ 添加步骤」→ 类型菜单（`Canvas.tsx:368-378`）；列表模式同款（`ListMode.tsx` 工具栏 `list-add-step`，测试钉在 `ListMode.test.tsx:424-441`） | 已有等价物 | 无 | — | — |
| 2.2.1b | 可选类型 = 逻辑控制器 + 用例引用 + 插件 11 组（`Setting.js` 声明 22 种逻辑控制器、UI 只放 4 种） | `menu/Setting.js:212-234`（22 种逻辑控制器）、`:135-316`（`PLUGIN_ELEMENTS` 11 组）、`menu/Menu.js:218-309`（`setComponent` 落地） | `scene/stepTypes.ts:14-19` `KINDS` **24 种**：api_case / ui_case / adb_case / scenario / http_direct / sleep / loop / if / foreach / break / continue / script / extract / assert / set_var / group / sql_request / tcp_request / ws_request / ssh_request / mqtt_request / amqp_request / dubbo_request；`BLOCKED_1B` 已清空（`:34`，注释原文「一期白名单开满，表留空但**不删**」） | **24 种 vs MS 实放的约 20 种**，且 TP 的 7 个数据协议步骤在 MS 要靠插件包 | 无 | — | — |
| 2.2.1c | 从左侧资产树把接口/用例拖进步骤树，落法二选一（REF 指向 / Copy 副本） | `ApiRelevance.vue:147-155`（`save('REF')` / `save('Copy')`） | `scene/AssetTree.tsx:89-104` 拖出（MIME `DND_KIND`/`DND_REF`/`DND_NAME`，`Canvas.tsx:20-23`）→ `store.dropOn:863-910`；只有 REF 一条路（`stepTypes.ts:26` `REF_REQUIRED_KINDS`） | 已有等价物。副本落法**故意不做**：用例是资产，复制进场景就断掉「用例改了场景跟着改」这条链 | 无（不做副本落法，见 §4 第 17 条） | — | — |
| 2.2.1d | 右键节点「插入到后…」的常用候选 | 无对位物（MS 无右键菜单，见 §5 Q9） | `Canvas.tsx:311-316`：9 个常用 kind（sleep/set_var/assert/extract/script/group/if/loop/break）→ `ctx-insert-<kind>` | TP 自有 | 无 | — | — |
| 2.2.1e | 在两步**之间**插入（MS 靠落点高亮 before/after） | `EditApiScenario.vue:1948-1977`（el-tree 原生 `draggingNode`/`dropPosition` 给 before/after/inner 三档） | 画布只有两条路：落在容器上=进容器末尾，落在叶子上=插它后面（`store.dropOn:904-907`）；**画布上没有两步之间的可视插入点**，必须「先选中前一步 → 右键 → 插入到后」 | 缺可视插入点：鼠标要多走两步，且落不到「某节点之前」 | **已落地（D547，2026-12-22）**：每条父子边中点有 `+` 把手（`scene-edge-insert-<parent>-><child>`，只读或折叠父节点后不画），点它选 15 种常用 kind，由 `store.addStepAt` + `graphOps.insertChildAt` 精确插在该孩子之前（`if` 按分支拼接序、边界归前分支，index 越界夹紧）；拖节点到节点上半/下半出 2px `scene-drop-line` 横线，按 before/after 走 `moveNodeTo` 落同级第 index 位（容器目标不再被强制移入），从下往上拖的 index 已按「先删后插」修正；成功只压一次撤销，失败不写 state；无 rect 高度退回旧 `dropOn`。用例 `graphOps.test.ts` 7 条 + `Canvas.test.tsx` 9 条 | **D547** | P2 |
| 2.2.1f | 容器内追加子步骤（循环体 / if 分支里直接加） | `menu/Setting.js:15-88`（`STEP()` 容器→可挂子类型表）；子步骤递归 `EditApiScenario.vue:275-358` | `PropsPanel.tsx:1043-1094` `BranchEditor`（if 分支增删 + 分支内子步骤）；选中容器后顶栏加步骤即挂进去（`store.addStep:859-861` → `graphOps.insertInto:194-250`） | 已有等价物 | 无 | — | — |

#### 2.2.2 步骤的删

| # | MS 的把手 | MS 判据（文件:行） | TestPilot 对照（文件:行） | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| 2.2.2a | 步骤行删除按钮（删容器连带子步骤） | `common/ApiBaseComponent.vue:97-110`；`EditApiScenario.vue:1756-1787`（`remove`） | 右键「删除」`ctx-delete`（`Canvas.tsx:319`，danger 色）→ `store.removeKey:912-918`；列表模式行菜单同款 | 已有等价物。**TP 没有二次确认**，但撤销栈接着它（Ctrl+Z 即回，见 2.2.5c）—— 这是有意的取舍，不判缺口 | 无 | — | — |
| 2.2.2b | **勾选多步 → 批量删除 / 全部启用停用** | `EditApiScenario.vue:866-870`、`:2642-2673`（批量删除）、`:846-870`（`batchOperators`：enableAll / disableAll / expand / collapse / 批量删） | Shift 框选多节点（`Canvas.tsx:336-337` `onSelectionChange` + `selectionKeyCode="Shift"`），但**多选之后只有「成组」**（`canvas-group` `:380-403`）—— 没有批量删除、批量禁用、批量移入 | 缺：多选之后的批量动作。`store` 侧 `removeKey:912` / `toggleDisableKey:933` / `moveInto:940` 三件都是现成的单点动作，只差一个循环 | 框选之后的批量动作（删除 / 禁用 / 移入容器 三件） | **D542** | P1 |
| 2.2.2c | Delete 键删除选中步骤 | **MS 无**（未发现任何 Delete/Backspace 绑定，见 §5 Q9） | `Canvas.tsx:332` `deleteKeyCode={null}` —— **显式关掉**，与 `:331 nodesConnectable={false}`、`:329 onNodesChange={() => undefined}` 同一条纪律：结构编辑只走有把手的路径 | 两侧都不做（TP 是明确关掉，不是漏） | 无 | — | — |
| 2.2.2d | 步骤级回收站 | **MS 无** | 无（场景步骤无回收站；场景本体有，`pages/scenes.tsx` 回收站 + `scene-undo-delete:1141`） | 两侧一致 | 无 | — | — |

#### 2.2.3 移动 / 拖拽排序 / 换父

| # | MS 的把手 | MS 判据（文件:行） | TestPilot 对照（文件:行） | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| 2.2.3a | 树内拖拽换序 / 换父（`allowDrag`/`allowDrop` 白名单） | `EditApiScenario.vue:1942`（`allowDrag`）、`:1948-1977`（`allowDrop`：只有容器吃子节点、禁自环）、`:1978-1984`（`nodeDragEnd`）、`:1593-1629`（`sort`） | 节点卡 `draggable`（`Canvas.tsx:77`）+ `onDrop` `:86-96` → `store.dropOn:866-882`；守卫集中在 `graphOps.moveNode:321-344`：不能移进自己（`:330`）、目标必须是容器（`:333`）、不能移进自己后代（`:335` `isInside`） | 已有等价物，且**拒绝时把话说出来**（`ListMode.tsx:186`、`:202` 有 `message.warning`；MS 的 `allowDrop` 是静默不接，用户只看到「拖不动」） | 无 | — | — |
| 2.2.3b | 拖到**同级精确位置** | `:1948-1977`（原生 before/after/inner 三档） | 列表模式已完全对齐：`ListMode.tsx:190-201` 算出 index 并 `moveNodeTo(moved, parentKey, at)`（`:196-198` 注释专门处理「先删后插」错位一格）；**画布落不到精确位**，只有「容器末尾 / 某节点之后」（`store.dropOn:875-878` + `insertIndexAfterTopLevel:1388-1395`） | 列表模式齐，画布缺精确落位 | **已落地（D547，2026-12-22）**：同 §2.2.1e，拖到同级节点的上半/下半即插它前/后（2px `scene-drop-line` 横线 + `moveNodeTo` 第 index 位；先删后插的错位已修），列表模式那条 `moveNodeTo` 路照旧；两个入口只占一个号 | 随 **D547** | P2 |
| 2.2.3c | 显式换父（MS 只能靠精拖） | **MS 无右键** | `ctx-move-into`（`Canvas.tsx:317`）→ `MoveIntoModal`（`:162-193`，`move-into-modal`，只列合法容器） | **TP 强于 MS**（不用鼠标精拖也能改父子，键盘可达） | 无 | — | — |
| 2.2.3d | 上移 / 下移（同层挪一格） | `:1593-1629`（`sort` 走 el-tree 拖拽；**没有独立上/下按钮**） | `graphOps.reorder(nodes, key, toIndex)`（`:442-452`）**已实现、已有单测**（`graphOps.test.ts:199-201`「reorder 搬移同层节点到目标位」），但 `grep -rn reorder web/src/scene/*.tsx` **零命中** → 没有任何界面接它 | **纯函数已完，界面零把手**：最细的同层挪动今天只能靠拖，而函数与单测早就躺在那儿（比 §1 那批「后端已完界面零把手」更便宜 —— 连后端都不用碰） | 同层上移/下移把手（行首 ⋮ 或属性面板挂两个箭头即可） | **D543** | P1 |
| 2.2.3e | 拖出容器（脱离循环 / if） | `:1948-1977`（拖到顶层同一路径） | 同 2.2.3a（`toParent: null`，`store.dropOn:875-878`）；列表模式注释原文「T20 列表模式的『拖出循环』」（`ListMode.tsx:175`） | 已有等价物 | 无 | — | — |

#### 2.2.4 复制 / 粘贴 / 重命名 / 启用停用 / 折叠

| # | MS 的把手 | MS 判据（文件:行） | TestPilot 对照（文件:行） | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| 2.2.4a | 步骤复制（副本名 `name += '_copy'`，并清资源 id 防撞车） | `EditApiScenario.vue:1800-1819`（`copyRow`）、`:1788-1799`（`resetResourceId`） | 右键 `ctx-duplicate`（`Canvas.tsx:309`）→ `graphOps.duplicate:397-409`（新 key 由 `nextKey` 生成）；列表模式行菜单同款 | 已有等价物（TP 重打 key 与 MS 的 `_copy` 后缀等价，且不会两个副本同名） | 无 | — | — |
| 2.2.4b | 跨容器/跨场景复制粘贴步骤 | **MS 无 Ctrl+C/V**（见 §5 Q9） | `store.copyNode:994-1001` + `pasteInto:1003-1017`，内存剪贴板（`clipboard: StepNode \| null` `:335`）；**列表模式有粘贴钮**（`ListMode.tsx:125-127` `list-paste`，只在有内容时渲染），**画布上没有**「复制这个 → 粘到别处」，只有原位 `ctx-duplicate` | 已有等价物（列表模式），画布缺这一口；剪贴板不入持久层，刷新即失（这是对的，跨会话的步骤剪贴板会咬人） | 画布侧「复制节点 / 粘贴到…」把手 —— **落点与 D542 的多选把手是同一处菜单，同批做、不另占号** | — | — |
| 2.2.4c | 步骤行**就地改名**（双击变输入框） | `ApiBaseComponent.vue:26-36`（就地输入）、`:44-48`、`:323-328` | 右键「重命名」→ 选中并把焦点打到属性面板的 `prop-name`（`Canvas.tsx:303-308`，注释原文「选中即打开属性面板；下一步聚焦名称输入」） | 已有等价物，路径差一步。**不做就地输入框**：节点卡是固定 `NODE_W × NODE_H`（`Canvas.tsx:72` 的 style），就地输入框会挤爆 —— 这条是布局事实，不是偏好（口径见 CLAUDE.md「布局类改动必须在真浏览器里量」） | 无 | — | — |
| 2.2.4d | 步骤启用/停用开关 | `ApiBaseComponent.vue:71-81`（`el-switch`）、`EditApiScenario.vue:343`（`enable()`） | 右键「禁用/启用」`ctx-disable`（`Canvas.tsx:310`）→ `graphOps.toggleDisable:287-295`；停用节点 55% 透明 + 「已禁用」角标（`Canvas.tsx:83` `node-disabled-tag`）；属性面板另有 `prop-disable`（`PropsPanel.tsx:995`） | 已有等价物（TP 两处入口 vs MS 行内开关；字段 `disable` 与 MS 的 `enable` 反相但一一对应） | 无 | — | — |
| 2.2.4e | **展开/折叠**单个步骤 + 「全部展开 / 全部收起」 | `ApiBaseComponent.vue:21-25`、`:243-250`；`EditApiScenario.vue:846-870`（`expandAll`/`collapseAll`） | 容器节点折叠角标 `node-collapse-<key>`（`Canvas.tsx:100-105`）；**没有全局展开/收起** | 缺全局折叠（大场景逐个点很痛）。TP 另有 MS 没有的小地图 + `fitView`（`Canvas.tsx:354-363`、`:340`）做补偿 | 「全部折叠 / 全部展开」一把 —— **落点同 D542 的多选把手区，同批做、不另占号** | — | — |

#### 2.2.5 键盘流

| # | MS 的把手 | MS 判据（文件:行） | TestPilot 对照（文件:行） | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| 2.2.5a | Ctrl+S 保存 | `EditApiScenario.vue:1480`、`:1487-1489` | `SceneEditor.tsx:171`（Ctrl/⌘+S → `store.save()`）；钮 `scene-save` `:289` | 已有等价物 | 无 | — | — |
| 2.2.5b | Ctrl+R **快捷调试** | `EditApiScenario.vue:1490-1492`；`api/api-definition/api-automation.js:266-282` | **无 Ctrl+R**：只有 `scene-debug` 钮（`SceneEditor.tsx:296`）与 Ctrl+J 唤运行面板（`:163-167`） | 缺快捷键。调试是编排里最高频的动作，MS 给键、TP 只给钮 | 场景调试快捷键（补 Ctrl+R 或并入现有键位表）。**§1 没有可并的同号条目** —— 查过：§1 唯一讲调试入口的是 D514「缺独立调试台」，那是**缺一个页面**而不是缺一个键，形状不同不能并号；而 B 域 11 个可用号已被更高优先级条目占满 → 进候补 | **§5 Q16 候补第 6 位** | P2 |
| 2.2.5c | 撤销 / 重做 | **MS 无**（见 §5 Q9） | Ctrl+Z / Ctrl+⇧Z / Ctrl+Y（`SceneEditor.tsx:172-173`）+ 顶栏 `scene-undo:282` / `scene-redo:286`；栈深 50（`graphOps.ts:764 limit = 50`） | **TP 强于 MS** | 无 —— **不要为了对齐而回退** | — | — |
| 2.2.5d | 未保存离开拦截 | **MS 无 beforeunload**（见 §5 Q9） | `useBlocker`（`store.ts:146-148`）+ `beforeunload`（`:151-157`）+ `leave-guard-modal`/`leave-go`/`leave-stay`（`SceneEditor.tsx:353-359`） | **TP 强于 MS** | 无 —— **不要为了对齐而回退** | — | — |
| 2.2.5e | 键盘新建步骤 / 方向键移节点 | **MS 无** | 见 2.2.2c：`nodesConnectable={false}` + `onNodesChange={() => undefined}`，画布不吃原生键盘编辑 | 两侧都不做（TP 明确关掉） | 无 | — | — |

#### 2.2.6 就地改字段（属性面板 vs MS 的树内联表单）

| # | MS 的把手 | MS 判据（文件:行） | TestPilot 对照（文件:行） | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| 2.2.6a | 步骤配置**内联在树里**展开编辑 | `EditApiScenario.vue:275-358`（逐层挂各自组件）+ `menu/Setting.js:109-133`（`TYPE_TO_C` 类型→组件表） | 右侧属性面板三页签：配置（`PropsPanel.tsx:918`）/ 断言（`:929-988`）/ 高级（`:989-1004`） | 形状不同（TP 固定右栏，MS 内联铺开）。TP 的做法在 24 种 kind 下更稳：内联会让树随表单高度跳动，画布坐标必抖 | 无 | — | — |
| 2.2.6b | 场景**变量**五类：常量 / 列表 / CSV / 计数器 / 随机 | `variable/VariableList.vue:31-35`、`:53-57`（CONSTANT/LIST/CSV/COUNTER/RANDOM），导入导出与批量添加 `:59-77` | `PropsPanel.tsx:439-514`：`VAR_TYPE_OPTIONS` `:50-56` = 常量 / 列表 / 计数器(局部) / 计数器(全局) / 随机 **五类**（计数器四元组 `:61-78`，随机三元组 `:82-99`）；**变量类型下拉里选不到 CSV**，CSV 走另一棵 `tree_dataset`（`:515-569`）+ 独立页 `pages/datasets.tsx:1-2`（后端 `scenario/schemas.py:78`） | 五类能力都在，但**「变量表里直接选 CSV 文件/数据集并把列绑到变量名」这一档缺**，要先去数据集页建、再回场景里挂 | 变量类型里的 CSV 档（选数据集 → 绑列到变量名） | **D548** | P2 |
| 2.2.6c | 公共请求头（**场景级**，本场景所有步骤共享） | `VariableList.vue:189`（场景变量弹窗里的「公共请求头」页签，落在场景自己的字段上） | 场景内**没有**这一档：`PropsPanel.tsx:597-613` 只有**公共断言**（`scene-cassert` 前缀）。但这件事 TP 在另外两层有：环境级「公共请求头」（`EnvPanel.tsx:954`，`:1064` 明写「均参与接口执行」）与项目级「全局请求头」（`:1923-1929`） | **三层里缺最细的那一层**：同一环境里两个场景要带不同 token / 租户头时，TP 只能逐接口写、或再开一个环境；MS 在场景里加一行就完事。不是零能力，是**层级少一档** | 场景级公共请求头表（与公共断言同节、同持久化路径；后端 `scenario/schemas.py` 要加字段 → 属新形状，不是纯把手） | **D549** | P2 |
| 2.2.6d | 引用步骤「打开源场景」直达 | `component/StepExtendBtns.vue:8-37`（悬停更多菜单里的 `openScenario`） | 子场景步骤 `prop-sub-scenario`（`PropsPanel.tsx:775-793`，`:787-791` 如实说明「环境、运行时限、取消信号是整场运行的范围…环与超过 3 层嵌套在保存时就被拦下」）；正向另有 `refs` 节 | 已有等价物（TP 走正向 refs + 反查抽屉两条路，MS 走跳转一条，都能到） | 无 | — | — |
| 2.2.6e | 引用设置三勾选（是否同步源 / 是否只读…） | `StepExtendBtns.vue:45-62`（三个 checkbox） | 无：TP 的引用恒为「实时指向源用例」（`stepTypes.ts:26`） | 语义不同，与 2.2.1c 同源 —— **不做副本/冻结语义**（§4 第 17 条） | 无 | — | — |
| 2.2.6f | **场景本体字段（名称 / 优先级 / 标签 / 所属模块）在编辑器内可改** | `ApiScenarioList.vue` 行内改 + 编辑页头部表单（`EditApiScenario.vue` 头部带名称与保存 `:118-127` 同区） | `PropsPanel.tsx:432-438` 基本信息节是**只读文本**；`store.saveBody:1335-1375` 的请求体**不含** `name`/`priority`/`tags`/`module_id`，且硬发 `module_set: false`（`:1340`）。这四样只能在列表页改（`pages/scenes.tsx:1541` 名 / `:1544` 优先级 / `:1547` 标签 / `scene-move-modal:1618` 模块），而后端 `ScenarioUpdateIn` 早就收（`app/modules/scenario/schemas.py:104-109`） | **后端已完，界面零把手**：`PUT` 收这四个字段，编辑器的保存体干脆没带。编排到一半想改个名、换个模块得退出编辑器回列表 —— 打断的是编排流本身 | 场景编辑器内改 名称 / 优先级 / 标签 / 所属模块（`saveBody` 补四字段 + `PropsPanel:432` 由只读换控件；后端零改动） | **§1 的 D520** | P1 |
| 2.2.6g | 场景设置面板（失败处理 / 超时 / 并发 / 环境） | `EditApiScenario.vue:118-127`（enableCookieShare、onSampleError）、环境 popover `:130-145`、`common/ApiRunMode.vue:1-88` | `SettingsModal.tsx` 三件：失败继续 `:35` / 超时 `:45` / 可见范围 `:52`；`PropsPanel.tsx:570-579`（`scene-fail-continue`）与 `:581-595`（`scene-max-runtime`）**与前者重复一份**（同一状态两个入口） | 设置面板缺「并发模式」（2.2.11a）；Cookie 共享在 TP 是**环境级**（`EnvPanel.tsx:120-123` 的「Cookie 共享」开关，后端 `execution/runner.py:556-557` 读 `env["http"]["cookie_share"]`，缺省 `env/services.py:99 false`）—— 形状不同不是缺口 | 「两个入口改同一状态」是本仓自己的重复问题，不属对齐面 → 进 **§5 Q10 请裁定**（要不要把 `SettingsModal` 收成 `PropsPanel` 的锚点跳转） | — | — |
| 2.2.6h | 计划关联 / 定时 / 版本的**入编辑器**入口 | 计划关联在列表：`ApiScenarioList.vue:683-687`、`:1029-1032`、`:1146-1160` | 计划关联也只在列表：`scene-batch-plan`（`pages/scenes.tsx:1110`，`PlanPickerModal` `:1525-1530`，权限 `testplan:link:create` `:181`） | 已有等价物（两侧都在列表，编辑器内都没有） | 无 | — | — |

#### 2.2.7 场景级断言 / 提取

| # | MS 的把手 | MS 判据（文件:行） | TestPilot 对照（文件:行） | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| 2.2.7a | 场景内断言/提取步骤（独立 kind） | `menu/Setting.js:212-234`（逻辑控制器内的断言、等待类） | `stepTypes.ts:14-19` 的 `assert` / `extract` / `set_var`；步骤级断言表 `PropsPanel.tsx:1124-1211` `AssertionListEditor`（单条超时 `-timeout-i:1185`、启用 `-enabled-i:1190`、上下移 `-up-i:1192` / `-down-i:1194`） | 已有等价物，且多**排序 + 逐条启用 + 单条超时**三样（MS 的断言行没有） | 无 | — | — |
| 2.2.7b | 场景级「公共断言」 | 无对位物（MS 的场景级公共项是**请求头**，见 2.2.6c） | `PropsPanel.tsx:597-613`（`scene-cassert` 前缀） | **TP 自有**（MS 没有的那半） | 无 | — | — |
| 2.2.7c | 提取表达式的种类 | `extract/ApiExtractCommon.vue:107-114`（8 个来源）、`model/ApiTestModel.js:114-118`（Regex / JSONPath / XPath 三类） | `req.ts:229-233` 三路（last_response / header / status），后端 `app/shared/extract.py:26`、`extract_value:55-76` | 同一件事的两侧：**表达式种类少 Regex / XPath 两档已在 §2.1.12 计号** | **已落地（D540，2026-12-22）**：`EXTRACT_EXPR_TYPES` 与 `req.ts` 同源（`extractExprTypes.contract.test.ts` 钉死），`ExtractorListEditor` 的响应体来源下多一枚类型下拉，按类型换占位符（场景与用例共用同一份提取器形状，只占一个号） | 随 **D540** | P1 |

#### 2.2.8 等待 / 定时器

| # | MS 的把手 | MS 判据（文件:行） | TestPilot 对照（文件:行） | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| 2.2.8a | 固定定时器 | `menu/Setting.js:276-289`（`menu_timer`）→ `component/ConstantTimer.vue:13-21` | `sleep` kind，新节点带底稿 `ms:1000`（`store.dropOn:892-894`，注释原文「不给底稿的话每个新节点都顶着 missing_config 红角标」） | 已有等价物 | 无 | — | — |
| 2.2.8b | 随机定时器 / 同步定时器 | `menu/Setting.js:276-289`（同组其它 timer） | `sleep` 只有固定值；无随机区间、无「等条件满足」型同步步骤 | 缺随机等待与同步等待（MS 那两类是 JMeter 元素，本仓执行核不演 JMeter 语义） | **未判缺口** —— 按业主裁定 4「对齐能力不对齐结构」，随机延时算不算要对齐的能力要先问 → **§5 Q11** | — | — |

#### 2.2.9 成组 / 并发

| # | MS 的把手 | MS 判据（文件:行） | TestPilot 对照（文件:行） | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| 2.2.9a | 集合目录（把多步打成一个包） | `menu/Setting.js:15-88`（`STEP()` 容器）、`:212-234` | 多选 → `canvas-group`（`Canvas.tsx:380-403`），`sameLevelSelection`（`:406-411`）只允许同层成组 → `store.groupSelected:971-992` | 已有等价物，且**多一条同层约束**（防出跨层怪组） | 无 | — | — |
| 2.2.9b | 事务控制器 / 并发组 | `menu/Setting.js:212-234`（`menu_logic_controller` 内的事务与并发项） | `group` 容器在，但 `group.parallel` **执行核明确拒绝**：`app/modules/scenario/graph.py:613-615` → `not_supported_yet`「group 并发执行（.parallel）为二期能力（§7.4）」，前端同步显示（`PropsPanel.tsx:909`） | 缺并发组执行 —— **但这是二期裁定**：前后端一致把话说死，没有假控件 | 见 2.2.11a 一并裁定（**§5 Q12**），不占号 | — | — |

#### 2.2.10 容器语义完备性

| # | MS 的把手 | MS 判据（文件:行） | TestPilot 对照（文件:行） | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| 2.2.10a | 循环控制器（次数 / while） | `menu/Setting.js:212-234`；`component/LoopControl.vue` | `stepTypes.ts:67` `LOOP_MODES = ["count","while"]`；`break`/`continue` 两个 kind，且**本地就管住游离**（`graphOps.ts:682-684` `break_outside_loop`） | 已有等价物，且多一条静态校验（MS 把 break 放外面是运行时才炸） | 无 | — | — |
| 2.2.10b | forEach（列表遍历） | `menu/Setting.js:212-234`（`ForEachController`） | `foreach` kind；节点卡摘要直接显示「列表变量 → 项变量」（`Canvas.tsx:39`） | 已有等价物 | 无 | — | — |
| 2.2.10c | if 多分支（含 else） | `menu/Setting.js:212-234`（`IfController`） | `if` kind + `BranchEditor`（`PropsPanel.tsx:1043-1094`），else 条件常量 `stepTypes.ts:64 ELSE_COND`，空分支报 `empty_cond`（`graphOps.ts:642-753` 的 11 码之一） | 已有等价物 | 无 | — | — |
| 2.2.10d | 嵌套层数上限 | 无显式上限（JMeter 侧软限） | `stepTypes.ts:36 MAX_DEPTH = 10`，超了报 `depth_exceeded`；子场景另有「超过 3 层嵌套保存就被拦下」（`PropsPanel.tsx:787-791`） | **TP 严于 MS**（明确数字 + 保存时拦） | 无 | — | — |

#### 2.2.11 运行控制（编排面里改的那些）

| # | MS 的把手 | MS 判据（文件:行） | TestPilot 对照（文件:行） | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| 2.2.11a | **运行模式：串行 / 并发**（并发线程数、报告类型、资源池） | `common/ApiRunMode.vue:1-88`（`runMode` serial/parallel + `reportType` + `resourcePool`），入口 `EditApiScenario.vue:118-127` | **前后端都没有这个字段**：`app/modules/scenario/schemas.py` 里 `grep -n "parallel\|串行\|并行\|concurren"` 只命中列表筛选的无关注释（`:161`、`:168`）；执行恒串行 | 缺整块（并发是 MS 的性能向入口） | **先要裁定再谈号**：并发执行与 2.2.9b 是同一条二期能力（`graph.py:613-615` 白纸黑字），而并发压测本仓另有性能模块（口径见 §4 第 18 条，指向 E 台账）→ **§5 Q12** | — | — |
| 2.2.11b | 样本错误时是否继续（onSampleError） | `ApiRunMode.vue`（onSampleError）、`EditApiScenario.vue:118-127` | 场景级：`scene-fail-continue`（`PropsPanel.tsx:573`）/ `scene-settings-failfast`（`SettingsModal.tsx:35`） | 已有等价物（场景级齐全） | 无 | — | — |
| 2.2.11c | **步骤级「失败继续」**（单步忽略失败） | UI 侧明文：`ui-test/backend/.../dto/request/ParameterConfig.java:19` `ignoreFail`；接口场景侧走 JMeter 的 onSampleError | **执行核早就吃这个字段**：`app/modules/scenario/handlers.py:1939` 读 `optional`，`execution/runner.py:262`、`:289` 按它决定继续还是中止。但 `grep -rn "optional" web/src/scene/ web/src/api/scene.ts` **只命中 `store.ts:94` 的一句注释** —— **界面零把手** | **后端已完，界面零把手**（教科书级：字段有、引擎读、行为在，就是没人能勾上它）。同一件事在 UI 用例侧**已经有把手**：`web/src/ui/CommandParams.tsx:177-183` 就是命令级 `optional` 的勾选框 —— 同一语义在 UI 域给了控件、在场景域没给，这条不一致本身就是证据 | 场景步骤级「失败继续」把手（`PropsPanel.tsx:989-1004`「高级」页签加一个 Switch，照 `CommandParams.tsx:177-183` 抄交互）→ **并进 §1 的 D525**（「批量编辑字段集不含『失败继续』」：勾这个字段今天只有两条路 —— 批量编辑（缺）或单步把手（缺），**同一个字段的两条路都断，只占一个号**）。跨台账提醒：跟踪域也有一条同号 D525，见 §5 Q14 | 随 **D525** | P1 |
| 2.2.11d | 步骤级**重试**（开关 + 次数） | `ParameterConfig.java:25` `retryEnable`、`:37` `retryNumber`；控制器 `hashtree/MsUiRetryLoopController.java:26-29` | 无步骤级重试。**别和已有的混淆**：`req.ts:151` 的 `connect_retries` 只管**连不上**（封顶 5 次，`RequestEditor.tsx:485`），业务失败/断言没过不重跑 | 缺：整步重跑 | 步骤级失败重试（次数 + 间隔，要动 `handlers.py` 的循环 → 新形状）。**号段已占满，进 §5 Q15 请裁定**（要么给 B 域扩号，要么裁定不做） | — | — |
| 2.2.11e | 场景超时 | `EditApiScenario.vue` 头部无独立超时项（走环境/JMeter 配置） | `scene-max-runtime`（`PropsPanel.tsx:584`）+ `scene-settings-timeout`（`SettingsModal.tsx:45`），缺省 30 分钟（`:109 DEFAULT_MAX_RUNTIME_MS = 1_800_000`，旁边有依据注释） | **TP 强于 MS**（明确场景时限 + 有据缺省） | 无 | — | — |
| 2.2.11f | 运行中取消 | 列表侧停止 | `scene-cancel-run`（`SceneEditor.tsx:306`） | 已有等价物 | 无 | — | — |
| 2.2.11g | 引用步骤的 ref 失效守卫 | `EditApiScenario.vue:1788-1799`（副本清 ref） | `graphOps.ts:686` `missing_ref`（`REF_REQUIRED_KINDS` 缺 ref → 保存即报错并定位） | **TP 严于 MS**（保存时就知道「这一步没指向任何东西」） | 无 | — | — |

#### 2.2.12 校验与冲突可见性

| # | MS 的把手 | MS 判据（文件:行） | TestPilot 对照（文件:行） | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| 2.2.12a | 保存时后端校验，错误以 toast 返回 | `EditApiScenario.vue` 保存回调 | 本地校验 `graphOps.valWalk:642-753`，**11 种码**（`bad_node` / `depth_exceeded` / `bad_key` / `dup_key` / `unknown_kind` / `kind_not_available` / `break_outside_loop` / `missing_ref` / `missing_config` / `children_not_allowed` / `empty_cond`）+ 节点红角标 `node-badge`（`Canvas.tsx:96-98`，提示语「本地校验问题，见底部问题面板」）+ 底部问题面板（`IssuePanel.tsx`）；后端 `validation_error` 另有分支（`store.ts:1179-1182`） | **TP 远强于 MS**（MS 运行才知道，TP 边编边标 + 红角标 + 定位） | 无 —— **不要为了对齐而回退** | — | — |
| 2.2.12b | 保存冲突（别人也改了） | 无（MS 后写覆盖前写） | 409 → 冲突弹窗（`store.ts:1156-1178`），三选：用服务端的 `takeServer:1246` / 抄自己的到剪贴板 `copyMine:1284` / 带版本号强存 `forceSaveWithVersion:1188` | **TP 强于 MS** | 无 —— **不要为了对齐而回退** | — | — |
| 2.2.12c | 实时进度投影断线自愈 | 无（MS 靠刷新） | SSE 三连击降级（`store.ts:1038-1062`，`SSE_DOWN_STRIKES = 3` `:248`） | **TP 强于 MS** | 无 | — | — |

#### 2.2.13 版本 / 历史 / 回收

| # | MS 的把手 | MS 判据（文件:行） | TestPilot 对照（文件:行） | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| 2.2.13a | 变更历史（谁在什么时候改了什么） | `complete/EditCompleteHTTPApi.vue:33-35`（`openHis`，**非 xpack**） | `scene-history`（`SceneEditor.tsx:247`）→ `RevisionDrawer.tsx`（`FIELD_LABELS:12-23` 逐字段中文化） | 已有等价物 | 无 | — | — |
| 2.2.13b | **版本历史 + 对比 + 回到某版本** | `EditCompleteHTTPApi.vue:36-47`（`mx-version-history`，**带 `v-xpack` = 商业版功能**；事件 `compare`/`checkout`/`setLatest`） | 修订列表**只读**：`grep -rn "restore\|rollback\|revert" web/src/scene/` 零命中（`api/scene.ts:262` 的 `restore` 是回收站还原，两回事） | 缺「从修订恢复」。**但 MS 那一侧是 xpack 收费功能** —— 「对齐 MS」到底含不含收费版要先裁 → **§5 Q13**，**不占号**（裁定要含才占） | 见 §5 Q13 | — | — |
| 2.2.13c | 场景回收站 | `ApiScenarioList.vue` 回收站入口 | `pages/scenes.tsx` 回收站 + `scene-batch-restore` + `scene-undo-delete:1141` | 已有等价物，且多「撤销删除」 | 无 | — | — |

#### 2.2.14 反查（这一步 / 这个场景被谁用）

| # | MS 的把手 | MS 判据（文件:行） | TestPilot 对照（文件:行） | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| 2.2.14a | 场景的引用查看（被哪些场景 / 计划引用） | `ScenarioExtendBtns.vue:8`、`:44-48`；`ShowReference.vue:3-16`（场景 + 测试计划两页签） | `scene-row-refs`（`pages/scenes.tsx:1464`）→ `ReferencesDrawer objectType="scenario"`（`:1519-1521`）；场景↔场景那条独立轴见 `stepTypes.ts:24-26` 注释 | 已有等价物 | 无 | — | — |
| 2.2.14b | 正向看（这个场景依赖谁） | 步骤树本身就是正向视图 | `PropsPanel.tsx:619-645` `refs` 节（`:391-392` 注释明写**只列正向引用**，反向在抽屉） | 已有等价物（两向都有，分在两处） | 无 | — | — |

#### 2.2.15 视图辅助（TP 自有，MS 无对位物）

| # | MS 的把手 | MS 判据 | TestPilot 对照（文件:行） | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| 2.2.15a | 缩放 / 适配视图 | **MS 无**（竖排树不需要） | `minZoom 0.5` / `maxZoom 2.0` / `fitView`（`Canvas.tsx:338-340`） | TP 自有 | 无 | — | — |
| 2.2.15b | 小地图 | **MS 无** | MiniMap（`Canvas.tsx:354-358`）+ `canvas-minimap-toggle`（`:360-363`） | TP 自有 | 无 | — | — |
| 2.2.15c | 自动布局 | **MS 无** | 每次结构变更后自动 `autoLayout`（`Canvas.tsx:235-242`，算法 `layout.ts`）；**画布坐标不参与执行语义**（`stepTypes.ts:42-46` 注释原文「layout 只影响画布可视位置，与执行语义无关」） | TP 自有。这也是本仓选图不选树的代价被消掉的地方：**手摆坐标永远不会改变执行顺序**，而 MS 的「拖到哪 = 执行序」没有这个保证 | 无 | — | — |
| 2.2.15d | Shift 框选多选 | **MS 无**（用 checkbox 全选 `:846-870`） | `selectionKeyCode="Shift"`（`Canvas.tsx:337`）+ `onSelectionChange` | TP 自有，但**多选之后的动作只有成组** → 已由 D542 承载 | 随 **D542** | P1 | MS 的 checkbox 全选与 TP 的 Shift 框选是两种多选范式，TP 这套已在，只缺「多选之后能干什么」，故不另占号（同 D517「两个入口只占一个号」的口径）。 |
| 2.2.15e | 画布导出为图片 | **MS 无** | 无 | 两侧都没有 | 不做（§4 第 19 条） | — | — |
| 2.2.15f | 未保存标记 | **MS 无** | `canvas-hint-dirty`（`Canvas.tsx:365-367`） | TP 自有 | 无 | — | — |
| 2.2.15g | 只读态（报告快照里的场景） | 无对位物 | `store.readOnly`（`:338`，由 `loadReport:738-766` / `loadCardGraph:774-801` 置位）+ `scene-readonly-banner`（`SceneEditor.tsx:218`）+ 拖放/右键/快捷键四处同门（`Canvas.tsx:68`、`ListMode.tsx:178`、`SceneEditor.tsx:168`） | **TP 自有**，且是「三态不混用」口径的一部分 | 无 | — | — |

#### 2.2.16 场景的导入导出

| # | MS 的把手 | MS 判据（文件:行） | TestPilot 对照（文件:行） | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| 2.2.16a | 场景导出（MS 自有格式 / jmx） | `ApiScenarioList.vue:1469`（`jmxObj`） | JSON 导出（`pages/scenes.tsx:742-762`）+ 批量「导出选中」（`scene-batch-export:1122`） | 已有等价物（TP 只导自有 JSON，不导 jmx —— 执行核不演 JMeter，§4 第 15 条） | 无 | — | — |
| 2.2.16b | 场景导入 | 同上 | 导入（`pages/scenes.tsx:766-791`）；后端 `scenario/import_services.py` | 已有等价物 | 无 | — | — |

**§2.2 小结**（计数由脚本数表得出）：**68 行 / 16 族**（2.2.1 增 6、2 删 4、3 移动 5、4 复制改名折叠 5、
5 键盘 5、6 就地改字段 8、7 场景级断言提取 3、8 等待 2、9 成组并发 2、10 容器语义 4、11 运行控制 7、
12 校验冲突 3、13 版本历史 3、14 反查 2、15 视图辅助 7、16 导入导出 2）。判缺口 **6 条**、
**并进已有号 4 处**、**候补 1 条**、**刻意不判缺口而请裁定 4 处**：
- 新占号 **2 条 P1**：**D542**（框选之后的批量动作，2.2.2b）/ **D543**（同层上移下移，2.2.3d）。
- 新占号 **3 条 P2**：**D547**（画布边中点插入 + 精确落位，2.2.1e）/ **D548**（场景变量表的 CSV 档，2.2.6b）/
  **D549**（场景级公共请求头，2.2.6c）。
- 并进已有号 4 处：2.2.6f 编辑器内改本体字段 → §1 的 **D520**；2.2.11c 步骤级失败继续 → §1 的 **D525**；
  2.2.7c 提取表达式 → §2.1 的 **D540**；2.2.3b 精确落位 → 本节 **D547**。全是「同一能力两个入口只占一个号」
  那条纪律（承 §1 的 D517）。另有 2.2.4b 画布复制粘贴、2.2.4e 全部展开收起两处**明确写「同批做、不另占号」**，
  落点是 D542 那一片把手区 —— 并的是同一处代码位置，不是并的两个概念。
- 候补 **1 条 P2**：场景调试快捷键（2.2.5b）→ **§5 Q16 第 6 位**。§1 没有可并的条目：§1 唯一讲调试入口的是
  D514「缺独立调试台」，那是**缺一个页面**而不是缺一个键，形状不同不能并号。
- 请裁定 4 处：并发模式 → Q12；从修订恢复 → Q13（MS 侧是 `v-xpack` 收费功能）；步骤级重试 → Q15；
  随机 / 同步定时器 → Q11。

净结论比 §1 更尖锐：**画布本身（图、自动布局、缩放、静态校验 11 码、保存冲突三选、只读态、撤销重做、
SSE 断线自愈）本仓已经超出 MS**，缺的全是编排日常的小把手 —— 多选批量（D542）、同层挪一格（D543）、
编辑器内改名换模块（D520）、步骤级失败继续（D525）。这四条里 D542/D543 纯前端，D520 的后端
`ScenarioUpdateIn:104-109` 已收字段，D525 的执行核已经读 `optional` —— **四条都不需要新后端形状**，
这就是本节「先做」的唯一依据。反过来，本节 68 行里有 **17 行** 的现状写的是「TP 强于 MS / TP 自有」
（2.2.1d、2.2.3c、2.2.5c、2.2.5d、2.2.7b、2.2.10d、2.2.11e、2.2.11g、2.2.12a/b/c、2.2.15a/b/c/d/f/g），
这些一格都不许动：MS 是竖排树、没有撤销也没有冲突检测，「对齐交互全集」不等于把这些删掉。

### 2.3 UI 命令编辑器逐项

> **先更正本文件开头的前提 1**（这条更正很重要，否则整节会被写成「MS 侧不可证，所以不判」）：
> `ui-test/frontend` 确实**没有 Vue 源码**，但这不等于 MS 的 UI 命令面不可证 ——
> 命令目录整体躺在**后端明文的 110 个 JSON 定义**里：
> `ui-test/backend/src/main/java/io/metersphere/impl/cmd/definition/*.json`，
> 每条带 `name`（英文码）/ `viewType`（分类）/ `cnName`（**简体中文命令名，明文**）/ `cnDesc` / `target` / `value` / `sort`。
> 分类表 `constants/AtomicCommandTypeEnum.java:4-11`（8 类，中文名明文：数据提取 / 元素操作 / 键盘操作 /
> 浏览器操作 / 校验 / 对话框操作 / 鼠标操作 / 流程控制）；定位类型 `constants/LocateTypeEnum.java:3-16`（**13 种**）；
> 比较符 `constants/ValidateTypeConstants.java:29-38`（**10 档**）；重试与截图字段
> `dto/request/ParameterConfig.java:19`（`ignoreFail`）/ `:25`（`retryEnable`）/ `:37`（`retryNumber`）、
> `impl/CommandConfig.java:20`（`secondsWaitElement=15000`）、`:23,28,35`（截图三开关 + 路径）。
> **所以：命令目录、中文命令名、定位器枚举、比较符、重试/超时/截图字段 = 可证（本节照此判）。**
> **仍然不可证的是按钮 DOM 顺序、抽屉分节顺序、空态文案、图标**（只在压缩产物里，见前提 1），
> 涉及这四样的判断一律不进结论、只进 §5。
> 本仓真源：`web/src/ui/commands.ts`（`COMMAND_TYPES:32-38` = **29 条**、`LABELS:105-115`、
> `COMMAND_CATEGORIES:70-78`、`ELEMENT_TYPES:47`），由 `ui/commandsParity.contract.test.ts` 与
> `ui/locatorTypes.contract.test.ts` 两道门钉住与后端 `app/modules/ui_test/commands.py` /
> `models.py:29` 同源；参数表单 `web/src/ui/CommandParams.tsx`；列表编辑 `web/src/shared/StepListEditor.tsx`。

#### 2.3.1 命令目录（八族逐族对）

| # | MS 的族与命令 | MS 判据（文件:行） | TestPilot 对照（文件:行） | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| 2.3.1a | **浏览器操作 4 条**：打开网页 open / 选择内嵌网页 selectFrame / 选择弹出窗口 selectWindow / 设置窗口大小 setWindowSize | `cmd/definition/{open,selectFrame,selectWindow,setWindowSize}.json`（`cnName` 明文）；族表 `AtomicCommandTypeEnum.java:7` | `commands.ts:33,36` `open` / `switch_frame` / `switch_window`（+ `sleep` / `js` / `screenshot` 归在本族 `:71`） | **3/4**。缺 `setWindowSize`（TP 无设窗口尺寸的命令） | 窗口尺寸命令（执行核 `ui_core.py` 加一条 `page.set_viewport_size` 分派）→ **§5 Q16 候补第 9 位** | **§5 Q16 候补第 9 位** | P2 |
| 2.3.1b | **鼠标操作 17 条**：click / clickAt / doubleClick / doubleClickAt / dragAndDropToObject(At) / mouseDown(At) / mouseUp(At) / mouseMoveAt / mouseOver / mouseOut / rightClick(At) / close | `cmd/definition/` 内 `viewType=mouseOperation` 共 17 个 JSON（实测计数） | `commands.ts:33,36-37`：`click` / `dblclick` / `rightclick` / `hover` / `scroll` / `drag`（族表 `:74`） | **对齐 6 条主干**；MS 的 11 条 `*At`（带坐标偏移）与 `mouseDown/mouseUp/mouseOut/close` TP 没有。**这是有意的**：坐标级动作脆弱、分辨率相关，本仓选择只做元素级 | 坐标级鼠标动作 —— **不判缺口**（属「按能力对齐不按条目对齐」的裁量范围，进 §5 Q17 记一笔，让业主知道这是选择不是遗漏） | — | — |
| 2.3.1c | **键盘操作 5 条**（族中文名「键盘操作」）：type / sendKeys / editContent / fileUpload / screenshot | `cmd/definition/{type,sendKeys,editContent,fileUpload,screenshot}.json`；族表 `AtomicCommandTypeEnum.java:6` | `commands.ts:33,35-36`：`input` / `clear` / `select` / `key`（族表 `:75`）+ `upload` | **主干齐**（type/sendKeys 都归 `input`，fileUpload=`upload`，screenshot 有）。TP 另多 `clear` 与 `select` 两条 | 无 | — | — |
| 2.3.1d | **元素操作 13 条**，其中**等待类占 7 条**：waitForElementPresent / NotPresent / Visible / NotVisible / Editable / NotEditable / waitForText；另有 check / uncheck / addSelection / removeSelection / select / submit | `cmd/definition/` 内 `viewType=elementOperation` 共 13 个 JSON（实测） | `commands.ts:34`：`wait_element` / `wait_text`（族表 `:73`）；`select`；**没有 check/uncheck/addSelection/removeSelection/submit** | **等待只对齐 2/7**（TP 的 `wait_element` 是「出现即可见」一档，等不到 = fail）；勾选态与选项增删、表单提交四类**整块缺**。TP 用 `js` 命令能手写覆盖，但那要求用户会写 JS —— **能绕不等于有** | 元素状态命令补齐（勾选/取消勾选/选中项增删/表单提交）+ 等待档位（存在 vs 可见 vs 可交互）→ **§5 Q16 候补第 3 位** | **§5 Q16 候补第 3 位** | P2 |
| 2.3.1e | **校验 35 条 = assert* 19 + verify* 16**（断言/验证两套，各含 文本 / 标题 / 元素存在 / 不存在 / 被选中 / 可编辑 / value 值 / 弹窗文本 / 下拉选中项…） | `cmd/definition/` 内 `viewType=validation` 共 35 个 JSON（实测：`assert.json` `assertText` `assertNotText` `assertTitle` `assertChecked` `assertEditable` `assertValue` `assertSelectedLabel` `verify…` 同构） | `commands.ts:34`：`assert_text` / `assert_element` / `assert_title` **三条**（族表 `:73`） | **3/35**，但别被数字吓到：MS 的 35 = 12 个判定对象 × 「成立/不成立」两套（assert 与 verify 在 MS 里连语义都分开：assert 失败即停、verify 失败继续）。TP 的**「不成立」靠 `optional` + 反向断言吗？不靠 —— 靠没有**：TP 只有正向三条。**真正缺的**是 ①反向（不包含/不存在/未选中）②状态类（被选中/可编辑/value）③ assert 与 verify 的「失败即停 vs 失败继续」二分（TP 用 `optional` 开关表达同一件事，见 2.3.4b） | 断言种类补全（反向 + 状态类）与 10 档比较符（等于/不等于/包含/不包含/大于/大于等于/小于/小于等于/为空/不为空，`ValidateTypeConstants.java:29-38`）→ **§5 Q16 候补第 1 位** | **§5 Q16 候补第 1 位** | P2 |
| 2.3.1f | **对话框操作 8 条**：answerOnNextPrompt / webdriverAnswerOnVisiblePrompt / chooseOk(Cancel)OnNextConfirmation / chooseCancelOnNextPrompt / webdriverChoose… 共 8 | `cmd/definition/` 内 `viewType=dialogOperation` 共 8 个 JSON（实测） | `commands.ts:36-37`：`dialog_accept` / `dialog_dismiss` 两条 | **形状对齐**：MS 的 8 条是「下一个弹窗」与「当前弹窗」× alert/confirm × 接受/取消的笛卡尔组合（Selenium IDE 遗产）；TP 两条 accept/dismiss 覆盖同一能力，且 `ui_core.py:1002-1008` 对 alert/confirm/prompt 一视同仁。**「给弹窗预设置回答文本」这一档缺**（`answerOnNextPrompt` 的 `answer` 参数无处对应） | 弹窗预置回答文本 → **§5 Q16 候补第 10 位** | **§5 Q16 候补第 10 位** | P2 |
| 2.3.1g | **数据提取 11 条**：storeText / storeAttribute / storeCssAttribute / storeValue / storeTitle / storeXpathCount / storeJson / store / getCookie / setCookie / storeWindowHandle | `cmd/definition/` 内 `viewType=dataExtraction` 共 11 个 JSON（实测；`storeCssAttribute.json` 的 `cnName`=提取元素CSS属性） | `commands.ts:35`：`get_text`(=storeText) / `get_attr`(=storeAttribute，属性名走 `input`) / `js`(可覆盖 storeTitle/storeJson/store) ；保存变量字段 `save_var`（`CommandParams.tsx:170-175`） | **约 3/11**。**缺 CSS 属性提取、value 属性提取（可用 `get_attr` 传 `value` 绕）、匹配元素个数（xpath count）、窗口句柄、cookie 读写**。cookie 两条与 §2.1.13 同源 —— 已裁定不做（§4 第 16 条） | 提取类命令补全（CSS 属性 / 匹配个数 / 窗口句柄）→ **§5 Q16 候补第 4 位**；cookie 两条不做 | **§5 Q16 候补第 4 位** | P2 |
| 2.3.1h | **流程控制 17 条**：if / else / elseIf / end / do / while / times / repeatIf / forEach / run(子用例) / runScript / executeScript / executeAsyncScript / echo / pause / setSpeed / debugger | `cmd/definition/` 内 `viewType=programController` 共 17 个 JSON（实测） | `commands.ts:37`：`if` / `loop` 两条；条件表达式与跳过条数 `if_skip`（`commands.ts:340-345`）；循环轮数 + 体长 `loop_body`（`:346-356`，上限 `MAX_LOOP_COUNT = 100` `:65`） | **主干 2/17**：TP 的 if 没有 else / elseIf 分支（靠「不成立时跳过其后 N 条」表达单分支），循环只有「重复 N 条」型（无 while / forEach / repeatIf）；`run`(子用例) 在 TP 是**场景层的 ui_case 步骤**（`scene/stepTypes.ts:14-19`），不在命令层 —— 分层不同不是缺口；`runScript`≈`js`。**缺 else/elseIf 分支与 forEach** | if 的 else / elseIf 分支 + forEach → **§5 Q16 候补第 2 位** | **§5 Q16 候补第 2 位** | P2 |
| 2.3.1i | TP 侧封闭词表的**门**：29 条命令的类型、中文名、分类、说明必须前后端同源 | 前端 `commands.ts:32-38,70-78,83-96,105-115` | 后端 `app/modules/ui_test/commands.py:29-35`（类型）/ `:81-91`（`_LABELS`）/ `:102-116`（分类）；门：`ui/commandsParity.contract.test.ts:17`（读后端源码）→ 分类相等 `:59`、单处声明 `:61`、类型 `:65`、label 键序 `:66`、说明全覆盖 `:70-75` | **本仓严于 MS**：MS 的命令目录是 110 个散落的 JSON + 一个 Java 枚举，没有任何「前后端必须同表」的机械检查；本仓 29 条被一道契约门逐字段钉死 | 无 —— **不要为了对齐而回退** | — | — |

#### 2.3.2 定位器词表（元素怎么被找到）

| # | MS 的把手 | MS 判据（文件:行） | TestPilot 对照（文件:行） | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| 2.3.2a | 定位类型 **13 种**：id / css / xpath / name / className / linkText / partialLinkText / tagName / value / index / label / elementObject / elementLocator | `constants/LocateTypeEnum.java:3-16`（13 个枚举项，逐条明文） | `commands.ts:47` `ELEMENT_TYPES = ["id","css","xpath","text","name"]`；后端 `ui_test/models.py:29` `LOCATOR_TYPES` 同表；门 `ui/locatorTypes.contract.test.ts:43-44`（相等）与 `:52-53`（单处声明） | **5/13**。TP 的 `text` 是 MS 没有的（MS 用 partialLinkText 绕）；**缺 className / linkText / partialLinkText / tagName / value / index / label** 七种 | 定位器词表扩充 —— **已由 §1 的 D534 承载**（那条判的是「相对定位 / 派生定位」，是同一条词表轴；扩词表必须同时改后端元组 + 前端表，否则契约门立刻红，行内已写明） | 随 **D534** | P2 |
| 2.3.2b | 元素库元素的定位类型下拉 | 前端选项列表明文在压缩产物 `prebuilt/js/ui-71.aea81a30.js` 偏移 23527（11 项）—— **DOM 顺序不可证**（前提 1） | `ui/ElementPicker.tsx:24` `TYPE_OPTIONS = ELEMENT_TYPES.map(...)`，就地新建 `:113` 提交 `locator_type`；注释 `:23`「不给第 6 个，后端给不出的类型不许出现在界面上」 | 词表同一张表，界面无额外档 | 同 2.3.2a | 随 **D534** | P2 |
| 2.3.2c | **元素级 vs 就地定位二选一**（互斥做实） | MS 走 `elementLocator` / `elementObject` 两种枚举值表达同一件事（`LocateTypeEnum.java:15-16`），**是否互斥不可证** | `CommandParams.tsx:81-89` `Segmented`「元素库 / 就地定位」，切一侧清另一侧（`:85-87`）；`both_locators` 只作老数据防线（`:6-7` 注释原文）；`drag` 的第二定位器同规矩（`commands.ts:299-301`） | **TP 更明确**（互斥在 UI 层就不可达，MS 是否允许两个都给不可证） | 无 | — | — |
| 2.3.2d | 定位表达式合法性 | 不可证（校验在 Java 侧） | `ui_test/schemas.py:21` `_LOCATOR_PATTERN`，应用于 `:235`、`:251`；前端 `commands.ts:40-42` `locatorProblem` 同源函数 | TP 两侧都有形状校验 | 无 | — | — |

#### 2.3.3 命令参数表单覆盖率（本域最大的一块）

> **这一族的判法特殊**：MS 侧「每条命令的参数表单长什么样」确实不可证（前提 1），
> 但**「一条命令被插进来之后，用户能不能把它配到合法」是可证的** ——
> 它只取决于本仓自己的 `CommandParams.tsx` 有没有渲染出对应控件、
> 以及 `commands.ts` 的校验器会不会判它非法。所以下面五行的证据**全在本仓一侧**，
> 这是事实陈述，不是「MS 有我们没有」的猜测。

| # | 命令 | 它必须有但界面上没有的字段 | 本仓判据（文件:行） | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| 2.3.3a | `if` | `if_skip`（正整数，条件不成立时跳过其后几条） | **校验器要求它**：`commands.ts:340-345` 缺则报 `bad_if_skip`；执行核读它：`execution/ui_core.py:202`、`:609`。**表单里没有**：`CommandParams.tsx` 全文 `case "if"` / `if_skip` **零命中**；`newCommand` 只给 `null` 占位（`commands.ts:135`），而那句注释（`:127`「if_skip/loop_body 由 CommandParams 的数字框填」）**与实际代码不符** | 用户插一条 `if` → 界面上无处填 `if_skip` → 保存**必然**报 `bad_if_skip`，**界面上改不好**。`if` 的 input 也没有专属框（`if` 在 `INPUT_REQUIRED` 表内 `:60`，但 `CommandParams.tsx:109-161` 的 per-type 输入框不含 `if`，落到「无专属框」） | **命令参数补全（含 if 的条件框 + 跳过条数框）** | **D541** | P1 |
| 2.3.3b | `loop` | `loop_body`（正整数，其后几条构成循环体）+ 轮数上限提示 | 同上：`commands.ts:346-356` 报 `bad_loop_body` / `bad_loop_count`；`ui_core.py:202`、`:207` 读它。表单零命中。**界面上同样造不出合法 loop**，且 `MAX_LOOP_COUNT = 100` 这个上限在界面上无处体现 | 同 2.3.3a，性质一模一样 | 并入 **D541**（同一张表单、同一次改动） | 随 **D541** | P1 |
| 2.3.3c | `drag` | 第二个定位器 `target_element_id` / `target_locator`（拖到哪） | `commands.ts:296-310`：两者都不给就报 `missing_element_ref`；执行核读：`ui_core.py:776` `_resolve(step, elements, "target_element_id", "target_locator")`。表单零命中（`CommandParams.tsx` 的 `target_locator` **0 次**） | **drag 插进去就存不了** —— 只有主定位器（拖拽源）有控件，目标无处填 | 并入 **D541** | 随 **D541** | P1 |
| 2.3.3d | `upload` | 文件路径。注意它在 `INPUT_REQUIRED` 表内，也就是**必须有值** | `commands.ts:60-61`（upload 在表内）、`:367`（缺失原因原文：「上传哪个文件（执行机本地路径；远程 worker 模式下文件必须在 worker 机器上存在）」）；执行核 `ui_core.py:897`。表单**没有 upload 分支**（`CommandParams.tsx:109-161` 无 `upload`） | 有校验、有执行、有中文说明，**就是没有输入框** | 并入 **D541** | 随 **D541** | P1 |
| 2.3.3e | `switch_frame` / `switch_window` | `switch_frame` 的「进入哪个 iframe / 还是回主文档（`input="top"`）」；`switch_window` 的窗口序号（0 起或 `last`） | `commands.ts:312-317`（`switch_frame` 缺定位器报 `missing_element_ref`，且 `input="top"` 时**不该要**定位器 —— 但 `switch_frame` 不在 `LOCATOR_REQUIRED` `:53-57`，所以界面上**连主定位器都不渲染**，`:47` `hasLocatorType` 为 false）；`commands.ts:332-337` `bad_switch_window`。表单两个类型**都无分支** | 这是最坏的一种：`switch_frame` 想进 iframe 时，界面上**既不显示定位器框、又在校验时要求定位器** —— 死锁；`switch_window` 只能永远切最后窗口 | 并入 **D541**（且这一条要连带把 `switch_frame` 的定位器条件渲染补上） | 随 **D541** | P1 |
| 2.3.3f | `download` | `save_var`（下载到的文件名要存进变量才有意义） | 后端明确读它并写进变量：`ui_core.py:928-930`（`vars_[sv] = dl.suggested_filename`），且行摘要也按它显示：`ui_test/commands.py:288-302` 把 `download` 与 `get_text`/`get_attr` 并列读 `save_var`；**但前端把 `save_var` 输入框门在三个类型上**：`CommandParams.tsx:170` `(["get_text","get_attr","js"] as const).includes(t)` | **前端门窄于后端语义**：`download` 的产物在界面上填不出变量名，于是永远拿不到那个文件名。（`commands.ts:328` 的中文说明原文里其实已经把 `download` 算进来了：「get_text/get_attr/js/download 的结果要存进变量」—— 注释与门不一致） | 并入 **D541**（改 `:170` 的门为 `["get_text","get_attr","js","download"]`） | 随 **D541** | P1 |
| 2.3.3g | 已有专属输入框的命令（对照组） | — | `CommandParams.tsx:109-161` 逐条渲染：`open`(URL) / `input` `select` `assert_text` `assert_title` `wait_text`(文本，占位符各不相同) / `key`(按键名) / `sleep`(ms) / `scroll`(px) / `get_attr`(属性名) / `js`(多行 + 「按整段表达式运行」说明) / `screenshot`(明示无参数) | **这一组是齐的**，且每档都有针对性 placeholder；`screenshot` 那条「无参数」是**如实说明而不是留个空框** | 无 | — | — |
| 2.3.3h | 公共区：命令 id / 类型下拉 / 超时 / 存变量 / 失败继续 | — | `CommandParams.tsx:57`（id 只读，`:72-76` 说明「改 id 会让历史步骤明细指向错的行（R102）」）；`:58-71` 类型下拉（29 项、可搜索、切类型清不兼容字段 `:62-70`）；`:164-168` 单命令超时；`:170-175` `save_var`；`:177-183` **「失败继续」开关** | 已有等价物。**`optional` 这条正是 §2.2.11c 场景侧缺的那根把手** —— UI 域有、场景域没有，这条不一致就是 D525 的证据 | 无（缺口在场景侧，已计 D525） | — | — |
| 2.3.3i | 命令级启用/停用 | MS 侧不可证 | **本仓明确不做**，且写明了理由：`pages/uiCaseDetail.tsx:11-12` 原文「行『启用勾选』不做：执行核没有 per-command disable 语义（ui_core 不读这类字段），画一个勾了不生效的勾选框就是假控件」 | 不做，理由成立（缺的是执行核语义，不是把手） | 无 —— 要做得先给 `ui_core` 加 disable 语义，属新形状。见 §5 Q18 | — | — |

**§2.3.3 是本域判得最硬的一族**：D541 的六行（2.3.3a–f）全部只用本仓行号，
**六条命令里有五条插进去以后无法在界面上配成能保存的样子**（`if` / `loop` / `drag` / `upload` / `switch_frame`），
其中 `switch_frame` 是死锁（不渲染定位器框却校验定位器）。这不是「比 MS 少几个控件」，
是**词表开了、校验开了、执行核开了，表单没跟上**，和 §1 那批「后端已完，界面零把手」同一类，
只是这次缺的是表单层。`commands.ts:127` 那句「由 CommandParams 的数字框填」的注释是**过期承诺**，
D541 落地时应一并改掉。

#### 2.3.4 执行期配置（超时 / 重试 / 截图 / 失败处理）

| # | MS 的把手 | MS 判据（文件:行） | TestPilot 对照（文件:行） | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| 2.3.4a | **单步超时**（默认 15 秒等元素） | `impl/CommandConfig.java:20`、`:159`（`secondsWaitElement = 15000`） | `CommandParams.tsx:164-168`（`cmdp-timeout`，留空走默认）；后端 `config.py:76 ui_command_timeout_ms = 10_000`，消费点 `ui_core.py:1029-1031`、`ui_test/commands.py:408-411` | 已有等价物（TP 默认 10s，MS 15s；**这是配置值差异，不是能力缺口**，且 TP 让用户逐条覆盖） | 无 | — | — |
| 2.3.4b | **失败忽略**（单步） | `dto/request/ParameterConfig.java:19`（`ignoreFail`）、`:25`（`ignoreAssertFail` 见 `CommandConfig.java:25`） | `CommandParams.tsx:177-183` `cmdp-optional`（「失败不中断后续命令（默认失败即停）」）；执行核 `ui_core.py:465`、`:672`、`:709` 读 `optional` | 已有等价物 | 无 | — | — |
| 2.3.4c | **单步重试**（开关 + 次数） | `ParameterConfig.java:25`（`retryEnable`）、`:37`（`retryNumber`）；控制器 `hashtree/MsUiRetryLoopController.java:26-29` | **执行核没有重试语义**：`ui_core.py` 全文无 retry；`debug_services.py:651`、`:662` 还**显式关掉** Celery 重试（避免整案重跑）。界面上自然也没有 | 缺，且**缺在执行核**（不是少把手）—— 要动 `ui_core` 的命令循环 | UI 步骤级失败重试 → 与场景侧的步骤重试是同一件事的两面 → **§5 Q15 一并裁定**（与 §2.2.11d 同一条） | — | — |
| 2.3.4d | **截图策略三档**（何时截图 + 存哪里，含中文解释文案） | `CommandConfig.java:23`（`screenshotConfig`）、`:28`、`:35`、`:160-162`（三开关 + 路径）；三档中文解释明文在 `prebuilt/js/ui-5496.56086e9c.js` 偏移 8590 / 8644 / 8696（**中文值明文可见，但下拉/DOM 顺序不可证**，前提 1） | 手动 `screenshot` 命令（`ui_core.py:881-883`）+ **失败命令自动截图**（`ui_core.py:468-474`）；制品进报告（`ui-report-artifact`，§1 第 70 行） | 有「手动 + 失败自动」两态，**缺 MS 那种「总是截图 / 仅失败 / 从不」的策略选择与截图目录配置**。TP 的自动截图条件是写死在执行核里的 | 截图策略选择（总是 / 仅失败 / 从不）→ **§5 Q16 候补第 7 位** | **§5 Q16 候补第 7 位** | P2 |
| 2.3.4e | **批量步骤设置**（一次给多步配 等待时长 / 截图 / 错误处理 / 断言配置 四张页签） | `prebuilt/js/ui-5496.56086e9c.js` 偏移 4873 / 8799 / 8843 / 8884 明文四组 tab 键名（`wait_time_config` / `screenshot_config` / `error_handling` / `assertion_configuration`）；**弹窗形状不可证** | `shared/StepListEditor.tsx` 的批量能力只有**剪贴板**：`cmd-paste`（`:184-195`，页内剪贴板，刷新即失）。**没有多选后的批量设置** | 缺批量步骤设置。这与 §2.2.2b 的「场景画布多选后只有成组」是**同一个毛病在两个编辑器里**，但两侧代码完全独立（`scene/Canvas.tsx` vs `shared/StepListEditor.tsx`），**不并号**：并了就会出现「改了一边另一边照样缺」的假完 | UI 命令多选批量设置（超时 / 失败继续 两件起步）→ 因号段已满，进 **§5 Q16 候补第 5 位** | **§5 Q16 候补第 5 位** | P2 |
| 2.3.4f | 整案运行时限 | 不可证 | `config.py:79 ui_default_max_runtime_ms = 300_000`，消费 `debug_services.py:432`、`:449`；`ui_test/models.py:134-136` `performance_mode` | TP 有整案时限与性能模式开关 | 无 | — | — |

#### 2.3.5 列表编辑器把手（`shared/StepListEditor.tsx`，UI 用例与 ADB 共用）

| # | MS 的把手 | MS 判据 | TestPilot 对照（文件:行） | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| 2.3.5a | 添加命令（按族分类 + 说明） | 命令面板 8 族（`AtomicCommandTypeEnum.java:4-11`），**面板形状不可证** | `StepListEditor.tsx:174-179` `cmd-add`（可搜索，`optionFilterProp="searchText"`）；分类与说明由页面注入：`pages/uiCaseDetail.tsx:179`（`categories: COMMAND_CATEGORIES`）、`:180`（`descriptions: COMMAND_HINTS`） | 已有等价物（7 分类含一个诚实的空组，见 2.3.6b） | 无 | — | — |
| 2.3.5b | 按命令名筛选 | 不可证 | `StepListEditor.tsx:181-183` `cmd-search`（筛选态自动禁拖，`:167` `dragDisabled`，理由「过滤后行序不代表真实顺序」写在下拉里 `:317`） | 已有等价物（MS 侧有无搜索不可证，本仓这条比「有搜索」更进一步：把筛选态的拖拽风险也堵了） | 无 | — | — |
| 2.3.5c | 行内拖拽排序 / 行间插入 / 复制 / 删除 | 不可证 | 拖拽 `:165-167`、`:244-255`；行菜单插入 `:135-143`；复制 `:146-150`；删除 `:158-161`；展开 `:256`；行尾追加 `cmd-add-end` `:303-309` | 已有等价物（全套） | 无 | — | — |
| 2.3.5d | 页内剪贴板复制多条命令 | 不可证 | `:120-129`、`:184-195`（`cmd-paste`，明确 tooltip「刷新页面也会清空，它不是系统剪贴板」） | 已有等价物，且**如实说明它不是系统剪贴板** | 无 | — | — |
| 2.3.5e | 问题可见性 | 不可证 | `:202-227`（逐条 issue 展开）；校验码：`missing_input` / `missing_element_ref` / `bad_locator` / `both_locators` / `bad_timeout` / `bad_save_var` / `bad_switch_window` / `bad_if_skip` / `bad_loop_count` / `bad_loop_body` / `control_scope_overflow`（`commands.ts:290-374`；后端孪生 `ui_test/commands.py:387-469`） | **TP 严于 MS 的可能性极高但不作结论**（MS 侧有无同类校验不可证）；本地校验的**存在**本身是本仓事实 | 无 | — | — |
| 2.3.5f | 未保存标记 | 不可证 | `cmd-dirty`（`:196-199`，「有未保存修改 / 与库一致」两句直述） | 已有等价物 | 无 | — | — |

#### 2.3.6 自定义指令与「UI 列表导入」组

| # | MS 的把手 | MS 判据（文件:行） | TestPilot 对照（文件:行） | 现状 | 缺口 | D 号 | 优先级 |
|---|---|---|---|---|---|---|---|
| 2.3.6a | 自定义指令（用户自建复合命令）：独立模块树 + 独立类型 + 调试 + 引用保护 | `constants/UiScenarioType.java:5-6`（自定义指令是独立 scenario 类型）、`constants/RefTypeEnum.java:4-6`（引用类型）、模块树 `UiScenarioModuleController.java:47` `/ui/scenario/module/custom/list/{projectId}`；复用 `/ui/automation/*` 端点；规则「第一个步骤必须是打开网页」明文在 `prebuilt/js/ui-7098.8040838a.js` 偏移 13692 | **整域没有**：命令表是封闭词表（`commands.ts:32-38`，被 `commandsParity` 门钉死），没有「用户自建的复合命令」这个对象 | 缺整块 —— **已由 §1 的 D538 承载**（那条把要新表 / 新迁移 / 新模块服务 / 前端一棵树都算进去了；当前迁移链头实测 `backend/migrations/versions/` = **0105**，§1 那句「链头 `0101` 之后」需要更新，见 §5 Q19） | 随 **D538** | P1 | 与 §1 的 D538 是同一块能力的两个入口（列表页签 vs 命令面板），按 D517 口径只占一个号。 |
| 2.3.6b | 「UI 列表导入」族 | 8 族枚举里**没有**这一族（`AtomicCommandTypeEnum.java:4-11` 只有 8 项） | `commands.ts:77` 有第 7 个分类 `{ key: "list_import", label: "UI 列表导入", types: [] }` —— **空组**，注释 `:67-69` 原文「一期是空组…保留空条目是诚实的『分类存在、暂无命令』」 | **这是 TP 自己多出来的一个分类名**（对位的是业主对齐计划 line 133，不是 MS 的 8 族）。它现在是零命令的空组 | 要么补命令、要么摘掉这个分类名 —— 属本仓自己的口径问题，不属对齐面 → **§5 Q20 请裁定**（挂着空组是否算「假控件」） | — | — |

#### 2.3.7 结构口径（业主裁定 3，此处只落判据）

| # | 事项 | MS 判据 | TestPilot 对照 | 结论 |
|---|---|---|---|---|
| 2.3.7a | UI 脚本的**存储结构** | **UI 用例在 MS 侧就是 STEP-SCENARIO**：`base/domain/UiScenario.java:6-38`（含 `schedule:20` / `stepTotal:24` / `passRate:30`）、`hashtree/MsUiCommand.java:18-53`（pre/post/append 命令 + `hashTree` 递归） | 本仓是扁平命令数组（`UiCommand[]`，`commands.ts:16-28`）+ 分支长度字段（`if_skip` / `loop_body`） | **格式不同不是缺口**（业主裁定 3：UI 脚本用本仓自有格式）。本节判的是**能力**：2.3.1 逐族、2.3.2 定位器、2.3.4 执行期配置。**不许**把「TP 不是 hashTree 结构」写成缺口 |
| 2.3.7b | 前后置命令（per-command pre/post） | `MsUiCommand.java:18-53`（每条命令自带前置/后置/附加命令） | 无 per-command 前后置；前后置在**接口请求**层（§2.1.14）与**环境**层（`EnvPanel.tsx` 环境脚本） | 分层不同。**不判缺口**：UI 命令的前置后置在 TP 由「多插两条命令」表达，扁平数组本来就能做到 |
| 2.3.7c | UI 用例的定时任务 / 通过率 / 步骤数 | `UiScenario.java:20`（`schedule`）、`:30`（`passRate`）、`:24`（`stepTotal`） | 见 §1 第 67 行 D535（缺标签/步骤数/通过率/定时任务四轴，且 TP 的调度器 `schedule/service.py:87` 的 `subject_types` 没有 UI 用例这一档） | **已由 D535 承载，不重复计号** |

**§2.3 小结**（计数由脚本数表得出）：**39 行 / 7 族**（2.3.1 命令目录逐族 9、2 定位器 4、3 参数表单 9、
4 执行期配置 6、5 列表编辑器 6、6 自定义指令与空分类 2、7 结构口径 3），判缺口 **1 条新号（D541，P1，
含 2.3.3a–f 六个命令）**、**并进已有号 3 处**（2.3.2a/b 定位器 → D534；2.3.6a 自定义指令 → D538；
2.3.7c 列表四轴 → D535）、**候补 8 条 P2**（本节占了 Q16 那 10 位里的 8 位：第 1 位断言补全 + 10 比较符、第 2 位 if 的
else/elseIf 与 forEach、第 3 位元素状态命令与等待档位、第 4 位提取类补全、第 5 位命令多选批量设置、
第 7 位截图策略三档、第 9 位 setWindowSize、第 10 位弹窗预置回答文本；另两位在 §2.1/§2.2）、**刻意不判缺口并说明理由 5 处**（坐标级鼠标 2.3.1b → Q17、
cookie 两条 2.3.1g → §4 第 16 条、命令级停用 2.3.3i → Q18、结构口径 2.3.7a/b、空分类 2.3.6b → Q20）。
**本节的净结论与 §2.1/§2.2 相反，值得单独看一眼**：命令**词表**这一层 TP 只有 29 条 vs MS 的 110 条，
差距看着最大；但**判成缺口的只有 D541 一条**，因为 110 里有一大半是 Selenium IDE 遗产
（`*At` 坐标族 11 条、assert/verify 两套 35 条、弹窗 8 条的组合爆炸），而业主裁定 3 明确「对齐能力不对齐条目」。
**真正扎手的是另一件事**：`if` / `loop` / `drag` / `upload` / `switch_frame` 这五条命令
**已经进了词表、进了校验、进了执行核，却没进参数表单** —— 用户插入即报错、报错还改不好。
D541 是 B 域唯一一条「本仓自己把门开着」的缺陷型缺口，判据全部来自本仓行号，不依赖 MS 侧任何证据；
这也使它成为 §3「先做三条」里唯一不需要业主先回答任何问题的一条。

## 3. 缺口清单（按优先级）

## 3. 缺口清单（按优先级）

> 本节只做三件事：**排顺序、复核号段、指出先干哪三条**。逐条判据一律在 §1 的行里或 §2 的矩阵里，
> 这里不重抄 —— 重抄就会漂移。计数全部由脚本数表得出（`grep`/`split('|')`），与 §1、§2 小结逐条对得上。

### 3.0 为什么本台账没有 P0

P0 的定义是「挡死 `接口 → 用例 → 场景 → 执行 → 报告` 这条主链，或让已交付的东西在界面上是假的」。
本域**一条都不满足**：主链四段在 §1 全部判为「已有」（接口定义 / 用例 / 场景 / 执行 / 报告都有页面且能跑通），
而「界面上的假控件」这一类里最像 P0 的两个 —— 参数表单配不出合法命令（D541）与步骤级失败继续无处勾（D525）——
都**不阻断主链**：前者用户不插 `if`/`loop`/`drag`/`upload`/`switch_frame` 就完全无感，后者的默认行为
（失败即停）本来就是绝大多数用例想要的。
**所以本台账的最高级是 P1，共 20 条。** 如果非要凑一条 P0，就是把「对齐」当 KPI —— 那是造缺口，不是记账。

### 3.1 P1（20 条：§1 十五条 + §2 新号五条）

| D 号 | 缺口一句话 | 为什么是 P1 | 出处 |
|---|---|---|---|
| **D541** | UI 命令参数表单缺 `if_skip` / `loop_body` / `drag` 目标 / `upload` 路径 / `switch_frame` / `download` 存变量 | **缺陷型**：五条命令插入即报错、报错还改不好；判据全在本仓行号 | §2.3.3a–f |
| **D513** | 接口列表协议筛选器 | **后端已完，界面零把手**的最小样本：`protocol` 状态一路在，只差工具栏一枚下拉 | §1 B |
| **D510** | 首页四张卡零下钻 | 首页每个数字都得再去列表手筛一遍；MS 七个数字全是深链 | §1 A |
| **D514** | 缺独立快捷调试台 | 「先试通再建接口」是真实工作流，TP 现状必须先有接口或有用例才能发请求 | §1 E |
| **D516** | 接口**批量**复制 | 行内复制已完（见 3.4），只剩批量那一半；纯把手活 | §1 B |
| **D520** | 批量编辑字段集不含 状态 / 方法 / 负责人；**兼**场景编辑器内改不了名称/优先级/标签/模块 | 后端 `ScenarioUpdateIn:104-109` 已收四字段而保存体没带 = 后端已完界面零把手 | §1 B + §2.2.6f |
| **D521** | 导出只有 OpenAPI，导回来不成立 | 备份/迁移这条路只搬得动请求骨架（丢断言、丢提取器、丢用例） | §1 B |
| **D525** | 接口用例批量编辑缺四字段；**兼**场景步骤级「失败继续」无把手 | 执行核已经读 `optional`，UI 域同一语义已有勾选框，场景域没有 —— 不一致本身就是证据 | §1 D + §2.2.11c |
| **D526** | 用例缺行内复制把手、缺执行历史 | **复制的后端 `api_case_copy` 已落地（`bfb7022`），把手只在工作区未提交** → 见 3.4，这一条的剩余部分是执行历史 | §1 D |
| **D527** | 用例没有环境槽（环境挂在全局选择器上） | 跨层改动：同一接口下「A 跑生产 B 跑沙箱」物理做不到 | §1 D |
| **D530** | 元素库缺导入 + 下载模板 | 迁移一个既有 Selenium 项目的元素库做不到 | §1 F |
| **D535** | UI 用例列表缺 标签 / 状态 / 步骤数 / 通过率 / 定时任务 五列 | 定时任务要后端加 `subject_type`，不是把手活，越晚做越贵（§1 那行的缺口格写「四轴」、现状格列五列，差一个「状态」，见 §5 Q22） | §1 H |
| **D536** | UI 用例缺批量编辑 / 复制 / 执行 / 改环境 | 勾 N 条直接跑做不到，必须先建一个套件 | §1 H |
| **D537** | UI 用例缺导入导出界面向导 | 跨项目搬 UI 用例与备份做不到（格式用自有，裁定 3） | §1 H |
| **D538** | 「自定义指令」整域没有 | 同一个 8 步登录流在每个用例里复制一份，改一次选择器改 N 处 | §1 H + §2.3.6a |
| **D539** | 值断言只有「等于」一档 | 求值器少分派：不包含 / 大于 / 小于表达不出来 | §2.1.9 |
| **D540** | 提取器只有 JSONPath | 同上：缺 Regex 与 XPath 两条分派，场景与用例共用同一形状 | §2.1.12 + §2.2.7c |
| **D542** | 场景框选多选之后只有「成组」 | 批量删除/禁用/移入三件 `store` 里全是现成单点动作，只差一个循环 | §2.2.2b（2.2.15d 同批） |
| **D543** | 同层上移/下移无把手 | `graphOps.reorder` **已实现已有单测**、`grep` 零 `.tsx` 命中 —— 全台账最便宜的一条 P1，连后端都不碰 | §2.2.3d |
| **D517** | 接口依赖关系图（清单已有、图没有） | MS 是抽屉 + 导出图片，TP 只有清单；两个入口只占一个号 | §1 B/C |

### 3.2 P2（19 条：§1 十三条 + §2 新号六条）

§1 的十三条：

| D 号 | 缺口一句话 | 出处 |
|---|---|---|
| D511 | 首页按协议分档的覆盖率与下钻（依赖 D513 先落地） | §1 A |
| D512 | 首页「启用中的定时任务」表（含就地开关） | §1 A |
| **D518** | 接口行内**执行**把手（本轮由 P1 降下来，理由见 3.4） | §1 B |
| D519 | 高级搜索「负责人」没有候选来源 | §1 B |
| D522 | 文档抽屉缺 排序 / 方法筛选 / 名称搜索 | §1 B |
| D523 | 接口基础信息缺自定义字段（MS 惯例是五处同现，别单点补） | §1 C |
| D524 | 接口描述富文本化（贴图） | §1 C |
| D528 | 用例「保存并继续新建」 | §1 D |
| D529 | 调试结果 → 更新接口 / 另存为接口 | §1 E |
| D531 | 元素复制（界面把手） | §1 F |
| D532 | 元素批量编辑（定位方式 / 模块） | §1 F |
| D533 | 元素列表补 描述 / 创建人 / 创建时间 | §1 F |
| D534 | 定位器词表扩相对定位（§2.3.2a/b 是同一条轴，同批） | §1 G |

§2 新占的六条：

| D 号 | 缺口一句话 | 出处 |
|---|---|---|
| D544 | 请求体文件上传（binary 档 + form-data 的文件段；证书别名同批） | §2.1.4（2.1.20 随它） |
| D545 | JSON Schema 可视化编辑 + 从正文快速提取结构（结构断言随之） | §2.1.5（2.1.10 随它） |
| D546 | 四张键值表的「显示列配置」齿轮 | §2.1.3 |
| D547 | 画布边中点插入 + 同级精确落位（两个入口一个号） | §2.2.1e（2.2.3b 随它） |
| D548 | 场景变量表里的 CSV 档（选数据集 → 绑列到变量名） | §2.2.6b |
| D549 | 场景级公共请求头（三层里缺最细那一层） | §2.2.6c |

**为什么这六条是 P2 而不是 P1**：六条全都**不改变「能不能干活」，只改变干活的次数**——
文件上传与 schema 编辑都有绕行路（先用文本编辑器写 JSON、binary 走环境级脚本），
显示列与画布插入点都是省点击，CSV 档绕一圈数据集页就做得了，公共请求头绕环境级。
对照 P1 那 20 条：里面 D516 / D527 / D530 / D535 / D536 / D537 / D538 / D541 是**做不到**
（批量复制、用例级环境、元素库迁移、UI 定时、勾 N 条直接跑、跨项目搬用例、复合命令复用、
配出一条能存的 `if`），这六条没有一条到这个量级。

### 3.3 号段复核（这一节是给人抄的，抄错就是重号）

- **D510–D549 共 40 号，已占 39 号**：§1 占 **D510–D538** 里的 **28 个**，§2 新占 **D539–D549 共 11 个**。
- **D515 是空号**：它只在 §1 第 39 行的「见 D514 / D515 / D521」里被指认过，**从来没有自己的行**。
  那格指的是「定时同步把手」，而同一格备注又写着「TP 有一等页 `/api-sync-sources`，不缺能力缺跳转把手」——
  也就是它自己就没成立。**处理方式见 §5 Q21：留给业主裁定「作废」还是「补一行」**；我不擅自给 §1 补行，
  也不擅自把它算进计数（所以本台账是 39 号，不是 40 号）。
- **不跳号**（除上面这个待裁的空号）、**不重号**：`grep -o 'D5[0-4][0-9]'` 全文只会出现 D510–D549；
  D550 / D551 / D558 / D581 / D583 / D589 只在 §1 备注列里作为**别的域的同号条目被指认**，不是本域在用。
- **跨台账撞号**：本域 D525（接口用例批量编辑）与跟踪域 D525（跟踪域批量编辑）是**两个不同缺口共用一个号**，
  因为两份台账各自从自己号段起编。这不是我能修的（要改就得动别人的台账），已在 §5 Q14 提请裁定。

### 3.4 已兑现、别再做一遍（本轮内改动，防止下一个 agent 重做）

- **接口定义行内复制**：后端 `api_definition_copy`（D670，`c748254`）+ 前端行内把手（`67ca8e9`）+
  弹窗三态落位（`2fd9b9e`）**都已在 HEAD**（`git show HEAD:web/src/pages/api.tsx` 里 `api-copy` 命中 4 处）。
  §1 第 40、41 两行已就地改正：D518 原判「缺行内复制」这一半已兑现，号**留给仍成立的行内执行那一半**，
  **定级由 P1 降 P2**（原 P1 的理由是「后端做完界面零把手」的纯浪费，那半句随复制落地一起消失）。
  ⇒ §3.1/§3.2 的计数已含这次降级：P1 从 16 条 §1 项降为 15 条，P2 从 12 条升为 13 条。
- **接口用例行内复制（D671）**：后端 `api_case_copy`（`bfb7022`）已在 HEAD；前端 `case-copy` 把手
  **在工作区、尚未提交**（`git show HEAD:web/src/api/CaseList.tsx` 命中 0 处，工作区命中 4 处）。
  ⇒ D526 的「复制」那一半**代码已写但还没进库**，下一个接手的人先 `git status` 再动手；
  D526 剩下的实体缺口是**执行历史**把手。
- 于是 D516（接口**批量**复制）现在有了便宜的抄法：`api.tsx:1134 submitCopy` 是现成调用点，
  往 `api-batch-menu` 的 items 里多 push 一项并循环即可 —— **形态是往行首竖排 ⋮ 菜单加一项，
  不是加一条批量条**（`product.contract.test.ts:196-202` 钉着列表页不许再出现 BulkBar，
  `AGENTS.md:80` 那句相反的话已过期，见 §5 Q7）。

### 3.5 先做这三条

| 顺序 | 号 | 为什么是它 | 判据（做完长什么样） |
|---|---|---|---|
| ① | **D541** | 全台账唯一一条**用户正在被咬**的缺口：词表开了、校验开了、执行核开了，表单没跟上。而且**不需要业主先回答任何问题**（Q11/Q12/Q13/Q15 那几条都得等裁定，它不用） | 插一条 `if` → 填 `if_skip` → 保存**通过**；`loop` / `drag` / `upload` / `switch_frame` / `download` 五者同理；`switch_frame` 要**同时**补定位器的条件渲染（否则修完还是死锁）；顺手改掉 `commands.ts:127` 那句过期注释。跑 `npx vitest run src/ui/` 与 `npx tsc -b` 全绿 |
| ② | **D543 + D542**（同一片把手区，合成一批） | **纯前端、零后端形状改动**：`graphOps.reorder` 已实现且有单测（`graphOps.test.ts:199-201`），`store.removeKey/toggleDisableKey/moveInto` 三件现成 —— 两条 P1 只动 `web/src/scene/`，是本域**每投入一小时产出 P1 数最高**的一批 | 选中一个节点点「上移」，它在同层挪一格且保存后序不变地入库；Shift 框选三步 → 右键里出现「删除 / 禁用 / 移入容器」且各自动作正确。**这两条不需要新测试 schema，但需要 `scene` 的既有测试跑绿** |
| ③ | **D513** | §1 里最便宜的 P1：`protocol` 状态从 `:358` 一路打到 `?protocol=`，后端 `GET /api-protocols` 连 `enabled` 位都给好了 —— **只差工具栏一枚下拉**，且它是 D511（首页按协议下钻）的前置 | 接口列表工具栏出现协议下拉，选 TCP 后列表只剩 TCP 且 URL 带 `?protocol=tcp`，刷新后仍在；`navRoute`/`navTargets` 两道门不红（本页不新增路由，理论上碰不到） |

**剩下 16 条 P1 的排序依据**（不是一张新表，是给个可比口径）：先做「后端已完，界面零把手」的
（D513 型：D520、D525 —— 后端零改动），再做「后端有字段/接口、界面缺把手」的
（D510、D516、D526、D531→P2 例外、D536、D537），最后动**要新形状**的
（D521 导出包、D527 用例环境槽、D535 调度 subject_type、D538 自定义指令整块新能力、D539/D540 求值器分派）。
「后端已完，界面零把手」在本台账共 **5 处**：D513、D520、D525（场景步骤侧）、D543、以及 D526 里已写未提交的
用例复制 —— 这五条的性价比排序不看重要性看**改动侧**：只动前端的一律先做。

   **【2026-12-18 复验：五处已全部落地】** 现扫前端源码（不是查 git log）：D513 协议筛选器、
   D520 批量编辑、D526 用例复制的控件与 testid 在 `web/src` 下都扫得到。这一行的「共 5 处」是
   写下当时的读数，不是现状 —— 与 `2026-12-15-ms-parity-gap-ledger.md:77` 那行同一类过期。订正
   手法也同一条：**按 testid / 端点字符串现扫一遍**，别拿台账当真值。

## 4. 不做清单（裁定留档，不占 D 号）

> 编号是**引用锚点**：§2 的格子里写着「见 §4 第 14 条」这类指向，**加条目只许往末尾追加，不许插队、不许合并重排**。
> 「不做」分三种性质，每条都标出来，因为它们的可翻案性不同：
> **[裁定]** = 业主已裁定（要翻得业主重新开口）；**[上游]** = MS 那侧本身是收费件或半成品（对齐它没有意义）；
> **[取舍]** = 本仓主动选的路（可辩论，但要给出比现状更好的理由，不是「MS 有」）。

1. **[裁定]** LDAP 登录 —— MS 侧证据确凿：`framework/sdk-parent/.../constants/UserSource.java:4`
   （`LOCAL, LDAP, CAS, OIDC, OAuth2`）+ `framework/gateway/.../service/LdapService.java`、`LdapController.java`。
   仍不做：属第三方身份系统对接（业主裁定 1）。**注意这条有源码**，别被「MS 只有 xpack 才有」说服而放宽，
   也别因为「gateway 里有实现」就以为它是社区免费功能 —— 无论哪种，裁定 1 都盖住它。
2. **[裁定]** CAS / OAuth2 / OIDC 单点登录 —— 同上（`UserSource.java:4` 同枚举），同理由。
3. **[裁定]** Jira / 禅道 / Tapd / AzureDevops 缺陷同步 —— MS 侧明文
   `IssuesManagePlatform.java:3-5`（`Tapd, Jira, Local, Zentao, AzureDevops`），另有 `xpack-interface/.../IssuesPlatform.java`。
   本仓缺陷模块（`app/modules/defect`）是自有闭环，`grep -rniE "jira|zentao|tapd"` 后端零命中 —— 这是设计不是漏。
4. **[裁定]** GitLab / SVN 用例与接口同步（MS 的「代码库同步」类插件）。
5. **[裁定]** Jenkins 触发 / 被触发 —— 顺带说明：`metersphere/Jenkinsfile` 是它自己 CI，不是产品功能，别引它当判据。
6. **[裁定]** 测试计划/执行的邮件与 IM **机器人推送以外的第三方审批流**。
   ⚠️ **这条不要读成「TP 不做钉钉/企微/飞书」** —— 恰恰相反，这三家 TP 已经做完：
   `web/src/pages/notifyChannels.tsx:77-79`（钉钉 / 企业微信 / 飞书三档）+
   `backend/app/modules/notify/senders.py:158-180`（三家 webhook 的 JSON 信封差异，表驱动）+ EMAIL + 通用 WEBHOOK，
   与 MS 的 `notice/sender/impl/{DingNoticeSender,LarkNoticeSender,WeComNoticeSender,MailNoticeSender,WebhookNoticeSender}.java`
   是**能力对齐**的。不做的是「接第三方审批 / 工单流转」，不是「发消息给这三家」。
   把这条写成「通知不做」会让下一个 agent 以为可以自己接一遍，实则重复。
7. **[裁定]** 定时拉取 Postman / HAR 作为**同步源** —— 导入是一次性的（见第 8 条），
   「定时同步」本仓只做 Swagger：`web/src/pages/apiSyncSources.tsx:42-46` 的源类型词表
   值域 = `SyncSourceIn` validator（`openapi3|swagger2`），旁边注释写明是后端 validator 决定的。
   理由：只有 Swagger/OpenAPI 存在「服务端有一份可轮询的真相」这个前提；Postman 集合与 HAR 快照没有可重复拉的对面。
8. **[裁定]** 「第三方导入格式」本身**不是**不做项，此处明确划清：Swagger2 / OpenAPI3 / Postman / HAR /
   JMeter / MeterSphere 包六源**已做**（`web/src/api/ImportWizard.tsx:15` 的 `ImportSource` 联合类型），
   比 MS 的 `ApiImportPlatform.java:3-5`（`Metersphere, Postman, Swagger2, Plugin, Jmeter, Har`）
   还多一档 OpenAPI3、少一档 Plugin（Plugin = 第 13 条）。**别把「第三方一律不做」误读成「导入格式不做」**，
   裁定 1 指的是外部系统与外部服务，不是文件格式。
9. **[裁定]** 插件市场 / 插件包上传（jar）—— 总纲 §2 已判 **D680 不做**，本仓的显式裁定在
   `backend/app/modules/platform_ops/models.py:66`（`Plugin` 类注释：「登记 ≠ 装载；没有 import 入口」）。
   这里**不复活 D680**，也不再给它配界面把手。
10. **[上游]** 所有 `v-xpack` 门后的功能，一律不做、不判缺口、不占号。实测分布：
    `grep -rl "v-xpack" --include=*.vue` 命中 **73 个文件**，其中 **api-test 19 个**、test-track 27、
    project-management 20、performance-test 2、其余各 1–2（**ui-test 0 个** —— UI 模块不在 xpack 门后，
    所以 §2.3 不许拿「可能是 xpack」当免判理由）。本域点名的三件：
    - 版本历史 / 对比 / 回到某版本（`EditCompleteHTTPApi.vue:37-38` 的 `mx-version-history` 带 `v-xpack`）→ §2.2.13b，**待 Q13 裁定**；
    - 批量分享接口文档、导出 HTML 文档（§1 第 48 行）；
    - 用例批量同步（`xpack-interface/.../ApiCaseBatchSyncService.java`，接口存在但实现在企业版）。
11. **[上游]** 「复制版本数据」（接口列表批量条上那一项，§1 第 40 行）—— 同 xpack。
12. **[上游]** `ApiAuthConfig.vue` 的第二页签「加密」：`encryptOptions` 在 `:102` 明文只有
    `[{ id: false, name: this.$t('commons.encrypted') }]` 一个选项 —— **上游半成品/死下拉**。
    对齐它等于把「一个只有『加密』一个选项的下拉」搬进本仓，判 §2.1.16 时已明确**不回退**。
13. **[上游]** `ApiExtractCommon.vue` 的 8 个提取来源里，`Body as a Document` 与 `Body unescaped` 两路
    依附 JMeter 的 XML 解析器与转义行为（本仓执行核没有这两个概念），见第 16 条的同一裁定口径。
14. **[取舍]** **脚本只写 Python，不做 JSR223 的多语言下拉**（groovy / javascript）。
    TP 沙箱就是 CPython（`web/src/api/req.ts:96-101` 原文「`language` 同理是后端缺省，前端不替它写键」）。
    给一个选了不生效的语言下拉就是假控件。**不许为了「对齐 MS 能选三种」而加语言档**。§2.1.14 指向此处。
15. **[取舍]** **不导 jmx、不演 JMeter 语义**。MS 场景可导 `jmxObj`（`ApiScenarioList.vue:1469`），
    本仓只导自有 JSON（`web/src/pages/scenes.tsx:742-762`）。连带不做的：JMeter 元素族
    （HTTP Request 原生元件、BeanShell、集合点 Synth Request、CSV Data Set 的 JMeter 语义）。
    理由：`app/modules/execution` 是本仓最底层模块，执行语义由自己定义才守得住（`CLAUDE.md` 模块边界）。
    §2.2.16a 指向此处。
16. **[裁定]** 提取来源里的 **cookie / url** 两路不做 —— 已裁定：`app/modules/scenario/handlers.py:1271-1272`
    原文「那是语义分叉不是补分支（审计 B11 裁定）」。UI 侧 `storeCookie` / `getCookie` 两条命令同源不做（§2.3.1g）。
    **连带**：MS 8 路提取来源中的 `Body unescaped` / `Body as a Document` 亦不做（同第 13 条）。
    §2.1.13 与 §2.3.1g 指向此处。**这是本台账里唯一一条连判据注释都已写进后端的裁定**，翻案成本最低，
    所以真要翻请先改那条注释而不是绕过它。
17. **[取舍]** **不做「引用副本 / 冻结语义」**：场景引用步骤恒为实时指向源用例
    （`web/src/scene/stepTypes.ts:26` `REF_REQUIRED_KINDS`），不做 MS 的 `save('Copy')` 落法
    （`ApiRelevance.vue:147-155`）与「是否同步源」三勾选（`StepExtendBtns.vue:45-62`）。
    理由：复制进场景就断掉「用例改了场景跟着改」这条链，而这条链是本仓依赖关系页
    （`detail-tab-refs` / `ReferencesDrawer`）能成立的前提。§2.2.1c、§2.2.6e 指向此处。
18. **[裁定]** **性能模块只对齐报告面**，接口/场景侧不做「转压测的 JMeter 化」与并发压测编排；
    并发执行 / 资源池 / 报告类型这一族的口径见 E 台账
    （[`2026-12-15-gap-E-perf-report.md`](2026-12-15-gap-E-perf-report.md)，其对 D674 企业报表的同一裁定在
    `2026-12-15-ms-parity-gap-ledger.md:61`）。**本台账一行都不占**。§2.2.11a 指向此处。
19. **[取舍]** **场景画布导出为图片不做** —— MS 是竖排树，本来就没有对位物（§2.2.15e 判的是「两侧都没有」），
    属自有增强而非对齐面。要做得先解决「自动布局出来的坐标不参与执行语义」（`stepTypes.ts:42-46`）
    之后导出的图有没有业务含义这个问题。
20. **[取舍]** **UI 命令不做「按条目对齐」**：MS 110 条里的 `*At` 坐标族 11 条、assert/verify 双套 35 条、
    弹窗 8 条的组合爆炸，一律按**能力**折算（业主裁定 3）。§2.3.1b/1e/1f 已按此判，指向此处。
21. **[取舍]** **接口描述/用例备注不做富文本以外的富交互**（如 @提及、内嵌接口卡片）。
    自定义字段（D523）与富文本（D524）是两件事，别在同一条里顺手扩。
22. **[取舍]** **Grid / Selenium Standalone / 浏览器集群连通性校验不做**（`verify/seleniumServer/sys|user`，
    §1 第 70 行已明列不判）—— 属服务集成（第三方），且本仓 UI 执行走本地/自有 worker，没有对端可校验。
23. **[取舍]** **命令级启用/停用不做** —— `web/src/pages/uiCaseDetail.tsx:11-12` 原文：「行『启用勾选』不做：
    执行核没有 per-command disable 语义（ui_core 不读这类字段），画一个勾了不生效的勾选框就是假控件」。
    要做得先给执行核加语义（属新形状），见 §5 Q18。§2.3.3i 指向此处。

**本节与「已有等价物」的区别**（防误读）：§1/§2 里标「无」的行是**本仓已经有了**；本节的条目是
**确认过 MS 有、但决定不做**。两个清单都不许被读成「TP 落后」——第 6、8 两条就是反例：
那两件事 TP 不但做了，还比 MS 多一档。

## 5. 疑点与不可证清单

> 两类东西放在一起，但**性质相反**，用「要不要业主回答」区分：
> **A 类（Q1–Q4、Q7、Q10–Q15、Q17–Q23）= 请裁定 / 请核对**，业主答完就能变成结论或 §4 条目；
> **B 类（Q9 + 本节末「主动判为不可证」）= 已经判了不可证，不再等**，写在这里是为了让下一个 agent
> 不去重新追一条追不到的证据。**B 类不许被当成待办。**
>
> **Q 号为什么不连续**：编号是**接续 §1 已有的引用**排的 —— §1 已写死 Q1/Q2/Q3/Q4/Q7 五个引用点，
> 而我不能改 §1，所以 **Q5 / Q6 / Q8 是空号，不是被删掉的条目**（跳过去比重新编号安全：
> 一旦重排，§1 那五处引用会指向错的条目）。全节实有 **20 条**（Q1–Q4、Q7、Q9–Q23），
> 「被引用的 Q 号」与「已定义的 Q 号」脚本对过账，**双向零缺口**。

### A. 请裁定 / 请核对

**Q1 · 导入模式「增量合并 / 全量覆盖」是否要补？**（§1 第 46 行；影响 D521）
TP 现状：`web/src/api/ImportWizard.tsx:121`（冲突条目的策略：索引→是否跳过）、`:172`
（`strategy: it.exists && skipMap[i] ? "skip" : "overwrite"`）——**逐条**二选一已有；
`:3` 原文「D26：一期只有 跳过/覆盖 两策略，『新版本』按钮不出现（与版本历史二期打架）」。
MS 侧本轮已核到行：`ApiImport.vue:42-46` 是一枚 `import_mode` 下拉，候选 `modeOptions` 在 `:231-240`
（`fullCoverage` = 覆盖 / `incrementalMerge` = 不覆盖，**缺省 `incrementalMerge`** `:287`），
选「覆盖」时多一个 `coverModule` 勾选（`:46-52`）。**这段不在 `v-xpack` 门后**（该文件确有 3 处 `v-xpack`，
都不在这个块上）⇒ **「MS 有整包覆盖模式」可证，不是猜测。**
⇒ 待裁：要不要「全量覆盖（把本次没带的旧接口下架）」这一档？**我没有判它缺口**，因为「做不到下架」
是运维语义而不是导入语义，且做错了会批量误删 —— 属危险动作，必须业主开口。
若要补，形状上建议保持 TP 的**预览 + 逐条策略**（已有）之上再加一个「本次未出现的旧接口 → 标记下架（不删）」，
不要做成 MS 那种一键覆盖：**这条的判据强度足够，只差一句授权。**

**Q2 · 文档抽屉的搜索要不要后端配合？**（§1 第 48 行 D522）
已核到根：`backend/app/modules/api_test/schemas.py:448-461` 的 `ApiDefDocPageIn` **只收**
`project_id / module_ids / definition_ids / current / size`。
**关键**：`:449-455` 的类注释是一段**已存在的裁定**，原文「与 ApiDefListIn 的区别：只保留文档浏览需要的两路过滤
（模块子树 + 指定接口 id 集），丢掉 keyword/tag/版本/关注/高级搜索 —— 文档视图是『阅读』视角，不是『检索运营』视角，
把整套运营筛选塞进来会造出一个和列表页共享同一套真相源却各自演化的第二套 UI」。
⇒ **所以 D522（P2）与这条注释是有张力的**，不是「后端漏了」。两个选项请业主挑一个：
①维持裁定，D522 降为「只做**前端本地**按名称过滤当前页 + 方法筛选」，明确写清它不是全库搜索；
②翻案，加 `keyword`/`method` 入参 —— 但要正面回应「第二套 UI 各自演化」这个理由。
我倾向 ①，理由是 231 条文档的场景里用户真正要的是「翻到我要看的那一个」，本地过滤 + 分页跳转就够。

**Q3 · 独立用例页（`/api-cases`）筛选项比内嵌态薄，要不要补齐？**（§1 第 58 行）
现状：独立页有 `apicase-search` + `apicase-priority`；`CaseList` 内嵌态没有独立搜索条（靠列表工具栏）。
薄的那截**没另计号**（同域已有「筛选项」类缺口 D519，重复计号会让台账虚高）。⇒ 待裁：补 / 保持现状。

**Q4 · 「生成测试数据」是不是批次 0 漏网？**（§1 第 61 行）
已核实**后端确实零对应**：`grep -rniE "\bgenerator\b" backend/app/modules/api_test/*.py` **命中 0 处**。
MS 有这枚按钮（快捷调试区）。⇒ 待裁：这是**没规划**还是**规划了没做**？若是前者应进 §4；若是后者
它该有自己的 D 号 —— 但 B 域 40 号已满，我给不出号，所以只能问。

**Q7 · `AGENTS.md` 与契约测试打架，以哪份为准？**（§1 第 40 行）
`AGENTS.md:80` 写「批量条统一 `ui/BulkBar.tsx`」；`web/src/product.contract.test.ts:196-202` 钉的是
**列表页禁止出现 BulkBar**（批量动作收进行首竖排 ⋮，见 `web/src/ui/batchMenu.tsx`）。
⇒ 我按**契约测试**执行（本仓 CLAUDE.md 明写「冲突时以契约测试为准」的同一条精神），全文所有批量类缺口
（D516、D536、D542）都按「往 ⋮ 菜单加项」写。
**这条不在我能改的范围**：`AGENTS.md` 不是我的文件，且业主说过别改别的文件。
⇒ **请 leader 改 `AGENTS.md:80`**，或明确告知我理解反了。留着不改的代价很实在：下一个 agent 读到
AGENTS.md 会写出一条必然被契约绊红的 BulkBar。

**Q9 · MS 场景编辑器「没有」的那批交互，是我的检索局限还是真没有？**（§2.2 多处引用）
我查过没查到（**零命中即记录，不作为结论**）：右键菜单、Delete 键删除、撤销/重做、Ctrl+C/V、
画布缩放/小地图/自动布局、Shift 框选、`beforeunload` 未保存拦截、步骤级回收站。
MS 是 `el-tree`，其中一部分（缩放/小地图/自动布局）**结构上不可能有**，但「没有撤销」这类是我**没找到**
而不是证明了没有。⇒ 影响：§2.2 里 5 行写了「MS 无」的现状，如果 MS 其实有，那些「TP 强于 MS」的判定
仍成立（TP 有是真的），**不会翻转成缺口**，所以这条不阻塞任何 D 号。留给有实站浏览器的人顺手看一眼。

**Q10 · `SettingsModal` 与 `PropsPanel` 是同一状态的两个入口，要不要收？**（§2.2.6g）
`SettingsModal.tsx:35` 失败继续 / `:45` 超时 与 `PropsPanel.tsx:570-579` / `:581-595` **改的是同一份状态**。
**这是本仓自己的重复问题，不属对 MS 的缺口。**⇒ 请裁定：收成锚点跳转（点设置项滚到属性面板对应节），
还是两处都留（多入口本身有价值）？

**Q11 · 随机定时器 / 同步定时器算不算要对齐的「能力」？**（§2.2.8b）
MS 有随机等待与同步等待（`menu/Setting.js:276-289` 同组），它们本质是 JMeter 元素。
按裁定 3「对齐能力不对齐结构」，「随机延时」听起来像能力、也像 JMeter 遗产。⇒ 请裁定。
（我倾向**不做**同步定时器 —— 「等条件满足」在 TP 已由「循环 + `break` + 断言」组合表达，加一条命令
反而多一套等待语义要维护。）

**Q12 · 并发执行 / group.parallel 二期，现在推不推？**（§2.2.9b、§2.2.11a）
前后端**一致把话说死**，没有假控件：`app/modules/scenario/graph.py:613-615` → `not_supported_yet`
「group 并发执行（.parallel）为二期能力（§7.4）」；前端同步显示（`PropsPanel.tsx:909`）；
场景层没有 `parallel` 字段（`app/modules/scenario/schemas.py` 里 `grep` 串行/并行/concurren 只命中列表筛选注释）。
⇒ 请裁定：二期开 = 动执行核（最底层模块）；不做 = 建议连同 MS 的「运行模式：串行/并发」整块进 §4。

**Q13 · 「对齐 MS」含不含收费版？**（§2.2.13b）
MS 版本历史带 `v-xpack`（`EditCompleteHTTPApi.vue:37-38`）= 商业版功能，TP 的修订列表只读。
**注意这与 §4 第 10 条有微冲突**：§4 说所有 `v-xpack` 不做，但本条 TP 已有一半（修订列表 + 逐字段中文化）。
⇒ 请裁定：①按 §4 第 10 条把「从修订恢复」也划进不做；②或明确 xpack 类**逐个判**，那我把这条改成一条正式 P2。
（这条最值得业主花十秒定调，因为「xpack 一律不做」在别处可能被放宽成「这个 xpack 我们已经做了一半」。）

**Q14 · 跨台账同号：本域 D525 与跟踪域 D525 不是一个东西。**（§2.2.11c）
本域 D525 = 接口用例批量编辑（§1 第 54 行）；跟踪域台账里 D525 = 跟踪域批量编辑。两份台账各自从自己号段起编所致。
⇒ 后果是**引用时必须带域名**，机器（脚本、commit 里的 `D525`）会歧义。我无权改别人的台账（业主明令），
⇒ 请 leader 处理：要么在本域把它挪到 D541 之外某个空位（但 B 域已满 → 实际不可行），
要么在主台账加一条「D525 需带域前缀」的说明。**我倾向后者。**

**Q15 · 步骤级失败重试（接口场景 + UI 用例同一件事的两面），做不做？**（§2.2.11d、§2.3.4c）
证据齐：MS 侧字段明文（`ParameterConfig.java:25 retryEnable`、`:37 retryNumber`，控制器
`MsUiRetryLoopController.java:26-29`）；**TP 侧缺在执行核不在界面** —— `ui_core.py` 全文无 retry，
且 `debug_services.py:651`、`:662` **显式关掉 Celery 重试**（避免整案重跑，这个注释本身就是理由）。
场景侧同理要动 `handlers.py` 的循环。⇒ 请裁定：**做 = 新形状**；**不做 = 建议进 §4 并写「执行核有意不重试」**。
（我不擅自选，因为「重试」与已有的 `connect_retries`（只补连不上，封顶 5 次）语义极易被混淆，
混淆的代价是压测场景里出现看不见的重复写。）

**Q16 · 判得出缺口但 B 域号段已满，扩号还是排队？** —— 这是本台账最需要业主回答的一条。
**先自证不是偷懒**：11 个可用号（D539–D549）已全部发出且按 P1 优先发出，§3.3 可逐号复核；
**不越界取跟踪域 D550–D589**（`docs/2026-12-15-gap-C-track.md` 自陈「D550–D589 共 40 号，全部用完」，
所以越界必然撞号）。下面的候补位**已逐行写进 §2 的对应格子**，不是一份新清单，而是那 10 行的汇总，
排序依据 = 「用户是否正在被咬 > 是否只动前端 > 是否被别的号依赖」：

| 位 | 缺口 | P | 出处 | 动哪一侧 |
|---|---|---|---|---|
| 1 | UI 断言补全（反向 + 状态类）+ 10 档比较符（`ValidateTypeConstants.java:29-38`） | P2 | §2.3.1e | 后端 + 表单 + 执行核 |
| 2 | UI `if` 的 else / elseIf 分支 + `forEach` | P2 | §2.3.1h | 执行核 + 表单 |
| 3 | UI 元素状态命令（check/uncheck/addSelection/removeSelection/submit）+ 等待档位（存在/可见/可交互） | P2 | §2.3.1d | 执行核 + 词表（要过 `commandsParity` 门） |
| 4 | UI 提取类补全（CSS 属性 / 匹配元素个数 / 窗口句柄；cookie 两条不做） | P2 | §2.3.1g | 执行核 |
| 5 | UI 命令**多选批量设置**（超时 / 失败继续两件起步） | P2 | §2.3.4e | 前端（`shared/StepListEditor.tsx`，**不与 D542 并号**：代码完全独立，并了会「改一边忘一边」假完） |
| 6 | 场景调试快捷键（Ctrl+R 或并入现有键位表） | P2 | §2.2.5b | 前端（`SceneEditor.tsx:159-177`） |
| 7 | UI 截图策略三档（总是 / 仅失败 / 从不）+ 截图目录 | P2 | §2.3.4d | 执行核（现条件写死在 `ui_core.py:468-474`） |
| 8 | 请求级 Auth 补 Digest 档 | P2 | §2.1.16 | 后端 `schemas.py:191` 的 Literal + 编辑器候选；**执行侧零改动**（`request_auth.py:16` 四类全支持、`:69-72` 真接 `httpx.DigestAuth`） |
| 9 | UI `setWindowSize`（设窗口尺寸） | P2 | §2.3.1a | 执行核一条分派 |
| 10 | UI 弹窗预置回答文本（`answerOnNextPrompt` 的 `answer`） | P2 | §2.3.1f | 表单 + 执行核 |

⇒ 请裁定（三选一）：**A.** 给 B 域扩到 D550 以上并指定不与跟踪域冲突的段；**B.** 维持 40 号上限，
这 10 条等已占号做完释放；**C.** 指定其中几条提为 P1 抢占（那我要重新发号，会把现在某些 P2 新号退回候补）。
**我选 B 作为默认**，因为它不需要任何人重新排号，代价只是这 10 条排在后面。

**Q17 · 坐标级鼠标动作不做，确认这是选择而不是遗漏。**（§2.3.1b）
MS 鼠标族 17 条里 11 条是 `*At`（带坐标偏移）。TP 只做元素级 6 条主干。
理由：坐标级动作与分辨率/缩放相关、跨机器不可复现 —— **本仓选元素级是有意的**，但台账不许把「选择」写成
「MS 没有这个能力」，所以单独记一条让业主知道代价（个别 canvas/game 类页面确实只能靠坐标点）。

**Q18 · 命令级停用：见 §4 第 23 条，此处只登记「要做得先给执行核加 disable 语义」。**

**Q19 · 迁移链头已漂移：§1 第 71 行写「链头 `0101` 之后」，实测是 `0105`。**
`ls backend/migrations/versions/` → `0102 / 0103 / 0104 / 0105_review_case_comment.py`。
⇒ 我**没有改 §1**（业主只让我改 §1 的两行，且是接口复制那两行）。这条只影响 D538 落地时的基线号，
不影响判据成立。**请 leader 把第 71 行的 `0101` 更新为「当时链头，现已 `0105`」或直接改 `0105`。**

**Q20 · `commands.ts:77` 的空分类 `list_import`（「UI 列表导入」，`types: []`）算不算假控件？**（§2.3.6b）
`:67-69` 注释原文「一期是空组…保留空条目是诚实的『分类存在、暂无命令』」。
它对应的是业主对齐计划的条目，**不是** MS 的 8 族（`AtomicCommandTypeEnum.java:4-11` 只有 8 项）。
⇒ 请裁定：**挂着**（尊重注释的说法）还是**摘掉**（零命令的分类名对用户就是「这儿该有东西」的误导）。
**这是本仓自己的口径问题，不属对 MS 的对齐面**，所以不占号。

**Q21 · D515 是个空号。** §1 第 39 行的缺口格写了「见 D514 / D515 / D521」，但 D515 **从头到尾没有自己的行**；
同一格的备注又说「定时同步在 TP 是一等页 `/api-sync-sources`（G15），不缺能力缺跳转把手」—— 也就是这个缺口
自己就没立住（`web/src/app.tsx:158` 确有这条路由）。
⇒ 请裁定：**作废 D515**（则 B 域实占 39 号，我 §3.3 现在就是这么算的），或**补一行「首页/列表加定时同步跳转把手」**
（则它是 P2，且是一条例外便宜的把手活）。**我不擅自补行** —— 业主的原话是「不要改它已有的行和号」，
新插一行同样越过这条。

**Q22 · D535 那一行自己数不齐。** 现状格列了 **五** 个缺的轴（标签 / 状态 / 步骤数 / 通过率 / 定时任务），
缺口格写「补标签·步骤数·通过率·定时任务**四**轴」，差的是「状态」。
⇒ 请核对是「状态」不算轴（TP 有「启用」列近似覆盖？）还是漏数了。**我不改 §1 的措辞**（冻结口径），
但 §3.1 引用它时同时写了「五列」并指回此处，避免看起来像我自己改过数。

**Q23 · §1 有两行的 Markdown 是坏的（渲染出来列会错位），但我按令没动 §1。**
根因是**代码跨度里裸写了竖线**，管道符被当成表格列分隔符：
- **第 67 行**（D535 那行）备注里的 `` /ui/automation/schedule/create|update|get|status/update `` —— 3 个裸管道，
  实际解析成 **11 列**（表头 8 列）；
- **第 70 行**（不判缺口那行）的 `` verify/seleniumServer/sys|user `` —— 1 个裸管道，解析成 **9 列**。
⇒ 修法只需在这 4 个竖线前各加一个反斜杠（`\|`），**零文字改动、零语义改动**，
我全文其余 §2 表格已全部通过列数校验（同一条正则 `split(/(?<!\\)\|/)` 逐行核对，只剩这两行红）。
**请 leader 改**（或明确授权我改）：业主的原话是「不要动 §1 其它行、不要改别的号」，
我判断加转义虽然不动内容，但仍属「动 §1 的行」，所以停下来问而不是自己拍板。
（同一条纪律也解释了我为什么没顺手改 §1 第 71 行的迁移链头 `0101` —— 见 Q19。）

### B. 主动判为「不可证」并停止追查的（**不是待办**）

这些是我追过、确认拿不到证据的，写下来主要是为了拦住下一个 agent 再花半天去挖：

1. **MS `ui-test` 前端的一切「形状」**：按钮 DOM 顺序、抽屉分节顺序与字段排布、空态文案、图标。
   根因见本文件前提 1（`ui-test/frontend/` 只有 webpack 产物，`sources` 只含第三方库）。
   **但命令目录本身已翻案为可证**：`ui-test/backend/src/main/java/io/metersphere/impl/cmd/definition/*.json`
   **110 个明文 JSON**，带 `cnName`（简体中文命令名），族表 `AtomicCommandTypeEnum.java:4-11`、
   定位类型 `LocateTypeEnum.java:3-16`（13 种）、比较符 `ValidateTypeConstants.java:29-38`（10 档）。
   ⇒ §2.3 的八族逐族判定**照这些判**，不写「不可证」；只有「形状」类仍不可证。**这是本轮 §2.3 最重要的一条更正**
   （原前提 1 会把整节写成「MS 侧不可证所以不判」，那是假绿）。
2. **MS UI 命令参数表单的具体控件长什么样** —— 同上不可证。⇒ 所以 §2.3.3 那六行**故意只用本仓行号**：
   判的是「一条命令插进来后用户能否把它配到合法」，这只取决于本仓 `CommandParams.tsx` 与 `commands.ts`，
   不需要 MS 侧任何证据。**别因为「MS 表单不可证」就把这六行降级。**
3. **「MS 有没有同类本地校验」**（§2.3.5e）—— 校验在 Java 侧，前端产物看不到。
   ⇒ 我写的是「TP 严于 MS 的可能性极高但**不作结论**」，只把「本仓有 11 码本地校验」当事实。
4. **MS 元素库导入弹窗的字段**（§1 第 62 行 D530）：三条路径（`/ui/element/import`、`/ui/element/export`、
   `/ui/element/export/template/`）在压缩产物里明文、Controller 同名方法 —— **所以「MS 有导入」可证**；
   但字段与文案不可证 ⇒ 补法按自有导入向导形状做（照 `ImportWizard.tsx`），**不许声称「对齐 MS 文案」**。
5. **`ApiExtractCommon.vue` 的 `:119` 附近与 `ApiAuthConfig.vue` 的 `:102` 是上游半成品**（后者
   `encryptOptions` 只有一个选项），已分别进 §4 第 12、13 条 ⇒ **不要「对齐上游半成品」**。
6. **本轮未做浏览器实站核对**（无可用浏览器工具）。⇒ 所有依赖界面形状的结论都以源码为准；
   若后续有人能上 `192.168.1.5:18000`，优先核这三处（性价比最高）：①MS UI 用例编辑页的命令面板分组顺序
   （能一次性解掉 §2.3.1 与 §2.3.5a 两处的形状空白）；②MS 场景编辑器有无右键菜单（Q9）；
   ③MS 导入弹窗有无「全量覆盖」的勾选与文案（Q1）。**登录凭据按业主指示只在会话里用，不进任何文件。**

### C. 本台账的口径自陈（防止下游把这里的数字当承诺）

- **§3 的 P1/P2 计数是我按 §1+§2 逐行数出来的**（脚本数表，非手记）：P0 = 0、P1 = 20、P2 = 19、实占号 39（空号 D515 待裁）。
  §1 的 D518 由 P1 降 P2 是**本轮唯一一次改判**（理由与前后对照在 §3.4）。
- **「已有等价物 / TP 更强 / 形状不同不是缺口」的行数**（§2.1：10 + 5 + 若干；§2.2：17 行判 TP 强于或自有；
  §2.3：多数行判「主干对齐」）**不折算成任何分数**。台账不是评分表：本域判 TP 强于 MS 的地方比判缺口的地方多，
  但**这不能让缺的那 20 条 P1 显得没那么重要**，反之亦然。
- 我**没有**为了凑数造缺口，也**没有**把「格式不同」写成缺口（业主裁定 3）。§2 三个矩阵里
  「无缺口」行数远多于「有缺口」行数，这个比例是刻意的，不是偷懒。
- 所有文件:行判据都经我或本轮 investigator 实际打开确认；标「实测计数」的（110 个命令 JSON、
  各 `viewType` 的条数、`grep` 命中数）是脚本数的，可复跑。**未经确认的一律进本节 B 或写「未发现」，不进结论。**
