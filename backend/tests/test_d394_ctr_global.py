"""D394 场景参数化变量 · 第四刀：COUNTER 全局持久游标（比 MS 宽的自研扩展，非 parity 缺口）。

MeterSphere 的 COUNTER 是纯 per-run 内存 `CounterConfig`、无跨 run 持久；本刀是「比 MS 宽」的
自研扩展：`var_types[名]=="counter_global"`、活值游标存 `scenario.ctr_state`（JSON 列，0089 纯
加列）。语义＝resume-once 持久游标：第 2 个及以后的 run 从 `ctr_state[名]` 续跑、不回 start。

三格 COUNTER 互不串扰（§210.61.28）：线程局部＝D391（expand_ctr_vars 只匹配字面 "counter"）、
无游标＝普通变量、全局持久＝本刀。`counter_global` 天然不被 D391 的展开器碰。

reserve-on-claim（§210.61.43）：装配期认领窗（manual 支，`with_for_update()` 锁场景行）里把指针
推进到下一格并同事务 commit——**不是**终态写回（orchestration.py 起跑前 :280 的 commit 放锁、
终态写回会被并发双用证伪）。锁只裹「认领＋reserve＋commit」短窗、不贯穿 run_graph。

腿分三类（对齐 D391/D392 的「纯函数腿＋接线腿＋DB 行为腿」纪律）：
- **纯函数腿**：`ctr_global_claim`/`ctr_global_commit` 的 resume-once＋有界推进契约（走 shipped
  的真函数，不靠 stdlib 复刻）。
- **接线腿（第 13 道「写入→读取」）**：`orchestration.py` manual 支确实从权威 `app.shared.vars`
  导入 ctr_global_claim/commit、且调用 `with_for_update()` 锁读——摘掉任一处这里必红。
- **DB 行为腿**：驱动**真** manual run（inline），断 `Scenario.ctr_state` 逐 run 推进一格
  （run1 用 start、指针推进 start+inc；run2 续跑 start+inc、指针推进 start+2inc）；无
  counter_global 的场景零变化（ctr_state 恒 None）；导出/导入不往返 ctr_state（执行残留，
  §210.61.44 只进 ScenarioOut、不进 CreateIn/ImportEntry）。
"""
from __future__ import annotations

import ast
import pathlib

import pytest
from fakeredis import FakeAsyncRedis
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from httpx import ASGITransport
from sqlalchemy import select

from app.core.eventbus import init_bus
from app.modules.scenario.models import Scenario
from app.shared.vars import ctr_global_claim, ctr_global_commit

BACKEND = pathlib.Path(__file__).resolve().parents[1]
ORCH = BACKEND / "app" / "modules" / "scenario" / "orchestration.py"
VARS = BACKEND / "app" / "shared" / "vars.py"

# 有界 4 格配置串：start=1 end=5 inc=1（1,2,3,4,5,5,5...）
_PACKED = "1:5:1:"


# ── 纯函数腿：resume-once 认领 + 有界 reserve 推进 ─────────────────────────


def test_ctr_global_claim_resume_once():
    # 首 run（state=None/空）认领＝start（既有场景零变化，同 0088 tree_dataset 的 NULL 纪律）
    assert ctr_global_claim(None, "c", _PACKED) == 1
    assert ctr_global_claim({}, "c", _PACKED) == 1
    # 第 N 个 run 从持久游标续跑、不回 start
    s1 = ctr_global_commit(None, "c", _PACKED, ctr_global_claim(None, "c", _PACKED))
    assert s1 == {"c": 2}, f"首 run 提交后指针应推进到 2，实得 {s1}"
    assert ctr_global_claim(s1, "c", _PACKED) == 2, "第 2 run 必须从 state 续跑非重启"
    s2 = ctr_global_commit(s1, "c", _PACKED, ctr_global_claim(s1, "c", _PACKED))
    assert s2 == {"c": 3}


def test_ctr_global_commit_bounded_locks_end():
    # 越 end=5 ⇒ 锁死、后续恒 5
    assert ctr_global_commit({}, "c", _PACKED, 4)["c"] == 5
    assert ctr_global_commit({"c": 5}, "c", _PACKED, 5) == {"c": 5}
    assert ctr_global_commit({}, "c", _PACKED, 99)["c"] == 5
    # 负 inc 有界（3:0:-1: 从 3 往下到 0 锁死）
    np = "3:0:-1:"
    assert ctr_global_claim(None, "n", np) == 3
    assert ctr_global_commit(None, "n", np, 3) == {"n": 2}
    assert ctr_global_commit({"n": 1}, "n", np, 1) == {"n": 0}
    assert ctr_global_commit({"n": 0}, "n", np, 0) == {"n": 0}


def test_ctr_global_commit_preserves_other_vars_and_is_pure():
    # 只动自己那格、不改进参（同 expand_* 纪律）
    mixed = {"other": 42}
    out = ctr_global_commit(mixed, "c", _PACKED, 1)
    assert out == {"other": 42, "c": 2}
    assert mixed == {"other": 42}, "commit 不得改入参（幂等）"


