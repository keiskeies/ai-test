# MeterSphere 复刻缺口台账（2026-12-15 重做版）

本台账是**唯一现行口径**，全部由本轮重新清点得出，**不引用** `docs/2026-12-08-metersphere-full-parity-plan.md`
与 `docs/2026-12-14-*` 的旧结论（业主原话：「不要参考之前的文档」）。

## 0. 证据从哪来（全部可复跑）

清点一律靠脚本机械抽取，不靠人眼扫。**五把尺子在 `web/scripts/parity/`（已入版本库）**，
产物写 `web/.tmp/parity/`（gitignore）—— 尺子进库、**读数不进**：生成物一旦提交就有第二套真相，
MS 源码升级后旧 JSON 还会假装自己仍是事实。

```powershell
python web/scripts/parity/ms_endpoint_scan.py   # 需 MS 源码在 D:/item/metersphere（MS_SRC 可覆盖）
python web/scripts/parity/tp_surface_scan.py    # TP_REPO 可覆盖仓库根
python web/scripts/parity/tp_pages_scan.py
python web/scripts/parity/ms_ctrl_rollup.py     # 读上一步的 JSON
python web/scripts/parity/gap_matrix.py         # 读上两步的 JSON → gap-matrix.md
```

| 产物 | 由谁生成 | 内容 |
|---|---|---|
| `ms-endpoints.json` / `.md` | `ms_endpoint_scan.py` | MeterSphere **1340** 个 HTTP 端点 + 权限串解析 + 审计/通知/Owner 标注 + Spring 真实路径拼接 |
| `ms-controllers.md` | `ms_ctrl_rollup.py` | 156 个控制器分组，含 TestPilot 候选提示 |
| `ms-live-walkthrough.md` | 实站浏览（192.168.1.5:18000） | 逐页实录：真实路由、页签、列名、按钮、通知数量（**人工实录，不可复跑**） |
| `tp-surface.json` / `.md` | `tp_surface_scan.py` | TestPilot **643** 个 `@service`、33 条裸路由、236 个权限位、72 条哈希路由、9 组 / 53 个菜单叶子 |
| `tp-pages.json` / `.md` | `tp_pages_scan.py` | TestPilot **69** 个路由页的页签/按钮/列/testid/权限位/空态变体 |
| `inv-ms-fe-api-ui.md` | 前端清点子代理 | MS 接口测试 + UI 测试逐页清点（68 KB，工作稿在 `web/.tmp/`） |
| `ms-ui-track-perf.md` | 前端清点子代理 | MS 测试跟踪 + 性能逐页清点（112 KB），含 `MsTableColumn`/`v-permission` 语义 |
| `gap-matrix.md` | `gap_matrix.py` | 权限点 ↔ 模块的机械判定：193 项中 **171 有 / 18 缺 / 4 裁定不做** |

> 上表「缺 18」是**机械口径**（模块语料里找不到「实体词 ∩ 动作词」就算缺），比 §2 的
> 11–12 条多出一截，因为里面还含已复核的假缺口与已裁定的不做项 —— 两个数不是一个东西，
> 引用时别混。D670 落地后该矩阵自动从 20 缺降到 18（`api_definition_copy` 补上 COPY）。

端点计数与 `grep` 对账：1354 个 `@(Get|Post|Put|Delete|Patch)Mapping` + 16 个多路径注解，
与脚本 1340 行 + 类级前缀剔除后的残差一致（类级 `@RequestMapping` 是前缀不是端点，曾多算 187 条）。

## 1. 三条业主裁定（贯穿全台账，写死）

1. **第三方的都不做** —— 缺陷双向同步（Jira/禅道/Tapd/azure-devops/飞书项目）、代码库同步（GitLab/SVN）、
   认证源（LDAP/CAS/OAuth2/网关）、第三方通知渠道（钉钉/企微/飞书机器人）、Jenkins 集成。
   `v-xpack` 企业版特性同样不做（MS 前端 `removeChild`，社区版本就不显示）。
   注意区分**自有功能**：`api_sync_source_*`（OpenAPI 在线同步）、`integration_*`（platform_ops）不是第三方集成。
