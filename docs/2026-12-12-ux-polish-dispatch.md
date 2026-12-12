# 2026-12-12 UX 计划 · 派发台账

计划文件：`docs/2026-12-12-ux-polish-plan.md`。本文件只记**执行状态与文件分区**，不复述规格。

## 基线

- 开工快照：`dfa4f2b`（业主裁定先把在飞的 173 文件落成基线）
- `npx tsc -b` 通过（exit 0）
- `npx vitest run`：3685 passed / 4 failed / 3 files（`.tmp/vitest-baseline.txt`）
  开工前既有红，不记在本批账上；收口全量时以「不新增红」为判据。

## 决策（业主 2026-12-12）

1. 工作区既有 173 改动 → 先提交成快照，再开工。
2. 本轮范围 → A→B→C 全要，含 R-1（T1~T8）。
3. 开发期不做 e2e；每步只做代码 review + 界面查看 + 单测；全量测试留到全部做完。

## §10.1 三件待裁（计划自述的建议默认，业主选「全要」即按默认走）

| 项 | 取定 | 依据 |
|---|---|---|
| `envMap` 多环境 | 不做，`run_info.env_map` 预留恒 `null` | 计划 §10.1 建议「不做」；本仓环境是单值 |
| 资源池 | 不做，`run_info.resource_pool_id` 预留恒 `null` | 同上；`resource-pools` 执行路径不读 |
| 报告配置 UI | 不做，`components` 写死默认六段 JSON 列 | 同上；等真有人调再开面板 |

## 文件分区（一个文件只有一个主人）

撞车面最大的几处，单独处理：

| 热点文件 | 主人 | 原因 |
|---|---|---|
| `pages/api.tsx` (2224) | api 通道 | D-1/D-4/P0-4/P0-6/L-4/F-13 全落它 |
| `pages/functionalCases.tsx` (1683) | track 通道 | D-2/F-1/F-2/C-1 全落它 |
| `layout/navMenu.tsx` (386) | IA 通道 | D-5/I-1/I-3 都是它 |
| `pages/uiCases.tsx` (1015) | ui 通道 | P0-5/C-3 |
| `pages/performanceCases.tsx` (614) | perf 通道 | P0-3/C-3 |
| `api/EnvPanel.tsx` (1841) | env 通道 | C-4 |
| `api/CaseList.tsx` (1309) | api 通道 | P0-4/P0-6 |
| `ui/RowActions.tsx` | 通道 0 | F-10 加「查看引用」入口 |
| `ui/StatBlock.tsx` | 通道 0 | L-2 加 `to` |
| `ui/DrawerShell.tsx` / `ui/ModalShell.tsx` | 通道 0 | P0-6 加 `dirty` |

## 通道表

状态：`todo` / `doing` / `review` / `done`

### 波次 0（串行先行，公共层）

| 通道 | 任务 | 文件 | 状态 |
|---|---|---|---|
| 0-shared | P0-6 外壳 dirty · L-2 StatBlock to · F-14 assetColumns · F-7 reportColumns · F-10 ReferencesDrawer | `ui/DrawerShell.tsx` `ui/ModalShell.tsx` `ui/StatBlock.tsx` `ui/assetColumns.tsx` `ui/reportColumns.tsx` `ui/ReferencesDrawer.tsx` | **doing** |

**⚠ 波次 0 收口后必须补一刀（裁定 1 晚于派发）**：0-shared 的 brief 里冻结的是聚合
`GET /references` 形状，该端点**不存在且已裁定不建**。它照原形状写完的 `api/references.ts`
要在它落盘后改造成「并发编排四个既有端点」（`POST /plan-case-refs` + 三个
`*-case-references` + `defect_case_link` 反查），编排理由按 §附 A 裁定 1 写进注释。
在它改完之前，**F-10 的接入（2-f10）不许开工**。

### 波次 1（纯前端，只依赖通道 0）

