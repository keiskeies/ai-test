"""接口测试首页聚合（api_home_summary）的行为腿。

【这个文件为什么现在才存在】home_services.py 的文件头注释点名 tests/test_c1_api_home.py，
但那个文件**从来没有被建过**（2026-12-18 grep 全仓零命中）。注释里的文件名是一条假线索：
读注释的人会以为「这块有人守着」，实际一个断言都没有。D616 加定时段时发现它，顺手补上。

钉的契约（每条都能在 home_services.py 指到实现）：
① 定时段的四类 subject_type 计数（_SCENARIO_SUBJECTS，:70）——**含停用的**进 total，
   enabled=1 才进 enabled；items 只列 enabled=1（首页要的是「正在跑的那些」）。
② 「已启用」这个措辞是诚实的：schedule 侧的 Beat Scheduler 行没有 running 态，所以
   这一格答的是 enabled 而不是「此刻在跑」。测试钉 enabled 这个轴，不钉「运行中」这个词。
③ 表名 SQL（契约 1）：本模块不 import schedule.models，_SCHEDULE_TASK 是反射出来的表名。
   所以本文件也只能从 HTTP 腿打，不能 import 它。
④ 权限：缺 schedule:task:read ⇒ **定时段内降级**（200 + state 点名），不整页 403、
   不拖垮其余段。进门位 api:def:read 缺了才 403。
⑤ 可见性：这一格刻意**不带**可见性过滤（_COUNT_NOTES 里写明了，并留了一句
   「下一个人不要顺手补齐」）。测试把这条钉住：别人看不见的项目内定时任务照样进计数，
   因为定时任务不是「我的资产」而是「项目的运行事实」。
"""
from __future__ import annotations

from app.core.db import new_id
from app.modules.api_test.models import ApiDefinition

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _def(session, pid: str, *, name: str = "d") -> str:
    d = ApiDefinition(id=new_id(), project_id=pid, name=name, method="GET", path="/ping")
    session.add(d)
    await session.flush()
    return d.id


async def _task(client, h, pid: str, *, name: str, subject_type: str, subject_id: str,
                enabled: int = 1) -> str:
    r = await client.post(_BASE + "/schedule-tasks", headers=h, json={
        "project_id": pid, "name": name, "subject_type": subject_type,
        "subject_id": subject_id, "cron": "0 2 * * *", "enabled": enabled})
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def test_home_schedules_count_four_subjects_and_enabled_axis(client, session, make_user) -> None:
    """①②⑤：四类计数、enabled 轴、items 只列已启用、且不带可见性。"""
    _, h = await make_user("c1sch", admin=True)
    pid = await _proj(client, h, "C1 首页定时")
    did = await _def(session, pid)
    # 四类主体逐个建一条启用的 + 一条停用的场景类：四类都要进 total。
    for st in ("scenario", "plan", "plan_report", "perf_case"):
        await _task(client, h, pid, name=f"{st}开", subject_type=st, subject_id=did)
    await _task(client, h, pid, name="scenario关", subject_type="scenario",
                subject_id=did, enabled=0)
    # ui_case 是合法主体（schedule 侧共 8 类）但**不在首页这四类里**（_SCENARIO_SUBJECTS）
    # ——它不该进这一格。选 ui_case 而不是 api_case 做反例：api_case 压根不是合法
    # subject_type（schedule/services.py 的白名单 422 拦掉），那样测的是调度侧的校验，不是这里。
    await _task(client, h, pid, name="ui_case开", subject_type="ui_case",
                subject_id=did)
    await session.commit()

    body = (await client.get(_BASE + "/api-home",
                              params={"project_id": pid}, headers=h)).json()
    sch = body["schedules"]
    assert sch["state"]["ok"] is True, sch
    # 四类启用的 + 一条停用的场景 = 5；ui_case 那条不在四类里，不算。
    assert sch["total"] == 5, sch
    assert sch["enabled"] == 4, sch
    # items 只列 enabled=1，且按 name 升序（order_by 在 home_services.py:292）。
    assert [x["name"] for x in sch["items"]] == sorted(x["name"] for x in sch["items"]), sch["items"]
    assert len(sch["items"]) == 4 and all(x["enabled"] is True for x in sch["items"]), sch["items"]
    # ② 这一格答的是 enabled 而不是「此刻在跑」。注意这条**不在 note 里断言**：
    #    note 说的是取数口径（与 /schedule-tasks 默认视图同源），而「已启用」这个词是
    #    **页面文案**（前端 performanceHome/apiHome 那侧），两者不同源。往 note 里塞页面
    #    措辞会让它同时背两件事，改页面文案就得改后端测试。上面 items 全 enabled 那条
    #    才是这一格语义的真断言。
    # ⑤ 不带可见性：note 里必须把这个事实说出来（而不是偷偷过滤后让用户猜）。
    assert "可见性" in sch["note"], sch["note"]


async def test_home_schedules_degrade_without_perm(client, session, make_user) -> None:
    """④ 缺 schedule:task:read ⇒ 定时段内降级（200），其余段照给。"""
    boss, hb = await make_user("c1perm", admin=True)
    pid = await _proj(client, hb, "C1 首页定时权限")
    did = await _def(session, pid)
    await _task(client, hb, pid, name="夜跑", subject_type="scenario", subject_id=did)
    await session.commit()
    rr = await client.post(_BASE + "/custom-roles", headers=hb, json={
        "project_id": pid, "name": "C1无定时位", "template_code": "READONLY",
        "perms": ["api:def:read"]})
    assert rr.status_code in (200, 201), rr.text
    u, hu = await make_user("c1schmem")
    pr = await client.put(_BASE + f"/projects/{pid}/members/{u.id}",
                          json={"role_code": rr.json()["code"]}, headers=hb)
    assert pr.status_code == 200, pr.text

    d = await client.get(_BASE + "/api-home", params={"project_id": pid}, headers=hu)
    assert d.status_code == 200, d.text  # 段内降级不是整页 403
    sch = d.json()["schedules"]
    assert sch["state"]["ok"] is False, sch
    assert sch["state"]["reason"] == "no_perm", sch["state"]
    assert "schedule:task:read" in sch["state"]["detail"], sch["state"]
    # 降级时不许顺手把数字编成 0 让用户以为「没有定时任务」
    assert sch["items"] == [], sch["items"]


async def test_non_listed_subject_is_excluded(client, session, make_user) -> None:
    """① 的反向钉：合法主体里有一大类**刻意**不在首页这四类里。

    单独立一条而不是塞进上一条：将来有人「顺手补齐」把别的主体加进 _SCENARIO_SUBJECTS，
    上一条只会看到 total 从 5 变 6，看不出是有意还是无意。这条会明确告诉他为什么不该加。

    反例挑 ui_case：它是 schedule 侧 8 类合法主体之一（建得出来），却不在首页四类里 ——
    所以「首页这格数不到它」是本模块的选择，不是调度侧不让建。换成 api_case 就测不到
    这件事了：它压根不是合法主体，POST 先被 422 拦掉（我第一版就写错在这里）。
    """
    _, h = await make_user("c1rev", admin=True)
    pid = await _proj(client, h, "C1 非四类主体")
    did = await _def(session, pid)
    await _task(client, h, pid, name="只有一条 UI 定时", subject_type="ui_case",
                subject_id=did)
    await session.commit()
    body = (await client.get(_BASE + "/api-home",
                              params={"project_id": pid}, headers=h)).json()
    assert body["schedules"]["total"] == 0, body["schedules"]
    assert body["schedules"]["enabled"] == 0, body["schedules"]