2. **对齐交互全集** —— 脑图要节点增删移、拖拽排序与改父、右键菜单、键盘流、字段就地编辑、
   评审判定标记、勾选态入计划。有取树接口 ≠ 交互齐。
3. **性能报告对齐、脚本用自有格式** —— 报告面（列/指标/图表/对比）对齐 MS；不引入 JMeter/.jmx/JVM。

## 2. 批次 0 —— 后端前置能力（D670 起）

界面层的批量/复制类缺口，有一半根子在后端没有对应服务。先把这批做掉，
否则批次 1 的界面任务会各自临时拼凑，形状不一致。判定过程见 `web/scripts/parity/gap_matrix.py`
（跑出来的明细在 `web/.tmp/parity/gap-matrix.md`，可复跑，不入库），
下表已**逐条去源码复核**，剔除了 9 条假缺口（假缺口及其判据也记在这里，防止后人重踩）：

| D 号 | 缺什么 | MS 侧 | TestPilot 落点 | 优先级 |
|---|---|---|---|---|
| D670 | 接口定义复制 | `PROJECT_API_DEFINITION:COPY_API`（4 端点） | `api_test/case_services.py` 新增 `api_definition_copy` | P1 |
| D671 | 接口用例复制 | `COPY_CASE` | `api_test` 新增 `api_case_copy` | P1 |
| D672 | 执行报告删除 | `PROJECT_API_REPORT:DELETE`（4 端点） | **落点已缩小**：计划报告那份已有 `plan_report_delete`（`testplan/services.py:3430`，R-1 T3 `98b9076`），剩下的只是**单份执行记录**（`run_record`）的删除 → `execution` 新增 `run_record_delete` | P1 |
| D673 | 自定义脚本复制 | `PROJECT_CUSTOM_CODE:COPY` | `project_settings` 新增 `public_script_copy` | P2 |
| ~~D674~~ | ~~报表定义复制~~ | `PROJECT_ENTERPRISE_REPORT:COPY`（4 端点） | **裁定不做**，见下方剔除清单 | — |
| D675 | 评审用例评论 | `PROJECT_TRACK_REVIEW:COMMENT` | `review` 新增 `review_case_comment_*`（需建表 + 迁移 0105） | P1 |
| D676 | 功能用例批量移动 | `BATCH_MOVE` | `functional` 新增 `functional_case_batch_move`（对齐既有 `api_definition_batch_move` 形状） | P1 |
| D677 | UI 元素复制 | `PROJECT_UI_ELEMENT:COPY` | `ui_test` 新增 `ui_element_copy` | P2 |
| D678 | UI 用例复制 + 批量复制 | `PROJECT_UI_SCENARIO:COPY`/`BATCH_COPY`（6 端点） | `ui_test` 新增 `ui_case_copy` / `ui_case_batch_copy` | P1 |
| D679 | UI 用例导入/导出 | `EXPORT_SCENARIO`/`IMPORT_SCENARIO`（3 端点） | `ui_test/case_services.py` 新增 `ui_case_export` / `ui_case_import_*` | P1 |
| ~~D680~~ | ~~插件包上传~~ | `SYSTEM_PLUGIN:UPLOAD`（jar） | **裁定不做**，见下方剔除清单 | — |
| D681 | 文件库批量操作 | `PROJECT_FILE:BATCH`（5 端点） | `filelib` 新增 `file_batch_*` | P2 |

**批次 0 当前状态（2026-12-15 二次核对，逐条读的是前端源码而不是 `git log`）**：

| 状态 | D 号 | 提交 |
|---|---|---|
| 已完（前后端） | D670 · D673 | `c748254` + `67ca8e9` + `2fd9b9e` · `1c89993` + 把手（本提交） |
| 已完（前后端） | D675 | 后端 `ef271d2`；界面 `1d907e3` — 见下方第 1 条 |
| 已完（后端）+ 界面走的是别的路 | D676 · D681 | `2e23f5e` · `1c89993` |
| 已完（前后端） | D671 · D677 · D678 · D679 | 后端 `bfb7022` · `de27b3a`；界面 `db22418`（D671）· `e5c092a`（D677/D678/D679） |
| 已完（后端 + 界面） | D672 | `cdf6720` · `b311f53` — 见下方「D672 落地记录」 |
| 裁定不做 | D674 · D680 | 见下方剔除清单 |

