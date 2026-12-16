# R-6 执行配置层（资源池 / 执行模式）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让计划记住一个资源池、投递前校验它、并在报告里说得出「这一批跑在哪个池」——执行模式锁串行，不做真并发。

**Architecture:** 池的身份存两处同级事实：`plan_record.resource_pool_id`（计划级设置，可空可清空，带 `*_set` 哨兵）与 `plan_report.run_info` 里已有的 `resource_pool_id`/新增 `resource_pool_name`（投递那一刻的快照）。校验住在建报告容器之前，靠的是 `_plan` 到那次 commit 在同一条事务里 —— 抛穿即全未发生。跨模块读 `resource_pool` 走本模块既有的 `sa.table()` 表名反射，零横向 import。

**Tech Stack:** FastAPI + SQLAlchemy(async) + Alembic + Pydantic v2 / React 18 + antd 5 + TypeScript + vitest(jsdom)

**Spec:** `docs/2026-12-16-r6-execution-config-design.md` —— 本计划按它施工，理由不重述；两边冲突以 spec 为准并停下来问。

## Global Constraints

每个任务都隐含这一节（逐字取自 spec 与本仓 `AGENTS.md` / `docs/2026-12-12-agent-rules.md` / `CLAUDE.md`）：

- 业务语言是中文：注释、错误信息、界面文案、提交信息都写中文。写完中文文件自检 `grep -c $'\ufffd' <文件>` 必须为 0（本计划刻意用转义写法：把那个字符原样写进本文件，会让本文件自己过不了这条检查）。
- **不许出现魔数**：每个数字旁边要有写明依据的紧邻注释。
- 无外键；加列只加**可空**、不回填、不给没有点名读路径的列建索引。
- 领域模块零横向 import：`testplan` 读 `resource_pool` 只许 `sa.table()` 表名反射（`services.py:207-290` 那一族别名的同款），**禁止** `import app.modules.platform_ops`。
- `web/src/api/schema.d.ts` 冻结：禁改、禁跑 `pnpm gen:api`。新出参字段按 `PlanReportDispatchField`（`web/src/api/plan.ts:105`）的手写交集补形状。
- 三态不混用：没取到 = `EmptyState variant="error"` + 重试；取到但为空 = 说明怎么创建；**无权限的按钮不渲染，不是置灰**。
- 开发期**不跑 e2e**、不碰共享 dev 库 `testpilot` 的数据、不跑 `pnpm gen:api`。
- **跑迁移到开发库（`scripts/migrate_dev.py`）属破坏性动作，每次另问业主**；本计划只写迁移、只在自己的 pytest 库里验。
- 提交：精确路径 stage，**不要 `git add -A`**；`git commit --only -F <file> -- <paths>`；提交前 `git status` 看清进了什么。提交信息按领域分组（`feat(testplan): …` / `feat(web): …` / `test(...)` / `docs(dispatch): …`），正文中文，带 `D` 号或卡号（本卡是 `R-6`）。
- 唯一工作区 `D:/item/ai-test`、分支 `main`、不建 worktree；改前重读文件（并行会话共用同一分支）。
- 临时文件只写 `backend/.tmp/` 或 `web/.tmp/`。
- 后端测试一律带**独立 schema**，避免和并行会话撞同一个 `testpilot_pytest`（表现为 alembic 里 `Lost connection`、零条断言跑到）：
  `cd /d/item/ai-test/backend && TP_TEST_SCHEMA=testpilot_r6<N> .venv/Scripts/python.exe -m pytest <文件> -q`
  （**每张任务用自己的后缀 `testpilot_r6t1`…`testpilot_r6t7`，不许共用裸 `testpilot_r6`，也不许多张任务共用一个**：
  `tests/conftest.py` 会话开头对那一个库 DROP + CREATE，两个 pytest 同时用同一个 schema 会假红在 alembic 里、
  一条断言都到不了。本计划早先各处写的裸 `testpilot_r6` 就是这个坑，已逐张改掉。）
- **本计划里的行号只当线索，落点一律用 grep 现定**（`:51` 已就一处这么说，这里升成全局规矩）：
  每张任务都往 `services.py` 插行（Task 2 实测 +57），所以**后一张任务读到的行号必然比本文的旧**。
  认位置靠**符号名**（`grep -n "def _report_out\|_run_info_snapshot\|if p.archived:"`）而不是靠数字，
  并且**同名符号可能有多处**（`if p.archived:` 全文件四处），要先确认自己在哪个函数里。
  同理**「唯一调用点」这类断言每次动手前重跑一遍**（`_run_info_snapshot` 实测全文件只出现 2 次 = 定义 + 1 次调用）。
- 前端命令一律显式 cd + 仓内解释器：`cd /d/item/ai-test/web && npx vitest run <文件>` / `npx tsc -b` / `npx eslint .`。

## Review Focus

设计里没被任何一条任务测试覆盖、但真会咬到用这个软件的东西 —— 每条点名输入与期望行为，并在 owning task 的步里落一条测试：

1. **任何一次「整单提交」的计划编辑都不许顺手抹掉池**（`web/src/pages/plans.tsx:213-220` 只发自己表单那几格 + 六个 `*_set` 哨兵，不发本刀这一格）。期望：改名字/改标签/改开关之后 `resource_pool_id` 原样还在。→ Task 2 Step 1 的腿 **F2**（这条就是哨兵存在的全部理由；少了它「改名把池抹掉」会回 200，目标 1 在生产里静默死亡）。
2. **绑着一个已被删除的池，绝不能变成「跑完了，只是没东西跑」**。零关联计划今天根本不建报告容器（`services.py:4176` 的 `if links:`），所以它会 200/`submitted=0` 把坏配置说成成功。期望：坏池 + 零关联仍然 400，且话里点名是池的问题。→ Task 3 的腿 **I**。
3. **归档 + 坏池同时成立时，归档那句话赢**（归档是终态、不是配置能修的，那条 409 已有裁决钉着）。校验点摆在归档门之后正是为此，但顺序只写在注释里等于没写。→ Task 3 的腿 **J**。
4. **权限位缺失的人不该看见一个点不动的池选择器**，也不该被一次「只改描述」的保存顺带 403。期望：无 `resource:pool:read` 时选择器整块不渲染并说明原因；只有本次真动这一格才要求那个位。→ Task 2 的腿 **K**（两半都要）+ Task 5 的前端腿。
5. **一个自定义角色可以有 `testplan:plan:execute` 而没有 `resource:pool:read`**（`custom_role.perms` 是逐项目自由组合，`iam/models.py:187-193`）。内置四档角色永远撞不到这条 403，所以拿内置角色测出来的「已覆盖」是假的。→ Task 3 的腿 **E**（夹具必须建 `CustomRole` + `ProjectMember(role_code=…)`）。
6. **报告页那一格不许猜原因**：`run_info` 不在出参里，快照报告与「投了但没选池」在页面上长得一样（`null`）。这一页已有明文口径与一条断言在挡（`planReportDetail.tsx:86-91`、`planReportDetail.test.tsx:509-512`）。期望：空态那句话只说这格记的是什么 + 挡掉误读，不出现「事后」「未派发」这类猜测。→ Task 7 的腿。

