"""E2（4.5 性能首页 + 性能定时）：/performance-home 的行为腿 + perf_case 定时触发的派发腿。

钉的契约（每条都能在 `home_services.py` 指到实现）：
① 同源红线——首页用例数（normal / 回收站 / jmx）与 /performance-cases 列表行一致；
   报告总数/按状态与 /performance-runs 列表行一致（谓词就是照抄列表那一条）。
② 近 7 天 = 7×24h（8 天前的场次不进 this_week）；日历按 UTC 日切、窗内才进、
   0 执行的日不补格（40 天前的场次既不进周窗也不进日历）。
③ 「运行中任务」诚实口径：running 恒 null + note 说「无运行中数据源」——不画 0。
④ 定时计数走表名 SQL（契约 1）：只数 subject_type='perf_case'，enabled 轴可拆。
⑤ 权限：进门位 performance:report:read 缺位 403；内容位 performance:case:read /
   schedule:task:read 缺位段内降级「空 + 点名」（200，不拖垮整页）；非成员 403。
⑥ 定时触发一次（派发级验收，不起 Celery/服务）：fire 回执 ok + case_id、
   last_run 落回执（前端 LastRunCell 的 perf_case 分支吃这个形状）。

服务模块不需要本文件接线：`performance.home_services` 早在 main.py 的 _SERVICE_MODULES
里（174 行，HEAD 即如此），conftest 的 create_app() 会把路由投影出来——所以这里不 import
它，只从 HTTP 腿打，免得留一条"看着像在触发注册、其实注册与它无关"的误导性 import。
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

from app.core.db import new_id
from app.modules.performance.models import PerfCase, PerfRun
from app.modules.schedule import service as sched_svc

_BASE = "/api/v1"


class _SpyCelery:
    def __init__(self) -> None:
        self.sent: list = []

    def send_task(self, name, args=None, **kw):
        self.sent.append((name, args, kw))


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _case(session, pid: str, *, name: str = "c", status: str = "normal",
                source: str = "request", created_by_name: str | None = None) -> str:
    c = PerfCase(id=new_id(), project_id=pid, name=name, url="http://perf.test/ping",
                 status=status, source=source, created_by_name=created_by_name)
    session.add(c)
    await session.flush()
    return c.id


async def _run(session, pid: str, *, status: str = "passed",
               created_at: datetime | None = None) -> str:
    r = PerfRun(project_id=pid, case_id="c-x", case_name="压测", status=status)
    if created_at is not None:
        r.created_at = created_at
    session.add(r)
    await session.flush()
    return r.id


async def test_home_counts_are_the_same_predicate_as_lists(client, session, make_user) -> None:
    """① 首页的数 == 列表的数（各数各的谓词是分叉的唯一成因，这里谓词照抄列表）。"""
    _, h = await make_user("e2hsum", admin=True)
    pid = await _proj(client, h, "E2 首页同源")
    await _case(session, pid, name="在库一")
    await _case(session, pid, name="jmx导的", source="jmx")
    await _case(session, pid, name="回收的", status="recycled")
    await _run(session, pid, status="passed")
    await _run(session, pid, status="failed")
    await _run(session, pid, status="error")
    await session.commit()

    live = (await client.get(_BASE + "/performance-cases", params={"project_id": pid},
                             headers=h)).json()["items"]
    trash = (await client.get(_BASE + "/performance-cases",
                              params={"project_id": pid, "recycled": "true"},
                              headers=h)).json()["items"]
    runs = (await client.get(_BASE + "/performance-runs", params={"project_id": pid},
                             headers=h)).json()["items"]

    home = await client.get(_BASE + "/performance-home", params={"project_id": pid}, headers=h)
    assert home.status_code == 200, home.text
    body = home.json()
    assert body["cases"]["state"]["ok"] is True
    assert body["cases"]["total"] == len(live) == 2, body
    assert body["cases"]["recycled"] == len(trash) == 1, body
    assert body["cases"]["jmx"] == 1, body
    assert body["reports"]["total"] == len(runs) == 3, body
    assert body["reports"]["by_status"] == {"passed": 1, "failed": 1, "error": 1}, body
    # ③ 运行中：诚实的空，不是编的 0
    assert body["running"]["running"] is None
    assert "无运行中数据源" in body["running"]["note"], body["running"]


async def test_home_week_window_and_utc_calendar(client, session, make_user) -> None:
    """② 周窗 7×24h + 日历 UTC 日切、窗外不进、空日不补格。"""
    _, h = await make_user("e2hcal", admin=True)
    pid = await _proj(client, h, "E2 首页日历")
    now = datetime.now(UTC)
    yesterday = (now.replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=1)
                 + timedelta(hours=12))
    await _run(session, pid, created_at=now)                       # 今天，本周
    await _run(session, pid, created_at=yesterday)                 # 昨天，本周
    await _run(session, pid, created_at=now - timedelta(days=8))   # 8 天前：本周外、日历内
    await _run(session, pid, created_at=now - timedelta(days=40))  # 40 天前：两个窗都外
    await session.commit()

    body = (await client.get(_BASE + "/performance-home",
                             params={"project_id": pid}, headers=h)).json()
    assert body["reports"]["total"] == 4, body
    assert body["reports"]["this_week"] == 2, body  # 8 天前那条不算「近 7 天」
    cal = {x["day"]: x["count"] for x in body["reports"]["calendar"]}
    today = now.strftime("%Y-%m-%d")
    yday = yesterday.strftime("%Y-%m-%d")
    assert cal.get(today) == 1 and cal.get(yday) == 1, cal
    assert cal.get((now - timedelta(days=8)).strftime("%Y-%m-%d")) == 1, cal
    assert (now - timedelta(days=40)).strftime("%Y-%m-%d") not in cal, cal
    # 0 执行的日不补格：28 天窗口里只有 3 个有数日
    assert len(body["reports"]["calendar"]) == 3, cal


async def test_home_schedule_counts_and_content_perm_degrade(client, session, make_user) -> None:
    """④ perf_case 定时计数（表名 SQL）+ ⑤ 内容位缺位逐段降级（200 不 403）。"""
    boss, hb = await make_user("e2hsch", admin=True)
    pid = await _proj(client, hb, "E2 首页定时")
    cid = await _case(session, pid)
    await session.commit()
    for name, enabled in (("夜跑开", 1), ("夜跑关", 0)):
        r = await client.post(_BASE + "/schedule-tasks", headers=hb, json={
            "project_id": pid, "name": name, "subject_type": "perf_case",
            "subject_id": cid, "cron": "0 2 * * *", "enabled": enabled})
        assert r.status_code == 201, r.text
    # 非 perf 主体不进首页这格（表名 SQL 的 WHERE 里有 subject_type）
    r = await client.post(_BASE + "/schedule-tasks", headers=hb, json={
        "project_id": pid, "name": "场景夜跑", "subject_type": "scenario",
        "subject_id": "s-dummy", "cron": "0 3 * * *"})
    assert r.status_code == 201, r.text

    body = (await client.get(_BASE + "/performance-home",
                             params={"project_id": pid}, headers=hb)).json()
    assert body["schedules"]["state"]["ok"] is True
    assert body["schedules"]["total"] == 2 and body["schedules"]["enabled"] == 1, body
    # D1092：明细出参补列（只读 join，不改表/不改写入）——被测用例名与创建人姓名。
    by_name = {it["name"]: it for it in body["schedules"]["items"]}
    assert set(by_name) == {"夜跑开", "夜跑关"}, body["schedules"]["items"]
    for it in by_name.values():
        assert it["subject_name"] == "c", it
        assert it["created_by_name"] == "e2hsch", it
        assert it["subject_id"] == cid and it["created_by_name"] != boss.id

    # 只给进门位 + 用例位，缺 schedule:task:read ⇒ 定时段降级点名，其余段照给
    rr = await client.post(_BASE + "/custom-roles", headers=hb, json={
        "project_id": pid, "name": "E2无定时位", "template_code": "READONLY",
        "perms": ["performance:report:read", "performance:case:read"]})
    assert rr.status_code in (200, 201), rr.text
    u, hu = await make_user("e2schmem")
    pr = await client.put(_BASE + f"/projects/{pid}/members/{u.id}",
                          json={"role_code": rr.json()["code"]}, headers=hb)
    assert pr.status_code == 200, pr.text
    d = await client.get(_BASE + "/performance-home", params={"project_id": pid}, headers=hu)
    assert d.status_code == 200, d.text  # 段内降级不是整页 403
    db = d.json()
    assert db["schedules"]["state"] == {"ok": False, "reason": "no_perm",
                                        "detail": "缺 schedule:task:read"}, db["schedules"]
    assert db["schedules"]["total"] == 0 and db["schedules"]["enabled"] == 0
    assert db["cases"]["state"]["ok"] is True and db["cases"]["total"] == 1, db

    # 缺用例位、有定时位 ⇒ 用例段降级、定时段给数（两段互不拖累）
    rr2 = await client.post(_BASE + "/custom-roles", headers=hb, json={
        "project_id": pid, "name": "E2无用例位", "template_code": "READONLY",
        "perms": ["performance:report:read", "schedule:task:read"]})
    u2, hu2 = await make_user("e2casemem")
    pr2 = await client.put(_BASE + f"/projects/{pid}/members/{u2.id}",
                           json={"role_code": rr2.json()["code"]}, headers=hb)
    assert pr2.status_code == 200, pr2.text
    d2 = (await client.get(_BASE + "/performance-home",
                           params={"project_id": pid}, headers=hu2)).json()
    assert d2["cases"]["state"] == {"ok": False, "reason": "no_perm",
                                    "detail": "缺 performance:case:read"}, d2["cases"]
    assert d2["schedules"]["total"] == 2 and d2["schedules"]["state"]["ok"] is True


async def test_home_cases_visibility_without_owner_column(client, session, make_user) -> None:
    """可见性尺的行为钉：perf_case 没有 owner 列，普通成员只数 project_public 行。

    这条同时是「借 shared 的 _is_project_admin 而不是 visible_clause」的存在理由：
    PerfCase 无 owner_id，走 visible_clause 的非管理员路径会 AttributeError
    （E1 的 perf_case_list 同一潜在雷，跨 agent 需求已上报 leader）。
    """
    boss, hb = await make_user("e2hvis", admin=True)
    pid = await _proj(client, hb, "E2 首页可见性")
    await _case(session, pid, name="公开例")
    c = PerfCase(id=new_id(), project_id=pid, name="私有例", url="http://perf.test/p",
                 project_public=False)
    session.add(c)
    await session.commit()

    rr = await client.post(_BASE + "/custom-roles", headers=hb, json={
        "project_id": pid, "name": "E2全读", "template_code": "READONLY"})
    u, hu = await make_user("e2vismem")
    pr = await client.put(_BASE + f"/projects/{pid}/members/{u.id}",
                          json={"role_code": rr.json()["code"]}, headers=hb)
    assert pr.status_code == 200, pr.text

    body = (await client.get(_BASE + "/performance-home",
                             params={"project_id": pid}, headers=hu)).json()
    # READONLY 模板是 `*:read`，不持 *:delete ⇒ 非管理员视角：私有行不进数
    assert body["cases"]["total"] == 1, body
    assert body["cases"]["state"]["ok"] is True
    admin_body = (await client.get(_BASE + "/performance-home",
                                   params={"project_id": pid}, headers=hb)).json()
    assert admin_body["cases"]["total"] == 2, admin_body  # 管理员全见


async def test_home_gate_and_membership(client, session, make_user) -> None:
    """⑤ 进门位缺位 403（内容位再全也不放行）；非成员 403（ensure_project_access）。"""
    boss, hb = await make_user("e2hgate", admin=True)
    pid = await _proj(client, hb, "E2 首页门")

    rr = await client.post(_BASE + "/custom-roles", headers=hb, json={
        "project_id": pid, "name": "E2无进门位", "template_code": "READONLY",
        "perms": ["performance:case:read", "schedule:task:read"]})
    u, hu = await make_user("e2hgmem")
    pr = await client.put(_BASE + f"/projects/{pid}/members/{u.id}",
                          json={"role_code": rr.json()["code"]}, headers=hb)
    assert pr.status_code == 200, pr.text
    r = await client.get(_BASE + "/performance-home", params={"project_id": pid}, headers=hu)
    assert r.status_code == 403, r.text

    _, hout = await make_user("e2hgout")
    r2 = await client.get(_BASE + "/performance-home", params={"project_id": pid}, headers=hout)
    assert r2.status_code == 403, r2.text


async def test_perf_schedule_fire_lasts_receipt(client, session, make_user,
                                                monkeypatch, app) -> None:
    """⑥ 定时触发一次的派发级验收（不起 Celery）：perf_case 任务 fire 后
    last_run 落「ok + run_id + case_id」的回执（异步化预建 queued run 行）——这正是
    前端 LastRunCell perf_case 分支要画的形状（「已投递压测」而不是「未产生执行」）。"""
    _, h = await make_user("e2hfire", admin=True)
    spy = _SpyCelery()
    monkeypatch.setattr(sched_svc, "_celery_client", lambda: spy)

    pid = await _proj(client, h, "E2 首页fire")
    cid = await _case(session, pid)
    await session.commit()
    r = await client.post(_BASE + "/schedule-tasks", headers=h, json={
        "project_id": pid, "name": "夜跑", "subject_type": "perf_case",
        "subject_id": cid, "cron": "0 2 * * *"})
    assert r.status_code == 201, r.text
    task_id = r.json()["id"]

    receipt = await sched_svc.fire_task(task_id)
    assert receipt["ok"] is True and receipt["case_id"] == cid
    # 异步化：fire 预建 queued run 行，回执带 run_id（worker 按它认领）
    run_id = receipt["run_id"]
    assert run_id, "异步化后 perf 回执必须带预建的 run_id"
    assert len(spy.sent) == 1 and spy.sent[0][0] == "perf_case.run"
    assert spy.sent[0][1][3] == run_id, "投递第 4 参必须是预建的 run_id"

    # fire 用独立会话写 last_run；本会话先 commit 换快照再读
    await session.commit()
    lst = (await client.get(_BASE + "/schedule-tasks", params={"project_id": pid},
                            headers=h)).json()["items"]
    task = next(x for x in lst if x["id"] == task_id)
    assert task["last_run"]["ok"] is True and task["last_run"]["case_id"] == cid, task["last_run"]
    assert task["last_run"]["run_id"] == run_id, task["last_run"]

    # 首页定时格仍然只数 perf_case 任务（fire 不改变计数形状）
    body = (await client.get(_BASE + "/performance-home",
                             params={"project_id": pid}, headers=h)).json()
    assert body["schedules"]["total"] == 1 and body["schedules"]["enabled"] == 1, body


async def test_home_recent_cases_and_reports_are_newest_first(client, session, make_user) -> None:
    """D618 段⑤⑥：首页两块「最近」列表 —— 取最新的 5 条、倒序、两块各自截断。

    钉三件容易悄悄退化的事：
    ① **条数上限 5**：首页答「刚才动过什么」，不是「全部」（列表页才答全部）。
    ② **倒序**：最近 = 最新在前。造 7 条只为看第 6、7 条被截掉——条数对了但顺序错了也是坏的。
    ③ **截掉的必须是最旧的**，不是随机的五条（写个 limit 5 不写 order_by 也能过①）。

    时间全部手动排：id 是随机 uuid，靠默认顺序测不出「谁在前」。
    """
    _, h = await make_user("e2hrec", admin=True)
    pid = await _proj(client, h, "E2 首页最近")
    now = datetime.now(UTC)
    # 7 条用例：造 7 条才测得出截断（造 5 条以内时截断与「没截断」不可区分）。
    cids: list[str] = []
    for i in range(7):
        cid = await _case(session, pid, name=f"用例{i}",
                           created_by_name=("张三" if i == 0 else None))
        c = await session.get(PerfCase, cid)
        assert c is not None
        c.updated_at = now - timedelta(minutes=i)  # 越靠后造得越旧
        cids.append(cid)
    rids: list[str] = []
    for i in range(6):
        rids.append(await _run(session, pid, created_at=now - timedelta(minutes=i)))
    await session.commit()

    body = (await client.get(_BASE + "/performance-home",
                              params={"project_id": pid}, headers=h)).json()
    rc, rr = body["recent_cases"], body["recent_runs"]
    assert rc["state"]["ok"] is True, rc
    assert rr["state"]["ok"] is True, rr
    # ① 各截到 5 条
    assert len(rc["items"]) == 5, rc
    assert len(rr["items"]) == 5, rr
    # ② 倒序：第一条是刚动过的那条
    assert rc["items"][0]["id"] == cids[0], rc["items"][0]
    assert rr["items"][0]["id"] == rids[0], rr["items"][0]
    # ③ 被截掉的是最旧那两条，不是别的五条
    shown = {x["id"] for x in rc["items"]}
    assert shown == set(cids[:5]), (shown, cids)
    # D1092：最近用例出参补 created_at / created_by_name（既有列透出，空值如实 None）。
    first = rc["items"][0]
    assert first["created_at"] and first["created_by_name"] == "张三", first
    assert rc["items"][1]["created_by_name"] is None, rc["items"][1]


async def test_home_recent_sections_degrade_independently(client, session, make_user) -> None:
    """D618 权限腿：缺 performance:case:read ⇒ 最近用例点名降级，**最近报告照给**。

    与既有的 ④/⑤（定时段降级）同款：进门位缺了才整页 403，内容位缺了只降级那一段。
    本条真正要钉的是「两块各看各的内容位」——一块缺位不许拖垮另一块：首页的价值就在
    「一眼看到刚才动过什么」，用例那块黑掉时报告那块还得能看。
    """
    boss, hb = await make_user("e2hrecperm", admin=True)
    pid = await _proj(client, hb, "E2 首页最近权限")
    await _case(session, pid)
    await _run(session, pid)
    await session.commit()
    # 只给进门位（= 报告位），刻意不给用例位
    rr = await client.post(_BASE + "/custom-roles", headers=hb, json={
        "project_id": pid, "name": "E2只读报告位", "template_code": "READONLY",
        "perms": ["performance:report:read"]})
    assert rr.status_code in (200, 201), rr.text
    u, hu = await make_user("e2hreccmem")
    pr = await client.put(_BASE + f"/projects/{pid}/members/{u.id}",
                          json={"role_code": rr.json()["code"]}, headers=hb)
    assert pr.status_code == 200, pr.text

    d = await client.get(_BASE + "/performance-home", params={"project_id": pid}, headers=hu)
    assert d.status_code == 200, d.text  # 段内降级不是整页 403
    b = d.json()
    assert b["recent_cases"]["state"] == {"ok": False, "reason": "no_perm",
                                          "detail": "缺 performance:case:read"}, b["recent_cases"]
    assert b["recent_runs"]["state"]["ok"] is True, b["recent_runs"]
    assert len(b["recent_runs"]["items"]) == 1, b["recent_runs"]
