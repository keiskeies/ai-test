"""perf_case API 面：on_sample_error 列的出入参与"非 request 形态不读列"纪律。

钉四条：
① create/PATCH 的词表门（schemas 的 Literal 直接 422，不落库脏值）；PATCH 缺省不改。
② copy 逐字段带上策略列。
③ from-scenario 的快照**显式**写 loops=-1 与用户选的组级策略（"预览即落库"的诚实形态，
   不靠翻译层兜底演戏；缺省 continue = JMeter 自己的默认）。
④ G08 纪律的执行侧读点：request 形态 _metrics_for_case 读列；jmx/scenario 形态读快照
   ——列上写 stoptestnow、快照写 continue 时，进入执行层的组策略必须是 continue。
   这一条用替身 spy 抓 `_execute_plan` 的入参：既钉住"快照赢列"，也顺手钉住一个
   **已知缺陷**（见④内注释）——API run 路径给 execute_plan 不传 transport，
   set_transport 只罩得住 run_load。
"""
from __future__ import annotations

import asyncio
import time

import httpx

from app.core.db import new_id
from app.modules.performance import services as svc
from app.modules.performance.models import PerfCase, PerfRun

_BASE = "/api/v1"


async def _wait_perf_terminal(session, run_id, timeout=20.0):
    """异步化后轮询到终态。inline 兜底任务用独立连接提交终态，测试会话的 RR 快照看不见
    ——每轮先 rollback 再 get+refresh。终态=passed/failed/error。"""
    t0 = time.perf_counter()
    rec = None
    while True:
        await session.rollback()
        rec = await session.get(PerfRun, run_id)
        if rec is not None:
            await session.refresh(rec)
            if rec.status in ("passed", "failed", "error"):
                return rec
        if time.perf_counter() - t0 > timeout:
            raise AssertionError("perf run 未在 " + str(timeout) + "s 内进入终态："
                                 + (rec.status if rec is not None else "缺行"))
        await asyncio.sleep(0.05)