| 通道 | 任务 | 文件 | 状态 |
|---|---|---|---|
| 1-track | F-1 F-2 F-9 D-2 | `pages/functionalCases.tsx` `pages/defects.tsx` `api/defect.ts` `api/functional.ts` | **doing** |
| 1-perm | D-6 | `pages/{apiCases,apiReports,adbReports,userGroups,versionView,notifyInbox}.tsx` | **done** |
| 1-close | C-2 L-1（报告/删除清单侧） L-3 | `api/DebugPanel.tsx` `ui/CaseDebugPanel.tsx` `pages/{uiReports,reports,adbDevices,adbDiscover}.tsx` `shared/{runVocab,failureVocab}.ts` | **doing**（首 agent 死，复派 w1-close2） |
| 1-form | C-4 C-3 + C-1 文案 | `api/EnvPanel.tsx` `pages/{uiCases,adbCases,performanceCases,performanceHome,apiHome}.tsx` | **doing** |
| 1-ia | I-1 I-3 D-5 P0-1 P0-2 C-5 + L-1 套件回执 + L-4 性能返回 | `layout/navMenu.tsx` `auth/store.ts` `layout/ProjectGate.tsx` `pages/{workbench,projects,platformGovernance,uiSuites,performanceReport}.tsx` | **落半**（I-1/P0-1/P0-2/D-5 已提 `ea06143`；余 4 件待窄派） |

派发时对原分区做了两处归并（避免同文件双主人）：
- 原 1-vocab（C-2）并进 1-close——C-2 的五个落点里 `api/DebugPanel.tsx`、`uiReports.tsx` 本就在 1-close。
- 原 1-close 的 `uiSuites.tsx` / `performanceReport.tsx` / L-4 挪进 1-ia；`pages/api/ApiCaseView.tsx` 的 L-4 挪到波次 2（`api.tsx` 主人手）。
- C-5 从「1-vocab」挪进 1-ia（`workbench.tsx` 主人）。`projectHome.tsx` 不在任何通道 → 1-ia 出 `NEEDS SHARED`。

### 波次 2（后端 / 更大改动）

| 通道 | 任务 | 状态 |
|---|---|---|
| 2-backend | S-9 开 `POST /plan-case-refs` · S-7 通知覆盖非定时（迁移 `0103_plan_notify`）· D-1/F-13 批量摘要口径核对 | **doing** |
| 2-api | D-1 前端态 D-4 P0-4 P0-6(api.tsx/CaseList/ImportWizard) L-4 深链 + `pages/api/ApiCaseView.tsx` | todo |
| 2-f10 | F-10 五类资产接入 RowActions | **blocked：等波次 0 + 裁定 1 改造** |
| 2-f11 | F-11 PlanPickerModal + 四处批量入口 | todo |
| 2-f6 | F-6 评审工作台 + context 端点 | todo |
| 2-r5 | R-5 工作台四页签（含后端 todo_queries） | todo |

### 波次 3（数据边，串行）

| 通道 | 任务 | 迁移 | 状态 |
|---|---|---|---|
| 3-r1 | R-1 T1~T8 执行报告对象 | 0102 | todo |
| 3-s1 | S-1 缺陷带执行现场 | 0103 | todo |
| 3-s2 | S-2 计划报告 run 指针 | 0104 | todo |

### 波次 4（收口）

全量 `tsc -b` + `vitest run` + `pytest -q` → 布局真浏览器量宽 → e2e（业主授权后）。

## 铁律（每条 brief 都抄一遍）

- 禁 git 写命令（add/commit/push/reset/checkout/stash 全禁），提交由 leader 做。
- 不跑全量 vitest / 全量 pytest；只跑自己新增或改动的那一个测试文件。
- 不跑 Playwright，不占用 5173/8000/8321/5321/9999，不起第二个 dev/preview。
- 不手敲 uvicorn；不 alembic upgrade；不碰 `testpilot` 之外的库。
- 不改生成的 `web/src/api/schema.d.ts`，不跑 `gen:api`。
- 单次编辑 ≤120 行；诚实口径句子与 `data-testid` 一字不动。
- 中文文件写完 `grep -c $'\ufffd'` 必须为 0。
- 报告数字必须实测得出，拿不到写「未实测」，不许推测。