---

### Task 1: 迁移 0109 + ORM 列 + 认链头/列集的门记账

**Files:**
- Create: `backend/migrations/versions/0109_plan_exec_config.py`
- Modify: `backend/app/modules/testplan/models.py`（`PlanRecord`，列在 `repeat_case` 之后、`sort`/`notify_event` 那一族配置轴旁边）
- Modify: `backend/scripts/check_migration_down.py:265`（`EXPECT` 加 `"0109": []`，注释照 `:262` 那段写它是什么形状的迁移）
- Modify（六处认链头的门，**逐个文件的行号是 2026-12-16 的实读，动手前重读**）:
  `test_ui_models.py:217,227,228`（`:227` 那一条要**新增** `assert parents["0109"] == "0108"`，不是把 0108 改掉）、
  `test_adb_models.py:210,213,215`、`test_d187_defect_models.py:265,268,270`、`test_role_services.py:385,388,390`、
  `test_schedule_models.py:207,210,212`、`test_d410_connect_plan.py:931,933,937,940,951,956,959`（**七处**，别的文件三处它七处）
- Modify: `backend/tests/test_d183_plan_crud.py:118-137`、`backend/tests/test_d183_plan_status.py:536-541`（`plan_record` 全列集被钉了**两次**）
- Test: 复用上述门文件本体（本任务不新增测试文件）

**Interfaces:**
- Consumes: 无。
- Produces: `PlanRecord.resource_pool_id: Mapped[str | None]`（`String(36)`, nullable）；库链头变成唯一 `0109`。Task 2/3/4 直接读写这个属性。

- [ ] **Step 1: 先跑一次门，确认「红在预期的地方」**

Run: `cd /d/item/ai-test/backend && TP_TEST_SCHEMA=testpilot_r6t1 .venv/Scripts/python.exe -m pytest tests/test_ui_models.py tests/test_d183_plan_crud.py -q`
Expected: 全绿（这是基线 —— 改完必须还回这个颜色）

- [ ] **Step 2: 写迁移 `0109_plan_exec_config.py`**

照 `migrations/versions/0108_*.py` 的形状写：docstring 三段（这一列答哪一问 / 为什么不复用 `plan_execution_queue.resource_id` / 为什么不回填），`revision = "0109"`、`down_revision = "0108"`，
`upgrade()` 只有一句 `op.add_column("plan_record", sa.Column("resource_pool_id", sa.String(36), nullable=True))`，
`downgrade()` 只有一句 `op.drop_column("plan_record", "resource_pool_id")`。
docstring 里点名**写入方**（`plan_update` 带 `resource_pool_set` 的分支）与**读取方**（`plan_execute` 的校验、报告详情的快照、执行配置弹窗的预填），以及「不建索引：唯一读路径是拿着计划主键取整行」「不回填：存量 NULL = 没选过池」。

- [ ] **Step 3: 加 ORM 列 + 列旁口径**

`PlanRecord` 里加，紧邻 `notify_event` 那一段（配置轴一族）：注释要写明「这一格是**投递级配置的默认值**，不是执行结果；写方 = `plan_update` 的 `resource_pool_set` 分支；读方 = `plan_execute` 的 `_verify_pool` 与弹窗预填」，并写明「业主 2026-12-16 推翻计划 §10.1 第 2 条『不做资源池』，逐字理由见 `docs/2026-12-16-r6-execution-config-design.md`」—— 那两处按旧裁定写的注释由 Task 3/4 一起改。

- [ ] **Step 4: 把认链头的六处与 `check_migration_down.py` 的 EXPECT 抬到 0109**

`test_d410_connect_plan.py` 要改满**七处**：`:933`/`:959` 那两条尾列举了 0099→0108 的元组要各加 `"0109"`；`:937` 是 heads；`:940` 是回溯起点 `cur = "0109"`；`:956` 断言的是**脚本源码文本里**出现 `"0109"`（`assert '"0108"' in src` 那种写法 —— 改了脚本没改它就是红）；`:951` 与 `:931` 是两句写着「现 0108」的注释。`test_ui_models.py:227` 之后**新插** `assert parents["0109"] == "0108"`，`:228` 的 heads 改成 `{"0109"}`。每处旁边那句「改期望值不改判定逻辑」的注释照 0108 那次同款。

- [ ] **Step 5: 把 `plan_record` 的两处全列集各加一个 `resource_pool_id`**

`test_d183_plan_status.py:536-541` 那条框话是「展示态不许有持久列」，本列属于**配置轴**（同 `notify_event`/`sort`/`current_report_id`，那段注释已经承认这类算配置轴）—— 加进同一条白名单，**不另开豁免**，并把 `:531-533` 那句「同一张表被钉两次，就要一次改两处」补一句本刀的实例。

- [ ] **Step 6: 跑门，回到 Step 1 的颜色**

Run: `cd /d/item/ai-test/backend && TP_TEST_SCHEMA=testpilot_r6t1 .venv/Scripts/python.exe -m pytest tests/test_ui_models.py tests/test_adb_models.py tests/test_d187_defect_models.py tests/test_role_services.py tests/test_schedule_models.py tests/test_d410_connect_plan.py tests/test_d183_plan_crud.py tests/test_d183_plan_status.py -q`
Expected: 全绿，失败 0

- [ ] **Step 7: 形状门 + 静态门**

Run: `cd /d/item/ai-test/backend && TP_TEST_SCHEMA=testpilot_r6t1 .venv/Scripts/python.exe -m pytest tests/test_r1_execution_report_schema.py -q`
Expected: 全绿。**不许**把这条当「顺手跑跑」—— 它有一条 `plan_record` ↔ 迁移的互校，列加漏了会在这里红。
Run: `.venv/Scripts/python.exe -m ruff check app tests migrations scripts` → `All checks passed!`
Run: `cd /d/item/ai-test && grep -c $'\ufffd' backend/migrations/versions/0109_plan_exec_config.py backend/app/modules/testplan/models.py` → 两个 0

