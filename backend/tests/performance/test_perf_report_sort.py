"""D604 报告列表：起止时刻与列排序。

钉六条：
① 起止时刻出参：有起止的 run 带 started_at / ended_at（ISO 串）。
② queued 行两格都是 null——还没开跑，出参 null 不拿 created_at 兜底。
③ 早退分支（用例在回收站）只有 ended_at、started_at 为 null：「排队后被判死」与
   「跑了一半失败」是两句不同的话。
④ 排序轴生效：按 actual_seconds 升/降序取回的顺序与库里一致。
⑤ 非法排序轴 / 非法方向 → 422，不静默回落到默认序。
⑥ 换排序轴后翻页不错位：size=2 走两页，合起来 == 该轴下的全序（不重不漏）。

run 行直接 ORM 种（同 test_perf_report_rename 的口径）：本条测的是**读面**（出参 +
ORDER BY + 游标），不需要真发请求。③ 走 _execute_claimed 的早退分支，也不发请求。
时间轴的比较不钉具体时刻值：UtcDateTime 在 MySQL 上是 DATETIME（秒级精度，会截掉
微秒），钉值就是跟驱动精度打架。这里只钉「非 null / null」与「相对先后」。
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

from sqlalchemy import select

from app.core.db import new_id
from app.modules.performance.models import PerfCase, PerfRun

_BASE = "/api/v1"


async def _project(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _seed(session, pid: str, *, actual: float, total: int = 10) -> str:
    """一条终态 run，带起止时刻（间隔 1 秒，够秒级 DATETIME 分辨先后）。"""
    rid = new_id()
    start = datetime.now(UTC) - timedelta(seconds=10)
    session.add(PerfRun(id=rid, project_id=pid, case_id=new_id(), case_name="压测用例A",
                        status="passed", total_requests=total, success=total,
                        actual_seconds=actual, started_at=start,
                        ended_at=start + timedelta(seconds=1)))
    return rid


async def test_有起止时刻的run出参带started_at与ended_at(client, make_user, session) -> None:
    """① 真跑过的报告：两格都有值，且 ended_at 不早于 started_at。"""
    _, h = await make_user("d604a", admin=True)
    pid = await _project(client, h, "D604 起止 1")
    rid = await _seed(session, pid, actual=5.0)
    await session.commit()
    r = await client.get(_BASE + f"/performance-reports/{rid}", headers=h,
                        params={"project_id": pid})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["started_at"], "跑过的报告必须有开跑时刻"
    assert body["ended_at"], "跑过的报告必须有结束时刻"
    assert body["ended_at"] >= body["started_at"], "结束不能早于开跑"


async def test_queued行两格都是null不用created_at兜底(client, make_user, session) -> None:
    """② 还没开跑的 run：两格 null。拿 created_at 兜底会把「排队时刻」说成「开跑时刻」。"""
    _, h = await make_user("d604b", admin=True)
    pid = await _project(client, h, "D604 起止 2")
    rid = new_id()
    session.add(PerfRun(id=rid, project_id=pid, case_id=new_id(), case_name="压测用例A",
                        status="queued", total_requests=0, success=0))
    await session.commit()
    r = await client.get(_BASE + f"/performance-reports/{rid}", headers=h,
                        params={"project_id": pid})
    assert r.status_code == 200, r.text
    assert r.json()["started_at"] is None
    assert r.json()["ended_at"] is None
    assert r.json()["created_at"], "created_at 是另一格，不该被抹掉"


async def test_早退分支只写ended_at不写started_at(client, make_user, session) -> None:
    """③ 用例在回收站：一个请求都没发出去 → 有结束时刻、没开跑时刻。"""
    from app.modules.performance.services import _execute_claimed

    _, h = await make_user("d604c", admin=True)
    pid = await _project(client, h, "D604 起止 3")
    case_id = new_id()
    rid = new_id()
    session.add(PerfCase(id=case_id, project_id=pid, name="已回收的用例", url="/x",
                         status="recycled"))
    session.add(PerfRun(id=rid, project_id=pid, case_id=case_id, case_name="已回收的用例",
                        status="queued", total_requests=0, success=0))
    await session.commit()

    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

    # _execute_claimed 自己开一副会话（生产是 worker 侧 NullPool）。测试里绑到 conftest
    # 那条已 TRUNCATE 的连接上，让它写的行与本用例的 session 同一个事务视野。
    conn = await session.connection()
    maker = async_sessionmaker(bind=conn, class_=AsyncSession,
                               expire_on_commit=False, autoflush=False)
    await _execute_claimed(rid, actor=None, transport=None, maker=maker)

    found = (await session.execute(
        select(PerfRun).where(PerfRun.id == rid))).scalar_one()
    row = found
    assert row is not None
    assert row.status == "error"
    assert row.started_at is None, "没发请求就没有开跑时刻"
    assert row.ended_at is not None, "被判死也要有结束时刻"


async def test_按耗时排序轴生效(client, make_user, session) -> None:
    """④ 升序与降序都按 actual_seconds 排，且两者互为逆序。"""
    _, h = await make_user("d604d", admin=True)
    pid = await _project(client, h, "D604 排序 1")
    for actual in (1.0, 9.0, 5.0, 3.0):
        await _seed(session, pid, actual=actual)
    await session.commit()

    asc = await client.get(_BASE + "/performance-runs", headers=h,
                          params={"project_id": pid, "sort_field": "actual_seconds",
                                  "sort_order": "ascend", "size": 50})
    assert asc.status_code == 200, asc.text
    got_asc = [i["actual_seconds"] for i in asc.json()["items"]]
    assert got_asc == sorted(got_asc), "升序轴取回的不是升序：ORDER BY 没生效"

    desc = await client.get(_BASE + "/performance-runs", headers=h,
                          params={"project_id": pid, "sort_field": "actual_seconds",
                                  "sort_order": "descend", "size": 50})
    assert desc.status_code == 200, desc.text
    got_desc = [i["actual_seconds"] for i in desc.json()["items"]]
    assert got_desc == list(reversed(sorted(got_asc))), "降序轴不是升序的逆序"


async def test_不传排序时默认序不变(client, make_user, session) -> None:
    """②不传 sort_field 时逐字沿用既有默认序（id 升序）——老调用方不受影响。"""
    _, h = await make_user("d604e", admin=True)
    pid = await _project(client, h, "D604 排序 2")
    ids = []
    for actual in (2.0, 8.0, 4.0):
        rid = await _seed(session, pid, actual=actual)
        ids.append(rid)
    await session.commit()
    r = await client.get(_BASE + "/performance-runs", headers=h,
                        params={"project_id": pid, "size": 50})
    assert r.status_code == 200, r.text
    got = [i["id"] for i in r.json()["items"]]
    assert got == sorted(ids), "默认序应仍是 id 升序（既有行为不许被 D604 改掉）"


async def test_非法排序轴与非法方向都422(client, make_user, session) -> None:
    """⑤ 白名单外一律 422。静默回落到默认序 = 把「你要的排序没生效」藏起来。"""
    _, h = await make_user("d604f", admin=True)
    pid = await _project(client, h, "D604 排序 3")
    await _seed(session, pid, actual=1.0)
    await session.commit()
    bad_field = await client.get(_BASE + "/performance-runs", headers=h,
                                params={"project_id": pid, "sort_field": "error_message",
                                        "sort_order": "ascend"})
    assert bad_field.status_code == 422, bad_field.text
    assert bad_field.json()["code"] == "validation_error"
    bad_order = await client.get(_BASE + "/performance-runs", headers=h,
                                params={"project_id": pid, "sort_field": "actual_seconds",
                                        "sort_order": "sideways"})
    assert bad_order.status_code == 422, bad_order.text
    assert bad_order.json()["code"] == "validation_error"


async def test_换轴翻页不错位(client, make_user, session) -> None:
    """⑥ 键集分页在换轴后必须跟着换游标：两页合起来 == 该轴全序，不重不漏。"""
    _, h = await make_user("d604g", admin=True)
    pid = await _project(client, h, "D604 排序 4")
    want = []
    for actual in (1.0, 2.0, 3.0, 4.0, 5.0):
        want.append(await _seed(session, pid, actual=actual))
    await session.commit()
    want.sort()

    p1 = await client.get(_BASE + "/performance-runs", headers=h,
                         params={"project_id": pid, "sort_field": "actual_seconds",
                                 "sort_order": "ascend", "size": 2})
    assert p1.status_code == 200, p1.text
    cur = p1.json()["next_cursor"]
    assert cur, "还有 3 条没给完，必须带游标"
    ids = [i["id"] for i in p1.json()["items"]]
    p2 = await client.get(_BASE + "/performance-runs", headers=h,
                         params={"project_id": pid, "sort_field": "actual_seconds",
                                 "sort_order": "ascend", "size": 2, "cursor": cur})
    assert p2.status_code == 200, p2.text
    page2 = [i["id"] for i in p2.json()["items"]]
    p3 = await client.get(_BASE + "/performance-runs", headers=h,
                         params={"project_id": pid, "sort_field": "actual_seconds",
                                 "sort_order": "ascend", "size": 2,
                                 "cursor": p2.json()["next_cursor"]})
    assert p3.status_code == 200, p3.text
    ids += page2 + [i["id"] for i in p3.json()["items"]]
    assert len(ids) == len(set(ids)) == len(want), "换轴翻页出现重复或漏行"
    assert sorted(ids) == want


async def test_旧游标配新轴挡成bad_cursor(client, make_user, session) -> None:
    """⑥b 长度不符的游标 → 400，不静默按新键集读旧游标（那会演成错位数据）。"""
    from app.core.errors import encode_cursor

    _, h = await make_user("d604h", admin=True)
    pid = await _project(client, h, "D604 排序 5")
    await _seed(session, pid, actual=1.0)
    await session.commit()
    stale = encode_cursor("单列旧游标")
    r = await client.get(_BASE + "/performance-runs", headers=h,
                         params={"project_id": pid, "sort_field": "actual_seconds",
                                 "sort_order": "ascend", "cursor": stale})
    assert r.status_code == 400, r.text
    assert r.json()["code"] == "bad_cursor"

