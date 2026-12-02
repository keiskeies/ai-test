"""D392 场景级数据驱动（CSV 数据集 N 趟循环）· 五腿消费测试（§210.61.22 项⑦）。

脚手架全复用 test_engine_runner 的现成件：
 - 内存靶：本文件**自带**一个「状态随 per-pass 变量变」的靶（/g），把 worst-of-N 与
   COUNTER×N 的判据落在**已验证**的 `http_direct`＋`status_code` 语义上（test_engine_runner
   判据据②/④ 同款），不赌 json_path `expected` 是否逐趟渲染（那一条没验过，不作判据地基）。
 - run_graph 驱动：`run_graph(session, project_id=…, run_id=…, graph=…, variables=…,
   transport=TR, bus=bus, actor=_actor_admin(), tree_dataset=…)`（tree_dataset＝本刀新增入参）。
 - 行键读法：`_rows(session, rid)` 返回 `{(step_key, row_no): 行}`（同 test_engine_runner:126-130）。
 - leg⑤ 观测通道：`rows[("step", pass_no)].vars_snapshot`（＝ `ctx.vars` 的 deepcopy，
   context.py:143-145）；COUNTER 活值走普通键、配置串走 `__ctr_` 预留键。

五腿（对应 §210.61.22 ⑦a 的 ①~⑤＋快照审计腿）：
 ① 零变化腿：不带 `tree_dataset` ⇒ 非 api_case 步落 `(step,0)`、stats 同今天（回归守卫）。
 ② N 趟行为腿：`tree_dataset` 3 行 ⇒ 非 api_case 步落 3 行 `(step,1)/(2)/(3)`（1-indexed），
   各行 `vars_snapshot` 的 per-pass 列不同。
 ③ worst-of-N 假绿捕获腿（本刀最关键）：造「第 1 趟 fail、末趟 pass」的图 ⇒ `rec.status=="failed"`；
   若实现错成「末趟 wins」，末趟 pass 会让 run 判 passed，本腿必红。同图反向「末趟 fail」也断 failed。
 ④ export→import 往返腿：`_kit` 建带 `tree_dataset` 的 Scenario，export→import 到第二项目，
   断目标场景 `tree_dataset` 原样在（丢一格＝None/缺键，红）；老导出（无该键）import 回不炸。
 ⑤ COUNTER×N 跨趟累计腿：`tree_dataset` 3 行＋`var_types` counter ⇒ 活值逐趟 1/2/3
   （`vars_snapshot["c"]`），`__ctr_c` 全程＝配置串 `"1:3:1:"` 不动。
 ⑥ 入队快照审计腿：带 `tree_dataset` 的 debug 入队后，`_run_claimed` 走**快照键**而非活行
   （＝ services.py:1401 快照 build 点那格的「写入→读取」自证，同 common_assertions 审计腿）。
"""
from __future__ import annotations

import pytest
from fakeredis import FakeAsyncRedis
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from httpx import ASGITransport
from sqlalchemy import select

from app.core.eventbus import EventBus
from app.modules.execution.models import RunRecord, RunStepResult
from app.modules.scenario.engine.runner import run_graph

# —— 内存靶：/g 的状态随 per-pass 的 `want` 值变（sentinel 行 ⇒ 500，其余 ⇒ 200）——

target = FastAPI()


@target.get("/g")
async def g(request: Request):
    want = request.headers.get("x-want", "")
    if want == "FAIL_ME":
        return JSONResponse({"state": want}, status_code=500)
    return JSONResponse({"state": want}, status_code=200)


TR = ASGITransport(app=target)
BASE = "http://tp-d392"


# —— 脚手架（照 test_engine_runner:67-84）——
# `bus` 是 test_engine_runner 模块本地 fixture（:82-84），不在 tests/conftest.py；
# 独立成文件的 test_d392 必须自己定义，否则 pytest「fixture 'bus' not found」收集即红。
@pytest.fixture()
def bus():
    return EventBus(FakeAsyncRedis(decode_responses=True))


# run_graph 的普通路径经 REGISTRY 取 env_resolve（runner.py:122）＋ fake_error_rules（:154）；
# REGISTRY 未装配 → env_resolve 未注册 500。test_engine_runner 靠 autouse 的 _boot_registry
# （:74-79，create_app()）给每条测试装配；本文件同款 autouse，否则 http_direct 腿全 error。
@pytest.fixture(autouse=True)
def _boot_registry():
    from app.main import create_app

    create_app()


