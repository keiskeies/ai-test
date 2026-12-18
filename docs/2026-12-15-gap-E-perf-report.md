# 缺口台账 E —— 性能测试 / 报表统计 / 工作台 / 各模块首页 / 分享（逐页逐按钮）

> 总纲与裁定：[`2026-12-15-ms-parity-gap-ledger.md`](2026-12-15-ms-parity-gap-ledger.md)
> 格式范本：[`2026-12-15-gap-C-track.md`](2026-12-15-gap-C-track.md)
> 对照物：MS 前端源码 `D:/item/metersphere/{performance-test,report-stat,workstation}/frontend/src/**`（只读参照，GPLv3）
> 与 192.168.1.5:18000 实站实录 —— 本轮调研的工作稿（`web/.tmp/ms-ui-track-perf.md` §12–§19、
> `web/.tmp/ms-live-walkthrough.md` §7–§8）已把它的关键结论连 `文件:行` 一起搬进本台账，
> **判据以本台账正文为准，不要去找那两个路径**（gitignore 目录，散会即失）。
> **编号提醒（2026-12-15 加，引用前先看）**：本文行文里的「裁定 2」一律指总纲 §1 **裁定 1 里那句
> 「`v-xpack` 企业版特性同样不做」**，不是总纲 §1 编号 2（那条是「对齐交互全集」）。
> 全文没有一处引用真正的裁定 2；要引业主原话就看总纲 §1。主台账 §6.5 已把编号理顺，
> 新写的行请写「裁定 1 的 `v-xpack` 半句」。
> 现状物：`web/.tmp/tp-pages.md`（由 `web/scripts/parity/tp_pages_scan.py` 生成，可复跑）
> + 逐个 `web/src/pages/*.tsx` 源码核读（机器扫的清单只当索引，**按钮存在性一律回源码确认**）。
> D 号域：**D590–D629（共 40 号）**。

## 0. 本台账的两条硬边界（写死，免得后人重判）

1. **业主裁定 3「报告对齐、脚本用自有格式」**：性能域对齐的是**报告面**（列 / 指标 / 图表 / 阈值线 /
   失败原因聚合 / 多次跑对比 / 导出）。脚本层留在 TestPilot 自有格式：**不引入 JMeter、不解析
   `.jmx`、不引 JVM**。因此下列各条**不是缺口，是裁定**，本台账一条都不收，写在这里只为防止
   下期又把它们捞回来：
   - 「TP 不能上传 `.jmx`」「`ExistFiles` 弹窗没有 `.jmx` 上传口」→ 裁定不做。
   - 「TP 脚本不是 JMeter 线程组结构（`thread_num` / `Ramp-Up` / `Step` / `on_sample_error` /
     `iterate_num` / 线程组折叠面板 / 序列化线程组 / `serialize_threadgroups`）」→ 裁定不做。
   - 「TP 没有 JMeter 资源池 / 节点并发比例 / `POST /prometheus/query/node-operation-info` 节点负载」
     → 裁定不做（且 Prometheus 属外部数据源，落入裁定 1「第三方」）。
   - 「TP 高级配置没有 `JMeter Properties` / `System Properties` / `CSVDataSet` 分片 / 域名绑定 /
     JMX 下载（`POST /performance/export/jmx`）/ 引用接口场景生成 JMX」→ 裁定不做。
   - **落笔前的自检**：这条缺口要不要 JMeter 才有？要 → 不写。
2. **报表中心的企业版仪表盘不做**：MS `#/report/project-report`（`PROJECT_ENTERPRISE_REPORT`，
   `ENTERPRISE_REPORT` 对象）在企业版门后，社区版 `v-xpack` 直接摘 DOM；总纲 §2 已就 D674
   「报表定义复制」判「不做」，同一族对象整体不做 → **报表域只对齐全社区可见的部分**。

**越界声明**：接口 / UI 测试本体属台账 B，跟踪域（用例 / 计划 / 评审 / 缺陷 / 跟踪首页 / 计划报告）
属台账 C，系统与项目设置属台账 D。本台账只在「分享」「工作台」「各模块首页」与 C 交界时**只对账
自己那一侧的把手**，同一条能力不重复计号。

## 1. 逐页对账表

### 1.A 性能测试 —— 用例列表与编辑

**先钉住 TP 侧的源码事实**（下面所有判定以此为前提）：

- 列表页 `web/src/pages/performanceCases.tsx`（922 行）· 路由 `/performance-cases`
  （`web/src/app.tsx:268`）· 菜单叶子 `performance`（`web/src/layout/navMenu.tsx:120`）。
- 列定义 `performanceCases.tsx:489-575`：名称 / 状态 / 并发 / 持续时间(默认收起) / 创建人(默认收起) /
  更新时间 / 报告数(默认收起) / 最近结果 / 操作；首屏 7 列（`:505-506` 注释写明「状态不给收起」的理由）。
- 行内动作 `:577-590`：主操作「运行 / 运行中…」（`:587-588`），⋮ 菜单 = 编辑 / 复制 / 回收，
  回收站行只留「恢复」（`:583`）。批量 = 批量回收 + 批量恢复（`:445-469`，逐条串行发并逐条记账）。
- 详情/编辑抽屉脚部两件：`保存` / `保存并执行`（`:779-787`；`:334-347` 明确「保存并执行」必须先保存再跑，
  不许直接跑闭包里那份旧数据 —— 这条比 MS 稳）。
- **`perf_case_run` 是同步的**：`backend/app/modules/performance/services.py:899-919` 在请求内
  `_metrics_for_case` → `_persist_run`，**跑完才落 `perf_run` 行**；worker 侧同一形状
  （`services.py:946-975`，注释自陈「perf 的 PerfRun 在任务体内才 new_id() 落，与 scenario 领 run_id 相反」）。
  这条是 §1.B 里「无实时监看 / 无停止 / 对比缺曲线」三条缺口的共同根因。
- `PerfRun` 全列（`backend/app/modules/performance/models.py:96-121`）：`status` / `total_requests` /
  `success` / `failed` / `error` / `avg_ms` / `min_ms` / `max_ms` / `p50_ms` / `p90_ms` / `p95_ms` /
  `p99_ms` / `rps` / `error_rate` / `duration_seconds` / `actual_seconds` / `concurrency` / `env_id` /
  `created_by` / `error_message`。**没有** `trigger_mode`、**没有** per-run 名称、**没有**按请求维度的明细表。（**2026-12-18 订正**：这句是勘察时的快照，三项后来都落了——`trigger_source`（0122，注意列名不叫 `trigger`：那是 MySQL 保留字）、`name`（0120）、按请求维度明细 `request_stats`（0111）。）
- 性能域**没有关注表、没有变更历史**：`grep -rn follow app/modules/performance/` 零命中；
  而关注模型在功能用例 / 计划 / 评审 / 缺陷 / 场景 / 接口都建了（`app/modules/workbench/follow_queries.py:33-61`
  只接了计划 + 功能用例 + 缺陷三桶）。
- 定时能力对性能是**通的**：`app/modules/schedule/service.py` 的 `SUBJECT_TYPES` 含 `perf_case`，
  且 worker 侧执行入口 `amain_perf_case`（`services.py:946`）就是给它调的；总纲 §2 已判
  「`SCHEDULE` 不算后端缺口」。缺的只是**用例侧没有把手**。

| MS 页面/页签 | MS 上的动作（按钮级，逐个列） | TestPilot 对应页 | 现状 | 缺口 | D 号 | 优先级 | 备注 |
|---|---|---|---|---|---|---|---|
| **A. 性能测试列表** `#/performance/test/all` | `创建测试`（`PROJECT_PERFORMANCE_TEST:READ+CREATE`） | `新建用例` | 已有 | 无 | — | — | MS 另有「有 CREATE 无 EDIT 就拦住新建」的隐藏分支，TP 无此坑 |
| 同上 | 高级搜索 7 项：`ID`/`名称`/`更新时间`/`创建时间`/`状态`/`创建人`/`关注人` | 关键词 + 状态两档 | 只有关键词与状态 | 性能用例列表筛选项补全（创建人 / 更新时间区间 / 环境） | D600 | P2 | 判据：本仓筛选三件套已在别页接好，此处是覆盖面缺口；`performanceCases.tsx` 筛选项需回源码逐项定 |
| 同上 | 列：`ID` / `名称` / `创建人` / `创建时间` / `更新时间` / **`报告`（数量 → 该用例的报告列表）** / `状态` | 名称 / 状态 / 并发 / 持续时间 / 创建人 / 更新时间 / 报告数 / 最近结果 / 操作 | 已有（TP 多「并发 / 持续时间 / 最近结果」三列，严于 MS） | 无 | — | — | 「报告数」列已存在（`:558`），点进去的落点是否带用例筛选待核 → §5 Q1 |
| 同上 | 行内 `运行` → 跑完直接跳新报告详情 | 行内 `运行`（`:587`） | 形状不同 | 见 D590（运行期可见性） | D590 | P1 | TP 跑完才落库，所以「跳新报告」这一步现在只能等跑完 |
| 同上 | 行内 `编辑` / `复制` / `删除` + 批量 `批量删除` | ⋮ `编辑` / `复制` / `回收` + 批量回收 / 批量恢复 | 已有（TP 是软删 + 回收站，严于 MS 的硬删） | 无 | — | — | |
| 同上 | 行拖拽排序（`POST /performance/edit/order`，有字段排序时禁用） | 无 | 缺 | **不收** | — | 不判 | 顺序对压测用例的产品价值低（不像用例列表有稳定阅读序），且本仓「顺序」概念已由 D589 统一承担；记此免得重复报 |
| 同上 | 关注 / 取消关注（`GET /performance/test/follow/{id}`）；变更历史（`MsChangeHistory`） | 无（星路与历史均未建） | 缺 | 压测用例的关注 + 变更历史 | D601 | P2 | 关注缺一条桶会让「工作台·我关注的」永远看不到压测（见 D613 的同源要求）；变更历史可复用 `objectchange` |
| 同上 | 行内 / 页内 `定时任务`（`ScheduleConfig`：cron + 生成器 + 下次执行时间预览 + 开关） | 行菜单「定时任务」→ lockedSubject 抽屉（类型/对象只读，自拉候选） | **已有**（commit 741690a） | 压测用例行内定时任务入口 | D598 | P1 | 后端零改动：`subject_type=perf_case` 已支持。与台账 C 的 D563（计划行内定时）同一形状，共用 ui/ScheduleTaskDrawer.tsx 抽屉 |
| **B. 性能用例编辑** `#/performance/test/create` \| `/edit/:testId` | 页头 `保存` / `保存并启动` / 取消 / 关注 / 变更历史 / 同步场景变更 | 脚部 `保存` / `保存并执行` | 主体已有 | 无（关注/历史归 D601） | — | — | |
| 同上 | 页签 `基础配置`：`引用接口场景` + `CSVDataSet` + 线程组表（Enable 开关 / 类型 / 删除） | 自有脚本形态（`source=request` / `scenario` / `csv` 三源，`performanceCases.tsx:132-174` 回显组级失败策略） | 形状不同 | 无 | — | — | **业主裁定 3**：脚本层留自有格式 |
| 同上 | 分节 `其他资源文件`：`加载已有文件`（`.jmx` / `.jar,.csv,…` 两枚上传口）+ 文件表（下载 / 删除） | 自有附件口径 | `.jmx` 无 | **不收** | — | 不判 | **业主裁定 3**：不解析 `.jmx` |
| 同上 | 页签 `压力配置`：资源池下拉、序列化线程组、自动停止、每线程组折叠面板（并发 / Ramp-Up / Step / 迭代数 / 时长三段 / `on_sample_error` / RPS 上限）、节点资源策略（自动/指定/自定义比例）、**右侧「压测预估图」** | 自有并发/时长参数（列表列即并发 + 持续时间） | 形状不同；预估图无 | 只有**「压测预估图」**算缺口，其余不收 | D599 | P2 | 裁定过滤示范：线程组/资源池/JVM 一律不收；但「提交前先看一下压力曲线长什么样」不依赖 JMeter，TP 能自算 → 可收 |
| 同上 | 页签 `高级配置`：连接/响应超时、统计粒度、自定义 HTTP 状态码、脚本缓存、域名绑定、CSV 分片、参数表、`JMeter Properties`、`System Properties`、**监控（新增 / 批量新增 / 名称 / 描述 / 键值对）** | 自有超时与断言参数 | 形状不同；监控无 | 只有**「被测主机监控接入」**算缺口，且要按「不外接数据源」重述 | D599 | P2 | 监控在 MS 走 Prometheus（外部数据源 → 落入裁定 1，不做）；若要做只能是自己采，属独立工程 → 见 §5 Q5 |
| 同上 | 版本历史（`MxVersionHistory`） | 有项目级版本轴（`/project-versions`） | 已有等价 | 无 | — | 不做 | MS 该件 `v-xpack` + `hasLicense()`，社区版不显示 |

### 1.B 性能测试 —— 报告列表 / 详情 / 对比 / 分享（报告面 = 本域主战场）

**MS 侧报告面全集**（逐图逐列逐指标，来自 `performance-test/frontend/src/business/report/`；
引用时写成 `MS:<相对路径>:<行>`，行号取自本轮读到的模板位置）：

- 报告列表 `PerformanceTestReportList.vue`：列 = `name`（**可内联改名**，弹窗 `max-length=255`）/
  `versionId` / 创建人 / `maxUsers`（并发，可排序）/ `avgResponseTime` / `tps` / `testStartTime` /
  `testEndTime`（非 Completed 显示 `-`）/ `testDuration` / `triggerMode`（7 值枚举
  MANUAL / SCHEDULE / TEST_PLAN_SCHEDULE / TEST_PLAN_API / API / CASE / BATCH）/ `status`；
  行内 = 查看详情 / **对比**（`SameTestReports` 弹窗只列**同一测试**的历史 Completed 报告）/ 删除；
  批量 = 批量删除；条件检索 6 项含 `TRIGGER_MODE`。
- 报告详情 `PerformanceReportView.vue`：**7 个页签** = 测试 overview / 测试结果明细 / 请求统计 /
  错误日志（有 errorSamples 时切「样本」形态）/ 日志详情 / 监控详情 / 测试配置（懒挂载）；
  工具栏 = 停止（运行中，含「强制停止」二选一）/ 再次执行 / **导出报告** / **分享报告**（有效期）/
  对比 / 下载 zip；页头有**开始-结束时间 + 执行时长**与**逐项目环境 tag 展开**。
- 概览 = **6 张图**：Active Threads / Transactions / Errors / ResponseTime / **90% ResponseTime** / Network。
- 明细 = 上述图的可配版：每张图标题处 `select_all` / `unselect_all` + **逐序列 checkbox** +
  `set_default`（记住默认序列）。
- 请求统计 = **JMeter 聚合报告那张表**，列 = label / samples / fail / error / average / min / max /
  median / tp90 / tp95 / tp99 / transactions / received / sent，另有 `downloadStatExcel`。
- 错误日志 = **四段**：`Errors`（errorType / errorNumber / percentOfErrors / percentOfAllSamples）→
  `Top 5 Errors`（sample / #Samples / All Errors）→ `#1 Error` 明细 → `#2 Error` 明细（含 `#1 Errors Count`）。
- 日志详情 = 按资源下拉 + 下载日志文件。监控详情 = 监控序列选择 + 表（label/avg/min/max/startTime/endTime）。
- 对比 = **独立路由** `/performance/report/compare/:reportId`，**三张卡竖排**：
  `OverviewCompareCard` / `LoadCompareCard`（曲线叠加）/ `ResponseTimeCompareCard`（曲线叠加）。
- 分享 = popover 带有效期（项目配置 `PERFORMANCE_SHARE_REPORT_TIME`）+ 复制链接；后端有整套
  `/share/performance/report/...` 与 `/share/metric/query/...` 镜像接口；被分享页复用同一渲染树
  （`isShare` / `isTemplate` / `isDb` 三开关），**报告子组件本身一律不绑权限点**（源码事实）。

**TP 侧报告面现状**：

- 列表 `web/src/pages/performanceReports.tsx`（438 行）：列 `:319-331` = 名称 / 结果 / 总请求 / 成功 /
  失败 / 错误 / RPS / 错误率 / 平均耗时 / P95 / 并发 / 耗时 / 创建时间（后 7 项默认收起）；
  动作 = 详情 / 删除 / CSV 导出 / 批量「对比选中的 2 份报告」（`:381-384`，>2 条时 `message.info`
  「对比最多 2 份，已选前 2 条」`:406`）。
- 详情 `web/src/pages/performanceReport.tsx`：**单页五块卡，无页签** —— 汇总指标（`:243-278`，
  总请求 / 成功 / 失败 / 错误 / RPS / 错误率 / 平均耗时 / 并发·持续 / 实际耗时 / 耗时分位一行文字
  P50·P90·P95·P99）· 错误分布（`:281`）· 执行环境与资源池（`:285`）· **每秒 RPS 一张手写 SVG 柱图**
  （`:289`，`perf-rps-chart` `:57`）· 每秒采样明细表（`:293`，列 = 秒/请求数/成功/失败/错误/RPS/平均耗时 `:186-193`）。
- 对比 = 列表页弹窗 `CompareModal`（`:125-174`），**11 个数字并排**，无曲线、无时间轴。
- 分享 = 详情页 `ShareButton targetType="perf_report"`（`:213-216`）。

| MS 页面/页签 | MS 上的动作（按钮级，逐个列） | TestPilot 对应页 | 现状 | 缺口 | D 号 | 优先级 | 备注 |
|---|---|---|---|---|---|---|---|
| **C. 性能报告列表** `#/performance/report/all` | `重置` / `查询` + 条件 6 项（名称 / 测试名 / 创建时间 / 状态 / 创建人 / **触发方式**） | `/performance-reports` 关键词 + 结果 + **创建人 + 时间窗** | 已有 4 档 | 报告列表筛选项：创建人 / 时间窗**已有（commit ab30491）**——`PerfRunListIn` 加 `created_by`/`since`/`until`（[since,until) 半开）下推服务端，前端创建人 Select（成员表名字）+ 时间窗 date 输入，`inWindow` 按 UTC 时间戳比较。**「触发方式」已补（2026-12-18）**：迁移 0122 加 `trigger_source` 列（可空零回填带 downgrade），两个投递点在建 queued 行时各写自己那一档（`_enqueue_perf_case`→`manual`、schedule `_precreate_perf_run`→`schedule`），`PERF_RUN_TRIGGERS` 白名单 + 筛选 + 排序轴 + 前端下拉与默认收起列 | D602 | P2 | 列名不叫 `trigger`：那是 MySQL 保留字，schedule 侧走 raw SQL 要记得加反引号而 ORM 会自动引，两边必漂 |
| 同上 | 列名**内联改名**（`report.rename_report` → `MsRenameReportDialog`，≤255） | 无（报告名 = 用例名快照，`PerfRun.case_name`） | 缺 | 性能报告改名（内联 + 独立名称字段） | D593 | P1 | `PerfRun` **没有自己的 name 列**（`models.py:96-121`），一次用例两次跑在列表里同名，改名与对比都无处安放。**已有（commit 6bfe3d2）**：迁移 0120 加 `name` 列（可空零回填）+ `perf_report_rename` 端点 + 列表内联改名（自有名优先，空串恢复用例名）；后端 4 测试 + 前端 3 测试过。迁移已落盘未跑 |
| 同上 | 列 `并发数` / `响应(s)` / `TPS` / `开始时间` / `结束时间` / `执行时长`（h/m/s 三段）/ `触发方式` / `状态`，多数可排序 | 并发 / 平均耗时 / RPS / 耗时 / 创建时间，**无排序** | 缺开始·结束时刻、缺排序 | 报告列表补开始/结束时刻与列排序 | D604 | P1 | **已补时刻与排序（commit fc701ac）**：迁移 0121 加 `started_at`/`ended_at`（可空零回填带 downgrade）+ 执行链四个写入点 + `PERF_RUN_SORTS` 13 根轴白名单服务端排序（复合键集游标，轴带 id 兜底）+ 前端起止两列（默认收起）与表头 sorter。**未跑 dev 库**：dev 停在 0119，0120/0121 一并等业主点头。**「触发方式」仍缺**（`trigger_mode`，D593 前置），**执行时长 h/m/s 三段已有**（`fmtDuration` 模板列），不重复做 |
| 同上 | 行内 `对比` → 弹窗只列**同一测试**的 Completed 报告 | 批量菜单「对比选中的 2 份」 | 已有但语境不同 | 对比的候选挑选（按同用例取历史 Completed） | D603 | P2 | TP 现在要自己在列表里勾两条，且勾 >2 条时**静默取前 2 条**（只在消息里解释）→ 口径类问题见 §4 |
| 同上 | 批量 `批量删除` | 批量删除 | 已有 | 无 | — | — | |
| **D. 性能报告详情** `#/performance/report/view/:reportId` | 页头时间摘要（开始 / 结束 / 执行时长）+ 逐项目环境 tag（`el-icon-more` 展开完整环境表） | 汇总卡 + 「执行环境与资源池」卡（`perf-env-*`） | 大体已有 | 无 | — | — | 单项目模型，环境面 TP 反而更直白 |
| 同上 | `停止`（仅运行中，弹窗二选一：强制停止 / 正常停止） | 无 | 缺 | 运行中压测的可见性与停止 | D590 | P1 | 根因：`perf_case_run` 跑完才落库（`services.py:905-919`），**运行期间根本没有 run 行可停可看**；这条同时是「实时监控」缺口的同一根因，实现要与执行链改造同批 |
| 同上 | `再次执行`（仅 Completed，`rerun(testId)`） | 报告详情工具条「再次执行」（终态报告一键重跑同一用例，跳新报告详情） | 已有 | 无 | — | — | 2026-12-18 已实现：复用 `perf_case_run`（取 report.case_id），无 run 位不渲染；运行中不给（本页正在轮询） |
| 同上 | `导出报告`（专用导出模板，分节 = 概览 / 明细 / 请求统计 / 错误样本 / 错误日志 / 监控） | 报告详情工具条「导出」→ 自包含 HTML（`perf-report-export`，downloadBlob 落地为 .html，可离线打开/打印为 PDF） | 已有 | 无 | — | — | 2026-12-18 已实现（commit 1cc7cc0）：`perf_report_export` 把一行 perf_run + 逐秒采样渲染成 HTML，零现算零 join，复用 `report:read` 位；分位/错误分布空数据诚实口径同详情页（total=0 不画假 0%）。格式偏差：MS 导 PDF，本仓无 PDF 依赖，HTML 可打印为 PDF |
| 同上 | `分享报告`（有效期 + 复制） | `ShareButton`（`:213-216`，含口令 + 到期时间 + 列表吊销） | 已有（TP 比 MS 多口令与吊销） | 无 | — | — | 有效期口径差异见 §1.F |
| 同上 | `下载 zip`（报告包 + 日志 + 附件，仅受「测试已删」限制，**无权限点**） | 无 | 缺 | 不收（属 JMeter 产物包） | — | 不判 | 裁定 3：zip 里装的是 jtl/jmx/日志，TP 无这些产物 |
| 同上 | 页签 `测试 overview`：**6 张图**（活跃线程 / 事务 / 错误 / 响应时间 / **90% 响应时间** / 网络） | 单页 1 张图（每秒 RPS 柱图） | **6→1** | 性能报告图表补齐（活跃并发 / 错误率 / 响应时间 三条曲线，含 P90 参考线） | D590 | P1 | **三条曲线 + P90 参考线已补**：`performance/RunCharts.tsx` lazy 进报告页「逐秒曲线」卡（每秒请求数 / 错误率 / 平均响应），P90 画成 `markLine` 整场参考线且图注明写「整场值不是逐秒值」。RpsChart 柱图保留（量级图更好读，同源不打架）。**仍未做**：活跃并发曲线（要 `perf_run_sample` 加在途请求数列 = 引擎 + 迁移，台账 :418 判「不属报告面」）；逐秒百分位（要存全部分位样本） |
| 同上 | 页签 `测试结果明细`：每张图 `select_all` / `unselect_all` / **逐序列 checkbox** / `set_default` | 无（图不可配） | 缺 | 图例序列开关（随 D590 一起落，不另计号） | D590 | P2 | 序列维度要先有请求维度，故与 D592 有依赖 |
| 同上 | 页签 `请求统计`：**按请求(label) 聚合表**，14 列含 median / tp90 / tp95 / tp99 / 吞吐 / 收发字节 | 只有**按秒**的明细表（`performanceReport.tsx:186-193`） | **已有**（0111）：`aggregate_request_stats` 按 label 聚合（`executor_map.py:149`）+ `perf_run.request_stats` JSON 列 + 报告页「请求统计」页签（`RequestStatsTab`，10 列） | 报告按请求聚合表 | D592 | P1 | **本行 2026-12-18 按实测订正**（原判「画不出/无 label 维度」是过期结论）：前后端全链路已通且带测试。**与 MS 14 列的差**：无 median、无 P90/P95/P99（按 label 的分位没存）；`req_bytes` 恒 0 —— 引擎不回读请求体字节，如实 0 不编 |
| 同上 | 页签 `错误日志` 四段（错误分类聚合 + Top5 + #1/#2 明细），并有「样本」形态（存失败样本原文） | 「错误分布」只按两类分桶（断言失败 / 请求异常，`report_services.py:162-166`，`kind` 是 `Literal["failed","error"]`） | **已有**（0111）：`build_error_log`（`executor_map.py:189`）按「kind + 原因/状态」分组计数 + top5 + 头部明细（上限 `ERROR_LOG_DETAIL_MAX = 5`）+ `perf_run.error_log` JSON 列 + 报告页「错误日志」页签（`ErrorLogTab`） | 失败原因聚合 | D592 | P1 | **本行 2026-12-18 按实测订正**：错误明细已落库（不是只有计数），带测试。**与 MS 的差**：本仓是「分组 + Top5 + 明细」三段，MS 是 Top5 之后 #1…#5 五段展开（§5 Q22 记着这个口径差） |
| 同上 | 页签 `日志详情`（按资源下拉 + 下载日志文件） | 无 | 缺 | 不收（JMeter 执行机日志） | — | 不判 | 裁定 3：无 JMeter 执行机；TP 侧执行日志属「运行记录 `/runs`」域 |
| 同上 | 页签 `监控详情`（监控序列 + 统计表） | 无 | 缺 | 不收 | — | 不判 | Prometheus 属外部数据源（裁定 1）；见 D599 说明 |
| 同上 | 页签 `测试配置`（本次执行的压测配置快照） | 详情无「本次跑用的是哪一版脚本」 | **已有**（0111；2026-12-18 订正） | 报告内「本次执行配置」快照 | D605 | P2 | **已有**：`config_snapshot` 列（0111 预留）+ `services._config_snapshot()` 在执行生成时刻存 method/url/concurrency/duration/ramp_up/think_time/timeout/on_sample_error/thread_groups/env_id + 前端报告页「配置」页签（`ConfigTab`）。**这一行原先写的「需加一列」是过期结论**——列与写入口都早在了。剩余差口：快照只存执行参数，不存断言/线程组原文之外的脚本版本 |
| **E. 报告对比** `#/performance/report/compare/:reportId` | 独立路由，三张卡 = 概览对比 / **负载曲线叠加** / **响应时间曲线叠加**，各卡 `initTable()` + `initCard()` | 列表页弹窗（11 个数字并排 + **两条叠加曲线**） | 曲线已补 | 对比补曲线叠加（负载 RPS + 响应耗时两条时间轴） | D603 | P1 | **已有（commit 17b1bbf）**：`performance/CompareCharts.tsx` 在对比弹窗指标表下 lazy+Suspense 接两条叠加折线（负载 req/s + 响应耗时 avg_ms），两份报告叠同一根 second 轴，色板走 `tokensFor(mode).chart`，空采样诚实空态；数据读 `perfApi.report` 现成 `samples`，零后端改动。独立路由 `/performance-reports/compare` 未做（弹窗已装下曲线），暂不升 |
| 同上 | 对比入口限定「同一测试的 Completed 报告」 | 任意勾选两条 | 更宽但更易错 | 无 | — | — | TP 允许跨用例对比是自有增强，不判缺口；只需把「跨用例对比」显式标出来（`CompareModal` 现在列头显示用例名，够） |
| **F. 实时监控**（MS 走 `initReportSocket` websocket 刷新 + 运行态徽标） | 运行中报告页自动刷新 | 无 | 缺 | 运行期可见性（与 D590 同一条） | D590 | P1 | TP 的实时通道已经建好且**不是** websocket：执行进度走 Redis pub/sub + SSE（`app/core/eventbus.py`，seq 真相在库），照这条接即可 |