- [ ] **Step 8: 提交**

```bash
cd /d/item/ai-test && git status --porcelain
```
确认只有本任务那 10 个文件，然后：
```bash
git commit --only -F backend/.tmp/r6_t1.txt -- backend/migrations/versions/0109_plan_exec_config.py backend/app/modules/testplan/models.py backend/scripts/check_migration_down.py backend/tests/test_adb_models.py backend/tests/test_d187_defect_models.py backend/tests/test_d410_connect_plan.py backend/tests/test_role_services.py backend/tests/test_schedule_models.py backend/tests/test_ui_models.py backend/tests/test_d183_plan_crud.py backend/tests/test_d183_plan_status.py
```
提交信息：`feat(testplan): R-6 0109 —— plan_record 记住资源池（可空、不回填、不建索引）（R-6）`，正文写明为什么另起一列而不复用 `plan_execution_queue.resource_id`（那格装的是被排队的对象，池是投递级事实）与「迁移只写不跑，升开发库另问业主」。

---

### Task 2: `plan_update` 的哨兵、两道门与「不许顺手抹掉」

**Files:**
- Modify: `backend/app/modules/testplan/schemas.py`（`PlanUpdateIn` 加两字段；`PlanOut` 加 `resource_pool_id: str | None`）
- Modify: `backend/app/modules/testplan/services.py`（模块级 `RESOURCE_POOL` 别名 + 三个消息常量 + `_pool_ref()`；`plan_update` 的分支；`_out()` 投影 —— 行→出参那一个函数在 `:368`，**不叫 `_plan_out`**）
- Test: `backend/tests/test_r6_plan_exec_config.py`（新建，本任务写 A/D/F/F2/K 五腿）

**Interfaces:**
- Consumes: `PlanRecord.resource_pool_id`（Task 1）。
- Produces:
  - `RESOURCE_POOL = table("resource_pool", column("id"), column("project_id"), column("name"), column("enabled"))` —— 模块级，放在 `ENVIRONMENT`（`:259`）旁边。
  - `_POOL_MISSING_PICK = "选择的资源池不存在，请重新选择"`、`_POOL_MISSING_BOUND = "计划绑定的资源池已被删除，请重新选择"`、`_POOL_DISABLED = "资源池「{name}」已被停用，请改用别的池或先到资源池页启用"`
  - `async def _pool_ref(db, project_id: str, pool_id: str, *, missing: str) -> tuple[str, str]` → `(id, name)`；查不到 → `ApiError("invalid", missing, 400)`；`enabled` 为假 → `ApiError("invalid", _POOL_DISABLED.format(name=...), 400)`。**不 import platform_ops**。
  - `PlanUpdateIn.resource_pool_set: bool = False` / `.resource_pool_id: str | None = None`；`PlanOut.resource_pool_id: str | None`。
  - Task 3 用同一个 `_pool_ref`（换 `missing=_POOL_MISSING_BOUND`）。

- [ ] **Step 1: 写五条失败测试**（新文件 `tests/test_r6_plan_exec_config.py`，表头按 `test_d683_report_item_dispatch_run.py` 的写法：先列腿表与「为什么这样切腿」，再写夹具）

```python
async def test_f2_whole_form_patch_keeps_the_pool(client, session, make_user) -> None:
    """整单提交的计划编辑（plans.tsx 那种只发自己那几格 + 六个 *_set 的 PATCH）
    **不许**顺手把池抹掉 —— 这一条就是 `resource_pool_set` 哨兵存在的全部理由。"""
    ...  # 建项目/计划 → 窄 PATCH 绑池 → 整单 PATCH（只发 name/description/tags/两开关 + 六个 *_set）
    assert after["resource_pool_id"] == pool_id, (
        f"一次只改名字的保存把池抹掉了：{pool_id!r} → {after['resource_pool_id']!r}；"
        "PlanUpdateIn 少了 *_set 哨兵就会这样（200 回执、配置已死）")

async def test_d_cross_project_pool_reads_as_missing(client, session, make_user) -> None:
    """跨项目的池按「不存在」答，且 message 与「真不存在」**逐字相同**（不泄漏别人的池存在性）。"""
    assert bound_elsewhere.json()["message"] == absent.json()["message"]

async def test_k_binding_requires_the_pool_read_perm(client, session, make_user) -> None:
    """只有本次真动这一格才要求 `resource:pool:read`：动它 → 403 且 `details.perm` 是那一格；
    不动它（只改描述）→ 200，不因为缺这个位而 403。"""
    assert got.status_code == 403 and got.json()["details"]["perm"] == "resource:pool:read"
```
另两条：**A** 绑池成功且 `PlanOut` 回显 id（顺带证明投影通了）；**F** 弹窗式窄 PATCH（`resource_pool_set: true` + `resource_pool_id: null`）清空成功。

- [ ] **Step 2: 跑，确认五条都红**

Run: `cd /d/item/ai-test/backend && TP_TEST_SCHEMA=testpilot_r6t2 .venv/Scripts/python.exe -m pytest tests/test_r6_plan_exec_config.py -q`
Expected: 5 failed（红在 `KeyError: 'resource_pool_id'` / 422 之类「字段还不存在」的形状，**不许**红在夹具建不起来）

- [ ] **Step 3: 实现**

`PlanUpdateIn` 里那两字段旁边的注释要写 spec §5.2 那句完整理由（当成「不改」则清空发不出去、当成「清空」则整单 PATCH 每次改名抹掉池），并点名 `module_set`（`schemas.py:96-99`）是同款先例、`notify_event`（同文件末段）是**反例**（那一格没有「清空」这个动作所以故意不加哨兵）。
`plan_update` 的分支照 `module_set` 那段（`:1009-1013`）的写法：
```python
if payload.resource_pool_set:
    ctx.require("resource:pool:read")          # 只在真动这一格时要（Review Focus 4）
    if payload.resource_pool_id is not None:
        await _pool_ref(ctx.db, payload.project_id, payload.resource_pool_id,
                        missing=_POOL_MISSING_PICK)
    p.resource_pool_id = payload.resource_pool_id
```
`_pool_ref` 用 `select(RESOURCE_POOL)` 一条查询取 id/name/enabled，**不要** `select(...).where(enabled)` 把「不存在」与「已停用」压成同一个答案（三种不合法要分开说人话，spec §5.3）。

- [ ] **Step 4: 跑，五条绿**

Run: 同 Step 2。Expected: 5 passed

- [ ] **Step 5: 相邻门回归（`PlanOut` 多一格会不会碰坏别人，跑过才算结论）**