> **本表上一版把这四刀全写成「界面零把手」，是错的**：只查了 `git log` 里有没有对应的
> 前端提交，没查页面上是不是已经有能干同一件事的入口。重读源码后的事实逐条如下。
>
> **同一行还错过第二次（2026-12-18 复验）**：上一版把 D671 · D677 · D678 · D679 记成
> 「已完（后端）· 界面把手待接」，实际四把界面把手**早已在 HEAD 里**——D671 在 `db22418`
> （12-15 12:13），D677/D678/D679 在 `e5c092a`（12-15 14:07），两枚都用
> `git merge-base --is-ancestor` 复核过是 HEAD 祖先，四个 testid（`case-copy` /
> `ui-element-copy` / `ui-case-copy` / `ui-case-export`）在 `web/src/pages`+`web/src/api`
> 下都能扫到。台账那一行是在这两枚之前写的，之后没人回头订正。
>
> ⇒ **教训不是「查 git log」而是「查 git log 到 HEAD 为止」**：这两次错都是拿某个时点的
> 观察当现状。台账是快照，不是真值；开工前按 testid / 端点字符串现扫一遍才算核过。

1. **真零把手只有 D675**（评论）：`review_case_comment_list/add/update/delete` 四个端点在
   `review/services.py:1524/1553/1612/1637`，而 `api/review.ts` 里 `comment` 只有**提交评审结论时
   附带的那句意见**（`submit`/`batchSubmit` 的入参），既没有 per-case 评论列表也没有增删改客户端；
   `pages/caseReviewDetail.tsx` 的 13 处 `comment` 全部属于那个结论弹窗与「意见」列。
   要接还缺一个可复用的评论组件 —— `web/src/components/` 只有 CodeEditor / CommandPalette /
   PermEmpty / ProjectScopePicker，`ui/` `shared/` 里也扫不到 `CommentList` 之类，得新建。
   **【已落地 2026-12-18，`1d907e3`】** 新建 `web/src/ui/ReviewCaseComments.tsx` + 请求层
   `api/review.ts` 四个客户端 + 详情页 ⋯ 里的「评论」入口（`review:review:comment` 位、
   无权限不渲染）。**裁定不抽公共评论组件**：两套评论出参字段逐个相同（review 只多
   `review_id`），但后端契约有三处不同（端点父资源 / perm / update-delete 的入参字段名
   `comment_id` vs `id`），抽出来等于把 import 从文件头搬进 props。抄形态不抄代码：
   两层嵌套、仅创建人可编删、回复带 @name，排版与 `CaseComments.tsx` 同族。
   比那两张多的是一条 `locked` 腿：读面 403 时不给重试也不给写区（重试救不回权限事实，
   写区再出现就是假门）。棘轮 `NO_PRIMARY_BASELINE` 60→61。
2. **D673 公共脚本：把手已接**（`settings/ScriptsPanel.tsx` 行菜单加「复制」+ `copyScript` 客户端，
   本提交）。接的时候顺带修掉一处**假门**：这个面板与环境组面板原先都收同一枚
   `canEdit={project:application:update ∧ project:fake_error:create}`，而它们实际打的端点守的是
   `project:script:*` 与 `env:group:*` —— 一组都不沾。内置 MEMBER（`["*", "-*:delete", …]`，
   `iam/roles.py:14`）没有 `project:script:delete`，却因这枚合成位为真而看见「删除」钮，点了必 403。
   现已改为页面层传 `perms`、`ProjectSettingsTab` 一处按后端真实位逐枚判（同 `api/CaseList.tsx` 的手法），
   四类资产（应用开关 / 误报库 / 环境组 / 公共脚本）各自的 create/update/delete 各管各的按钮。