### 1.C 报表统计（报表中心 / 模板 / 自定义编辑器 / 导出）

**先划范围**（避免把企业版当缺口）：MS 报表中心有两个一级页 —— `#/report/project-statistics`
（项目报表，社区可用）与 `#/report/project-report`（企业报表，`v-permission="['PROJECT_ENTERPRISE_REPORT:…']"`，
见 `report-stat/frontend/src/business/header/ReportStatisticsHeaderMenus.vue:24-36`）。
**后者整页不做**（总纲 §2 对 D674 的同一裁定），所以本节只对齐全前者。

**MS 社区版报表中心 = 一套「卡片 → 全高抽屉 → 三栏编辑器」的固定形状**（逐件列，附源码位置）：

1. **卡片门户** `projectstatistics/ReportCard.vue:5-25`：两张模板卡 = 测试用例统计（用例数）/
   测试用例分析（用例趋势），点击 `openCard(type)`；无 `PROJECT_REPORT_ANALYSIS:READ` 时
   `$warning('无查看权限！')` 并 return（`:42-45`）。
   顶部还有一个报表类型下拉 `reportTypes`（`:129` 源码里**只有一项**「测试跟踪」）—— 即
   「自定义报表编辑器」在 MS 社区版实际只覆盖用例两视图，**不是通用 BI**。
2. **全高抽屉 + 三栏布局**：左栏 `HistoryReportData`（历史报表列表，宽 235px）· 中栏 图 + 表 ·
   右栏 筛选面板（宽 485px）—— `casecount/TestCaseCountContainer.vue:5-51`、
   `track/TestAnalysisContainer.vue:6-35`。
3. **抽屉头四个把手** `base/ReportHeader.vue:11-38`：`另存为`（仅有 historyReportId 且有
   `READ+CREATE`）/ `保存`（有 `READ+UPDATE`）/ `导出`（**无 `READ+EXPORT` 时全部按钮 `:disabled`**，
   `readOnly` `:64-66`）/ 关闭。另存为弹一个名称框，校验 `required` + **`min:1 max:20`**
   （`ProjectStatistics.vue:135-144`，注意上限 20 字，比 TestPilot 的 200 紧得多）。
4. **数据集 / 维度 / 指标 / 布局的每个控件**（`casecount/filter/TestCaseCountFilter.vue`）：
   - X 轴（维度）单选，5 项 = 创建人 / 维护人 / 用例类型 / 用例状态 / 用例等级（`:172-178`）；
   - Y 轴（指标）**多选**，4 项 = 功能用例 / 接口用例 / 场景用例 / 性能用例（`:179-184`）
     —— 即**一张图里横跨四类实体**，不是同一数据集内的多个度量；
   - 时间：类型二选一 `固定时间` / `动态时间`（`:189-193`）；固定 = 起止日期选择器；
     动态 = 「最近 N」数字 + 单位（**日 / 月 / 年**，`:194-198`）；
   - 「更多选项」折叠：逐行筛选（`filterType` + 字段 + 值多选 + 增删行按钮），行数有上限，
     超了 `$alert(cannot_add_more_options)`（`:279-293`）；结束早于开始 →
     `$alert(end_time_cannot_over_than_start_time)`（`:352`）；
   - 底部一个 `确定` 触发重算（`:122-124`）。
5. **图形操作** `casecount/chart/TestCaseCountChart.vue`：图表类型切换（柱 ↔ 饼，
   `updateChartType` `:152`）· **序列顺序调整**（`orderCharts` `:181`）· **全屏 / 退出全屏**
   （`:60-67`）· 图片导出（`getImage` `:300` + `:338` 的下载）· 隐藏左右栏以出图（`hidePage`）。
6. **导出 = PDF**（不是 CSV）：`TestCaseCountContainer.handleExport` → `downloadPDF(dom, name)`
   （`:110-121`）；分析侧走 `html2canvas(scale:2)` + `exportPdf`（`TestAnalysisContainer.vue:81-97`），
   导出前 `hidePage(true)` 把左右栏收掉 —— 即「导出物 = 干净的一页图 + 表」。
7. **表格列**：用例数表 = 分组名 / 总数 / 功能 / 接口 / 场景 / 性能（`casecount/table/TestCaseCountTable.vue:18-56`）；
   分析表 = 日期 / 新增用例 / 变更用例（`track/table/TestAnalysisTable.vue:15-29`）。
8. **下钻**：**未发现**。逐图逐表 grep `.on('click'|getZr|redirect|$router` 在两处 chart/table 里
   只命中工具栏自身按钮（导出/全屏/排序），**没有「点柱子跳用例列表」这类下钻**。

**TestPilot 侧现状**：`web/src/pages/analysis.tsx`（468 行）+ `pages/analysis/`（`AxisConfig.tsx`
192 行 · `ReportChartTable.tsx` 192 行 · `HistoryTab.tsx` 224 行 · `ReportDrawer.tsx` 272 行）；
后端 `backend/app/modules/analysis/datasets.py` 四个数据集（`cases` / `plan_exec` / `runs` / `defects`，
`:292`）；时间粒度 `GRANULARITIES = ("day", "month")`（`:68`）；指标带 `numerator_label` /
`denominator_label` / `null_semantics="分母 0 → null（画「—」不画 0%）"`（`:150-152`）。

| MS 页面/页签 | MS 上的动作（按钮级，逐个列） | TestPilot 对应页 | 现状 | 缺口 | D 号 | 优先级 | 备注 |
|---|---|---|---|---|---|---|---|
| **G. 报表门户** `#/report/project-statistics` | 模板卡两张（用例数 / 用例趋势）+ 报表类型下拉 | `/analysis` 四张固定卡（用例趋势 / 用例数交叉 / 计划通过率 / 报表定义） | 已有（TP 多一张跨计划通过率卡，且明标「我方扩展」`an-plan-extension`） | 无 | — | — | 形状不同：TP 卡片直接展开在本页，MS 开全高抽屉；不算缺口 |
| 同上 | `企业报表` 一级页（列表 + 生成 + 定时发送 + 邮件预览） | 无 | 缺 | **不收** | — | 不判 | **排除处 = 计划 §12「明确不做」表的「MS 企业版报表邮件」行**（不是裁定 1：报表发往自有 `modules/notify/` 的 EMAIL 渠道，不引入外部系统，第三方裁定盖不住；也不是 D674 —— 那条判的是报表**定义复制** `PROJECT_ENTERPRISE_REPORT:COPY`，不覆盖「定时生成 + 发送 + 预览」）。**§12 给的理由「非 OSS 完整能力」实测为假**：`report-stat/frontend/src/` 下 `v-xpack|hasLicense` 只 8 处命中，页本体 `business/enterprisereport/` **零命中**，唯一整体关门的门是 `business/compnent/schedule/ScheduleNotification.vue:21` 的 `<mx-notice-template v-xpack>`（收件模板一小块）；`PROJECT_ENTERPRISE_REPORT:*` 与 `EnterpriseTestReport*` 都在社区侧 sdk/domain，命名不是许可门。取证与冲突全文见主台账 §6.5 修正④ |
| **H. 报表编辑器（三栏抽屉）** | 左栏历史报表列表（选中即回放该报表的**当时口径**） | 「历史快照」卡 `HistoryTab`（选择器 + 回放 + **两份对比 diff** + 旧口径标签 + 定义已删标签） | 已有（TP 更强：带口径版本与差异比对） | 无 | — | — | MS 的 history 只是列表；TP 的 `an-history` 已把「口径漂移」显式化，这条**不必对齐、要保持** |
| 同上 | 抽屉头 `保存` / `另存为` / `导出` / 关闭，四把分别受 READ+UPDATE / READ+CREATE / READ+EXPORT 门 | 「存当前视图」（名称 ≤200）+ 报表定义行 ⋮ 编辑 / 存为快照 / 导出 CSV / 删除 | 已有 | 无 | — | — | 权限位粒度差异（TP 一位 `analysis:update`）属权限体系，归台账 D，不在本域计号 |
| 同上 | X 轴（维度）5 项 = 创建人 / 维护人 / 用例类型 / 用例状态 / 用例等级 | 数据集内维度单选：`cases` = 模块 / 优先级 / 用例状态 / 责任人（`datasets.py:133-138`） | 轴集合不同（TP 多「模块」，缺「创建人」；且轴随数据集变，MS 那 5 项其实是写死的） | 交叉分析轴补齐（各数据集补「创建人」轴） | D606 | P2 | 判据要写准：MS 的 X 轴是**硬编码 5 项**，TP 是**数据集声明式**，后者更对；缺的只是覆盖面，不是形状 |
| 同上 | Y 轴（指标）多选 = **功能 / 接口 / 场景 / 性能四类用例同图对比** | 指标多选**限同一数据集内**（`AxisConfig.tsx:86-96`，上限 8，后端 `measures max_length=8`） | 缺跨实体同图 | 报表跨数据集同图对比（一张图并置四类用例的同一指标） | D607 | P2 | MS 的 Y 轴语义 = 「实体 × 同一度量」，TP 的 = 「同一实体 × 多度量」。做的话是 `ReportDefinitionIn` 加一组 `(dataset, measure)` 对，不是加指标项 |
| 同上 | 时间：`固定时间`（起止日期）\| `动态时间`（最近 N + 单位 日/月/年） | 只有「近 N 天」（`AxisConfig.tsx:170-175`，InputNumber 1..DAYS_MAX；粒度仅 day/month，`datasets.py:68`） | **缺固定起止日期**，也缺月/年粒度的动态窗 | 报表时间窗补「固定起止日期」与月/年粒度 | D608 | P1 | 后果很具体：出「2026 年 12 月这一月」的报表现在只能拿「近 30 天」凑，口径与月份对不上；这条同时是**口径类**问题（窗口口径写错 = 报表数字不可解释）。落点在 `datasets.py:68` 与 `AxisConfig.tsx` + 后端 filters 解析 |
| 同上 | 更多选项：逐行筛选（类型 + 字段 + 值多选）+ 行增删 + 行数上限提示 + 「结束不得早于开始」 | 逐条筛选（字段 + 操作符 + 值 多选/单值）+ 增删（`AxisConfig.tsx:102-159`） | 已有（TP 多操作符轴） | 缺「时间窗两端合法性」校验（TP 无日期可选，故也无此校验） | 随 D608 | P1 | 与 D608 同一批改写，不另计号 |
| 同上 | 图表类型切换（柱 ↔ 饼）+ 图内即时换型 | 定义里选图型（折线 / 柱 / 饼 / 表格，`AxisConfig.tsx:40-42`） | 已有（4 种 > MS 2 种） | 无 | — | — | |
| 同上 | **序列顺序调整**（`orderCharts` → 重算） | 无 | 缺 | 报表图形操作补齐（序列排序 + 全屏出图） | D609 | P2 | MS 排序要回后端重算（`TestAnalysisContainer.orderCharts` `:118-120`），TP 可以纯前端排（图由本地数据画），成本低 |
| 同上 | **全屏 / 退出全屏**（出图态） | 无 | 缺 | 随 D609 | D609 | P2 | |
| 同上 | 导出 = **PDF 一页**（截图导出，先收左右栏）+ 图片下载 | 导出 CSV（列表页 + 定义行两处） | 缺可交付版式 | 报表导出补 PDF / 图片版式 | D610 | P2 | 与 D591（性能报告导出）是同一类「只有 CSV = 没交付」的问题，但两处实现不同文件、不同数据源，各占一号；评审时可考虑合并成一枚共享件 |
| 同上 | 导出前的「隐藏编辑栏」保证导出物干净 | 不适用（TP 导出的是数据不是截图） | — | 无 | — | — | |
| 同上 | 保存的名称校验 `1..20` 字 | `≤200`（后端上限，`ReportDrawer.tsx:172`） | 更宽 | 无 | — | — | 不照抄 20 字上限 |
| 同上 | 无权限时的表现：点卡片弹 `$warning('无查看权限！')`（**按钮仍可点**） | 无权限走 `EmptyState variant="locked"` / 把手不进 DOM | TP 更合规 | 无 | — | — | 本仓口径「无权限按钮不渲染，不是置灰」严于 MS，**不要为了对齐而回退** |

### 1.D 工作台（我的仪表盘 / 我的待办 / 我的关注 / 我创建的）

**先钉住两边的源码事实**（判定以此为前提）：

- **MS 工作台 = 4 个路由页**，`workstation/frontend/src/router/modules/workstation.js:8-32`：
  `/workstation` → `redirect: "/workstation/dashboard"`（`:10`，落地页是仪表盘），子路由
  `dashboard` / `upcoming` / `focus` / `creation`（`:13-32`）。路由文件内**零权限 meta、零 `v-xpack`** ——
  四个页签对所有人可见，权限只落在更细的桶上。顶栏四枚 `el-menu-item` 同样无门
  （`business/head/WSHeader.vue:8-20`）。
- **MS 的「桶」是一张 8 页签的条**，`workstation/frontend/src/business/head/TableHeader.vue:3-10`：
  `track_case` / `track_plan` / `track_review` / `track_issue` / `api_definition` / `api_case` /
  `api_automation` / `performance`。待办 / 关注 / 创建三页**共用同一批 `*TableList.vue`**，
  差别只是 `isUpcoming` / `isFocus` / `isCreation` 三个 prop 换掉查询条件
  （壳：`upcoming/Upcoming.vue:3`、`focus/Focus.vue:3`、`creation/Creation.vue:3`）。
- **TP 工作台 = 5 个路由页**，`web/src/app.tsx:147` `{ index: true, element: <Workbench /> }`
  （**根路由 = 登录后落地页**）+ `:150` `workbench/todo` + `:151` `workbench/focus` +
  `:152` `workbench/creation`（页面 `web/src/pages/workbench.tsx` 913 行 / `workbenchTodo.tsx` 151 行 /
  `workbenchFocus.tsx` 179 行 / `workbenchCreation.tsx` 168 行）。
  **三页在侧栏菜单里没有叶子**（`web/src/layout/navMenu.tsx:33-42` 的「工作台」分组只有
  `home`「项目与工作台」`to:"/"` 与 `bench`「Pilot 试验台」两片），只能从首页卡上的「看全部」进。
- **TP 后端的桶谓词只有一处真相**：`backend/app/modules/workbench/todo_queries.py`（61 行，
  `exec_todo_src` `:27-47` / `review_todo_src` `:50-61`）与 `follow_queries.py`（97 行，
  `followed_plan_src` `:33-41` / `followed_case_src` `:44-57` / `followed_defect_src` `:60-68` /
  `created_case_src` `:71-80` / `created_defect_src` `:83-97`）。count 与列表吃同一个 `Select`
  （`services.py:446-479` 的 `select(count).select_from(src.subquery())` 与 `src.offset().limit()`），
  **计数与列表结构上不可能分叉** —— MS 侧恰恰是两套（计数走 workstation 的 SQL，列表走各自模块的
  list condition，见下方逐桶判据），这是 TP 严于 MS 的实现差异，**不要为了对齐而回退**。
- **桶数对照**：MS 8 / 8 / 8（待办/关注/创建），TP **2 / 3 / 2**。
- 顶栏消息：**MS 是红点不显条数**（`framework/sdk-parent/frontend/src/components/notice/Notification.vue:9`
  `<el-badge is-dot type="danger">`）；**TP 显条数**（`web/src/layout/InboxBell.tsx:26`
  `<Badge count={unread} size="small">`，99+ 截断由 `layout/InboxBell.test.tsx:55` 钉住，
  点击落 `/messages` `:23`，挂载 `layout/shell.tsx:305`）。这条 TP 信息量更大，不判缺口。

