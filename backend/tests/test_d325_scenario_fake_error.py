"""D325 场景引擎腿：误报判定接进 step_graph 执行链之后的四条口径。

`tests/test_d325_fake_error_loop.py` 钉的是**接口域**（api_debug 一条请求）的四段闭环。
这份文件钉的是场景引擎那一侧——改动前那里同时存在三种互相矛盾的口径（运行结论认误报、
fail_fast 把它当失败停掉后续步骤、容器归并成 fail），只补一处就会留下「同一次执行两种
说法」。钉住的四条：

① 判定真的接进了执行链：规则命中 + 环境开 `higher_than_error` ⇒ **步骤** fake_error
   （带 detail.fake_error 依据）⇒ **运行** fake_error ⇒ 列表可筛 + `last_run_status` 回写。
   反向：环境没开判定 ⇒ 同一条响应照旧 failed（否则规则库随便一行就静默免掉真实故障）。
② **误报不触发 fail_fast**（`shared.fake_error.STEP_NOT_FAILING`）：免罪的语义是「这次
   不追究」，把它当失败停掉后续步骤＝用一条已知问题把整条链判死刑。正对照＝撤掉规则后
   同一步判 fail 才真的把 s2 变成 skip（否则②会被「s2 本来就跑不到」演成绿色）。
③ **容器自成一层**（`handlers._worst`）：group 里有误报步 ⇒ group 落 fake_error。回落
   pass＝把已知问题演成全绿；归并成 fail＝规则库白配（`_top_status` 随后当真实故障）。
④ **真失败压过误报**：同一次运行既有真断言失败又有误报命中 ⇒ 结论 failed。一条规则能把
   真实故障免成「已知问题」，这是误报最危险的用法，优先级必须有门。

另加同源口径：`higher_than_success` 在场景侧读 `_send` 的**通过腿**（接口域另有调用点）；
规则库预取「环境没开一次都不查、开了则一次 run 一次」；`_pass_rates` 分子分母都不含
fake_error；debug 命中照样标误报但不回写「最近结果」（T11 裁定① × TERMINAL 新增 fake_error）。

手法沿用 test_scenario_run：inline 档 + fakeredis 全局 bus + set_debug_transport 注内存靶。
"""
from __future__ import annotations

import asyncio
import time

import pytest
from fakeredis import FakeAsyncRedis
from fastapi import FastAPI
from httpx import ASGITransport
from sqlalchemy import func, select

from app.core.eventbus import init_bus
from app.modules.execution.models import RunEvent, RunRecord, RunStepResult

_BASE = "/api/v1"

# 一份「业务失败但平台认定已知」的响应 + 一份干净响应。规则正文只出现在前者里，
# 后者必须**不含**它：容器/优先级那两条要靠「同一批步骤里有命中步也有不命中步」才有区分度。
FLAKY_DOC = {"payload": {"code": "ORDER_FAILED", "msg": "下游超时"}}
OK_DOC = {"payload": {"code": "SUCCESS", "msg": "ok"}}
FLAKY_PATTERN = "ORDER_FAILED"

target = FastAPI()
_hits: list[str] = []


@target.get("/flaky")
async def flaky():
    _hits.append("flaky")
    return FLAKY_DOC


@target.get("/ok")
async def ok():
    _hits.append("ok")
    return OK_DOC


TR = ASGITransport(app=target)
BASE = "http://tp-target"


@pytest.fixture(autouse=True)
def _reset_hits():
    _hits.clear()
    yield
    _hits.clear()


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


def _graph(*nodes):
    return {"version": 1, "nodes": list(nodes)}


def _node(key, kind, *, config=None, children=None, **extra):
    n = {"key": key, "kind": kind, "name": key, "ref": None,
         "config": config or {}, "children": children or []}
    n.update(extra)
    return n


def _step(key, path, *, expected):
    return _node(key, "http_direct", config={
        "url": BASE + path, "method": "GET",
        "assertions": [{"type": "json_path_equals", "path": "$.payload.code",
                        "expected": expected}]})


def _hit_fail(key):
    """跑 /flaky 且断言要求 SUCCESS ⇒ 断言不过（passed=False），但响应命中规则。

    这正是误报免罪的对象：业务失败、平台认定已知。
    """
    return _step(key, "/flaky", expected="SUCCESS")


def _hit_pass(key):
    """跑 /flaky 且断言就要求 ORDER_FAILED ⇒ 该步**通过**且响应命中规则。

    `higher_than_success` 那条腿只有这种形状才测得出来（失败腿读的是另一条开关）。
    """
    return _step(key, "/flaky", expected="ORDER_FAILED")