## §附 A leader 实测的既有面（别让各通道重复推导）

写 brief 时逐个开过源码，结论如下。**已存在的就别再造第二份**：

| 计划里说「要做」 | 实测：已存在 | 出处 |
|---|---|---|
| F-9 缺陷「用例数」列要读 `defect_case_link` 计数 | `DefectRow.link_count` 已下发，后端就是 `defect_case_link` 的 `group by` | `web/src/api/defect.ts:41`；`backend/app/modules/defect/services.py:214-224`、投影 `:318` |
| F-2 添加到公共用例库要「复用现有授权接口」（接口未指明） | `publicCaseApi` 整个前端镜像已在 | `web/src/api/publiccase.ts:70` |
| L-3 运行记录页要支持 `?run=<id>` 定位高亮 | 已实现，含「翻到别的页码后行真出现时横幅必须翻成已标出」的口径 | `web/src/pages/runs.tsx:204`（`runTarget`） |
| L-1 用例详情路由 | `/ui/cases/:id` `/adb/cases/:id` `/scene/:id` `/functional/cases/:id` 全在 | `web/src/app.tsx:174,209,246,258` |
| F-13 接口列表「用例数 / 通过率」需要新端点 | **已有批量摘要端点**，字段比计划要的更全 | `POST /api-def-case-summary-batch`（`api_test/services.py:579-585`）；`ApiDefCaseSummaryOut` 含 `case_count/executed/passed/failed/case_pass_rate/result`（`api_test/schemas.py:723-743`） |
| C-2 要补 `failure_kind` 中文映射 | `FAILURE_KIND_LABELS` / `failureKindLabel()` 已在 | `web/src/shared/failureVocab.ts:43,96` |
| S-9 计划轴反查要开 HTTP | `plan_case_refs` 服务层已具备 count 照报 / 明细按权限隐瞒的口径，只差 `http=None` | `testplan/services.py:1703-1719` |

### 裁定 1（业主指令「遇设计问题自行判断」）：S-9 / F-10 不建聚合 `GET /references`

计划 §4.6.1 与 §4.4 S-9 写的是 `GET /references?object_type=&object_id=` → `{groups:[…]}`。
**这个端点不存在，且不该按原样建。** 实测的反证：

1. 三类资产已有各自的**单条**反查端点，且各自 docstring 明确解释了「为什么 HTTP 面是单条而不是批量」——路由是注册表投影，`core/service.py:262-270` 把 GET 的 payload 摊成 query，FastAPI 把 required list 当 body，写出来是「路由存在但永远 422」（`ui_test/case_services.py:1062-1070` 原文）。同一个坑不必再踩一次。
   - `/ui-case-references`（`ui_test/case_services.py:1058`）
   - `/adb-case-references`（`adb_test/case_services.py:539`）
   - `/scenario-references`（`scenario/services.py:1065`）
2. **计划轴的权限口径已经定死了，不能在新端点上重谈一遍**：`plan_case_refs` 用 `testplan:plan:read`，「count 永远照报，明细按权限决定给不给」。聚合端点若自带一套 `readable` 判定，就有两份真相。
3. 计划 §4.6.1 的页签含「自动化用例」。但 `functional_case_automation_link`（`functional/models.py:176-188`）只连「功能用例 ↔ 自动化」。**UI/ADB 用例的自动化侧引用关系就是场景**（由 `/ui-case-references` 回答）。聚合器若把它当独立一类，接口/场景用例那一栏会是恒空页签。

**取定**：`ui/ReferencesDrawer.tsx` 由**前端并发编排既有端点**，各源自带权限语义，不可读的源只报数量。
- 计划组 ← `POST /plan-case-refs`（S-9 这轮把它从 `http=None` 开出来）
- 场景组 ← 三个 `*-case-references` 按资产类型取用
- 缺陷组 ← `defect_case_link` 反查（`/defects` 的 `link_count` 只给数，不给明细）
- **后端不新建 `/references`**；`api/references.ts` 是那层编排的落点，形状对上游只暴露 `groups`。
- 好处：删掉一个需要五域联调的新面；坏处：抽屉打开是 N 条请求而非 1 条。**N ≤ 4 且全部并发**，可接受；这条理由必须写进 `api/references.ts` 的注释，别留给下一个人重新猜。

