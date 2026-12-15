"""D374：run 行在**出生时**认领它的计划（`run_record.plan_id`），回填改读这一列、不再读
旧的 run→计划关联表。

本条钉死的是台账 §204.4 的裁定：`plan_execute` 今天先投 worker、**再**在末尾 commit
关联行，于是「run 已提交、关联还没提交」是四类执行（scenario/ui/adb/api）都躲不掉的
结构性中间态——api_case 的回填（同步、发生在 handler 内部）最典型：link 根本没来得及落，桥读 link
读出空 ⇒ 回填静默不发生（本卡点名的死分支）。修法是给 `plan_execute` 投递期间设 `ctx.plan_id`，
四家执行服务把它写进各自 run 行的 `plan_id` 列；回填 handler 改读这一列（已提交的一个值），
与 link 何时提交再无关系。

六腿（§204.5 腿号沿用）：

1. 静态：`ServiceCtx` 有 `plan_id`；且 D374 触碰域里的**没有任何** `*In` 模型声明 `plan_id`
   （阳性对照：同一把尺子要能抓到 `project_id`，否则尺子死的）。`plan_execute` 体内 `ctx.plan_id`
   恰赋值 2 处（设 + finally 清）、读取 0 处。
2. 静态：`plan_id` 这一列三处对得上——`RunRecord` 表里有、0085 迁移 `add_column` 了、
   `new_run`/`save_run` 都写进 `RunRecord(...)`（防「加了列没人写」，D368 S7 同款）。
3. 症状（修前必红）：按 `_PLAN_RUN_SERVICES` 的**四类**参数化（参数表从源码 dict 里 AST 抠，
   不手抄——将来加第五类自动多一条腿）。一个项目里挂全四类、投一次 `plan_execute` ⇒ 四类
   派发到的 handler 的 `ctx.plan_id` 必须各等于计划 id（`getattr(ctx, "plan_id")` 修前是
   "MISSING" ⇒ 红）。
4. 对照（今天就绿）：`POST /api-cases/{id}/run` 直调（不经计划）⇒ run 行 `plan_id is None`，
   钉住「别把计划开关当全局开关」。
5. 竞态（§205.2 的确定化）：造一个 `plan_id` 已盖、但**没走计划投递**的 run（不经
   `plan_execute`，直接落 run 行、无关联行），直接调
   `sync_automation_case_status`（§G 桥）⇒ 功能用例翻到 completed。修前 handler 读 link（空）不翻
   ⇒ 红；修后读 `run.plan_id` ⇒ 绿。把「run 已提交、link 还没提交」那一格单独拉出来确定性复现，
   不等 worker、不造竞态。
6. 身份（腿 B / D371 镜像）：非项目成员的系统管理员经计划执行 api_case ⇒ 回填发生且
   `updated_by` 是那位管理员（换掉 test_d371 的 adb 入口成 api_case 直调桥，形状照抄）。

变异自检（每条各红自己的腿，四态判定）：
M1 `new_run` 不写 plan_id ⇒ ②③；M2 `plan_execute` 设了不清 ⇒ ③ 第二条腿错认领（若有可判别输入）；
M3 handler 仍读 link ⇒ ⑤（造无 link 行仍应翻 ⇒ 红）；M4 `plan_id` 泄进某 `*In` 模型 ⇒ ①；
M5 腿 B 退回 `{"id": ...}` ⇒ ⑥；M6 桥摘 `user_name/is_system_admin` ⇒ ⑥（D371 复用）。
"""
from __future__ import annotations

import ast
import uuid
from pathlib import Path
from types import SimpleNamespace

from sqlalchemy import select

_ROOT = Path(__file__).resolve().parents[2]
APP = _ROOT / "backend" / "app"
MIGR = _ROOT / "backend" / "migrations" / "versions"

_BASE = "/api/v1"
SENTINEL = "d374-sentinel-not-a-user"