3. **D676 功能用例批量移动：用户能做的事已经有入口，缺的是端点收敛**。
   `pages/functionalCases.tsx:982` 已经在调 `batchUpdate`，而 `functional_case_batch_update`
   本身就带 `module_id / module_set` 哨兵（`functional/services.py:998`，`module_set=true +
   module_id=null` = 移到未分组）—— 「批量改模块」这件事用户现在就能做。新增的
   `functional_case_batch_move`（`:1109`）是按 api/ui/adb/review 四家同一形状补的**专用移动口**
   （全有或全无 + 重复 id 422），价值在语义更准与前端可共用一个组件，**不在补功能**。
   批次 1 要做的是让「移动到」改走它，`api/functional.ts` 补 `batchMove` 客户端。
4. **D681 文件库批量：把手有了，但发的是 N 次单行请求**。`pages/files.tsx:287/315/362`
   用 `shared/batchRun.ts` 的 `runEach` 逐条串行调单行 `/files/{id}/delete`、`purge`、
   `PATCH folder_id`，`api/filelib.ts` 里 `batch` 零命中。新加的 `file_batch_move/delete/purge`
   与 `file_folder_batch_delete`（`filelib/services.py:604/659/690/737`）是**一次请求 +
   全有或全无**，换过去省往返、且半批失败的口径从「逐条记账」变成「整批不动」。
5. **D675 带的迁移 0105 只验到「能升能降」**：`scripts/check_migration_down.py 0105` 实跑
   up/down/up 通过（表真消失、真回来，并已登记进该脚本的 EXPECT）。**dev 库还没升到 0105** ——
   跑 `scripts/migrate_dev.py` 属破坏性动作，等业主点头；在那之前 dev 环境里评审评论区起不来。
6. **D672 不是「还差一个 report_delete」**。计划报告那份已由 R-1 T3 交付
   （`plan_report_delete`，`98b9076`），本刀只剩单份执行记录的删除，范围比原表更小。
7. **复制类端点的配额门：只有「已建副本那格有真档位」的才接，别当分叉修掉**。
   UI 侧四个建入口（create / copy / batch-copy / import-commit）都带
   `quota_gate(kind="ui", module="ui")`；接口用例的 `api_case_copy` 一处都不带。两边都对，
   区别在**档位存不存在**，不在谁勤快：
   - `module="ui"` 是真档位（`QUOTA_MODULES` 含 ui），硬拦截模式下停用 UI 模块的空间里
     复制会 409 `module_disabled`；`kind="ui"` 不在 `QUOTA_KEYS` 里，`check_quota` 对词表外
     的 kind 明确放行（同文件 `if kind not in QUOTA_KEYS` 那一支），所以**数量那一格今天不改行为**。
     这四行是给业主补 `ui` 那一格时接好的线，不是装饰。
   - 接口用例没有对应档位，而唯一沾边的 `kind="api"` 数的是**接口定义**条数
     （`_count_in_workspace` 那一格 join 的正是 `api_definition`）。传它会造出一条**错的因果**：
     多一条用例却被告知「接口数已达上限」，且那句话指向的动作解不开眼前的请求。
     用例这条路今天整条不受配额约束（`api_case_create` / 批量 / 回收恢复都无配额门），
     只给复制加一道 = 「新建建得出来、复制被拦住」。
   `quota_gate` 本身只在 `project_id` 为空时短路，kind 是**原样透传**给 `check_quota` 的
   （`shared/quota_gate.py`），所以「传了等于没传」这件事由 `check_quota` 的词表判定决定，
   不是 `quota_gate` 放行。补「接口用例数」/「UI 用例数」那格时，接的是**该链全部建入口**
   （create + copy + 批量 + 用例侧导入），一次接齐，不许只接复制。

**已剔除的假缺口（判据必须留档）**：

- `SCHEDULE`（场景/计划/压测三处）—— `app/modules/schedule/service.py:87` 的
  `SUBJECT_TYPES = ("scenario", "plan", "plan_report", "perf_case", "openapi_sync", "retention_cleanup")`
  已覆盖，定时能力是**通用调度器**而非每模块一套端点，MS 的分模块端点形状不是缺口。
- `PROJECT_TRACK_HOME:READ` —— `track` 模块 11 个服务（`track_coverage` / `track_pass_rate` /
  `track_failed_top` / `track_review_rate` …）就是跟踪首页。
- `RELEVANCE_OR_CANCEL` —— `review_case_associate` / `review_case_disassociate` /
  `review_case_batch_disassociate` 已存在。
