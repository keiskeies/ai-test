"""D593 前置：报告的「触发方式」（trigger_source）。

钉六条：
① 界面点执行 → 出参 trigger_source == 'manual'。
② 定时 fire → 'schedule'（schedule 侧是 raw SQL INSERT，这条同时钉住列名没写错）。
③ 存量行（没写过这一列）出参是 **null**，不是被兜成 'manual'——「触发方式未知」与
   「手动跑的」是两句不同的话。
④ 筛选生效：manual/schedule 各只取回自己那一档。
⑤ 非法值 → 422 且 details.allowed 给出合法集，不静默当没传。
⑥ 排序轴可用：按 trigger_source 排能取回（NULL 档在最前，见服务层注释）。

①② 走真投递：inline 模式下 _enqueue_perf_case 不投 broker，schedule 侧直接调
_precreate_perf_run（它是 raw SQL，正好验列名）。其余用 ORM 种行（同 test_perf_report_sort）。
"""
from __future__ import annotations

from sqlalchemy import select

from app.core.db import new_id
from app.modules.performance.models import PerfCase, PerfRun

_BASE = "/api/v1"


async def _project(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _seed(session, pid: str, *, trigger: str | None) -> str:
    """一条终态 run，带/不带触发方式。trigger=None 模拟「0122 加列前跑的」存量行。"""
    rid = new_id()
    session.add(PerfRun(id=rid, project_id=pid, case_id=new_id(), case_name="压测用例A",
                        status="passed", total_requests=10, success=10,
                        trigger_source=trigger))
    return rid


async def test_界面点执行写manual(client, make_user, session) -> None:
    """① 界面上点执行 → manual。这一档由 _enqueue_perf_case 自己写，不由调用方传参。"""
    from app.modules.performance import services

    _, h = await make_user("d593a", admin=True)
    pid = await _project(client, h, "D593 触发 1")
    case_id = new_id()
    session.add(PerfCase(id=case_id, project_id=pid, name="下单压测", method="GET",
                          url="/ping", duration_seconds=1, concurrency=1))
    await session.commit()

    # inline 模式：不探 broker，同进程 create_task 跑。这里只要 queued 行的那一格，
    # 真跑不跑无所谓（本条不钉终态）。
    run_id = await services._enqueue_perf_case(session, await session.get(PerfCase, case_id),
                                               actor={"user_id": None}, transport=None)
    found = (await session.execute(
        select(PerfRun).where(PerfRun.id == run_id))).scalar_one()
    assert found.trigger_source == "manual", "界面那条腿的触发方式没写 manual"


async def test_定时fire写schedule(client, make_user, session) -> None:
    """② 定时任务到点投 → schedule。schedule 侧是 raw SQL INSERT，这条同时验列名拼对了。"""
    from app.modules.schedule.service import _precreate_perf_run

    _, h = await make_user("d593b", admin=True)
    pid = await _project(client, h, "D593 触发 2")
    run_id = await _precreate_perf_run(session, pid, new_id(), "定时压的用例", None)
    await session.commit()
    found = (await session.execute(
        select(PerfRun).where(PerfRun.id == run_id))).scalar_one()
    assert found.trigger_source == "schedule"


async def test_存量行出参是null不兜成manual(client, make_user, session) -> None:
    """③ 没写过这一列的行出参 null。兜成 manual 就是把「不知道」说成「手动跑的」。"""
    _, h = await make_user("d593c", admin=True)
    pid = await _project(client, h, "D593 触发 3")
    rid = _seed(session, pid, trigger=None)
    await session.commit()
    r = await client.get(_BASE + f"/performance-reports/{rid}", headers=h,
                         params={"project_id": pid})
    assert r.status_code == 200, r.text
    got = r.json()["trigger_source"]
    assert got is None, (
        "存量行被兜成了非 null —— 「触发方式未知」这一档就没了")


async def test_筛选只取回自己那一档(client, make_user, session) -> None:
    """④ manual / schedule 各筛各的，且都筛不到 null 那一档。"""
    _, h = await make_user("d593d", admin=True)
    pid = await _project(client, h, "D593 筛选 1")
    for t in ("manual", "manual", "schedule", None):
        _seed(session, pid, trigger=t)
    await session.commit()

    m = await client.get(_BASE + "/performance-runs", headers=h,
                         params={"project_id": pid, "trigger_source": "manual",
                                 "size": 50})
    assert m.status_code == 200, m.text
    assert len(m.json()["items"]) == 2, "manual 档筛出了不是 2 条"
    assert all(i["trigger_source"] == "manual" for i in m.json()["items"])

    s = await client.get(_BASE + "/performance-runs", headers=h,
                         params={"project_id": pid, "trigger_source": "schedule",
                                 "size": 50})
    assert s.status_code == 200, s.text
    assert len(s.json()["items"]) == 1, "schedule 档筛出了不是 1 条"


async def test_非法触发方式422不静默当没传(client, make_user, session) -> None:
    """⑤ 非法值 422，details.allowed 给出合法集。"""
    _, h = await make_user("d593e", admin=True)
    pid = await _project(client, h, "D593 筛选 2")
    await session.commit()
    r = await client.get(_BASE + "/performance-runs", headers=h,
                         params={"project_id": pid, "trigger_source": "cron"})
    assert r.status_code == 422, "筛个不存在的值却返回了 200 —— 会被当成「筛选没生效」"
    assert set(r.json()["details"]["allowed"]) == {"manual", "schedule"}


async def test_触发方式可排序(client, make_user, session) -> None:
    """⑥ 排序轴收得下 trigger_source（非法轴会 422，能取回就说明白名单里有它）。"""
    _, h = await make_user("d593f", admin=True)
    pid = await _project(client, h, "D593 排序 1")
    for t in ("schedule", "manual", None):
        _seed(session, pid, trigger=t)
    await session.commit()
    r = await client.get(_BASE + "/performance-runs", headers=h,
                         params={"project_id": pid, "sort_field": "trigger_source",
                                 "sort_order": "ascend", "size": 50})
    assert r.status_code == 200, r.text
    assert len(r.json()["items"]) == 3