| MS 页面/页签 | MS 上的动作（按钮级，逐个列） | TestPilot 对应页 | 现状 | 缺口 | D 号 | 优先级 | 备注 |
|---|---|---|---|---|---|---|---|
| **G. 我的仪表盘** `#/workstation/dashboard` | 落地即此页（路由 `redirect`，`workstation.js:10`）；两行 `MyDashboardCard`（待办计数 / 关注计数）+ 两张并排饼卡 | `#/`（根路由，`app.tsx:147`）：6 个可显隐可排序区块（`workbench.tsx:152-160`，偏好存 localStorage `:161`） | 形状不同（MS 固定四块；TP 可配 + 更多卡） | 无 | — | — | TP 首页另有 MS 没有的：真**趋势折线**（`workbench.tsx:416-480` + `workbenchTrend.tsx`，密度分档由 `workbenchTrend.test.tsx:154` 钉住）、人员概览/覆盖率/缺陷处理人/计划概览/接口变更五面板（`backend/app/modules/workbench/panels.py:238-246`）、三步开始 `:393-407` |
| 同上 | 待办计数卡与关注计数卡：8 枚子卡（`business/dashboard/components/MyDashboardCard.vue:41-90`），整卡可点 → `gotoDetail`（`:98-115`）→ `window.open('/workstation/upcoming?name=<桶>')` **开新标签** | 我的待办卡（`workbench.tsx:569-654`）「看全部」→ `nav("/workbench/todo")` `:577`；我的关注与创建卡（`:656-712`）→ `nav("/workbench/focus")` `:665` / `nav("/workbench/creation")` `:667` | **两边都能下钻，但落点粒度不同**：MS 落到「某一条桶」，TP 只能落到整页 | 首页计数格改为**逐桶可点**（点「待我执行 47」直达该桶并选中它） | D611 | P2 | TP 的 `ui/StatBlock.tsx:33` 已经有 `to?: string` 下钻 prop（渲染 `role="button"` + `data-drilldown="true"` `:100`，`onClick={() => navigate(to)}` `:104`），**但首页与五张首页页里 `to={` 命中数为 0**（实测 `pages/workbench.tsx` `grep -c 'to={'` = 0）—— 把手的零件齐着，一格都没接。这条与 D614 是同一批的零件与用法 |
| 同上 | 「我创建的用例」饼卡：4 扇区（功能/接口/场景/性能用例数）+ 中心总数 +「本周：+N >」（`MyCaseCard.vue:62-103`、`:110-126`）；空态给「前去新建」并带 `v-permission="['PROJECT_TRACK_CASE:READ']"`（`:34`、`:104-109`） | 我的关注与创建卡里的创建格（`workbench.tsx:677-685`，两格：功能用例 / 缺陷） | 扇区面窄（2 类 vs 4 类） | 「我创建的」贡献分布补 接口定义 / 场景 / 性能用例 / UI 用例 四类（含各自创建人列的数据源） | D612 | P2 | 数据源逐域核过：`scenario` 有 `created_by`（`backend/app/modules/scenario/models.py:69`，建场景时写入 `services.py:442`）→ **可立即补**；`performance.PerfCase` 有（`performance/models.py:49-50`，含 `created_by_name`）→ **可立即补**；`api_test` 与 `adb_test` 的资产表**只有 `owner_id` 没有 `created_by`**（`api_test/models.py:34,99`、`adb_test/models.py:71,109`）→ 要先加列 + 迁移；`ui_test.UiCase` **也没有** `created_by`（`ui_test/models.py:96-128` 列清单里没有，只有 `updated_by` `:23`） |
| 同上 | 「我创建的缺陷」饼卡：按状态分扇 + 总数 +「本周：+N >」，**卡内有一条硬编码下链** `linkText: "/#/workstation/creation?name=track_issue"`（`MyFlawCard.vue:52`）；建缺陷入口带 `v-permission="['PROJECT_TRACK_ISSUE:READ']"`（`:20`、`:107-113`） | 同上的缺陷格 + 近 7 天轴（`workbenchCreation.tsx:97-99`「缺陷（近 7 天）」，谓词 `follow_queries.py:83-97` 的 `since=`） | 已有（TP 把「近 7 天」显式成第二把尺并在页面上说清两数之别，严于 MS） | 无 | — | — | 「本周」口径差异：MS 取**周一**为零点（`WorkstationService.getStartDayOfWeek` `:253-259`），TP 取**滚动 7×24h**（`follow_queries.py` docstring `:16-17` + `services.py` 近 7 天窗）。两种都合法，**别互相抄**，台账记此免得下期当 bug 报 |
| 同上 | **三态**：计数卡**没有加载态、没有失败态、没有空态** —— `value` 预置 `0`（`MyDashboardCard.vue:41-90`），请求失败时页面安静地画一排 `0`（`:116-138` 取数无 catch 分支） | 首帧画 `-` 而不是闪 0（`workbench.test.tsx:293`）；失败画 `-` 并补一行「统计未加载」（`:269`）；统计失败不炸页（`:261`）；耗时 null 画 `—`（`:229`） | **TP 远严于 MS** | 无 | — | — | 这是「MS 把没取到演成 0」的典型：本仓口径纪律第 1 条正对着它，**不要为了对齐而回退**。占位符两套破折号并存的债见 §4 K3 |
| **H. 我的待办** `#/workstation/upcoming` | 8 枚桶页签（`TableHeader.vue:3-10`，有权限才显示：`disabled()` `:65-70` 实际返回 `hasPermissions(...)`，**名字反了**）；左侧项目树 + 协议下拉（`component/ProjectMenu.vue:3-40`） | 「待我执行 / 待我评审」两枚页签（`web/src/pages/workbenchTodo.tsx:97-98`） | **2 桶 vs 8 桶** | 待办桶补齐（详见下面 6 行逐桶判定） | D614 | P1 | 落点先钉形状：**不加新页**，把 `workbenchTodo.tsx:94-99` 的页签条按后端谓词扩到 8 枚。页签一多就要按桶懒取数（现在是一枪取两桶） |
| 同上 | **`track_case` 功能用例**：待办判据 = `create_user = 我 AND status NOT IN ('Trash','Completed')`（`workstation/backend/.../ext/ExtTestCaseMapper.xml:199-207`）；列表侧另用 `condition.unComing`（`component/CaseTableList.vue:436-438`），谓词 `test-track/backend/.../ext/ExtTestCaseMapper.xml:654-655` | 无此桶 | 缺 | 待办·功能用例桶（判据 = 我创建且未完结） | D614 | P1 | **两侧语义不一致，必须先裁**：MS 的「用例待办」= **我创建的且未完成**（不是「待我执行」）；TP 已有的 `exec_todo_src` = **我在计划里被指派为执行人且尚未记结论**（`todo_queries.py:40-45`：`executor_id == user_id` + `no_exec`）。后者其实对应 MS 计划桶的**后半边**（`ExtTestPlanMapper.xml:218-239` 的 `test_plan_test_case.executor = 我`）。TP 该补的是 MS 那条「我创建且未完结」，别把两条混成一桶 |
| 同上 | **`track_plan` 测试计划**：待办判据 = `(principal = 我 AND status IN (Prepare,Underway)) OR (计划内某条用例 executor = 我 AND 该用例 status IN (Prepare,Underway))`，两侧均排除 Trash（`ext/ExtTestPlanMapper.xml:218-239`）；**唯一有行内动作的桶** —— 状态列内挂 `el-dropdown` 直接改计划状态（`component/PlanTableList.vue:35-75`，选项 Prepare/Underway/Finished/Completed/Archived `:52-70`，受 `PROJECT_TRACK_PLAN:READ+EDIT` `:278`） | 无独立计划桶；执行待办的行可跳 `/plans/{id}`（`workbenchTodo.tsx:120`），改状态得去计划详情 | 缺桶 + 缺行内动作 | 待办·计划桶 + 行内改计划状态（复用既有端点，不新增服务） | D614 | P1 | 「行内动作」这一类要按本仓规矩走：动作进 `ui/batchMenu.tsx` 那套行首竖排 ⋮（AGENTS.md §6 的 BulkBar 已过期，见 `CLAUDE.md`），**不是**在行里塞 `<Space>` + 两个 `<Button>`（`product.contract` 管着）。执行动作在 TP 确实存在但不在工作台：`pages/planDetail/execModal.tsx:14` 由 `pages/planDetail/linksTab.tsx:35` import、`:596` 挂载 —— 工作台行上没有直达把手，这条也算在 D614 里 |
| 同上 | **`track_review` 用例评审**：待办判据 = `status IN (Prepare,Underway) AND id IN (select review_id from test_case_review_test_case_users where user_id = 我)`（`ext/ExtTestCaseReviewMapper.xml:122-130`）；condition 另叠 `condition.reviewerId = 当前用户`（`component/ReviewTableList.vue:212-219`） | **已有** —— `review_todo_src`（`todo_queries.py:50-61`），子查询 `app/modules/review/queries.py:19-30`（`CaseReviewReviewer.user_id = 我 AND CaseReviewCase.result == "pending"`） | 已有（TP 的判据更准：按**逐条用例的结论 pending** 算，MS 只按「我在评审人名单里」算） | 无 | — | — | TP 更严，不要为了对齐而回退 |
| 同上 | **`track_issue` 缺陷**：待办判据 = `creator = 我 AND status NOT IN (11 个完成态词：已关闭/已完成/完成/拒绝/已拒绝/rejected/delete/resolved/Done/verified/已验证)`（`ext/ExtIssuesMapper.xml:15-34`；前端同词表 `component/IssueTableList.vue:462-479`） | 无此桶 | 缺 | 待办·缺陷桶（我提的且未关闭） | D614 | P1 | 词表必须进 `web/src/shared/failureVocab.ts` 一类共享件，不在页面各写一份（本仓口径）；MS 那张 11 词的表**同时出现在 SQL 与前端两处**，是它的漂移隐患，TP 只留一处 |
| 同上 | **`api_definition` 接口定义**：待办判据 = `status IN (Prepare,Underway) AND user_id = 我`（`ext/ExtApiDefinitionMapper.xml:547-555`，`user_id` = 创建人）；行按钮 编辑/同步/忽略（`component/ApiDefinitionTableList.vue:484-503`）**整体在 `hasLicense()` 门后**（`showColum` `:600-602`） | 无此桶 | 缺 | 待办·接口定义桶（判据 = 我负责且状态为准备中/进行中） | D614 | P1 | **两侧语义不一致**：MS 的 `user_id` 是创建人，TP 的 `api_test` 资产表**没有 `created_by`**（`api_test/models.py` 全文零命中，只有 `owner_id` `:34`）。TP 只能按 `owner_id`（负责人）落，并在桶名上写实 —— **叫「待我处理的接口」，不叫「我创建的接口」**，别拿 `owner_id` 冒充创建人（这个坑 `follow_queries.py:14-15` 的 docstring 已点名拒绝过一次） |
| 同上 | **`api_case` 接口用例**：待办判据 = `create_user_id = 我 AND case_status IN (Prepare,Underway)`（`ext/ExtApiTestCaseMapper.xml:315-324`）；另有「待更新」形态（`condition.toBeUpdated` `component/ApiCaseTableList.vue:588`，读项目配置 `TRIGGER_UPDATE` / `OPEN_UPDATE_TIME`，默认 `-3D`，`WorkstationService.java:197-252`）；行按钮 执行/编辑/同步/忽略（`simpleOperators` `:395-423`）**同样在 `hasLicense()` 门后**（`showColum` 默认 false `:476`，仅 `hasLicense()` 内置 true `:539-541`） | 无此桶 | 缺 | 待办·接口用例桶 | D614 | P1 | 「待更新」这一支**整块不收**：它的前提是「接口定义变了要回灌用例」，本仓接口与用例不做强一致同步（无 `to_be_updated` 列、无变更触发器），要做得先建变更广播链路，属独立工程 → §5 Q13 |
| 同上 | **`api_automation` 场景**：待办判据 = `status IN (Prepare,Underway) AND principal = 我`（`ext/ExtApiScenarioMapper.xml:189-197`）；表本身**无行按钮、无批量条**（`component/AutomationTableList.vue:17` `:enableSelection="false"` 且不传 `batch-operators`） | 无此桶 | 缺 | 待办·场景桶（判据 = 我负责且状态为准备中/进行中） | D614 | P1 | TP `Scenario` 同时有 `owner_id` 与 `created_by`（`scenario/models.py:69`），这条**语义最干净**，可直接按 `owner_id` 建谓词 |
| 同上 | **`performance` 性能测试**：待办判据 = **`status = 'error' AND user_id = 我`**（`ext/ExtLoadTestMapper.xml:178-186`），前端默认筛 `filters.status=["Error"]`（`component/PerformanceTableList.vue:282-288`，候选 `statusFiltersSelect` `:171-173`）—— 即**「我创建的、最近一次跑挂了」的压测用例** | 无此桶（性能用例也没有状态轴可判「跑挂」，见下） | 缺 | 待办·性能桶（判据 = 我负责且最近一次执行为失败） | D614 | P2 | 实现要先定「用例的最近一次结果」从哪来：列表页已有「最近结果」列（`web/src/pages/performanceCases.tsx` 列定义 `:489-575`），**谓词可与该列同源**，不必新列；否则就是第 N 把尺子。排 P2 的原因：这一桶是「报错看板」，不挡任何主流程 |
| 同上 | **待完成 / 待更新**二段开关（`status-tap-button`）：只在 `(api_automation\|api_case\|api_definition) && isUpcoming` 时挂（`detail/WorkstationDetail.vue:83-88`，文案 `commons.to_be_completed`「待完成」/ `commons.pending_upgrade`「待更新」） | 无 | 形状缺失 | 「待完成 / 待更新」二段开关：见上一行，判为不做候选 | — | 不判 | **本条判不判缺口要讲清**：接口用例与场景两张表里的开关挂在 `v-if="showTap"` 上，而 prop `showTap` **默认 false**（`component/ApiCaseTableList.vue:518-521`、`component/AutomationTableList.vue:296-299`），且 `grep showTap WorkstationDetail.vue` **零命中** —— 即**工作台上这两枚开关物理上根本不显示**，是 MS 自己的死形状。功能等价的只有接口定义一处（`WorkstationDetail.vue:83-88`），而它驱动的就是上面那条被 `hasLicense()` 关掉的同步/忽略面 → 归裁定 1/3，不收 |
| 同上 | **用例列表 / 仪表盘**二段开关（`ms-tab-button`）：只在 `track_case && isUpcoming` 时出现（`WorkstationDetail.vue:40-70`）；切到右侧「仪表盘」只弹 `$alert($t("commons.function_planning"))` =「功能正在规划中...」（`updateActiveDom` `:497-514`；文案 `framework/sdk-parent/frontend/src/i18n/lang/zh-CN.js:481`） | 无 | 缺 | **不收** | — | 不判 | **MS 自己的占位空壳**（点过去只有一句「功能正在规划中」）。对着一个空壳做功能 = 造需求。写死在这行免得下期再捞 |
| 同上 | 桶内**行点击 = 开新标签**去各自的编辑/详情页：用例 `window.open('/track/case/edit/{id}')`（`CaseTableList.vue:734-744`）、计划 `:425-433`、评审 `ReviewTableList.vue:249-252`、缺陷 `IssueTableList.vue:398-404`、性能 `PerformanceTableList.vue:304-311`；**功能用例桶显式关掉勾选框**（`CaseTableList.vue:6` `:enableSelection="false"`）⇒ 无批量条 | 行名可点，走 SPA 内 `nav()`（`workbenchTodo.tsx:110` `/functional/cases/{id}`、`:120` `/plans/{id}`、`:133` `/reviews/{id}`；全工作台**零 `window.open`**） | 形状不同（TP 站内跳转，MS 开新标签） | 无 | — | — | TP 是有意为之，取舍理由写在 `web/src/api/notifyInbox.ts:73-75`。不判缺口，也不要抄回 `window.open` |
| **I. 我的关注** `#/workstation/focus` | 8 桶复用同一批表，只把条件换成 `combine.followPeople`（逐桶行号：用例 `CaseTableList.vue:401-403`、计划 `PlanTableList.vue:299-306`、评审 `ReviewTableList.vue:196-203`、缺陷 `IssueTableList.vue:405-454` 内、接口用例 `ApiCaseTableList.vue:682-689`、接口定义 `ApiDefinitionTableList.vue:606-613`、场景 `AutomationTableList.vue:392-441` 内、性能 `PerformanceTableList.vue:270-291` 内）；**「取消关注」只有两处、且都在企业版门后**（接口用例 `ApiCaseTableList.vue:441-443` + `:449-453` `{id:'cancel', label:'取消关注'}`，走 `ms-batch-edit` 弹窗 `:204-206`；接口定义 `ApiDefinitionTableList.vue:434-446` + `:227-230`；而两处批量条又被 `showColum = hasLicense()` 门控 `:539-541` / `:600-602`） | 3 桶（计划 / 功能用例 / 缺陷，`web/src/pages/workbenchFocus.tsx:107-109`；谓词 `follow_queries.py:33-41` / `:44-57` / `:60-68`；服务 `services.py:482-518`）；**页上没有任何取消关注把手**（`grep 取消关注\|unfollow` 在四张 `workbench*.tsx` 里只命中统计字段名） | **3 桶 vs 8 桶，且缺全站的取消关注把手** | 工作台关注页补 4 桶（接口定义 / 接口用例 / 场景 / 评审）+ 行内「取消关注」 | D613 | P1 | **后端全是现成的，只差工作台没接**：这 4 个域**都有**关注表 + `*_follow`/`*_unfollow` 服务 + 列表页星子 + 「我关注的」视图轴 —— 表：`api_test/models.py:138,156`、`review/models.py:111`、`scenario/models.py:106`；服务：`api_test/services.py:1182,1216`、`api_test/case_services.py:411,438`、`review/services.py:676,706`、`scenario/services.py:470,500`；视图轴 `followed_by_me`：`api_test/schemas.py:442`、`review/schemas.py:86`、`scenario/schemas.py:165`（D333 一族）。所以这条**零迁移、零新端点**，只写 4 个 resolver + 4 个页签 + 一枚取消关注按钮。这是本域性价比最高的一条 —— 判 P1 的理由见 §3 |
| 同上 | 关注页**没有独立的取消关注入口**的桶：功能用例 / 测试计划 / 用例评审 / 缺陷 / 场景 / 性能这 6 桶（结论同上，来自 `ms-batch-edit` 只在 api 两桶出现） | 同 MS 的现状 | **两边都缺，且 MS 缺得更彻底** | 取消关注把手（随 D613 一起落，不另计号） | 随 D613 | P1 | 「TP 和 MS 都没有」不是不做的理由：本仓是**后端齐、界面没把手**，补把手属纯浪费回收。**注意**别在关注页画「批量取消关注」条 —— 本仓禁 `BulkBar`，取消关注是行内 ⋮ 动作 |
| 同上 | 关注页性能桶：`PerformanceTableList.vue` `:16` `:disable-header-config="true"` 连列配置都关掉；`:14` `:enable-selection="false"` | 无（性能没有关注表：`grep -rn follow app/modules/performance/` 零命中，`workbench/follow_queries.py:10-17` 的 docstring 也自陈没接） | 缺表 | 压测用例的关注（建表 + 行内星子 + 工作台桶） | D601 | P2 | 号沿用 §1.A 已发的 D601，**不另发新号**（§1.A:72 已预告「关注缺一条桶会让工作台·我关注的永远看不到压测（见 D613 的同源要求）」）—— 两条是同一件事的两半，号在这里、活在那边 |
| 同上 | 项目树侧栏（`component/ProjectMenu.vue:16-40`）：按项目筛待办 + 协议下拉（`:3-14`，选项 DUBBO/HTTP/SQL/TCP `:84-88`）；卡里的「创建项目」入口判为**死代码**（`:79-83` 声明了 `operators`，但回调在 `:81` 被注释掉） | 无（TP 是单项目上下文，全局项目切换在顶栏壳上） | 形状不同 | 无 | — | — | 单项目模型不需要这棵树；MS 的「创建项目」死链不是要对齐的东西 |
| **J. 我创建的** `#/workstation/creation` | 8 桶复用同一批表，条件换成创建人 = 我（用例 `CaseTableList.vue:404-409`、计划 `PlanTableList.vue:307-314`、评审 `ReviewTableList.vue:204-211`、缺陷 `IssueTableList.vue:405-454` 内、接口用例 `ApiCaseTableList.vue:690-697`、接口定义 `ApiDefinitionTableList.vue:614-620`、场景 `AutomationTableList.vue` 内、性能 `PerformanceTableList.vue` 内）；页头**不解释为什么某些桶可能为空** | 2 桶（功能用例 / 缺陷，`web/src/pages/workbenchCreation.tsx:101-106`；谓词 `follow_queries.py:71-80` / `:83-97`；服务 `services.py:521-558`）；**页头明说只有功能用例与缺陷记创建人**（`workbenchCreation.tsx:80-81`） | 2 桶 vs 8 桶 | 「我创建的」补 场景 + 性能用例 两桶（有列可查），接口定义 / UI 用例 / ADB 用例 三桶**先补创建人列**再谈 | D612 | P2 | 与上一行「我创建的用例」饼卡同源。**关键事实**：`follow_queries.py:14-15` 的 docstring 写的是「接口/场景/UI/ADB 没有创建者列」，而本轮实测 **场景有** `created_by`（`scenario/models.py:69`，且 `services.py:442` 在建场景时确实写入）、**性能用例也有**（`performance/models.py:49`）；**接口定义 / 接口用例 / UI 用例 / ADB 用例确实没有**（`api_test/models.py` 与 `adb_test/models.py` 全文零命中 `created_by`，`ui_test/models.py:96-128` 的 `UiCase` 也没有）。⇒ 这条 P2 的第一件活是**订正那段 docstring**，第二件才是补桶。docstring 与现实不一致比少两个桶更坏（下一个人会照着它继续拒绝实现） |
| **K. 顶栏消息 / 任务中心** | `<ms-task-center/>` + `<ms-notification/>`（`framework/sdk-parent/frontend/src/components/layout/HeaderRightMenus.vue:6-7`），badge 是**红点不显条数**（`components/notice/Notification.vue:9`） | 铃铛显条数 + `/messages` 收件箱（`web/src/layout/InboxBell.tsx:26`、`pages/notifyInbox.tsx` 348 行）；深链表 `api/notifyInbox.ts:76-80` | 已有且 TP 更强 | **消息深链覆盖面**（只有 `DEFECT` / `FUNCTIONAL_CASE` / `TEST_PLAN` 三类对象能跳，其余消息点了只提示「这条消息没有可跳转的对象」`pages/notifyInbox.tsx:134-143`） | D615 | P2 | 要补的是 `PERF_RUN` / `API_REPORT` / `SCENARIO` 三类的 `deepLinkFor` 分支 —— 路由都已存在（`app.tsx` 的 `/performance-reports/:runId`（**参数名是 `runId` 不是 `id`**，见 `app.tsx:290` 与 `performanceReport.tsx:289` 的 `useParams().runId`；本行 2026-12-18 前误写成 `:id`，照它拼链接会拼出跳不过去的串）、`/reports/:id`、`/scene/:id`），纯粹是映射表没写全。这条与 D611 是同一族「有零件没接线」。\n    \n    **D615 已落地（2026-12-18，723f294）**：`api/notifyInbox.ts` 的 `LINK_BY_OBJECT` 收口成\n    全仓唯一一张表，新增 `SCENARIO` / `API_REPORT` / `PERF_RUN`；`API_CASE` 刻意落**真 null**\n    而非注释占位 —— 让 `deepLinkMissReason` 的 `no_route` 分支有真实触发者，页面那句\n    「这类消息还没有对应的详情页面」才不是空转。落空文案按因分三句实话\n    （`no_object` 压根取不到对象 / `no_route` 取到对象但没页面 / `unknown_type` 认不出，\n    前向兼容）。表的键用 `string` 不用 `NotifyObjectType`：后端 `object_type` 是自由\n    `String(24)`，而那个闭枚举被 `tests/test_d322_object_axis.py:171,197` 钉死恰好 3 类，\n    widening 会撞冻结门 —— **将来发射方真落地时，该改的是那道门**，不是现在提前松。 |
| **L. 待办同步设置** | `component/SyncSettings.vue`（48 行）—— 名字容易误读成工作台设置，实为**接口同步设置弹窗体**：勾「请求参数」的 Header / QUERY / REST / Body（`:4-9`）+「其他设置」的 `delNotSame`「删除用例中无法与API文档对应的参数」（`:13`、`:15`，文案 `workstation.delNotSame` 见 `framework/sdk-parent/frontend/src/i18n/lang/zh-CN.js:573`）；消费方 `ApiCaseTableList.vue:217,239` 与 `ApiDefinitionTableList.vue:252,289` | 无 | 缺 | **不收** | — | 不判 | 它服务的对象（接口定义变更 → 回灌用例的同步/忽略）**整体在 `hasLicense()` 门后**（上一段各桶行号已给）⇒ 落入裁定 1「一切 `v-xpack` 企业版功能不做」。且「接口变了自己去改用例」在本仓是两条独立资产，没有同步链路 |
| 工作台全域 | **企业版门后清单**（`grep -rn "v-xpack\|hasLicense" workstation/frontend/src/business/` 全量）：`v-xpack` 只 3 处，全在 `detail/WorkstationDetail.vue:35,52,99`，包的都是同一个 `mx-version-select`（项目版本选择器）；`hasLicense()` 共 17 处，其中**只有 2 处把功能整体关进 license** —— `ApiCaseTableList.vue:539-541` 与 `ApiDefinitionTableList.vue:600-602`（撑起 执行/编辑/同步/忽略 + 批量同步/批量忽略），其余 15 处是版本下拉（`ApiCaseTableList.vue:875`、`ApiDefinitionTableList.vue:872`、`AutomationTableList.vue:671`、`CaseTableList.vue:777`、`PerformanceTableList.vue:322,340`）与批量调用前的守卫（`ApiCaseTableList.vue:981,1011,1027,1039`、`ApiDefinitionTableList.vue:949,962,1007,1022,1034`）；批量算子里的 `isXPack: true`：`ApiCaseTableList.vue:364,370`、`ApiDefinitionTableList.vue:462,468` | — | — | **不收** | — | 不判 | 裁定 1。写全清单的作用：上面几行凡是把 MS 行按钮判成「不做」的，判据就是这里第 1 组的两处 `showColum = hasLicense()`，**不是我没找到按钮** |

### 1.E 各模块首页（接口 / UI / 性能 / 跟踪 / 项目 —— 卡与下钻）

**先划范围**（免得把别的台账的活计到本域）：

- **MS 只有 4 张首页有源码**：`api-test/frontend/src/business/home/`（接口首页）、
  `performance-test/frontend/src/business/home/`（性能首页）、
  `test-track/frontend/src/business/home/`（跟踪首页，属台账 C 的 D582/D583，本节**只对账卡集与下钻形状，不重复计号**）、
  `project-management/frontend/src/business/home/`（项目首页，属台账 D）。
  `find D:/item/metersphere -type d -name home`（排除 node_modules/target）**只有这 4 个前端目录** +
  `api-test/backend/.../controller/home`。
- **UI 测试首页在 MS 侧无源码可对齐**：`D:/item/metersphere/ui-test/frontend/` 只有 `pom.xml` +
  `prebuilt/`（webpack 产物），**没有 `src/`**；压缩 chunk 里 `grep 'path:"/ui[a-z/:-]*"'` 扫出的路由是
  `/ui`、`/ui/automation`、`/ui/automation/create`、`/ui/automation/update`、`/ui/element`、`/ui/report`、
  `/ui/test/edit` —— **没有 home**。后端也零命中（`grep -rn "HomeController\|HomeService\|HomeVO" ui-test/`
  排除 target → 0）。TP 侧同样没有 UI 首页（`grep -rniE 'ui.?home|uiHome' web/src` → 零命中）。
  ⇒ **两边都没有，不判缺口**（诚实表述见 §5 Q16：我只能证明「这台机器上的产物里没有」，
  不能证明上游 v2.10 源码仓库里没有这个页面）。