- `PROJECT_FILE:MOVE` —— `filelib/schemas.py:123` 的 `FileUpdateIn` 已带
  `folder_id` + `folder_set`，移动=改名接口的一个分支，缺的是界面入口（归批次 1）。
- `PROJECT_API_DEFINITION:DEBUG` / `EXPORT_API` / `IMPORT_API` / `MOCK` ——
  分别由 `api_debug`、`api_export`、`api_import_preview`/`api_import_commit`、`mock` 模块覆盖。

**另两条是「真缺口但裁定不做」（不是漏看，是设计裁定，写清楚免得下期又当成缺口捞回来）**：

- **D674 报表定义复制** —— MS 那 4 个端点挂在 `PROJECT_ENTERPRISE_REPORT` 上，属企业版
  仪表盘对象；社区版 `v-xpack` 直接摘 DOM，社区用户实际拿不到这条能力（本轮口径：以
  **社区版实际可用**为对齐基线）。而 TestPilot 的报表定义是「数据集 + 布局」的薄封装
  （`analysis/report_definition_services.py`），复制一份布局不产生新信息，用户真正要复制的是
  报表**实例**（已做）。**判：不做。**
- **D680 插件包上传** —— `platform_ops/models.py:66` 的类注释是本仓的显式裁定：
  「插件清单只做登记：当前版本没有动态装载点」，`plugin_meta` 的 `note` 字段把这句话原样
  回吐给界面。做一个 jar 上传口的后果是「文件收下了、没人读」——正是业主第 1 条点名的
  假功能形状（`填了看着生效、执行时无人读`）。真做插件装载需要一个沙箱装载点，那是独立
  一期工程，不是补一个端点。**判：不做**；批次 1 只把登记表单的字段补齐（`kind` 词表走
  `plugin_meta`，不在前端硬编码）。

> **口径教训**（写进台账是因为它错过两次）：判定能力存在与否，不能按「服务名前缀」匹配 ——
> `api_export` 不带 `api_definition_` 前缀、导入导出/上传类端点走 `routes.py` 而不在 `@service` 里。
> 正确口径是**模块作用域内的实体词 ∩ 动作词**，见 `gap_matrix.py` 表头注释。

## 3. 批次 1–4 —— 逐页逐按钮的界面缺口

按域四分，各自独立台账，D 号段互不重叠（避免并行时撞号）：

| 批次 | 域 | D 号段 | 台账 | 状态 |
|---|---|---|---|---|
| 1 | 接口测试 + UI 测试 | D510–D549 | `docs/2026-12-15-gap-B-api-ui.md` | 未写 |
| 2 | 测试跟踪（用例/计划/评审/缺陷/首页/报告） | D550–D589 | `docs/2026-12-15-gap-C-track.md` | 工作稿已成（40 号已占满，P0×1 / P1×17 / P2×其余） |
| 3 | 性能 / 报表 / 工作台 / 各模块首页 / 分享 | D590–D629 | `docs/2026-12-15-gap-E-perf-report.md` | 未写 |
| 4 | 系统设置 / 工作空间 / 项目设置 / 权限体系 | D630–D669 | `docs/2026-12-15-gap-D-settings.md` | 未写 |

**规矩**：调研过程中的工作稿允许写在 `web/.tmp/`（gitignore，散会即失），但**开工前必须
提升为 `docs/` 里的正式文件再提交** —— 否则一份提交了的任务卡表指向四个 gitignore 的
临时文件，等于没有台账（`README` 那批指向已删 docs 的死链就是同一类事故）。
每条缺口必须带：缺什么 / 为什么算缺口（MS 侧 `文件:行`）/ TestPilot 改哪里 / 优先级。

本台账 §3 在四份分台账落盘后汇总为总表：缺口总数、P0 清单、按文件的改动热力排序、
以及跨域共用件（脑图、批量菜单、导入导出向导、报告详情壳）的合并任务。

## 4. 顺带发现的既有缺陷（非复制刀引入，按发现顺序编号）

### R159 —— 接口用例的「人工排序」整条是死的（P2，**不是** MS 对齐缺口）