def node(key, kind, *, config=None, ref=None, children=None, name=None, **extra):
    n = {"key": key, "kind": kind, "name": name or key, "ref": ref,
         "config": config or {}, "children": children or []}
    n.update(extra)
    return n


def hd(url, **kw):
    cfg = {"url": url, "method": "GET"}
    cfg.update(kw)
    return cfg


def _graph(*nodes):
    return {"version": 1, "nodes": list(nodes)}


def _actor_admin():
    return {"user_id": "t392-sys", "user_name": "t392-sys", "is_system_admin": True,
            "perms": {"*"}, "entry": "web"}


async def _mk_run(session, pid, rid):
    session.add(RunRecord(id=rid, project_id=pid, subject_type="scenario",
                          subject_id="sc-d392", subject_name="d392 测试", trigger="manual",
                          status="running"))
    await session.commit()


async def _rows(session, rid):
    rs = (await session.execute(
        select(RunStepResult).where(RunStepResult.run_id == rid)
        .order_by(RunStepResult.step_key, RunStepResult.row_no))).scalars().all()
    return {(r.step_key, r.row_no): r for r in rs}


# —— ① 零变化腿：不带 tree_dataset ⇒ 非 api_case 步落 (step,0)、stats 同今天 ——


async def test_zero_change_without_tree_dataset(session, conn, bus) -> None:
    await _mk_run(session, "p1", "r1")
    g = _graph(node("s1", "http_direct",
                    config=hd(f"{BASE}/g", headers=[["X-Want", "ok"]],
                              assertions=[{"type": "status_code", "expected": 200}])))
    stats = await run_graph(session, project_id="p1", run_id="r1", graph=g,
                            transport=TR, bus=bus, actor=_actor_admin())
    assert stats["status"] == "passed", stats
    rows = await _rows(session, "r1")
    assert ("s1", 0) in rows and rows[("s1", 0)].status == "pass", \
        f"无 tree_dataset 必须落 row_no=0（＝今天行为），实得 {list(rows)}"
    assert ("s1", 1) not in rows, "无 tree_dataset 不得出现 row_no>=1 的行"
    rec = await session.get(RunRecord, "r1")
    assert rec.status == "passed"


# —— ② N 趟行为腿：3 行 ⇒ (step,1/2/3)、各行 vars_snapshot 不同 ——


async def test_n_pass_expands_with_distinct_snapshots(session, conn, bus) -> None:
    await _mk_run(session, "p2", "r2")
    g = _graph(node("s1", "http_direct",
                    config=hd(f"{BASE}/g", headers=[["X-Want", "${want}"]],
                              assertions=[{"type": "status_code", "expected": 200}])))
    td = {"columns": ["want"], "rows": [["a"], ["b"], ["c"]]}
    stats = await run_graph(session, project_id="p2", run_id="r2", graph=g,
                            transport=TR, bus=bus, actor=_actor_admin(), tree_dataset=td)
    assert stats["status"] == "passed", stats
    rows = await _rows(session, "r2")
    got = [rows[(k, i)].vars_snapshot.get("want") for i, k in [(1, "s1"), (2, "s1"), (3, "s1")]]
    assert got == ["a", "b", "c"], f"3 趟 per-pass want 应 a/b/c（1-indexed row_no），实得 {got}"
    assert ("s1", 0) not in rows, "有 tree_dataset 时非 api_case 步不落 row_no=0"


# —— ③ worst-of-N 假绿捕获腿：第 1 趟 fail、末趟 pass ⇒ run=failed（末趟 wins 会误判 passed）——


async def test_worst_of_n_catches_early_pass_last_fail(session, conn, bus) -> None:
    await _mk_run(session, "p3", "r3")
    g = _graph(node("s1", "http_direct",
                    config=hd(f"{BASE}/g", headers=[["X-Want", "${want}"]],
                              assertions=[{"type": "status_code", "expected": 200}])))
    # want 序列：第 1 行 FAIL_ME（→500→status_code 200 断言 fail），第 2 行 ok（→200→pass）
    # ⇒ 末趟 pass、首趟 fail ⇒ last-pass-wins 会误判 passed；正确 worst-of-N 应 failed。
    td = {"columns": ["want"], "rows": [["FAIL_ME"], ["ok"]]}
    stats = await run_graph(session, project_id="p3", run_id="r3", graph=g,
                            transport=TR, bus=bus, actor=_actor_admin(), tree_dataset=td)
    rec = await session.get(RunRecord, "r3")
    assert rec.status == "failed", (
        f"首趟 fail＋末趟 pass 必须判 run=failed（末趟 wins 假绿会判 passed），实得 {rec.status}；"
        f"stats={stats}")
    assert stats["status"] == "failed"