- **报表中心的卡集不算首页**：`report-stat/frontend/src/router/modules/report.js` 只有
  `/report/project-statistics` 与 `/report/project-report` 两条路由，**没有 home**；
  `business/projectstatistics/ReportCard.vue:5,16` 那两张卡是报表模块自己的入口（`openCard(type)` 开抽屉），
  已在 §1.C 对账，此处不重复。
- **缺陷没有首页**（两侧一致）：TP `web/src/pages/defects.tsx`（1180 行）是纯列表页 ——
  `grep -cE '<Card|StatBlock|概览|首页' defects.tsx` → **0**，页头 `:1176`「缺陷管理」、主体 `:1177`
  `<DefectsList />`；缺陷统计卡在跟踪首页 `web/src/pages/track.tsx:141`（`tk-bug`）。MS 同构。

**MS 首页的共同形状（这是要照抄的骨架，TP 缺的正是它）**：卡的正面只有标题 + 一个数字，
`@mouseenter` **翻面**露出背面的一组明细数字（`home/components/card/HoverCard.vue:11-22`），
背面的每个数字都是**带 `dataSelectRange` 枚举的链接**（`home/components/card/MainInfoCard.vue:23-44`，
`redirect()` `:67-69` → `$emit('redirectPage', …)`）。发射总线
`api-test/frontend/src/business/home/ApiHome.vue:145-196`（4 个 switch 值）与
`test-track/frontend/src/business/home/TrackHome.vue:86-150`（5 个 switch 值），
**两条都 `window.open(home.href, '_blank')`**（`ApiHome.vue:194`、`TrackHome.vue:148`）——
首页钻取一律开新标签。TP 侧首页**一格数字都不可点**（见 §2.2 全表）。

| MS 页面/页签 | MS 上的动作（按钮级，逐个列） | TestPilot 对应页 | 现状 | 缺口 | D 号 | 优先级 | 备注 |
|---|---|---|---|---|---|---|---|
| **M. 接口首页** `#/api/home`（路由 `api-test/frontend/src/router/modules/api.js:4` `redirect:'/api/home'`、`:8-11` `name:'fucHome'`） | 6 个区块：①接口数量统计 ②接口用例数量统计 ③场景用例数量统计 ④场景定时任务数量统计 ⑤过去 7 天有更新的接口（表）⑥运行中的定时任务（表）（`ApiHome.vue:16-45`；标题中文 `api-test/frontend/src/i18n/lang/zh-CN.js:73,80,88,95` + `framework/sdk-parent/frontend/src/i18n/lang/zh-CN.js:2154,2166`） | `web/src/pages/apiHome.tsx`（244 行）三张卡：`apihome-counts:107`「数量总览」· `apihome-recent:142`「最近更新」· `apihome-failrate:184`「窗口内失败率」 | **6 块 vs 3 块**，且**卡的语义不同**：MS 卡 = 「数量 + 覆盖 + 完成/执行/通过 三率 + 本周/误报」，TP 卡 = 「三条数量 + 最近更新表 + 一条失败率」 | 接口首页补 4 个卡：接口覆盖率 / 用例覆盖率 / 执行率 / 通过率（含 hover 明细） | D616 | P2 | 后端形状已核：TP `api_home_summary`（`backend/app/modules/api_test/home_services.py:145-152`，`GET /api-home`，`perm="api:def:read"`）**只出 `definitions` / `cases` / `scenarios` 三条计数 + 一个 failrate**（`HomeIn.days` 有 `ge=1 le=90` `:100`），没有覆盖率/执行率/通过率 → 这条是**后端 + 前端双改**，不是纯界面。TP 多出来的「窗口内失败率」是 MS 没有的自有增强（`HomeFailRateBlock` `:90-97`，分母口径写在 `note` 里），保留 |
| 同上 | **卡内每个数字都能下钻**，枚举随卡而变：接口卡 → `thisWeekCount`（echarts 副标题 `sublink`，`home/components/chart/CountChart.vue:182-184`）/ `covered` / `notCovered`（× HTTP/DUBBO/TCP/SQL 四协议 = 8 条链接，`home/components/card/ApiDashboard.vue:57,77,96,114` 与 `:147,166,185,204`）/ `Completed`·`Underway`·`Prepare`（`:240,253,266`）；用例卡 → `createdInWeek` / `fakeErrorCount` / `coveredTestCase`·`notCoveredTestCase`（`ApiCaseDashboard.vue:62,75`）/ `executedCount`·`unexecuteCount`（`:103,116`）/ `executionPassCount`·`executionFailedCount`（`:144,157`）；场景卡 → 同上但拼写是 `unExecuteCount`（大写 E，`ScenarioDashboard.vue:117`）；定时卡 → `running`·`notRun`（`ScenarioScheduleDashboard.vue:62,75`）+ 改跳报告页的 `scheduleExecutionPassCount`·`scheduleExecutionFailedCount`（`:103,116`，门 `PROJECT_API_REPORT:READ`） | 三张卡**全部不可点**（`grep -c 'to={' web/src/pages/apiHome.tsx` = 0；页内只有两处 `nav`：刷新按钮 `:88` 与空态把手 `nav("/api")` `:157`） | **首页是纯展示的死图** | **列表页接「带条件到达」的能力 + 首页数字改为取景器**（这一条同时服务接口 / 性能 / 项目 / 工作台四张首页，跟踪首页那份归台账 C 的 D582） | D617 | **P1** | 这条是本域的**结构性缺口**，判据与实现约束都写在 §2.2 与 §4 K1。三处必须先解决：①目标页 `web/src/pages/apiCases.tsx` **`useSearchParams`/`useParams`/`location.search` 全部零命中**（实测 `grep -c` = 0），这件事已被 `web/src/shared/subjectRoute.ts:38-40` 明文记账为 NEEDS SHARED；②没有共享的「URL → 筛选」入口，`web/src/shared/listFilters.ts`（337 行）里 `useSearchParams`/`window.location` **零命中**，它的 `filterQuery():120-123` 拼的是 HTTP 请求串不是浏览器地址；③已开的页签**不会因查询串变化而重挂载**（`web/src/layout/TabPanes.tsx:58` `key={p.key}`、`:68` `key: loc.pathname`），所以「首屏读一次进 state」那种写法对已打开的页面静默失效 —— **必须照 `pages/uiReports.tsx:332-348` 的「URL 当唯一主人」写法，不能照 `pages/uiCases.tsx` 里 `bootSuiteRef = useRef(sp.get("suite"))` 那种 `useRef` 首屏快照写法**（后者只在页面尚未打开时有效） |
| 同上 | **完成率/覆盖率的率算法**：`completedRate` 分母 = 已完成+进行中+未开始三者之和（`api-test/backend/.../controller/home/ApiHomeController.java:72-77`）；`scenarioCount` 的 `executedRate`/`passRate` **分母 = total 而不是已执行数**（`:121-128`） | — | 口径未定 | **不收（不抄 MS 的算法）** | — | 不判 | 记此免得实现时照抄：MS 这两处分母不自洽（同名 `passRate` 在卡 2 用「已执行」当分母、在卡 3 用 `total` 当分母）。TP 要自己做一次裁定并把口径写进 `note` 出参，**沿用本仓既有口径**（`apiHome.tsx:38` 的 `rate === null ? "—" : (rate*100).toFixed(1)` 与后端 `HomeFailRateBlock.note` 那句「fake_error/cancelled 不计入分子分母」是同一个精神） |
| 同上 | **首页表格上有一颗开关**：卡 ⑥ 的定时任务状态列是 `el-switch`，关它要二次确认「要关闭这条定时任务吗？」（`home/components/ScheduleTaskList.vue:58-62` → `closeTaskConfirm` `:165-170` → `scheduleDisable` `:175`；文案 `framework/sdk-parent/frontend/src/i18n/lang/zh-CN.js:2180`） | TP 性能首页有「管理定时任务」跳钮（`web/src/pages/performanceHome.tsx:164-167` `nav("/schedules")`），接口首页**没有**定时任务卡 | 缺把手 | 首页定时开关把手 → 号已在台账 C（跟踪首页那条判 D583），**本域不另发号** | — | 不判（跨域） | 台账 C `gap-C-track.md:99` 已把「首页定时开关把手」计 D583（P2）。同一能力不重复计号 —— 做的时候一处实现（建议做成共享的「行内定时开关 + 二次确认」件，三张首页共用），号仍归 C |
| 同上 | 顶部**版本选择器**（`ApiHome.vue:7-14`，placeholder「默认最新版本」`api-test/.../zh-CN.js:51`） | 有项目级版本轴（`/project-versions`，`web/src/pages/versionView.tsx`） | 已有等价 | 无 | — | — | MS 这颗选择器本身受 `hasLicense()`（`ApiHome.vue:93` `showVersionSelector = hasLicense()`、`:127`），**首页全域唯一一处 license 门**；且各钻取路由都硬填 `versionId='default'`（`ApiHome.vue:151-153`） |
| **N. UI 测试首页** | **无源码可对齐**（见上面的范围声明） | 无 | 两边都无 | **不收** | — | 不判 | 判据：`ui-test/frontend` 无 `src/`；chunk 内路由零 `home`；后端 `HomeController\|HomeService\|HomeVO` 零命中 |
| **O. 性能首页** `#/performance/home`（路由 `performance-test/frontend/src/router/modules/performance.js:14` `redirect`、`:18-20` `name:'performanceHome'`） | **2×2 的最近列表 + 日历，没有任何统计卡**（`PerformanceTestHome.vue:4-19`）：①「测试」最近 5 条（`home/PerformanceTestRecentList.vue:50` → `POST /performance/recent/5`，行点击 `:55-57` → `/performance/test/edit/{id}`）②「报告」最近 5 条（`PerformanceReportRecentList.vue:54`，行点击 `:59-63` → `/performance/report/view/{id}`）③「测试日历」热力图（`MsTestHeatmap`，数据由父页统一取 `GET performance/dashboard/tests` `PerformanceTestHome.vue:55`，**不可点** `:6-8`）④「运行中的任务」（`ScheduleList.vue:55`，行点击 `:60-64` → `/performance/test/edit/{row.resourceId}`，`:11` **`el-switch` 定时开关** → `updateSchedule` `:66`） | `web/src/pages/performanceHome.tsx`（197 行）4 张卡：`perf-home-cases:86`「测试概览」（在用例数 / 回收站 / JMX 导入 三格 `:92-94`）· `perf-home-reports:103`「报告概览与执行日历」（总数 / 近 7 天 + 状态 tag + 28 天日历 `:105-131`）· `perf-home-running-card:150`「运行中任务」· `perf-home-schedules:164`「性能定时任务」（+ `管理定时任务` 跳钮 `:167`） | **卡面 TP 更宽（计数 + 日历 + 状态分布），但一条行级/数字级下钻都没有** | 性能首页补「最近用例 / 最近报告」两条**可点**列表 + 日历格可点 | D618 | P2 | TP 已有日历（`perf-home-calendar` `:127-131`）但整块是 `role="img"`，一天都点不动；MS 的日历同样不可点（`vue-calendar-heatmap` 无 click 绑定）⇒ **日历可点是 TP 自有增强候选而非对齐项**，真正缺的是 MS 有而 TP 无的「最近 5 条直达」。注意 TP 的「运行中任务」卡**恒画一句解释而不是数字**（`running.running` 恒 `None`，后端 `home_services.py:87-92` 自陈「本仓压测在任务体内一次跑完，`perf_run` 落库即终态」）—— 这条诚实形状比 MS 的假数字好，**别为了凑一张卡去造在途态**；D590 落地时这块要一起改 |
| 同上 | 右下整块受 `v-permission="['PROJECT_PERFORMANCE_TEST:READ+SCHEDULE']"`（`PerformanceTestHome.vue:17`） | TP 后端 `perf_home_summary` **`resident=False`**（`backend/app/modules/performance/home_services.py:122-128`，`perm="performance:report:read"`），逐段权限出 `state.reason="no_perm"` + `detail` 点名缺哪位（`PerfHomeSectionState` `:51-56`） | TP 更细 | 无 | — | — | TP 的**逐段降级**（4 段各自 `*Deg`：`performanceHome.tsx:88,105,152,170`）严于 MS 的整块摘除，保持 |
| 同上 | 三态最弱的一页：整页一把 `v-loading`（`PerformanceTestHome.vue:3`）+ 三张表各自 `v-loading`（写法是 `loading = promise`，把 Promise 当布尔用）；**没有 loadError、没有空态插画**（失败与空都是 el-table 默认空表体） | 页级 `perf-home-no-gate`（`:63-68` `EmptyState variant="locked"`）+ 4 段级降级条 | TP 远严于 MS | 无 | — | — | 不判缺口，也**不要为了对齐而回退** |
| **P. 项目首页** `#/project/home`（`project-management/frontend/src/router/modules/project.js:19,22-25`，**路由无 `name`**） | **不是统计页**：一张项目信息卡（`ProjectHome.vue:7-35`：项目名/描述/管理员/创建人/成员数/创建时间）+ 一张**七个入口的宫格**（`:38-134`），每格 `@click="click(path,[perms])"`：成员 `:43`→`/project/member`、组与权限 `:56`、环境 `:69`、文件管理 `:82`、公共脚本 `:96`、日志 `:110`、应用管理 `:123`；`click()` `:177-185` 遍历权限命中即 `push`，全不中则 `this.$warning("无操作权限！")`；成员数本身是链接（`:28`）；编辑钮 `:10` 门 `PROJECT_MANAGER:READ+EDIT` | `web/src/pages/projectHome.tsx`（333 行）4 段：`:194`「近 7 天执行与通过率」· `:237`「近 7 天通过率趋势」· `:262`「最近执行」· `:293`「我最近编辑」；壳 `ph-forbidden-card:160` / `ph-error-card:174` | **两侧语义完全不同**（MS = 设置宫格，TP = 执行概览）。设置面 TP 有独立页（`/projects`、`/settings`、`web/src/layout/navMenu.tsx` 的项目设置分组） | 无 | — | — | TP 的项目首页已有真下钻（`nav` 命中 6 处：`:164` `/projects`、`:177` 重试、`:243`/`:254` `/runs`、`:270` `/scene`、`:308` `/projects`、`:316-318` `nav(EDIT_ROUTES[type]+id)`，`EDIT_ROUTES` `:51`）。**不判缺口**：MS 的「点宫格去设置页」在本仓由侧栏菜单承担，重复一遍是噪音。MS 的 `click()` 用 `$warning('无操作权限！')` 呈现无权限 —— 本仓口径是**不渲染**，严于 MS |
| 同上 | 三态：只有 `v-loading`（`:4`），无失败态、无空态 | 4 段各自 `hint` 写「没取到，不是 0」/「缺 env:group:read」（`:226`、`:229`）；`envCount` 用 `.items.length` 当计数**且有理由**（文件头 `:11-12` 记明这两个端点无分页，`.length` 就是真实计数） | TP 更严 | 无 | — | — | 这是本仓「拿不到总数就不画数字」口径的正面样板，`projectHome.tsx:30` 正确导入 `NO_DATA` |
| **Q. 跟踪首页** `#/track/home` | **7 块，其中 5 块带 `@redirectPage`**（`TrackHome.vue:8` case-count-card / `:11` relevance-case-card / `:17` bug-count-card / `:27` failure-test-case-list / `:43` running-task-list 四组带监听器，`:47` review-list 与 `:21` case-maintenance **不带** ⇒ 那两块本来就点不动）；枚举字典见 §2.2 | `/track` 11 张数据卡 + 1 张锁壳（`web/src/pages/track.tsx:141,169,199,226,250,270,295,317,331,353,381`），11 条独立端点 `Promise.allSettled`（`:86-91`） | 卡面 TP 更多（11 vs 7），**下钻为零**（MS 是 5 块可下钻） | → **台账 C 的 D582（P1）/ D583（P2）**，本域不重复计号 | — | 不判（跨域） | 但**判据要共享**：D582 与 D617 是同一枚零件（首页数字 → 带条件跳列表），**必须一次实现成一份 `web/src/shared/` 里的接参约定**，不能 C 做一份 E 做一份。§2.2 是这条零件的完整映射表，台账 C 引用它 |
| 同上 | 整页受 `hasHomePermission = hasPermission("PROJECT_TRACK_HOME:READ")`，`v-if` 在 `TrackHome.vue:3`（`:80-84`）—— **全站唯一一处「无权限就整页不渲染」**；后端 5 条端点全部 `@RequiresPermissions(PROJECT_TRACK_HOME)`（`test-track/backend/.../controller/TrackController.java:40,71,110,152,158`） | TP 逐段权限（`track.tsx` 走后端 `state.detail` `:37`）+ 整页锁壳 `track-no-gate:118` | 形状不同 | 无 | — | — | TP `track` 域**没有** overview 服务，11 条各自独立的 `@service`（全在 `backend/app/modules/track/services.py`，perm 一律 `track:read`：`:79`/`:125`/`:164`/`:314`/`:348`/`:386`/`:427`/`:464`/`:505`/`:549`/`:610`）⇒ 「一张首页 = 11 路并发请求」是物理事实。MS 侧对应物只有 5 条端点。**不判为缺口**（逐段降级换来的是单段失败不炸页），但记入 §5 Q17 供性能评审 |
| **R. 系统仪表盘**（MS 无对应页，属 TP 自有） | — | `web/src/pages/systemDashboard.tsx`（42 行，纯壳）委托 `web/src/settings/SystemDashboardTab.tsx`（128 行）→ `GET /system/dashboard`（`backend/app/modules/platform_ops/dashboard_services.py:123-129`，`perm="system:info:read"`，`tool=False`）；3 卡 9 格（`system-dash-assets:82`/`-today:95`/`-channels:108`），唯一交互是刷新钮 `:72` | TP 自有面 | 无 | — | — | MS 无对齐对象；侧栏 `hidden:true`（`web/src/layout/navMenu.tsx:200`）。不判 |

### 1.F 分享（开关 / 有效期 / 口令 / 被分享页的只读形状）

**MS 侧分享的真实形状**（先破除三个常见误解，全部有行号）：

- **MS 没有「分享」这个权限点**：`grep -rn "READ+SHARE"` 全仓（排除 target/node_modules）**零命中**。
  分享钮挂的是**借来的导出权限** —— 压测报告 `PerformanceReportView.vue:31`
  `v-permission="['PROJECT_PERFORMANCE_TEST:READ+EXPORT']"`、计划报告
  `TestPlanReportButtons.vue:47`、UI 报告 `test-track/.../ui/ApiReportViewHeader.vue:40`，
  外加一句 `:disabled="!isTestManagerOrTestUser"`（`TestPlanReportButtons.vue:23`）。
- **MS 分享没有口令、没有吊销、没有范围**：popover 里只有三样 —— 链接文本 `:6`、只读的红色「有效期」
  `:8-12`、「复制」按钮 `:10-18`。有效期不在分享弹窗里选，而是**项目应用配置**里配死的
  （`ProjectApplicationType.java:10,14,78,82` 定义 `API_SHARE_REPORT_TIME` / `PERFORMANCE_SHARE_REPORT_TIME`，
  编辑器 `menu/appmanage/TimingItem.vue`（数量下拉 `:99-104` = 1..31，单位下拉默认 `:74-84` = D/M/Y），
  接线 `menu/appmanage/AppManage.vue`（四处分享时间：跟踪 `:82-90` / 接口 `:183-191` / UI `:319` /
  性能 `:396`；单位下拉在 AppManage 里被覆盖成 **H/D/M/Y** `applyUnitOptions:659-664`），
  默认 `24H` `SystemProjectService.java:342-351`）。
- **过期 = 删行 + 抛错**，不是标记：`BaseShareInfoService.java:97-102`（`millisCheck` 里
  `shareInfoMapper.deleteByPrimaryKey(...)` 然后 `MSException.throwException("connection_expired")`）。
  匿名可达由 Shiro 通配放行 —— `FilterChainUtils.java:62` `"/share/**" → "anon"`（同文件 `:55-68` 一整片），
  **没有** `@ShareResource` 注解、**没有**分享拦截器。

**TP 侧形状**：`web/src/ui/ShareButton.tsx`（94 行）+ `web/src/api/share.ts` + 公开页
`web/src/pages/shareView.tsx`（226 行，路由 `/share/:token` `web/src/app.tsx:321-325`）+
后端 4 个 `@service`（`backend/app/modules/share/services.py:101-105,139-143,157-161,174-178`）+
公开路由 `routes.py:19-25`（**不挂 `get_user_dep`**）。4 个落点：`api.tsx:1903`（api_doc）/
`performanceReport.tsx:214`（perf_report）/ `planReportDetail.tsx:278`（plan_report）/
`reportDetail.tsx:728`（report），每处都在 `can(perms,"share:link:create")` 之后。

> **口径先说死**：这一节里 TP 多于 MS 的部分（口令 / 到期时间可选 / 吊销 / 访问量 / 逐链接列表）
> 与 MS 少于 TP 的部分（无有效期选择、无吊销、无口令）**都是 TP 更严**。
> 下面凡是「MS 有 TP 无」才计号；凡「TP 有 MS 无」一律写「不要为了对齐而回退」。

