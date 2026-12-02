"""D384：run 行的 env_id/env_name 是「出生时请求的环境」快照，**不参与执行**。

台账 §210.26.2 的 ①/② 二选一，本轮裁 **②**（出生快照、诚实读法）；①（让请求的环境
真去驱动引擎）＝ D326，仍开放、已被 test_d325_scenario_fake_error 的
`test_run_env_override_reaces_the_engine` 钉成「修好时这条会红」，不是本轮范围。

三腿各钉一件事（判别问句：哪条代码改了会让哪条红）：

1. `test_unforked_run_env_snapshot_equals_the_binding`
   无覆写时 run 行 env 快照 ＝ 场景当前绑定 ＝ 引擎实际读的那份（同源自洽，现状即真）。
2. `test_rerun_governs_by_current_binding_not_stale_snapshot`  （P2 判别腿）
   绑定 A → 跑一枪（rec1.env_id=A）→ 改绑 B → 从任务中心重跑 rec1 ⇒ 新 run 行 env_id
   **必须**＝ B（跟场景**当前**绑定走），而不是把 rec1 的旧快照 A 当覆写值再盖回去。
   把 taskcenter/services.py::task_rerun 的 `body` 改回 `"env_id": r.env_id` 这条红。
3. `test_engine_reads_the_binding_not_the_run_row`  （① 判别腿 / 引擎源不变式）
   引擎（orchestration.py）把 `scen.env_id` 交进 run_graph、且全文件**没有** `rec.env`
   ——run 行的 env 对执行是装饰。若有人按 ① 把引擎改成读 `rec.env_id`（＝D326 落地），
   这条会先红，提醒那是另一张卡的口径决定、要同步 D326 的钉子。
"""
from __future__ import annotations

import re
from pathlib import Path

import pytest

from app.modules.execution.models import RunRecord

_BASE = "/api/v1"
_ORCH = (Path(__file__).resolve().parents[1]
         / "app" / "modules" / "scenario" / "orchestration.py")


@pytest.fixture()
def fake_bus():
    """inline 档的 _amain 会 publish 事件；fakeredis 让测试不碰真 Redis。"""
    from fakeredis import FakeAsyncRedis

    from app.core.eventbus import init_bus

    return init_bus(client=FakeAsyncRedis(decode_responses=True))

# 与 test_d258 同款的最小可跑图：一个 set_var 步骤。执行结果不关心，只关心 run 行的 env。
_GRAPH = {"version": 1, "nodes": [
    {"key": "s1", "kind": "set_var", "name": "s1", "ref": None,
     "config": {"vars": {"a": "1"}}, "children": []}]}


async def _setup(client, make_user, tag: str):
    """项目 + 两个环境 A/B + 一个绑 A 的场景。返回 (h, pid, sid, env_a, env_b, ver)。"""
    _, h = await make_user("d384" + tag, admin=True)
    pid = (await client.post(_BASE + "/projects", json={"name": "d384p" + tag},
                             headers=h)).json()["id"]
    env_a = (await client.post(_BASE + "/envs", json={
        "project_id": pid, "name": "环境A-" + tag, "config": {}},
        headers=h)).json()["id"]
    env_b = (await client.post(_BASE + "/envs", json={
        "project_id": pid, "name": "环境B-" + tag, "config": {}},
        headers=h)).json()["id"]
    scen = (await client.post(_BASE + "/scenarios", json={
        "project_id": pid, "name": "场景-" + tag, "step_graph": _GRAPH,
        "env_id": env_a}, headers=h)).json()
    return h, pid, scen["id"], env_a, env_b, scen["version"]


async def _run_env(client, session, h, pid: str, sid: str, *, env_id=None) -> RunRecord:
    body = {"project_id": pid}
    if env_id is not None:
        body["env_id"] = env_id
    r = await client.post(_BASE + f"/scenarios/{sid}/run", json=body, headers=h)
    assert r.status_code == 200, r.text
    rid = r.json()["run_id"]
    await session.rollback()  # enqueue 已 commit 新行；回滚本会话才能看到
    row = await session.get(RunRecord, rid)
    assert row is not None
    return row


async def test_unforked_run_env_snapshot_equals_the_binding(client, session,
                                                            make_user, fake_bus) -> None:
    h, pid, sid, env_a, _, _ = await _setup(client, make_user, "u")
    rec = await _run_env(client, session, h, pid, sid)  # 不覆写 ⇒ 跟绑定走
    assert rec.env_id == env_a, "无覆写时 run 行 env 快照应当等于场景绑定（同源）"


async def test_rerun_governs_by_current_binding_not_stale_snapshot(
        client, session, make_user, fake_bus) -> None:
    h, pid, sid, env_a, env_b, ver = await _setup(client, make_user, "r")
    rec1 = await _run_env(client, session, h, pid, sid)
    assert rec1.env_id == env_a, "前置：首次跑跟着绑定 A 走（同源基线）"

    # 改绑到 B（乐观锁要带当前 version + env_set 显式声明改绑）
    p = await client.patch(_BASE + f"/scenarios/{sid}", json={
        "project_id": pid, "version": ver, "env_id": env_b, "env_set": True}, headers=h)
    assert p.status_code == 200, p.text
    assert p.json()["env_id"] == env_b

    # 从任务中心重跑 rec1：应跟场景**当前**绑定 B 走，而不是把 rec1 的旧快照 A 盖回去。
    # （bug 形态是 taskcenter/services.py:261 把 r.env_id 塞进 body——但本模块的表名反射投影
    #  RUN 只列 env_name、没有 env_id，`r.env_id` 在 core row 上抛 AttributeError ⇒ 整条 500；
    #  修好后重跑不带 env，scenario_run 缺省取 s.env_id，即场景当前绑定 B。）
    rr = await client.post(_BASE + f"/task-center/tasks/{rec1.id}/rerun",
                           json={"project_id": pid, "run_id": rec1.id}, headers=h)
    assert rr.status_code == 200, rr.text
    rec2 = await session.get(RunRecord, rr.json()["run_id"])
    assert rec2 is not None
    assert rec2.env_id == env_b, (
        "重跑应跟场景当前绑定 B 走；读到 A＝taskcenter 把旧 run 的 env 快照当覆写值转发了"
        "（D384② 撒谎源）")


def test_engine_reads_the_binding_not_the_run_row() -> None:
    """结构钉：引擎交进 run_graph 的是 scen.env_id（阳性对照）；rec.env* 全文件缺席。

    阴性断言配阳性对照——`scen.env_id` 在就证明这把尺在这个轴上活着，否则「rec.env 0
    命中」只是对尺子的假设（vacuous-assertion 规则 121 同形状）。
    """
    src = _ORCH.read_text(encoding="utf-8-sig")
    assert "scen.env_id" in src, "阳性对照：引擎必须读场景绑定（这条是它活着的证据）"
    assert re.search(r"rec\.env(?:_id|_name)?\b", src) is None, \
        "引擎读了 run 行的 env——那是 ①（D326）的口径，会让 test_d325 的重跑钉变绿/红"
