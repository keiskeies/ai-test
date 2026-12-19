"""D600：性能用例列表筛选下推（台账 2026-12-15-gap-E-perf-report.md:71「用例列表筛选项补全」）。

原先 /performance-cases 只认 project_id/版本/关键词三档，创建人、更新时间区间、环境三档
在前端是「拉回来再客户端筛」或缺失。D600 把它们下推到 SQL，筛选与分页落在同一条 SELECT 上。

【这一页不回 total，别在这里找它】with_total 开关挂在 **PerfRunListIn**
（schemas.py:454，D602b 给报告列表加的），PerfCaseListIn 没有那个字段。所以下面所有
「筛出几条」的断言比的是 items 长度 —— 本端点不分页，返回的就是全部，两者相等。
真需要「共 N 条」的页脚在报告列表那边，不在这边。


钉的契约：
① created_by 精确匹配（用户 id，不是用户名——列表行本来就带 created_by）；
② since/until 是 [since, until) 半开区间，且筛的是 updated_at（更新时间）而非 created_at；
③ env_id 精确匹配（NULL 环境不参与具体环境值筛选）；
④ 三条件可叠加，且与 recycled 视图共存；
⑤ 不传筛选 = 原行为（防「一律加条件」的假绿）。
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

from app.core.db import new_id
from app.modules.performance.models import PerfCase

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _case(session, pid: str, uid: str, updated: datetime, **over) -> PerfCase:
    """造一条性能用例。updated_at 显式给值（不用 TimestampMixin 的 default），
    因为 D600 筛的是 updated_at 这一轴——default 会让三条挤在同一秒，测不出区间。

    created_at 默认跟着 updated_at 走；调用方要单独钉 created_at（时间轴那条用例）时
    在 over 里传 created_at=...，这里用 pop 兜住，避免「multiple values for created_at」。
    """
    created = over.pop("created_at", updated)
    c = PerfCase(id=new_id(), project_id=pid, name="压测" + new_id()[:6],
                 url="http://perf.test/ping", created_by=uid,
                 created_at=created, updated_at=updated, **over)
    session.add(c)
    await session.flush()
    return c


async def _list(client, h, pid: str, **params):
    """GET /performance-cases，返回 (id 列表, 条数)。本端点不分页，条数 == 全部命中数。

    ISO 串里的时区偏移是 "+"，在 query string 里必须编码，否则会被当成参数分隔符
    把值截断（D602 踩过：since 收到 "...883746 00:00" 这种半截串）。
    """
    from urllib.parse import quote
    q = "&".join(k + "=" + quote(str(v), safe="") for k, v in params.items() if v is not None)
    r = await client.get(_BASE + "/performance-cases?project_id=" + pid
                         + ("&" + q if q else ""), headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    # 【不回 total】with_total 这个开关挂在 PerfRunListIn（schemas.py:454，D602b 给
    # **报告**列表加的），PerfCaseListIn 没有它 —— 压测用例列表压根不算这个数。
    # 我第一版在这里取 body["total"]，三条用例全挂 KeyError；加 with_total=true 也没用，
    # 那个参数对这个端点不存在。教训：别从隔壁端点的测试里抄 helper 就以为能用。
    return [x["id"] for x in body["items"]], len(body["items"])


async def test_perf_case_list_filters(client, session, make_user) -> None:
    """D600：created_by / since / until / env_id 各态 + 叠加 + 不传=原行为。"""
    boss, h = await make_user("d600a", admin=True)
    other, _ = await make_user("d600b", admin=True)
    pid = await _proj(client, h, "D600筛选用例")
    now = datetime.now(UTC)
    day = timedelta(days=1)
    # 三条：A 是 boss 建的（**18 小时前**，env-e1）；B 是 other 建的（今天，env-e2）；
    # C 是 boss 建的（今天，env-e1，无环境）——updated_at 与 created_at 同值，
    # 便于下面单轴断言；轴差异由「时间轴用 updated_at」那条用例单独钉。
    #
    # A 放在 18 小时前而不是贴线：下面 :139 那个三条件叠加查询的下界是 now-day，
    # A 必须落在 [now-day, now+day] 窗口内（:142 要它被圈到），但 MySQL DATETIME 是
    # 秒级精度而 now 带微秒，A 若正好压在 now-day 这条线上，入库截断方向取决于微秒位，
    # 会不会被下界排除就成了掷硬币。放 18 小时前：在窗口内、离下界 6 小时（远离截断线），
    # 又不在 :106 的 [now-12h, now+12h] 窗口里（那两条只圈今天的 B/C）。
    a = await _case(session, pid, boss.id, now - timedelta(hours=18), env_id="env-e1")
    b = await _case(session, pid, other.id, now, env_id="env-e2")
    c = await _case(session, pid, boss.id, now, env_id=None)
    await session.commit()
    ids = {a.id, b.id, c.id}

    # ⑤ 不传筛选 = 原行为：三条都在，total=3
    got, total = await _list(client, h, pid)
    assert ids <= set(got)
    assert total == 3

    # ① created_by 精确匹配
    got, total = await _list(client, h, pid, created_by=boss.id)
    assert set(got) == {a.id, c.id}
    assert total == 2
    got, total = await _list(client, h, pid, created_by=other.id)
    assert set(got) == {b.id}
    assert total == 1

    # ② since/until 半开区间：[now-12h, now+12h) 只圈到「今天」那两条
    got, _ = await _list(client, h, pid, since=(now - timedelta(hours=12)).isoformat(),
                         until=(now + timedelta(hours=12)).isoformat())
    assert set(got) == {b.id, c.id}

    # 上界不含：until 正好等于 C 的 updated_at 时，C 必须被排除（< 而不是 <=）。
    # 用**读回后**的 updated_at（列表行里的 iso 串），不是内存里的 now——
    # UtcDateTime 存 naive UTC 且 MySQL DATETIME 默认秒级精度，微秒会被截断。
    rows = await client.get(_BASE + "/performance-cases?project_id=" + pid, headers=h)
    c_updated = next(x["updated_at"] for x in rows.json()["items"] if x["id"] == c.id)
    c_sec = c_updated.split(".")[0] + "+00:00"
    edge, _ = await _list(client, h, pid, since=(now - day).isoformat(), until=c_sec)
    # 【只钉上界这一侧】原来这里还有一条 `a.id in edge`，那是**冗余且不稳**的：
    # A 的 updated_at 恰好压在 since=now-day 这条下界线上，而 MySQL DATETIME 是秒级
    # 精度、now 带微秒，A 入库时被截断 —— 落在下界内还是外取决于微秒位。
    # 那测的是「DATETIME 怎么截断」，不是 D600 的半开区间。要钉上界，C 一个就够了
    # （上一行）；下界另有一条 :104-107 的正向断言在守，那里两条都在窗内、不贴线。
    assert c.id not in edge

    # ③ env_id 精确匹配：env-e1 只圈到 A（C 是 NULL 环境，不参与）
    got, total = await _list(client, h, pid, env_id="env-e1")
    assert set(got) == {a.id}
    assert total == 1
    got, total = await _list(client, h, pid, env_id="env-e2")
    assert set(got) == {b.id}
    assert total == 1

    # ④ 三条件叠加：boss 建的 + 今天窗口 + env-e1 = 只剩 C 吗？不——C 无环境，
    # 所以叠加 env-e1 后应为空；换成不带 env 才是 {c.id}。这里钉「三轴同时生效」。
    got, total = await _list(client, h, pid, created_by=boss.id,
                             since=(now - timedelta(hours=12)).isoformat(),
                             until=(now + timedelta(hours=12)).isoformat())
    assert set(got) == {c.id}
    assert total == 1
    got, total = await _list(client, h, pid, created_by=boss.id, env_id="env-e1",
                             since=(now - day).isoformat(),
                             until=(now + day).isoformat())
    assert set(got) == {a.id}
    assert total == 1


async def test_perf_case_list_time_axis_is_updated_not_created(client, session, make_user) -> None:
    """D600：时间轴筛的是 updated_at 不是 created_at（台账原文「更新时间区间」）。

    造两条 updated_at 相同、created_at 不同的用例：created_at 一条在窗口外、一条在窗口内，
    updated_at 都在窗口内。若服务层误用 created_at，窗口外那条会被错误排除——
    这条用例钉的就是「按 updated_at 圈」。
    """
    boss, h = await make_user("d600c", admin=True)
    pid = await _proj(client, h, "D600时间轴")
    now = datetime.now(UTC)
    upd = now - timedelta(hours=1)
    # X：created_at 在窗口外（2 天前），updated_at 在窗口内（1 小时前）
    x = await _case(session, pid, boss.id, upd, created_at=now - timedelta(days=2))
    await session.commit()
    got, _ = await _list(client, h, pid, since=(now - timedelta(hours=2)).isoformat(),
                         until=(now + timedelta(hours=2)).isoformat())
    # updated_at 在窗口内 ⇒ X 必须被圈进来（哪怕 created_at 在窗口外）
    assert x.id in got


async def test_perf_case_list_filter_with_recycled(client, session, make_user) -> None:
    """D600：筛选与 recycled 视图共存——回收站里的用例也吃同一套筛选轴。"""
    boss, h = await make_user("d600d", admin=True)
    pid = await _proj(client, h, "D600回收站")
    now = datetime.now(UTC)
    live = await _case(session, pid, boss.id, now, env_id="env-e1", status="normal")
    dead = await _case(session, pid, boss.id, now, env_id="env-e1", status="recycled")
    await session.commit()
    # 正常视图：只看到 live
    got, _ = await _list(client, h, pid, env_id="env-e1")
    assert set(got) == {live.id}
    # 回收站视图：只看到 dead，且 env_id 筛选同样生效
    got, _ = await _list(client, h, pid, env_id="env-e1", recycled=True)
    assert set(got) == {dead.id}
    got, _ = await _list(client, h, pid, env_id="env-e2", recycled=True)
    assert got == []