Run: `cd /d/item/ai-test/backend && TP_TEST_SCHEMA=testpilot_r6t2 .venv/Scripts/python.exe -m pytest tests/test_d183_plan_crud.py tests/test_d183_plan_status.py tests/test_s7_plan_run_notify.py tests/test_f11_plan_batch_add.py tests/test_d683_report_item_dispatch_run.py -q`
（`repeat_case` 这一列没有专属文件，它散在上面这几个里 —— 本计划早先点名的 `test_d292_repeat_case.py` 经核**不存在**。）
Expected: 全绿。若有红，只允许是「键集/列集」那类钉 —— 那是**记账**，按 Task 1 Step 5 的同一处补；若红在别处，停下来报告，别改判定逻辑。

- [ ] **Step 6: 静态门 + 提交**

`.venv/Scripts/python.exe -m ruff check app tests` → `All checks passed!`；`grep -c $'\ufffd'` 两个改动文件均 0。
提交：`fix(testplan): R-6 绑池用 *_set 哨兵 + 只在真动这格时要 resource:pool:read（R-6）`

---

### Task 3: `plan_execute` 的 `_verify_pool` —— 位置、顺序与「一条都不投」

**Files:**
- Modify: `backend/app/modules/testplan/services.py`（`_verify_pool()`；在 `:4148` 归档门之后、`links = await _plan_links(...)` 之前插入调用）
- Test: `backend/tests/test_r6_plan_exec_config.py`（续写 B/C/E/I/J/K 六腿）

**Interfaces:**
- Consumes: `_pool_ref()`（Task 2）、`PlanRecord.resource_pool_id`（Task 1）。
- Produces: `async def _verify_pool(db, project_id: str, plan: PlanRecord) -> tuple[str, str] | None`
  —— 计划没池返回 `None`，有池返回 `(pool_id, pool_name)`（Task 4 拿这个元组写快照）。

- [ ] **Step 1: 写六条失败测试**

- **B**（最值钱的一条）绑一个已删除的池 → 400，**且** `plan_report` 没多出行、`plan_record.current_report_id` 仍是 NULL、`execution_times` 仍是 0。断言前先取证这三样再断 message，失败信息里带上当时的值。
- **C** 绑一个 `enabled=false` 的池 → 400，且 message 与 B **不同**（点名是停用、并带池名）。
  > **勘误（Task 3 落地后回填，原句按字面造不出这条腿）**：「绑一个 `enabled=false` 的池」这一步会被 **Task 2 的写入口**当场 400 掉 —— `plan_update` 走的 `_pool_ref` 在**绑定时**就校验 `enabled`，所以「绑一个已停用的池」根本绑不上，投递侧的形状永远造不出来。可行形状只有一种：**先绑一个启用中的池，再把 `enabled` 改成 0**（直插 `UPDATE resource_pool SET enabled = 0`，等价于「绑了之后在资源池页停用它」这个现实时序）。这也正是本腿真正的价值：它测的是**存量绑定变陈旧**，不是「新人误选停用池」（那一格 Task 2 已经守住了）。
- **E** 用 `CustomRole(code="r6nopool", project_id=pid, name="R6无池", perms=["testplan:plan:read","testplan:plan:execute","testplan:link:read","api:case:read","scenario:read"], template_code="MEMBER")` + `ProjectMember(role_code="r6nopool")` 造人 → 执行 → 403 且 `details.perm == "resource:pool:read"`。表头注明：**内置四档角色永远撞不到这条**，拿内置角色测是假覆盖。造法只有这一种可行：**枚举**允许的位（`perms` 是白名单 + `-` 前缀黑名单，见 `app/core/permissions.py:9` 的 `match_perm`）。**不许**写「拿 MEMBER 的位集摘掉 `resource:pool:read`」—— MEMBER 是 `["*", "-*:delete", "-*:manage", "-system:*", "-agent:full:*"]`（`iam/roles.py:14`），那条裸 `*` 让摘字面量摘了个空，实测 `match_perm(...,"resource:pool:read")` 仍为 True，这条腿会静默假绿。若嫌枚举位太长，替代写法是在 MEMBER 位集后追加 `"-resource:pool:read"`（deny 优先），但注释要写清是 deny 在挡、不是没给。
- **I** 零关联计划 + 坏池 → 仍然 400（不是 200/`submitted=0`）。
- **J** 归档 + 坏池 → **409**（归档优先于池；钉住校验点的位置）。
- **K**（Task 3 审查后追加，**本卡裁定、非设计要求**）执行人既缺 `resource:pool:read`、绑的池又已被删 → **403 赢**（权限门跑在 `_verify_pool` 之前）。设计 §5.3 三格并列，没钉这种叠加的胜负，故本卡取安全侧：看不见池的人不该从错误信息里读出「池已被删除」这句存在性事实。断言三条：`status == 403`、`details.perm == "resource:pool:read"`、**message 里不许出现「已被删除」**（第三条才是这条腿真正在守的东西）。造法同 E 腿：在 MEMBER 位集后追加 `"-resource:pool:read"`，注释要写清是 deny 在挡。

- [ ] **Step 2: 跑，确认六条红**

Run: `cd /d/item/ai-test/backend && TP_TEST_SCHEMA=testpilot_r6t3 .venv/Scripts/python.exe -m pytest tests/test_r6_plan_exec_config.py -q`
Expected: 新六腿红（B 会先红在「报告容器生出来了」，这正是本任务要修的东西 —— 把它当时的颜色记进注释）

- [ ] **Step 3: 实现 `_verify_pool` 并插进那个位置**

插在 `if p.archived: raise ...`（`:4148`）之后、`links = await _plan_links(...)` 之前。函数体旁写 spec §5.3 那三条理由：一条不投/一份报告不生/`execution_times` 不加（因为到 `:4265` 那次 commit 是同一条事务）；零关联也报错（否则坏配置被说成「跑完了，只是没东西跑」）；归档永远优先（顺序是**设计**不是巧合，故有腿 J）。
`missing=_POOL_MISSING_BOUND`（这条路径的「查不到」是**指针悬空**，不是用户选错 —— 两种语境两句话，spec §5.3）。

- [ ] **Step 4: 跑，全绿（含 Task 2 那五条）**

Run: 同 Step 2。Expected: 10 passed

- [ ] **Step 5: 执行域相邻门回归**

