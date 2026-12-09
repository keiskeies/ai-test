"""D458：取消一条计划执行不许冒充实测结论，也不许在日志里冒成"链路坏了"。

症状（2026-12-08 e2e 全量里抓到）：一条 `cancelled` 的 run 走到回填桥，
`AutomationStatusSyncIn.status` 的 pattern 只收 passed|failed|error|fake_error ⇒ pydantic
抛 ValidationError ⇒ 桥那句"下游副作用不许拖垮执行结论"的 `except Exception` 把它吞成
一条**带 trace 的 warning**「自动更新功能用例状态失败」。账面结果：用户点了取消，日志里
却写着"回填失败"——**契约不符**与**链路临时故障**在同一个级别同一句话里，真故障会被淹掉。

裁定（口径决定，不是实现细节）：
- 取消不下结论。计划开关「自动更新状态」的语义是"跑通了才叫 completed，已知问题不是跑通"
  （case_services.py:424 原话），把 cancelled 塞进 else 分支写 underway 是替用户编造他没
  得到的结论。analysis 域对同一件事早裁过：D363「cancelled 既不计已执行、也不计失败，
  自成一桶」⇒ 桥跟着同一把尺。
- 词表留在 core 自己写一份：import-linter 契约「core 不得依赖 modules」使 core 永远不许
  import execution 的 RUN_STATUS_PATTERN，所以两份词表的一致性**只能由 ① 钉住**。
- 分档：跳过 = INFO；词表里没有的词 = WARNING 且话要说清是漂移；真异常 = 原有那句 WARNING。

四条腿：
- ① 静态：桥的两份词表并起来必须逐词等于 RUN_STATUS_PATTERN，且无交集。这是"core 那份
  副本会不会漂"的唯一防线（新增一个 run 状态而忘了想回填 ⇒ 这条红，而不是静默走漂移支）。
- ② 症状（修前必红）：**真跑**一条取消到终态的 adb run（盖 plan_id、计划开自动更新、
  功能用例挂着自动化关联）⇒ 日志里只许出现 INFO 的跳过，不许出现那句 WARNING。
- ③ 对照（今天就该绿）：同一形状跑通 ⇒ 回填照常翻 completed。它把"② 的红是我链路搭错"
  与"取消确实走错了分支"分开；③ 若红，② 的红不算证据。
- ④ 漂移：词表外的 status ⇒ WARNING 且点名漂移，且不落到 handler。

②③ 都不但看日志：功能用例的 case_status 各自钉死（取消 = 一动不动 / 跑通 = completed），
"日志分档"与"行为不变"两件事分开证明。
"""
from __future__ import annotations

import asyncio
import ast
import logging
import re
import time
from pathlib import Path

import pytest

_ROOT = Path(__file__).resolve().parents[2]
APP = _ROOT / "backend" / "app"
BRIDGE = "core/automation_sync.py"
SERIAL = "192.168.1.50:5555"
SENTINEL = "d458-sentinel-not-a-user"
BRIDGE_LOGGER = "app.core.automation_sync"
# 修前那两句会被端出来的话（② 断言它们不许出现）
SWALLOWED = "自动更新功能用例状态失败"
DRIFT = "词表漂移"
SKIP = "跳过功能用例状态回填"


def _src(rel: str) -> str:
    return (APP / rel).read_text(encoding="utf-8-sig")


def _tuples(names: set[str]) -> dict[str, set[str]]:
    """从桥的源码里取 _CONCLUSIVE / _NON_CONCLUSIVE 两个字面量元组。

    走 AST 而不是 import：import 会连带把 REGISTRY 那条链拉起来（core 在导入期就
    import 了一堆东西），而这条腿要问的只是"词表写的是哪些词"。
    """
    out: dict[str, set[str]] = {}
    for node in ast.walk(ast.parse(_src(BRIDGE))):
        if not isinstance(node, ast.Assign):
            continue
        for tgt in node.targets:
            if isinstance(tgt, ast.Name) and tgt.id in names:
                assert isinstance(node.value, (ast.Tuple, ast.List)), \
                    f"{tgt.id} 不是字面量元组/列表 ⇒ 本腿读不出词表"
                out[tgt.id] = {e.value for e in node.value.elts}
    assert names <= set(out), f"桥里找不到 {sorted(names - set(out))} ⇒ 词表被拆走，本门要跟着改"
    return out


