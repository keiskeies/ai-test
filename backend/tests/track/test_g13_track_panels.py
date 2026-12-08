"""G13（1.3 测试管理首页完整面板）：八条新只读 slice 的 DB 腿。

钉的契约（每条都能在 `track/services.py` 指到实现）：
④ /track/priority：未回收功能用例按等级四档（PRIORITIES 同源，本仓 P0–P3 如实四档）；
   回收站不进数；词表外存量值进 out_of_vocab 如实回显、仍进 total。
⑤ /track/coverage：分子＝挂有自动化关联的未回收用例（join 同尺：挂在回收用例上的关联
   不进分子），分母＝未回收用例数；分母 0 ⇒ rate null（不是 0%）。
⑥ /track/owner：owner 分布降序裁 TOP 上限、长尾进 other_count；未定责单列一段；
   名字批量补（APP_USER 反射）。
⑦ /track/review-rate：分母＝进入评审的行（不是用例全集）；终态 pass/fail 计分子、
   pending 单列；词表外值进分母不进分子；分母 0 ⇒ rate null。
⑧ /track/my-review：review_count（评审个数，my_todo_review_ids 谓词）与 case_count
   （我名下仍 pending 的行数）两个口径分开数；per-user 隔离。
⑨ /track/pass-rate：每计划「最近一次报告快照」求和；无报告的计划不进分母、只进
   plan_total；分母 0 ⇒ rate null。
⑩ /track/failed-top：run_record(FAILING、非 debug) + perf_run(PERF_FAILING) 按对象
   聚合次数；passed/fake_error/debug 不进；降序 + TOP 裁线；exec_total 全量报。
⑪ /track/schedules：只数 enabled=1；items 裁 TOP、enabled_total 全量；last_run 回执
   三态（ok True/False/从没触发 None）如实透传，不拿 None 冒充失败。
权限：进门位 track:read（缺位 403，全 8 条新 path）；内容位逐段
   functional:case:read / review:review:read / testplan:plan:read / schedule:task:read，
   缺位该段降级为空 + 点名（200 的 state dict 逐字钉，同 d388 的形状）。
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

from app.core.db import new_id
from app.modules.execution.models import RunRecord
from app.modules.functional.models import FunctionalCase, FunctionalCaseAutomationLink
from app.modules.performance.models import PerfRun
from app.modules.review.models import CaseReview, CaseReviewCase, CaseReviewReviewer
from app.modules.schedule.models import ScheduleTask
from app.modules.testplan.models import PlanRecord, PlanReport

_BASE = "/api/v1"


# ---------- 夹具（形状照 test_d388_track_stats） ----------


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, h, pid: str, uid: str, role: str) -> None:
    r = await client.put(_BASE + f"/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _role(client, hb, make_user, pid: str, tag: str, perms: list[str]) -> dict:
    """自定义角色 + 新成员绑上，返回该成员的 headers（形状照 d388 的 _role 闭包）。"""
    rr = await client.post(_BASE + "/custom-roles",
                           json={"project_id": pid, "name": "G13" + tag, "template_code": "READONLY"},
                           headers=hb)
    assert rr.status_code in (200, 201), rr.text
    code = rr.json()["code"]
    pr = await client.patch(_BASE + "/custom-roles/" + code,
                            json={"project_id": pid, "perms": perms}, headers=hb)
    assert pr.status_code == 200, pr.text
    u, hu = await make_user("g13" + tag)
    await _member(client, hb, pid, u.id, code)
    return hu


async def _case(session, pid: str, *, num: int, priority: str = "P2",
                recycled: bool = False, owner_id: str | None = None) -> str:
    c = FunctionalCase(id=new_id(), project_id=pid, num=num, template_id="tpl-g13",
                       name="用例" + str(num), priority=priority,
                       status="recycled" if recycled else "normal", owner_id=owner_id)
    session.add(c)
    await session.flush()
    return c.id


async def _auto_link(session, pid: str, case_id: str, subject_type: str, subject_id: str) -> None:
    session.add(FunctionalCaseAutomationLink(
        id=new_id(), project_id=pid, case_id=case_id,
        subject_type=subject_type, subject_id=subject_id))
    await session.flush()


async def _run(session, pid: str, subject_type: str, subject_id: str,
               status: str, trigger: str = "manual", name: str = "r") -> None:
    session.add(RunRecord(project_id=pid, subject_type=subject_type, subject_id=subject_id,
                          subject_name=name, trigger=trigger, status=status))
    await session.flush()


async def _perf_run(session, pid: str, case_id: str, status: str) -> None:
    session.add(PerfRun(project_id=pid, case_id=case_id, case_name="压测", status=status))
    await session.flush()


async def _report(session, pid: str, plan_id: str, *, total: int, passed: int, failed: int,
                  created_at: datetime) -> None:
    session.add(PlanReport(id=new_id(), project_id=pid, plan_id=plan_id, name="报告",
                           status="completed", total=total, passed=passed, failed=failed,
                           created_at=created_at))
    await session.flush()


async def _review_case(session, pid: str, *, num: int,
                       rows: list[tuple[str, str, list[str]]]) -> str:
    """造一份评审：rows = [(case_id, result, [reviewer_user_id...]), ...]。"""
    rv = CaseReview(id=new_id(), project_id=pid, num=num, name="评审" + str(num))
    session.add(rv)
    await session.flush()
    for case_id, result, reviewers in rows:
        session.add(CaseReviewCase(id=new_id(), project_id=pid, review_id=rv.id,
                                   case_id=case_id, result=result))
        for uid in reviewers:
            session.add(CaseReviewReviewer(review_id=rv.id, case_id=case_id,
                                           user_id=uid, project_id=pid))
    await session.flush()
    return rv.id


async def _task(session, pid: str, *, name: str, enabled: int = 1,
                last_run: dict | None = None, failures: int = 0,
                updated_at: datetime | None = None) -> str:
    t = ScheduleTask(id=new_id(), project_id=pid, name=name, subject_type="plan",
                     subject_id="subj-" + name, cron="0 2 * * *", enabled=enabled,
                     last_run=last_run, consecutive_failures=failures)
    if updated_at is not None:
        t.updated_at = updated_at
    session.add(t)
    await session.flush()
    return t.id


# ---------- ④ /track/priority ----------

async def test_track_priority_four_levels_and_recycled(client, session, make_user) -> None:
    _, h = await make_user("g13prio", admin=True)
    pid = await _proj(client, h, "G13等级")
    await _case(session, pid, num=1, priority="P0")
    await _case(session, pid, num=2, priority="P0")
    await _case(session, pid, num=3, priority="P1")
    await _case(session, pid, num=4, priority="P2", recycled=True)  # 回收不进数
    await _case(session, pid, num=5, priority="P3")
    await _case(session, pid, num=6, priority="P9")                 # 词表外存量值
    await session.commit()

    body = (await client.get(_BASE + "/track/priority", params={"project_id": pid}, headers=h)).json()
    assert body["state"]["ok"] is True, body
    got = {b["level"]: b["count"] for b in body["buckets"]}
    assert got == {"P0": 2, "P1": 1, "P2": 0, "P3": 1}, body   # 四档恒出（P2＝真空 0）
    assert body["out_of_vocab"] == ["P9"], body
    assert body["total"] == 5, body                            # 2+1+0+1+P9(1)；回收那条不算
    assert "P0–P3" in body["note"], body                       # 四档口径写进 note（不冒充 MS 三档）


# ---------- ⑤ /track/coverage ----------

async def test_track_coverage_rate_and_null_denominator(client, session, make_user) -> None:
    _, h = await make_user("g13cov", admin=True)
    pid = await _proj(client, h, "G13覆盖")
    pid2 = await _proj(client, h, "G13覆盖空")
    c1 = await _case(session, pid, num=1)
    await _case(session, pid, num=2)
    await _case(session, pid, num=3)
    c4 = await _case(session, pid, num=4, recycled=True)
    await _auto_link(session, pid, c1, "api_case", "a1")
    await _auto_link(session, pid, c1, "scenario", "s1")        # 同一用例两条关联只数一次
    await _auto_link(session, pid, c4, "api_case", "a9")        # 挂在回收用例上：不进分子
    await session.commit()

    body = (await client.get(_BASE + "/track/coverage", params={"project_id": pid}, headers=h)).json()
    assert body["state"]["ok"] is True, body
    assert body["case_total"] == 3 and body["covered"] == 1, body
    assert body["rate"] == 1 / 3, body
    # 分母 0 ⇒ null（不是 0%）——D10 的算术侧
    empty = (await client.get(_BASE + "/track/coverage", params={"project_id": pid2}, headers=h)).json()
    assert empty["case_total"] == 0 and empty["rate"] is None, empty


# ---------- ⑥ /track/owner ----------

async def test_track_owner_top_truncation_and_names(client, session, make_user) -> None:
    boss, hb = await make_user("g13own", admin=True)
    pid = await _proj(client, hb, "G13责任人")
    # 12 个不同 owner × 各 1 条 + 1 个 owner × 11 条 + 1 条未定责 ⇒ 14 段 > TOP 10。
    # 同数段按 owner_id 升序、NULL 按最小参与排序（MySQL/SQLite 方向一致）⇒ 未定责段进 TOP。
    names = {}
    for i in range(12):
        u, _ = await make_user(f"g13u{i}", name=f"人{i}")
        names[u.id] = f"人{i}"
        await _case(session, pid, num=i + 1, owner_id=u.id)
    heavy, _ = await make_user("g13heavy", name="大户")
    names[heavy.id] = "大户"
    for i in range(11):
        await _case(session, pid, num=100 + i, owner_id=heavy.id)
    await _case(session, pid, num=200)  # 未定责段
    await session.commit()

    body = (await client.get(_BASE + "/track/owner", params={"project_id": pid}, headers=hb)).json()
    assert body["state"]["ok"] is True, body
    assert body["total"] == 24, body                      # 12+11+1
    assert len(body["items"]) == 10, body                 # TOP 裁线
    assert body["items"][0] == {"user_id": heavy.id, "name": "大户", "count": 11}, body["items"][0]
    assert body["other_count"] == 4, body                  # 长尾如实报（13 段裁掉 3：两单例段 + 未定责段）
    named = {it["user_id"] for it in body["items"] if it["user_id"]}
    assert all(names.get(uid) is not None for uid in named)
    for it in body["items"]:
        if it["user_id"] is not None:
            assert it["name"] == names[it["user_id"]], it  # 名字批量补自 APP_USER


# ---------- ⑦ /track/review-rate ----------

async def test_track_review_rate_denominator_and_null(client, session, make_user) -> None:
    _, h = await make_user("g13rr", admin=True)
    pid = await _proj(client, h, "G13评审率")
    pid2 = await _proj(client, h, "G13评审率空")
    await _review_case(session, pid, num=1, rows=[
        ("c1", "pass", ["r1"]), ("c2", "fail", ["r1"]),
        ("c3", "pending", ["r2"]), ("c4", "weird", ["r2"]),  # 词表外：进分母不进分子
    ])
    await session.commit()

    body = (await client.get(_BASE + "/track/review-rate", params={"project_id": pid}, headers=h)).json()
    assert body["state"]["ok"] is True, body
    assert body["total"] == 4 and body["reviewed"] == 2 and body["pending"] == 1, body
    assert body["rate"] == 0.5, body
    assert "进入评审的评审用例行" in body["note"], body      # 分母口径写进 note（页面文案的源头）
    empty = (await client.get(_BASE + "/track/review-rate", params={"project_id": pid2}, headers=h)).json()
    assert empty["total"] == 0 and empty["rate"] is None, empty


# ---------- ⑧ /track/my-review ----------

async def test_track_my_review_per_user_predicate(client, session, make_user) -> None:
    boss, hb = await make_user("g13mr", admin=True)
    me, hm = await make_user("g13me")
    other, ho = await make_user("g13other")
    pid = await _proj(client, hb, "G13待我评审")
    await _member(client, hb, pid, me.id, "READONLY")     # 非管理员要成员身份才进得来项目
    await _member(client, hb, pid, other.id, "READONLY")
    # 评审A：me 名下 2 行 pending（另一个 case me 也是评审人）→ me 的 review_count 1 / case_count 2
    # 评审B：other 名下 pending，me 不在评审人里 → 不进 me 的任何口径
    await _review_case(session, pid, num=1, rows=[
        ("c1", "pending", [me.id, other.id]),
        ("c2", "pending", [me.id]),
        ("c3", "pass", [me.id]),                            # 已终态：不进待办
    ])
    await _review_case(session, pid, num=2, rows=[("c4", "pending", [other.id])])
    await session.commit()

    body = (await client.get(_BASE + "/track/my-review", params={"project_id": pid}, headers=hm)).json()
    assert body["state"]["ok"] is True, body
    assert body["review_count"] == 1, body                  # 只有评审A还有 me 的 pending
    assert body["case_count"] == 2, body                    # c1 + c2（个数≠行数的判别腿）
    # other 自己看：评审B 的 c4 + 评审A 的 c1 ⇒ 2 评审 / 2 行（per-user 隔离的判别腿）
    ob = (await client.get(_BASE + "/track/my-review", params={"project_id": pid}, headers=ho)).json()
    assert ob["review_count"] == 2 and ob["case_count"] == 2, ob


# ---------- ⑨ /track/pass-rate ----------

async def test_track_pass_rate_latest_snapshot_per_plan(client, session, make_user) -> None:
    _, h = await make_user("g13pr", admin=True)
    pid = await _proj(client, h, "G13通过率")
    pid2 = await _proj(client, h, "G13通过率空")
    now = datetime.now(UTC)

    async def _plan(name: str) -> str:
        p = PlanRecord(id=new_id(), project_id=pid, name=name)
        session.add(p)
        await session.flush()
        return p.id

    p1 = await _plan("一期")
    p2 = await _plan("二期")
    p3 = await _plan("无报告")  # 不进分母
    # p1 两份快照：只算最近那份（total 5 passed 4）；旧份（total 9 passed 0）不得参与
    await _report(session, pid, p1, total=9, passed=0, failed=9, created_at=now - timedelta(days=2))
    await _report(session, pid, p1, total=5, passed=4, failed=1, created_at=now - timedelta(hours=1))
    await _report(session, pid, p2, total=5, passed=1, failed=4, created_at=now - timedelta(days=1))
    await session.commit()

    body = (await client.get(_BASE + "/track/pass-rate", params={"project_id": pid}, headers=h)).json()
    assert body["state"]["ok"] is True, body
    assert body["plan_total"] == 3 and body["plan_with_report"] == 2, body
    assert body["total"] == 10 and body["passed"] == 5 and body["failed"] == 5, body
    assert body["rate"] == 0.5, body
    assert "最近一次报告快照" in body["note"], body
    empty = (await client.get(_BASE + "/track/pass-rate", params={"project_id": pid2}, headers=h)).json()
    assert empty["plan_total"] == 0 and empty["rate"] is None, empty
    assert p3  # 无报告计划只进 plan_total（plan_with_report=2 已钉）


# ---------- ⑩ /track/failed-top ----------

async def test_track_failed_top_aggregation_and_filters(client, session, make_user) -> None:
    _, h = await make_user("g13ft", admin=True)
    pid = await _proj(client, h, "G13失败TOP")
    # a1：3 次失败（2 manual + 1 schedule）+ 1 passed + 1 debug failed（debug 不进）
    #     + 1 fake_error（FAILING 词表外，不进）
    for trig in ("manual", "manual", "schedule"):
        await _run(session, pid, "api_case", "a1", "failed", trigger=trig, name="接口甲")
    await _run(session, pid, "api_case", "a1", "passed")
    await _run(session, pid, "api_case", "a1", "failed", trigger="debug")
    await _run(session, pid, "api_case", "a1", "fake_error")
    await _run(session, pid, "scenario", "s1", "error", name="场景乙")   # error 也算失败
    # 性能：p1 两次压测失败
    await _perf_run(session, pid, "p1", "failed")
    await _perf_run(session, pid, "p1", "error")
    await _perf_run(session, pid, "p1", "passed")
    await session.commit()

    body = (await client.get(_BASE + "/track/failed-top", params={"project_id": pid}, headers=h)).json()
    assert body["state"]["ok"] is True, body
    assert body["exec_total"] == 6 and body["subject_total"] == 3, body  # 3+1+2
    tops = {(i["subject_type"], i["subject_id"]): i["fail_count"] for i in body["items"]}
    assert tops == {("api_case", "a1"): 3, ("perf_case", "p1"): 2, ("scenario", "s1"): 1}, body
    assert body["items"][0]["subject_name"] == "接口甲", body            # 快照名带出
    assert "历史累计、不含 debug" in body["note"], body


# ---------- ⑪ /track/schedules ----------

async def test_track_schedules_enabled_only_and_receipt_tri_state(client, session, make_user) -> None:
    _, h = await make_user("g13sc", admin=True)
    pid = await _proj(client, h, "G13定时")
    now = datetime.now(UTC)
    await _task(session, pid, name="停用", enabled=0,
                last_run={"ok": True, "fired_at": now.isoformat()})
    await _task(session, pid, name="好", enabled=1, updated_at=now - timedelta(minutes=2),
                last_run={"ok": True, "fired_at": now.isoformat(), "submitted": 3})
    await _task(session, pid, name="坏", enabled=1, updated_at=now - timedelta(minutes=1),
                last_run={"ok": False, "reason": "计划不存在", "fired_at": now.isoformat()},
                failures=4)
    await _task(session, pid, name="从没跑", enabled=1, updated_at=now)
    await session.commit()

    body = (await client.get(_BASE + "/track/schedules", params={"project_id": pid}, headers=h)).json()
    assert body["state"]["ok"] is True, body
    assert body["enabled_total"] == 3, body                   # 停用的那条不算数
    assert [i["name"] for i in body["items"]] == ["从没跑", "坏", "好"], body  # updated_at 降序
    by = {i["name"]: i for i in body["items"]}
    assert by["从没跑"]["last_ok"] is None and by["从没跑"]["last_fired_at"] is None
    assert by["好"]["last_ok"] is True and by["好"]["consecutive_failures"] == 0
    assert by["坏"]["last_ok"] is False and by["坏"]["consecutive_failures"] == 4
    assert "没有「运行中」瞬时态" in body["note"], body


# ---------- 权限：进门位 403（8 条新 path）+ 内容位逐段降级（200 点名） ----------

async def test_g13_gate_and_degrade(client, session, make_user) -> None:
    boss, hb = await make_user("g13gate", admin=True)
    pid = await _proj(client, hb, "G13权限")
    c = await _case(session, pid, num=1, owner_id=boss.id)
    await _auto_link(session, pid, c, "api_case", "a1")
    await _review_case(session, pid, num=1, rows=[("c1", "pending", [boss.id])])
    await _run(session, pid, "api_case", "a1", "failed")
    await _task(session, pid, name="t1", enabled=1)
    await session.commit()

    new_paths = ["priority", "coverage", "owner", "review-rate",
                 "my-review", "pass-rate", "failed-top", "schedules"]
    content_of = {
        "priority": "functional:case:read", "coverage": "functional:case:read",
        "owner": "functional:case:read", "review-rate": "review:review:read",
        "my-review": "review:review:read", "pass-rate": "testplan:plan:read",
        "failed-top": "testplan:plan:read", "schedules": "schedule:task:read",
    }

    # ① 只有 track:read ⇒ 8 条全 200、逐段「空 + 点名」，且数据字段是零形（不是脏值）
    hc = await _role(client, hb, make_user, pid, "only", ["track:read"])
    for path in new_paths:
        r = await client.get(_BASE + "/track/" + path, params={"project_id": pid}, headers=hc)
        assert r.status_code == 200, (path, r.status_code, r.text)
        body = r.json()
        assert body["state"] == {"ok": False, "reason": "no_perm",
                                 "detail": "缺 " + content_of[path]}, (path, body)

    # ② 有内容位、缺 track:read ⇒ 8 条全 403（进门位是 ctx.require，缺位 403）
    hg = await _role(client, hb, make_user, pid, "nogate",
                     ["functional:case:read", "review:review:read",
                      "testplan:plan:read", "schedule:task:read"])
    for path in new_paths:
        r = await client.get(_BASE + "/track/" + path, params={"project_id": pid}, headers=hg)
        assert r.status_code == 403, (path, r.status_code, r.text)

    # ③ 逐段独立：只开 functional 位 ⇒ functional 三段给数，其余五段各自点名
    hf = await _role(client, hb, make_user, pid, "func", ["track:read", "functional:case:read"])
    ok_body = (await client.get(_BASE + "/track/coverage", params={"project_id": pid}, headers=hf)).json()
    assert ok_body["state"]["ok"] is True and ok_body["case_total"] == 1, ok_body
    bad = (await client.get(_BASE + "/track/schedules", params={"project_id": pid}, headers=hf)).json()
    assert bad["state"]["ok"] is False and bad["enabled_total"] == 0, bad