# 腿 ① 的 `*In` 扫描范围框在 D374 触碰的域里——既够判别（`plan_id` 若泄进任何一处入参模型
# 都会被抓），又不把全仓模型全扫一遍。落地时按实际入参模型所在文件微调这份清单。
_IN_SCOPE = (
    "modules/api_test/case_services.py",
    "modules/api_test/services.py",
    "modules/api_test/schemas.py",
    "modules/scenario/services.py",
    "modules/scenario/schemas.py",
    "modules/ui_test/debug_services.py",
    "modules/adb_test/debug_services.py",
    "modules/functional/schemas.py",
    "modules/execution/services.py",
    "modules/schedule/service.py",
)


def _src(rel: str) -> str:
    return (APP / rel).read_text(encoding="utf-8-sig")


# ---------------------------------------------------------------- 腿 ①（静态，零 DB）


def test_service_ctx_has_plan_id_and_no_in_model_does() -> None:
    """① `ServiceCtx` 有 `plan_id`；D374 触碰域里的 `*In` 模型无 `plan_id`（阳性对照抓 project_id）。"""
    ctx_names: set[str] = set()
    tree = ast.parse(_src("core/service.py"))
    for node in ast.walk(tree):
        if isinstance(node, ast.ClassDef) and node.name == "ServiceCtx":
            for sub in node.body:
                if isinstance(sub, ast.AnnAssign) and isinstance(sub.target, ast.Name):
                    ctx_names.add(sub.target.id)
                elif isinstance(sub, ast.Assign):
                    for t in sub.targets:
                        if isinstance(t, ast.Name):
                            ctx_names.add(t.id)
    assert "plan_id" in ctx_names, (
        f"ServiceCtx 缺 plan_id 字段（实测字段 {sorted(ctx_names)}）⇒ D374 的出生认领没落地")

    in_fields: set[str] = set()
    in_saw_project_id = False
    for rel in _IN_SCOPE:
        for node in ast.walk(ast.parse(_src(rel))):
            if isinstance(node, ast.ClassDef) and node.name.endswith("In"):
                for sub in ast.walk(node):
                    if isinstance(sub, ast.AnnAssign) and isinstance(sub.target, ast.Name):
                        in_fields.add(sub.target.id)
                        if sub.target.id == "project_id":
                            in_saw_project_id = True
    assert in_saw_project_id, "阳性对照失手：范围内一个带 project_id 的 *In 模型都没扫到，尺子死的"
    assert "plan_id" not in in_fields, (
        f"plan_id 泄进了入参模型 {sorted(in_fields)}：它只能由 plan_execute 服务端盖，"
        "不许从 HTTP 入参进来（注入面）")


def test_plan_execute_assigns_ctx_plan_id_per_link_and_reads_zero() -> None:
    """① plan_execute 体内 ctx.plan_id 恰赋值 2 处（**逐条设 + 逐条清**）、读取 0 处。

    「恰 2 处」这个数字的依据是**生命周期**，不是数数：`ctx.plan_id` 是**逐条关联**有效的
    （第 N 条投出去时 handler 要能认出这是哪个计划，投完立刻清，否则下一条会错认领上一条的
    计划 —— §204.4），所以形状必然是「循环内设一次 + 循环内 finally 清一次」= 2。
    与之对照，`ctx.report_id` 是**整次投递**有效的（一份容器对本次投递每条关联都相同），
    所以它是「循环外设一次 + 外层 finally 清一次」，也恰是 2，但那 2 处的位置不能互换。

    R-1 T3 落地时这里红过一次：T3 在外层 finally 里顺手又清了一次 plan_id（把计数顶成 3）。
    **修法是把外层那一句删掉，不是把这个数放宽成 3**（已按此修，见 services.py 外层 finally
    的注释）。理由不是洁癖：外层多一句清除会让这条门**失去判别力** —— 真把里面那条
    `finally: ctx.plan_id = None` 删掉（那正是本条要防的 bug），计数会从 3 回到 2，
    门反而变绿。守住 2 才守得住它想防的那个错认领。
    """
    tree = ast.parse(_src("modules/testplan/services.py"))
    func = next(n for n in ast.walk(tree)
                if isinstance(n, ast.AsyncFunctionDef) and n.name == "plan_execute")
    assigns = reads = 0
    for node in ast.walk(func):
        if not (isinstance(node, ast.Attribute) and node.attr == "plan_id"
                and isinstance(node.value, ast.Name) and node.value.id == "ctx"):
            continue
        # 赋值：该 Attribute 是某 Assign 的 target；否则算读。用 (行号) 归一避免重复计数。
        is_assign = any(isinstance(p, ast.Assign) and p.value is not None
                        and node in _targets(p) for p in ast.walk(func))
        if is_assign:
            assigns += 1
        else:
            reads += 1
    assert assigns == 2, (
        f"plan_execute 里 ctx.plan_id 赋值 {assigns} 处（应为 2：**逐条设 + 逐条清**，"
        "两处都在循环体内）；设而不清会让『第 2 条跳过、第 3 条错认领第 1 条的计划』"
        "（§204.4 逐条设、跑完清）。若你是在外层 finally 加了一句防御性的清除才红："
        "**删掉那一句**，别把这个数放宽成 3 —— 外层多清一次会让本条失去判别力，"
        "理由逐字见本函数 docstring 末段。")
    assert reads == 0, "plan_execute 不该读 ctx.plan_id，只负责设/清；读它的应是各域 handler"


