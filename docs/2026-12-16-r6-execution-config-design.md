# R-6 执行配置层（资源池 / 执行模式）—— 设计

日期 2026-12-16 · 卡面见 `docs/2026-12-12-ux-polish-plan.md` §R-6 · 台账 §5 的 R-6 行

## 1. 意图与为什么

计划执行页要能说出「这一批跑在哪个资源池上」，并且说的要是真话。今天物理上没有任何东西读资源池：
`resource_pool` 表有完整 CRUD（`platform_ops/services.py:240-331`，带 `resource:pool:*` 权限位与配额门），
但执行路径对它零引用，`_run_info_snapshot()` 里那一格恒 `null`（`testplan/services.py:3738-3740`，
**设计时（卡面起点 `8e363df`）的读数**：那一格当时写死 `"resource_pool_id": None` 并带「本期不做资源池」的
注释，R-6 已把它换成真值 ⇒ 这枚指针指向的是**被本文推翻的旧状态**，不要在今天的文件里找它）——
登记了一堆池，跑的时候一个都不认。

卡面列的三件事里，**排队取号那部分 R-1 已经落地**（`plan_execution_queue.num` 与关联顺序同序、
投递前建容器、终态经桥收尾），所以这一刀真正新做的只有：让用户**选**池、投递前**校**池、
把选中的池**盖进投递那一刻的快照**并让人**看得见**。

**这是推翻一条有记录的裁定**：计划 §10.1 第 2 条明写「资源池不做，`run_info.resource_pool_id` 预留，
值恒为 `null`」。代码里两处按它写死并各有注释（`_run_info_snapshot` 的 `resource_pool_id`、
`PlanExecutionQueue.run_mode` 的列旁依据），两处都要改注释，不只是改代码。

## 2. 目标 / 非目标 / 反目标

**目标**
- 计划可以记住一个资源池（可空、可清空），执行时不用重选。
- 投递前校验池；不合法就**一条都不投、一份报告都不生**，并说清是哪种不合法。
- 报告里能看到「本次执行跑在哪个池」，且这个说法**不随池改名或删除而变**（快照口径）。

**非目标（这一刀明确不做，业主 2026-12-16 裁「配置层 + 校验，模式锁串行」）**
- 不做真并行：`run_mode` 恒 `serial`，界面显示这个事实而不是给一个假单选钮。
  依据：worker 是 `--pool=solo`（Windows 不支持 prefork，`app/worker.py:3`），单进程一次一条，
  写 `"parallel"` 就是给一个不存在的能力贴标签 —— 撞规矩 2（魔数/标签要有设计依据）。
- 不做「并发受池 `capacity` 约束」：卡面验收①②（12 条同时入队、串行同资源严格按 num 互斥）
  **这一刀不达成**，理由见 §5，要另立调度卡。
- 不动 worker 起法、不动队列拓扑、不碰 `execution/` 执行核。

**反目标（做成了也算失败的样子）**
- 界面上有池选择器，但报告里说不出跑在哪个池（= 今天反过来：有 schema 没读取方 → 有 UI 没落库）。
- 池被删了/改名后，旧报告跟着变成「无资源池」或显示新名字 —— 快照必须能脱离原表说话。
- 校验失败但报告容器已经生出来，留下一份永远 0 条的空报告。

## 3. 约束（本仓的，不是我挑的）

- 领域模块零横向 import（`pyproject.toml` 契约 1）：`platform_ops` **不在**已登记清单里（实测 26 个模块名，
  无 `platform_ops`），所以跨模块读池**不许** `import app.modules.platform_ops`，走本模块既有的
  `sa.table(...)` 表名反射别名（同 `ENVIRONMENT` / `RUN_RECORD`，`testplan/services.py:259` 与 `:288`）。
- `PlanExecuteIn` 的 docstring 明写「只带定位，不带别的条件；混进一个入参会变成两套语义共用一条路径」
  （`testplan/schemas.py` 里 `class PlanExecuteIn` 的 docstring，现 `:1154-1159`）—— 这条直接决定了池不能当 `plan_execute` 的入参（见 §4 方案对比）。
- 无外键、加列只加可空、不回填（沿 0092/0104/0108 先例）；索引只给点名的读路径。
- `web/src/api/schema.d.ts` 冻结（禁改禁跑 `gen:api`）→ 新出参字段按 `PlanReportDispatchField` 那套手写交集补形状。
- 开发期不跑 e2e、不碰共享 dev 库 `testpilot` 的数据。

## 4. 三种做法与选了哪条

