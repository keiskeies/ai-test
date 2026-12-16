"""R-1 T3 判据刀：一次投递 = 一份执行容器（建容器 → 逐条投递 → 终态收尾）。

T3 的实现已在工作区（`testplan/services.py` 的 `plan_execute` 段 1 与末尾收尾 +
`_finalize_report` + `plan_run_terminal`，以及 `app/shared/plan_terminal.py` 那座桥）。
本文件钉的是那些 docstring 承诺的不变式 —— 也就是后续重构最容易悄悄改掉的那几件事：
容器出生条件、七个计数与实时态同源、四路标记由 run 行现算、队列归 done 的判据、
`last_status` 存原值、以及「吞点只有桥里那一处」。

四组（对号验收 1–19）：
- A 投递侧 1–5   → 腿 A1 / A2 / A2b / A3 / A4 / A5
- B 收尾侧 6–12  → 腿 B1 / B2 / B3 / B4 / B5 / B6 / B7
- C 桥 13–23     → 腿 C1 / C2 / C3 / C4 / C5 / C6 / C7 / C7b / C8
- D 契约边界 18–19 → 腿 D1 / D2

**C 组里的 C6 / C7 不走「直调 handler」**（与 B 组的刻意不同，理由写在各自 docstring）：
它们测的就是「写有没有落进库」，直调时「写进 session」与「写进库」在断言里同形。

**手法**（每条都在用到的地方再逐字重述一遍）：

- **投递侧走真 HTTP** `POST /plans/{plan_id}/execute`；四条执行服务按 `test_d225_plan_execute._stub_runs`
  同款换成 REGISTRY 上的 `spec.handler` 桩（真投要 worker / 浏览器 / 真机）。桩返回的 run_id 是
  **不存在的 id**：收尾按 report_id 查 run 行 ⇒ 「一条都没在跑」，那正是全跳场景要的落点，
  也是本文件里「队列最终全 done / 四路标记全 False」两处断言的依据（不是笔误）。
- **收尾侧直接 await `_finalize_report` / `plan_run_terminal`，不绕 HTTP**（手法照
  `test_s7_plan_run_notify` 模块 docstring）：绕过去的话「报告没动」的三种成因（本来就不该动 /
  函数压根没跑到 / 函数抛穿被投影层吞掉）在断言里长得一模一样，直调让抛穿变成响亮的红。
- **run 行 / 队列行 / 关联行直插 ORM**：它们都不是被验代码的写入方（被验的是收尾的判定），
  直插才造得出「投 3 条只有 2 条落终态」这类等不到 worker 时序的状态。每用例 conftest 已
  TRUNCATE 全表，直插不欠清理。
- **库里读回一律走 `_db_one`/`_db_all`（另开连接）**：理由逐字照抄 `test_d183_plan_reports._db_scalar`
  —— HTTP 侧 GET 在共用连接上留悬挂只读事务，测试再在同一条连接上读写会互相抹掉；
  「已经 commit」与「还停在事务里」也就分不开了。

变异自检（各红各腿，实测记录写在交付报告）：
M1 `if links:` 改成恒真（零关联也建容器）⇒ A2；M2 队列只给四域建行 ⇒ A3；
M3 摘掉段 1 的 commit ⇒ A1；M4 四个标记只清不置 ⇒ B4；M5 队列归 done 的判据摘掉 ⇒ B5；
M6 `last_status` 改存 _link_result 的结论 ⇒ B6；M7 摘掉桥里的 try/except ⇒ C4；
M8 未注册改成抛错 ⇒ C5；M9 摘掉桥里那句 `await db.commit()` ⇒ C4 与 C6 与 C7；
M10 摘掉 `async with db.begin_nested()`（裸跑 handler）⇒ C7b；
M11 出错时改成 `await db.rollback()` ⇒ C7b；
M12 摘掉「savepoint 之外炸完」那句救场 `db.rollback()` ⇒ C8；
M13 把救场改成无条件做（不看 `disposed`）⇒ C7b（里面炸时捎带回滚调用方的写）。
"""
from __future__ import annotations

import ast
import json
import logging
import pathlib
from types import SimpleNamespace

from sqlalchemy import select

_BASE = "/api/v1"
_ROOT = pathlib.Path(__file__).resolve().parents[2]
APP = _ROOT / "backend" / "app"


def _src(rel: str) -> str:
    return (APP / rel).read_text(encoding="utf-8-sig")


# ───────────────────────── 库里读回（另开连接）─────────────────────────

async def _db_all(sql: str, **params) -> list[tuple]:
    """从**另一条连接**读已提交状态（尺子同 `test_d183_plan_reports._db_all`）。

    共用 conftest 那条连接时，HTTP 侧留下的悬挂只读事务会把这里的读卷进同一份快照，
    「已 commit 的写」与「还停在事务里的写」就分不开了。
    """
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import create_async_engine
    from sqlalchemy.pool import NullPool

    from app.core.config import get_settings

    eng = create_async_engine(get_settings().db_url, poolclass=NullPool)
    try:
        async with eng.connect() as c:
            return list((await c.execute(text(sql), params)).all())
    finally:
        await eng.dispose()


async def _db_one(sql: str, **params) -> tuple:
    rows = await _db_all(sql, **params)
    assert len(rows) == 1, f"这条 SQL 应恰好一行（实测 {len(rows)}）：{sql} {params}"
    return rows[0]


async def _db_count(sql: str, **params) -> int:
    # 括号是必须的：`await f()[0]` 会被读成 `await (f()[0])` ⇒ 下标作用在协程上
    return int((await _db_one("SELECT COUNT(*) FROM " + sql, **params))[0])


def _in(name: str, values: tuple[str, ...]) -> tuple[str, dict]:
    """把常量元组铺成 `(:n0, :n1, …)` + 绑参 —— 不手抄词表字面量（判据：常量在 services.py）。"""
    keys = [f"{name}{i}" for i in range(len(values))]
    return "(" + ", ".join(":" + k for k in keys) + ")", dict(zip(keys, values, strict=True))


# 报告头一次取全的可断言列。列清单在本文件里**只写一次**：A1 拿它比出生值、B1 拿它比
# 「两次收尾逐字相同」，两次比的是同一份列序 ⇒ 「幂等」不会只比到清单的前几格。
# 不含 created_at/updated_at：`onupdate` 每轮收尾都把 updated_at 顶成新时刻（models.PlanReport
# 的列旁注释预告的正是这件事），把它算进「逐字相同」测的就不是幂等而是时钟。
_REPORT_COLS = ("plan_id", "project_id", "name", "status", "total", "passed", "failed",
                "fake_error", "cancelled", "executed", "executing", "summary", "run_info",
                "components", "is_api_executing", "is_scene_executing", "is_ui_executing",
                "is_adb_executing", "created_by")


async def _report_row(rid: str) -> dict:
    # strict=True：SELECT 的列由 _REPORT_COLS 拼出来，对不齐就是本文件的错，要当场炸
    row = await _db_one("SELECT " + ", ".join(_REPORT_COLS) + " FROM plan_report WHERE id = :r",
                        r=rid)
    out = dict(zip(_REPORT_COLS, row, strict=True))
    # 原生 SQL 走的是裸驱动，JSON 列回来的是**字符串**（ORM 才做反序列化）⇒ 自己 parse，
    # 否则 `isinstance(info, dict)` 恒假，A1 测的就成了驱动的脾气。
    for col in ("run_info", "components"):
        if isinstance(out[col], str):
            out[col] = json.loads(out[col])
    return out


async def _item_rows(rid: str) -> list[tuple]:
    # dispatch_run_id 在列尾（0108 / S-2）：腿 B1 拿本函数的返回值比「两次收尾逐字相同」，
    # 所以这一格进列清单之后，幂等那条判据就同时覆盖了新指针 —— 不加它的话
    # 「第二次收尾把指针刷成别的值/刷成 NULL」这种错法在本文件里是绿的。
    # 追加在尾部而不是插入中间：本文件多处按 q[k] 定值取列，改序会把那些断言改成读错列。
    return await _db_all(
        "SELECT link_id, subject_type, subject_id, subject_name, env_id, executed, executing, "
        "result, dispatch_run_id FROM plan_report_item WHERE report_id = :r ORDER BY link_id", r=rid)


async def _queue_rows(rid: str) -> list[tuple]:
    # 同上：link_id / run_id 追加在尾部，让 B1 的幂等比对覆盖 0108 那两列。
    return await _db_all(
        "SELECT plan_id, resource_id, run_mode, num, execute_user, status, link_id, run_id "
        "FROM plan_execution_queue WHERE report_id = :r ORDER BY num", r=rid)


async def _link_row(link_id: str) -> tuple:
    return await _db_one("SELECT last_report_id, last_status FROM plan_case_link WHERE id = :i",
                         i=link_id)


async def _plan_row(plan_id: str) -> tuple:
    return await _db_one("SELECT current_report_id, execution_times FROM plan_record "
                         "WHERE id = :p", p=plan_id)


# ───────────────────────── 种子 ─────────────────────────