发现于 D671 复验（读 `api_case_copy` 的落位依据时发现依据不成立）。四条事实由源码核对，
**不含任何实测数据**（没查过库）：

1. `api_case.sort` 这一列**今天没有任何一条路会把它写成非 0**：建用例的两个入口
   （`case_services.py` 的 `api_case_create` 走 `CaseCreateIn.sort` 缺省 0、`api_case_copy` 写死 0）
   之外，只有 `api_case_update` 能改它；而前端两处 body（`web/src/api/CaseList.tsx` 的
   create / update）都没有提交过 `sort` 这枚键，`api_case_list` 也不收排序参数。
2. `api_case_list` 排的是裸 `ORDER BY sort, id`，**没接** `shared/reorder.sort_key`。
3. 由 1 + 2：`sort` 这一级恒等于平手，真实次序由兜底键 `ApiCase.id` 决定 —— 那是
   `String(36)` 的 uuid4 串（`core/db.py::new_id`）。按字符串升序 ≈ **随机位置**：
   稳定（uuid 不变，刷十次同一个位置），但既不在最前也不在最后。
4. 全仓 11 个 `*_sort` 端点里，**用例类的三家都有**（`adb_case_sort` / `ui_case_sort` /
   `functional_case_sort`），且这三家的列表都接了 `sort_key`（`adb_test/case_services.py`、
   `ui_test/case_services.py`、`functional/services.py` 各一处）；`api_definition_sort` 也在，
   定义列表同样接了。**只有 `api_case` 有 `sort` 列、按它排序、却没有 reorder 端点** ——
   它是本仓这一族里的异类。

**MS 侧口径（这一条决定它不算对齐缺口，别照抄本仓直觉）**：MeterSphere **v2.10** 源码里
`pos` 只挂在**模块树**表上 —— `system-setting/backend/src/main/resources/db/migration/V51__api_definition.sql:9`
的 `api_module.pos`（注释 "Node order"）、`V40__test_case_node_add_pos.sql` 给 `test_case_node`
加 `pos`。而 `api_definition` / `api_test_case` **两张表从来没有过 pos / sort / order 列**
（`api_test_case` 的建表列集见同文件 :36–50，全量 `grep` 过所有 `.sql`：给这张表加过的
只有三个 index）。也就是说 **MS 的接口用例列表没有「人工拖拽排序」这个功能**，它的次序来自
前端传的 `OrderRequest`（列排序）经 `ServiceUtils.getDefaultSortOrder` 兜底
（`framework/sdk-parent/sdk/.../ServiceUtils.java:43`）。
所以本条**不是** MS 有而我们没有的缺口，而是**本仓自己的列语义与兄弟实体不一致**。

**两个修法都要业主拍板，不要顺手挑一个**：

- **A. 补齐成和兄弟一致**（`api_case_sort` + `sort_key` 前缀 + 前端拖拽，逐字照 `adb_case`）：
  代价是给一个 MS 没有的功能做界面，而且**光加 `sort_key` 修不好现象** —— 全表都是 0 时
  `sort_key` 只是把「随机」换成「另一种随机」，必须连拖拽一起上才有意义。
- **B. 删掉 `api_case.sort` 这一列**（连 `CaseCreateIn.sort` / `api_case_update.sort` 一起摘），
  列表改按 `created_at` 或名字排：**这才是 MS 的真实形状**，也顺手消灭一个永远为 0 的死列。
  代价是要一条迁移（`0105` 之后），并且要把「副本落在哪」这条注释重写。

我倾向 B：一个恒为 0、无人写入、MS 也没有的列，留着只会让下一个读代码的人再猜一次
（我自己就在这儿猜错了）。但删列属改数据形状，**没点头之前本刀一行都不动**，
只在注释里把事实写清楚并指向本条。

优先级 P2 的理由：位置稳定（不是每次刷新都跳），所以它不是坏数据，只是「说不清为什么
在这儿」；但它会让 D671 的复制副本凭空插在列表中间，用户会以为复制出了问题 —— 所以
不该长期挂着。**本刀不修**（复制刀的判据是不改列表既有行为，改了就没法用「复制前后
列表一致」来验复制）。