| MS 页面/页签 | MS 上的动作（按钮级，逐个列） | TestPilot 对应页 | 现状 | 缺口 | D 号 | 优先级 | 备注 |
|---|---|---|---|---|---|---|---|
| **S. 分享入口（跨 4 类对象）** | 分享 popover：显示链接 + 只读有效期 + `复制`（4 处形状一致，见上） | `ShareButton` 弹窗（`share-open` `:56` → `share-create` `:67`） | 已有，且 TP 多口令 + 到期 + 列表 + 吊销 | 无 | — | — | **不要为了对齐而回退**：MS 的「有效期由项目配置统一决定、界面上只读」确实比 TP 的「每次自己填 `datetime-local`」更不容易误操作，但反过来 TP 的可选到期是 MS 做不到的粒度。**两全的做法**（记在这里免得实现时重新论证）：保留可选到期，但在输入框旁把项目默认值当 placeholder 给出 —— 前提是 TP 有「项目默认分享有效期」这个字段，**目前没有**（`share.enable` 是布尔开关，`project_settings/models.py:35`；`ShareCreateIn.expires_at` 无上限校验 `schemas.py:17-23`）→ 所以「项目默认有效期 / 最长有效期」是真缺口，见下一行 |
| 同上 | 有效期由项目应用配置统一设定并可改：`数量 × 单位` 两枚下拉（数量 1..31 `TimingItem.vue:99-104`；单位默认 D/M/Y `:74-84`，在 `AppManage.vue:659-664` 被覆盖成 **H/D/M/Y**）⇒ 实际可表达 `1H`…`31Y`，**不是四档单选**；**关掉分享总开关是刻意 no-op**（`AppManage.vue:769-781`，注释原话「分享报告时，关闭开关后不做操作」，免得重开时丢配置） | 只有布尔开关 `share.enable`（`project_settings/models.py:35`，`协作` 分组）；**无时长档位、无上限** | 缺「治理位」：谁都能建一条**永不过期**的公开链接 | **已有（commit dac47fe）**：`share_expire_max_days=31`（config，依据 MS 数量上限 31）；`share_link_create` 留空按上限兜底、超上限夹到上限（不报错）；弹窗 placeholder 说出留空后果、成功提示念落库到期、列表旧链接不再写「永不过期」。**未按原落法去 `project_settings` 加 `share.expire_option`**——那张表是布尔开关表（只有 `enabled: bool`），塞时长策略要改表结构 = 破坏性迁移，改走配置项零迁移，「服务端强校验、不信任前端」照做 | D619 | **P1** | 这是本域唯一一条**安全类**缺口，判 P1 的根据：`schemas.py:24` 的 `expires_at` 只有一个「晚于现在」的服务端校验（`services.py:111-112`），**没有上限**，前端 `ShareButton.tsx:65` 还允许留空 = 永久。MS 至少把上限收在项目配置里（新项目自动写 `24H`，`system-setting/backend/.../SystemProjectService.java:342-350` 一次写跟踪/性能/接口/UI 四种分享时间）。落法：`project_settings` 加 `share.expire_option`（复用现成开关表结构）→ `share_link_create` 服务端夹逼（不信任前端）→ 弹窗把默认值当 placeholder。**注意别顺手做「关开关即批量吊销」**：`services.py:118-125` 明确裁定「只拦新建，已发的链接照常解析」，这条口径是对的（关开关的人往往不是发链接的人，静默吊销别人发出去的东西更糟），改它要业主另判 |
| 同上 | **分享没有任何独立权限位**（借 `READ+EXPORT`） | 有独立位：`share:link:read` / `share:link:create`（`services.py:102,140`） | TP 更细 | 无 | — | — | 不判缺口。**但有一条要报**：`_out()`（`services.py:92-100`）把 `token` 与 `share_path` **原文**返回给任何持 `share:link:read` 的人 ⇒ 「只读权限」实际等于「能拿到全部活着的公开 URL」，包括别人建的。要么把 `share_path` 只在 `create` 返回、`list` 里抹掉（推荐，改动最小），要么在权限描述里写清这件事。**这是产品/安全裁定，不在本台账自行拍板** → §5 Q18 |
| **T. 分享的覆盖面** | 5 类：接口文档单条（`ApiInformation.vue:288` `shareType='Single'`）/ 接口文档批量（`ApiDocumentAnchor.vue:480` `='Batch'`，**整块 `v-xpack` 门** `:74,:158`）/ 计划报告（`TestPlanReportButtons.vue:113` `PLAN_REPORT`、`:116` `PLAN_DB_REPORT`）/ 接口用例报告（`api-test/.../ApiReportViewHeader.vue:237` `API_REPORT`）/ 压测报告（`PerformanceReportView.vue:411` `PERFORMANCE_REPORT`）。**另有第 6 个值 `UI_REPORT`（`test-track/.../ui/ApiReportViewHeader.vue:235`）在后端没有消费者**（枚举 `ShareType.java:3-7` 只有 5 值：`Single,Batch,PLAN_REPORT,PLAN_DB_REPORT,API_REPORT`） | 4 类：`api_doc` / `report` / `plan_report` / `perf_report`（`ShareButton` 的 `targetType` 联合类型 `:17`；后端白名单 `_TARGET_PATTERN` `schemas.py:8`） | 4 vs 5（去掉企业版批量 = MS 社区版 4 类，**正好对齐**） | 无 | — | — | 「批量分享接口文档」= `MxApiDocumentBatchShare`，`v-xpack`（`ApiDocumentAnchor.vue:74,158`）⇒ **裁定 2（企业版一律不做）**，不占号。UI 报告的分享：前端发了 `UI_REPORT`、后端枚举里没有 ⇒ MS 自己这条是**断头路**（§5 Q19），TP 的 UI 报告（`/ui-reports`）**没有分享入口**，不判为缺口（对齐对象本身是坏的） |
| **U. 被分享页（匿名页）** | 复用同一渲染树，靠 `isShare` / `isTemplate` / `isDb` 三个开关在 **140+ 个叶子位置**逐个摘按钮/摘列（举例：`ApiReportViewHeader.vue:16`、`RequestResult.vue:215`、`FunctionalCases.vue:17-26`、`LoadCaseReportView.vue:151`、`api/performance.js:105-107`）；语言存在分享行里（`ShareInfo.java:19` `lang`，写入 `TestPlanReportButtons.vue:117`）⇒ **分享链接的界面语言由分享人锁定** | `shareView.tsx`：4 类各写一个 Body（`:218` report / `:219` plan_report / `:220` perf_report / `:221` api_doc），**不是**复用主渲染树 | 形状完全不同（MS = 同树开关瘦身，TP = 独立薄页） | 无 | — | — | TP 的独立薄页**更安全**（主页面里那些 `can()` 分支不可能泄漏到分享页），也意味着 MS 的「被分享页也长得一样」在本仓是**刻意不同** —— 不要为了对齐去复用主页面。语言锁定这条 TP 无对应物（全站中文，无 i18n 切换）→ 不判 |
| 同上 | 匿名端点是**裸的**：`performance-test/.../ShareController.java:63-66,148-151,178-181,183-210` 全部 `@GetMapping` 无权限注解，`test-track/.../ShareController.java:69-80` 直接 `runAsUser("admin")` 取数 | `routes.py:19-25` 公开 `GET /share/{token}`；`resolve_share`（`services.py:195-204`）自己判 404 / 410 / 401（口令） | 同类设计 | 无 | — | — | 但 `resolve_share` 的性能与面**比 MS 更收敛**（一次请求返回一个裁剪过的 payload，而不是让匿名页自己再打 5 个 mirror 接口）。**记一条待办给 §5**：`resolve_share` 每次访问 `link.view_count += 1` 并 `commit()`（`:252-254`）⇒ 匿名页可对分享表造成**写放大**，且没有频控/防猜（token 是 `secrets.token_urlsafe(24)` = 32 字节熵，猜不可行，但**刷**可行）。属加固不属对齐 |
| 同上 | 被分享页**能导出/下载**（文档导出 HTML 走企业版 `ApiDocumentAnchor.vue:164`，单条导出不设门 `ApiInformation.vue:11`） | 被分享页**只有读**，`grep -E '下载\|导出' web/src/pages/shareView.tsx` **零命中** | 缺导出 | **不收** | — | 不判 | 匿名页给导出 = 把「发出去的内容」变成可再分发的文件，风险大于收益；MS 那条恰好是**企业版功能**（裁定 2）与不设门的历史遗留，不是要追平的能力 |
| **V. 分享管理面** | **不存在**：MS 没有任何「我发出的分享 / 全部吊销」界面。撤销只能靠改项目配置缩短有效期，或等它过期被删行（`BaseShareInfoService.java:97-102`） | 只有**逐对象**的小列表（`ShareButton.tsx:71-89` 弹窗内那张表，`shareApi.list` 恒带 `target_type`+`target_id` `web/src/api/share.ts:31-33`）；**侧栏没有「分享」叶子**（`grep 分享 web/src/layout/navMenu.tsx` 零命中） | 两侧都没有全局面；**但 TP 后端已经做完** | 分享链接管理页（我发出的 / 全部有效链接 / 一键吊销） | D620 | P2 | 后端**零改动**：`share_link_list`（`services.py:139-156`）**已经支持只按 `project_id` 过滤的全项目列表**（`target_type` / `target_id` 都是可选 `:148-152`），前端只是每次都把两个参数填满 ⇒ 白建的能力。这条是纯「后端做完了界面没把手」，与 D613 同类。注意做的时候：**禁 `BulkBar`**（`product.contract`），吊销走行内 ⋮；空态用 `EmptyState`（说明「还没有人分享过东西」）。**已有（commit ed842cd）**：分享管理页落地——`pages/shareManage.tsx`（全项目列表 + 吊销把手 + 三态诚实）+ `api/share.ts` 加 `listAll` + 路由 `/share-manage` + 执行中心菜单叶子（挂 `share.enable`）+ 8 测试全过；空态不摆「去创建」假门（基线 59→60，同 RelationGraphDrawer 先例） |
| 同上 | 弹窗里读失败 = 表格空（el-table 默认空态） | `ShareButton.tsx:28-31` `load()` 的 `catch { setLinks([]) }` **把「没权限/服务挂了」吞成「还没有分享链接」** | **本仓口径违规** | 修口径（随 D620 一起落，不另计号） | 随 D620 | **P1**。**已有（commit ed842cd）**：改为 `null`=没取到 + `loadErr` 说出失败 + 重试把手；`[]`=真没有 | 违反 `CLAUDE.md`「『加载失败』和『没权限』是两句不同的话」与三态不混用。同一文件里另一处：`:79` 的过期列直接画 `r.expires_at` **原始 ISO 串**（应过 `shared/timefmt.ts`），`:78` 无密码画 `—` 而 `:81` 状态列永远有值 —— 前者是对的，后者是 `datetime-local` 留空 = 永久（`?? "永不过期"` 文案没问题）。**这类修口径的活不占 D 号**（§4 K2 汇总） |
| **W. 批量分享 / 快照语义** | 批量分享的**筛选快照在创建时物化**（`ShareInfoService.java:542-562` 把当时命中的 id 列表写进 `customData`，`:570-573` 逐个建）；重复生成**复用已有链接**（`BaseShareInfoService.java:41-48` `generateShareInfo` 先查后建） | 每条链接 = 单个 `target_id`，无快照概念；重复点「创建链接」**每次都新建一条** | 语义不同 | 无 | — | — | MS 的 `Batch` 分享是企业版（`v-xpack`）⇒ 裁定 2 不做，所以「快照」这条也无对象。「重复创建是否复用」两派都合理（复用 = 链接稳定；不复用 = 可分别吊销），TP 现在的行为可解释、不算缺口，记 §5 Q20 免得被当成 bug 报 |
| **X. 被分享的性能报告内容** | 被分享页与登录页同构 ⇒ 7 页签全在（概览 6 图 + 明细 + 请求统计 + 错误日志 + 日志 + 监控 + 配置） | `shareView.tsx:87-125` `PerfReportBody`：9 项 `Descriptions` + 错误信息 Alert + **每秒采样表**（`pagination={false}`，`:112-116`） | **后端发了、前端没画**：`resolve_share` 的 `perf_report` 载荷里明确有 `p50_ms/p90_ms/p95_ms/p99_ms` 与全量 `samples`（`services.py:229-247`），而 `PerfReportBody` **一个分位数都没画**（`grep p50\|p90\|p99 shareView.tsx` = 0 命中） | **已有（commit d4afe87）**：分享页补 P50/P90/P95/P99 + min/max 与纯 SVG 每秒 RPS 柱图；`resolve_share` 载荷补 `samples_enough`，样本不足时画诚实话不画占位 0。图件**没有**复用 D590 的组件——分享页是站外薄页，拉页面组件会把登录态依赖带进匿名页，故零依赖重画 | D621 | P2 | 后果很具体：拿到压测分享链接的人看不到 P90/P99，而那是压测报告的**主判据**。「无图」这条我核对过 `shareView.tsx` 全文：`grep -c "<svg"` = 0。**但**这也意味着「分享页有图」当前**不是回归**、是补齐 ⇒ 判 P2 不判 P1。**已有（commit d4afe87）**：`shareView.test.tsx` 从 6 条涨到 10 条——`perf_report` 分支此前**零测试**，这次一并补上（分位上屏 / RPS 曲线 / 样本不足 / 按 type 分支）；写「样本不足」那条时测试抓到一个真 bug：分位格换了诚实话、平均耗时格却仍在画 `avg_ms=0`，同一张表两种口径打架，已修。另：`shareView.tsx` **全篇 `grep EmptyState` = 0**（`:216` 用骨架、`:198-199` 用 `Alert`），在站外的东西不受三态系统管，可接受；但 `:221` 的 api_doc 分支写的是 `data && definition`（按数据形状分支，不按 `data.type`），与另外三条不一致 —— 形状巧合，改成按 type 分支更稳（随本条一起清） |
| 同上 | 被分享页的**只读形状靠 140+ 处 `isShare` 开关**，漏一处就把按钮漏给匿名者 | 独立薄页 ⇒ 物理上无按钮可漏 | TP 结构性更安全 | 无 | — | — | 不判缺口，**且要把这条写进设计说明**：本仓分享页「另起一页」不是偷懒，是消灭了「140 个开关各人对齐」这类债。MS 侧最恶劣的对照物：`test-track/.../ShareController.java:69-80` 用 `runAsUser("admin")` 取数 —— 权限模型在分享路径上是**整体失效**的 |

## 2. 专项

### 2.1 性能报告图表全集（逐图 × 逐指标 × 阈值线）

**先把三条会决定结论的前提钉死**（都实测过，不是印象）：

1. **MS 的「概览」不是 6 张图，是 6 个数字 + 2 张图。**
   `TestOverview.vue:5-59` 是 6 张 `el-card` 数字卡（Max Users `VU` / Avg.Transactions `TPS` /
   Errors `%` / Avg.ResponseTime `s` / 90% ResponseTime `s` / Avg.Bandwidth `KiB/s`），
   `:62` 与 `:65` 才是两张 `ms-chart`（Load 双 Y 轴：User `:208` + Transactions/s `:216`；
   Response Time `:302`）。**§1.B:96 把这里写成「6 张图」是漂移**（我没权限改 §1.B，已记 §5 Q21）。
   「8 张可配曲线」在**明细页签** `TestDetails.vue`：`checkList` 的 8 个键 =
   ActiveThreads / Transactions / ResponseTime / ResponseTimePercentiles / ResponseCode / Errors /
   Latency / BytesThroughput，每张标题处 `select_all` `:15` / `unselect_all` `:19` / 逐序列
   `el-checkbox` `:31` / `set_default` `:6`。
2. **「阈值线 / 达标线」这个功能在 MS v2.10 里根本不存在。**
   证据三条，全仓实测：`grep -rn "阈值" --include=*.vue --include=*.js --include=*.java`（排除
   node_modules/target）只命中 `framework/sdk-parent/sdk/.../NodeTreeService.java:367`（模块树 `pos`
   重排的注释，与压测无关）；`performance-test/backend` 里 `grep -i threshold` **零命中**；
   i18n 词表里 `阈值` 零命中。⇒ **任何「P90 参考线 / 达标判定」都是 TP 自有增强，不是对齐项**，
   写进 §3 时必须这么标（§1.B:136 那条 D590 备注里写的「含 P90 参考线」按此重新定性：
   它是**顺手加的好东西**，不是「MS 有我们没有」的缺口，别拿它当判 P1 的理由）。
3. **TP 画不出某些图不是前端偷懒，是库里没有那一列。**
   `PerfRunSample` 全列（`backend/app/modules/performance/models.py:121-135`）=
   `run_id` / `second` / `requests` / `success` / `failed` / `error` / `rps` / `avg_ms`，
   唯一约束 `(run_id, second)`。`PerfRun`（`:96-121`）有 `concurrency`（**计划值**，非逐秒实测）与
   `min/max/p50/p90/p95/p99_ms`（**整场一个值**，非逐秒），**没有** 逐秒活跃线程、**没有** 收发字节、
   **没有** latency/connect 拆分、**没有** 按请求（label）维度、**没有** 响应码分布、**没有** 百分位序列。
   采样写入点 `services.py:499`。⇒ 下表的「数据源」列是**硬约束**，不是待议项。

**逐图矩阵**（MS 图/指标 → TP 能不能画 → 差什么）：

| MS 图或指标（含出在哪） | MS 数据源 | TP 现在有没有 | TP 能不能画（判据 = 库里有没有列） | 归号 |
|---|---|---|---|---|
| 数字卡 Max Users（`VU`）`TestOverview.vue:5-13` | 报告 `maxUsers` | **有**：`perf-report-summary` 的「并发 / 持续」画 `report.concurrency`（`performanceReport.tsx:252`） | 能（已有）。差异：TP 画的是**计划并发**，MS 画的是 JMeter 实测峰值线程 | — |
| 数字卡 Avg.Transactions（`TPS`）`:16-22` | `avgTransactions` | **有**：`RPS` 统计 `:248` | 能（已有，`PerfRun.rps`） | — |
| 数字卡 Errors（`%`）`:25-30` | `errors` | **有**：`错误率` `:249` | 能（已有） | — |
| 数字卡 Avg.ResponseTime（`s`）`:34-39` | `avgResponseTime` | **有**：`平均耗时` `:250`（单位 `ms`） | 能（已有）。单位口径差异要显式：TP 用 ms、MS 用 s —— **单位是口径**，别对齐时偷偷换 | — |
| 数字卡 90% ResponseTime（`s`）`:43-48` | `responseTime90` | **有，但不在格子里**：在 `perf-report-percentiles` 那行文字里（`:263-268`，P50/P90/P95/P99 + min/max，且 `samples_enough=false` 时改说「样本不足」） | 能（已有，且 TP 的「样本不足」分支严于 MS：MS 在非 Completed/Running 状态把 6 个数字**全部强制显示 `'0'`**，`TestOverview.vue:535-545` —— 那是本仓口径明令禁止的「拿不到就画 0」） | — |
| 数字卡 Avg.Bandwidth（`KiB/s`）`:52-57` | `avgBandwidth`（JTL 字节数） | **无** | **画不出**：`perf_run_sample` 无 received/sent 字节列，`perf_run` 也没有 | 不判（数据源不存在；要做得先在采样循环里累计 `Content-Length`，属引擎改造，不是报告面） |
| 图 Load（User + Transactions/s 双轴）`:62`，轴 `:208`/`:216` | JTL 逐样本 | **半有**：TP 只有「每秒 RPS」手写 SVG 柱图一张（`performanceReport.tsx:48-71`，`perf-rps-chart`） | **RPS 轴能画（已画）；活跃线程轴画不出**（无逐秒线程数列）。⇒ 这张图的 TP 版 = 「每秒 RPS + 每秒错误/失败叠加」，是**另一张图**，不是 MS 那张的复刻 | D590（P1，已发） |
| 图 Response Time `:65`，轴 `:302` | JTL 逐样本 latency/response | **无** | **能画**：`perf_run_sample.avg_ms` 逐秒就是响应时间序列（只能画均值线，画不出逐请求散点） | D590 |
| 明细图 ActiveThreads（8 图之一，`TestDetails.vue:24`） | JTL `allActiveThreads` | 无 | **画不出**（无逐秒活跃线程列）。除非引擎在每秒桶里记当前在途请求数 —— 那是一列的事，但属**引擎 + 迁移**，不属报告面 | 不判（要业主先判要不要给 `perf_run_sample` 加列） |
| 明细图 Transactions `:51` | JTL `count` | 有（RPS 图） | 能（已有） | — |
| 明细图 ResponseTime `:79` | JTL `total` | 无 | 能（逐秒 `avg_ms`） | D590 |
| 明细图 ResponseTimePercentiles `:106` | JTL 逐秒百分位 | 无（只有整场一个 P50/P90/P95/P99 值） | **画不出逐秒百分位**：要逐秒百分位必须在每秒桶里存分位数或存全部样本。⇒ 诚实做法：画「整场 P90 一条**水平参考线**」压在逐秒均值曲线上，并在图注里写清「线是整场值，不是逐秒值」。**这条就是第 2 条前提说的 TP 自有增强，必须这样标注，不许写成「对齐 MS」** | D590 附带（增强，不单独计号） |
| 明细图 ResponseCode `:134` | JTL `responseCode` | 无 | **画不出**：无响应码列（`PerfRunSample` 只有 `failed`=断言失败 / `error`=请求异常 两计数）。与 D592 的「失败原因聚合」同源 —— **要响应码就先有错误明细落库**，两件事共用一次落库改造 | D592（P1，已发） |
| 明细图 Errors `:16x` | JTL `success=false` | **半有**：错误分布只有两个桶（`report_services.py:160-166`，`kind: Literal["failed","error"]` `:48`），是**条形不是曲线** | 逐秒错误率曲线**能画**（`(failed+error)/requests`，`PerfReportPoint` 四列都在，`report_services.py:54-63`） | D590 |
| 明细图 Latency `:19x` | JTL `lbrc`（connect）vs `t`（total） | 无 | **画不出**：只存 `avg_ms`（总耗时），没有连接耗时拆分 | 不判（同 Bandwidth，数据源缺失） |
| 明细图 BytesThroughput | JTL 字节 | 无 | **画不出**（同上） | 不判 |
| 逐序列 checkbox + `select_all`/`unselect_all`/`set_default` | — | 无（图不可配） | 能，但**前提是先有多序列**（多序列 = 按请求维度），所以它依赖 D592 而不是依赖前端 | 随 D590（§1.B:137 已计「不另计号」） |
| 请求统计表 14 列（`RequestStatistics.vue:13-123`）+ `downloadStatExcel` `:156` | JTL 按 label 聚合 | 无（只有按秒的采样表 `performanceReport.tsx:186-193`） | **画不出**：无 label 维度。这一条是 §1.B:138 判 D592 为 P1 的同一件事 | D592 |
| 错误日志 7 段（`ErrorLog.vue:3` Errors / `:36` Top 5 / `:49,61,73,85,97` **#1–#5 明细**） | JTL 错误分组 | 无（错误分布只有 2 桶） | **画不出**：需要**错误文本落库**（现在只有计数）。**同时**：§1.B:101 写「四段」，源码是 **7 段**（Top5 之后是 #1…#5 五段，不是两段）→ §5 Q22 | D592 |
| 对比三卡（`OverviewCompareCard` 8 列 / `LoadCompareCard` 曲线叠加 / `ResponseTimeCompareCard` 曲线叠加） | 两份报告 | 只有 11 个数字并排（`performanceReports.tsx:125-174`） | **能画**：两条时间轴的 RPS 与逐秒均值曲线，数据现成（`perf_run_sample`）；**但「Load 叠加」里的活跃线程那半画不出** | D603（P1，已发） |
| 监控详情（`MonitorCard.vue:4-27` 实例下拉 + `checkOptions` 复选 + 一表） | **Prometheus**（外部数据源） | 无 | 裁定 1 不做（第三方数据源一律不做） | 不判 |

**逐指标小结（写给做 D590 的人，免得又来回问）**：
`perf_run_sample` 现成能喂出的曲线只有 **4 条** —— 每秒 RPS（已画）、每秒请求数（已画 D590）、
每秒错误率 `(failed+error)/requests`、每秒平均响应 `avg_ms`。
再想要第 5 条（活跃并发 / 字节 / 响应码 / 逐请求维度）都必须先动库表或引擎。
所以「6→1」这条缺口的**诚实上限是 1→4**，不是 1→6：
把这句写进任务卡，否则做完会被评审判「还是不齐」。（`§1.B:136` 的 D590 描述「补齐活跃并发 / 错误率 /
响应时间 三条曲线」中「活跃并发」一条按本表订正为**做不出**，已记 §5 Q23。）

### 2.2 首页卡片下钻映射表（台账 C 已把跟踪首页零跳转判 P1，本域同口径量）

**为什么这是一节而不是一行**：MS 首页的产品价值**全在「点数字 → 带着条件落到列表」**，
而这个能力在 TP 是**整域为零**（四张首页 + 工作台，`grep -c 'to={'` 全为 0，见 §1.E）。
但「加个 `onClick` 跳过去」在这个仓库里会直接踩坑，所以先把三件事实与一张映射表写全，
让台账 C 的 D582、台账 B 的下钻与本域的 D617 **共用一份实现**。

#### 事实一：MS 的下钻是一套**枚举协议**，不是搜索字段名

MS 发卡的地方 `$emit('redirectPage', page, type, selectType, projectId)`，
总线拼 URL 时把 `selectType` 塞进查询参数 `dataSelectRange`；接收方列表页在
`getData()` 里 **`switch (dataSelectRange)` 硬编码回灌筛选条件**。
两端都是硬编码枚举 —— 所以**必须逐值抄映射，不能靠猜字段名**。
发射侧：`ApiHome.vue:145-196`（4 值）、`TrackHome.vue:92-148`（5 值），两条都
`window.open(home.href,'_blank')`（`ApiHome.vue:194` / `TrackHome.vue:148`）。
接收侧字典（**这张表就是「点哪里应该筛出什么」的唯一权威清单**）：

