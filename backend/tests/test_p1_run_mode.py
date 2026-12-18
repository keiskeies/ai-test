"""P1③ 判据刀：场景运行的「运行模式」诚实切片（失败停止覆写 + 资源池 + 报告归属）。

对照审计：MS RunModeConfigDTO 把 mode/reportType/retryEnable/resourcePoolId/envMap 摊进执行配置。
本仓 R-6 裁定（docs/2026-12-16-r6-execution-config-rulings.md）：worker 是 --pool=solo、单进程一次一个，
并行没有执行体 ⇒ 界面显示「串行」这个事实，不给并行假单选钮。所以 ③ 的诚实接法不是加并行开关，
而是把「这次运行真能改的两件 + 真该记的两件」接进来：
  - fail_fast：run 级覆写失败即停（None=继承场景保存的，与 ScenarioDebugIn 同语义）；
  - resource_pool_id：本次运行选资源池，真校验（不存在/跨项目/已停用 400）+ 快照记 id+名；
  - 两者都走既有 request_snapshot 通道，不加列、不加迁移（0117 已被 public_script tags 占用）。

钉的契约（一条判断一条用例）：
1. 坏池（不存在/跨项目）→ 400 invalid + 一个 run 都不建；已停用池 → 400 + 另一句文案。
2. 好池 → run 出生时 request_snapshot 带 resource_pool_id + resource_pool_name（run_get 回读）。
3. fail_fast 覆写 → request_snapshot.fail_fast 落传入值；不给 fail_fast → 不落这个键（继承保存行）。
4. 批量同款：坏池预检全有或全无（400、零 run）；好池/覆写逐条落进各自的 run 快照。
5. 串行如实：run_record 上没有 run_mode 列、场景运行不写「parallel」——界面那句「串行」是真事实。

空图说明：run 出生即落快照（enqueue 先 new_run+commit 再投递），断言读的是出生快照，
不依赖 run 跑完；空图在 worker 里会判 error（nodes 需非空），与本刀的出生期断言无关。
"""
from __future__ import annotations

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _scen(client, h, pid: str, **kw) -> dict:
    body = {"project_id": pid, "name": kw.pop("name", "登录场景")}
    body.update(kw)
    r = await client.post(_BASE + "/scenarios", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _pool(client, h, pid: str, name: str = "本地池", **kw) -> str:
    r = await client.post(_BASE + "/resource-pools",
                         json={"project_id": pid, "name": name, **kw}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _run(client, h, pid: str, sid: str, **kw):
    return await client.post(_BASE + f"/scenarios/{sid}/run",
                            json={"project_id": pid, **kw}, headers=h)


async def _brun(client, h, pid: str, ids: list[str], **kw):
    return await client.post(_BASE + "/scenario-batch-run",
                            json={"project_id": pid, "scenario_ids": ids, **kw}, headers=h)


async def _run_detail(client, h, pid: str, run_id: str) -> dict:
    r = await client.get(_BASE + f"/runs/{run_id}", params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


# ══════════════════ 单跑：资源池校验 ══════════════════


async def test_run_missing_pool_400_and_no_run(client, make_user) -> None:
    """不存在的池 → 400 invalid，且一个 run 都不建（预检在投递之前）。"""
    _, h = await make_user("p1a", admin=True)
    pid = await _proj(client, h, "P1池校验")
    s = await _scen(client, h, pid)
    r = await _run(client, h, pid, s["id"], resource_pool_id="nope-not-here")
    assert r.status_code == 400, r.text
    assert r.json()["code"] == "invalid"
    lst = await client.get(_BASE + "/runs",
                           params={"project_id": pid, "subject_id": s["id"]}, headers=h)
    assert lst.status_code == 200, lst.text
    # /runs 默认键集分页（无 total 键）：断言「一条都没有」用 items 为空
    assert lst.json()["items"] == []


async def test_run_cross_project_pool_same_wording_as_missing(client, make_user) -> None:
    """跨项目的池与「不存在」逐字同文案（不泄漏别人的池存在性），同样 400、零 run。"""
    _, h = await make_user("p1b", admin=True)
    pid_a = await _proj(client, h, "P1跨项目A")
    pid_b = await _proj(client, h, "P1跨项目B")
    pool_b = await _pool(client, h, pid_b, name="B项目池")
    s = await _scen(client, h, pid_a)
    r = await _run(client, h, pid_a, s["id"], resource_pool_id=pool_b)
    assert r.status_code == 400, r.text
    assert r.json()["code"] == "invalid"
    assert r.json()["message"] == "选择的资源池不存在，请重新选择"


async def test_run_disabled_pool_400_named(client, make_user) -> None:
    """已停用的池 → 400 + 点名那句话（与「不存在」分开说）。"""
    _, h = await make_user("p1c", admin=True)
    pid = await _proj(client, h, "P1停用池")
    pool = await _pool(client, h, pid, name="停用池", enabled=False)
    s = await _scen(client, h, pid)
    r = await _run(client, h, pid, s["id"], resource_pool_id=pool)
    assert r.status_code == 400, r.text
    assert "停用" in r.json()["message"]


async def test_run_good_pool_snapshots_id_and_name(client, make_user) -> None:
    """好池 → run 出生时 request_snapshot 带 resource_pool_id + resource_pool_name。"""
    _, h = await make_user("p1d", admin=True)
    pid = await _proj(client, h, "P1好池")
    pool_id = await _pool(client, h, pid, name="压测池")
    s = await _scen(client, h, pid)
    r = await _run(client, h, pid, s["id"], resource_pool_id=pool_id)
    assert r.status_code == 200, r.text
    run_id = r.json()["run_id"]
    d = await _run_detail(client, h, pid, run_id)
    snap = d["request_snapshot"] or {}
    assert snap["resource_pool_id"] == pool_id
    assert snap["resource_pool_name"] == "压测池"


async def test_run_no_pool_no_key_in_snapshot(client, make_user) -> None:
    """不给池 → 快照里不落 resource_pool_id 键（缺键 = 没选，与「选了但为空」分不清是谎）。"""
    _, h = await make_user("p1e", admin=True)
    pid = await _proj(client, h, "P1无池")
    s = await _scen(client, h, pid)
    r = await _run(client, h, pid, s["id"])
    assert r.status_code == 200, r.text
    d = await _run_detail(client, h, pid, r.json()["run_id"])
    snap = d["request_snapshot"]
    # 没给池也没给 fail_fast：快照整个不该为这次运行编出键
    assert snap is None or "resource_pool_id" not in snap


async def test_run_fail_fast_override_lands_in_snapshot(client, make_user) -> None:
    """fail_fast 覆写 → request_snapshot.fail_fast 落传入值。"""
    _, h = await make_user("p1f", admin=True)
    pid = await _proj(client, h, "P1失败停止")
    s = await _scen(client, h, pid)
    r = await _run(client, h, pid, s["id"], fail_fast=False)
    assert r.status_code == 200, r.text
    d = await _run_detail(client, h, pid, r.json()["run_id"])
    assert (d["request_snapshot"] or {})["fail_fast"] is False


async def test_run_without_fail_fast_no_key(client, make_user) -> None:
    """不给 fail_fast → 快照不落这个键（继承场景保存行，缺键才是「没改」）。"""
    _, h = await make_user("p1g", admin=True)
    pid = await _proj(client, h, "P1不覆写")
    s = await _scen(client, h, pid)
    r = await _run(client, h, pid, s["id"])
    assert r.status_code == 200, r.text
    d = await _run_detail(client, h, pid, r.json()["run_id"])
    snap = d["request_snapshot"]
    assert snap is None or "fail_fast" not in snap


# ══════════════════ 批量：预检全有或全无 + 逐条落快照 ══════════════════


async def test_batch_missing_pool_400_and_zero_runs(client, make_user) -> None:
    """批量坏池 → 400，且一个 run 都不建（预检在投递循环之前）。"""
    _, h = await make_user("p1h", admin=True)
    pid = await _proj(client, h, "P1批坏池")
    s1 = await _scen(client, h, pid, name="场景一")
    s2 = await _scen(client, h, pid, name="场景二")
    r = await _brun(client, h, pid, [s1["id"], s2["id"]], resource_pool_id="nope-not-here")
    assert r.status_code == 400, r.text
    lst = await client.get(_BASE + "/runs", params={"project_id": pid}, headers=h)
    assert lst.json()["items"] == []


async def test_batch_good_pool_every_run_snapshotted(client, make_user) -> None:
    """批量好池 → 每条 run 的快照都带同一个池 id+名。"""
    _, h = await make_user("p1i", admin=True)
    pid = await _proj(client, h, "P1批好池")
    pool_id = await _pool(client, h, pid, name="批跑池")
    s1 = await _scen(client, h, pid, name="场景一")
    s2 = await _scen(client, h, pid, name="场景二")
    r = await _brun(client, h, pid, [s1["id"], s2["id"]], resource_pool_id=pool_id)
    assert r.status_code == 200, r.text
    run_ids = r.json()["run_ids"]
    assert len(run_ids) == 2
    for rid in run_ids:
        d = await _run_detail(client, h, pid, rid)
        snap = d["request_snapshot"] or {}
        assert snap["resource_pool_id"] == pool_id
        assert snap["resource_pool_name"] == "批跑池"


async def test_batch_fail_fast_override_lands_in_every_run(client, make_user) -> None:
    """批量 fail_fast 覆写 → 每条 run 的快照都落传入值。"""
    _, h = await make_user("p1j", admin=True)
    pid = await _proj(client, h, "P1批失败停止")
    s1 = await _scen(client, h, pid, name="场景一")
    r = await _brun(client, h, pid, [s1["id"]], fail_fast=False)
    assert r.status_code == 200, r.text
    d = await _run_detail(client, h, pid, r.json()["run_ids"][0])
    assert (d["request_snapshot"] or {})["fail_fast"] is False


# ══════════════════ 串行如实 ══════════════════


async def test_run_record_has_no_run_mode_column(conn) -> None:
    """串行如实：run_record 上没有 run_mode 列——场景运行不写「parallel」这种不存在的能力。

    依据 R-6 裁定：worker --pool=solo 单进程一次一个，并行没有执行体。界面那句「串行」
    是真事实，不是假单选钮；库里也不该出现一个永远 serial 的假列。
    """
    from sqlalchemy import inspect

    def _has_run_mode(sync_conn) -> bool:
        return "run_mode" in {c["name"] for c in inspect(sync_conn).get_columns("run_record")}

    got = await conn.run_sync(_has_run_mode)
    assert not got, "run_record 不该有 run_mode 列（R-6：并行无执行体，串行如实）"