def _targets(node) -> list:
    return list(node.targets)


# ---------------------------------------------------------------- 腿 ②（静态，零 DB）


def test_plan_id_column_wired_through_model_migration_and_ctors() -> None:
    """② plan_id 三处对得上：RunRecord 表有列、0085 迁移 add_column、new_run/save_run 都写。"""
    from app.modules.execution.models import RunRecord

    table_cols = set(RunRecord.__table__.columns.keys())
    assert "plan_id" in table_cols, f"RunRecord 缺 plan_id 列（列集合 {sorted(table_cols)}）"

    mig = next(p for p in MIGR.glob("0085_*.py") if "run_plan_id" in p.name)
    add_cols: set[str] = set()
    for node in ast.walk(ast.parse(mig.read_text(encoding="utf-8-sig"))):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) \
                and node.func.attr == "add_column" and len(node.args) > 1 \
                and isinstance(node.args[1], ast.Call):
            col = node.args[1]
            if isinstance(col.func, ast.Attribute) and col.func.attr == "Column" \
                    and col.args and isinstance(col.args[0], ast.Constant):
                add_cols.add(col.args[0].value)
    assert "plan_id" in add_cols, f"0085 迁移没 add_column('plan_id')（add 到的 {sorted(add_cols)}）"

    svc = ast.parse(_src("modules/execution/services.py"))
    ctor_writes: dict[str, set[str]] = {}
    for node in ast.walk(svc):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "RunRecord":
            owner = next((fn.name for fn in ast.walk(svc)
                          if isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef))
                          and _contains(fn, node)), None)
            if owner in ("new_run", "save_run"):
                ctor_writes.setdefault(owner, set()).update(k.arg for k in node.keywords)
    for ctor in ("new_run", "save_run"):
        assert "plan_id" in ctor_writes.get(ctor, set()), (
            f"{ctor} 没把 plan_id 写进 RunRecord(...)（写了 {sorted(ctor_writes.get(ctor, set()))}）")


def _contains(fn, node) -> bool:
    return node in [n for n in ast.walk(fn)]


# ---------------------------------------------------------------- 腿 ③（症状，DB）


def _plan_run_services() -> dict[str, str]:
    """从 testplan/services.py 的 `_PLAN_RUN_SERVICES` dict 里 AST 抠参数表，不手抄。"""
    tree = ast.parse(_src("modules/testplan/services.py"))
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign):
            for t in node.targets:
                if isinstance(t, ast.Name) and t.id == "_PLAN_RUN_SERVICES":
                    assert isinstance(node.value, ast.Dict)
                    return {k.value: v.value for k, v in
                            zip(node.value.keys, node.value.values, strict=False)}
    raise AssertionError("没在 testplan/services.py 里找到 _PLAN_RUN_SERVICES")