def test_ctr_global_malformed_pack_raises_loudly():
    for bad in ("notapack", "5", "x:3:"):
        try:
            ctr_global_claim(None, "c", bad)
        except ValueError:
            pass
        else:
            raise AssertionError(f"ctr_global_claim {bad!r} 该抛 ValueError（格式错未响亮）")


def test_ctr_global_does_not_stray_into_d391_counter():
    # 本仓 D391 展开器只匹配字面 "counter"（vars.py 那格）；counter_global 是独立一格。
    import re

    src = VARS.read_text(encoding="utf-8-sig")
    # expand_ctr_vars 的匹配条件必须是 == "counter"（不是 in ("counter","counter_global")）
    m = re.search(r'if str\(vtype\)[^:]*\s*=\s*"counter"\s*:', src)
    assert m, "D391 expand_ctr_vars 的字面 \"counter\" 匹配腿不见了（本刀只该加 counter_global 一格）"


# ── 接线腿（第 13 道「写入→读取」）：ctr_state 存了就得有锁读点 ───────────


def _call_sites(p: pathlib.Path, name: str) -> int:
    tree = ast.parse(p.read_text(encoding="utf-8-sig"))
    return sum(1 for n in ast.walk(tree)
               if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id == name)


def test_orchestration_wires_ctr_global_claim_and_locking_read():
    imp = set()
    for node in ast.walk(ast.parse(ORCH.read_text(encoding="utf-8-sig"))):
        if isinstance(node, ast.ImportFrom) and node.module == "app.shared.vars":
            imp |= {a.name for a in node.names}
    assert "ctr_global_claim" in imp, "orchestration.py 不再从权威 app.shared.vars 导入 ctr_global_claim ⇒ 权威变了"
    assert "ctr_global_commit" in imp
    assert _call_sites(ORCH, "ctr_global_claim") == 1, \
        f"manual 支应恰好认领一次，实得 {_call_sites(ORCH, 'ctr_global_claim')}"
    assert _call_sites(ORCH, "ctr_global_commit") == 1, \
        f"manual 支 reserve-on-claim 应恰好一次，实得 {_call_sites(ORCH, 'ctr_global_commit')}"
    src = ORCH.read_text(encoding="utf-8-sig")
    assert "with_for_update()" in src, "认领窗缺 with_for_update() 锁读＝§210.61.45 活值读点丢了"
    assert "select(Scenario.ctr_state)" in src, "锁读必须读 ctr_state 本列（RR 快照陷阱）"
    # 纯函数不自己裸调用（定义处 vs 派发处，防口径本身是死的）
    assert _call_sites(VARS, "ctr_global_claim") == 0


# ── DB 行为腿：真 manual run 驱动，断 Scenario.ctr_state 逐 run 推进一格 ─────

target = FastAPI()


@target.get("/c")
async def c(request: Request):
    return JSONResponse({"ok": True}, status_code=200)


TR = ASGITransport(app=target)
BASE = "http://tp-d394"


@pytest.fixture(autouse=True)
def _boot_registry():
    from app.main import create_app

    create_app()


@pytest.fixture()
def fake_bus():
    return init_bus(client=FakeAsyncRedis(decode_responses=True))


@pytest.fixture(autouse=True)
def _transport_hook():
    from app.modules.scenario.services import set_debug_transport

    set_debug_transport(lambda: TR)
    yield
    set_debug_transport(None)


def _graph():
    return {"version": 1, "nodes": [
        {"key": "s1", "kind": "http_direct", "name": "s1", "ref": None,
         "config": {"url": BASE + "/c", "method": "GET"}, "children": []}]}


async def _mk_scenario(client, h, pid, *, var_types):
    body = {"project_id": pid, "name": "d394", "step_graph": _graph(),
            "variables": {"c": _PACKED}, "var_types": var_types}
    return (await client.post("/api/v1/scenarios", headers=h, json=body)).json()["id"]


async def _run_one(client, h, pid, sid):
    r = await client.post(f"/api/v1/scenarios/{sid}/run", headers=h, json={"project_id": pid})
    assert r.status_code == 200, r.text
    return r.json()["run_id"]


async def _read_ctr_state(session, sid) -> dict | None:
    """RR 快照陷阱：先 rollback 结束当前事务，下一轮才看得到 worker 连接 commit 的回写。"""
    import asyncio
    import time

    t0 = time.perf_counter()
    while True:
        await session.rollback()
        sc = await session.get(Scenario, sid)
        await session.refresh(sc)
        if sc.ctr_state is not None or time.perf_counter() - t0 > 15:
            return sc.ctr_state
        await asyncio.sleep(0.05)


