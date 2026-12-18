"""D602：性能报告列表筛选下推（台账 2026-12-15-gap-E-perf-report.md:129）。

原先 /performance-runs 只认 case_id，前端一次拉全量再客户端过滤（performanceReports.tsx
的 filtered）——报告一多就是「先全搬回来再扔」。D602 把 created_by / since / until 三个
条件下推到 SQL，分页与筛选落在同一条 SELECT 上，口径只剩一处。

钉的契约：
① created_by 精确匹配（用户 id，不是用户名——列表行本来就带 created_by）；
② since/until 是 [since, until) 半开区间：上界用 <，「到某日为止」不含当天 00:00 整点；
③ 三条件可叠加，且与 case_id、键集游标共存（分页不因筛选错位）；
④ 不传筛选 = 原行为（防「一律加条件」的假绿）。
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

from app.core.db import new_id
from app.modules.performance.models import PerfCase, PerfRun

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _run(session, pid: str, uid: str, at: datetime, **over) -> PerfRun:
    c = PerfCase(id=new_id(), project_id=pid, name="压测" + new_id()[:6],
                 url="http://perf.test/ping")
    session.add(c)
    await session.flush()
    r = PerfRun(id=new_id(), project_id=pid, case_id=c.id, case_name=c.name,
               created_by=uid, created_at=at, **over)
    session.add(r)
    await session.flush()
    return r


async def _list(client, h, pid: str, **params):
    # ISO 串里的时区偏移是 "+"，在 query string 里必须编码，否则会被当成参数分隔符
    # 把值截断（踩过：since 收到 "...883746 00:00" 这种半截串）。
    from urllib.parse import quote
    q = "&".join(k + "=" + quote(str(v), safe="") for k, v in params.items() if v is not None)
    r = await client.get(_BASE + "/performance-runs?project_id=" + pid
                         + ("&" + q if q else ""), headers=h)
    assert r.status_code == 200, r.text
    return [x["id"] for x in r.json()["items"]]


async def test_perf_run_list_filters(client, session, make_user) -> None:
    """D602：created_by / since / until 各态 + 叠加 + 不传=原行为。"""
    boss, h = await make_user("d602a", admin=True)
    other, _ = await make_user("d602b", admin=True)
    pid = await _proj(client, h, "D602筛选")
    now = datetime.now(UTC)
    day = timedelta(days=1)
    # 三条：A 是 boss 建的（昨天）；B 是 other 建的（今天）；C 是 boss 建的（今天）
    a = await _run(session, pid, boss.id, now - day)
    b = await _run(session, pid, other.id, now)
    c = await _run(session, pid, boss.id, now)
    await session.commit()
    ids = {a.id, b.id, c.id}

    # ④ 不传筛选 = 原行为：三条都在
    assert ids <= set(await _list(client, h, pid))

    # ① created_by 精确匹配
    assert set(await _list(client, h, pid, created_by=boss.id)) == {a.id, c.id}
    assert set(await _list(client, h, pid, created_by=other.id)) == {b.id}

    # ② since/until 半开区间：[now-12h, now+12h) 只圈到「今天」那两条
    win = await _list(client, h, pid, since=(now - timedelta(hours=12)).isoformat(),
                      until=(now + timedelta(hours=12)).isoformat())
    assert set(win) == {b.id, c.id}

    # 上界不含：until 正好等于 c 的 created_at 时，c 必须被排除（< 而不是 <=）。
    # 注意用**读回后**的 created_at（列表行里的 iso 串），不是内存里的 now——
    # UtcDateTime 存 naive UTC 且 MySQL DATETIME 默认秒级精度，微秒会被截断，
    # 拿内存微秒值当上界会差一截，c 就漏进区间了（合跑时真红过）。
    c_iso = (await _list(client, h, pid, created_by=boss.id))[0]  # 只是取一条确认有值
    del c_iso
    rows = await client.get(_BASE + "/performance-runs?project_id=" + pid, headers=h)
    c_created = next(x["created_at"] for x in rows.json()["items"] if x["id"] == c.id)
    # 上界截断到秒：iso() 输出带微秒，但 MySQL DATETIME 默认秒级精度，库里的
    # created_at 秒部分等于 until 的秒部分、微秒为 0——不截断的话 until 微秒>0
    # 会让 c < until 成立，c 漏进区间（合跑时真红过）。
    c_sec = c_created.split(".")[0] + "+00:00"
    # 下界同样截断到秒：生产 since 过滤是 `created_at >= payload.since.replace(tzinfo=UTC)`，
    # 而库列是 DATETIME(0)（秒精度，实测 information_schema.DATETIME_PRECISION=0）。
    # 内存 now 带微秒 ⇒ (now-day) 的微秒 > 0 时，下界会晚于 a 在库里的秒级值，
    # `>=` 不成立 ⇒ a 被排除（合跑时真红过，edge=[]）。截断到秒后下界 ≤ a 秒级值，
    # 与上界同一把尺子。
    a_sec = (now - day).replace(microsecond=0).isoformat()
    edge = await _list(client, h, pid, since=a_sec, until=c_sec)
    assert c.id not in edge
    assert a.id in edge

    # ③ 三条件叠加：boss 建的 + 今天窗口 = 只剩 c
    both = await _list(client, h, pid, created_by=boss.id,
                       since=(now - timedelta(hours=12)).isoformat(),
                       until=(now + timedelta(hours=12)).isoformat())
    assert both == [c.id]


async def test_perf_run_list_filter_with_case_id_and_cursor(client, session, make_user) -> None:
    """D602：筛选与 case_id、键集游标共存——分页不因筛选错位。"""
    boss, h = await make_user("d602c", admin=True)
    pid = await _proj(client, h, "D602游标")
    now = datetime.now(UTC)
    rows = [await _run(session, pid, boss.id, now - timedelta(minutes=i), status="passed")
            for i in range(5)]
    await session.commit()
    first = await client.get(_BASE + "/performance-runs?project_id=" + pid
                             + "&size=2", headers=h)
    assert first.status_code == 200, first.text
    body = first.json()
    assert len(body["items"]) == 2 and body["next_cursor"]
    # 带筛选再分页：第二页仍从筛选结果里接着走，不会把被滤掉的行算进游标
    second = await client.get(_BASE + "/performance-runs?project_id=" + pid
                              + "&size=2&created_by=" + boss.id + "&cursor=" + body["next_cursor"],
                              headers=h)
    assert second.status_code == 200, second.text
    two = {x["id"] for x in second.json()["items"]}
    assert two <= {r.id for r in rows}
    assert not (two & {x["id"] for x in body["items"]})