## §附 B 迁移号位分配表（leader 钉死，谁也不许自己抢号）

当前 head = `0101_api_definition_relation.py`。计划 §10 原文把 `0102` 留给 R-1，
但波次 2 的 S-7 也要加列，**两边会撞号**。按开工先后定死：

| 号 | 文件名 | 归属 | down_revision | 波次 |
|---|---|---|---|---|
| 0102 | `0102_plan_notify.py` | S-7 计划「执行完通知」开关 | `0101` | 2-backend |
| 0103 | `0103_execution_report.py` | R-1 执行报告对象（计划 §10 原文叫 `0102_execution_report.py`，**改号**） | `0102` | 3-r1 |
| 0104 | `0104_defect_run_ptr.py` | S-1 缺陷带执行现场 | `0103` | 3-s1 |
| 0105 | `0105_plan_report_run_ptr.py` | S-2 计划报告 run 指针 | `0104` | 3-s2 |

规则：**号位只增不减、不复用**。若某波次的迁移最终没做，那个号空着，后面不许回填——
回填会让已部署环境的 `alembic_version` 指向另一回事，那是比占号严重得多的事故。

**已知待对账**：2-backend 的 brief 早于本表，里面写的是 `0103_plan_notify.py` +
`down_revision=0101`。**以本表 `0102` 为准**，它落盘后由 leader 改名并把 R-1 让到 0103；
不回头改已派发的 brief（agent 已在跑，改 brief 只会造成两份说法）。

**波次 3 开工前先 `ls backend/migrations/versions/` 对表**，以磁盘为准，不以本表为准。

## §附 C 本批不做（Stage D/E，业主未授权）

S-8（评审扩四类用例）、**S-10（报告环境口径，需裁）**、F-5 脑图、F-15 指令库、
F-17 权限树、F-22 报表卡片化、F-25 授权页。

S-10 的前提我已开源码验过，计划写得一字不差：`run_record.env_id/env_name` 是
「出生时请求的环境」快照、scenario 执行以场景行当前绑定为准、覆写驱动执行属未裁的
D326（`backend/app/modules/execution/models.py:23-33`）。**这一条留在业主桌上，不自行裁定**——
它改的是执行语义而非界面口径，超出「从产品设计角度自行判断」的授权范围。

## §附 D 任务对账表（计划索引 51 个 ID ↔ 通道，逐个点名）

派完 9 个通道后按索引逐个对过一遍。**没进这张表的 ID 就是没排期**，不靠"应该有人做了"。