async def _seed_subjects(session, pid: str, user_id: str) -> None:
    """d225 同款：一个项目里种全四类可运行对象，id 稳定可查。"""
    from app.modules.adb_test.models import AdbCase
    from app.modules.api_test.models import ApiCase
    from app.modules.scenario.models import Scenario
    from app.modules.ui_test.models import UiCase

    session.add_all([
        Scenario(id="sc-d374", project_id=pid, name="登录场景", status="normal",
                 step_graph={"nodes": [], "edges": []}, fail_fast=1, version=1,
                 project_public=True, owner_id=user_id),
        UiCase(id="ui-d374", project_id=pid, name="登录界面", status="normal",
               steps=[], enabled=1, project_public=True, owner_id=user_id),
        AdbCase(id="ad-d374", project_id=pid, name="登录真机", status="normal",
                steps=[], enabled=1, project_public=True, owner_id=user_id),
        ApiCase(id="ap-d374", project_id=pid, definition_id="def-x", name="登录接口",
                priority="P2", project_public=True, status="normal", owner_id=user_id),
    ])
    await session.commit()


async def test_plan_execute_threads_plan_id_to_all_four_sinks(client, session, make_user,
                                                              monkeypatch) -> None:
    """③ 一个项目挂全四类、投一次 ⇒ 四类 handler 的 ctx.plan_id 各 == 计划 id（修前 MISSING ⇒ 红）。"""
    from app.core.registry import REGISTRY

    services = _plan_run_services()
    assert len(services) == 4, f"预期四类派发，实测 {services}（本腿参数表跟着 dict 走）"

    user, h = await make_user("d374sym", admin=True)
    r = await client.post(_BASE + "/projects", json={"name": "d374sym"}, headers=h)
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    await _seed_subjects(session, pid, user.id)
    r = await client.post(_BASE + "/plans", json={"project_id": pid, "name": "d374sym",
                                                  "automatic_status_update": True}, headers=h)
    assert r.status_code == 201, r.text
    plan_id = r.json()["id"]
    for st, sid in (("scenario", "sc-d374"), ("ui_case", "ui-d374"),
                    ("adb_case", "ad-d374"), ("api_case", "ap-d374")):
        r = await client.post(_BASE + f"/plans/{plan_id}/case-links", json={
            "project_id": pid, "plan_id": plan_id, "subject_type": st, "subject_id": sid}, headers=h)
        assert r.status_code == 201, r.text

    captured: dict[str, object] = {}

    def rec(svc_name: str):
        async def handler(payload, ctx):
            captured[svc_name] = getattr(ctx, "plan_id", "MISSING")
            return SimpleNamespace(run_id=f"run-{uuid.uuid4().hex[:12]}")
        return handler

    for svc in services.values():
        spec = REGISTRY.get(svc)
        assert spec is not None, f"{svc} 未注册"
        monkeypatch.setattr(spec, "handler", rec(svc))

    r = await client.post(_BASE + f"/plans/{plan_id}/execute",
                         json={"project_id": pid, "plan_id": plan_id}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["submitted"] == 4, f"四类应全投（实测 submitted={r.json()['submitted']}）"

    for svc in services.values():
        got = captured.get(svc, "NOT-REACHED")
        assert got == plan_id, (
            f"{svc} 派发时 ctx.plan_id={got!r}（应 == 计划 {plan_id}）：plan_execute 没设或"
            "该域 handler 没把它写进 run 行（修前必红 ⇒ D374 核心）")


# ---------------------------------------------------------------- 腿 ④（对照，DB）


async def test_direct_case_run_has_no_plan_id(client, session, make_user) -> None:
    """④ 直调不经计划 ⇒ run 行 plan_id is None（别把计划开关当全局开关）。今天就该绿。

    直调 `POST /api-cases/{case_id}/run`（api_case_run，case_services.py:344）是 run-and-record
    端点：真实请求成败都落 run 行、返回 200。本腿只关心「这条不经计划的 run 行 plan_id 必为 None」。"""
    from app.modules.execution.models import RunRecord

    boss, hb = await make_user("d374ctrl", admin=True)
    r = await client.post(_BASE + "/projects", json={"name": "d374ctrl"}, headers=hb)
    pid = r.json()["id"]
    from app.modules.api_test.models import ApiCase, ApiDefinition
    # 用例可达性跟着定义走（assert_def_alive）：不种定义 ⇒ run 端点 404「接口定义不存在」，
    # 根本到不了 save_run ⇒ 本腿测不到 plan_id。definition 只需满足其 NOT NULL 列；
    # 再给一个带 url 的 request，否则 merge_request 返回 None ⇒ 422「定义无请求对象」。
    # 实际 HTTP 成败无所谓（没有可达服务器），端点仍 200 落行，本腿只断 plan_id is None。
    session.add(ApiDefinition(id="def-c", project_id=pid, name="登录", method="GET",
                              path="/login", request={"url": "http://127.0.0.1/login"}))
    session.add(ApiCase(id="ap-ctrl", project_id=pid, definition_id="def-c", name="登录",
                        priority="P2", project_public=True, status="normal", owner_id=boss.id))
    await session.commit()

    rr = await client.post(_BASE + "/api-cases/ap-ctrl/run", json={
        "project_id": pid, "case_id": "ap-ctrl"}, headers=hb)
    assert rr.status_code == 200, f"run-and-record 端点应 200（请求成败都落行），实测 {rr.status_code}：{rr.text}"
    run_id = rr.json()["run_id"]
    row = (await session.execute(
        select(RunRecord).where(RunRecord.id == run_id))).scalar_one()
    assert row.plan_id is None, f"直调 run 竟带 plan_id={row.plan_id!r}：把计划维混进了非计划入口"


# ---------------------------------------------------------------- 腿 ⑤（竞态，DB）


async def test_backfill_fires_without_link_row(client, session, make_user) -> None:
    """⑤ run 已盖 plan_id、但没走计划投递（无关联行）⇒ 直接调 §G 桥仍要翻功能用例（修前读关联不翻⇒红）。"""
    from app.core.automation_sync import sync_automation_case_status
    from app.core.db import get_sessionmaker
    from app.modules.execution.models import RunRecord
    from app.modules.functional.models import FunctionalCase, FunctionalCaseAutomationLink

    boss, hb = await make_user("d374race", admin=True)
    r = await client.post(_BASE + "/projects", json={"name": "d374race"}, headers=hb)
    pid = r.json()["id"]
    r = await client.post(_BASE + "/plans", json={"project_id": pid, "name": "d374race",
                                                  "automatic_status_update": True}, headers=hb)
    plan_id = r.json()["id"]
    r = await client.post(_BASE + "/functional-cases", json={"project_id": pid, "name": "被拖着走"},
                          headers=hb)
    fid = r.json()["id"]
    session.add(FunctionalCaseAutomationLink(project_id=pid, case_id=fid, subject_type="api_case",
                                             subject_id="ap-race", created_by="sys"))
    fc = (await session.execute(
        select(FunctionalCase).where(FunctionalCase.id == fid))).scalar_one()
    fc.updated_by = SENTINEL
    fc.case_status = "prepare"
    await session.commit()

    # 造一行「plan_id 已盖、无 link」的 run（plan_id 形参是本条新增列；用系统管理员绕开成员校验）
    async with get_sessionmaker()() as s:
        run = RunRecord(project_id=pid, subject_type="api_case", subject_id="ap-race",
                        subject_name="登录接口", trigger="manual", status="passed",
                        created_by=boss.id, plan_id=plan_id)
        s.add(run)
        await s.commit()
        run_id = run.id
    # 前提（构造保证，无需再查表）：这行 run 是**直插**的、没经 plan_execute 投递 ⇒ 不存在
    # 任何 run→计划关联行。旧版此处再 `select(关联行).where(run_id)` 断 None，但 D376 删掉
    # 那张表后这条查询本身就失效，且普查门（test_d376）要求 tests/ 零引用 ⇒ 改按构造说明。

    await sync_automation_case_status(
        session, run=SimpleNamespace(subject_type="api_case", project_id=pid,
                                      id=run_id, subject_id="ap-race"),
        status="passed",
        actor={"user_id": boss.id, "user_name": boss.name,
               "is_system_admin": bool(boss.is_system_admin),
               "perms": {"functional:case:update"}, "entry": "http"})

    fc = await _fc_row(session, fid)
    assert fc.case_status == "completed", (
        f"无关联行、plan_id 已盖的 run，回填仍没翻（{fc.case_status!r}）⇒ handler 还读 "
        "旧的 run→计划关联（修前必红 ⇒ D374 核心竞态格）")


# ---------------------------------------------------------------- 腿 ⑥（身份，DB）


async def test_nonmember_admin_backfill_attributed(client, session, make_user) -> None:
    """⑥ 非成员系统管理员经计划执行 api_case ⇒ 回填发生且 updated_by = 该管理员（D371 镜像）。"""
    from app.core.automation_sync import sync_automation_case_status
    from app.core.db import get_sessionmaker
    from app.modules.execution.models import RunRecord
    from app.modules.functional.models import FunctionalCase, FunctionalCaseAutomationLink

    boss, hb = await make_user("d374admboss")
    r = await client.post(_BASE + "/projects", json={"name": "d374admp"}, headers=hb)
    pid = r.json()["id"]
    # boss 建项目即被自动登记为 PROJECT_ADMIN 成员（project_services.py），不能再另插一行
    # TESTER（uq_member 撞键）；root 只拿系统管理员位、不加成员行（非成员＝本腿的判别前提）。
    root, _ = await make_user("d374admin", admin=True)
    assert bool(root.is_system_admin) and not bool(boss.is_system_admin), "身份前提塌（读的是同一格）"
    await session.commit()  # 只有 boss 是成员；root 只拿系统管理员位（不加成员行）

    r = await client.post(_BASE + "/plans", json={"project_id": pid, "name": "d374adm",
                                                  "automatic_status_update": True}, headers=hb)
    plan_id = r.json()["id"]
    r = await client.post(_BASE + "/functional-cases", json={"project_id": pid, "name": "拖"},
                          headers=hb)
    fid = r.json()["id"]
    session.add(FunctionalCaseAutomationLink(project_id=pid, case_id=fid, subject_type="api_case",
                                             subject_id="ap-adm", created_by="sys"))
    fc = (await session.execute(
        select(FunctionalCase).where(FunctionalCase.id == fid))).scalar_one()
    fc.updated_by = SENTINEL
    fc.case_status = "prepare"
    await session.commit()

    async with get_sessionmaker()() as s:
        run = RunRecord(project_id=pid, subject_type="api_case", subject_id="ap-adm",
                        subject_name="登录接口", trigger="manual", status="passed",
                        created_by=root.id, plan_id=plan_id)
        s.add(run)
        await s.commit()
        run_id = run.id

    # 触发人是 root（系统管理员、非成员）：桥必须如实转达 is_system_admin，回填才不被桥自己造的 403 吞
    await sync_automation_case_status(
        session, run=SimpleNamespace(subject_type="api_case", project_id=pid,
                                     id=run_id, subject_id="ap-adm"),
        status="passed",
        actor={"user_id": root.id, "user_name": root.name,
               "is_system_admin": bool(root.is_system_admin),
               "perms": {"functional:case:update"}, "entry": "http"})

    fc = await _fc_row(session, fid)
    assert fc.case_status == "completed", f"非成员系统管理员经计划跑通，功能用例未翻（{fc.case_status!r}）"
    assert fc.updated_by == root.id, (
        f"归属人应为触发者 root（{root.id}），实测 {fc.updated_by!r}；哨兵没换掉＝没写")


async def _fc_row(session, fid: str):
    from app.modules.functional.models import FunctionalCase
    return (await session.execute(
        select(FunctionalCase).where(FunctionalCase.id == fid))).scalar_one()


# ---------------------------------------------------------------- 变异自检（各红各腿）
# M1 new_run 不写 plan_id      ⇒ ② 红 + ③ captured 变 "MISSING"
# M2 plan_execute 设不清        ⇒ ③ 第二条腿错认（若写不出可判别输入当场裁掉，见 runbook §6）
# M3 handler 仍读 link          ⇒ ⑤ 造无 link 行仍应翻 ⇒ 红
# M4 plan_id 泄进 *In 模型      ⇒ ① 红
# M5 腿 B 退回 {"id": ...}      ⇒ ⑥ 红
# M6 桥摘 user_name/is_admin   ⇒ ⑥ 红（复用 D371 判据）