Run: `cd /d/item/ai-test/backend && TP_TEST_SCHEMA=testpilot_r6t3 .venv/Scripts/python.exe -m pytest tests/test_r1_t3_plan_report_container.py tests/test_d683_report_item_dispatch_run.py tests/test_d183_plan_reports.py -q`
Expected: 全绿（`test_d683` 的腿 G1 是真执行链，会真的走一遍投递 —— 它是本任务最好的旁观证人）

- [ ] **Step 6: 变异自检（阳性对照 + 每条都要红）**

基线先跑一次确认 rc=0，再逐个变异跑并**记下红了几条、红在哪些腿名**，然后逐字节还原：
1. 把 `_verify_pool` 的调用挪到 `if links:` **里面** ⇒ 腿 I 必须红。
2. 把调用挪到 `if p.archived:` **之前** ⇒ 腿 J 必须红。
3. 删掉 `enabled` 那半句判定 ⇒ 腿 C 必须红。
**逃掉的变异照实记「实测逃掉 + 原因」**，不许写没跑过的结论（这条纪律的来历见 `test_d683_report_item_dispatch_run.py` 表头与台账 S-2 那行）。

- [ ] **Step 7: 静态门 + 提交**

提交：`feat(testplan): R-6 投递前校验资源池 —— 校验住在建报告之前，坏池一条都不投（R-6）`

---

### Task 4: `run_info` 快照带 id + 名字，报告详情说得出跑在哪个池

**Files:**
- Modify: `backend/app/modules/testplan/services.py`（`_run_info_snapshot()` 定义在 `:3732`、唯一调用点在 `:4213`（`run_info=_run_info_snapshot()`，位于 `if links:` 里那次建容器）；加两参并把 `plan_execute` 里 Task 3 的返回值传进去；`_report_out()`（`:3119`）出 `resource_pool_name`）
- Modify: `backend/app/modules/testplan/models.py`（**只改注释，一个字节代码都不动** —— 见下面 Step 3b。
  `PlanExecutionQueue` 的逐列口径里 `run_mode` 那一段写着「**没有资源池时**并行也没有意义」，
  而本卡就是引入资源池那一张 ⇒ 这句的前提被本卡推翻，design §1 明写「两处都要改注释，不只是改代码」，
  另一处（`_run_info_snapshot` 的 `resource_pool_id`）由本任务 Step 3 改，这一处**原本没有任务认领**）
- Modify: `backend/app/modules/testplan/schemas.py`（`PlanReportOut` 加 `resource_pool_name: str | None`）
- Modify: `backend/tests/test_d183_plan_reports.py:255-259`（二十键 → 二十一 + 一句快照报告该格恒 null）
- Test: `backend/tests/test_r6_plan_exec_config.py`（续写 G 腿 + 快照报告 null 腿）

**Interfaces:**
- Consumes: `_verify_pool()` 的 `tuple[str, str] | None`（Task 3）。
- Produces: `_run_info_snapshot(resource_pool_id: str | None = None, resource_pool_name: str | None = None) -> dict`（`resource_pool_id` 从恒 `None` 变成真值，`resource_pool_name` 是**新增键**）；`PlanReportOut.resource_pool_name: str | None`（报告出参的投影函数是 `_report_out`，`services.py:3119`）。

- [ ] **Step 1: 写失败测试**

- **G** 投递成功后：`plan_report.run_info` 里 `resource_pool_id` 与 `resource_pool_name` 都是**投递那一刻**的值；随后把池改名 → 重新读那份报告 → 名字**仍是旧的那个**（快照不追名，先例是明细行的 `subject_name`）。
- **null 腿**：没选池的投递 → 出参 `resource_pool_name is None`（**键在**）；事后快照报告（`plan_report_create`）→ 同样 `None` 且**键在**。表头写明为什么不是「键缺失」：`_dump` 是裸 `model_dump()` 无 `exclude_none`（`core/service.py:663`），且 D683 已把「键在、值为 null」钉成快照报告的正确形状（`test_d183_plan_reports.py:259-263`）。

- [ ] **Step 2: 跑，确认红** → Expected: 红在 `KeyError: 'resource_pool_name'`

- [ ] **Step 3: 实现**

`_run_info_snapshot` 的 `resource_pool_id` 那格注释里「§10.1 第 2 条裁定不做」整段换成 spec 的推翻记录 + 一句「写 null 而不是省掉这个键」的原由仍然成立（读侧按固定键取，缺键与「没有池」分不清）。`_report_out` 里从 `r.run_info` 取 `resource_pool_name`，**不许**为了拿名字去 join `resource_pool`（那是把快照读成实时值，违反报告读路径零现算的判据 2）。

  > ⚠ **勘误（2026-12-16 执行时，控制者自纠 —— 这句按字面写会 500）**：「从 `r.run_info` 取」漏了一件事：
  > **`run_info` 整列可以是 `NULL`**，而且事后快照那一类报告**必定**是 `NULL` ——
  > `plan_report_create` 里那次 `PlanReport(...)` 压根不写 `run_info=`（实测全文件 `run_info=` 只有投递那一条），
  > 列 `nullable=True`，`models.py:450-453` 明写「只有投递路径会写 `run_info`…事后快照没有配置可抄」，
  > 两类报告行的区分位就是 `run_info IS NOT NULL`，且已被 `tests/test_r1_t3_plan_report_container.py:353` 钉死。
  > ⇒ 必须写成 `(r.run_info or {}).get("resource_pool_name")`，并把「为什么要容 NULL」写在旁边注释里
  > （**不是防呆，是这一列的语义**）。本计划 Step 4 要跑的 `test_d183_plan_reports.py` 走的正是
  > `plan_report_create` 那条路 —— 按字面实现会当场红/500，那是正确的红，别绕开它去"兼容"。

- [ ] **Step 3b: 改第二处被本卡推翻前提的注释（design §1 明写「两处都要改注释」，此前无任务认领）**