def _clean_pass(key):
    """跑 /ok：不命中规则、断言通过 ⇒ 无论开关怎么配都是 pass。"""
    return _step(key, "/ok", expected="SUCCESS")


def _real_fail(key):
    """跑 /ok 但断言要求一个永远不出现的值 ⇒ 真失败且不命中规则（不命中＝无从免罪）。"""
    return _step(key, "/ok", expected="NEVER_MATCHES")


async def _setup(client, make_user, tag, *, graph=None, fe=None, **scen_kw):
    """项目 + 环境 + 场景（场景绑该环境）。

    `fe=None` 表示环境压根不写 fake_error 段＝误报功能上线前的旧环境（走缺省 enabled=False）。
    误报开关挂在**场景自己的 env_id** 上：`_run_claimed` 用 `scen.env_id` 解析环境层，
    run 行上的 env_id 覆写目前没有传进引擎（缺口登记在本文件末尾
    `test_run_env_override_reaches_the_engine`）。
    """
    _, h = await make_user("d325s" + tag, admin=True)
    pid = (await client.post(_BASE + "/projects", json={"name": "d325sp" + tag},
                             headers=h)).json()["id"]
    cfg: dict = {}
    if fe is not None:
        cfg["fake_error"] = fe
    env_id = (await client.post(_BASE + "/envs", json={
        "project_id": pid, "name": "环境" + tag, "config": cfg}, headers=h)).json()["id"]
    g = graph if graph is not None else _graph(_hit_fail("s1"))
    sid = (await client.post(_BASE + "/scenarios", headers=h, json={
        "project_id": pid, "name": "场景" + tag, "step_graph": g,
        "env_id": env_id, **scen_kw})).json()["id"]
    return h, pid, sid, env_id