# 反向：末趟 fail（首末都 fail）也断 failed（防「只在末趟取」的另一种错法）。
async def test_worst_of_n_last_pass_fails(session, conn, bus) -> None:
    await _mk_run(session, "p4", "r4")
    g = _graph(node("s1", "http_direct",
                    config=hd(f"{BASE}/g", headers=[["X-Want", "${want}"]],
                              assertions=[{"type": "status_code", "expected": 200}])))
    td = {"columns": ["want"], "rows": [["ok"], ["FAIL_ME"]]}
    stats = await run_graph(session, project_id="p4", run_id="r4", graph=g,
                            transport=TR, bus=bus, actor=_actor_admin(), tree_dataset=td)
    rec = await session.get(RunRecord, "r4")
    assert rec.status == "failed" and stats["status"] == "failed"


# —— ⑤ COUNTER×N 跨趟累计腿：活值 1/2/3、预留键 __ctr_c 全程不动 ——


async def test_counter_advances_across_passes(session, conn, bus) -> None:
    await _mk_run(session, "p5", "r5")
    g = _graph(node("s1", "http_direct",
                    config=hd(f"{BASE}/g", headers=[["X-Want", "ok"]],
                              assertions=[{"type": "status_code", "expected": 200}])))
    td = {"columns": ["want"], "rows": [["a"], ["b"], ["c"]]}
    # variables 里 seed：普通键 c 活值＝str(start=1)、预留键 __ctr_c＝"1:3:1:"（＝ expand_ctr_vars
    # 的产物，这里直接喂已 seed 的形态，钉「N 趟循环推进 c、__ctr_c 只读」）。
    stats = await run_graph(session, project_id="p5", run_id="r5", graph=g,
                            variables={"c": "1", "__ctr_c": "1:3:1:"},
                            transport=TR, bus=bus, actor=_actor_admin(), tree_dataset=td)
    assert stats["status"] == "passed", stats
    rows = await _rows(session, "r5")
    live = [rows[("s1", i)].vars_snapshot.get("c") for i in (1, 2, 3)]
    assert live == ["1", "2", "3"], \
        f"COUNTER 跨趟累计活值应 1/2/3（共享游标），实得 {live}（若 1/1/1＝每趟被 reset 抹掉的假绿）"
    # 预留键配置串全程不动（推进写活键、不碰 __ctr_）。
    for i in (1, 2, 3):
        assert rows[("s1", i)].vars_snapshot.get("__ctr_c") == "1:3:1:", \
            f"第 {i} 趟 __ctr_c 应保持配置串不动，实得 {rows[('s1', i)].vars_snapshot.get('__ctr_c')}"


# —— ④ export→import 往返腿（钉 ⑥b：不搬 tree_dataset ⇒ 导出丢数据集）——
# 需要 client/make_user 造真 Scenario（带 tree_dataset 列，本刀 0088 加列后才在 test DB 里），
# 故这条腿随 0088 迁移＋models 列落地后才真跑（今天缺列会 KeyError/列不存在＝本刀原子落的前置）。


