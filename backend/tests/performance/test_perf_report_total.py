"""D602b：报告列表 in with_total 时回真 total（键集分页也能给页脚数字）。

钉四条：
① 默认（不传 with_total）**不回 total**——键集路径原本刻意不数（core/errors.py
   paginate_page 的口径），不需要的列表页维持零 COUNT。
② with_total=true 回真 total，且它数的是**筛选条件下**的条数。
③ 带筛选时 total 只数筛中的：筛 schedule 得 1，不是全表 4。
④ 翻页不改变 total：第 2 页的 total 仍是条件下的全量，不是「剩余条数」。

run 行直接 ORM 种（同 test_perf_report_sort）：本条测的是读面的计数口径，不发请求。
"""
from __future__ import annotations

from app.core.db import new_id
from app.modules.performance.models import PerfRun

_BASE = "/api/v1"


async def _project(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _seed(session, pid: str, *, trigger: str | None = "manual") -> str:
    rid = new_id()
    session.add(PerfRun(id=rid, project_id=pid, case_id=new_id(), case_name="压测用例A",
                        status="passed", total_requests=10, success=10,
                        trigger_source=trigger))
    return rid


async def test_默认不回total键集路径维持零COUNT(client, make_user, session) -> None:
    """① 不传 with_total 时响应里没有 total 这个键（不是 total=null）。"""
    _, h = await make_user("d602b1", admin=True)
    pid = await _project(client, h, "D602b total 1")
    _seed(session, pid)
    await session.commit()
    r = await client.get(_BASE + "/performance-runs", headers=h,
                         params={"project_id": pid})
    assert r.status_code == 200, r.text
    assert "total" not in r.json(), "默认就不该多一个 total 键（凭空多出会改响应形状）"


async def test_with_total回真total(client, make_user, session) -> None:
    """② 要了 total 就是条件下的全量条数。"""
    _, h = await make_user("d602b2", admin=True)
    pid = await _project(client, h, "D602b total 2")
    for _ in range(3):
        _seed(session, pid)
    await session.commit()
    r = await client.get(_BASE + "/performance-runs", headers=h,
                         params={"project_id": pid, "with_total": "true", "size": 2})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["total"] == 3, "size=2 取回 2 条但总数该是 3"
    assert len(body["items"]) == 2


async def test_筛选下total只数筛中的(client, make_user, session) -> None:
    """③ 筛 schedule ⇒ total=1（不是全表 4）。total 数的是**筛选条件下**的条数。"""
    _, h = await make_user("d602b3", admin=True)
    pid = await _project(client, h, "D602b total 3")
    for t in ("manual", "manual", "manual", "schedule"):
        _seed(session, pid, trigger=t)
    await session.commit()
    r = await client.get(_BASE + "/performance-runs", headers=h,
                         params={"project_id": pid, "trigger_source": "schedule",
                                 "with_total": "true", "size": 50})
    assert r.status_code == 200, r.text
    assert r.json()["total"] == 1, "筛了 schedule 却数出了全表的条数"


async def test_翻页不改变total(client, make_user, session) -> None:
    """④ 第 2 页的 total 仍是条件下的全量 4，不是「剩余 2 条」。"""
    _, h = await make_user("d602b4", admin=True)
    pid = await _project(client, h, "D602b total 4")
    for _ in range(4):
        _seed(session, pid)
    await session.commit()

    p1 = await client.get(_BASE + "/performance-runs", headers=h,
                          params={"project_id": pid, "with_total": "true", "size": 2})
    assert p1.status_code == 200, p1.text
    body1 = p1.json()
    assert body1["total"] == 4
    assert body1["next_cursor"], "size=2 取 4 条必有下一页"

    p2 = await client.get(_BASE + "/performance-runs", headers=h,
                          params={"project_id": pid, "with_total": "true", "size": 2,
                                 "cursor": body1["next_cursor"]})
    assert p2.status_code == 200, p2.text
    assert p2.json()["total"] == 4, "翻页后 total 变成了剩余条数——那是把游标位置当成了总数"