**A. 池存计划上，执行读计划（业主已选，与 MS 的 `test_plan.run_mode_config` 同构）**
`plan_record` 加一列 `resource_pool_id`（迁移 `0109`）。执行按钮弹一个配置框：预填计划存过的池，
改了就 PATCH 存进计划、紧接着 POST 执行。
*换来*：下次不用重选；「这个计划平时跑哪个池」成为一个能读能答的事实；校验只有一个真相来源。
*代价*：一个迁移 + 认链头的门要记账；执行按钮从「直接投」变成「先弹框」。

**B. 池只随执行传一次，计划不存** — 零迁移。
*代价*：每次执行都要重选；而今天那颗按钮**不弹二次确认**（`planDetail.tsx:136-138` 记着理由），
一旦有选项就必须弹，于是净变化是「多一次必填确认，什么都没记住」。已被业主否掉。

**C. 沿用 `plan_execution_queue.resource_id` 装池 id** — 零新列。
*代价*：毁掉那张表唯一有用的第二问。`resource_id` 现在装的是 `lk.subject_id`（被排队的对象，
`services.py:4381`，台账 §6.5 修正②），MS 同位表的 `resourceId` 同样是**被排队的用例 id**；
池是**投递级**事实（N 行共用一个），塞进逐行的 `resource_id` 会把两个不同层级压成同一格。排除。

**⇒ 走 A。** 落点：池的身份进 `plan_record`（计划级设置）+ 进 `run_info`（投递级快照，键已预留），
**不进**队列行。

## 5. 怎么落地（已定的部分）

**后端**
1. 迁移 `migrations/versions/0109_plan_exec_config.py`：`plan_record.resource_pool_id` VARCHAR(36) NULL。
   不建索引（唯一读路径是拿着计划主键取整行）、不建外键、不回填（存量 NULL = 「没选过池」）。带 `downgrade`。
2. `plan_update` 接受新池，**必须带显式哨兵** `resource_pool_set: bool = False` + `resource_pool_id: str | None`
   （同 `module_id`/`module_set`，`schemas.py:96-99` 的理由就是这条：「否则『不传』与『传 null』在
   pydantic 里分不出来」）。**不能只写 `resource_pool_id: str | None`（= 本文初稿的说法，已被否）**：
   不带哨兵时「不改」与「清空」在 pydantic 里是同一个 `None`，只能二选一，而两个选项都是事故 ——
   当成「不改」则清空永远发不出去（弹窗里点「不指定池」静默失败），当成「清空」则
   `web/src/pages/plans.tsx:213-220` 那个整单 PATCH（它只发自己表单那几格 + 六个哨兵）
   **每一次改名字都会把这个计划的池抹掉**，200 回执、目标 1 已死。
   带了哨兵则 `plans.tsx` 一个字节不用改（它不发这个哨兵 ⇒ 不动这一格），弹窗清空发
   `resource_pool_set: true, resource_pool_id: null`。
   校验：**只在本次真动这一格时**按表名反射查 `resource_pool`（同项目 + `enabled`），
   不存在 / 跨项目 / 已停用 → 400 三种人话分开；跨项目按「不存在」答，不泄漏别人的池存在性。
   **动这一格还要求 `resource:pool:read`**（条件性第二道 `ctx.require`：没动这一格的 PATCH
   不该因为缺这个位而 403）—— 否则一个看不见池的人可以把计划绑到任意池上。
3. `plan_execute` 的 `_verify_pool` 落在**归档门之后、`_plan_links()` 之前**（现状锚点：`services.py` 里
   `plan_execute` 函数体内 —— `p = await _plan(...)` 取计划在 `:4278`、`if p.archived:` 归档 409 在
   `:4279-4280`、`pool = await _verify_pool(...)` 在 `:4292`、`links = await _plan_links(...)` 在 `:4296`、
   `if links:` 在 `:4320`）。这个位置一次满足三件事：
   一条不投、一份报告不生、`execution_times` 不加（`:4412` 那次 commit 之前抛穿即是全未发生，
   已核：`_plan` 到 commit 在同一条事务里）；**零关联计划**配了坏池也照样报错（否则它会 200/`submitted=0`，
   把一个坏配置说成「跑完了，只是没东西跑」）；且**归档永远优先于池**（归档是终态、不是配置能修的，
   那条 409 已有裁决钉着 ⇒ 归档 + 坏池回 409，这条顺序写进测试而不是留给运气）。
   三种不合法的分工：
   - 计划没池 → 一切照旧，`run_info.resource_pool_id = null`；
   - 有池但行没了或被停用 → **400**，人话点名是哪种（「绑定的资源池已被删除，请重新选择」/
     「已被停用」）。卡面验收原话就是「资源池不存在时报错而不是静默忽略」，所以**不做**
     「照跑但报告里说一句」那种软化：`resource_pool_delete` 是裸 `db.delete`
     （`platform_ops/services.py:326-339`，本仓无外键），删池**不会**回头清 `plan_record.resource_pool_id`，
     于是悬空指针一定会出现 —— 报错是让用户看见并去弹窗改绑的唯一出口。
     （不在删除侧加拦截/回填：那是让 `platform_ops` 反过来认识 `testplan`，为一个当下的空能力
     付一条反向依赖。）
   - 执行人没有 `resource:pool:read` → 走 `ctx.require`，即 **403 + `details.perm`**
     （卡面写的是 400，这里**偏离卡面**：仓内权限事实统一 403 且 `details.perm` 是契约字段，
     报成 400 会把「没权限」与「池不存在」混成一句话）。
     这条**不是**只有内置角色能撞的死分支：`custom_role` 带自己的 perms JSON（`iam/models.py:187-193`），
     自定义角色完全可以有 `testplan:plan:execute` 而没有 `resource:pool:read`。
