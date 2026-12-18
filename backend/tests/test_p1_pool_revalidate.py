"""P1⑨ 判据刀：场景执行的资源池「执行时复校验」（裁定⑨=B：池归属校验 + 报告露出）。

对照审计：MS 的 resourcePoolId 是投递级配置，EngineFactory 按 poolId 选执行机（多机路由）。
本平台单机跑（worker --pool=solo 一次一个），「按池调度」物理上无意义 ⇒ 裁定 B：
池是逻辑归属标记，执行前复校验「存在 + 属本项目 + 启用」，无效就如实判 error 不假跑。

③ 已做投递时校验（_pool_ref：不存在/跨项目/已停用 400）+ 快照记 id+名。⑨ 补的是
「投递 → 执行」之间的窗口：池在这期间被删/停用，worker 领取时不能假装池还在。

手法沿用 T9/T11：new_run 造带池快照的 queued 行 → 直调 _amain（绕过投递时序，inline 档
HTTP 跑不到「投递后池才变坏」的窗口）→ 断言 run 终态。

钉的契约（一条判断一条用例）：
1. 好池（启用）→ run 正常跑完（status=passed），复校验不误伤。
2. 池被删 → run 判 error「资源池不可用」，**不假跑**（无步骤明细落地）。
3. 池被停用 → run 判 error「已被停用」，不假跑。
4. 快照无池键 → 正常跑（③ 同口径：缺键 = 没选，不编）。
5. 复校验在 run_graph 之前：坏池的 run 没有任何 RunStepResult（没真跑就没错跑）。
"""
from __future__ import annotations

import pytest
from fakeredis import FakeAsyncRedis

from app.core.eventbus import init_bus
from app.modules.execution.models import RunRecord, RunStepResult

target_pool_kind = "sleep"  # sleep(ms=0) 无网络可跑完，隔离池复校验本身


@pytest.fixture(autouse=True)
def _boot_registry():
    from app.main import create_app

    create_app()


@pytest.fixture()
def fake_bus():
    return init_bus(client=FakeAsyncRedis(decode_responses=True))


def _graph():
    # set_var 无 config 校验、无网络，能真跑完——隔离出「池复校验」本身
    return {"version": 1, "nodes": [
        {"key": "s1", "kind": "set_var", "name": "s1", "ref": None,
         "config": {"vars": {"a": "1"}}, "children": []},
    ]}


async def _mk_pool(session, pid: str, *, name: str = "本地池", enabled: bool = True) -> str:
    """直接落一行资源池（避开 HTTP 时序；池 CRUD 在 platform_ops，这里只造数据）。"""
    from app.modules.platform_ops.models import ResourcePool

    p = ResourcePool(project_id=pid, name=name, enabled=enabled,
                     description=None, capacity=1, kind="local",
                     created_by=None, updated_by=None)
    session.add(p)
    await session.commit()
    return p.id


async def _mk_run(session, pid: str, sid: str, *, pool_id: str | None,
                  pool_name: str | None) -> str:
    """造一条带池快照的 queued run（镜像 enqueue 落快照的形状）。"""
    from app.modules.execution.services import new_run

    snap: dict | None = None
    if pool_id is not None:
        snap = {"resource_pool_id": pool_id, "resource_pool_name": pool_name}
    rec = await new_run(session, project_id=pid, subject_type="scenario",
                        subject_id=sid, subject_name="池复校验", trigger="manual",
                        created_by=None, env_id=None, env_name=None,
                        request_snapshot=snap)
    rid = rec.id
    await session.commit()
    return rid


async def _run_one(session, rid: str, fake_bus) -> RunRecord:
    from app.modules.scenario.orchestration import _amain

    await _amain(rid, bus=fake_bus, transport=None)
    await session.rollback()
    return await session.get(RunRecord, rid)


async def _mk_scen(session, client, h, pid: str) -> str:
    r = await client.post("/api/v1/scenarios", headers=h,
                          json={"project_id": pid, "name": "池场景",
                                "step_graph": _graph()})
    assert r.status_code == 201, r.text
    return r.json()["id"]


# ══════════════════ 单跑：执行时池复校验 ══════════════════


async def test_good_pool_runs_fine(session, client, make_user, fake_bus) -> None:
    """好池（启用）→ 复校验放行，run 正常跑完（不误伤）。"""
    u, h = await make_user("p9good", admin=True)
    pid = (await client.post("/api/v1/projects", json={"name": "P9好池"},
                             headers=h)).json()["id"]
    sid = await _mk_scen(session, client, h, pid)
    pool = await _mk_pool(session, pid, name="压测池")
    rid = await _mk_run(session, pid, sid, pool_id=pool, pool_name="压测池")
    rec = await _run_one(session, rid, fake_bus)
    assert rec.status == "passed", rec.error
    assert "资源池" not in (rec.error or "")


async def test_deleted_pool_run_errors_not_faked(session, client, make_user,
                                                 fake_bus) -> None:
    """池被删 → run 判 error「资源池不可用」，不假跑（无步骤明细）。"""
    u, h = await make_user("p9del", admin=True)
    pid = (await client.post("/api/v1/projects", json={"name": "P9删池"},
                             headers=h)).json()["id"]
    sid = await _mk_scen(session, client, h, pid)
    pool = await _mk_pool(session, pid, name="待删池")
    rid = await _mk_run(session, pid, sid, pool_id=pool, pool_name="待删池")
    # 投递后、执行前：把池删了（窗口内池消失）
    from app.modules.platform_ops.models import ResourcePool

    row = await session.get(ResourcePool, pool)
    await session.delete(row)
    await session.commit()
    rec = await _run_one(session, rid, fake_bus)
    assert rec.status == "error", rec.status
    assert "资源池不可用" in (rec.error or ""), rec.error
    await session.rollback()
    steps = (await session.execute(
        RunStepResult.__table__.select().where(RunStepResult.run_id == rid))).all()
    assert len(steps) == 0, "坏池不该有任何步骤明细（没真跑就没错跑）"


async def test_disabled_pool_run_errors(session, client, make_user, fake_bus) -> None:
    """池被停用 → run 判 error「已被停用」，不假跑。"""
    u, h = await make_user("p9dis", admin=True)
    pid = (await client.post("/api/v1/projects", json={"name": "P9停池"},
                             headers=h)).json()["id"]
    sid = await _mk_scen(session, client, h, pid)
    pool = await _mk_pool(session, pid, name="停用池")
    rid = await _mk_run(session, pid, sid, pool_id=pool, pool_name="停用池")
    from app.modules.platform_ops.models import ResourcePool

    row = await session.get(ResourcePool, pool)
    row.enabled = False
    await session.commit()
    rec = await _run_one(session, rid, fake_bus)
    assert rec.status == "error", rec.status
    assert "停用" in (rec.error or ""), rec.error


async def test_no_pool_key_runs_fine(session, client, make_user, fake_bus) -> None:
    """快照无池键 → 正常跑（③ 同口径：缺键 = 没选，不编）。"""
    u, h = await make_user("p9none", admin=True)
    pid = (await client.post("/api/v1/projects", json={"name": "P9无池"},
                             headers=h)).json()["id"]
    sid = await _mk_scen(session, client, h, pid)
    rid = await _mk_run(session, pid, sid, pool_id=None, pool_name=None)
    rec = await _run_one(session, rid, fake_bus)
    assert rec.status == "passed", rec.error