> **工具教训**（同一轮踩到的两条）：
> 1. 任务给的 MeterSphere 源码路径写作 `D:\metersphere`，**该路径不存在**。实有两份独立 clone、
>    同一 commit `9bd1f99`：**`D:\item\metersphere`** 与 **`G:\meterspher`**（计划文档「基线二」写的
>    就是后者）。`ls /d/*/` 这种一层通配扫不到 `D:\item\metersphere`，差点让我写成「参照源码不存在」。
>    查 MS 口径前先 `ls -d /d/item/metersphere /g/meterspher`。
> 2. **别把 MeterSphere 的版本号读成 3.x**：根 `pom.xml` 第一个 `<version>` 是
>    `<parent>spring-boot-starter-parent</version>` 的 **3.2.9**，MS 自己的版本在下面
>    `<properties><revision>2.10</revision>`。这份 clone 确认是 **v2.10**，与本项目对齐目标一致
>    （我一开始读成 3.2.9、差点据此立一条「基线版本对不上」的假警报）。

### D672 `report_delete` 开工前必读的三条约束（对着源码复验过，不是照抄 R-1 T3 会话的话）

D672 只剩「删单份执行记录」这一半（R-1 T3 已交计划容器那份 `plan_report_delete`）。
T3 落地后 `run_record.report_id` 指向一份 `plan_report` 容器，删 run 行因此有了副作用。
三条都在源码里复核过：

1. **删 run 行会把已收尾容器的七个计数往回改，而且是静默的**。`_link_results` 数 run 的谓词是
   `project_id` + `trigger != 'debug'` + `(subject_type, subject_id)` 配对
   （`testplan/services.py:2606–2622`），**不按 `report_id` 过滤**。所以少一行 run 不是「这份报告
   少一条记录」，而是「这些关联行没跑过」—— 计数能从 7 掉到 0。`_finalize_report` 幂等，
   但**只在它被再调一次时**成立；删完没人通知，报告就停在一个错的旧数上。
   ⇒ D672 删完必须重算受影响容器的收尾，而不是只删行。
2. **`plan_report_item` 不指向 run**（`models.py:490` 明写「不存任何 run 指针」，无 run_id 列），
   它 `link_id` 指 `plan_case_link`。真正指报告的是 `plan_case_link.last_report_id` / `last_status`
   （`models.py:201` 起，R-1 T1 / 0104 在这条线上开了「有写入方的例外」），写入点
   `services.py:3959`。**读侧对这两个键零兜底**：全仓只有 ⑥ 那一处在写，没有任何一处读时
   join 或校验报告还在 ⇒ 删报告后点「最近报告」会指向不存在的 id，是死链而不是空态。
   ⇒ 删 run / 删报告都要顺手把指向它的 link 行改口（清 `last_report_id` 还是留旧值标灰，
   是本刀要定的产品口径，别顺手清空）。
3. **执行中的容器不许静默删**。判据照抄 `plan_run_terminal` 算 `left` 那一句
   （`services.py:4035`：`project_id` + `report_id` + `status IN INFLIGHT_STATUSES`，
   `INFLIGHT_STATUSES = ("queued", "running")` 在 `:2524`）：**有就 409**，别删一半。
   ⚠ 别拿 `plan_report_delete`（`services.py:3435`）当先例照抄 —— 它**没有**任何执行中判据，
   直接级联删明细再删头。那一份是「计划容器」语义，本刀是「单条执行记录」，形状不同；
   执行中这道门是 D672 自己要新写的，不是继承来的。

**为什么今天还没炸**：全仓 `grep` 过，**目前没有任何一处删 `run_record`**（没有 `sa_delete` 打在
`RUN_RECORD` 上，retention 也不碰它）。上面三条都是**潜伏**的，D672 是第一个能让它们生效的写入口。
所以这不是「修个已有 bug」，而是「第一个动手的人必须把门带上」。

**还有一条实现陷阱**（T3 会话踩过，理由在 `_finalize_report` docstring 第 1 条）：
**不许在 `_finalize_report` / `plan_run_terminal` 里自己 `commit`** —— 那条桥用 savepoint 包住收尾
再 RELEASE + commit，在里面 commit 会让半份聚合变成 savepoint 也撤不回的事实，而异常照样被桥
吞成一行日志。D672 若要在删除后重算收尾，事务边界要落在**调用方**。