async def _rule(client, h, pid, *, name="已知下游超时", pattern=FLAKY_PATTERN,
                subject="body", match_type="contains", enabled=True) -> str:
    r = await client.post(_BASE + "/fake-errors", json={
        "project_id": pid, "name": name, "pattern": pattern, "subject": subject,
        "match_type": match_type, "enabled": enabled}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _run(client, h, pid, sid, *, debug_graph=None) -> str:
    tail = "debug" if debug_graph is not None else "run"
    body = {"project_id": pid} if debug_graph is None else {
        "project_id": pid, "graph": debug_graph}
    r = await client.post(_BASE + f"/scenarios/{sid}/{tail}", json=body, headers=h)
    assert r.status_code == 200, r.text
    return r.json()["run_id"]


async def _replace_graph(client, h, pid, sid, graph) -> None:
    cur = await _scenario(client, h, pid, sid)
    r = await client.patch(_BASE + f"/scenarios/{sid}", json={
        "project_id": pid, "version": cur["version"], "step_graph": graph}, headers=h)
    assert r.status_code == 200, r.text


async def _patch_env(client, h, pid, env_id, fe) -> None:
    r = await client.patch(_BASE + f"/envs/{env_id}", json={
        "project_id": pid, "config": {"fake_error": fe}}, headers=h)
    assert r.status_code == 200, r.text


async def _wait_terminal(session, run_id, timeout=20.0):
    """与 T9/T11/T20b 同法：终态 + run_end 事件都到位才算完。

    终态词表必须含 fake_error：D325 之后它是终态（orchestration.TERMINAL）。漏了这里，
    轮询会把一次误报执行等到超时，报错写成「未在 20s 内进入终态：fake_error」——看着像
    执行坏了，其实是这条等待函数的词表旧了（本文件第一版就踩在这）。
    """
    t0 = time.perf_counter()
    while True:
        await session.rollback()
        rec = await session.get(RunRecord, run_id)
        await session.refresh(rec)
        if rec.status in ("passed", "failed", "error", "cancelled", "fake_error"):
            n = await session.scalar(select(func.count()).select_from(RunEvent)
                                     .where(RunEvent.run_id == run_id,
                                            RunEvent.type == "run_end"))
            if n:
                return rec
        if time.perf_counter() - t0 > timeout:
            raise AssertionError("run 未在 " + str(timeout) + "s 内进入终态+run_end："
                                 + rec.status)
        await asyncio.sleep(0.05)


async def _rows(session, run_id) -> dict[str, RunStepResult]:
    """按 step_key 取步骤行（含 detail）。

    刻意**不**先 rollback：rollback 会过期会话里全部实例，之后读 `_wait_terminal` 返回的
    rec.stats / rec.summary_graph 就是在同步上下文里补 IO（MissingGreenlet）。步骤行在
    run_end 事件之前就已 commit，而 `_wait_terminal` 最后一轮的事务快照晚于它，读得到。
    """
    rs = (await session.execute(select(RunStepResult)
                                .where(RunStepResult.run_id == run_id))).scalars().all()
    return {str(r.step_key): r for r in rs}


def _summary_node(rec, key, _nodes=None):
    """summary_graph 里按 key 取节点（递归：容器子步骤也在树上）——步骤 message 的家。

    RunStepResult 没有 message 列，每步的话术只存在这里（报告页读的也是这里）。
    """
    nodes = _nodes if _nodes is not None else (rec.summary_graph or {}).get("nodes") or []
    for n in nodes:
        if str(n.get("key") or "") == key:
            return n
        hit = _summary_node(rec, key, n.get("children") or [])
        if hit is not None:
            return hit
    return None


async def _scenario(client, h, pid, sid):
    r = await client.get(_BASE + f"/scenarios/{sid}", params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _wait_last_run(session, client, h, pid, sid, timeout=40.0):
    """等「最近结果」回写到到位为止，返回它（超时则给最后一次读到的值让断言去红）。

    `_run_claimed` 刻意把冗余列回写排在 run_end **之后**（先让 SSE 消费方拿到终态），
    所以 `_wait_terminal` 返回时这一列可能还是旧值——直接读会在满载下随机红（本仓
    test_scenario_run.py:163 记过同一条教训）。

    **每轮先 rollback**（同 test_scenario_run.py:165）：`app` 夹具把 `get_db` 覆写成测试
    自己的 session，HTTP 读与测试代码共用同一根连接、同一个事务，而库是 REPEATABLE-READ
    ——快照在事务首次 SELECT 就定死，此后每轮只会被同一份旧快照答同一个 None。实测（另开
    连接 commit 后再经 client 读）：不 rollback 读不到，rollback 后立刻读到。
    换句话说「HTTP 请求 = 新事务」在这个夹具里不成立，轮询前必须自己结束事务。

    40s 不是随手写的宽裕：并行会话在同一台 MySQL 上跑 alembic（实测撞见过 0068→0069 夹在
    本文件执行中途），DDL 一起把回写那次 commit 挤到 10s 之外，于是 `None == 'error'` 随机红。
    轮询到位即返回，所以放宽上限只在真出事时才花钱；断言仍钉精确值，不放过写错的状态。
    """
    t0 = time.perf_counter()
    while True:
        await session.rollback()
        got = (await _scenario(client, h, pid, sid))["last_run_status"]
        if got is not None or time.perf_counter() - t0 > timeout:
            return got
        await asyncio.sleep(0.05)


async def _last_run_stays(session, client, h, pid, sid, want, *, window=0.6):
    """负向等待：把窗口跑满，任何一轮读到别的值就红。

    「debug 不许回写」这类负断言只读一次是假绿：回写排在 run_end 之后，单次读取很可能
    只是没赶上——红不了不是因为守卫在，而是因为读得早。所以正断言等它出现
    （`_wait_last_run`），负断言等它别出现。

    同样**每轮先 rollback**：不结束事务的话，整窗口都冻在同一份快照里，无论回写有没有
    发生都只会重复读到同一个值——负断言就变成结构上不可能红的空转。
    """
    t0 = time.perf_counter()
    while True:
        await session.rollback()
        got = (await _scenario(client, h, pid, sid))["last_run_status"]
        assert got == want, "「最近结果」不该是 " + str(got) + "（期望 " + str(want) + "）"
        if time.perf_counter() - t0 > window:
            return got
        await asyncio.sleep(0.05)


async def _runs(client, h, pid, **params):
    r = await client.get(_BASE + "/runs", params={"project_id": pid, **params}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()["items"]


# —— ① 判定接进执行链：步骤 + 依据 + 运行 + 计数 + 可筛 + 回写 ——————————


async def test_hit_marks_step_and_run_fake_error(session, client, make_user,
                                                 fake_bus) -> None:
    h, pid, sid, _env = await _setup(client, make_user, "A",
                                     fe={"enabled": True, "higher_than_error": True})
    rid = await _rule(client, h, pid)
    run_id = await _run(client, h, pid, sid)
    rec = await _wait_terminal(session, run_id)
    assert rec.status == "fake_error"
    rows = await _rows(session, run_id)
    assert rows["s1"].status == "fake_error"
    # 依据随步骤落库：只有一个状态字回答不了「凭哪条规则免的罪」
    fe = rows["s1"].detail["fake_error"]
    assert fe["rule_ids"] == [rid] and fe["rule_names"] == ["已知下游超时"]
    assert fe["subjects"] == ["body"]
    ev = [a for a in rows["s1"].detail["assertions"] if a.get("scope") == "fake_error"]
    assert len(ev) == 1 and ev[0]["passed"] is True
    assert "已知下游超时" in ev[0]["expected"]
    assert ev[0]["actual"] == "响应体（包含）"  # 主体轴 × 条件轴都上屏（中文标签）
    assert "命中误报规则：已知下游超时" in str(
        (_summary_node(rec, "s1") or {}).get("result", {}).get("message") or "")
    # 步骤计数与运行结论同源（不是「一个误报步 + 一个 passed 运行」）
    assert (rec.stats["fake_error"], rec.stats["pass"], rec.stats["fail"],
            rec.stats["total"]) == (1, 0, 0, 1)
    # 结果态可筛：筛得出，且不误收 failed（这一步断言真没过，按「非通过」筛就露馅）
    got = await _runs(client, h, pid, status="fake_error")
    assert [i["id"] for i in got] == [run_id]
    assert await _runs(client, h, pid, status="failed") == []
    # 列表页「最近结果」的冗余列跟着回写（漏在 TERMINAL 之外时这一段整段跳过）
    assert await _wait_last_run(session, client, h, pid, sid) == "fake_error"


async def test_switch_off_leaves_the_same_run_failed(session, client, make_user,
                                                     fake_bus) -> None:
    """①的反向安全带：规则在库里、环境没开判定 ⇒ 一切照旧（缺省段与显式 false 一样）。"""
    for tag, fe in (("B1", None), ("B2", {"enabled": False, "higher_than_error": True})):
        h, pid, sid, _env = await _setup(client, make_user, tag, fe=fe)
        await _rule(client, h, pid)
        run_id = await _run(client, h, pid, sid)
        rec = await _wait_terminal(session, run_id)
        assert rec.status == "failed", tag
        assert (await _rows(session, run_id))["s1"].status == "fail", tag
        assert await _wait_last_run(session, client, h, pid, sid) == "failed", tag
        assert await _runs(client, h, pid, status="fake_error") == []


async def test_hit_with_higher_than_error_off_stays_failed(session, client, make_user,
                                                           fake_bus) -> None:
    """两条环境门是真的门：开判定但没开「断言失败时置误报」⇒ 同一步照旧 fail。

    正向对照在同一条用例里（改环境后再跑一次就变 fake_error），证明前半段不是因为
    规则压根没命中才绿。
    """
    h, pid, sid, env_id = await _setup(client, make_user, "C",
                                       fe={"enabled": True, "higher_than_error": False})
    await _rule(client, h, pid)
    run1 = await _run(client, h, pid, sid)
    assert (await _wait_terminal(session, run1)).status == "failed"
    assert (await _rows(session, run1))["s1"].status == "fail"

    await _patch_env(client, h, pid, env_id, {"enabled": True, "higher_than_error": True})
    assert (await _wait_terminal(session, await _run(client, h, pid, sid))).status == "fake_error"


async def test_higher_than_success_marks_a_passing_step(session, client, make_user,
                                                        fake_bus) -> None:
    """`higher_than_success` 在场景侧读的是 `_send` 的**通过腿**（接口域另有调用点）。

    这一步断言与响应一致（本来 pass）且响应命中规则：开关开 ⇒ 该步与运行都 fake_error。
    前后两跑只差这一个布尔——漏读时这条开关画在设置页上却不改变任何行为（假控件）。
    """
    g = _graph(_hit_pass("s1"))
    h, pid, sid, _env = await _setup(client, make_user, "D", graph=g, fe={
        "enabled": True, "higher_than_error": True, "higher_than_success": False})
    await _rule(client, h, pid)
    assert (await _wait_terminal(session, await _run(client, h, pid, sid))).status == "passed"

    await _patch_env(client, h, pid, _env, {
        "enabled": True, "higher_than_error": True, "higher_than_success": True})
    run_id = await _run(client, h, pid, sid)
    assert (await _wait_terminal(session, run_id)).status == "fake_error"
    rows = await _rows(session, run_id)
    assert rows["s1"].status == "fake_error"
    assert rows["s1"].detail["fake_error"]["rule_names"] == ["已知下游超时"]


# —— ② 误报不触发 fail_fast ——————————————————


async def test_fake_error_does_not_stop_fail_fast(session, client, make_user,
                                                  fake_bus) -> None:
    """②：误报步之后 s2 照跑，而且请求真的发出去了（不是「没被 skip」的空洞）。

    口径来源是 MS 的落点差集：它把误报判在结果转换处（`ResultConversionUtil`），不在步骤
    循环里 ⇒ 循环语义不受影响；我们接在 `_send` 的结论上，就更要把「不追究」与「失败」
    分开，否则免罪一步、连带判死刑一串。
    """
    g = _graph(_hit_fail("s1"), _clean_pass("s2"))
    h, pid, sid, _env = await _setup(client, make_user, "E", graph=g, fail_fast=True,
                                     fe={"enabled": True, "higher_than_error": True})
    await _rule(client, h, pid)
    rec = await _wait_terminal(session, await _run(client, h, pid, sid))
    rows = await _rows(session, rec.id)
    assert rows["s1"].status == "fake_error"
    assert rows["s2"].status == "pass", "误报把后续步骤一起判死了（fail_fast 误读误报）"
    assert (_summary_node(rec, "s2") or {}).get("result", {}).get("status") == "pass"
    assert (rec.stats["fake_error"], rec.stats["pass"], rec.stats["fail"],
            rec.stats["skip"]) == (1, 1, 0, 0)
    assert rec.status == "fake_error"
    assert _hits == ["flaky", "ok"], "s2 的请求没真的发出去"


async def test_real_failure_still_stops_fail_fast(session, client, make_user,
                                                  fake_bus) -> None:
    """②的正对照：同一张图、同一个 fail_fast，只是库里没有规则 ⇒ fail 真的截断链条。

    没有这条，上一条可能被「s2 本来就跑不到」演成绿色；也正对照证明 fail_fast 自身的
    截断能力没被这次改动削弱。
    """
    g = _graph(_hit_fail("s1"), _clean_pass("s2"))
    h, pid, sid, _env = await _setup(client, make_user, "F", graph=g, fail_fast=True,
                                     fe={"enabled": True, "higher_than_error": True})
    rec = await _wait_terminal(session, await _run(client, h, pid, sid))  # 不建规则
    rows = await _rows(session, rec.id)
    assert rows["s1"].status == "fail"
    assert rows["s2"].status == "skip", "fail_fast 的截断能力本身也坏了（不止误报口径）"
    assert "fail_fast" in str(rows["s2"].detail.get("error") or "")
    assert rec.status == "failed"
    assert _hits == ["flaky"], "fail_fast 截断之后 s2 还发了请求"


# —— ③ 容器自成一层 / ④ 真失败压过误报 ——————————————————


async def test_group_rolls_up_to_fake_error(session, client, make_user,
                                            fake_bus) -> None:
    """③：group 里有误报步 + 一个通过步 ⇒ group 落 fake_error（既不是 pass 也不是 fail）。"""
    g = _graph(_node("g1", "group", children=[_hit_fail("g1.a"), _clean_pass("g1.b")]))
    h, pid, sid, _env = await _setup(client, make_user, "G", graph=g,
                                     fe={"enabled": True, "higher_than_error": True})
    await _rule(client, h, pid)
    rec = await _wait_terminal(session, await _run(client, h, pid, sid))
    rows = await _rows(session, rec.id)
    assert rows["g1.a"].status == "fake_error" and rows["g1.b"].status == "pass"
    assert rows["g1"].status == "fake_error", "容器把误报塌成了 pass 或 fail"
    assert rows["g1.a"].parent_step_key == "g1"
    assert rec.status == "fake_error"
    # stats 只算顶层节点（既有口径），容器不重复计数
    assert (rec.stats["total"], rec.stats["fake_error"], rec.stats["pass"]) == (1, 1, 0)


async def test_real_failure_beats_fake_error(session, client, make_user,
                                             fake_bus) -> None:
    """④：同一次运行既有真断言失败又有误报 ⇒ 结论是 failed，回写也跟着结论走。"""
    g = _graph(_hit_fail("a"), _real_fail("b"))
    h, pid, sid, _env = await _setup(client, make_user, "H", graph=g, fail_fast=False,
                                     fe={"enabled": True, "higher_than_error": True})
    await _rule(client, h, pid)
    rec = await _wait_terminal(session, await _run(client, h, pid, sid))
    rows = await _rows(session, rec.id)
    assert rows["a"].status == "fake_error" and rows["b"].status == "fail"
    assert rec.status == "failed", "误报把真实故障免成了「已知问题」"
    assert (rec.stats["fake_error"], rec.stats["fail"]) == (1, 1)
    assert await _wait_last_run(session, client, h, pid, sid) == "failed"


async def test_group_message_does_not_name_a_forgiven_step(session, client, make_user,
                                                           fake_bus) -> None:
    """容器话术里「谁没通过」的名单不含误报步（`handlers._named_failure` 同一条腿）。

    归并状态修好、话术没修，报告里会长这样：状态「误报」＋ 说明「第 1 个子步骤 g1.a
    未通过（fake_error）」——同一行自己否认自己。正对照（真失败步）保证 message 不是
    压根没写（否则前一条负断言是恒绿的空话）。
    """
    g = _graph(_node("g1", "group", children=[_hit_fail("g1.a"), _clean_pass("g1.b")]))
    h, pid, sid, _env = await _setup(client, make_user, "O", graph=g,
                                     fe={"enabled": True, "higher_than_error": True})
    await _rule(client, h, pid)
    rec = await _wait_terminal(session, await _run(client, h, pid, sid))
    msg = str((_summary_node(rec, "g1") or {}).get("result", {}).get("message") or "")
    assert msg.startswith("分组内 2 步串行执行"), msg  # 话术确实写到了，负断言才有意义
    assert "未通过" not in msg, "误报步被点名叫成「未通过」：" + msg

    await _replace_graph(client, h, pid, sid,
                         _graph(_node("g2", "group", children=[_clean_pass("g2.a"),
                                                               _real_fail("g2.b")])))
    rec2 = await _wait_terminal(session, await _run(client, h, pid, sid))
    msg2 = str((_summary_node(rec2, "g2") or {}).get("result", {}).get("message") or "")
    assert "第 2 个子步骤 g2.b 未通过（fail）" in msg2, "真失败也不点名了＝话术整段坏掉"


# —— error 不给免罪（判定点的位置） ——————————————————


async def test_unreachable_target_is_never_forgiven(session, client, make_user,
                                                    fake_bus) -> None:
    """请求根本没发出去 ⇒ error，误报规则不得插手（`_send` 里判定点在 error return 之后）。

    规则刻意用 `subject=any` + `not_contains`：没有响应时 `any` 拼出空串，
    `"ORDER_FAILED" not in ""` 为真——**这种形状在没有响应时会命中**，才配当位置守卫的
    试金石。用 body+contains 写这条，把判定点挪到 error return 之前也不改任何行为，
    测试就成了摆设（变异 ⑨ 实测证明过）。
    """
    import httpx

    from app.modules.scenario.services import set_debug_transport

    def boom(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused")

    h, pid, sid, _env = await _setup(client, make_user, "P",
                                     fe={"enabled": True, "higher_than_error": True})
    await _rule(client, h, pid, name="任意段里没有下游超时字样", subject="any",
                match_type="not_contains")
    set_debug_transport(lambda: httpx.MockTransport(boom))
    rec = await _wait_terminal(session, await _run(client, h, pid, sid))
    assert rec.status == "error"
    rows = await _rows(session, rec.id)
    assert rows["s1"].status == "error"
    # detail.error 存的是执行核的原始错误，「请求失败：」前缀在步骤话术里（summary_graph）
    assert "ConnectError" in str(rows["s1"].detail.get("error") or "")
    assert "请求失败" in str((_summary_node(rec, "s1") or {}).get("result", {}).get("message"))
    assert "fake_error" not in (rows["s1"].detail or {})
    assert await _wait_last_run(session, client, h, pid, sid) == "error"

    # 正对照一：同一条规则打到含该字样的真响应上**不该**免罪（not_contains 不命中）
    set_debug_transport(lambda: TR)
    rec2 = await _wait_terminal(session, await _run(client, h, pid, sid))
    assert rec2.status == "failed", "not_contains 对 /flaky 居然命中＝规则本身失效"
    # 正对照二：同一规则打到不含该字样的响应上就该免罪（守卫没把功能一起焊死）
    await _replace_graph(client, h, pid, sid, _graph(_real_fail("s1")))  # /ok + 断言不过
    assert (await _wait_terminal(session, await _run(client, h, pid, sid))).status == "fake_error"


# —— 规则库预取接缝 / 通过率 / debug ——————————————————


async def test_rules_are_fetched_zero_times_when_the_switch_is_off(
        session, client, make_user, fake_bus, monkeypatch) -> None:
    """环境没开判定 ⇒ 一次库往返都不发；开了 ⇒ 一次 run 恰好一次（逐请求在内存里比）。

    正向对照保证这条不是因为压根没走到那个函数才绿。
    """
    from app.core.registry import REGISTRY

    spec = REGISTRY.get("fake_error_rules")
    assert spec is not None
    real = spec.handler
    seen: list[str] = []

    async def counting(payload, ctx):
        seen.append(payload.project_id)
        return await real(payload, ctx)

    monkeypatch.setattr(spec, "handler", counting)
    h, pid, sid, _env = await _setup(client, make_user, "I", fe={"enabled": False})
    await _rule(client, h, pid)
    await _wait_terminal(session, await _run(client, h, pid, sid))
    assert seen == [], "开关关着还查规则库（默认关闭时每次执行白付一趟查询）"

    h2, pid2, sid2, _e2 = await _setup(client, make_user, "J",
                                       fe={"enabled": True, "higher_than_error": True})
    await _rule(client, h2, pid2)
    await _rule(client, h2, pid2, name="第二条", pattern="OTHER_CODE")
    seen.clear()
    await _wait_terminal(session, await _run(client, h2, pid2, sid2))
    assert seen == [pid2], "规则库不是一次 run 一次，而是每步一次（净退化）"


async def test_pass_rate_excludes_fake_error_from_both_axes(session, client, make_user,
                                                            fake_bus) -> None:
    """`_pass_rates`：1 通过 + 1 真失败 + 1 误报 ⇒ 0.5。

    刻意用三种不对称状态凑一个分母，让「误报进分母」「误报进分子」两种错法各自落到
    不同的数（都不是 0.5，也不会互相掩盖）：
    - 都不进（本仓口径）：1/2 = 0.5；
    - 进分母：1/3 ≈ 0.3333（用已知故障压低通过率）；
    - 既进分子又进分母：2/3 ≈ 0.6667（谎报通过）。
    """
    h, pid, sid, _env = await _setup(client, make_user, "K",
                                     fe={"enabled": True, "higher_than_error": True})
    await _rule(client, h, pid)
    for graph, want in ((_graph(_hit_fail("s1")), "fake_error"),
                        (_graph(_real_fail("s1")), "failed"),
                        (_graph(_clean_pass("s1")), "passed")):
        await _replace_graph(client, h, pid, sid, graph)
        rec = await _wait_terminal(session, await _run(client, h, pid, sid))
        assert rec.status == want, want
    assert await _runs(client, h, pid, status="fake_error") != []
    lst = (await client.get(_BASE + "/scenarios", params={"project_id": pid},
                            headers=h)).json()["items"]
    assert [i["pass_rate"] for i in lst if i["id"] == sid] == [0.5]


async def test_only_fake_error_runs_have_no_pass_rate(session, client, make_user,
                                                      fake_bus) -> None:
    """只有误报运行的场景：通过率是 None（无终态可算），不是 0 也不是 1。

    0 会谎称「跑过且全挂」，1 会谎称「全过」——分母为空时唯一诚实的答案是没有这个数。
    """
    h, pid, sid, _env = await _setup(client, make_user, "M",
                                     fe={"enabled": True, "higher_than_error": True})
    await _rule(client, h, pid)
    assert (await _wait_terminal(session, await _run(client, h, pid, sid))).status == "fake_error"
    lst = (await client.get(_BASE + "/scenarios", params={"project_id": pid},
                            headers=h)).json()["items"]
    assert [i["pass_rate"] for i in lst if i["id"] == sid] == [None]


async def test_debug_hit_marks_fake_error_without_touching_last_run(
        session, client, make_user, fake_bus) -> None:
    """debug 也判误报，但「最近结果」只认真执行（T11 裁定① × TERMINAL 新增 fake_error）。

    两个方向各挡一种塌法：误报漏在 TERMINAL 之外 ⇒ 真执行的回写整段跳过（列表停在旧结论）；
    debug 的回写守卫漏了新终态 ⇒ 一次调试顶掉最近一次真执行的结论。
    """
    h, pid, sid, _env = await _setup(client, make_user, "L",
                                     fe={"enabled": True, "higher_than_error": True})
    await _rule(client, h, pid)
    # ① debug 命中：标误报 + 图快照自包含，且此时「最近结果」仍为空
    dbg = await _run(client, h, pid, sid, debug_graph=_graph(_hit_fail("d1")))
    rec = await _wait_terminal(session, dbg)
    assert rec.status == "fake_error" and rec.trigger == "debug"
    assert (await _rows(session, dbg))["d1"].status == "fake_error"
    assert rec.request_snapshot["graph"]["nodes"][0]["key"] == "d1"
    assert await _last_run_stays(session, client, h, pid, sid, None) is None
    # ② 真执行命中：回写 fake_error（漏在 TERMINAL 之外时这里会留在上一步的空值）
    man = await _wait_terminal(session, await _run(client, h, pid, sid))
    assert man.status == "fake_error" and man.trigger == "manual"
    assert await _wait_last_run(session, client, h, pid, sid) == "fake_error"
    # ③ 再来一次 debug 且结论**不同**（passed）：不得顶掉上一步的最近结果
    dbg2 = await _run(client, h, pid, sid, debug_graph=_graph(_clean_pass("d2")))
    assert (await _wait_terminal(session, dbg2)).status == "passed"
    assert await _last_run_stays(session, client, h, pid, sid, "fake_error") == "fake_error"


async def test_run_env_override_reaches_the_engine(session, client, make_user,
                                                   fake_bus) -> None:
    """已登记的缺口：`POST /scenarios/{id}/run` 的 env_id 覆写目前到不了执行引擎。

    `scenario_run` 把 `payload.env_id or s.env_id` 写进 run 行（schema 注释就是「选环境跑：
    给了就覆写」），`_run_claimed` 却用 `scen.env_id` 解析环境层——覆写只在**入队前**解析
    env_name 时被读了一次。后果不止「跑错环境」：本文件的误报开关因此只能挂在场景自己的
    环境上（见 `_setup` docstring），挂在 run 行的环境上会静默不生效。

    现在钉的是**现状**（覆写不生效），不是承诺——留这条是为了让「修它」变成一个有红可看的
    决定，而不是等人忘记。修好时这条会红，届时把断言换成反向（B 环境开判定 ⇒ fake_error）。
    """
    h, pid, sid, env_a = await _setup(client, make_user, "N", fe=None)  # 场景绑 A：不判定
    await _rule(client, h, pid)
    env_b = (await client.post(_BASE + "/envs", json={
        "project_id": pid, "name": "环境N-B",
        "config": {"fake_error": {"enabled": True, "higher_than_error": True}}},
        headers=h)).json()["id"]
    assert env_b != env_a
    r = await client.post(_BASE + f"/scenarios/{sid}/run",
                          json={"project_id": pid, "env_id": env_b}, headers=h)
    assert r.status_code == 200, r.text
    rec = await _wait_terminal(session, r.json()["run_id"])
    assert rec.env_id == env_b, "覆写连 run 行都没落上（那是另一个更靠前的洞）"
    assert rec.status == "failed", (
        "现状变了：覆写已能参与执行——把本用例改成断言 fake_error，并同步把误报开关的"
        "挂载点从 `_setup` 的场景环境换成 run 行环境")


# —— 兄弟循环两份实现不许各写一套口径 ————————————————————————————


def test_two_sibling_loops_share_the_same_not_failing_definition() -> None:
    """`runner._RunState.run_children` 与 `handlers.make_runner` 是同一契约的两份循环。

    生产路径只有 runner 那一侧（`make_runner` 是 handlers 侧的镜像，测试经
    `dispatch(run_children=make_runner(ctx))` 走它，见 test_engine_handlers.py:112）。
    镜像一旦自己抄回 `("pass", "skip")`，会同时坏两件事：测试验证的是一套口径、
    线上跑的是另一套（那种「测试绿着而行为错」比没测试更坏），而且以后有人拿
    make_runner 当现成容器接进生产就把旧口径带了回来。

    用源码扫描而不是跑两遍：跑两遍要为一侧另造整套落库接缝，而这里要钉的就是
    「同一枚举不许两端手写」这条形状本身。正对照 = 命中数必须恰好各 1，
    守卫整行被删/改名/复制成多份时扫描不会悄悄绿过去。
    """
    import re
    from pathlib import Path

    from app.modules.scenario import engine as _pkg

    eng = Path(_pkg.__file__).resolve().parent
    guard = re.compile(r"if stop_fast and not optional and out\.status not in ([^:]+):")
    seen: dict[str, list[str]] = {}
    for name in ("runner.py", "handlers.py"):
        text = (eng / name).read_text(encoding="utf-8")
        seen[name] = guard.findall(text)
        assert len(seen[name]) == 1, (
            name + " 的兄弟循环守卫命中 " + str(len(seen[name])) + " 次（应为 1）——"
            "守卫被删/改名/复制成多份，本用例的契约已失效，要跟着改而不是让它绿着")
        assert seen[name][0].strip() == "STEP_NOT_FAILING", (
            name + " 把「不算失败」写成了 " + seen[name][0].strip()
            + " ——这份枚举必须只从 shared.fake_error.STEP_NOT_FAILING 取一次（D325 的"
            "三态互相矛盾就是这么来的：运行结论认误报、fail_fast 当失败、容器归并成 fail）")
    assert seen["runner.py"] == seen["handlers.py"]