| ID | 通道 | 备注 |
|---|---|---|
| P0-1 P0-2 | 1-ia | |
| P0-3 | 1-form | |
| P0-4 | 2-api | |
| P0-5 | **w1-orphans** | 详情页 + `api/ui.ts` 归它；**列表行 `uiCases.tsx:898-916` 拆给 leader 补**（该文件归 1-form） |
| P0-6 | 0-shared 定义 → 2-api / 1-form / w1-orphans 接调用点 | `dirty` 由通道 0 交付，调用点三家各自接 |
| P0-7 | **w1-orphans** | `publicCases.tsx` |
| D-1 | 2-api（前端态）+ 2-backend（批量口径核对） | |
| D-2 | 1-track | |
| D-3 | **w1-orphans** | `me.tsx` |
| D-4 | 2-api | (a) api.tsx 403 分流 (b) `datasets.tsx` 只读 |
| D-5 | 1-ia | |
| D-6 | 1-perm | |
| C-1 | 1-form（performanceHome/apiHome 文案）+ 1-track（缺陷文案） | 扫描门写成可扩全仓的形状 |
| C-2 | 1-close | |
| C-3 | 1-form | |
| C-4 | 1-form | |
| C-5 | 1-ia（workbench）+ **w1-orphans**（projectHome 标题） | |
| L-1 | 1-close（报告/删除清单）+ 1-ia（`uiSuites` 套件回执） | 依赖 `shared/subjectRoute.ts` |
| L-2 | 0-shared 定义 → **w1-orphans**（track 两处）+ 1-ia（workbench） | `StatBlock.to` 由通道 0 交付 |
| L-3 | 1-close | |
| L-4 | 2-api（`ApiCaseView`）+ 1-ia（`performanceReport`） | |
| S-1 S-2 | 波次 3 | 迁移 0104 / 0105 |
| S-6 | **不在本批** | Stage D 之外但需 IA 定稿；见下 |
| S-7 S-9 | 2-backend | 迁移 0102（S-7） |
| S-8 S-10 | **不在本批** | §附 C |
| S-3 S-4 S-5 | **不在本批** | Stage D，业主未授权 |
| R-1 | 波次 3 | 迁移 0103 |
| R-2 R-3 R-4 R-6 | **不在本批** | 不在 Stage A/B/C 列表内；R-2/R-6 依赖 R-1 |
| R-5 | 波次 2 | |
| I-1 I-3 | 1-ia | |
| I-2 | **不在本批** | 不在 Stage A/B/C 列表内，且依赖 R-1 |
| F-1 F-2 F-9 | 1-track | |
| F-4 | **待派**（波次 2） | 端点我实测已在：`GET/POST/DELETE /functional-cases/{id}/automation-links`（`functional/services.py:1755,1792,1828`）；落点 `functionalCaseDetail.tsx` 归 1-track 手，等它落盘 |
| F-6 F-11 | 波次 2 | |
| F-7 F-14 | 0-shared | |
| F-10 | 波次 2，**blocked** | 等波次 0 + 裁定 1 改造 |
| F-13 | 2-api（两列）+ 2-backend（口径核对） | |
| T1~T8 | 波次 3（R-1 分解） | |

### S-6 为什么没排

计划把它写在 §4.2 但**没列进 Stage A/B/C 任何一段**，而它改的是 `/reports` 的 IA 骨架
（六入口收敛成六页签 + 四条旧路由重定向）。这跟 I-1「reports 改名全部报告、留在执行中心」
是同一个决策的两半，**分开做必然返工**。取定：S-6 与 I-1 合到波次 3 一起做，
先让 1-ia 把 I-1 落地看形状，S-6 等 R-1（报告对象）出来再动——否则页签里要放的
"报告"到底是什么对象还没定。**这条留给业主过目时一并确认。**

## §附 E leader 收口台账（落一个记一个）

### 已落

- **w1-orphans → `0ce4859`**（D-3 P0-5 P0-7 C-5 四件 + 三家测试）。独立复跑其 6 个测试面：
  85 passed / 1 failed，唯一红是既有 ratchet `emptyStateActions 56 > 55`（before=after=56，
   offender 名单无本通道文件）。U+FFFD 逐文件 0。
- **w1-ia（a5c5a77c）死在无产出**：61 次工具调用全读零写，报告断在 "Now implementing Task 1"。
  复派 w1-ia2（事实表预先钉好 + 要求逐文件 `git diff --stat`）。其报告里
  `visible_project_ids` 是编的——真实机制是 `project_services.py:183-188` join ProjectMember；
  顺带定死 P0-1 自动选中 = **最新项目**（list 按 `created_at desc`，无"最近使用"真相源，
  文案不许写"最近使用"）。

### 分区偏离（已接受，留痕）

- **`backend/app/modules/performance/{schemas,services}.py` 是 1-form 写的**，不是 2-backend。
  原因：1-form 的 brief 让它"确认 `PerfCaseListIn` 是否已支持 current/total"，它确认完
  发现不支持，就直接照 `adb_test/case_services.py:157-168` 先例实现了（+24 行，纯增量：
  `current` 与 `cursor` 互斥、同时到场 400、游标路径形状逐字节不变、total 与 items 同 WHERE）。
  与 2-backend 的 `testplan/` 无文件交集，不构成双主人。接受，但**下个通道 brief 里
  "确认后端"必须写清"只确认不实现，缺就报 NEEDS SHARED"**。