async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _plan_create(client, h, pid: str, name: str) -> str:
    r = await client.post(_BASE + "/plans", json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _link_http(client, h, pid: str, plan_id: str, subject_type: str, subject_id: str) -> str:
    r = await client.post(_BASE + f"/plans/{plan_id}/case-links", json={
        "project_id": pid, "subject_type": subject_type, "subject_id": subject_id}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _seed_subjects(session, pid: str, user_id: str, tag: str) -> None:
    """四类可运行对象各种一条：对象本体不是被验方，只是让真 HTTP 建关联时 `_subject` 查得到。"""
    from app.modules.adb_test.models import AdbCase
    from app.modules.api_test.models import ApiCase
    from app.modules.scenario.models import Scenario
    from app.modules.ui_test.models import UiCase

    session.add_all([
        Scenario(id=f"sc-{tag}", project_id=pid, name="登录场景", status="normal",
                 step_graph={"nodes": [], "edges": []}, fail_fast=1, version=1,
                 project_public=True, owner_id=user_id),
        UiCase(id=f"ui-{tag}", project_id=pid, name="登录界面", status="normal",
               steps=[], enabled=1, project_public=True, owner_id=user_id),
        AdbCase(id=f"ad-{tag}", project_id=pid, name="登录真机", status="normal",
                steps=[], enabled=1, project_public=True, owner_id=user_id),
        ApiCase(id=f"ap-{tag}", project_id=pid, definition_id="def-x", name="登录接口",
                priority="P2", project_public=True, status="normal", owner_id=user_id),
    ])
    await session.commit()


async def _seed_link(session, pid: str, plan_id: str, *, link_id: str, subject_type: str,
                     subject_id: str, last_report_id: str | None = None,
                     last_status: str | None = None) -> None:
    """关联行直插（HTTP 建关联会去对应域查 subject；直插的关联行不是 T3 的写入方，无副作用）。"""
    from app.modules.testplan.models import PlanCaseLink

    session.add(PlanCaseLink(id=link_id, project_id=pid, plan_id=plan_id,
                             subject_type=subject_type, subject_id=subject_id,
                             subject_name="名" + link_id,
                             last_report_id=last_report_id, last_status=last_status))
    await session.commit()


async def _seed_run(session, pid: str, *, run_id: str, report_id: str | None,
                    plan_id: str | None, subject_type: str = "api_case",
                    subject_id: str = "ap-x", status: str = "passed") -> None:
    from app.modules.execution.models import RunRecord

    session.add(RunRecord(id=run_id, project_id=pid, subject_type=subject_type,
                          subject_id=subject_id, subject_name="run" + run_id,
                          trigger="manual", status=status, plan_id=plan_id, report_id=report_id))
    await session.commit()


async def _seed_container(session, *, pid: str, plan_id: str, report_id: str) -> None:
    """报告头直插（B 组要可控 id；plan_execute 写的是 uuid4）。

    七个计数全填 7 是**假数**：收尾后读到别的值才证明「现算覆盖」发生了，读到 7 就是没覆盖。
    `run_info` 非空 = 这一行是执行容器而非事后快照 —— 那是 `models.PlanReport` 类 docstring
    给的唯一区分口径，所以 B 组每条都带它。
    """
    from app.modules.testplan.models import PlanReport

    session.add(PlanReport(id=report_id, project_id=pid, plan_id=plan_id,
                           name="容器" + report_id, status="not_started", total=7, passed=7,
                           failed=7, fake_error=7, cancelled=7, executed=7, executing=7,
                           created_by="seeder", run_info={"mode": "serial"}))
    await session.commit()


def _stub_runs(monkeypatch) -> list[str]:
    """四条执行服务换成桩（`test_d225_plan_execute._stub_runs` 同款），并回报调了哪几家。

    桩返回 `run-{kind}`：`plan_execute` 只读 `out.run_id`。这些 id 在 run_record 里**不存在**
    ⇒ 收尾按 report_id 查不到任何 run ⇒ 「一条都没在跑」。
    """
    from app.core.registry import REGISTRY

    calls: list[str] = []

    def stub(kind: str):
        async def handler(payload, ctx):
            calls.append(kind)
            return SimpleNamespace(run_id=f"run-{kind}")
        return handler

    for kind, svc in (("scenario", "scenario_run"), ("ui_case", "ui_case_run"),
                      ("adb_case", "adb_case_run"), ("api_case", "api_case_run")):
        spec = REGISTRY.get(svc)
        assert spec is not None, f"{svc} 未注册（_SERVICE_MODULES 漏登记）"
        monkeypatch.setattr(spec, "handler", stub(kind))
    return calls


async def _scene(client, make_user, session, tag: str) -> dict:
    """项目 + 系统管理员 + 空计划 + 四条可运行主体（id 稳定：`ap-{tag}` 等）。

    `links` 由调用方自己挂 —— 「挂几条、挂哪几类」正是每条腿要控制的那个变量。
    """
    boss, hb = await make_user(f"r1t3{tag}", admin=True)
    pid = await _proj(client, hb, "R1T3" + tag)
    await _seed_subjects(session, pid, boss.id, tag)
    plan_id = await _plan_create(client, hb, pid, "容器计划" + tag)
    return {"boss": boss, "h": hb, "pid": pid, "plan_id": plan_id, "subj": f"ap-{tag}"}


async def _execute(client, h, pid: str, plan_id: str) -> dict:
    r = await client.post(_BASE + f"/plans/{plan_id}/execute",
                          json={"project_id": pid, "plan_id": plan_id}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


def _ctx(session):
    from app.core.service import ServiceCtx

    return ServiceCtx(entry="schedule", user_id="", db=session)


class _Payload:
    """给接收端直传的入参对象（内部真造 `PlanRunTerminalIn`，字段名漂了就红）。"""

    def __init__(self, run_id: str) -> None:
        from app.modules.testplan.schemas import PlanRunTerminalIn

        self._m = PlanRunTerminalIn(run_id=run_id)

    def __getattr__(self, k):
        return getattr(self._m, k)


# ══════════════════════ A 组：投递侧（真 HTTP + 桩 handler）══════════════════════════


async def test_a1_container_is_born_before_dispatch(client, session, make_user,
                                                    monkeypatch) -> None:
    """验收 1：有可运行关联 ⇒ 建出一份容器，report_id 在响应体里，run_info 非空、六段全开。

    除「这一行存在」之外本腿还钉只有 commit 时序才证伪得了的事（变异 M3：摘掉段 1 那次
    `await ctx.db.commit()` ⇒ 下面 seen_in_handler 变成 ["missing"]，红）：桩 handler 跑在派发
    循环里 = 段 1 之后、终态之前，它从**另一条连接**读这份报告；读得到才说明下游真能看见它，
    读不到就是 run 行的 report_id 指向一个尚不存在的 id（裁决 3.1 要防的那件事）。
    """
    from app.core.registry import REGISTRY
    from app.modules.testplan.services import (
        INFLIGHT_STATUSES,
        PLAN_REPORT_COMPONENTS,
        _aggregate_links,
        _plan_display,
        _report_components,
        _run_info_snapshot,
    )

    sc = await _scene(client, make_user, session, "a1")
    link_id = await _link_http(client, sc["h"], sc["pid"], sc["plan_id"], "api_case", sc["subj"])
    # 投递前已有的历史结论：一条 passed run（不是本刀写的，直插）。它让「出生值 = 投递前的真实
    # 聚合」这句变得可测 —— 全零的计划上「填聚合」与「填 0」长得一模一样。
    await _seed_run(session, sc["pid"], run_id="a1-past", report_id=None, plan_id=sc["plan_id"],
                    subject_id=sc["subj"], status="passed")

    seen_in_handler: list[str] = []

    async def spy(payload, ctx):
        rows = await _db_all("SELECT id FROM plan_report WHERE id = :r", r=ctx.report_id or "")
        seen_in_handler.append("seen" if rows else "missing")
        return SimpleNamespace(run_id="a1-run")

    monkeypatch.setattr(REGISTRY.get("api_case_run"), "handler", spy)

    body = await _execute(client, sc["h"], sc["pid"], sc["plan_id"])
    rid = body["report_id"]
    assert rid, f"有可运行关联却 report_id={rid!r}（用户点完拿不到可跳转的容器）：{body}"
    assert (body["submitted"], body["skipped"]) == (1, 0), str(body)
    assert body["items"][0]["link_id"] == link_id and body["items"][0]["run_id"] == "a1-run"
    assert seen_in_handler == ["seen"], (
        f"派发时容器在库里读不到（{seen_in_handler}）⇒ 段 1 没先 commit")

    row = await _report_row(rid)
    assert (row["plan_id"], row["project_id"], row["created_by"]) == (
        sc["plan_id"], sc["pid"], sc["boss"].id)
    # 容器行 name 与计划同名、不带「 报告」后缀：那是事后快照的命名，两类行同列必须分得开
    assert row["name"] == "容器计划a1", f"容器行抄了快照命名：{row['name']!r}"
    assert row["summary"] is None, "收尾不碰 summary（可编辑元数据），出生时也没有源可抄"

    # run_info：裁决 6 点名的七格，取值按 _run_info_snapshot 那一份（不手抄七组字面量）
    info = row["run_info"]
    assert isinstance(info, dict) and info == _run_info_snapshot(), \
        f"run_info 与 _run_info_snapshot() 不等：{info!r}"
    assert info["mode"] == "serial", (
        "run_info 恒空 = 两类报告行分不开（models.PlanReport 靠 run_info IS NOT NULL 区分）")

    # components：六段全开，键集读 PLAN_REPORT_COMPONENTS（同一份常量，不抄六个字面量）
    comp = row["components"]
    assert isinstance(comp, dict) and set(comp) == set(PLAN_REPORT_COMPONENTS), \
        f"区块树键集不是那六段：{comp!r}"
    assert len(PLAN_REPORT_COMPONENTS) == 6, f"六段被改动（{PLAN_REPORT_COMPONENTS}）⇒ 先回裁决 6"
    assert comp == _report_components(), f"六段应当全开：{comp!r}"

    # 七个计数 = 投递前那份折叠（与 plan_status / plan_report_create 逐字同源；判据 7 出生侧）
    agg = await _aggregate_links(session, sc["pid"], sc["plan_id"])
    await session.rollback()  # 只读聚合不留悬挂事务（理由见 _db_one 的出处）
    assert row["total"] == len(agg) == 1, f"total 不是关联条数：{row['total']} / 聚合 {len(agg)}"
    assert (row["executed"], row["passed"]) == (1, 1), f"出生值不是投递前聚合：{row}"
    assert (row["failed"], row["fake_error"], row["cancelled"], row["executing"]) == (0, 0, 0, 0)
    assert row["status"] == _plan_display(False, row["total"], row["executed"], row["passed"]), \
        f"status 不是 _plan_display 产出的：{row['status']!r}"

    # 四路标记：投递循环把 api 那一路点成过 True，末尾的收尾必须现算覆盖回 False。
    # 前提自证（否则「全 False」只是没跑起来）：容器下确实一条在飞的 run 都没有。
    inflight, params = _in("st", INFLIGHT_STATUSES)
    left = await _db_count("run_record WHERE report_id = :r AND status IN " + inflight,
                           r=rid, **params)
    assert left == 0, f"前提塌了：容器下还有 {left} 条在飞的 run"
    flags = tuple(bool(row[k]) for k in ("is_api_executing", "is_scene_executing",
                                         "is_ui_executing", "is_adb_executing"))
    assert flags == (False, False, False, False), \
        f"投完就跑的那轮收尾没现算覆盖四路标记（投递时置的 True 漏回来了）：{flags}"
    # 队列行确实存在且已落 done（同一条收尾做的；「标记被覆盖」与「收尾压根没跑」要分得开）
    assert [q[5] for q in await _queue_rows(rid)] == ["done"], "容器下的队列行没被本轮收尾接住"


async def test_a2_zero_link_plan_creates_no_container(client, session, make_user,
                                                      monkeypatch) -> None:
    """验收 2（裁决 12 前半）：零关联 ⇒ 不建容器、report_id is None、plan_record 两格不动。

    这条是「不许给用户一份永远为空的假报告」的唯一守卫。变异 M1：`if links:` 改成恒真
    ⇒ 下面「plan_report 行数 = 0」变成 1，红。
    """
    sc = await _scene(client, make_user, session, "a2")
    before = await _plan_row(sc["plan_id"])
    assert before == (None, 0), f"前置塌了（空计划的 plan_record 两格）：{before}"

    calls = _stub_runs(monkeypatch)
    body = await _execute(client, sc["h"], sc["pid"], sc["plan_id"])
    assert body["report_id"] is None, "零关联也给了 report_id = 一份永远为空的假报告"
    assert (body["submitted"], body["skipped"]) == (0, 0), str(body)
    assert await _db_count("plan_report WHERE plan_id = :p", p=sc["plan_id"]) == 0
    assert await _db_count("plan_execution_queue WHERE plan_id = :p", p=sc["plan_id"]) == 0
    assert await _plan_row(sc["plan_id"]) == before, "零关联那一趟动了 plan_record 两格"
    assert calls == [], "零关联还投了 worker"


async def test_a2b_unrunnable_links_still_get_container(client, session, make_user,
                                                        monkeypatch) -> None:
    """验收 2（裁决 12 后半）：只挂功能用例/压测的计划**照样建容器**，两条队列行都落 done。

    与 A2 成对：「零关联不建」与「有关联但一条都投不出去要建」是同一裁决的两面，少一面都会有
    人把条件写成「投得出去才建」而没人发现。
    """
    sc = await _scene(client, make_user, session, "a2b")
    await _seed_link(session, sc["pid"], sc["plan_id"], link_id="a2b-lfn",
                     subject_type="functional_case", subject_id="fn-a2b")
    await _seed_link(session, sc["pid"], sc["plan_id"], link_id="a2b-lperf",
                     subject_type="perf_case", subject_id="pf-a2b")

    calls = _stub_runs(monkeypatch)
    body = await _execute(client, sc["h"], sc["pid"], sc["plan_id"])
    rid = body["report_id"]
    assert rid, "只挂功能用例/压测的计划被当成零关联，跳过了建容器"
    assert (body["submitted"], body["skipped"]) == (0, 2), str(body)
    assert calls == [], "功能用例/压测被投给了 worker（它们没有对应的投递入口）"
    reasons = {i["subject_type"]: i["reason"] for i in body["items"]}
    assert all(reasons.values()), f"跳过的条目必须逐条给原因，不静默吞：{reasons}"

    row = await _report_row(rid)
    assert row["run_info"] is not None and row["components"] is not None, \
        "容器行没有 run_info/components ⇒ 读侧分不开两类报告行"
    assert row["total"] == 2 and row["executed"] == 0, str(row)
    assert [q[5] for q in await _queue_rows(rid)] == ["done", "done"], \
        "两条跳过的队列行没在本轮收尾里落 done（裁决 3.1：不能留在 running）"


async def test_a3_queue_rows_cover_every_link(client, session, make_user,
                                              monkeypatch) -> None:
    """验收 3：每关联一行（含投不出去的那两条）、num 从 1 连续、resource_id == subject_id、
    run_mode=serial、execute_user == 执行人。

    变异 M2：建队列行时只遍历四域 ⇒ 行数不够 + num 出现空洞，红。
    """
    from app.core.registry import REGISTRY
    from app.modules.testplan.models import PLAN_QUEUE_STATUSES
    from app.modules.testplan.services import _PLAN_RUN_SERVICES

    sc = await _scene(client, make_user, session, "a3")
    runnable = [("api_case", sc["subj"]), ("scenario", "sc-a3"), ("ui_case", "ui-a3"),
                ("adb_case", "ad-a3")]
    for st, sid in runnable:
        await _link_http(client, sc["h"], sc["pid"], sc["plan_id"], st, sid)
    await _seed_link(session, sc["pid"], sc["plan_id"], link_id="a3-lfn",
                     subject_type="functional_case", subject_id="fn-a3")
    await _seed_link(session, sc["pid"], sc["plan_id"], link_id="a3-lperf",
                     subject_type="perf_case", subject_id="pf-a3")

    # 每次派发时从另一条连接数一遍「已翻成 running 的行数」：第 k 次派发时必然恰好 k-1 条
    # （前面每条 dispatch 各翻一行并 commit），于是这串数同时钉住两件事 ——
    # ① 队列行确实被逐条翻成 running（不是恒 queued），② 翻发生在下一次派发之前。
    running_at_call: list[int] = []

    def spy(kind: str):
        async def handler(payload, ctx):
            n = await _db_count("plan_execution_queue WHERE report_id = :r AND status = :s",
                                r=ctx.report_id or "", s="running")
            running_at_call.append(n)
            return SimpleNamespace(run_id=f"run-{kind}")
        return handler

    calls: list[str] = []
    for kind, svc in (("scenario", "scenario_run"), ("ui_case", "ui_case_run"),
                      ("adb_case", "adb_case_run"), ("api_case", "api_case_run")):
        monkeypatch.setattr(REGISTRY.get(svc), "handler", spy(kind))
        calls.append(svc)
    assert sorted(calls) == sorted(_PLAN_RUN_SERVICES.values()), \
        f"打桩没覆盖全部投递入口：{calls} vs {sorted(_PLAN_RUN_SERVICES.values())}"

    rid = (await _execute(client, sc["h"], sc["pid"], sc["plan_id"]))["report_id"]

    links = await _db_all("SELECT id, subject_type, subject_id FROM plan_case_link "
                          "WHERE plan_id = :p ORDER BY id", p=sc["plan_id"])
    assert len(links) == 6, f"前置：关联没铺够（{len(links)}）"
    qrows = await _queue_rows(rid)
    assert len(qrows) == len(links), (
        f"队列 {len(qrows)} 行 / 关联 {len(links)} 行 ⇒ 只给投得出去的建行了，"
        "「投了 6 条只有 4 条有 run」这件事就无处可报")
    assert [q[3] for q in qrows] == list(range(1, len(links) + 1)), \
        f"num 不是从 1 连续：{[q[3] for q in qrows]}"
    # 同一次遍历取号 ⇒ num 序与 _plan_links 的 id 升序同序：第 N 行就是页面上第 N 条关联
    assert [q[1] for q in qrows] == [r[2] for r in links], (
        f"resource_id 不等于关联行的 subject_id（或取号序与 links 序分叉）：{qrows}")
    assert [q[0] for q in qrows] == [sc["plan_id"]] * len(links)
    assert {q[2] for q in qrows} == {"serial"}, \
        "run_mode 只有 serial 一个来源（计划级并行开关不存在）"
    assert {q[4] for q in qrows} == {sc["boss"].id}, "execute_user 应是点执行的人（user_id）"
    assert running_at_call == [0, 1, 2, 3], \
        f"每次派发各翻一行 running（第 k 次时恰好 k-1 条）：{running_at_call}"
    # 请求结束后整批 done：桩投的 run id 不存在 ⇒ 收尾判据「本容器再无 queued/running 的 run」
    # 成立（这是桩的必然结果，不是被验的判据 —— 那条判据由腿 B5 钉）。
    assert {q[5] for q in qrows} == {"done"}
    assert {q[5] for q in qrows} <= set(PLAN_QUEUE_STATUSES), "队列状态词表外"


async def test_a4_plan_record_two_columns_move_once(client, session, make_user,
                                                    monkeypatch) -> None:
    """验收 4：execution_times 恰好 +1、current_report_id 指向这一份新报告。

    投两次而不是只投一次：只投一次时「没自增」与「自增了但指针没换」都可能被 0→1 那一格绿掉。
    """
    sc = await _scene(client, make_user, session, "a4")
    await _link_http(client, sc["h"], sc["pid"], sc["plan_id"], "api_case", sc["subj"])
    _stub_runs(monkeypatch)
    assert await _plan_row(sc["plan_id"]) == (None, 0), "前置：plan_record 两格是初始值"

    one = await _execute(client, sc["h"], sc["pid"], sc["plan_id"])
    assert await _plan_row(sc["plan_id"]) == (one["report_id"], 1), \
        "第一趟应 +1 且把指针指向新容器"

    two = await _execute(client, sc["h"], sc["pid"], sc["plan_id"])
    assert one["report_id"] != two["report_id"], "两趟共用同一份容器 ⇒ 投递不是容器边界"
    got = await _plan_row(sc["plan_id"])
    assert got == (two["report_id"], 2), (
        f"第二趟后 (current_report_id, execution_times)={got}；期望指向第二份 "
        f"{two['report_id']} 且恰好 +1（读改写会让两个并发投递各读到同一旧值、只加一次）")


async def test_a5_all_skipped_leaves_no_running_debt(client, session, make_user,
                                                     monkeypatch) -> None:
    """验收 5：全部跳过 ⇒ 队列不留在 running、最终落 done、四路标记全 False。

    与 B5 的分工：这里钉「全跳那趟的落点」（没有 run 行那一支），B5 钉「还有 run 在跑时不许落
    done」（有 run 行那一支）。两支缺一支，判据就能被写成恒真或恒假。
    """
    from app.modules.testplan.services import TERMINAL_STATUSES

    sc = await _scene(client, make_user, session, "a5")
    await _seed_link(session, sc["pid"], sc["plan_id"], link_id="a5-lfn",
                     subject_type="functional_case", subject_id="fn-a5")
    _stub_runs(monkeypatch)
    rid = (await _execute(client, sc["h"], sc["pid"], sc["plan_id"]))["report_id"]

    still = await _db_all("SELECT id, status FROM plan_execution_queue WHERE report_id = :r "
                          "AND status <> 'done'", r=rid)
    assert still == [], f"跳过的条目留在 queued/running：{still}"
    flags = await _db_one("SELECT is_api_executing, is_scene_executing, is_ui_executing, "
                          "is_adb_executing FROM plan_report WHERE id = :r", r=rid)
    assert set(flags) == {0}, f"四路标记没全清：{flags}"
    # 正对照（不是「什么都没发生」）：本轮确实建了容器 + 一行队列 + 一条没落终态的关联
    assert await _db_count("plan_execution_queue WHERE report_id = :r AND status = 'done'",
                           r=rid) == 1, "全跳那趟的队列行没被本轮收尾接住"
    assert await _db_count("plan_report_item WHERE report_id = :r", r=rid) == 1, \
        "收尾也没写明细 ⇒ 上面两句可能只是收尾压根没跑"
    assert await _link_row("a5-lfn") == (None, None), \
        "没有 run 的关联被写了 last_*（功能用例不写 run_record）"
    assert "passed" in TERMINAL_STATUSES  # 引用常量在场；词表漂移由 services 的 import 期断言拦


# ══════════════════════ B 组：收尾侧（直调 _finalize_report）══════════════════════════


async def test_b1_finalize_is_idempotent(client, session, make_user) -> None:
    """验收 6：连调两次，七个计数 / 明细 / 四路标记 / 队列状态逐字相同。

    三个触发点（最后一条 run 的通知、plan_execute 的同步腿、将来的 T8 收敛）都会落到同一份
    报告上，不幂等就是「谁最后跑谁说了算」。实现层面的对照：六件事全是「重算后覆盖」，
    没有一处 `+=`、也没有「只写一次」。
    """
    from app.modules.testplan.models import PlanExecutionQueue
    from app.modules.testplan.services import _finalize_report

    sc = await _scene(client, make_user, session, "b1")
    rid = "b1-report"
    await _seed_container(session, pid=sc["pid"], plan_id=sc["plan_id"], report_id=rid)
    await _seed_link(session, sc["pid"], sc["plan_id"], link_id="b1-l1",
                     subject_type="api_case", subject_id="ap-x")
    await _seed_run(session, sc["pid"], run_id="b1-r1", report_id=rid, plan_id=sc["plan_id"],
                    subject_id="ap-x", status="failed")
    # 一行停在 running 的队列行 = 被 ⑤「整批归 done」抓住的那一类残留
    session.add(PlanExecutionQueue(id="b1-q1", plan_id=sc["plan_id"], report_id=rid,
                                   resource_id="ap-x", run_mode="serial", num=1,
                                   status="running"))
    await session.commit()

    await _finalize_report(session, sc["pid"], sc["plan_id"], rid)
    await session.commit()
    first = (await _report_row(rid), await _item_rows(rid), await _queue_rows(rid))
    # 前提自证：种子那份「全 7」的假数确实被覆盖掉了 —— 否则「两次相同」可以两次都相同地错。
    assert first[0]["total"] == 1 and first[0]["failed"] == 1 and first[2][0][5] == "done", \
        f"第一次收尾没覆盖种子假数：{first[0]} / {first[2]}"

    await _finalize_report(session, sc["pid"], sc["plan_id"], rid)
    await session.commit()
    second = (await _report_row(rid), await _item_rows(rid), await _queue_rows(rid))
    assert first == second, (
        "两次收尾结果不同（不幂等）：\n  第一次="
        + json.dumps(first, ensure_ascii=False, default=str)
        + "\n  第二次=" + json.dumps(second, ensure_ascii=False, default=str))
    # 明细不翻倍 = upsert 而不是 insert（uq(report_id, link_id) 也会炸，但那是另一种红）
    assert len(second[1]) == 1, f"明细重复了：{second[1]}"


async def test_b2_seven_counts_share_plan_status_source(client, session, make_user) -> None:
    """验收 7：七个计数与 plan_status 同源 —— 由同一份 _aggregate_links 现场折叠出来再逐格比。

    这里不写「报告说 executed=2」那种硬编码结论：口径哪天分叉（收尾另起一份聚合）这条当场红，
    而硬编码那条会跟着一起被改成新的错值。
    """
    from app.modules.testplan.services import _aggregate_links, _finalize_report

    sc = await _scene(client, make_user, session, "b2")
    rid = "b2-report"
    await _seed_container(session, pid=sc["pid"], plan_id=sc["plan_id"], report_id=rid)
    for n in (1, 2, 3):
        await _seed_link(session, sc["pid"], sc["plan_id"], link_id=f"b2-l{n}",
                         subject_type="api_case", subject_id=f"ap-x-{n}")
    await _seed_run(session, sc["pid"], run_id="b2-r1", report_id=rid, plan_id=sc["plan_id"],
                    subject_id="ap-x-1", status="passed")
    await _seed_run(session, sc["pid"], run_id="b2-r2", report_id=rid, plan_id=sc["plan_id"],
                    subject_id="ap-x-2", status="failed")
    # 第三条关联没有任何 run；ap-x-3 名字相近但没有 run ⇒ executed 不许把它算进去

    await _finalize_report(session, sc["pid"], sc["plan_id"], rid)
    await session.commit()

    agg = await _aggregate_links(session, sc["pid"], sc["plan_id"])
    await session.rollback()
    want = dict.fromkeys(("total", "passed", "failed", "fake_error", "cancelled",
                          "executed", "executing"), 0)
    want["total"] = len(agg)
    for _lk, (ex, ing, result, cancel) in agg:
        if result in want:
            want[result] += 1
        want["executed"] += int(ex)
        want["cancelled"] += int(cancel)
        want["executing"] += int(ing)
    assert (want["total"], want["executed"], want["passed"], want["failed"]) == (3, 2, 1, 1), \
        f"种子没铺够，本例白测：{want}"

    row = await _report_row(rid)
    for key, val in want.items():
        assert row[key] == val, f"报告的 {key}={row[key]} 与 _aggregate_links 折叠出的 {val} 不等"


async def test_b3_status_is_only_what_plan_display_says(client, session, make_user) -> None:
    """验收 8：报告 status **只能**由 _plan_display 产出（调那个函数比，不抄字符串常量）。

    三个分布各跑一次收尾：全过 → completed、有失败 → in_progress、没落终态 → not_started。
    写死 `"completed"` 的变异会在这里红 —— 它同时得猜对三格入参才绿得了。
    """
    from app.modules.testplan.services import _finalize_report, _plan_display

    # (tag, 那条 run 的状态)：passed ⇒ 1/1 全过；failed ⇒ 跑了没过；running ⇒ executed=0
    seen: list[str] = []
    for tag, run_status in (("b3a", "passed"), ("b3b", "failed"), ("b3c", "running")):
        sc = await _scene(client, make_user, session, tag)
        rid = tag + "-report"
        await _seed_container(session, pid=sc["pid"], plan_id=sc["plan_id"], report_id=rid)
        await _seed_link(session, sc["pid"], sc["plan_id"], link_id=tag + "-l1",
                         subject_type="api_case", subject_id="ap-x")
        await _seed_run(session, sc["pid"], run_id=tag + "-r1", report_id=rid,
                        plan_id=sc["plan_id"], subject_id="ap-x", status=run_status)
        await _finalize_report(session, sc["pid"], sc["plan_id"], rid)
        await session.commit()

        row = await _report_row(rid)
        assert row["total"] == 1, f"[{tag}] 前置塌了：聚合不到关联（{row['total']}）"
        want = _plan_display(False, row["total"], row["executed"], row["passed"])
        assert row["status"] == want, (
            f"[{tag}] status={row['status']!r} 不是 _plan_display(archived=False, "
            f"total={row['total']}, executed={row['executed']}, passed={row['passed']})={want!r}")
        seen.append(row["status"])
        await session.rollback()

    # 三个分布必须给出三个不同的词，否则上面三条比的是「恒相等」而不是三个结论
    assert seen == ["completed", "in_progress", "not_started"], f"三态没跑出来：{seen}"


async def test_b4_executing_flags_are_computed_from_run_rows(client, session, make_user) -> None:
    """验收 9：四路 is_*_executing 由 run_record **现算**，并带正对照。

    变异 M4：把 ④ 那段换成「只清不置」（`col: inflight[st] > 0` → `col: False`）⇒ 「只有
    api 那一路为真」那一步读回全 0，红。反方向的对照同样必要：不塞 run 行时必须全 False ——
    否则「查不到这一路」与「这一路真的是 False」在断言里长得一模一样。
    """
    from app.modules.execution.models import RunRecord
    from app.modules.testplan.services import _PLAN_EXECUTING_FLAGS, _finalize_report

    sc = await _scene(client, make_user, session, "b4")
    rid = "b4-report"
    await _seed_container(session, pid=sc["pid"], plan_id=sc["plan_id"], report_id=rid)
    flags_sql = ("SELECT is_api_executing, is_scene_executing, is_ui_executing, "
                 "is_adb_executing FROM plan_report WHERE id = :r")

    async def flags() -> tuple:
        return tuple(bool(x) for x in await _db_one(flags_sql, r=rid))

    # 对照（一条 run 都没有）：四路全 False
    await _finalize_report(session, sc["pid"], sc["plan_id"], rid)
    await session.commit()
    assert await flags() == (False, False, False, False), "对照组（没有 run）不该点亮任何一路"

    # 正例：塞一条 running 的 api_case run ⇒ 只有 api 那一路为真
    await _seed_run(session, sc["pid"], run_id="b4-run", report_id=rid, plan_id=sc["plan_id"],
                    subject_id="ap-x", status="running")
    await _finalize_report(session, sc["pid"], sc["plan_id"], rid)
    await session.commit()
    assert await flags() == (True, False, False, False), \
        "queued/running 的 run 没点亮对应那一路（报告页因此说不出「还在跑」）"

    # 落终态 ⇒ 自己清回去（不靠投递侧「记得清」）
    rec = (await session.execute(select(RunRecord).where(RunRecord.id == "b4-run"))).scalar_one()
    rec.status = "passed"
    await session.commit()
    await _finalize_report(session, sc["pid"], sc["plan_id"], rid)
    await session.commit()
    assert await flags() == (False, False, False, False), "run 已终态但标记还挂着"

    # 四路各自对齐 run_record.subject_type。**每条 run 用独立的一份容器**：这一路要钉的是
    # 「subject_type → 哪一列」的映射，而同一条 run 永远只落一路，把四路累在同一行上
    # 读到的是上一轮的残留，(1,1,0,0) 那种串位会被读成「都对」。
    assert list(_PLAN_EXECUTING_FLAGS) == ["api_case", "scenario", "ui_case", "adb_case"], \
        f"四路词表变了：{list(_PLAN_EXECUTING_FLAGS)}"
    col_idx = {"api_case": 0, "scenario": 1, "ui_case": 2, "adb_case": 3}
    for st, idx in col_idx.items():
        one_rid = f"b4-{st}-report"
        await _seed_container(session, pid=sc["pid"], plan_id=sc["plan_id"], report_id=one_rid)
        await _seed_run(session, sc["pid"], run_id=f"b4-{st}", report_id=one_rid,
                        plan_id=sc["plan_id"], subject_type=st, subject_id="sub-" + st,
                        status="queued")
        await _finalize_report(session, sc["pid"], sc["plan_id"], one_rid)
        await session.commit()
        row = await _db_one("SELECT is_api_executing, is_scene_executing, is_ui_executing, "
                            "is_adb_executing FROM plan_report WHERE id = :r", r=one_rid)
        got = tuple(bool(x) for x in row)
        assert got[idx], f"{st} 没点亮第 {idx} 路：{got}"
        assert sum(got) == 1, f"{st} 同时点亮了别的路：{got}"


async def test_b5_queue_done_requires_no_inflight_run(client, session, make_user) -> None:
    """验收 10：队列整批归 done 的判据是「本份报告下再无 queued/running 的 run」。

    投 3 条、只让 2 条落终态 ⇒ **不许**整批标 done（第三条还在跑）。变异 M5：摘掉
    `if still_running == 0:`（无条件整批 done）⇒ 这里读到 done，红。
    """
    from app.modules.execution.models import RunRecord
    from app.modules.testplan.models import PlanExecutionQueue
    from app.modules.testplan.services import _finalize_report

    sc = await _scene(client, make_user, session, "b5")
    rid = "b5-report"
    await _seed_container(session, pid=sc["pid"], plan_id=sc["plan_id"], report_id=rid)
    # 三行队列 = plan_execute 段 1 的产物形状（num 从 1 连续，与三条投递一一对应）
    session.add_all([
        PlanExecutionQueue(id="b5-q1", plan_id=sc["plan_id"], report_id=rid,
                           resource_id="ap-x-1", run_mode="serial", num=1, status="running"),
        PlanExecutionQueue(id="b5-q2", plan_id=sc["plan_id"], report_id=rid,
                           resource_id="ap-x-2", run_mode="serial", num=2, status="running"),
        PlanExecutionQueue(id="b5-q3", plan_id=sc["plan_id"], report_id=rid,
                           resource_id="ap-x-3", run_mode="serial", num=3, status="queued"),
    ])
    await session.commit()
    for n, (sid, st) in enumerate((("ap-x-1", "passed"), ("ap-x-2", "failed"),
                                   ("ap-x-3", "running")), start=1):
        await _seed_run(session, sc["pid"], run_id=f"b5-r{n}", report_id=rid,
                        plan_id=sc["plan_id"], subject_id=sid, status=st)

    async def states() -> dict:
        rows = await _db_all("SELECT id, status FROM plan_execution_queue "
                             "WHERE report_id = :r ORDER BY num", r=rid)
        return {r[0]: r[1] for r in rows}

    await _finalize_report(session, sc["pid"], sc["plan_id"], rid)
    await session.commit()
    qstate = await states()
    assert set(qstate.values()) != {"done"}, f"第三条 run 还在跑，队列就整批落 done 了：{qstate}"
    assert qstate["b5-q3"] == "queued", \
        f"没跑完时不许碰任何一行（第三条还没开始）：{qstate}"

    # 正对照：最后一条落终态后再收尾 ⇒ 整批 done（上一句的「不落」因此不是谓词写死的）
    rec = (await session.execute(select(RunRecord).where(RunRecord.id == "b5-r3"))).scalar_one()
    rec.status = "error"
    await session.commit()
    await _finalize_report(session, sc["pid"], sc["plan_id"], rid)
    await session.commit()
    qstate = await states()
    assert set(qstate.values()) == {"done"}, f"批次收口后队列仍没落 done：{qstate}"


async def test_b6_last_status_keeps_raw_run_status(client, session, make_user) -> None:
    """验收 11：last_status 存 **run 原值**（error 不许折成 failed），多条终态取最坏。

    变异 M6：把回写值换成 _link_result 的结论 ⇒ error 变 failed（「环境/进程坏了」被说成
    「用例真挂了」，这两件事在计划列表上是两句不同的话），红。
    """
    from app.modules.testplan.services import LAST_STATUS_PRIORITY, _finalize_report

    sc = await _scene(client, make_user, session, "b6")
    rid = "b6-report"
    await _seed_container(session, pid=sc["pid"], plan_id=sc["plan_id"], report_id=rid)
    await _seed_link(session, sc["pid"], sc["plan_id"], link_id="b6-l1",
                     subject_type="api_case", subject_id="ap-x")
    # 另一条关联在这份报告里没有 run，且带着更早一次投递的 last_*
    await _seed_link(session, sc["pid"], sc["plan_id"], link_id="b6-l2",
                     subject_type="api_case", subject_id="ap-x-2",
                     last_report_id="earlier", last_status="passed")

    await _seed_run(session, sc["pid"], run_id="b6-r1", report_id=rid, plan_id=sc["plan_id"],
                    subject_id="ap-x", status="error")
    await _finalize_report(session, sc["pid"], sc["plan_id"], rid)
    await session.commit()
    assert await _link_row("b6-l1") == (rid, "error"), "error 被折成了 failed（原值没存下来）"
    assert await _link_row("b6-l2") == ("earlier", "passed"), \
        "没有 run 的关联被刷成 None = 抹掉了更早那次投递的事实"

    # 同一对象在同一份报告里有多条终态 run ⇒ 按 LAST_STATUS_PRIORITY 取最坏
    await _seed_run(session, sc["pid"], run_id="b6-r2", report_id=rid, plan_id=sc["plan_id"],
                    subject_id="ap-x", status="passed")
    await _seed_run(session, sc["pid"], run_id="b6-r3", report_id=rid, plan_id=sc["plan_id"],
                    subject_id="ap-x", status="failed")
    await _finalize_report(session, sc["pid"], sc["plan_id"], rid)
    await session.commit()
    assert await _link_row("b6-l1") == (rid, "error"), \
        "多条终态没按 LAST_STATUS_PRIORITY 取最坏（宁可显坏）"
    assert (LAST_STATUS_PRIORITY["error"] < LAST_STATUS_PRIORITY["failed"]
            < LAST_STATUS_PRIORITY["fake_error"] < LAST_STATUS_PRIORITY["passed"]), \
        f"优先级表方向反了：{LAST_STATUS_PRIORITY}"


async def test_b7_finalize_is_silent_on_missing_or_mismatched_report(client, session,
                                                                      make_user) -> None:
    """验收 12：报告行不存在 / plan_id 不符 / project_id 不符 ⇒ 静默返回，不抛。

    三种不符都是终态通知的正常分支（删报告与跑完最后一条 run 之间没有先后保证）。
    「没刷」配了正对照：同一份报告换成正确归属再收尾就必须刷，否则三句「没刷」都只是
    「函数压根没跑」的假证据。
    """
    from app.modules.testplan.services import _finalize_report

    sc = await _scene(client, make_user, session, "b7")
    rid = "b7-report"
    await _seed_link(session, sc["pid"], sc["plan_id"], link_id="b7-l1",
                     subject_type="api_case", subject_id="ap-x")

    # ① 报告行不存在 —— 「不抛」本身就是断言（抛了这条就红）
    await _finalize_report(session, sc["pid"], sc["plan_id"], "查无此报告")
    await session.commit()

    await _seed_container(session, pid=sc["pid"], plan_id=sc["plan_id"], report_id=rid)
    await _seed_run(session, sc["pid"], run_id="b7-r1", report_id=rid, plan_id=sc["plan_id"],
                    subject_id="ap-x", status="passed")

    # ② plan_id 不符（拿隔壁计划的 id 来收尾这一份）
    other_plan = await _plan_create(client, sc["h"], sc["pid"], "R1T3b7隔壁计划")
    await _finalize_report(session, sc["pid"], other_plan, rid)
    await session.commit()
    assert (await _report_row(rid))["executed"] == 7, "plan_id 不符却刷了这份报告"

    # ③ project_id 不符（脏数据：拿别的项目的归属来收尾）
    other_pid = await _proj(client, sc["h"], "R1T3b7别的项目")
    await _finalize_report(session, other_pid, sc["plan_id"], rid)
    await session.commit()
    assert (await _report_row(rid))["executed"] == 7, \
        "project_id 不符却刷了这份报告 = 拿错项目的聚合覆盖了计数"
    assert await _db_count("plan_report_item WHERE report_id = :r", r=rid) == 0, \
        "不符那两趟还写了明细（静默返回 = 六件事一件都不做）"

    # 正对照：同一份报告、正确归属 ⇒ 刷成新数
    await _finalize_report(session, sc["pid"], sc["plan_id"], rid)
    await session.commit()
    assert (await _report_row(rid))["executed"] == 1, "正确归属也没刷 ⇒ 上面三条红不了"
    assert await _db_count("plan_report_item WHERE report_id = :r", r=rid) == 1


# ══════════════════════ C 组：接收端与桥 ══════════════════════


async def _terminal(run_id: str, session):
    """直调接收端 handler（不绕 HTTP，理由见模块 docstring），返回 PlanRunTerminalOut。"""
    from app.core.registry import REGISTRY

    spec = REGISTRY.get("plan_run_terminal")
    assert spec is not None, "plan_run_terminal 未注册（_SERVICE_MODULES 漏登记）"
    assert spec.http is None, "plan_run_terminal 不该开 HTTP 路由（它是内部服务）"
    assert spec.tool is False, "plan_run_terminal 不该进 Agent 工具箱"
    return await spec.handler(spec.model.model_validate({"run_id": run_id}), _ctx(session))


async def test_c1_non_plan_run_writes_nothing(client, session, make_user) -> None:
    """验收 13：report_id 为 NULL 的 run（直跑/调试）⇒ handled=False 且**不发生任何写**。

    这一条是绝大多数 run 的形状，所以它必须发生在做任何写之前。判据用 updated_at + 七个计数：
    同项目里放一份「全 7 假数」的容器，通知一条非计划 run 之后那份报告必须一字节没动 ——
    否则「不写」与「写了一遍同样的值」分不开。
    """
    sc = await _scene(client, make_user, session, "c1")
    rid = "c1-report"
    await _seed_container(session, pid=sc["pid"], plan_id=sc["plan_id"], report_id=rid)
    await _seed_run(session, sc["pid"], run_id="c1-run", report_id=None, plan_id=None,
                    subject_id="ap-x", status="passed")
    stamp_sql = "SELECT updated_at, total, executed FROM plan_report WHERE id = :r"
    stamp = await _db_one(stamp_sql, r=rid)
    assert stamp[1:] == (7, 7), f"前置塌了（容器种子的假数）：{stamp}"

    res = await _terminal("c1-run", session)
    assert (res.handled, res.finished, res.report_id) == (False, False, None), str(res)
    await session.rollback()
    assert await _db_one(stamp_sql, r=rid) == stamp, \
        "非计划 run 的通知把某个计划的报告刷了一遍（updated_at 或计数动了）"


async def test_c2_missing_run_row_is_not_handled(client, session, make_user) -> None:
    """验收 14：run 行不存在 ⇒ handled=False 不抛（run 都不在了，没有报告需要收尾）。"""
    sc = await _scene(client, make_user, session, "c2")
    res = await _terminal("查无此 run", session)
    assert (res.handled, res.finished, res.report_id) == (False, False, None), str(res)
    # 正对照：同一条腿喂一条真存在的非计划 run 也照样走得通（上一句不是「函数没跑」）
    await _seed_run(session, sc["pid"], run_id="c2-run", report_id=None, plan_id=None,
                    status="passed")
    res2 = await _terminal("c2-run", session)
    assert res2.handled is False, f"真存在的非计划 run 也应 handled=False：{res2}"


async def test_c3_not_yet_terminal_reports_not_finished(client, session, make_user) -> None:
    """验收 15：没落终态就被通知（调用点写错位置）⇒ handled=True, finished=False 且**不收尾**。

    正对照：同一条 run 只把 status 从 running 换成 passed ⇒ finished=True。少了这半句，
    `finished=False` 与「压根没判状态就返回 False」分不开。
    """
    from app.modules.execution.models import RunRecord
    from app.modules.testplan.services import TERMINAL_STATUSES

    sc = await _scene(client, make_user, session, "c3")
    rid = "c3-report"
    await _seed_container(session, pid=sc["pid"], plan_id=sc["plan_id"], report_id=rid)
    await _seed_run(session, sc["pid"], run_id="c3-run", report_id=rid, plan_id=sc["plan_id"],
                    subject_id="ap-x", status="running")
    assert "running" not in TERMINAL_STATUSES, "前置塌了：终态词表把 running 收进去了"

    res = await _terminal("c3-run", session)
    assert (res.handled, res.finished, res.report_id) == (True, False, rid), str(res)
    await session.rollback()
    row = await _report_row(rid)
    assert (row["executed"], row["status"]) == (7, "not_started"), \
        f"没落终态却被收尾了：executed={row['executed']} status={row['status']}"

    rec = (await session.execute(select(RunRecord).where(RunRecord.id == "c3-run"))).scalar_one()
    rec.status = "passed"
    await session.commit()
    res2 = await _terminal("c3-run", session)
    assert (res2.handled, res2.finished) == (True, True), \
        f"正对照：落终态后应 finished（这条容器下再无在飞的 run）：{res2}"
    await session.rollback()


async def test_c4_bridge_swallows_handler_exception(client, session, make_user, monkeypatch,
                                                    caplog) -> None:
    """验收 16：`notify_plan_run_terminal` **绝不抛** —— handler 抛 ⇒ 吞掉 + 记日志 + 正常返回。

    这条是 T3 唯一吞点的立身之本（`app/shared/plan_terminal.py` 的 docstring 全文在为它作证）：
    一次已经跑完的执行没有理由因为「报告进度没刷新」而失败。变异 M7：摘掉桥里的 try/except
    ⇒ 异常抛穿，本条红。
    """
    from app.core.registry import REGISTRY
    from app.shared.plan_terminal import notify_plan_run_terminal

    sc = await _scene(client, make_user, session, "c4")
    rid = "c4-report"
    await _seed_container(session, pid=sc["pid"], plan_id=sc["plan_id"], report_id=rid)
    await _seed_run(session, sc["pid"], run_id="c4-run", report_id=rid, plan_id=sc["plan_id"],
                    subject_id="ap-x", status="passed")
    spec = REGISTRY.get("plan_run_terminal")
    assert spec is not None

    async def boom(payload, ctx):
        raise RuntimeError("模拟收尾炸掉（用例打桩）")

    monkeypatch.setattr(spec, "handler", boom)
    with caplog.at_level(logging.WARNING, logger="testpilot"):
        # func-returns-value：这条断言正是「桥不该返回值」，mypy 的抱怨就是被测行为本身
        got = await notify_plan_run_terminal(session, "c4-run")  # type: ignore[func-returns-value]
    assert got is None, f"桥不该返回值（docstring 第一句），实测 {got!r}"
    msgs = [r.getMessage() for r in caplog.records
            if r.name == "testpilot" and r.levelno >= logging.WARNING]
    assert any("收尾" in m for m in msgs), \
        "吞了但没说话 = 报告停在旧数字而日志安静，比抛穿更难查：" + str(msgs)
    # 正对照：handler 还原后同一条腿走得通（上面那个吞只吞了这一次炸，没把腿废掉）
    monkeypatch.undo()
    assert REGISTRY.get("plan_run_terminal") is spec, "monkeypatch.undo 没还原注册表"
    # 正对照：handler 还原后同一条腿走得通（上面那个吞只吞了这一次炸，没把腿废掉）。
    # **这里不 commit 也要能写进去**：那条路的事务归桥（`plan_terminal.py` 在 handler 返回后
    # commit），不归调用方 —— `_finalize_report` 只 flush，而这条来路 `http=None` 走不到
    # 路由投影层，历史上正是这个空档让 GET 自愈那条腿的收尾写随请求结束一起丢掉。
    # 所以本行**故意不写** `await session.commit()`：删掉桥里那句 commit，本断言就该红（变异 M9）。
    assert await notify_plan_run_terminal(session, "c4-run") is None  # type: ignore[func-returns-value]
    assert (await _report_row(rid))["executed"] == 0, \
        "还原后的那次收尾没生效（吞异常时把会话也带坏了）"


async def test_c5_bridge_survives_unregistered_handler(client, session, make_user, monkeypatch,
                                                       caplog) -> None:
    """验收 17：`plan_run_terminal` 不在 REGISTRY ⇒ 只 warning、不抛、返回 None。

    与 `shared/plan_refs.py` 刻意相反（那边未注册选择 500，理由是「注册顺序悄悄决定删除保护
    生不生效」不可接受）：这里被通知的一侧 run 已落库，装配问题不该把一次真实通过的执行报成
    500。桥 docstring 第二段就是这个取舍，本腿钉它真这么做了（变异 M8：改成抛 ⇒ 抛穿，红）。
    """
    from app.core import registry as registry_mod
    from app.shared.plan_terminal import notify_plan_run_terminal

    await _scene(client, make_user, session, "c5")
    # 摘的是桥读的那本账：plan_terminal 用 `from app.core.registry import REGISTRY`，
    # 所以打桩点在 registry 内部那本字典上，而不是 plan_terminal 里那个名字。
    tools = registry_mod.REGISTRY._tools  # noqa: SLF001 - 注册表没有公开摘除 API（见类体）
    assert "plan_run_terminal" in tools, "前提：正常注册在场（否则本腿测的是装配坏了）"
    saved = tools.pop("plan_run_terminal")
    try:
        with caplog.at_level(logging.WARNING, logger="testpilot"):
            got = await notify_plan_run_terminal(session, "c5-run")  # type: ignore[func-returns-value]
    finally:
        tools["plan_run_terminal"] = saved
    assert got is None, f"未注册分支不该返回值，实测 {got!r}"
    msgs = [r.getMessage() for r in caplog.records
            if r.name == "testpilot" and r.levelno >= logging.WARNING]
    assert any("未注册" in m for m in msgs), (
        "未注册时静默返回 = 装配坏了没人知道，日志是唯一会说这句话的地方：" + str(msgs))
    assert registry_mod.REGISTRY.get("plan_run_terminal") is saved, "还原失败（会污染后面的腿）"
    assert monkeypatch is not None  # 与上一句同族：还原由 try/finally 负责，不靠夹具


async def test_c6_get_selfheal_leg_persists_finalize(client, session, make_user,
                                                     monkeypatch) -> None:
    """验收 20：`GET /runs/{id}` 的自愈腿**真的把收尾写落进库**（桥 commit 的立身之本）。

    这条是本次补的 bug 本体。`plan_run_terminal` 是 `http=None` ⇒ `core/service.py` 里
    body 分支那句 commit 物理上不会跑（桥调的是 `spec.handler` 本体，不是路由包装），
    而 `settle_dead_run` 的四个入口**全是 GET**（run_get / report 详情 / ui 详情 /
    failure 采样），GET 分支到 `return` 为止同样没有 commit（实测 `core/service.py:609`）。
    桥里不补 commit 的后果不是「报告晚一点刷新」而是**静默丢写**：run 行自己那句
    `db.commit()` 早就把终态落库了，收尾那几条 UPDATE 却随请求结束一起没了，日志零字。

    为什么必须走真 HTTP、不能像 C 组别的腿那样直调 handler：直调时「写进了 session」与
    「写进了库」在断言里长得一样（同一条连接读自己的写），只有真请求走完整条生命周期、
    再用**另一条连接**（`_report_row`）读回，才分得开这两种红。
    """
    from app.modules.execution.models import RunRecord

    sc = await _scene(client, make_user, session, "c6")
    rid = "c6-report"
    await _seed_container(session, pid=sc["pid"], plan_id=sc["plan_id"], report_id=rid)
    await _seed_link(session, sc["pid"], sc["plan_id"], link_id="c6-l1",
                     subject_type="api_case", subject_id="ap-x")
    # running + 租约键不存在 ⇒ 这一次 GET 就会触发 settle_dead_run（判成 error 并通知计划域）
    await _seed_run(session, sc["pid"], run_id="c6-run", report_id=rid, plan_id=sc["plan_id"],
                    subject_id="ap-x", status="running")

    from app.core.eventbus import get_bus
    from app.modules.execution.services import LEASE_KEY_PREFIX

    assert await get_bus().exists_key(LEASE_KEY_PREFIX + "c6-run") is False, \
        "前提塌了：租约键还在 ⇒ 这一趟 GET 根本不会自愈，本腿作废"

    before = await _report_row(rid)
    assert (before["executed"], before["status"]) == (7, "not_started"), \
        f"前置塌了（容器种子的假数）：{before['executed']} / {before['status']}"

    g = await client.get(_BASE + "/runs/c6-run", params={"project_id": sc["pid"]}, headers=sc["h"])
    assert g.status_code == 200, f"自愈那次 GET 本该 200：{g.status_code} {g.text}"
    assert g.json()["status"] == "error", "GET 没把死 run 判成 error ⇒ 根本没走到通知"

    # 另开连接读回：七个计数必须由假数 7 翻成「一条、跑过、算失败」。
    # 「error 算失败」不写死在本文件里：判据是 FAILING_STATUSES 含 error（services.py:2523），
    # 所以先把那格常量钉住，再断言结果 —— 常量哪天改了，本腿的前半句先红，而不是悄悄绿。
    from app.modules.testplan.services import FAILING_STATUSES

    assert "error" in FAILING_STATUSES, f"口径变了（自愈把死 run 判成 error）：{FAILING_STATUSES}"
    row = await _report_row(rid)
    assert (row["total"], row["executed"], row["failed"], row["passed"]) == (1, 1, 1, 0), \
        f"收尾写丢了（GET 触发的那条腿不 commit）：{row}"
    assert await _db_count("plan_report_item WHERE report_id = :r", r=rid) == 1, \
        "报告头刷了、明细没落库 ⇒ 只提交了半截"
    assert await _link_row("c6-l1") == (rid, "error"), "关联行的 last_* 没跟着落库"

    # 正对照（同一条腿再来一次也必须无事发生，顺带证明上面的红不是因为「跑了两遍」）
    rec = (await session.execute(select(RunRecord).where(RunRecord.id == "c6-run"))).scalar_one()
    assert rec.status == "error", "run 行不在 error ⇒ 第二次 GET 不会再通知，正对照失效"
    g2 = await client.get(_BASE + "/runs/c6-run", params={"project_id": sc["pid"]}, headers=sc["h"])
    assert g2.status_code == 200 and g2.json()["status"] == "error"
    assert await _report_row(rid) == row, "同一条腿跑第二遍改了报告 ⇒ 收尾不幂等（裁决 11）"


async def test_c7_publish_leg_persists_and_keeps_event(client, session, make_user) -> None:
    """验收 21：ui 的 `_publish` 腿 —— 收尾落库，且**通知之后**那条 run_end 事件仍在。

    与 C6 互补的两格：C6 是 GET（桥 commit 的必要性），这条是 worker/事件漏斗
    （桥 commit 的**安全性**）。ui 与 adb 的 `_publish` 形状相同（先 commit run_event，
    `run_end` 才通知），跑真机不现实，所以直接调 `_publish`：它是被验的那一层本身，
    比再造一个假 runner 更接近真相。断言两半：

    ① 收尾的写进了库（同 C6 的判据，另一条来路）；
    ② `_publish` 自己那条 run_event 也在库里 —— 桥 commit 是在**调用方的 session** 上
       提交的，所以必须证明它没有替调用方多提交什么、也没有吞掉调用方刚写的那一行。
    """
    from app.modules.ui_test.debug_services import _publish

    sc = await _scene(client, make_user, session, "c7")
    rid = "c7-report"
    await _seed_container(session, pid=sc["pid"], plan_id=sc["plan_id"], report_id=rid)
    await _seed_link(session, sc["pid"], sc["plan_id"], link_id="c7-l1",
                     subject_type="ui_case", subject_id="ui-c7")
    await _seed_run(session, sc["pid"], run_id="c7-run", report_id=rid, plan_id=sc["plan_id"],
                    subject_type="ui_case", subject_id="ui-c7", status="passed")

    class _Bus:
        """只记账的假总线：本腿测的是落库，不是广播。"""

        def __init__(self) -> None:
            self.sent: list[tuple[str, dict]] = []

        async def publish(self, ch: str, env: dict) -> None:
            self.sent.append((ch, env))

    bus = _Bus()
    # `_publish` 不返回信封（与 scenario 的 events.publish 不同）：它把信封直接交给 bus。
    # 而 bus.publish 在通知**之后**、读的是 `_publish` 自己那个 RunEvent 对象
    # （`{"seq": row.seq, ...}`）⇒ 桥若把调用方的 ORM 对象弄成未加载，这一行自己就抛
    # MissingGreenlet，本腿当场红（这比事后再去读那个对象更接近出事的位置）。
    await _publish(session, bus, "c7-run", "run_end", {"result": "passed"})
    assert [c for c, _ in bus.sent] == ["run.c7-run"], f"广播没发生（本腿不该改它）：{bus.sent}"
    env = bus.sent[0][1]
    assert env["type"] == "run_end" and isinstance(env["seq"], int), f"信封不对：{env}"

    row = await _report_row(rid)
    assert (row["total"], row["executed"], row["passed"]) == (1, 1, 1), \
        f"worker/事件漏斗这条腿的收尾写丢了：{row}"
    ev = await _db_all("SELECT type, seq FROM run_event WHERE run_id = :r", r="c7-run")
    assert [t for t, _ in ev] == ["run_end"], \
        f"桥在调用方 session 上 commit，把 _publish 自己那行弄丢/弄多了：{ev}"


async def test_c7b_bridge_failure_leaves_caller_session_usable(client, session, make_user,
                                                               monkeypatch, caplog) -> None:
    """验收 22：收尾抛错后，**调用方的 session 必须还能用**、且它自己的写还在。

    这条钉的是「为什么用 savepoint 而不是 rollback 调用方的 session」。两个候选坏形状，
    各自红一半：

    - 摘掉 `async with db.begin_nested()`（裸跑 handler）⇒ 收尾 flush 失败会把调用方的
      session 打成「必须 rollback 才能再用」，后半段 commit 抛错，本腿红。
    - 改成出错时 `await db.rollback()` ⇒ 调用方手上那份没提交的写被吞、已加载对象过期，
      前半段断言（自己的行还在）或后半段（还能读 rec.status）红。
      这不是假想：`run_get` 在 `settle_dead_run` 之后立刻读 `r.request_snapshot`。
    """
    from app.core.registry import REGISTRY
    from app.modules.execution.models import RunRecord
    from app.shared.plan_terminal import notify_plan_run_terminal

    sc = await _scene(client, make_user, session, "c7b")
    rid = "c7b-report"
    await _seed_container(session, pid=sc["pid"], plan_id=sc["plan_id"], report_id=rid)
    await _seed_run(session, sc["pid"], run_id="c7b-run", report_id=rid, plan_id=sc["plan_id"],
                    subject_id="ap-x", status="passed")

    # 调用方此刻手上有一份**没提交**的活儿（`_publish` 通知前后写 run_event 的那一类）
    rec = (await session.execute(select(RunRecord).where(RunRecord.id == "c7b-run"))).scalar_one()
    rec.stats = {"调用方": "未提交的写"}
    await session.flush()
    assert session.in_transaction(), "前提塌了：本腿要靠一份调用方未提交的写才有意义"

    spec = REGISTRY.get("plan_run_terminal")
    assert spec is not None

    async def boom(payload, ctx):
        # 先写一条半截 UPDATE 再抛：真·收尾炸法（收尾是「边算边写」，不是进门就抛），
        # 这样才测得到「那半截有没有被留在调用方的 session 里」。
        from sqlalchemy import text

        await ctx.db.execute(text("UPDATE plan_report SET total = 999 WHERE id = :r"),
                             {"r": rid})
        await ctx.db.flush()
        raise RuntimeError("模拟收尾中途炸（用例打桩）")

    monkeypatch.setattr(spec, "handler", boom)
    with caplog.at_level(logging.WARNING, logger="testpilot"):
        got = await notify_plan_run_terminal(session, "c7b-run")  # type: ignore[func-returns-value]
    assert got is None, f"桥还是不许抛（裁决 4），实测 {got!r}"

    # ① session 没被打坏：调用方接着提交自己的写必须成功
    await session.commit()
    # ② 调用方那份写真的落库了（没被桥的收拾动作吞掉）。原生 SQL 读 JSON 列回来的是
    #    **字符串**（本文件 `_report_row` 同一条坑），所以这里自己 parse 再比。
    raw = (await _db_one("SELECT stats FROM run_record WHERE id = :r", r="c7b-run"))[0]
    got_stats = json.loads(raw) if isinstance(raw, str) else raw
    assert got_stats == {"调用方": "未提交的写"}, \
        f"桥把调用方没提交的写一起回滚了：{raw!r}"
    # ③ 半截收尾写没漏进库：报告仍是种子的假数 7（savepoint 只回滚自己那截）
    assert (await _report_row(rid))["total"] == 7, \
        "收尾中途炸，那半截 UPDATE 却被提交进库了（半份聚合当真数用）"
    # ④ 已加载的 ORM 对象没被过期掉：读一个普通属性，若被 rollback 过期会 MissingGreenlet
    assert rec.stats == {"调用方": "未提交的写"}, "调用方的 ORM 对象被过期（rollback 副作用）"
    msgs = [r.getMessage() for r in caplog.records
            if r.name == "testpilot" and r.levelno >= logging.WARNING]
    assert any("收尾" in m for m in msgs), "吞了没说话：" + str(msgs)


async def test_c8_session_poisoned_outside_savepoint_is_recovered(client, session, make_user,
                                                                  monkeypatch, caplog) -> None:
    """验收 23：炸在 savepoint **之外**时，root rollback 必须把调用方的 session 救回来。

    C7b 钉反面（「里面炸」时不许 rollback 调用方的）。这条钉的是那四句没有 savepoint 护着的
    失败（`begin_nested()` 入口 flush / `sp.commit()` / `db.commit()` 及其间一切）：它们炸完
    之后 session 处于「不 root rollback 就再也没人能用」的状态。中毒后的症状实测过：调用方
    之后每次查询抛 `InvalidRequestError`、每次 commit 抛 `PendingRollbackError`（那是让
    COMMIT 真炸的形状 —— 直接 KILL 掉正在用的连接再 commit，上一轮探针对话量到的就是这
    一对）。真实可达性不用假想：COMMIT 正是 MySQL 会给 1205 lock-wait timeout /
    1213 deadlock / gone-away 的那一句，而 `_finalize_report` 是会在同一份报告上并发写
    多条 UPDATE 的收尾。

    **手法**（以及为什么不用 KILL 造）：给调用方留一条 pending 的**违反唯一约束**的 INSERT，
    桥进门第一句 `begin_nested()` 会先 flush 它（`core/versioning.py:92-97` 量的正是这次
    入口 flush）⇒ IntegrityError 落在 savepoint **之前**，session 中毒、handler 一次也不跑。
    这是那四句里唯一能在用例里确定性造出来的中毒点。第一版这里写的是「用另一条连接 KILL
    掉本 session 的 MySQL 线程」，实测量不到东西：KILL 之后桥里 `begin_nested()` 照样成功、
    handler 照样被跑到（红法是桩函数那句 `AssertionError`），现象与连接池的
    `pool_pre_ping`（`core/db.py:74`）静默换掉死连接一致。要造「连接真死」得连 pre-ping
    一起绕掉，那是测引擎配置而不是测这条腿 —— 所以换上面这把确定性尺子。
    变异 M12（摘掉那句 `db.rollback()`）就是本腿红的样子：桥自己不抛（吞点对它照常生效），
    红在**桥返回之后**的那两句调用方动作上。
    """
    from sqlalchemy import text

    from app.core.registry import REGISTRY
    from app.modules.testplan.models import PlanReportItem
    from app.shared.plan_terminal import notify_plan_run_terminal

    sc = await _scene(client, make_user, session, "c8")
    rid = "c8-report"
    await _seed_container(session, pid=sc["pid"], plan_id=sc["plan_id"], report_id=rid)
    await _seed_run(session, sc["pid"], run_id="c8-run", report_id=rid, plan_id=sc["plan_id"],
                    subject_id="ap-x", status="passed")
    # 占位明细行：唯一键 (report_id, link_id) 先被占住（models.PlanReportItem 的
    # uq_plan_report_item_report_link），下面那条同键的才必然撞约束。走 ORM 而不是裸 SQL：
    # `subject_name` NOT NULL、`project_id` NOT NULL（ProjectScopedMixin）、id 是 Python 侧
    # default=new_id，裸 INSERT 会以「少给列」失败 —— 那是造工具的 bug，不是本腿要的中毒
    # （project_id 的写法同 `test_d202_share.py:104`）。
    session.add(PlanReportItem(project_id=sc["pid"], report_id=rid, link_id="c8-dup",
                              subject_type="api_case", subject_id="ap-x", subject_name="占位行"))
    await session.commit()

    spec = REGISTRY.get("plan_run_terminal")
    assert spec is not None

    ran = False

    async def never_runs(payload, ctx):  # pragma: no cover - 入口 flush 先炸，跑不到这里
        nonlocal ran
        ran = True
        raise AssertionError("入口 flush 就该炸，handler 不该被跑到")

    monkeypatch.setattr(spec, "handler", never_runs)

    # 调用方手上那条会炸的 pending 写（add 不 flush ⇒ 中毒点留给桥的第一句去撞）
    session.add(PlanReportItem(project_id=sc["pid"], report_id=rid, link_id="c8-dup",
                              subject_type="api_case", subject_id="ap-x",
                              subject_name="撞唯一约束的写"))

    with caplog.at_level(logging.WARNING, logger="testpilot"):
        got = await notify_plan_run_terminal(session, "c8-run")  # type: ignore[func-returns-value]
    assert got is None, f"桥还是不许抛（裁决 4），实测 {got!r}"
    msgs = [r.getMessage() for r in caplog.records
            if r.name == "testpilot" and r.levelno >= logging.WARNING]
    assert any("收尾" in m for m in msgs), "吞了没说话：" + str(msgs)
    # 前提自检：桩没被跑到，才证明炸点确实在 savepoint **之外**（入口 flush）而不是 handler 里。
    # 看标志位而不是看日志文本 —— 桩抛的那句在 exc_info 里，不在 getMessage() 里。
    assert not ran, "中毒点没落在入口 flush 上（handler 被跑到了），本腿量的就不是 savepoint 之外"

    # ①② 调用方还能用这个 session：提交不抛、随后查询也不抛。
    #     摘掉救场那句（变异 M12）⇒ 这两行是 `InvalidRequestError` / `PendingRollbackError`，
    #     红在桥返回**之后**，看起来像「测试自己把 session 弄坏了」—— 所以注释要写清因果。
    #
    #     **别在这里补一句 `await session.rollback()`「收拾一下」**：那条撞约束的 pending 写
    #     正是桥自己那句 root rollback 该丢掉的东西，补了就是替被验代码把活干了 ——
    #     M12 摘掉救场也会照样绿（这条腿的量测要求写在 `docs/` 交付报告里：变异必须能红）。
    #     「不用另外清理」本身就是结论之一：桥救回来的 session 里没有残留。
    await session.commit()
    still_there = (await session.execute(text("SELECT id FROM plan_report WHERE id = :r"),
                                         {"r": rid})).all()
    assert len(still_there) == 1, "savepoint 之外炸完，调用方的 session 没被救回来"
    # ③ 收尾确实没写成（报告还是种子的假数 7），且那条撞约束的行没落库
    assert (await _report_row(rid))["total"] == 7, "中毒却仍有收尾写落库，本腿的前提不成立"
    assert await _db_count("plan_report_item WHERE report_id = :r", r=rid) == 1, \
        "占位行应当只有一条（撞约束的那条没落库才算数）"



# ══════════════════════ D 组：契约边界（静态，零 DB）══════════════════════════


def _imports_of(rel: str) -> set[str]:
    out: set[str] = set()
    for node in ast.walk(ast.parse(_src(rel))):
        if isinstance(node, ast.Import):
            out |= {a.name for a in node.names}
        elif isinstance(node, ast.ImportFrom) and node.module:
            out.add(node.module)
    return out


def _on_modules(names: set[str]) -> set[str]:
    return {n for n in names if n == "app.modules" or n.startswith("app.modules.")}


def test_d1_bridge_does_not_import_any_domain_module() -> None:
    """验收 18：`app/shared/plan_terminal.py` 里不许出现任何 `app.modules` import。

    契约 4（`pyproject.toml` 的 `execution-forbids-app-modules`）是**传递**的：桥被执行核 import，
    桥一旦认识 testplan，执行核经桥调到它的那条腿就红（台账 R28 的执行核口径：
    shared + stdlib + httpx + lxml）。这里钉的是「桥永远只做 REGISTRY 名字查」这个形状，
    而不是替门禁跑一遍 import-linter。
    """
    bridge = _imports_of("shared/plan_terminal.py")
    assert not _on_modules(bridge), (
        f"桥里出现了领域模块 import：{sorted(_on_modules(bridge))} ⇒ 契约 4 的传递闭包会红；"
        "跨模块取数据只能走 REGISTRY 名字查（照 plan_refs 的形状）")
    # 桥必须是薄的：只许标准库 logging + app.core.registry
    assert {n for n in bridge if not n.startswith("app.core")} == {"logging"}, \
        f"桥多带了别的依赖：{sorted(bridge)}"
    # 阳性对照：同一把尺子在真正 import 领域模块的文件上必须抓得到（尺子死了两条会一起绿）
    assert _on_modules(_imports_of("modules/testplan/services.py")), \
        "阳性对照失手：testplan/services.py 都没被抓到 ⇒ 这把尺子是死的"


def test_d2_only_the_bridge_swallows() -> None:
    """验收 19：五个调用点自己不加 try/except —— 吞点**只有**桥里那一处。

    AST 判法（手法照 `test_d374_plan_id_at_birth` 腿①）：找出每处 `notify_plan_run_terminal`
    调用，沿父链走到所在函数，途中出现任何 `try` 就红。为什么值得钉（桥 docstring 末段）：
    五处各吞一次 = 五份会各自漂移的容错口径，而任何一处写漏 `except` 时，异常会把
    **已经跑完的执行**带崩 —— 那正是这座桥要避免的事。

    两条自证（缺一条本腿就是永绿断言）：① 调用点恰好五处、逐文件点名（少挂一个域 =
    那个域的终态永不通知）；② 同一把尺子在桥文件上**必须**抓得到 try（阳性对照 —— 桥吞）。
    """
    sites = {
        "modules/ui_test/debug_services.py": "_publish",
        "modules/adb_test/debug_services.py": "_publish",
        "modules/scenario/engine/events.py": "publish",
        "modules/api_test/case_services.py": "_run_case_once",
        "modules/execution/services.py": "settle_dead_run",
    }

    def call_sites(rel: str) -> list[tuple[int, str | None, bool]]:
        """返回 [(行号, 所在函数名, 是否落在 try 里)]，只收 notify_plan_run_terminal 的调用。"""
        tree = ast.parse(_src(rel))
        parents: dict = {}
        for node in ast.walk(tree):
            for ch in ast.iter_child_nodes(node):
                parents[ch] = node
        found: list[tuple[int, str | None, bool]] = []
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            name = getattr(node.func, "id", None) or getattr(node.func, "attr", None)
            if name != "notify_plan_run_terminal":
                continue
            cur, owner, in_try = node, None, False
            while cur in parents:
                cur = parents[cur]
                if isinstance(cur, ast.Try):
                    in_try = True
                if isinstance(cur, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    owner = cur.name
                    break
            found.append((node.lineno, owner, in_try))
        return found

    total = 0
    for rel, who in sites.items():
        hits = call_sites(rel)
        assert hits, f"{rel} 里找不到调用点（那个域的 run 终态永不通知计划域）"
        total += len(hits)
        for lineno, owner, in_try in hits:
            assert not in_try, (
                f"{rel}:{lineno} 在 try 里调 notify_plan_run_terminal —— 吞点只许在桥里，"
                "五处各吞一次 = 五份会漂移的容错口径")
            assert owner == who, (
                f"{rel}:{lineno} 的调用点在 {owner!r} 里，裁决 9 定的是 {who}"
                "（挂错一腿就会漏掉那一类终态）")
    assert total == len(sites), f"调用点应恰好 {len(sites)} 处，实测 {total}（新增调用点要同时改本条）"

    # 阳性对照：桥自己**必须**有一个「在 try 里调 spec.handler 并 catch Exception」的吞点
    # （桥里出现的是 `spec.handler(...)` 而不是函数名本身，所以这一句要换一把尺子量）。
    tree = ast.parse(_src("shared/plan_terminal.py"))
    bparents: dict = {}
    for node in ast.walk(tree):
        for ch in ast.iter_child_nodes(node):
            bparents[ch] = node
    swallowed: list[ast.Try] = []
    for node in ast.walk(tree):
        fn = node.func if isinstance(node, ast.Call) else None
        if not isinstance(fn, ast.Attribute) or fn.attr != "handler":
            continue
        cur = node
        while cur in bparents:
            cur = bparents[cur]
            if isinstance(cur, ast.Try):
                swallowed.append(cur)
                break
            if isinstance(cur, (ast.FunctionDef, ast.AsyncFunctionDef)):
                break
    assert len(swallowed) == 1, f"桥里的吞点应恰有一处，实测 {len(swallowed)}"
    caught = {getattr(h.type, "id", None) or getattr(h.type, "attr", None)
              for h in swallowed[0].handlers}
    assert caught == {"Exception"}, \
        f"吞点必须兜住 Exception（漏一类就是让一次已跑完的执行 500）：{caught}"