4. `_run_info_snapshot(resource_pool_id, resource_pool_name)`：快照同时存 **id 和名字**
   （先例：明细行的 `subject_name` 就是快照副本），于是池改名/删除都不动历史报告的说法。
   函数 docstring 里那句「§10.1 第 2 条裁定不做」改写为「业主 2026-12-16 推翻该裁定，见本文件」。
5. `run_mode` 与 `PlanExecutionQueue.resource_id` / `.num` 一个字节不动。

**前端**
6. 新组件 `web/src/pages/planDetail/runConfigModal.tsx`：资源池可清空下拉（`platformOpsApi` 的池列表，
   只列 `enabled`）+ 一行**只读**的「执行模式：串行」并带依据 tooltip（单 worker）+ 一句后果说明。
   保存 = 先 PATCH（发 `resource_pool_set: true` + 选中的 id 或 null；失败就不 POST，绝不「配置没存上却跑了」）。
   三态按口径分：无 `resource:pool:read` → 选择器**不渲染**（不是置灰）并说明为什么；
   取到但为空 → `EmptyState`，**带一个「去资源池新建」的跳转把手**（有 `resource:pool:create` 才渲染这一句），
   理由是它同时避开 `emptyStateActions` 那条双向棘轮（`NO_PRIMARY_BASELINE = 57`，
   `emptyStateActions.contract.test.ts:279`：无把手空态只减不增，多加一个不带的就红）——
   带把手既是对的交互，又不用动别人的门；取失败 → `variant="error"` + 重试。
7. `planDetail.tsx:136-138` 那条「不弹二次确认」的注释要改：这个框不是确认框，是配置入口；
   「回执会把投了谁/没投谁全列出来」那句对回执仍然成立。
8. 报告详情页 meta 区（`planReportDetail.tsx:385` 那组 `Descriptions`，「资源池」一项落在 `:398-399`）
   加「资源池」一项，读
   `plan_report_get` 新出的 `resource_pool_name: str | None`。**形状照 D683 已经钉死的那一套，
   不是本文初稿写的「键缺失」三态**（三条硬事实：① `_dump` 就是裸 `model_dump()`、无 `exclude_none`
   （`core/service.py:663`），可空字段永远序列化成 `null` 而不是消失；② D683 反过来把
   「**键在、值为 null**」定为快照报告的正确形状并钉进 `test_d183_plan_reports.py:255-260`
   （键集恰好二十一键）与 `:278-281`（快照报告该格恒 `None`）；
   ③ 判别位 `run_info` 不在出参里，而这一页已有明文口径：没给区分位就不许挑原因
   （这一句是对 `planReportDetail.tsx:88-90` 里 `NO_DISPATCH_RUN` 那段注释的**释义**，不是逐字引文；
   且 `planReportDetail.test.tsx:540-541`（派发执行那一腿）与 `:589-590`（资源池那一腿）断言开放 tooltip 里
   既无「事后」也无「未派发」））。所以只有两态，且空态那句话**只说这格记的是什么 + 挡掉误读**，
   仿 `NO_DISPATCH_RUN` 的写法，例如「这一格记的是这份报告投递时选定的资源池；画「—」只说明这次
   没记下选定的池，不代表这些用例没跑过」，前端类型给 `?: string | null`（同 `PlanReportDispatchField`）。