async def test_ctr_global_resumes_across_manual_runs(client, session, make_user, fake_bus) -> None:
    u, h = await make_user("t394a")
    pid = (await client.post("/api/v1/projects", json={"name": "d394a"},
                             headers=h)).json()["id"]
    sid = await _mk_scenario(client, h, pid, var_types={"c": "counter_global"})
    # 首 run：无持久游标⇒认领 start=1、reserve-on-claim 推进到 2
    r1 = await _run_one(client, h, pid, sid)
    assert await _wait_run(session, fake_bus, r1) in ("passed", "failed", "error")
    assert await _read_ctr_state(session, sid) == {"c": 2}, \
        "首 run 后指针应推进到 start+inc=2（reserve-on-claim），实得 " + repr(await _read_ctr_state(session, sid))
    # 第 2 run：从持久游标续跑 2（非重启 1）、推进到 3 ⇒ 两 run 用的活值不同（无双用）
    r2 = await _run_one(client, h, pid, sid)
    await _wait_run(session, fake_bus, r2)
    assert await _read_ctr_state(session, sid) == {"c": 3}, \
        "第 2 run 后指针应推进到 3（续跑非重启），实得 " + repr(await _read_ctr_state(session, sid))


async def test_ctr_global_null_scenario_zero_change(client, session, make_user, fake_bus) -> None:
    u, h = await make_user("t394b")
    pid = (await client.post("/api/v1/projects", json={"name": "d394b"},
                             headers=h)).json()["id"]
    # 无 counter_global（全常量）：既有一致行为、ctr_state 恒 None
    sid = await _mk_scenario(client, h, pid, var_types={})
    r = await _run_one(client, h, pid, sid)
    await _wait_run(session, fake_bus, r)
    sc = await session.get(Scenario, sid)
    await session.refresh(sc)
    assert sc.ctr_state is None, "无 counter_global 的场景 ctr_state 必须恒 None（既有零变化）"


async def test_ctr_state_not_roundtripped_through_export_import(client, session, make_user, fake_bus) -> None:
    # §210.61.44：ctr_state 是引擎独占写的执行残留，只进 ScenarioOut、不进 CreateIn/ImportEntry；
    # export→import 往返不携带（import 后一律 None＝首 run 从 start 起）。
    u, h = await make_user("t394c")
    pid = (await client.post("/api/v1/projects", json={"name": "d394c"},
                             headers=h)).json()["id"]
    sid = await _mk_scenario(client, h, pid, var_types={"c": "counter_global"})
    await _run_one(client, h, pid, sid)
    await _wait_run_done(session, fake_bus, sid)
    # 源场景跑过后 ctr_state 非 None
    src = await session.get(Scenario, sid)
    await session.refresh(src)
    assert src.ctr_state is not None, "前置：源场景跑过后指针应已推进"
    exp = (await client.post("/api/v1/scenario-export", headers=h, json={
        "project_id": pid, "scenario_ids": [sid]})).json()
    entries = exp["scenarios"]
    assert entries, "export 必须带出该场景"
    assert not any("ctr_state" in e for e in entries), \
        "export 条目不得携带 ctr_state（执行残留非用户配置，§210.61.44）"
    pid2 = (await client.post("/api/v1/projects", json={"name": "d394c2"},
                              headers=h)).json()["id"]
    imp = await client.post("/api/v1/scenario-import", headers=h, json={
        "project_id": pid2, "scenarios": entries})
    assert imp.status_code == 201, imp.text
    rows = (await client.get("/api/v1/scenarios", params={"project_id": pid2},
                             headers=h)).json()
    rows = rows if isinstance(rows, list) else (rows.get("items") or rows.get("scenarios") or [])
    assert rows and all(r.get("ctr_state") in (None, {}) for r in rows), \
        "import 后目标场景 ctr_state 必须为 None（首 run 从 start 起，不往返执行残留）"


# ——— 轮询小工具 ———

async def _wait_run(session, bus, run_id) -> str:
    import asyncio
    import time

    from app.modules.execution.models import RunRecord

    t0 = time.perf_counter()
    while True:
        await session.rollback()
        rec = await session.get(RunRecord, run_id)
        await session.refresh(rec)
        if rec.status in ("passed", "failed", "error", "cancelled", "fake_error"):
            return rec.status
        if time.perf_counter() - t0 > 20:
            raise AssertionError("run 未进终态：" + rec.status)
        await asyncio.sleep(0.05)


async def _wait_run_done(session, bus, sid) -> None:
    """等场景最后一次 manual run 到终态（供 export/import 前确认指针已推进）。"""
    import asyncio
    import time

    from app.modules.execution.models import RunRecord

    rid = (await session.execute(
        select(RunRecord.id).where(RunRecord.subject_id == sid)
        .order_by(RunRecord.created_at.desc()))).scalar_one_or_none()
    t0 = time.perf_counter()
    while True:
        await session.rollback()
        rec = await session.get(RunRecord, rid)
        await session.refresh(rec)
        if rec is not None and rec.status in ("passed", "failed", "error",
                                               "cancelled", "fake_error"):
            return
        if time.perf_counter() - t0 > 20:
            raise AssertionError("run 未进终态：" + (rec.status if rec else "<none>"))
        await asyncio.sleep(0.05)