async def test_export_import_roundtrips_tree_dataset(client, make_user) -> None:
    u, h = await make_user("t392x")
    pid = (await client.post("/api/v1/projects", json={"name": "d392e"},
                             headers=h)).json()["id"]
    td = {"columns": ["k", "v"], "rows": [["a", "1"], ["b", "2"]]}
    # 注：create body 带 `tree_dataset` 需要 `ScenarioCreateIn` 也声明该字段（第四格 schema，
    # 与 ⑥b 的 `ScenarioImportEntry` 同族＝「import 建模丢未声明键」的镜像，create 侧同理）。
    scid = (await client.post("/api/v1/scenarios", headers=h, json={
        "project_id": pid, "name": "d392场景", "step_graph": _graph(
            node("s1", "http_direct", config=hd(f"{BASE}/g"))),
        "tree_dataset": td})).json()["id"]
    # 真实路由：export `POST /scenario-export`→`ScenarioExportOut.scenarios`（每条＝_entry dict）。
    exp = (await client.post("/api/v1/scenario-export", headers=h, json={
        "project_id": pid, "scenario_ids": [scid]})).json()
    entries = exp["scenarios"]
    assert any(e.get("tree_dataset") == td for e in entries), \
        f"export 必须把 tree_dataset 原样带出（⑥b export_services._entry:71 旁加那格），实得 {entries}"
    # 真实路由：import `POST /scenario-import` body `ScenarioImportIn{project_id, scenarios:[entry]}`。
    pid2 = (await client.post("/api/v1/projects", json={"name": "d392e2"},
                              headers=h)).json()["id"]
    imp = await client.post("/api/v1/scenario-import", headers=h, json={
        "project_id": pid2, "scenarios": entries})
    assert imp.status_code == 201, imp.text
    assert imp.json().get("imported") == 1, imp.text
    # 读回第二项目，断 tree_dataset 原样在（经 `ScenarioImportEntry` 建模存活＝⑥b 第三格声明）。
    got = (await client.get("/api/v1/scenarios", params={"project_id": pid2}, headers=h)).json()
    rows = got if isinstance(got, list) else (got.get("items") or got.get("scenarios") or [])
    assert any((r.get("tree_dataset") == td) for r in rows), \
        "import 后目标项目场景必须原样持有 tree_dataset（⑥b 三格缺一＝往返断链，静默丢数据）"


# 老导出文件（无 tree_dataset 键）import 回不炸（`ScenarioImportEntry.tree_dataset` 缺省 None）。
async def test_import_legacy_export_without_tree_dataset_ok(client, make_user) -> None:
    u, h = await make_user("t392y")
    pid = (await client.post("/api/v1/projects", json={"name": "d392z"},
                             headers=h)).json()["id"]
    legacy = {"scenario_id": "scx", "name": "老场景", "priority": "P2",
              "module_id": None, "step_graph": _graph(), "variables": {},
              "var_types": {}, "fail_fast": True, "max_runtime_ms": None,
              "common_assertions": []}  # 故意不含 tree_dataset 键（＝本刀前导出的旧文件）
    imp = await client.post("/api/v1/scenario-import", headers=h, json={
        "project_id": pid, "scenarios": [legacy]})
    assert imp.status_code == 201, imp.text
    assert imp.json().get("imported") == 1, "老导出（无 tree_dataset 键）import 不得 422/炸"


# —— ⑥ 入队快照审计腿（钉 services.py:1401 快照 build 点补 tree_dataset 那格）——
# 这条腿驱动一次 debug 入队，断「入队快照里记了 tree_dataset」（＝ worker `_run_claimed` 走
# 快照键而非活行）。若快照 build 点没补 tree_dataset，快照缺键 ⇒ 回落活行 ⇒ 入队后编辑数据集
# 会漂移（破裁定①）⇒ 本腿红。落地形态：读 RunRecord.request_snapshot["tree_dataset"]。


async def test_snapshot_audit_treeset(client, session, make_user) -> None:
    u, h = await make_user("t392snap")
    pid = (await client.post("/api/v1/projects", json={"name": "d392snap"},
                             headers=h)).json()["id"]
    td = {"columns": ["x"], "rows": [["1"], ["2"]]}
    scid = (await client.post("/api/v1/scenarios", headers=h, json={
        "project_id": pid, "name": "snap场景",
        "step_graph": {"version": 1, "nodes": []},
        "tree_dataset": td})).json()["id"]
    # Debug-enqueue：快照从**保存行**（s.tree_dataset）build，不是 payload。
    enq = await client.post(f"/api/v1/scenarios/{scid}/debug", headers=h, json={
        "project_id": pid, "scenario_id": scid,
        "graph": {"version": 1, "nodes": []}})
    assert enq.status_code == 200, enq.text
    rid = enq.json()["run_id"]
    rec = await session.get(RunRecord, rid)
    assert rec is not None, "debug 入队必须落 RunRecord"
    snap = rec.request_snapshot or {}
    assert snap.get("tree_dataset") == td, (
        f"入队快照必须记 tree_dataset（快照键而非活行，裁定①），"
        f"实得 {snap.get('tree_dataset')!r}（None/缺键＝快照 build 点漏补）")