`backend/app/modules/testplan/models.py` 里 `PlanExecutionQueue` 的逐列口径 `run_mode` 那一段（实测 `:646-647`）
现写：「默认 serial 是存量与新建共同的诚实默认值——**没有资源池时**并行也没有意义」。
本卡就是引入资源池那一张 ⇒ 这句的**前提被本卡推翻**了：现在有池了，「没有资源池」不再是理由，
而结论（默认 serial）**仍然对**，只是理由换成 design §2 那条真理由（单 worker `--pool=solo`，
`app/worker.py:3` ⇒ 并行没有执行体来跑，与有没有池无关）。
**只改这一句的理由，不改 `run_mode` 那一列、不改默认值、不动 `resource_id` / `num`**。
（design 有两句看起来打架，这里说清：**§1 `:18` 要改的是「列旁依据」那段散文**，
**§4 第 5 条「`run_mode` … 一个字节不动」说的是列、默认值与代码**。
两者不冲突：**注释改、代码不改**。若你把它读成「所以注释也别动」，那就是把 §1 那条明确要求作废了。）
旁边那句「日后真开资源池时…」（实测 `:644`，`resource_id` 段内）**也照实更新**：池这一格**已经**有了，
就是 `plan_record.resource_pool_id`（0109），别让它继续预告「届时补列」而指着一个已存在的列说将来。
同一段话在 `services.py:4290` 与 `:4299` 各有一份（投递处逐列注释），一并改成与 models 侧一致 ——
**三处不许各说一套**（本仓的逐列口径就是给人读的唯一真源）。
这条**不需要新测试**：`run_mode` 恒 `serial` 早已被 `test_r1_execution_report_schema.py:391`
（「`run_mode` 默认必须是 serial」）与 `test_r1_t3_plan_report_container.py:439` 钉着，
design 腿表里的 **H** 由这两条既有断言覆盖，另写一条是重复记账。

- [ ] **Step 4: 跑，全绿**（含前面 11 条）→ 再跑 `tests/test_d183_plan_reports.py tests/test_d230_plan_report_export.py tests/test_d229_schedule_plan_report.py -q`
Expected: 全绿（导出那份 HTML 也读报告头，别让它在新键上崩）

- [ ] **Step 5: 变异自检**：把 `_report_out` 改成现查 `resource_pool.name` ⇒ 腿 G 必须红。跑法同 Task 3 Step 6。

- [ ] **Step 6: 静态门 + 提交**

提交：`feat(testplan): R-6 报告落到资源池 —— run_info 快照带 id 与名字，详情出 resource_pool_name（R-6）`

---

### Task 5: 执行配置弹窗组件

**Files:**
- Create: `web/src/pages/planDetail/runConfigModal.tsx`
- Create: `web/src/pages/planDetail/runConfigModal.test.tsx`
- Modify: `web/src/api/plan.ts`（新增 `PlanPoolField` 手写交集并并进 `PlanDetail`（`:232`）与 `PlanUpdateBody`（`:162`，**它是 module-private，别为了弹窗去 export 它** —— 弹窗把 body 交给 `planApi.update` 就够）；`schema.d.ts` 一个字节不动）

**Interfaces:**
- Consumes: `platformOpsApi.pools(projectId, keyword?, enabledOnly?)`（`web/src/api/platformOps.ts:62`，第三参 `enabledOnly` 本刀传 `true`）；`planApi.update`（`api/plan.ts:604`）；`can` / `patternsForProject`（`web/src/auth/perms`）；`EmptyState`（`web/src/ui/EmptyState.tsx`，`variant` = `first`/`error`/`locked`）；`ModalShell`（`size="sm"`）。
- Produces:
  ```ts
  export type PlanPoolField = { resource_pool_id?: string | null };
  export function RunConfigModal(props: {
    open: boolean; plan: PlanDetail | null; projectId: string; perms: string[];
    onClose: () => void; onRun: () => void;
  }): JSX.Element;
  ```
  —— 语义：保存（PATCH）成功才回调 `onRun()`；PATCH 失败**不发** POST。
  `resource_pool_id` 必须写成**可选**（`?:`），理由与 `PlanReportDispatchField`（`:98-105`）逐字同源：`gen:api` 本刀禁跑，生成物里没这一键；而后端没上 0109 时整个键都不存在，那一格画「未选池」是真话，画 `undefined` 或崩了是假话。

- [ ] **Step 1: 写失败测试**（`runConfigModal.test.tsx`；`*.test.tsx` 才走 jsdom）

1. 有 `resource:pool:read` → 选择器渲染，且预选值 = `plan.resource_pool_id`。
2. **无**该位 → 选择器 `queryByTestId("plan-run-config-pool")` 为 `null`（**不渲染**，不是 disabled），并有一句说明为什么。
3. 池列表取到但为空 → `EmptyState`；**「去资源池新建」那枚把手只在有 `resource:pool:create` 时渲染**
   （spec §6.6 第 6 条原话「（有 `resource:pool:create` 才渲染这一句）」+ 本仓口径「无权限的按钮不渲染，
   不是置灰」，先例 `settings/PlatformOpsTab.tsx:277`），无该位时空态话术改口为「可请管理员先登记一个」，
   **不许**对着没有新建位的人讲「你先去登记」（把他支使到一扇打不开的门 = 假门）。
   写法上保持**一处** `EmptyState`、`primary` 走三元：`emptyStateActions` 是**源码文本**扫描
   （`/(^|\s)primary=/`，该门 `:145`），拆成两处空态就会 +1 撞 `NO_PRIMARY_BASELINE = 57` 那条双向棘轮。
4. 池列表取失败 → `EmptyState variant="error"` + 重试钮，**与「没有池」是两句不同的话**。
5. 清空后保存 → `planApi.update` 收到的 body 含 `resource_pool_set: true, resource_pool_id: null`。
6. PATCH 失败 → **`onRun` 不被回调**（本弹窗的判据）。
   > 勘误（2026-12-16 实现后）：本条原写「`planApi.execute` 零调用（断 mock 调用次数为 0）」，
   > 但 `planApi.execute` 的 POST **不在本弹窗里发** —— 组件只 `props.onRun()`，
   > 真正 POST 的是 Task 6 的接线（`planDetail.tsx:141`）。在本组件断 execute 零调用
   > 断的是一枚它根本不会碰的 mock = 恒真好绿。改断 `onRun` 未被回调，才是
   > 「配置没存上就不交回父级去 POST」这条规格在这张卡边界内的真判据；
   > POST 那条腿（含「PATCH body 恰好 {project_id, plan_id}」）由 Task 6 钉。
7. 绑着的池在可用列表里找不到 → 说一句**可观察事实**（「计划绑定的资源池不在可用池列表里，请重新选择」）
   且仍能改绑；**不点名**是「已被删除」还是「已被停用」（Review Focus 2 的前端半边）。
   > 勘误（2026-12-16 实现后）：本条原写「有一句点名『绑定的资源池已被删除』」，那是我把 spec §5.3
   > `:97-98`「400 人话点名是哪种」**错挪到前端**了。点名归后端：`_pool_ref` 按 id 查、不吃
   > `enabled` 过滤，所以它分得清「行没了」与「行还在但停用」，由 Task 3 的腿 **B/C** 钉两条不同的话。
   > 前端这一格拿的是 `enabled_only=true` 的可用池列表（Task 5 Step 1 自己定的取数口径），
   > 对界面来说「被删」与「被停用」物理上同形 —— 没有区分位就不许挑原因
   > （同 `planReportDetail.tsx:86-91` 的口径），硬点名就是编。