def test_bridge_vocabulary_matches_run_status_pattern() -> None:
    """① core 那份词表副本不许漂：并集逐词等于 RUN_STATUS_PATTERN，且两桶无交集。"""
    from app.modules.execution.services import RUN_STATUS_PATTERN

    authority = set(re.match(r"^\^\((.*)\)\$$", RUN_STATUS_PATTERN).group(1).split("|"))
    words = _tuples({"_CONCLUSIVE", "_NON_CONCLUSIVE"})
    both = words["_CONCLUSIVE"] | words["_NON_CONCLUSIVE"]
    assert both == authority, (
        f"回填桥的词表与 run 状态权威词表不一致：桥多 {sorted(both - authority)} / "
        f"桥少 {sorted(authority - both)}。core 不许 import execution（import-linter "
        "「core 不得依赖 modules」），所以两份只能靠这条对齐；上游新增 run 状态时"
        "必须先想清楚它下不下结论，再决定进哪个桶")
    assert not (words["_CONCLUSIVE"] & words["_NON_CONCLUSIVE"]), (
        "同一个状态既算下结论又算不下结论 ⇒ 回填既跑又不跑，两桶必须互斥")


@pytest.fixture()
def fake_adb(monkeypatch):
    from app.core.config import get_settings
    from scripts.fake_device import FakeDeviceManager

    mgr = FakeDeviceManager()
    mgr.with_device(serial=SERIAL)
    monkeypatch.setattr(get_settings(), "adb_path", mgr.adb())
    monkeypatch.setenv("FAKE_ADB_STATE", str(mgr.state_path))
    from app.modules.execution import adb_u2

    monkeypatch.setattr(adb_u2, "connect_session", lambda addr, **kw: None)
    import fakeredis
    import fakeredis.aioredis as fa

    from app.core.eventbus import init_bus

    init_bus(client=fa.FakeRedis(server=fakeredis.FakeServer(), decode_responses=True))
    return mgr


async def _actor_of(user, pid: str) -> dict:
    """身份从库里解析，一个都不手写（test_d371 同条纪律：手写的 is_system_admin 恰恰
    会让"身份在某一环蒸发"这类洞读不出来）。"""
    from app.core.db import get_sessionmaker
    from app.core.service import resolve_project_perms

    async with get_sessionmaker()() as s:
        perms = await resolve_project_perms(s, user.id, bool(user.is_system_admin), pid)
    assert perms is not None, f"{user.id} 在项目 {pid} 解析不出权限 ⇒ 前提塌了"
    return {"user_id": user.id, "user_name": user.name,
            "is_system_admin": bool(user.is_system_admin), "perms": perms, "entry": "http"}


async def _setup(client, make_user, tag: str):
    boss, hb = await make_user("d458boss" + tag)
    r = await client.post("/api/v1/projects", json={"name": "d458p" + tag}, headers=hb)
    assert r.status_code == 201, r.text
    return boss, hb, r.json()["id"]


async def _chain(client, h, session, pid: str, tag: str, steps: list[dict]):
    """设备 + adb 用例（steps 由腿自己定）+ 开自动更新的计划 + 功能用例 + 自动化关联。"""
    from sqlalchemy import select

    from app.modules.functional.models import (
        FunctionalCase,
        FunctionalCaseAutomationLink,
    )

    r = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "机" + str(time.time_ns() % 10 ** 6),
        "serial": SERIAL}, headers=h)
    assert r.status_code == 201, r.text

    r = await client.post("/api/v1/adb-cases", json={
        "project_id": pid, "name": "d458" + tag, "steps": steps,
        "default_device": SERIAL}, headers=h)
    assert r.status_code == 201, r.text
    case = r.json()

    r = await client.post("/api/v1/plans", json={
        "project_id": pid, "name": "D458计划" + str(time.time_ns() % 10 ** 6),
        "automatic_status_update": True}, headers=h)
    assert r.status_code == 201, r.text
    plan_id = r.json()["id"]

    r = await client.post("/api/v1/functional-cases",
                          json={"project_id": pid, "name": "被拖着走的用例" + tag}, headers=h)
    assert r.status_code == 201, r.text
    fid = r.json()["id"]
    session.add(FunctionalCaseAutomationLink(
        project_id=pid, case_id=fid, subject_type="adb_case",
        subject_id=case["id"], created_by="sys"))
    fc = (await session.execute(
        select(FunctionalCase).where(FunctionalCase.id == fid))).scalar_one()
    # 起点钉死 + 挪开创建人写的 updated_by：不挪开则"回填写了归属人"这件事白送绿
    assert fc.case_status == "prepare", f"起点应为 prepare，实测 {fc.case_status!r}"
    fc.updated_by = SENTINEL
    await session.commit()
    return case, plan_id, fid


async def _fire(pid: str, case: dict, actor: dict, plan_id: str):
    from app.core.db import get_sessionmaker
    from app.modules.execution.services import new_run

    async with get_sessionmaker()() as s:
        rec = await new_run(s, project_id=pid, subject_type="adb_case",
                            subject_id=case["id"], subject_name=case["name"],
                            env_id=None, env_name=None, trigger="manual",
                            created_by=actor["user_id"], max_runtime_ms=300_000,
                            plan_id=plan_id)
        rid = rec.id
        await s.commit()

    from app.modules.adb_test.debug_services import amain_adb_run

    # create_task 而不是直接 await：② 要在它跑的过程中置取消键，等它跑完再点取消就
    # 只能测到"跑完之后才点"那条死路径（永远 running→passed，②白绿）。
    task = asyncio.create_task(amain_adb_run(rid, actor=actor))
    return rid, task