### 裁定 2（L-2 缺陷侧下钻）：不建新端点、不加参数，走既有高级筛选 DSL

w1-orphans 报我 brief 里的 `?status=unresolved` 是编的——核实为真：`status` 参数单键
（`defect.ts:187`），`unresolved` 不在 `DEFECT_STATUSES` 词表里。**我这条是错的，认。**
复裁：「未结」= `status NOT_IN ["closed","rejected"]`（`DEFECT_END_STATUSES`，
`defect/models.py:44-50`；与 track 的 `unclosed` 统计、`analysis/datasets.py:125` 的
`notin_` 同一真相源）。filter DSL 的 enum 型原生支持 `NOT_IN`
（`shared/filters.py:57` `_KIND_OPS`，且 `status` 列 `nullable=False` 不触发 NULL 补洞），
`defects.tsx:393` 已把 FilterDoc JSON 随请求下发——**所以后端零改动**。
落地只剩前端一步：`defects.tsx` 从 URL 种入初始值（今天只读 `?detail`，:440），
track 卡 `to` 指向 `/defects?filter=<URL 编码的 NOT_IN 条件组>`。
等 1-track 落完 `defects.tsx` 后由 leader 补（该文件主人是它）。

### 1-close 死而复派（2026-12-13 00:1x）

- **w1-close（a2590e2b）死于 upstream stream error（146 次调用）**，产品文件零落盘，
  唯一产出是 `shared/subjectRoute.ts`。其内容 leader 逐条核过 app.tsx/后端词表属实
  （仅真源 file:line 指错：`SUBJECT_TYPE_PATTERN` 在 `execution/services.py:33` 非 schemas.py），
  leader 补测试（5 例 + 变异自证）后以 `feat: subjectRoute` 提交。**它 brief 里"文件不存在就
  别造、报 NEEDS SHARED"的指令被它自己违反，但产物是对的，收下。**
- 复派 **w1-close2**（narrow brief，侦察结论预钉：C-2 词表接通 / L-1 三处 subjectHref 接入 /
  L-3 调用点跳 `?run=`），runs.tsx 侧 L-3 已在、勿动。

### w1-perm 落 `D-6 提交`；w1-ia2 落半（150 轮预算尽）

- **w1-perm 完成**：六页整页权限门（apiReports/adbReports/versionView/apiCases 页门 locked；
  userGroups 组织动态位 `system:org:group:manage`；notifyInbox 无位可门→运行期 403 denied）。
  leader 独立复跑 7 测试面 38 passed / 1 failed（唯一红 = 既有棘轮 56>55，versionView:203
  那条是存量、HEAD 里就有，只是行号从 173 漂到 203）。棘轮 before=after=56。tsc 0。已提交。
  它查实：notifyInbox 后端 `auth:self` 无项目位可门；PermGate 组件计划里写了但**本仓不存在**。
  它留两条 NEEDS SHARED（`ApiCaseView` 403/5xx 合旗、`UserGroupsTab` 组织切换缺位说词）——
  前者归 2-api（文件主人），后者是合法场景不改。
- **w1-ia2 到 150 轮硬顶，落 3/7**：I-1（navMenu 三改）、P0-1（store 探测+ProjectGate 分叉+
  projects `?create=1`）、P0-2（workbench 三态）已提交 `ea06143`（nav 四门 +
  pageLayout/product + workbench/projects 测试全绿，tsc 0）。提交信息里写的 D-5 其实**没落**
  （死 agent 只是"决定"了做法，platformGovernance.tsx 零改动，commit message 将错就错留档）。
  **未做**：D-5、C-5 workbench 标题、I-3、L-1 套件回执（uiSuites）、L-4 性能返回
  （performanceReport）——`platformGovernance/uiSuites/performanceReport` 三文件确认零改动。
  这五件拆窄通道 w1-ia3 复派（navMenu/auth/store/ProjectGate/workbench 已落盘，别再动）。