8. 执行模式那一格是**只读文本**「串行」，DOM 里不存在 `radio`/`select` 之类的 mode 把手（钉住「模式锁串行」，防下一个会话顺手加单选钮）。

- [ ] **Step 2:** Run `cd /d/item/ai-test/web && npx vitest run src/pages/planDetail/runConfigModal.test.tsx` → Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现**

三态门各就各位；池下拉 label 用 `名字（kind）`（kind ∈ `api|ui|adb|local`，`platform_ops/models.py:21`；不按 kind 过滤的理由见 spec §6.1）；「执行模式：串行」旁边一句依据 tooltip（单 worker `--pool=solo`，`app/worker.py:3`）。RTL 里**别用 `waitFor` 重试有副作用的点击**（antd 门户会把进程冻死），改有次数上限的轮询。

- [ ] **Step 4:** 同 Step 2 → Expected: 8 passed
- [ ] **Step 5:** `npx tsc -b` → 退出码 0；`npx eslint .` → 无错；`grep -c $'\ufffd'` 三个文件均 0
- [ ] **Step 6: 提交** `feat(web): R-6 计划执行配置弹窗（池可空可清、模式只读串行、PATCH 先行）（R-6）`

---

### Task 6: 接线计划详情 —— 那颗按钮改开弹窗

**Files:**
- Modify: `web/src/pages/planDetail.tsx`（`:136-165` 的 `executePlan` 与 `:249-252` 那颗钮；弹窗挂载）
- Test: `web/src/pages/planDetail.test.tsx`（续写）

**Interfaces:**
- Consumes: `RunConfigModal`（Task 5）。
- Produces: 那颗钮的 `data-testid="plan-detail-execute"` **不变**（e2e 与 `product.contract` 认它）；
  **不新增 testid** —— 「打开弹窗」这个动作就发生在那颗既有钮上，Task 6 的测试直接点 `plan-detail-execute`；
  弹窗内部只有 Task 5 已定义的 `plan-run-config-pool` 一枚（无池读位时它不渲染，那本身就是断言目标）。

  > ⚠ **勘误（2026-12-16 执行时，控制者实测）**：「弹窗内部只有 `plan-run-config-pool` 一枚」是错的 ——
  > Task 5 落地后实测弹窗一共发 **15 枚** id：13 枚走 `data-testid=`（`-modal -bound -ok -cancel
  > -mode -mode-value -pool -pool-note -pool-loading -pool-missing -pool-create -pool-retry
  > -save-error`），另有 `-pool-empty` / `-pool-error` 两枚走 `EmptyState` 的 `testId=` 属性
  > （只 `grep data-testid=` 会漏掉这两枚，我第一遍就漏了）。
  > 测试引用数逐枚数过：只有 **`plan-run-config-bound` 是 0 引用**（台账 M-10 那笔债里还剩的这一枚；
  > M-10 当时点了两枚，另一枚 `-cancel` 已在控制者补写腿 R-6-C-2 时被
  > `runConfigModal.test.tsx:375` 引用走，别再照 M-10 的旧账重报），其余 14 枚 1–22 处不等。
  > 若 Task 6 接线仍用不上 `-bound`，按 M-10 的说法那层 `<div>` 的 testid 可以摘。
  > ⇒ 对 Task 6 的实际影响：**接线测试可以也应该点 `plan-run-config-ok` / `plan-run-config-cancel`**
  > 走完整链路（PATCH → POST），不必为了「只有那一枚」而绕路去够组件内部。
  > 但**「不新增 testid」这条约束照旧有效** —— 上面那 15 枚都是 Task 5 已有的，本卡一枚都不许再加。
  > 另外 `perms` 在 `planDetail.tsx:77` 已经有了（`patternsForProject(project, user?.is_system_admin)`），
  > 直接传下去，**不要**在弹窗里再算一遍（弹窗是纯展示件，这是 Task 5 的设计前提）。

- [ ] **Step 1: 写失败测试**：点「执行计划」→ 出现弹窗而不是直接发 POST（断 `planApi.execute` 零调用）；弹窗里点「执行」→ PATCH 后 POST，且执行完状态卡与关联表都重取（沿用既有 `bumpRefresh` 断言写法）。
- [ ] **Step 2:** `npx vitest run src/pages/planDetail.test.tsx` → FAIL
- [ ] **Step 3: 实现**，并把 `:136-138` 那句「不弹二次确认」的注释改掉：这个框**不是确认框**，是配置入口；「回执会把投了谁/没投谁全列出来」那句对回执仍然成立（别把这段注释删了 —— 它挡的是真的误读）。
- [ ] **Step 4:** 同 Step 2 → passed；再跑 `npx vitest run src/pages/planDetail.test.tsx src/pages/planDetail/runConfigModal.test.tsx src/pages/planReportDetail.test.tsx` → 全绿
- [ ] **Step 5:** `npx tsc -b` 0；`npx eslint .` 干净
- [ ] **Step 6: 形状门**（改了 `src/**`，先按名字找有没有守着这块的门）
Run: `cd /d/item/ai-test/web && npx vitest run src/product.contract.test.ts src/navTargets.contract.test.ts src/emptyStateActions.contract.test.ts src/pageLayout.contract.test.ts src/pageCopyVocab.contract.test.ts src/emoji.redline.test.ts`
Expected: 全绿。若 `emptyStateActions` 红：读它自己的注释再动，**别为了过门把把手改名成 `primary=`**（那条门专门为识破这种化妆改动写过）。
- [ ] **Step 7: 提交** `feat(web): R-6 执行计划走配置弹窗（按钮 testid 不变）（R-6）`

---

### Task 7: 报告详情页那一格 + 收尾核查

**Files:**
- Modify: `web/src/pages/planReportDetail.tsx`（**加进 `:377` 那一组** `Descriptions`（`column={3}`：所属计划 / 生成人 / 生成时间 / 更新时间）—— 池是**身份**元数据。**不要**加进 `:339` 那一组：那一组是十个数字（两个率 + 八个计数）的指标块，`column={{xs:2,md:4}}`，往里塞一格文字会把指标块的密度与对齐改掉）
- Modify: `web/src/api/plan.ts`（新增 `export type PlanReportPoolField = { resource_pool_name?: string | null };` 并**并进 `PlanReportOut` 那个交集**（`:94`）—— 照 `PlanReportDispatchField`（`:98-105`）的写法与注释理由，`?` 必须给，`schema.d.ts` 不动）
- Test: `web/src/pages/planReportDetail.test.tsx`（续写）