| 接收列表页 | `switch` 位置 | 合法枚举值（逐值） |
|---|---|---|
| 接口定义 `ApiList.vue` | `:756-786`（入口 `:1148-1172`，且 `:1156` 要求 `dataType==='api'`） | `thisWeekCount` / `covered` / `notCovered` / `Completed` / `Underway` / `Prepare`（+ 四协议后缀变体，发端见 `ApiDashboard.vue:57,77,96,114,147,166,185,204`） |
| 接口用例 `ApiCaseSimpleList.vue` | `:847-868` + `:1284-1300` | `createdInWeek` / `fakeErrorCount` / `coveredTestCase` / `notCoveredTestCase` / `executedCount` / `unexecuteCount` / `executionPassCount` / `executionFailedCount` |
| 场景 `ApiScenarioList.vue` | `:912-937` + `:1408-1421` | 同上，但**拼写不同**：`unExecuteCount`（大写 E）、`executionPassCount` / `executionFailedCount` |
| 接口报告 `ApiReportList.vue` | `:349-359`（门 `:345-348`） | `scheduleExecutionPassCount` / `scheduleExecutionFailedCount` |
| 功能用例 `TestCaseList.vue` | `:820-846`（+`:780-783`，单条 `single:{id}` `:817-819`） | `thisWeekCount` / `thisWeekRelevanceCount` / `uncoverage` / `coverage` / `notReviewed` / `reviewed` / `reviewSuccess` / `reviewFail` / `single:<id>` |
| 缺陷 `IssueList.vue` | `:468-479`（+`:302-305`） | `unresolved` / `processed` / `close`…（以该 switch 为准） |
| 工作台里的那一份 | `CaseTableList.vue:684-688` | 同一批值的**复制品**（MS 自己两份，改一处漏一处） |

**两条查证结果要写死**（免得后人以为漏抄）：`handleAll` 与 `thisWeekSuccessRate`
在 v2.10 全仓 **grep 零命中**（`performance-test/frontend/pom.xml:21` 确认版本 = 2.10）——
它们是更高版本才有的值，**不要照别的版本的帖子抄进来**。

#### 事实二：TP 侧有三种「接 URL 参数」的既有写法，其中两种在多页签壳里会静默失效

`web/src/layout/TabPanes.tsx` 给每个页签冻结自己的 LocationContext：
`usePaneLocation()` 返回 `{ …, key: loc.pathname }`（`:64-69`，注释原话
「pane 的 key 用 pathname，**同一页不同查询串视为同一页**」），`Pane` 用
`UNSAFE_LocationContext.Provider` 包住子树（`:36`）+ `useRoutes(routes, pane)`（`:31`）。
后果：**目标页已经开着时，再推一条同 pathname 不同 query 的地址，页面不会重挂载**。
三种写法的高下立判：

| 写法 | 出处 | 行为 | 能不能给 D617/D582 用 |
|---|---|---|---|
| **A. 首屏快照**（`useRef(sp.get(...))` 读一次进 state） | `pages/uiCases.tsx` 的 `bootSuiteRef = useRef<string | null>(sp.get("suite"))` 那一行（找 `grep -n "bootSuiteRef = useRef" web/src/pages/uiCases.tsx`），回写镜像是同文件里那句 `useEffect` + `setSp((prev) => …)`；写入方 `pages/uiSuites.tsx:74` | 只在**页面尚未打开**时生效；页签已开着时点第二次带不同参数 → **静默不变** | **不能用**（这是最容易误用的写法，因为它在「第一次跳」时是好的） |
| **B. URL 当唯一主人**（URL 是 state 本身，每次变化都重算筛选） | `pages/uiReports.tsx:332-348`（读 `sp.get("since")` `:336`） | 两种进入方式都对 | **唯一可用写法** |
| **C. 只写不读的死路** | `pages/reports.tsx:295-299` 读 `subject_type`（`:297`），但全仓**没有任何写入方**（grep 零命中） | 永远读到空 | 反面教材：说明「加了读端没加写端」在本仓是真的会烂在那儿 |

另有一条已记账的现状：`pages/apiCases.tsx` 的 `useSearchParams` / `useParams` /
`location.search` **三项全零**（实测 `grep -c` = 0），并且这条已被
`web/src/shared/subjectRoute.ts:38-40` 明文写成 NEEDS SHARED
（注释原话「用例级深链不存在，编一个就是撒谎」，且 `ROUTE_BY_SUBJECT.api_case = null`）。
⇒ **D617 的硬前置就是给 `apiCases.tsx` 加参数入口**，那本来就是被点名要的活。

#### 事实三：零件已经造好，只是没接

`web/src/ui/StatBlock.tsx:33` 有 `to?: string`，实现是完整的：`role="button"` +
`tabIndex` + `data-drilldown="true"` + `onClick={() => navigate(to)}` + Enter/Space 键
（`:95-110`），注释还写明「不传 = 纯展示，与加这个 prop 之前逐字节相同」。
而 `grep -c 'to={'` 在 `apiHome.tsx` / `performanceHome.tsx` / `projectHome.tsx` /
`track.tsx` / `workbench.tsx` / `systemDashboard.tsx` / `settings/SystemDashboardTab.tsx`
**七个文件全部为 0** ⇒ 下钻能力**已交付、零使用**。这是本域最典型的「后端/零件做完了界面没把手」。

#### 映射表（TP 首页每一格 → 该跳哪儿 → 目标页现在认不认参数）

「目标认参」列 = 该页当前实际读取的 `sp.get(...)` 键（实测逐页 grep）：

| TP 首页/格（testid） | 该跳的落点 | 目标页现有参数 | 现在能不能跳过去就带条件 | 备注（对齐 MS 的哪个枚举） |
|---|---|---|---|---|
| `apihome-counts-strip`（`apiHome.tsx:111`）三格：接口 / 用例 / 场景数 | `/api`（定义列表）/ `/api-cases` / `/scene`（三条都是 `app.tsx` 在册路由 `:153,156,208`） | `api.tsx` 只认 `?def=<id>`（深链定位，`shared/subjectRoute.ts:33-34`）；`apiCases.tsx` **零**；`scenes.tsx` 只认 `?detail=<id>`（`:422`，预览抽屉开关）与 `?version_id=`（`:440`） | **不能**（只能落到「无条件全量」，等于白跳一步） | MS 侧对应 `thisWeekCount` / `covered` / `notCovered` 等 6–8 值 |
| `apihome-recent`（`:142`）「最近更新」空态把手 | `nav("/api")` `:157` | 同上 | 已经是把手，但**不带条件** | — |
| `apihome-failrate`（`:184`）失败率格 | 应落 `/runs` 或 `/reports` 带「窗口内失败」 | `runs.tsx` 只认 `?run=<id>`（`:205`） | **不能** | TP 自有卡，MS 无对应枚举 → 落什么口径要先定，别顺手画个点了白点的格 |
| `perf-home-cases`（`performanceHome.tsx:92-94`）三格 | `/performance-cases`（回收站格应带 `?recycled=1`） | `performanceCases.tsx` 只认 `?version_id=`（`:303`） | **不能** | 无 MS 对应枚举（MS 性能首页是最近列表不是计数卡）→ 属 TP 自有增强，但**「点回收站数字却落到非回收站列表」是误导**，要么带条件要么不给 `to` |
| `perf-home-reports`（`:103`）总数 / 近 7 天 / 状态 tag | `/performance-reports`（带时间窗与状态） | `performanceReports.tsx` **零** | **不能** | 对齐 MS 报告列表的 6 项条件（D602 的前置之一） |
| `perf-home-calendar`（`:127-131`）日历格 | `/performance-reports?since=YYYY-MM-DD` | 零 | **不能** | 写法直接抄 `uiReports.tsx:332-348`（现成的 `since` 语义，连参数名都能同名） |
| `perf-home-schedules` → `perf-home-goto-schedules`（`:167`） | `nav("/schedules")` | 路由存在 | **能**（这是四张首页**唯一**一条真把手，但它不带条件，只是换页） | — |
| `track` 11 张卡（`tk-bug:141` / `tk-relevance:169` / `tk-failed:199` / `tk-prio:226` / `tk-coverage:250` / `tk-owner:270` 等） | `/functional/cases`、`/defects`、`/plans`、`/reviews` | `functionalCases.tsx` 只认 `?version_id=`（`:511-513`，注释自陈「URL 只做进场口径」）；`defects.tsx` 只认 `?detail=<id>`（`:399-402`，是**详情抽屉**开关不是筛选）；`plans.tsx` **零** | **不能** | **归台账 C 的 D582**（`gap-C-track.md:98,234`），本表只提供字典与写法结论，不重复计号 |
| `projectHome` 4 段（`:194`/`:237`/`:262`/`:293`） | `/runs`、`/scene`、`/projects`、详情路由 | 已有 6 处真 `nav`（`:164,177,243,254,270,308,316-318`） | **能**（这一页是四张首页里唯一「跳转已成型」的） | 不判缺口 |
| 工作台计数格（`workbench.tsx:569-654` 待办、`:656-712` 关注/创建） | `/workbench/todo`、`/workbench/focus`、`/workbench/creation` 及各自的桶 | 三张子页内部是 `Segmented`/`Tabs`（`workbenchTodo.tsx:97-98`），**不读 URL** ⇒ 深链到「待办的缺陷桶」做不到 | **不能** | 这就是 **D611**（首页计数格逐桶可点下钻）；MS 对应物是 `MyDashboardCard.vue:41-90` 那 8 张子卡 `window.open` |

#### 因此 D617 / D582 的实现要求（写死，避免两处各做一份）

1. 枚举词表进 `web/src/shared/`（本仓口径：枚举不在页面各写一份）。
   **注意 `shared/listFilters.ts` 不是它的位置**：该文件 337 行里
   `useSearchParams` / `window.location` / `history.push` **三项零命中**，
   它的 `filterQuery()`（`:120-123`）拼的是**发给后端的查询串**，与浏览器地址无关 ——
   塞进去会把两层混成一层（台账 C `gap-C-track.md:98` 建议落在这里，**建议按本条修正**）。
2. 写端统一成一个 `shared/` 里的 helper（拼 `?<key>=<value>`），**禁止各页 `nav('/x?foo=' + …)` 手拼**，
   否则枚举又会散成 MS 那样两份 switch。
3. 读端一律用**写法 B**（URL 为唯一真相），理由见事实二；`shared/deepLink.ts:33-37`
   已经写死「本模块不碰 URL」这条边界，新 helper 不许绕过 `TabPanes` 的冻结去读
   `window.location.search`（那是背景页签跟着当前页签跳舞的物理来源）。
4. 无权限的目标**不给 `to`**（本仓：无权限的把手不渲染，不是点了没反应）。
5. 首批只做「点了真能筛出对的东西」的格：**接口数 / 用例数 / 场景数**（3 格）+
   工作台待办 8 桶（D611）。**明确不做**：MS 的「按协议拆覆盖率」8 条链接
   （TP 报告面没有协议维度的覆盖率数据；且台账 B 已把协议维度占为 **D511（P2）**，
   此处**不重复计号、不提前做**）。

## 3. 缺口清单（按优先级）

**发号口径**：**D590–D629 共 40 号是本域预留段**（别的域：B=510–549 / C=550–589 / D=630–669 /
批次 0=670+，本台账一个都不占）。**号是按走页顺序发的，不是按优先级发的** ——
D590–D599 落在 §1.A/§1.B（性能用例与报告）、D600–D605 落在 §1.B（报告列表与详情）、
D606–D610 落在 §1.C（报表，**前人所写，号不动**）、D611–D615 落在 §1.D（工作台）、
D616–D618 落在 §1.E（各模块首页）、D619–D621 落在 §1.F（分享）。
所以**看号不知道大小**，要作数得看下面的优先级。
**D622–D629 未发**（走页到 §1.F 结束手里剩 8 个空号），后人续发请**从 D622 起**；
**D595–D597 已作废、不要回填** —— 那三个号是 §1.A/§1.B（前人所写）当时就没用到的，
回填等于把「号按走页顺序发」这条破掉。判「不收」与「不做」的条目**不占号**（全量见本节末）。

**总账（脚本数过，不是手数）**：§1 六张表共 **101 行**对账行 —— 其中 **52 行判「已有 / 不收 / 不做」
（D 号列是 `—`）**、**46 行是真缺口**、**3 行是随号**（`随 D608` §1.C、`随 D613` §1.D、
`随 D620` §1.F，都并进母号不另计，且三条都判 P1）。
46 行缺口收敛成 **29 个号**：21 个号各管 1 行，8 个号管多行 ——
D614（8 行，工作台 6 桶拆成逐桶行）· D590（5 行，运行期可见性与图表补齐同源）·
D592 / D599 / D601 / D603 / D609 / D612（各 2 行）。
**这就是「行数 ≠ 号数」的来源**，也是为什么下面的号表比上面的行少。
29 个号按**该号的最高档**计（一号多行取最高）：**P0 = 0**、
**P1 = 13 个号**（D590 D591 D592 D593 D594 D598 D603 D604 D608 D613 D614 D617 D619）、
**P2 = 16 个号**（D599 D600 D601 D602 D605 D606 D607 D609 D610 D611 D612 D615 D616 D618 D620 D621）。
另有 **3 条跨域能力不在本域计号**：跟踪首页下钻 → 台账 C 的 **D582**、首页定时开关把手 → 台账 C 的
**D583**、按协议拆覆盖率的下钻 → 台账 B 的 **D511**。

### P0（阻断主流程）— 无

**本域 P0 为零，这是结论不是遗漏。** 主流程 = `接口 → 用例 → 场景 → 执行 → 报告`，
这条链上没有一环经过「性能报告图表 / 报表编辑器 / 工作台 / 首页下钻 / 分享」。
最接近 P0 的只有 **D619**（分享有效期无上限），但它是**安全暴露**而不是**流程阻断**，
故判 P1，并把「要不要升 P0」交给业主（判据见 §5 Q18）。

### P1（功能缺失）— 13 个号（另有 3 条随号，都随在 P1 的母号上）

按业主给的判据排序：**挡住主流程** 或 **「后端做完了界面没把手」这种纯浪费**。

| 号 | 缺口 | 为什么是 P1 |
|---|---|---|
| **D590** | 运行中压测的可见性与停止 + 报告图 1→4 条曲线 | 双重阻断：`perf_case_run` 跑完才落库 ⇒ 运行期**既看不到也停不下来**（要改执行链）；报告图是报告面的主体。**订正 §1.B:136**：「活跃并发」曲线做不出（库里无此列），诚实上限是 1→4，见 §2.1 |
| **D591** | 性能报告导出（单份可交付版式） | 「压测报告」的产品语义就是要交给别人的成品文件，只有 CSV = 没交付。**已有（commit 1cc7cc0）**：`perf_report_export` 渲染自包含 HTML，详情页工具条「导出」落地为 .html |
| **D592** | 报告按请求（label）聚合表 + 失败原因聚合 | 一条用例本来就允许多采样器。**已有（0111；2026-12-18 订正）**：`aggregate_request_stats` + `build_error_log` 两条聚合、两个 JSON 列、两个报告页签、前后端两侧测试全在。本台账原先判「画不出」是**过期结论**，按实测订正；剩余差口只有按 label 的分位（median/P90/P95/P99）与 `req_bytes`（引擎不回读请求体，恒 0） |
| **D593** | 报告改名（独立 `name` 字段） | `PerfRun` 无自有 name 列 ⇒ 同一用例两次跑在列表里同名，改名与对比都无处安放。**已有（commit 6bfe3d2）**：迁移 0120 + `perf_report_rename` + 列表内联改名 |
| **D594** | 报告详情「再次执行」 | 后端现成（复用 `perf_case_run` `services.py:899`），纯把手。**已有（commit ec3ee11）**：`performanceReport.tsx` 终态报告一键重跑同一用例（进行中禁用防连点） |
| **D598** | 压测用例行内定时任务入口 | **已有**（commit 741690a）：后端 `subject_type=perf_case` 已支持，**零后端改动**；与台账 C 的 D563 同形状，共用 ui/ScheduleTaskDrawer.tsx 抽屉 |
| **D603** | 对比候选挑选（同用例历史 Completed）+ 对比曲线叠加 | 对比是压测的高频动作，现在只有 11 个数字并排；曲线数据现成（`perf_run_sample`）。**曲线叠加已有（commit 17b1bbf）**：`CompareCharts.tsx` 两条叠加折线进对比弹窗；候选挑选（同用例历史 Completed 自动列）未做 |
| **D604** | 报告列表补开始/结束时刻 + 列排序 | 没有 `start_time`/`end_time` ⇒ 跨天跑与定时跑的**时序无法核对**。**已有（commit fc701ac）**：迁移 0121 两列 + 执行链四写入点 + 13 轴白名单服务端排序 + 前端起止两列与表头 sorter；迁移未跑 dev 库（与 0120 一并等业主点头） |
| **D608** | 报表时间窗补「固定起止日期」与月/年粒度 | **§1.C 前人所发，号不动**：出「某一个月」的报表只能拿「近 30 天」凑 = 报表数字不可解释（这条同时是 §4 K3 的口径问题） |
| **D613** | 工作台「我关注的」补 4 桶 + 行内取消关注 | **已有（2026-12-18 订正）**：七桶全链路都在——后端 `follow_queries` 有 7 条 `followed_*_src`（计划/功能用例/缺陷/场景/评审/接口定义/接口用例），`workbench_focus` 七桶全接且带 `followed_total`；前端 `workbenchFocus.tsx` 七页签 + 七张计数卡 + 七列操作（`unfollowBtn` 按各域 update 位判，缺位不渲染）全挂；7 对 `follow`/`unfollow` 端点齐全 ⇒ 零迁移零新端点。`workbenchFocus.test.tsx` 7 测试全过。**这一行原先写的「4 个域缺 4 桶」是过期结论**——那 4 桶（场景/评审/接口定义/接口用例）与取消关注把手都早落了 |
| **D614** | 工作台待办补 6 桶（用例 / 计划 / 评审 / 缺陷 / 接口定义 / 性能） | 本域最大的一条，但同样是**后端已有、只差把手**：6 桶的数据模型与列表面**全都已存在**（其中 **5 个桶零新谓词** —— 计划/评审/缺陷/接口定义/接口的判据现成或同一条 SQL 就能数出来；只有**性能桶**要另定「最近一次执行失败」的判据，见 §1.D 的 D614 六行），缺的是「首页数字」与「取到总数」两个把手。**待办是登录后第一屏**，8 桶只覆盖 2 桶 = 每天要漏事。**已有（commit 2b84455）**：6 桶（用例/计划/缺陷/接口定义/接口用例/场景）已落地——`todo_queries.py` 加 6 条 `todo_*_src` 谓词、`services.py` 扩 `WorkbenchTodos`/`WorkbenchTodoPageOut` 各 6 桶、`workbenchTodo.tsx` 扩到 8 页签 + 8 计数卡、`workbenchTodo.test.tsx` 8 测试全过；评审桶原已有；性能桶判 P2 不做 |
| **D617** | **首页数字 → 带条件跳列表**（本域结构性缺口，四张首页 + 工作台共用） | 首页不可点 = 首页没有产品价值；且它是台账 C 的 D582 与本域 D611/D618 的**共同前置零件**，必须一次做成一份 `shared/` 约定（实现要求见 §2.2 末）。硬前置：`apiCases.tsx` 加参数入口（已被 `shared/subjectRoute.ts:38-40` 点名 NEEDS SHARED）。**已有（commit b13183f）**：首批落地——`shared/homeDrilldown.ts` 词表 + 写端 helper（`homeDrillHref`/`todoDrillHref`）；`apiHome.tsx` 三格挂 `to`（接口定义→`/api?drill=api_def`、接口用例→`/api-cases?drill=api_case`、场景→`/scene?drill=scenario`，缺权限格不给 `to`）；`api.tsx` 读 `?drill=api_def` 预置 `status=complete` 高级条件；`scenes.tsx`/`ApiCaseView.tsx` 读 `?drill=` 标记（默认视图已同口径，不新增筛选）；`workbench.tsx` 待办卡两桶标题 → `/workbench/todo?bucket=`；`workbenchTodo.tsx` 读 `?bucket=`（写法 B）+ 8 计数格挂 `to`。测试：homeDrilldown 3 + apiHome 3 + workbenchTodo 2 + workbench 1，契约门 5 文件 54 测试全过 |
| **D619** | 分享有效期策略（项目默认值 + 上限 + 服务端强校验） | 安全类：现在**任何有 `share:link:create` 的人都能建一条永不过期的公开链接**（`schemas.py:24` 无上限、`ShareButton.tsx:65` 留空 = 永久），MS 至少把上限收在项目配置里 |
| 随 D620 | `ShareButton` 弹窗把加载失败吞成空态（`ShareButton.tsx:30` `catch { setLinks([]) }`） | 违反本仓「『加载失败』和『没权限』是两句不同的话」；随管理页一起落，不另计号（§4 K2）。**已有（commit ed842cd）** |

> **随号不另计**的三条已在表里标 `随 Dxxx`：`随 D608`（时间窗两端合法性校验，§1.C:204）、
> `随 D613`（取消关注把手，§1.D:266）、`随 D620`（分享弹窗吞错，§1.F:365）。
> 另有两条**没写 `随` 字但实质同批**的：§1.B:137 的「图例序列开关」写在 D590 名下却实际依赖 D592、
> §1.B:145 的「运行期实时刷新」直接归 D590。

### P2（对齐但不阻断）— 16 个号

**§1.A/§1.B**：D599 压测预估图 + 被测主机监控（监控属外部数据源，只能自采）· D600 用例列表筛选项 ·
D601 压测用例关注 + 变更历史 · D602 报告列表筛选项 · D605 报告内「本次执行配置」快照
**§1.C（前人所发，号不动）**：D606 交叉分析补「创建人」轴 · D607 跨数据集同图对比 ·
D609 序列排序 + 全屏出图 · D610 报表导出 PDF / 图片版式
**§1.D**：D611 首页计数格逐桶可点下钻 · D612 「我创建的」补覆盖面 + **顺手订正
`follow_queries.py:14-15` 的错误 docstring**（它声称「接口/场景/UI/ADB 没有创建者列」，
实测 `scenario/models.py:69` 与 `performance/models.py:49` **都有** `created_by`）·
D615 站内信深链覆盖面
**§1.E**：D616 接口首页补覆盖率/执行率/通过率四张卡（**后端 + 前端双改**，不是纯界面）·
D618 性能首页补「最近用例 / 最近报告」两条可点列表
**§1.F**：D620 分享链接管理页（后端 `share_link_list` 已支持全项目列表 `services.py:144-156`，
前端每次却把两个过滤参数填满）· D621 分享页补分位数 + RPS 曲线（**后端已发、前端没画**）

### 先做这三条

判据是业主给的两条：**是不是挡住主流程** / **是不是「后端做完了界面没把手」这种纯浪费**。

1. **D613 + D614（工作台待办与关注补齐）** —— 两条同一批做最省（同一批 `workbench/*.py`、
   同一套页签壳）。这是「纯浪费回收」的**极值**：零迁移、零新端点、零引擎改动，
   收益落在登录后第一屏。相比之下任何图表类活都要先动库表或执行链。
2. **D617（首页数字带条件跳列表）** —— 唯一一条**结构性**缺口：它同时是台账 C 的 D582 与本域
   D611/D618 的前置，先做它，后面三条只是在填映射表。
   **动手前先读 §2.2 的三条实现约束**，否则会照 `pages/uiCases.tsx` 里 `bootSuiteRef`（`useRef(sp.get("suite"))`）那种
   `useRef` 首屏快照写法做出一个「页签已开着就静默失效」的假把手
   （根因 `web/src/layout/TabPanes.tsx:64-69`；可用写法只有 `pages/uiReports.tsx:332-348` 那种）。
3. **D594 + D598 + D620（三枚纯把手）** —— 一起排是因为**形状同类且近零成本**：
   报告「再次执行」（复用 `perf_case_run`）、用例行内定时（`perf_case` 已支持）、
   分享管理页（后端已支持全项目列表）。这三条是台账上最难解释的债 ——
   **每一件后端都做完了，界面没把手**，攒着只会让人以为功能不存在。

（**D590 排在它们之后不是因为它不重要**，是它要改执行链、单条成本比上面三条加起来还大。
若业主按价值优先，可把 D590 提到第 1 位，但那要先裁定执行链改造范围 → §5 Q25。）

### 不做清单（含裁定理由，不占号）