async def _project(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _case(client, h, pid: str, name: str, **over) -> dict:
    body = {"project_id": pid, "name": name, "method": "GET", "url": "http://ose.test/ping",
            "concurrency": 2, "duration_seconds": 1}
    body.update(over)
    r = await client.post(_BASE + "/performance-cases", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


# ── ① create / PATCH 的词表门 ────────────────────────────────────────────────

async def test_建列缺省continue_显式词表值原样出(client, make_user, session) -> None:
    _, h = await make_user("oseapi1", admin=True)
    pid = await _project(client, h, "OSE API 1")
    c = await _case(client, h, pid, "缺省策略")
    assert c["on_sample_error"] == "continue"
    c2 = await _case(client, h, pid, "显式策略", on_sample_error="stopthread")
    assert c2["on_sample_error"] == "stopthread"


async def test_词表外值在API层就422_建与改都进不来(client, make_user, session) -> None:
    _, h = await make_user("oseapi2", admin=True)
    pid = await _project(client, h, "OSE API 2")
    r = await client.post(_BASE + "/performance-cases", headers=h, json={
        "project_id": pid, "name": "脏值", "url": "http://ose.test/ping",
        "concurrency": 2, "duration_seconds": 1, "on_sample_error": "halt_everything"})
    assert r.status_code == 422, r.text
    c = await _case(client, h, pid, "干净")
    r = await client.patch(_BASE + f"/performance-cases/{c['id']}", headers=h, json={
        "project_id": pid, "case_id": c["id"], "on_sample_error": "StopThread"})
    assert r.status_code == 422, r.text  # 大小写脏值同样不收（收编是 jmx 解析层的活）
    assert c["on_sample_error"] == "continue"


async def test_PATCH改策略_缺省不动传了就换(client, make_user, session) -> None:
    _, h = await make_user("oseapi3", admin=True)
    pid = await _project(client, h, "OSE API 3")
    c = await _case(client, h, pid, "改策略")
    r = await client.patch(_BASE + f"/performance-cases/{c['id']}", headers=h, json={
        "project_id": pid, "case_id": c["id"], "on_sample_error": "stoptestnow"})
    assert r.status_code == 200, r.text
    assert r.json()["on_sample_error"] == "stoptestnow"
    r = await client.patch(_BASE + f"/performance-cases/{c['id']}", headers=h, json={
        "project_id": pid, "case_id": c["id"], "concurrency": 3})
    assert r.json()["on_sample_error"] == "stoptestnow"  # 没传这一键 → 不许被重置


async def test_copy逐字段带上策略列(client, make_user, session) -> None:
    _, h = await make_user("oseapi4", admin=True)
    pid = await _project(client, h, "OSE API 4")
    c = await _case(client, h, pid, "原件", on_sample_error="stoptestnow")
    r = await client.post(_BASE + f"/performance-cases/{c['id']}/copy", headers=h,
                          json={"project_id": pid, "case_id": c["id"]})
    assert r.status_code == 201, r.text
    assert r.json()["on_sample_error"] == "stoptestnow"


# ── ③ from-scenario 快照显式带 loops=-1 与用户选的组级策略 ───────────────────

async def _scenario(client, h, pid: str, name: str) -> str:
    r = await client.post(_BASE + "/scenarios", headers=h, json={
        "project_id": pid, "name": name, "step_graph": {"version": 1, "nodes": [
            {"key": "a", "kind": "http_direct",
             "config": {"method": "GET", "url": "http://ose.test/a"}},
            {"key": "b", "kind": "http_direct",
             "config": {"method": "POST", "url": "http://ose.test/b"}}]}})
    assert r.status_code in (200, 201), r.text
    return r.json()["id"]


async def test_from_scenario快照显式写无限与continue(client, make_user, session) -> None:
    _, h = await make_user("oseapi5", admin=True)
    pid = await _project(client, h, "OSE API 5")
    sid = await _scenario(client, h, pid, "OSE 源场景")
    r = await client.post(_BASE + "/performance-cases/from-scenario", headers=h, json={
        "project_id": pid, "scenario_id": sid, "name": "场景转压测",
        "threads": 2, "duration_seconds": 1})
    assert r.status_code == 201, r.text
    pc = r.json()["perf_case"]
    assert pc["source"] == "scenario"
    g = pc["thread_groups"][0]
    # "预览即落库"：显式写出来，而不是留缺键让翻译层兜底演戏。
    assert g["loops"] == -1 and g["on_sample_error"] == "continue"
    assert [s["url"] for s in g["samplers"]] == ["http://ose.test/a", "http://ose.test/b"]


async def test_from_scenario用户选的策略落进快照而不是被硬编码吃掉(
        client, make_user, session) -> None:
    # 建组那一行曾经是 "on_sample_error": "continue" 字面量——传 stopthread 也会被写成
    # continue（默认值恰好相同，所以③那条测不出来）。这条用**非默认值**把"读 payload"
    # 与"写死 continue"分开：变异回字面量必须红。
    _, h = await make_user("oseapi5b", admin=True)
    pid = await _project(client, h, "OSE API 5B")
    sid = await _scenario(client, h, pid, "OSE 源场景 B")
    r = await client.post(_BASE + "/performance-cases/from-scenario", headers=h, json={
        "project_id": pid, "scenario_id": sid, "name": "场景转压测停线程",
        "threads": 2, "duration_seconds": 1, "on_sample_error": "stopthread"})
    assert r.status_code == 201, r.text
    g = r.json()["perf_case"]["thread_groups"][0]
    assert g["on_sample_error"] == "stopthread"


# ── ③b 压力覆盖能改组级策略（未覆盖保持原值） ───────────────────────────────

def _preview_with(groups: list[dict]):
    from app.modules.performance import jmx_schemas
    return jmx_schemas.JmxPreview(thread_groups=[jmx_schemas.JmxThreadGroup(**g) for g in groups])


def test_压力覆盖未给的字段保持JMX原值_给策略就换掉它() -> None:
    # 这条同时补 _apply_overrides 的空白覆盖：它此前**零测试**，"未覆盖保持原值"全靠注释。
    from app.modules.performance import jmx_schemas
    preview = _preview_with([
        {"name": "A", "threads": 3, "ramp_seconds": 1, "loops": 5,
         "duration_seconds": 20, "on_sample_error": "stoptestnow"},
        {"name": "B", "threads": 4, "ramp_seconds": 2, "loops": 6,
         "duration_seconds": 30, "on_sample_error": "continue"},
    ])
    out = svc._apply_overrides(preview, [
        jmx_schemas.LoadOverrideIn(name="A", on_sample_error="continue"),
        jmx_schemas.LoadOverrideIn(name="B", threads=9),
    ])
    a, b = out.thread_groups
    assert a.on_sample_error == "continue"  # 覆盖生效
    assert (a.threads, a.loops, a.duration_seconds) == (3, 5, 20)  # 没覆盖的一个没动
    assert b.on_sample_error == "continue" and b.threads == 9


def test_覆盖里的策略也要过词表门_脏值422不落库() -> None:
    import pytest
    from pydantic import ValidationError

    from app.modules.performance import jmx_schemas
    with pytest.raises(ValidationError):
        jmx_schemas.LoadOverrideIn(name="A", on_sample_error="fail_fast")


# ── ④ G08 读点纪律：request 读列、jmx/scenario 读快照 ────────────────────────

async def test_request形态_run_load收到的策略就是列值(client, make_user, session,
                                                       monkeypatch) -> None:
    _, h = await make_user("oseapi6", admin=True)
    pid = await _project(client, h, "OSE API 6")
    c = await _case(client, h, pid, "列策略", on_sample_error="stopthread")
    seen: dict = {}
    real = svc.run_load
    ok = httpx.MockTransport(lambda req: httpx.Response(200, json={"ok": True}))

    async def spy(case, **kwargs):
        seen["policy"] = kwargs.get("on_sample_error")
        kwargs.pop("transport", None)
        return await real(case, transport=ok, **kwargs)  # API 路径不传 transport，这里代注入

    monkeypatch.setattr(svc, "run_load", spy)
    r = await client.post(_BASE + f"/performance-cases/{c['id']}/run", headers=h,
                          json={"project_id": pid, "case_id": c["id"]})
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "queued"  # 异步受理：先 queued
    # spy 在 inline 任务里被调（run_load 真跑时才填 seen）⇒ 必须轮询到终态再断言
    await _wait_perf_terminal(session, r.json()["run_id"])
    assert seen["policy"] == "stopthread"  # 列值原样进执行层（读点唯一）


async def _seed_jmx_case(session, pid: str, *, column_policy: str,
                         snapshot_policy: str) -> str:
    cid = new_id()
    session.add(PerfCase(
        id=cid, project_id=pid, name="jmx列快照对决", url="http://ose.test/j",
        source="jmx", on_sample_error=column_policy, concurrency=2, duration_seconds=1,
        assertions=[{"type": "status_code", "expected": 200}],
        thread_groups=[{"name": "组", "threads": 1, "ramp_seconds": 0,
                        "duration_seconds": 1, "loops": -1,
                        "on_sample_error": snapshot_policy,
                        "samplers": [{"name": "S1", "method": "GET",
                                      "url": "http://ose.test/j",
                                      "assertions": [{"type": "status_code",
                                                      "expected": 200}]}]}]))
    await session.commit()
    return cid


async def test_jmx形态快照策略赢列策略_列值根本进不了执行层(
        client, make_user, session, monkeypatch) -> None:
    # 列写 stoptestnow（若被读，一条失败就掐全场 → total==1）；快照写 continue
    # （1 秒窗口里 500 全失败也照打 → total > 1）。spy 顺手抓住 execute_plan 收到的
    # RunPlan：组策略必须是快照的 continue——"jmx/scenario 不读列"由这条亲眼见证。
    _, h = await make_user("oseapi7", admin=True)
    pid = await _project(client, h, "OSE API 7")
    cid = await _seed_jmx_case(session, pid, column_policy="stoptestnow",
                               snapshot_policy="continue")
    seen: dict = {}
    real = svc._execute_plan
    boom = httpx.MockTransport(lambda req: httpx.Response(500, json={"ok": False}))

    async def spy(plan, **kwargs):
        seen["plan"] = plan
        kwargs.pop("transport", None)
        return await real(plan, transport=boom, **kwargs)

    monkeypatch.setattr(svc, "_execute_plan", spy)
    r = await client.post(_BASE + f"/performance-cases/{cid}/run", headers=h,
                          json={"project_id": pid, "case_id": cid})
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["status"] == "queued"  # 异步受理：先 queued
    # spy 在 inline 任务里被调 ⇒ 轮询到终态再断言 seen 与真表指标
    run = await _wait_perf_terminal(session, out["run_id"])
    assert seen["plan"].pools[0].on_sample_error == "continue"
    assert run.failed == run.total_requests > 1  # continue 打满窗口，列值没漏进来
    assert run.error == 0 and run.status == "error"  # success==0 → 整体 error