async def _fc_row(case_id: str):
    from sqlalchemy import select

    from app.core.db import get_sessionmaker
    from app.modules.functional.models import FunctionalCase

    async with get_sessionmaker()() as s:
        return (await s.execute(
            select(FunctionalCase).where(FunctionalCase.id == case_id))).scalar_one()


async def _status(run_id: str) -> str:
    from sqlalchemy import select

    from app.core.db import get_sessionmaker
    from app.modules.execution.models import RunRecord

    async with get_sessionmaker()() as s:
        return (await s.execute(
            select(RunRecord).where(RunRecord.id == run_id))).scalar_one().status


def _msgs(caplog, level: int) -> list[str]:
    return [r.getMessage() for r in caplog.records
            if r.levelno == level and r.name == BRIDGE_LOGGER]


async def test_cancelled_run_logs_a_skip_not_a_failure(
    client, session, make_user, fake_adb, caplog,
) -> None:
    """② 真取消一条挂计划的 run：日志是 INFO 的"跳过"，不是"回填失败"（修前必红）。"""
    boss, hb, pid = await _setup(client, make_user, "c")
    case, plan_id, fid = await _chain(client, hb, session, pid, "c", [
        {"id": "t1", "type": "sleep", "config": {"ms": 8000}},
        {"id": "t2", "type": "home"}])
    caplog.set_level(logging.INFO, logger=BRIDGE_LOGGER)

    rid, task = await _fire(pid, case, await _actor_of(boss, pid), plan_id)
    try:
        await asyncio.sleep(1.0)
        assert await _status(rid) == "running", "取消得发生在真跑的过程中，否则本腿没走到桥"
        from app.core.eventbus import get_bus

        await get_bus().set_key("cancel." + rid, "1")
        await task
    finally:
        if not task.done():
            await task

    assert await _status(rid) == "cancelled", "取消链本身要成立，否则②什么都没测到"
    warn = [m for m in _msgs(caplog, logging.WARNING) if SWALLOWED in m]
    assert warn == [], (
        f"取消一条 run 却端出 {warn}：pattern 拒绝被 except 吞成 warning，与真故障同形"
        "（D458 本体形状）")
    skips = [m for m in _msgs(caplog, logging.INFO) if SKIP in m]
    assert len(skips) == 1, (
        f"跳过必须显式留一句 INFO（实测 {skips}）：静默 return 让「取消没回填」与"
        "「回填链路根本没接上」在日志里同形")
    # 行为侧不变量：取消不下结论 ⇒ 功能用例一个字都不动
    fc = await _fc_row(fid)
    assert fc.case_status == "prepare", f"cancelled 不许改 case_status，实测 {fc.case_status!r}"
    assert fc.updated_by == SENTINEL, "回填一个字没写才算「跳过」，updated_by 被改＝写了"


async def test_passed_run_still_backfills(client, session, make_user, fake_adb) -> None:
    """③ 对照：同一形状跑通 ⇒ completed。红了说明②的红是我链路搭错，不是取消的问题。"""
    boss, hb, pid = await _setup(client, make_user, "p")
    case, plan_id, fid = await _chain(client, hb, session, pid, "p", [
        {"id": "s1", "type": "home"}])

    rid, task = await _fire(pid, case, await _actor_of(boss, pid), plan_id)
    await task
    assert await _status(rid) == "passed", await _status(rid)
    fc = await _fc_row(fid)
    assert fc.case_status == "completed", (
        f"passed ⇒ completed（D322 口径），实测 {fc.case_status!r} ⇒ 回填链没接上，"
        "②的绿是假绿")
    assert fc.updated_by == boss.id, f"updated_by={fc.updated_by!r}（哨兵={SENTINEL}）"


async def test_unknown_status_is_named_as_drift(session, caplog) -> None:
    """④ 词表外的词单独一档：WARNING 点名漂移，且不退化成"失败"。"""
    from app.core.automation_sync import sync_automation_case_status

    class _Run:
        id = "d458-unknown-run"
        project_id = "d458-p"
        subject_type = "api_case"
        subject_id = "d458-c"

    caplog.set_level(logging.INFO, logger=BRIDGE_LOGGER)
    await sync_automation_case_status(session, run=_Run(), status="exploded")
    assert [m for m in _msgs(caplog, logging.WARNING) if DRIFT in m], (
        "未知状态要单独说话：它与「取消不下结论」是两件事，与「下游临时失败」更是两件事")
    assert [m for m in _msgs(caplog, logging.WARNING) if SWALLOWED in m] == [], \
        "漂移不该走异常吞噬那条路（那是留给真故障的档位）"