| 不做什么 | 裁定与理由（写的是**为什么**，不是「不做」） |
|---|---|
| 压测「下载 zip」报告包 | 裁定 3：包里装的是 jtl / jmx / JMeter 日志，TP 无这些产物 ⇒ **产物不存在，不是功能没做** |
| 报告页签「日志详情」（按执行机下拉 + 下载日志文件） | 裁定 3：TP 无 JMeter 执行机；TP 的执行日志属既有「运行记录 `/runs`」域 |
| 报告页签「监控详情」（`MonitorCard.vue:4-27` 实例下拉 + 序列复选） | 裁定 1（第三方一律不做）：数据源是外部 Prometheus ⇒ 接入即引入外部依赖；要做只能自采，属独立工程（§5 Q5） |
| 用例高级配置里的「被测主机监控」段 | 同上，与监控详情页是同一件事的两端，合并一条理由 |
| 全部 `v-xpack` / 企业版功能：批量分享接口文档（`MxApiDocumentBatchShare`）、版本历史（`MxVersionHistory`）、报表编辑器企业件 | **裁定 1 的 `v-xpack` 半句**（企业版一律不做；本台账把它单列成「裁定 2」，与总纲 §1 的编号不一致 —— 总纲裁定 2 是「对齐交互全集」，引用时以总纲为准）。**企业报表已从本行摘出**：它的排除处是**计划 §12**，不是这条，且「主台账 D674 不做」判的是报表**定义复制**（`PROJECT_ENTERPRISE_REPORT:COPY`），不覆盖 G30 的「定时生成 + 发送 + 预览」—— 详见主台账 §6.5 修正④ |
| 第三方同步类：缺陷双向（Jira / 禅道 / Tapd / azure-devops / 飞书项目）、GitLab / SVN、LDAP / CAS / OAuth2 / 网关鉴权、第三方通知渠道（钉钉 / 企微 / 飞书机器人）、Jenkins | 裁定 1。**理由**：每一项都是「外部系统凭据 + 数据模型 + 状态机映射」三件套，接一个就永久背一个的字段映射与故障面；且它们在本域的落点（工作台消息、报表定时发送、待办同步）**全部同时在企业版门后** ⇒ 裁定 1 与裁定 2 双重排除 |
| 工作台「用例仪表盘」页签 | MS 自己就是占位空壳：`WorkstationDetail.vue:40-70` 把该页签整段 `v-if="false"`，点开走 `$alert(function_planning)`（`:497-514`）⇒ **上游未实现的空壳不是缺口** |
| 待办行首「待完成 / 待更新」两颗快捷按钮 | 同上：`WorkstationDetail.vue:83-88` `v-if="false"`，且驱动它的 `showTap()` 计算完没有任何读取方 ⇒ 死代码 |
| 待办同步设置页（周期 cron + 立即同步） | `SyncSettings.vue:4,42` 调的 `syncSettingUpdate` / `syncExecute` 两个 API 在 MS 全仓**只有声明处一次命中**，无实现、无后端 ⇒ 上游空壳。TP 的等价机制（`schedule` 的 `subject_type=report` + 站内通知）本就更完整 |
| MS 列表行内 `hasLicense()` 门后的按钮（批量「关注」/「取消关注」编辑项、Mx 版本系列） | 裁定 2（门后一律不做）。**注意别写成因果**：`hasLicense()` 门 ≠ 一定企业版 —— `ApiDefinitionTableList.vue:433-446` 的「取消关注」在 `v-xpack` 之外，社区版批量编辑里也有它（§5 Q12）。排除理由是「它在 license 门后」这个事实，不是「它是企业版功能」这个推断 |
| 被分享页沿用主渲染树（MS 的 `isShare` / `isTemplate` / `isDb` 三开关 140+ 处） | 不是裁定，是**技术选型**：TP 另起薄页，物理上消灭「140 个开关各人对齐」这类债 ⇒ 记为**刻意不同，不要为了对齐而回退** |
| 被分享页的导出 / 下载 | 匿名页给导出 = 把发出去的内容变成可再分发文件，风险大于收益；且 MS 那条恰好一半是企业版（`ApiDocumentAnchor.vue:164` v-xpack）、一半是不设门的历史遗留（`ApiInformation.vue:11`）⇒ 不是要追平的能力 |
| 「关分享开关 = 批量吊销已发链接」 | 现状裁定是对的（`services.py:118-125`：只拦新建，已发的照常解析与吊销）。**理由**：关开关的人往往不是发链接的人，静默吊销别人发出去的东西更糟；要改须业主另判 |
| 首页/报表里的「按协议拆覆盖率」下钻 | 台账 B 已占 **D511（P2）** ⇒ 本域**不重复计号、不提前做**（§2.2 实现要求第 5 条） |
| UI 测试首页 | **无对齐对象**：MS `ui-test/frontend/` 只有 `pom.xml` + `prebuilt/`（无 `src/`），产物 chunk 内路由零 `home`，后端 `HomeController\|HomeService\|HomeVO` 零命中；TP 侧同样没有 ⇒ 两边都无，不判（诚实边界见 §5 Q16） |

## 4. 口径类缺口（单列）

依本仓 `CLAUDE.md`「口径纪律」：分母为 0 画 `—` 不画 `0%`；拿不到总数不画数字；「共 N 条」只在
N 来自服务端 total 时出现；「加载失败」与「没权限」是两句话；无权限按钮**不渲染**而非置灰；
说明口径的句子与 `data-testid` 一字不动。

**口径类活一律不占 D 号**（占号的是功能面；口径是债，不是能力）。下面每条给判据行号 + 建议落点。
`K` 前缀只为本台账内部引用（不与主台账的 `R` 号相撞）。

| # | 口径违规 | 判据（实测行号） | 建议落点 |
|---|---|---|---|
| **K1** | **同一件事两套「没取到」符号并存**：`shared/numfmt.ts:22` 定的是**半角** `NO_DATA = "-"`，而首页/跟踪页自己写的 `rateText()` 返回**全角** `"—"` | 五处页面各自 `const NO_DATA = "-";`：`workbench.tsx:109`、`workbenchCreation.tsx:26`、`workbenchFocus.tsx:25`、`workbenchPanels.tsx:105`、`workbenchTodo.tsx:26`（`numfmt.ts:16-21` 的注释自己就在禁止两套并存，并点名了前两个文件）；全角版复制两份：`track.tsx:41-43` ≡ `apiHome.tsx:37-39`（**逐字节相同的两份**）；`workbench.tsx` 一文件内 44 处全角 + 1 处半角 | 五份本地 `NO_DATA` 改为从 `shared/numfmt` 导入；两份 `rateText` 收进 `numfmt`（注意 `numfmt.ts:37` 的 `fmtPercent` 吃 **0..100 点位**，`shared/passRate.ts:19/24` 吃 **0..1 分数** —— 收之前先定这是第三根轴还是复用哪一根，**别硬塞**） |
| **K2** | **把「加载失败」演成「空」**：catch 之后置空数组，界面上与「真的没有」同形 | `ShareButton.tsx:30` `catch { setLinks([]) }` → 表体空 + `emptyText:"还没有分享链接"`（`:72`）；同页 `:198` 的另一处（`track.tsx`）做对了 —— 用 `degradeText()`（`:35-38`）区分「本次请求失败」与「缺权限位」，可照它改 | `ShareButton` 加 `error` state 并画 `EmptyState variant="error"`；**注意**：加了把手就会动 `emptyStateActions` 棘轮（见 K10），要同批改基线 |
| **K3** | **无分母的率直接算成 0%/0.00%**：`v * 100` 前不判 null | `performanceReports.tsx:327` `(v * 100).toFixed(2) + "%"`、`:149`（CSV 里同式）、`:223`；`performanceReport.tsx:250` `<Statistic … suffix="%">`（值是 `error_rate*100` 硬转）、`:105` `b.share * 100`、`:43` `Number(v || 0).toFixed(1) + " ms"`（`|| 0` 把 null 演成 0）；`workbenchPanels.tsx:147-148` `r.created_total ?? 0` / `r.owned_total ?? 0`（`numfmt.ts:12` 明令禁的正是 `?? 0`）；`shareView.tsx:104` `(Number(report.error_rate)*100).toFixed(2)+"%"` **与同组件 `:90` 的 `v == null ? "—"` 自相矛盾** | 统一走一个「分数→百分」收口（`shared/passRate.ts` 已有 `ratePct`，但它**拒绝 null 进来**，所以调用点必须先判 null 再调 —— 这正是纪律，别改成吞 null） |
| **K4** | **后端把「没结论」发成结论 `0.0`**：空计划的通过率后端给 `0.0` 而不是 `null`，前端于是老实画 `0%` | 已在本仓文档里认账的遗留：`ui/reportColumns.tsx:78-82` 注释原话「计划站后端对空计划给 0.0，于是这一格画『0%』而诚实口径要求『-』…既有 `reportsTab.tsx:137` 的环同样画 0%」，并点名 `shared/passRate.ts:13-15`「null 才是没结论」；模板自身是对的（`:340` `row.passRate === null ? NO_DATA : ratePct(...)`） | **后端改**：空计划的 `_rates` 返回 `None`（`testplan/services.py:2430-2437`）。这条**不在本域**（属计划/报告车道），本台账只登记不修 —— 但它会挡住 K3 的收口效果，所以必须列出来 |
| **K5** | **首页静默隐藏而不是说「没数据」**：`x.length > 0 && <…>` 让「一个都没有」直接消失 | `track.tsx:156` `bug.statuses.length > 0 &&`（状态分布整块消失，读起来像「这卡只有三个数」）；`performanceHome.tsx:112` 状态 tag 同形；对照正例：`performanceReport.tsx:88-96` 区分 `perf-errdist-clean`（测过、没错）与 `perf-errdist-empty`（没数据）两种说法 | 隐藏前加一句口径句（「本场没有失败，故无分布」），或按 `ErrorDistribution` 的双分支形状。**注意** `track.tsx:157` 的 `tk-bug-statuses` 是 testid，改文案不动 testid |
| **K6** | **权限与失败合成一句话**：一种文案同时覆盖「网络不通」和「权限变了」 | `performanceCases.tsx:112` `const FAILURE_TEXT = "性能用例列表没取到（网络不通或权限变了）"`，被 `:275` 与 `:654` 两处共用 ⇒ 用户看不出该找网管还是找管理员。同域兄弟都做对了：`track.tsx:36-37`（分「本次请求失败」/「缺权限位」）、`apiHome.tsx:31-32`、`performanceHome.tsx:23-24` | 拆成两句并按 `ApiErr.code === "insufficient_permission"` 分流（`ctx.require` 的 `details.perm` 是契约字段，可直接把缺哪位写出来） |
| **K7** | **跟踪首页连 loading 态都没有**：`grep -c "Spin\|loading" web/src/pages/track.tsx` = **0** ⇒ 首屏是一片 `bug && (...)` 的假空卡 | `track.tsx:144` 分支是 `bugDeg ? … : bug && (…)`，`bug` 为 null 时**什么都不画**（既不是骨架也不是「正在取」）。同页 11 段全同形；对照正例：`performanceReport.tsx:241` 有 `perf-report-loading` 骨架、`shareView.tsx:216` 有 `SkeletonDetail` | 加一条页级 loading（或在 `degradeText` 里加第三种「正在取」）；**这是本页唯一的三态缺口**，段级降级（11 条 `tk-*-degrade`）本身是正例 |
| **K8** | **无权限的按钮是 disabled，不是不渲染** | `analysis.tsx:51` `canSave = can(perms,"analysis:update")` → `:316` / `:387` / `:401` 三处 `disabled={!canSave}`；`analysis/ReportDrawer.tsx:263` `disabled={!canUpdate || …}`（经 `analysis.tsx:432` 传入）。正例样式：`performanceCases.tsx:586` `primary={canRun ? {…} : undefined}` + `:783` 注释解释「不给就不画」 | 三处 `disabled` 改为不进 DOM。**风险预告**：`pageLayout.contract` / `product.contract` 读源码文本，改这类地方要同批看它有没有冻过那句文案 |
| **K9** | **勾选超限静默改语义**：对比只接受 2 份，勾 3 条时**取前 2 条**，只在 `message.info` 里说一句 | `performanceReports.tsx:402-406`（注释自己承认「全选在这里没有语义，勾上就取前两条并说明原因」）；后果由 §1.B:128 的 D603 承担 | 随 D603 一起解（改成「按同用例列候选」后，超选不再可能）。**不要**只把文案加长 |
| **K10** | **尺子只量一个文件**（防止误读成「全仓已过口径门」）：`numfmt.contract.test.ts:27` 的 `PAGE_SRC` **只有 `pages/taskCenter.tsx`**，断言在 `:89`（禁 `36500` / `toFixed` / `?? 0}`） | 也就是说 K1/K3 列出的那十几处**门根本不扫**，全绿不代表口径收口完成。**别把「契约 4 kept / 全绿」读成「口径已合规」** —— 这是本仓最容易误读的绿 | 若要扩门，必须先把 K1/K3 清完再扩，否则一改就红一片；更稳的做法是新页一律 import `numfmt`，老页按 K 条目逐个收 |
| **K11** | **裸时间串进表**：分享列表的「过期」列直接画 ISO 原文 | `ShareButton.tsx:79` `render: (_, r) => r.expires_at ?? "永不过期"`（`expires_at` 是后端 `iso()` 串）⇒ 界面上是 `2026-12-22T03:11:07+00:00` | 过 `shared/timefmt.ts`（**先读该文件表头**再写：本仓时间载荷有两种形状，`+00:00` 取决于列有没有挂 `UtcDateTime`，不是发送方决定的） |
| **K12** | **图的空态在站外**：手写 `EmptyChart` 不走 `EmptyState` | `performanceReport.tsx:73-80`（`perf-chart-empty`）；`:49` 用它替代空图。全仓禁 antd `<Empty>` 但**没有**要求手写块走 `EmptyState` ⇒ 严格说不违规，但它不在三态系统里（画不出 error / locked 两种） | 随 D590（补图时一并把图的空/错/锁三态收进 `EmptyState`），不单独动 |
| **K13** | **冻结串提醒**（不是缺口，是施工警告）：本页若干句子与 testid 属冻结项，改版式时**一字不动** | `track.tsx:142`「未回收 · 项目全域」、`tk-*-degrade` 全族、`apiHome.tsx` 的 `apihome-note-*` 与 `HomeFailRateBlock.note`（后端出的口径句）、`performanceHome.tsx:120-124` 的日历空文案、`ui/reportColumns.tsx:340` 的 cell testid 规则 | 动首页之前先 `grep` 相关 `*.contract.test.ts`（本仓 32 个形状门里 `pageLayout` / `numfmt` / `emptyStateActions` / `product` 四条最容易绊） |
| **K14** | **本仓文档自身漂移**（要往主台账报，不改本域代码）：`CLAUDE.md` 写「无把手空态棘轮 `≤ 55` 且 `≥ 55`」，而门里的常量是 **57** | `web/src/emptyStateActions.contract.test.ts:279` `const NO_PRIMARY_BASELINE = 57;`（双向断言在 `:434-441`，**确实是双向**，所以「改善了却没改基线会红」这条描述是对的，只有数字错） | **交 leader 改 `CLAUDE.md`**（本台账不动别的文件）。今后任何「加了空态把手」的活都要同批把 `NO_PRIMARY_BASELINE` 改成新值，否则红 |
| **K15** | **docstring 与库表不符**（会把下一个读它的人带偏） | `backend/app/modules/workbench/follow_queries.py:14-15` 声称「接口/场景/UI/ADB 没有创建者列」：实测 `scenario/models.py:69` **有** `created_by`（写入点 `scenario/services.py:442`）、`performance/models.py:49-50` **有** `created_by` / `created_by_name`；而 `ui_test/models.py:92` 那个 `created_by` 属于 `UiSuite`（`class UiSuite` `:70`），`UiCase`（`:96` 起）**确实没有**；`api_test/models.py` 与 `adb_test/models.py` 也确实只有 `owner_id` | 随 **D612** 一起订正 docstring（「我创建的」覆盖面判定必须回模型层逐列查，不能信注释） |

## 5. 疑点与不可证

规矩：写不出行号的判断不写进 §1 的结论列，进这里。**编号口径**：§1 的表格里（含前人所写的
§1.A–§1.D）只点过四个号 —— **Q1 / Q5 / Q12 / Q13**，它们**原位保留**、本轮逐条答复；
本轮新增的从 **Q14** 起往后发，**Q2–Q4 与 Q6–Q11 从未被分配过，也不回填**
（回填就等于改掉前人段落里那两个引用所指的条目，和 §3 里「D595–D597 作废不回填」是同一条纪律）。
Q24 / Q26 这类没被任何 §1 行点名的，是本轮走源码时新冒出来的疑点。

| # | 疑点 | 我查到哪一步、为什么到此为止 |
|---|---|---|
| **Q1**（§1.A:68 待核） | 「报告数」列点进去的落点带不带用例筛选？ | **已核：这一列根本不可点** —— `performanceCases.tsx:558-564` 的 render 只有一个 `<span data-testid={"perf-runs-"+id}>{fmtCount(...)}</span>`，无 `nav`、无 `Link`；同表真正可点的是「最近结果」那颗 Tag（`:567-573` → `nav("/performance-reports/"+last_run_id+"?from=performance-cases")`，**跳的是单份报告详情，不是报告列表**）。⇒ 落点问题升级为「**报告列表根本没有用例筛选轴**」，归 **D602**（报告列表筛选项）+ **D618**（首页最近列表）。不改 §1.A 原文（前人段落不动），结论以此条为准 |
| **Q5**（§1.A:78 待办） | 「被测主机监控」到底能不能算缺口？ | 我的立场：**不算缺口，且不能算「对齐后再说」**。判据：MS 的监控数据源是 Prometheus（外部服务），属裁定 1；而 TP 若自采就要在压测协程里再起采集器，那是**独立工程**而不是报告面。留此条是给业主一个明确的可选项：要就单开一张任务卡，别挂在本域号段上 |
| **Q12**（§1.D:636 引用） | `hasLicense()` 门后的按钮能不能一句「企业版不做」打发的？ | **不能这么写因果**。实测：`ApiDefinitionTableList.vue:433-446` 的「取消关注」批量编辑项**不在** `v-xpack` 里，社区版可见（门在它外层 的 `showColum = hasLicense()` `:600-602`）；而 `MxVersionHistory` / `MxApiDocumentBatchShare` 这类 `Mx*` 前缀 + `v-xpack` 才是真企业件。**MS 的 license 判定在服务端（`/system/current/param` 一类返回的 license 位），我在这台机器上无法核对实站返回值**（无浏览器工具，见 Q14）⇒ 本台账的排除理由一律写「在 license 门后」这个可 grep 的事实，不写「它是企业版功能」这个推断 |
| **Q13**（§1.D:259 待办） | 「待更新」形态（接口定义变了要回灌用例）要不要收？ | 前人已判不收，我复核后**同意并补一条实证**：MS 的「待更新」读项目配置 `TRIGGER_UPDATE` / `OPEN_UPDATE_TIME`（默认 `-3D`，`WorkstationService.java:197-252`），前提是接口定义与用例之间有变更广播链路；TP 侧 `api_test` 无 `to_be_updated` 类列、无定义变更触发器 ⇒ 缺的不是桶而是**整条链路**。留此条免得有人以为「加个筛选就能做」 |
| **Q14** | **实站未核对**（业主给的判据少了一路） | 我没有浏览器工具（本会话可用的工具集里没有 browser / playwright 类），所以**没有登录过 `http://192.168.1.5:18000` 核对任何一屏界面**。本台账全部 MS 侧判据来自源码 `D:/item/metersphere`（版本以 `performance-test/frontend/pom.xml:21` = **2.10** 为据）。**这会影响以下几条的置信度**：①license 门后项在实站的可见性（Q12）；②「MS 首页卡 hover 翻面」这类交互形状（`HoverCard.vue:11-22` 是源码形状，实站可能有 CSS 覆盖）；③被分享页在浏览器里的真实只读形状（140+ 个 `isShare` 位置我只能静态数，跑不出「漏了哪个按钮」）。⇒ 有浏览器工具的人接手时，**优先核这三项** |
| **Q15** | MS 侧若干字段**声明了但我找不到赋值处**，不能确定实站是否显示 | `notRunCount` 与 `BugStatistics` 一族：我在 `test-track` / `api-test` 首页链路上只找到 VO 字段与 mapper 片段，**没有追到 service 层的赋值路径**（grep 命中面太散，逐处读源码的预算在本轮已用完）。⇒ §1.E 的 D616 若要做 MS 的「全字段」卡，**必须先自己定义每个数的算法**，别照着 MS 的字段名猜它有值 |
| **Q16** | 「MS 没有 UI 测试首页」这句话的**诚实边界** | 我能证明的只有：这台机器上的 checkout 里 `ui-test/frontend/` **没有 `src/`**（只有 `pom.xml` + `prebuilt/` 产物），产物 chunk 内 `path:"/ui…"` 无 home，后端 `HomeController\|HomeService\|HomeVO` 零命中。我**不能证明**上游 v2.10 源码仓库里没有这个页面 —— 若它有而产物没带，那 TP 的「UI 无首页」就从「两边都无」变成「缺一个首页」。核法：在有网络的机器上 `git -C D:/item/metersphere log --stat -- ui-test/frontend` 或看上游 tarball |
| **Q17** | TP 跟踪首页 = 11 路并发请求，是设计而非偶然，但**没人量过它** | 事实：`track.tsx:86-91` 一次 `Promise.allSettled` 打 11 个只读端点（`track/services.py` 的 11 个 `@service`）；MS 侧对应物只有 5 条端点（`TrackController.java:40,71,110,152,158`）。我**没有跑过任何测量**（本轮禁止起服务/连库），所以无法说这是不是一处真实性能问题。⇒ 留给有环境的人：登录后第一屏 11 路是否拖慢首屏；若要合，就是 MS 那种 overview 聚合读面（但会牺牲逐段降级的诚实形状，属取舍不是 bug） |
| **Q18** | **要业主裁定**：分享的 `share_path` 是否该发给只读权限者 | 事实（可复核）：`share/services.py:92-100` 的 `_out()` 同时返回 `token` 与 `share_path`，而 `share_link_list` 的门是 `share:link:read`（`:139-143`）⇒ 只读权限等于能拿到**全部活着的公开 URL 原文**（含别人建的链接）。我**不判这是缺陷**，因为「能列分享的人多半本来就能建分享」也成立；但这条与 D619 合起来决定「分享面能不能上生产」，所以要业主明确：①`list` 是否抹掉 `share_path`/`token`（我倾向抹，改动最小）；②D619 要不要升 P0。**我不在本台账改代码，也不自行拍板** |
| **Q19** | MS 的 `UI_REPORT` 分享类型是不是我漏看了消费者？ | 事实：前端发 `shareType="UI_REPORT"`（`test-track/.../ui/ApiReportViewHeader.vue:235`），但枚举 `ShareType.java:3-7` 只有 `Single,Batch,PLAN_REPORT,PLAN_DB_REPORT,API_REPORT`；`grep -rn UI_REPORT` 的后端命中我一条都没归到消费者上。**两种可能**：①上游真有第 6 个枚举值，我这台机器的 checkout 不全（同 Q16 的根因）；②这是 MS 的断头路。核法：在有网络的机器上看上游 `ShareType.java` 当前内容。在此之前 TP 的 UI 报告不做分享是**安全侧**选择 |
| **Q20** | 「重复点创建链接每次都生成新链接」是特性还是 bug？ | 两派都成立：MS 是「先查后建，复用旧链」（`BaseShareInfoService.java:41-48`），TP 是每次新建（`services.py:106-137` 无查重）。TP 的好处是每条可单独吊销、可分别设口令，坏处是 `ShareButton` 弹窗里的表会越堆越长（且列表分页是 `pagination={false}` `:71` ⇒ 长到一定程度把弹窗撑爆）。我**不判缺口**，但记此条：如果将来有人报「分享列表越来越长没法批量清」，答案在 **D620**（管理页）而不是「改成复用」 |
| **Q21** | **§1.B 的正文有一处已漂移**（前人段落，我不动它） | §1.B:96 写「概览 = **6 张图**」，实测 `TestOverview.vue:5-59` 是 **6 张数字卡**，图只有 `:62`/`:65` **两张**；「8 张可配曲线」在明细页签 `TestDetails.vue`。**结论以 §2.1 为准**。这条会影响 D590 的验收口径（照「6 张图」验收会永远验不完），所以必须显式登记 |
| **Q22** | **§1.B 的另一处低估**（同前，不动原文） | §1.B:101 写错误日志「四段」，实测 `ErrorLog.vue` 有 **7 个 `table-title` 段**：`:3` Errors / `:36` Top 5 / `:49,61,73,85,97` **#1–#5 Error** 五段明细。**结论以 §2.1 为准**，D592 的错误聚合范围按 7 段算 |
| **Q23** | §1.B:136 的 D590 描述里的「活跃并发」曲线**做不出来** | 判据：`PerfRunSample`（`performance/models.py:121-135`）没有逐秒活跃线程列，`PerfRun.concurrency` 是**计划值**（`:115`）。⇒ D590 的诚实上限是**图 1→4 条**（RPS / 每秒请求数 / 每秒错误率 / 每秒平均响应），已在 §2.1 与 §3 的 P1 表里订正。**要第 5 条就得给 `perf_run_sample` 加列 + 改引擎采样**，那要先裁执行链范围（→ Q25） |
| **Q24** | 分享「关掉开关」之后**活链接仍可用**，这是裁定的还是没做完的？ | 事实：`resolve_share`（`services.py:195-204`）**不复查 `share.enable`**，而 `share_link_create` 在 `:113-126` 明确写「只拦新建。已建好的链接照常公开解析与吊销 —— 关开关 ≠ 批量吊销别人发出去的链接」。⇒ 是**成文裁定**，不是遗漏，我在不做清单里也支持它。**但**还有一层没被那条注释覆盖：前端那颗钮的开关判定是 **fail-open** 的 —— `shared/projectApps.ts:76-79` `s.flags[key] !== false : true`（读不到开关时按「开」算），所以**开关状态还没取回来的那一瞬，分享钮会先画出来**；真拦住要等后端 409。我认为这是可接受的（后端是硬门，前端只是少画一次），但它是**「假门」形状**，做 D619 时应顺手把「未 loaded 就不画」补上 |
| **Q25** | D590 的执行链改造范围**没人裁定过** | 现状：`perf_case_run` 同步跑完才落库（`services.py:899-919`；worker 侧 `:946-975` 同形，注释自陈「PerfRun 在任务体内才 `new_id()` 落，与 scenario 领 run_id 相反」）。要做「运行期可见 + 可停止」，最小形状 = 开跑前先落一行 running（像 scenario 那样先领 run_id）+ 一个停止信号 + SSE 进度（通道现成：`app/core/eventbus.py`，seq 真相在库）。**但这动的是执行核**，而本仓执行核有独立契约（`app/modules/execution` 不许 import 任何 `app.modules`）。⇒ 需要 leader/业主先裁「D590 允不允许改执行链、允不允许加 running 态」，否则做的人会在契约上撞墙 |
| **Q26** | 首页 hover 翻面这个形状要不要照抄 | MS 的卡正面只有标题 + 一个数，明细藏在 `@mouseenter` 背面（`HoverCard.vue:11-13,18-22`）。TP 的 `StatBlock` 是正面全展开。**我没有判这是缺口**（触屏与键盘用户拿不到 hover 背面，照抄反而更差），但如果业主希望「正面只留主数、明细收进悬浮」，那是**设计裁定**而不是对账结论 —— 记此免得被当成漏抄 |
| **Q27** | `emptyStateActions` 的双向棘轮基线与 `CLAUDE.md` 不一致（**跨文件，不在本域**） | `web/src/emptyStateActions.contract.test.ts:279` 是 `57`，`CLAUDE.md` 写的是 `≤ 55 且 ≥ 55`。断言形状（`:434-441` 双向）与文档描述一致，只有数字错。⇒ **交 leader 改 `CLAUDE.md`**（见 §4 K14）；本台账不动别的文件 |
| **Q28** | 跨台账的三条重叠，需要 leader 在主台账**记一次归属** | ①跟踪首页下钻 = 台账 C 的 **D582**（`gap-C-track.md:98,234`），本域的 **D617** 是同一枚零件的共享实现 → 两边实现必须合成一份 `shared/` 约定；②首页定时开关把手 = 台账 C 的 **D583**，本域不重复计；③按协议拆覆盖率下钻 = 台账 B 的 **D511**，本域 §2.2 明确「不提前做」。**另外要修正台账 C 的一处建议**：`gap-C-track.md:98` 建议把枚举落进 `web/src/shared/listFilters.ts`，但该文件对浏览器地址**零感知**（`useSearchParams`/`window.location`/`history.push` 三项零命中，它的 `filterQuery():120-123` 是 HTTP 查询串）⇒ 应按本台账 §2.2 实现要求第 1 条另立位置 |
| **Q29** | 「本仓严于 MS」的四条，写死以免被当缺口回收 | ①工作台 count 与列表共用同一个 `Select`（`services.py:446-479`），MS 是两套真相；②首页逐段降级 + 点名缺哪位（`performanceHome.tsx` 4 段、`track.tsx` 11 段），MS 首页整页 `v-loading` 且**无失败态无空态**；③分享独立薄页 ⇒ 物理上无按钮可漏，MS 靠 140+ 处 `isShare` 且分享路径上 `runAsUser("admin")` 整体绕过权限；④`samples_enough=false` 时画「样本不足」而不是数字（`performanceReport.tsx:263-268`），MS 在非完成态把 6 个数字**强制成 `'0'`**（`TestOverview.vue:535-545`）。⇒ 这四条在任何「对齐 MS」的重构里都属于**不要为了对齐而回退** |