### D672 落地记录（`cdf6720` 后端 + `b311f53` 界面）

上面三条约束逐条变成了判据，一条不落：

- **执行中不许删**：`status in INFLIGHT_STATUSES` → 409 `conflict`，判据与收尾 ④ 同源
  （共用 `INFLIGHT_STATUSES`，不另立第二套词表）。**没有「强制删除」按钮** ——
  正在跑的 run 被删，worker 跑完回来写结果时行已没了，用户看到的是「我明明跑了，
  报告里没有」。把静默消失做成一个按钮不是产品功能。
- **删完重算容器收尾**：`_finalize_report(db, project_id, str(rep.plan_id), str(rep.id))`。
  事务边界落在 `run_record_delete` 自己（照上面那条实现陷阱），`_finalize_report` 只 flush。
- **`link.last_report_id` 不动**：全仓那个键零读侧消费（本轮复验），清空换不来任何正确性，
  只会销毁一份已经发生过的历史事实。等真有读侧了再按那时的需要定口径。

**顺带补掉 T3 留的一处漏项**：`execution/models.py:38-39` 明写「报告被删时由计划侧置回 NULL
（**T3 的活**）」，但 `plan_report_delete` 从没碰过 `run_record.report_id` —— 删一份报告后它名下
的 run 行仍指着不存在的 id，是真死链（当前零读侧所以看不见）。现在同事务置回 NULL。
NULL = 「未纳入执行容器」，不猜别的值（0092 同款纪律）。

**为什么实现走反射表而不是 import `RunRecord`**：领域模块间零横向 import（import-linter 契约 1），
所以 testplan 侧用已备的 `RUN_RECORD = table(...)`，`lint-imports` 仍是 4 kept 0 broken。
代价是 `table()` 少一列**不会**在导入时炸，会在第一次执行 SQL 时炸 —— 所以单测里有一条零依赖
的源码门（腿 E2）把那个时机提前。

**界面落点不在计划报告明细页，在运行记录页**（`web/src/pages/runs.tsx`）：明细行
（`PlanReportItemOut`）**不存 run 指针**，它是「生成时刻的结论快照」，删它等于改写历史；
`run_record` 才是执行事实本身。D424 裁定表当时明确不渲染这一项，理由逐字写在该处注释里
（「后端没有单条删除的写路径……等接口落地再补」），D672 就是那次落地。
权限位复用 `testplan:report:delete`（与「删一份报告」同一位）—— 前端另立一位会立刻对不上，
有 `testplan:run:delete` 的人后端照样 403。

**验证**：后端 `tests/test_d672_run_record_delete.py` 六条（腿 A–E）6 passed；
变异实测两条 —— 摘掉执行中判据 ⇒ 只红腿 A；摘掉 `_finalize_report` ⇒ 腿 B 与腿 E1 双红。
前端 `runs.test.tsx` 43 passed（+2）；变异实测 —— `canDeleteRun` 改恒真 ⇒ 只红「无权限不渲染」。
真浏览器已看：⋯ 菜单三项「复制链接 / 请解释这次失败 / 删除」，删除置底，确认框文案与红色
危险钮正确；并真删了一条 2026-12-12 的调试记录（13 → 12 条，`run_row_left = 0`）——
那一击是我在界面上先点了确认钮才想取消，属操作失手，但它恰好把「删除真能跑通」验证到了。

## 5. 开发期验收口径（业主第 4 条）

- 每个步骤做完**只跑该步的单元测试** + 代码 review + 真浏览器看界面；
  **不跑 e2e**，等全部任务开发完再统一精简组合后跑一次。
- 布局类结论必须在真浏览器里量（vitest 的 jsdom 没有排版引擎，列挤爆/横向溢出全是绿的）。
- 不建 worktree、不开 slot；唯一工作区 `D:/item/ai-test`、分支 `main`；改前重读文件、小步提交。
- 子代理不许跑 git 写命令、不许跑迁移、不许碰端口与数据库、不改 `schema.d.ts`。