**要跟着改的既有门（本文初稿漏了，且其中两处 `grep 0108` 根本扫不到）**
- 认链头的六处 + `check_migration_down.py:265` 的 `"0108": []`，逐处行号已现查：
  `test_adb_models.py:213/215`、`test_d187_defect_models.py:268/270`、
  `test_d410_connect_plan.py`（**这一个有五处**：`:933` 期望元组、`:937` heads、`:940` 回溯起点、
  `:956` 「EXPECT 必须认得链尾」探针、`:959` 又一个元组）、
  `test_role_services.py:388/390`、`test_schedule_models.py:210/212`、`test_ui_models.py:227/228`。
  `:956` 那条特别容易漏：它断言的是**脚本源码文本里**有 `"0108"`，改了脚本没改它就是红。
- **`plan_record` 全列集被钉了两次**，两处都要加 `resource_pool_id`：`test_d183_plan_crud.py:118-137`
  与 `test_d183_plan_status.py:536-541`。后者那条框话是「展示态不许有持久列」，而这一列是**配置轴**
  （同 `notify_event`/`sort`/`current_report_id`，那条注释里已经承认这类算配置轴），
  加进同一条白名单、不另开豁免。`:531-533` 明写「同一张表被钉两次，就要一次改两处」——就是给现在准备的。
- `test_d183_plan_reports.py:255-259` 把报告详情头钉成「恰好二十键」⇒ 加 `resource_pool_name` 要改成二十一，
  并加一句「快照报告这一格恒 null」。
- `test_d183_plan_crud.py` 的列清单与 `test_r1_execution_report_schema.py` 里那条 `run_info 必须 NULL`
  探针**不受影响**（后者读的是它自己在 `:335` 插的 `r1-report` 行，不是 `plan_execute` 造的），
  但这两处都得**跑过才知道**，别把「不受影响」当结论。
- 复审提的两条**证伪**，记下来免得下一个人重找：全仓**没有**钉 `PlanOut` 键集的地方
  （`grep 'set(.*json())' tests/test_d183_plan_crud.py` 为空）；那条 `run_info` NULL 探针也不由本刀触发。

**测试**：新文件 `backend/tests/test_r6_plan_exec_config.py`，腿 A–K ——
A 存池后投递 `run_info` 带上 id+名；B 池不存在 → 400 **且报告容器没生出来、`execution_times` 没加**
（这条最值钱，证明校验在出生之前）；C 池被停用 → 400 且话与 B 不同；D 跨项目的池 → 按不存在答，
且与「真不存在」的 message **逐字相同**（不泄漏别人的池存在性，同 `test_d183_plan_crud.py` 那套受害者写法）；
E 自定义角色有 execute 无 `resource:pool:read` → 403 + `details.perm`（内置角色撞不到，别用内置角色测）；
F 弹窗式窄 PATCH（只发 `resource_pool_set` + null）清空成功；
**F2 `plans.tsx` 那种整单 PATCH 不带 `resource_pool_set` → 池原样还在**（这条就是哨兵存在的理由，
少了它「改名把池抹掉」会是 200）；
G 池改名后旧报告仍显示旧名；H `run_mode` 恒 `serial`（钉住「真调度落地前不许出现 parallel」）；
I **零关联**计划配坏池 → 仍然 400（不是 200/`submitted=0`）；
J **归档 + 坏池 → 409**（归档优先于池，钉住顺序）；
K 绑池的 PATCH 缺 `resource:pool:read` → 403，而**不动这一格**的 PATCH 缺它 → 不报 403（条件性那道门）。
前端 `runConfigModal.test.tsx`：无权限不渲染 / 空态那句带跳转把手 / 清空发哨兵 / PATCH 失败不 POST。

## 6. 我做的判断（不是业主拍的，读的时候重点驳这几条）

复审提的八个问题里六个是真活（已并进 §5），两个证伪（已记在 §5 的门清单里）。剩下这几条
是我自己定的，写成判断而不是留给施工猜：

1. **池下拉不按 `kind` 过滤**（池有 `api|ui|adb|local` 四档，`platform_ops/models.py:21`，而计划混着四类对象）。
   MS 只在**并行**时只列 API 型池（`docs/2026-12-12-ux-polish-plan.md:575`），本刀串行 ⇒
   过滤依据不存在；按计划里的 subject 组合去猜该列哪几档，会把「用户想试的池」静默藏起来。
   替代做法：选项 label 带 kind（「名字（接口）」），把判断交回给人。真调度落地时这一条要重看。