- [ ] **Step 1: 写失败测试**：有值 → 画名字；`null` → 画「—」且那句话**只说这格记的是什么 + 挡掉误读**，断 `visibleTips()` 里既无「事后」也无「未派发」（复用 `:291` 那个 helper，别另起一把尺）；键整个缺失（老后端）→ 不崩、画「—」。
- [ ] **Step 2:** `npx vitest run src/pages/planReportDetail.test.tsx` → FAIL
- [ ] **Step 3: 实现**，文案仿 `NO_DISPATCH_RUN`（`:88-91`）的结构写一个新常量 `NO_POOL`，旁边注释点名「后端没给区分位 ⇒ 不许挑原因」这条既有口径。
- [ ] **Step 4:** 同 Step 2 → passed
- [ ] **Step 5: 真浏览器量这一格 —— 本刀前置不成立，改为「记账」而不是「量」**

  实读两件事叠在一起，使这一步**现在跑不了**：(1) `docs/2026-12-12-agent-rules.md:24` 立着
  「**不碰数据库**：`testpilot` 是共享 dev 库」；(2) 我用应用自己的连接层只读探针实测该库
  `plan_report = 0 / plan_record = 0 / resource_pool = 0` ⇒ 报告详情页在真浏览器里**根本没有一行可开**，
  打开就是空态/错误态，量不到那一格在有值时挤不挤。
  「只在 fetch 层造夹具」救不了这一步：夹具能骗过取数，骗不过 `plan_report_id` 对应的路由与页面本身要取到报告。

  **所以本步改成三件做得到的事，一条数字都不许编**：
  1. 复用 5173 上已有的 vite（PID 见台账；**不许起第二个**），只量**空态/无权限态**那一屏，
     确认这一格的新增没把页头挤坏（首屏可见列 ≤ 8、横向溢出 0）—— 空态是真能量的。
  2. 有值那一态的版式**明确记为欠账**：写进台账 + 在提交信息里写「有值态未在真浏览器量过，
     前置是 dev 库无报告行且本仓禁写该库」。**提交信息里不许出现没量过的数字。**
  3. 要不要为量这一格往 dev 库造一条真报告，属业主裁定（见台账同名裁定），**不要自己动手塞数据**。

  > ⚠ **勘误（2026-12-16 终审修复波补，R-6）：上面第 1 条「空态是真能量的」也过期了 —— 那一格
  > 有值态与空态都量不到，且是同一个原因。** 上一句把「页面空态」与「那一格的空态」混成了一件：
  > `planReportDetail.tsx:293` 的 `if (!report)` 早退在身份 `Descriptions`（`:385`，「资源池」格在
  > `:398-399`）**之前**，dev 库 `plan_report = 0` ⇒ 真浏览器里连那组 `Descriptions` 都不渲染，
  > 于是「报告取到了、但 `resource_pool_name` 是 `null`」这一态同样没有任何入口。
  > ⇒ 正确的欠账口径是「**那一格的有值态与空态都量不到**」，判据同一条（dev 库零报告 + 禁写该库），
  > 不是「空态能量、有值量不到」。业主 2026-12-16 已把这条记为 e2e 欠账（台账 §7 由业主同步，本计划只记此勘误）。

- [ ] **Step 6: 全量静态门**（开发期只跑自己改动相关的文件，别拿全量当结论）
`cd /d/item/ai-test/web && npx tsc -b && npx eslint . && npx vitest run src/pages/planReportDetail.test.tsx`
`cd /d/item/ai-test/backend && .venv/Scripts/python.exe -m ruff check app tests migrations scripts && .venv/Scripts/lint-imports.exe`
`import-linter` 必须 **4 kept / 0 broken**，且 `testplan` 仍在契约 1 清单里（漏登记 = 「4 kept」是漏数撑出来的假绿，台账 R64）。
- [ ] **Step 7: 后端本卡全量 + 相邻门一次性收口**
Run: `cd /d/item/ai-test/backend && TP_TEST_SCHEMA=testpilot_r6t7 .venv/Scripts/python.exe -m pytest tests/test_r6_plan_exec_config.py tests/test_d183_plan_crud.py tests/test_d183_plan_status.py tests/test_d183_plan_reports.py tests/test_r1_execution_report_schema.py tests/test_r1_t3_plan_report_container.py tests/test_d683_report_item_dispatch_run.py -q`
Expected: 全绿，把数字写进台账。
- [ ] **Step 8: 代码 review**（业主规矩 4：开发期做 review + 界面查看，**不跑 e2e**）：派一个不带着自己结论的复审读 `git diff`，重点驳 spec §6 那六条我自己拍的决定。
- [ ] **Step 9: 提交并记账** —— 台账 `docs/2026-12-14-metersphere-parity-ledger.md`：§5 的 R-6 行改成实录（提交号、腿表、变异实测、量到的数字），§5 号位清单加 `0109`=R-6，§6 第二档划掉 R-6，**并把 §7 欠账原样抄进去**（并发受 `capacity` 约束、串行按 num 互斥 = 本刀不交付，要另立调度卡）。
「迁移 0109 已写但**未升开发库**」也要写在台账里，别让人以为看不到效果是 bug。

  > ⚠ **勘误（2026-12-16 执行时）：这一句已经过期，照抄进台账就是写假账。**
  > 业主当场批了「跑，升 0109」，迁移**已升开发库**。实测证据（只读探针 `backend/.tmp/r6_dev_col_probe.py`）：
  > `alembic_version = ['0109']`、`information_schema` 里 `plan_record.resource_pool_id` **在**、库名 `testpilot`。
  > ⇒ 台账要写的是「**0109 已升开发库 `testpilot`**（业主 2026-12-16 批准）」，
  > 并且**不要再写**「看不到效果是 bug」那句 —— 现在界面上看不到池，原因只剩「前端还没接线（Task 6）」，
  > 不是库没升。本计划 §24 那条「跑迁移属破坏性动作、每次另问」**仍然有效**：批的是这一次 0109，
  > 下一张卡的迁移照样另问。

---

## 施工顺序与依赖

Task 1 → 2 → 3 → 4 严格串行（后面的签名建在前面的产出上）；Task 5 可与 3/4 并行（只依赖 Task 4 的出参**名字**，`resource_pool_name` 已在本计划里钉死，可以先写组件后接真数据）；Task 6 依赖 5；Task 7 依赖 4 + 6。