## R. P2 批次第二轮的三处订正（2026-12-18，723f294）

本节不改上面任何原文，只记本轮实现推翻的三条判断。原文保留是因为「当时为什么这么判」本身有用。

### R.1 §1.V 那句「后端零改动」错了（D620）

当时只核了「`share_link_list` 能不能查出全项目列表」（能，`services.py:139-156` 的 `target_type` /
`target_id` 都可选），没核「查出来的行里有没有做那个视角所需的字段」。

事实：`created_by` 建链时一直在写（`share/services.py:145`），但 `ShareOut` 此前**不下发**它 ——
所以「我发出的」这个视角当时根本画不出来，不是「后端做完了只差把手」。

本轮补 `ShareOut.created_by: str | None`（`schemas.py`）与 `_out()` 的下发（`services.py`），
**加性**改动，不动现有字段 / 路由 / 权限位。历史行 `created_by` 可能为 NULL（列可空）⇒ 这类行
只进「全部」视图，**不假装归属**。`schema.d.ts` 因此过期（未跑 `gen:api`，禁），按本仓约定在
手写 api 层补形状。

**下次判「后端零改动」要连出参字段一起核**，不能只看查询能力。

### R.2 §1.K 的 `PERF_RUN` 路由参数名笔误（D615）

§1.K:274 原写 `/performance-reports/:id`，**实际参数名是 `:runId`**（`app.tsx:290`、
`performanceReport.tsx:289` 的 `useParams().runId`）。照 `:id` 拼链接会拼出跳不过去的串。
该行已就地订正。

D615 已落地：`LINK_BY_OBJECT` 收口成 `api/notifyInbox.ts` 里全仓唯一一张表，新增 `SCENARIO` /
`API_REPORT` / `PERF_RUN`；`API_CASE` 刻意落**真 null** 而非注释占位，让 `deepLinkMissReason` 的
`no_route` 分支有真实触发者（页面那句「这类消息还没有对应的详情页面」才不是空转）。落空文案按因
分三句实话（`no_object` / `no_route` / `unknown_type`）。表的键用 `string` 不用 `NotifyObjectType`：
后端 `object_type` 是自由 `String(24)`，而那个闭枚举被 `tests/test_d322_object_axis.py:171,197`
钉死恰好 3 类，widening 会撞冻结门 —— **将来发射方真落地时该改的是那道门**，不是现在提前松。

### R.3 §1.J 的 D612「补创建人列」比预估的便宜（部分）

§1.J:272 那条把「先补创建人列再谈」当作 D612 的第一件活。本轮实测：**场景与性能用例两列本来就
有**（`scenario/models.py:69`、`performance/models.py:49`），所以两桶直接做了，不需要迁移。
真正缺列的四类（接口定义 / 接口用例 / UI 用例 / ADB 用例）仍然缺，仍需要迁移 + 回填历史数据。

后端对这四类**不给键**而不是给恒 0 的键：恒 0 等于把「算不出来」谎报成「一个都没建」。
`tests/test_d612_workbench_contribution.py` 断言的是那四个键**不存在**。

另记一条坑（batch-d 发现，已写进它的模块注）：`ui_test/models.py:92` 那个 `created_by` 属于
`UiSuite`（class 在 :70）**不是** `UiCase`（:96，只有 `owner_id`/`updated_by`）。照 grep 第一命中
去用会拿到别人的列。将来真要给那四类补列时，这条是第一手材料。

### R.4 提交粒度：723f294 合得偏多

那一条提交把 D600 / D618 / D616 / D612 / D615 / D620 六个号并成一条，跨 workbench / performance /
share / notifyInbox 四块。AGENTS.md §3 的口径是「按领域分组提交」。**下轮按域拆**：workbench 一族、
首页一族、分享一族、通知一族各自一条。batch-d 提了这条，它说得对。

## S. P2 批次第二轮的全量验收（2026-12-18）

### S.1 前端全量 vitest：19 红 → 0

首跑 `Test Files 5 failed | 310 passed (315)`、`Tests 19 failed | 4743 passed (4762)`。
逐条定性后分四条提交清零，**没有一条是「环境问题」**：

| 红 | 真因 | 修在哪 | 提交 |
|---|---|---|---|
| apiHome 13 | `ApiHomeOut.schedules` 被我声明成必需，旧夹具/老响应没这个键，页面直读 `.enabled` 抛错打崩整页 | 改可选 + 兜底分支 + 夹具标 `: ApiHomeOut` | b18be88 |
| shellTabs 2 | D620 把「分享管理」加进 `navMenu` 的 `g-task`，`TASK_TABS` 没跟着加 | 改期望值（栏是对的） | 9d1a4a6 |
| theme.tokens 2 | 棘轮把 `var(--x, #fallback)` 的**回退值**算成手抄，于是「不许超过 0」与「存量已是 1 请调基线」自相矛盾 | 加 `stripVarFallbacks()`，**BASELINE 不动** | 9d1a4a6 |
| styleTokens 1 | 真手抄：两处 `borderRadius: 6` | 改 `var(--tp-radius-lg)`（styles.css:125 同值） | 9d1a4a6 |

**教训（写进了三个文件的注释）**：一张新卡片打崩整页，比少一张卡糟得多。加字段时
必须同时问「老响应缺这一段时页面画什么」，而夹具要标上产品返回类型 —— `okHome()`
不标类型时返回是推断出来的字面量类型，漏一个键 tsc 一声不吭。

### S.2 真浏览器查看抓到一处白屏（测试一条都没抓到）

业主第 4 条要「代码 review + 界面查看」。真浏览器逐页走时发现 `#/share-manage` 白屏成
`Something went wrong.`，控制台两条 `ReferenceError`。

`app.tsx:129` 把 `ShareManagePage` 写成 `lazy(() => import(...))`，而 `:230` 是静态挂载
`<ShareManagePage />`，外面没有 `<Suspense>`。lazy 组件在**同步输入**期间 suspend，
React 会把整棵树换成报错边界。那一行上面的注释本来就写着「静态挂载同 reports……lazy
只会多一次往返」——**代码和自己的注释是反的**。

**为什么 18 条 shareManage 测试全绿它照样白屏**：jsdom 里路由不真跑，vitest 只渲染
组件本身、不走路由表。所以新增 `navRoute.contract.test.ts` 的一条源码文本门。

#### 这条门的判据改了三次，前两版是假绿（变异测试抓的）

1. v1「Suspense 开标签 + 紧跟组件 + 紧跟 `</Suspense>`」：在 `WorkbenchTodoPage` 上**误报**
   —— 它与组件之间没换行，正则回溯跨过整个文件。
2. v2 放宽成允许零字符：结果**全都**红，因为路由表大多是跨行 JSX，单行正则一个都对不上。
3. v3「整个文件里有没有 Suspense 块」：3/3 绿，**但变异两次都存活** —— 把
   `workbench/todo` 的 Suspense 拆掉只留裸挂载，门照样绿。因为文件里别处还有几十个块，
   「这个页面没进任何一块」这件事它看不见。这是「门看着像对的、实际什么都没守」的典型。
4. 定稿：逐条 `element` 表达式判定（该表达式内含 `</Suspense>` 才算被接住）。再变异一次，
   门红并精确点名 `WorkbenchTodoPage`。

**可复用的口径**：新写契约门之后**必须做一次变异**。绿了不等于守住了 —— 尤其当判据是
「整个文件里存在某种结构」这种弱存在性断言时，它几乎永远绿。

### S.3 版式实测（AGENTS.md §6：布局类改动必须在真浏览器里量）

`#/api-cases`：`.ant-table-content` 宽 1028，可见列宽合计 1028，**横向溢出 0**，
可见列 **7**（≤8 的首屏口径）。

### S.4 本轮提交清单（按域拆，兑现 R.4）

```
d584636 feat(analysis): D606 报表加创建人轴（口径版本 f1→f2）
22f798a feat(web): D610 报表定义加打印件（⋮ 菜单 + 弹窗 footer）
b18be88 fix(web): D616 定时任务段缺失时不崩整页
9d1a4a6 fix(web): 清掉全量 vitest 里剩下的 5 条既有债
ff53d89 fix(web): 分享页白屏（lazy 没包 Suspense）+ 契约门钉住这类错
```

### S.5 batch-c 的两条裁定落地

- 「`CALIBER_VERSION` f1→f2 是给读端看的、不是行约束」已钉成测试
  `test_d606_created_by.py::test_f2_bump_is_reader_facing_not_a_row_constraint`：
  断言 `ReportDefinition.__table__.columns` 里**没有** `caliber_version` 列，
  f1 形状的定义行原样插入原样取数。下一个人不会再以为要迁移。
- D610 打印范围 = 当前 viewData 的**单份** `ReportDataOut`，一行不为 D607 groups 预留。
  D607 落地后改成每组一页，入参从单个 `data` 变 `data[]` 并保留单元素等价路径。

### S.6 dev 库升到 head（0119→0123）与真浏览器数据层复验

业主本轮裁定「剩下的自己一步步做，不用再问」+ 第 3 条要求设计判断自行决定 ⇒ 自行执行迁移。
执行前先 dry-run 核 DDL：`alembic upgrade 0119:0123 --sql` 打出来的是 4 条
`ALTER TABLE perf_run ADD COLUMN`（name / started_at / ended_at / trigger_source）
加 1 条 `CREATE TABLE perf_case_follower` 加 4 条 `UPDATE alembic_version` ——
**零 DROP / 零 DELETE / 零数据改动**，库是本项目自有的 `testpilot`，而 CLAUDE.md 本来就写了
「开发库对齐用 `scripts/migrate_dev.py`」—— 三条依据齐了才跑。跑完 `migrate_dev.py` 报
`0119 -> 0123 (head = 0123)`，`alembic current` 复查也是 0123。

#### 迁移后真浏览器复验（这次验到数据层，不只是看渲染）

| 验的东西 | 怎么验的 | 结果 |
|---|---|---|
| D600 筛选真下推 | 同源 fetch 打三次：基准 / `created_by=none` / `updated_after=2020` | 2 条 → **0 条** → 2 条（谓词真生效，不是摆设） |
| D600 页面从 500 恢复 | 重载 `#/performance-cases` | 2 行数据、版式**溢出 0**、可见列 **7**、创建人/环境/回收站三个筛选器都在 |
| D616 计数真变 | 建一个 `perf_case` 定时任务后回 `#/api-home` | 「已启用 0 / 共 0」→ **「已启用 1 / 共 1」**、兜底 testid 消失、空态句消失、任务名上屏 |
| D610 打印件真出件 | 建报表定义 → 取数 200 → ⋮ 菜单点「导出 PDF / 图片」 | message 精确为「已生成 HTML，用浏览器打印（Ctrl+P）另存为 PDF；要图片请截屏」 |

D610 那条的诚实口径值得记：`analysis.tsx:202-224` 的注释写明了「不谎称 PDF：平台不内置
PDF 生成，落地文件是 .html」，落地走 `downloadBlob`（`<a download>`）**不是** `window.open` ——
所以装 `window.open` 拦截器看到 `opened: []` 是**对的**，不是没触发。渲染件
`reportPrintHtml.ts:86-95` 三条诚实纪律全在：空态写「本次取数没有命中任何行（这是测量结果，
不是导出失败）」、`null → 「—」`、`0 → 「0」`。

**验证数据已全部清理**：定时任务与报表定义都用对应端点删掉，复查 `remain: 0`。
### S.7 后端全量 pytest 的 1705 条红：定性为**争库**，不是代码债

跑法：`cd backend; .venv/Scripts/python.exe -m pytest -q -p no:randomly`，落盘 `.tmp/full-pytest.txt`。
结果 **1705 failed / 2930 passed / 12 skipped / 38 errors，耗时 2:11:00**。

#### 定性过程（按 agent-rules：agent 或我自己报「环境阻塞」时，必须自己用私有 schema 复跑定性）

1. **抽异常类型分布**，`^E\s+` 行分组计数：
   - `1608 × asyncmy.errors.OperationalError: (1054, "Unknown column 'source' in 'field list'")`
   - `1608 × [SQL: INSERT INTO app_user (... source, ...)]`
   - `27 × Unknown column 'plan_id' in 'field list'`

   1705 条红里 **1608 条是同一句 1054**，且全部落在 `INSERT INTO app_user` ——
   这不是「代码写错」的形状。代码错会集中在某几个模块，不会横跨 permission_matrix /
   test_p1_* / test_ui_case 等**互不相关**的 12+ 个文件，全部撞同一句缺列。

2. **查 `source` 列的出处**：`migrations/versions/0116_auth_provider_and_user_source.py:50`
   `op.add_column("app_user", sa.Column("source", ...))`。模型侧 `iam/models.py:136` 也确有该列。
   模型有、迁移有、库说没有 ⇒ **测试库的 schema 落后于 head**，而 conftest 明明跑的是
   `command.upgrade(cfg, "head")`（`tests/conftest.py:99`）。

3. **决定性复跑（私有 schema）**：
   - `TP_TEST_SCHEMA=testpilot_pytest_lead2 pytest tests/test_ui_case.py` → **19 passed 全绿**
     （而全量里这个文件 **19 条全红**）。
   - `TP_TEST_SCHEMA=testpilot_pytest_lead2 pytest tests/test_permission_matrix.py` →
     私有库上跑到 **62% 进度零红**（而全量里它 **341 条全红**，是最大的一坨）。

⇒ **判据成立：同一批测试文件，共享库上全红、私有库上全绿 ⇒ 红来自争库，不是代码。**

#### 争库的成因（有代码依据，不是猜）

`tests/conftest.py:35-37` 的库名来自 `TP_TEST_SCHEMA`，默认 `testpilot_pytest`；
`session` 级 fixture 在会话开始 `DROP DATABASE` + `CREATE`（`:89-93`），结束再 DROP（`:109`）。
两个 pytest 进程若同时跑，**后起的那个会 DROP 掉前一个正在用的库**，前一个进程手里
所有 engine 立刻变成「表/列不存在」—— 表现就是满屏 1054。

本轮时间线佐证：全量跑到中途，我在同一个工作区里跑了 `tests/test_workbench_stats.py`
（当时为了验 `ui_scenario` 那条断言），它自己就撞了 `alembic CommandError` 并 11 errors ——
**那次是我自己制造了争库**。这条要自己认：不是全量的错，是我在全量在飞的时候插了一次并发跑。

#### 这条结论怎么用（避免下一个人白追 1705 条）

- 全量 pytest **必须独占**：跑之前确认没有第二个 pytest 进程，跑的时候不要并行起单文件。
- 要单跑某个文件，用 `TP_TEST_SCHEMA=testpilot_pytest_<你的名字>` 开私有库
  （`tests/analysis/test_d606_created_by.py:17` 的注释本来就写了这个口径）。
- 「1705 failed」这个数字**不能当代码债读**。真要判断本批有没有引入红，看的是
  私有 schema 下的复跑结果：`test_ui_case.py` 19/19 绿、`test_permission_matrix.py` 零红。

#### 顺带核到的环境事实

库里当前存在 `testpilot` / `testpilot_e2e` / `testpilot_g2` / `testpilot_pytest_lead`。
`testpilot_e2e` 停在 **0119**（e2e 的 webServer 每轮会自己 upgrade，所以不影响 e2e）；
`testpilot_g2` 与 `testpilot_pytest_lead` 是**子 agent 留下的私有库**，不在本项目三库清单里，
按口径不自行删（删库属破坏性动作），记在这里等业主处置。
#### S.7 订正（同日深夜，第二、三轮复跑把定性做完整）

上面那轮复跑我**只换了库名、没保证独占**，于是又撞了一次自己：两个 probe 用同一个
`testpilot_pytest_lead2`，第二个的 `DROP+CREATE` 把第一个正在用的库拆了 ⇒ 11 errors
`alembic CommandError`。**这个错误形状（Online migration expected to match one row）
就是「库被人从脚下抽走」的指纹**，认得它以后不必再查。

换全新独占库名 `testpilot_pytest_zz` 重跑 `tests/test_permission_matrix.py` 整份：

| 跑法 | 结果 |
|---|---|
| 全量 pytest（共享库，中途我自己插了并发跑） | **341 failed** |
| 私有库但与其他 probe 并发 | **79 failed / 262 passed**（同一句 1054） |
| **独占 + 全新库名** | **343 passed / 0 failed**（25:03） |

⇒ 争库定性彻底坐实，而且**同一份文件的三种结果只差在「有没有并发」这一个变量上**。

「私有库上仍见 1054 是不是还藏着第二个独立 bug」这条疑虑也排除了：直接查库实况，
`testpilot_pytest_lead` 与 `testpilot_g2` 两枚残留库的 `alembic_version` **是空表**、
`app_user` **没有 source 列** —— 它们是上一场 upgrade 没跑完就被中断留下的**半成品库**，
不是 head。这正好解释为什么在那两枚库上复跑会撞 1054：**复跑要用全新库名**，
不能捡上一场留下的同名库。

**给下一个人的硬口径**：

1. 全量 pytest **独占**跑，跑时不要并行起单文件（AGENTS.md §2 把 `testpilot_pytest`
   划给 pytest 独占，这条是它的执行细则）。
2. 单文件复跑用 `TP_TEST_SCHEMA=testpilot_pytest_<自己的名字>`，且**名字不要复用**——
   残留库可能是半成品（无 alembic_version、缺列），捡来就是满屏 1054。
3. 看到 `1054 Unknown column` 或 `Online migration expected to match one row`，
   先怀疑库、不要先怀疑代码。
4. 残留库清单（等业主处置，不自行删）：`testpilot_g2`、`testpilot_pytest_lead`、
   `testpilot_pytest_zz`（后两枚是本轮复跑造的）。

#### 端点与入参形状备忘（省得下次再猜）

删除定时任务是 `POST /schedule-tasks/{id}/delete` 带 `{project_id, task_id}`
（本仓破坏性动作一律 POST，不是 DELETE）；报表定义是
`POST /analysis/report-definitions/{id}/delete`；创建定义时 `dimensions` 是
`list[dict]`（`[{field: 'module'}]`）**不是**字符串数组，指标字段名是 `measures`
不是 `metrics`（`rd_schemas.ReportDefinitionIn:24-35`）。