2. **下拉 label 用名字 + kind，不用短 id**：`uq_resource_pool_project_name` 只在项目内唯一，
   同项目重名不可能，而 uuid 短 id 对用户没有辨识度。快照里另存一份名字（§5.4），所以名字
   在这里是「当时的叫法」而不是实时查名。
3. **悬空/停用的池 = 硬 400，不软化成「照跑 + 报告里说一句」**。依据是卡面验收原话
   「资源池不存在时报错而不是静默忽略」。代价要说白：**删掉一个池会让所有绑过它的计划执行不了**，
   直到有人在新弹窗里改绑 —— 修复入口就是这个弹窗本身。如果业主要的是「别拦执行」，
   这一条要翻成「报告里点名『跑在一个已删除的池』+ 执行照投」，那是另一种产品性格，
   驳我这一条只需要说「别拦」。（不选「删除侧拦截」：那要让 `platform_ops` 认识 `testplan`。）
4. **执行回执（`PlanExecuteOut`）不回显池名**：投递成功与否已经由 `submitted`/`skipped` 说清，
   池名在报告页有权威一份就够；回执里再抄一遍会多一条「两处不同步」的可能，省一次刷新的
   好处不值这个。计划详情那侧本来就要读 `resource_pool_id` 预填弹窗。
5. **权限位选 `resource:pool:read` 而不是新开一个 `resource:pool:use`**：本仓权限点的口径是
   「读/写/删/管」四档（`perm_point` 与既有 `resource:pool:*` 三兄弟），为「执行时能用它」再造一档
   会让 MEMBER 默认拿不到（它 deny 掉 `*:delete`/`*:manage` 但 `*:read` 有）—— 语义上「能不能看见并使用
   这个池」就是 read，别为了一个当下没有消费者的概念扩词表。
6. **报告详情加键 = 改那条二十键的钉**（`test_d183_plan_reports.py:255-259`），不为了躲它把池名
   塞进某个已有字典里。钉键集存在的意义就是「加键要过人的眼睛」，绕开它等于废掉那条门。


## 7. 明确记账的欠账

卡面验收①「并行时 12 条同时入队且并发受池上限约束」与②「串行时同资源严格按 num 顺序」
**这一刀不交付**。要交付它需要：每池一条队列或批次任务 + 多 worker 进程 + 库里的容量租约表
（否则多起一个 worker 上限就翻倍，`capacity` 还是假数），会动 `AGENTS.md` 的进程/端口归属与
worker 起法手册。这一刀的交付物让那一刀有东西可读（池已经是被执行路径认识的真配置），
但它自己**不声称**做到了并发约束。台账 R-6 行会照这样写。

---

**引用本文的记法说明（2026-12-16 补，终审复评后）**

本文**只有 1–7 节，没有任何子节**。代码注释里那种 `design §5.3` / `spec §5.6` 的写法，
第二枚数字是**该节内的条目号**，不是小节号 —— 读作「§5 第 3 条」「§5 第 6 条」。
本文各节内部本来就用 `1.` `2.` `3.` … 编号，所以这个记法只是把「第 M 条」压成了一个点。
两个常被引的：

- `§5.3` = §5 第 3 条 = `_verify_pool` 的位置与「三种不合法各说一种人话、不做『照跑但报告里说一句』
  那种软化」那一段（原话起于「三种不合法的分工」）。
- `§5.6` = §5 第 6 条 = `runConfigModal.tsx` 那一组界面要求（只列 `enabled`、执行模式只读 + 依据
  tooltip、三态分法、空清单带「去资源池新建」把手且**有 `resource:pool:create` 才渲染那一句**）。

⚠ 这里曾经错过一次：上面那组界面要求在**本文之外**被写成了 `§6.6`（共 9 处），而 §6 第 6 条讲的是
「报告详情加键要改那条二十键的钉」，完全不是同一件事 —— 内容指错，不只是写法别扭。已逐处改回 `§5.6`。
来历按 `git log -S` 实测：本文**从头到尾没有自写过 `§6.6`**，错引最早出现在计划里（`087962f`，
本文落地一小时后我自己写的那张勘误），再随前端落地那一刀（`853682f`）增殖到 8 处。
另有一处写成 `§5.6 / §6`（`runConfigModal.tsx:8`），那里 `§6` 指的是整节「我做的判断」，
那种**只到节**的写法本来就没有歧义，不动。

引到本文的**行号**（`:105` 这种）会随本文任何一次增删而漂 —— 已发生过一次：修指针的那一刀自己在
`:105` 之前加了 4 行，把台账里同一件事的指针顶掉了。所以按**形状**找（那句原话、那个 testid），
别按行号找；要引行号就现查，别抄。
