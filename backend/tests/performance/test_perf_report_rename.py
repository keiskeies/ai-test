"""D593 报告改名：perf_report_rename 的三态与门。

钉四条：
① 改名落库：name 写进自有列，出参带 name；列表/详情都读得到。
② 空串 = 清除自有名（回落 NULL，前端显示 case_name）——「没改名」与「改成了空名」分开说。
③ name >255 → 422（schemas 的 max_length 门，不落库脏值）。
④ 无 performance:report:update 位 → 403（改名是写动作，与 delete 同档门）。

run 行直接 ORM 种（不跑执行）：rename 只读 run.id/project_id，不碰指标，
没必要为改名跑一遍压测。
"""
from __future__ import annotations

from app.core.db import new_id
from app.modules.performance.models import PerfRun

_BASE = "/api/v1"


async def _project(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _seed_run(session, pid: str, case_name: str = "压测用例A") -> str:
    rid = new_id()
    session.add(PerfRun(id=rid, project_id=pid, case_id=new_id(), case_name=case_name,
                        status="passed", total_requests=1, success=1))
    await session.commit()
    return rid


async def test_改名落库_出参带name(client, make_user, session) -> None:
    _, h = await make_user("rn1", admin=True)
    pid = await _project(client, h, "改名 1")
    rid = await _seed_run(session, pid)
    r = await client.post(_BASE + f"/performance-reports/{rid}/rename",
                          headers=h, json={"project_id": pid, "run_id": rid, "name": "第一轮基线"})
    assert r.status_code == 200, r.text
    assert r.json()["name"] == "第一轮基线"
    assert r.json()["case_name"] == "压测用例A"  # 用例名快照不动
    # 列表也读得到（同一出参构造 _run_out）
    lst = await client.get(_BASE + "/performance-runs", headers=h,
                           params={"project_id": pid})
    assert lst.status_code == 200, lst.text
    row = next(i for i in lst.json()["items"] if i["id"] == rid)
    assert row["name"] == "第一轮基线"


async def test_空串清除自有名_回落case_name(client, make_user, session) -> None:
    _, h = await make_user("rn2", admin=True)
    pid = await _project(client, h, "改名 2")
    rid = await _seed_run(session, pid)
    await client.post(_BASE + f"/performance-reports/{rid}/rename",
                      headers=h, json={"project_id": pid, "run_id": rid, "name": "临时名"})
    r = await client.post(_BASE + f"/performance-reports/{rid}/rename",
                          headers=h, json={"project_id": pid, "run_id": rid, "name": ""})
    assert r.status_code == 200, r.text
    assert r.json()["name"] is None  # 空串 = 清除，不是存空串


async def test_超长名422(client, make_user, session) -> None:
    _, h = await make_user("rn3", admin=True)
    pid = await _project(client, h, "改名 3")
    rid = await _seed_run(session, pid)
    r = await client.post(_BASE + f"/performance-reports/{rid}/rename",
                          headers=h, json={"project_id": pid, "run_id": rid, "name": "x" * 256})
    assert r.status_code == 422, r.text


async def test_无更新位403(client, make_user, session) -> None:
    # READONLY 角色：*:read 命中、report:update 不命中（尾词 update 不在 read 里）。
    # 建项目的人自动成为 PROJECT_ADMIN（uq_member），所以另建一个 admin 建项目，
    # 再把只读用户插成 READONLY 成员。
    admin, ah = await make_user("rn4a", admin=True)
    pid = await _project(client, ah, "改名 4")
    u, h = await make_user("rn4", admin=False)
    from app.modules.iam.models import ProjectMember
    session.add(ProjectMember(id=new_id(), project_id=pid, user_id=u.id, role_code="READONLY"))
    await session.commit()
    rid = await _seed_run(session, pid)
    r = await client.post(_BASE + f"/performance-reports/{rid}/rename",
                          headers=h, json={"project_id": pid, "run_id": rid, "name": "x"})
    assert r.status_code == 403, r.text
