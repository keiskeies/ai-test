"""D388（测试管理首页统计）：三条只读 slice 的 DB 腿（§210.58）。

钉的契约（每条都能在 `track/services.py` 指到实现）：

① slice① /track/bug：项目全域未回收缺陷的 total/未结/按状态/近 7 天新建；
   词表复用 defect.models（B4 不抄第三份）；回收站不进数；this_week 走展示时区近 7 天、
   **不带** created_by 过滤（区别于 workbench 的 per-user 口径）。
② slice② /track/relevance：本项目 plan_case_link 按 subject_type 分桶计数；内部 6 类
   只显 MS 那 4 类（恒出卡，count 可为 0），其余 2 类真有数才进 undisplayed 如实回显；
   跨计划聚合（同类型挂两个计划也计数）。
③ slice③ /track/failed-cases：失败判定按 subject_type 三路分源——接口/场景/UI/ADB 走
   run_record(status∈FAILING_STATUSES、非 debug)、性能走 perf_run(status∈PERF_FAILING)、
   功能走人工 result=fail。fake_error/cancelled/debug 不进失败（＝用命名常量而非手抄的
   判别腿：若有人把手抄成「任何非 passed」，fake_error 那格就红）。
权限：进门位 track:read（缺位 403）；内容位逐段 defect:defect:read / testplan:plan:read，
   缺位该段降级为空 + 点名（200，不拖垮整页）。
假缺口四条（§210.58.3）：不画每计划 bug（defect_case_link 无 plan_id）、不画
   failureTimes（无累计列）、六类→四类、this_week 项目全域。
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

from app.core.db import new_id
from app.modules.defect.models import (
    DEFECT_END_STATUSES,
    DEFECT_STATUSES,
    Defect,
    DefectCaseLink,
)
from app.modules.execution.models import RunRecord
from app.modules.performance.models import PerfRun
from app.modules.testplan.models import PlanCaseLink, PlanFunctionalExec, PlanRecord
from app.modules.testplan.schemas import PLAN_LINK_SUBJECT_TYPES
from app.modules.track import schemas as track_schemas

_BASE = "/api/v1"


# ---------- 夹具（形状照 test_d324 / test_d343） ----------


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, h, pid: str, uid: str, role: str) -> None:
    r = await client.put(_BASE + f"/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _plan(session, pid: str, name: str) -> str:
    p = PlanRecord(id=new_id(), project_id=pid, name=name)
    session.add(p)
    await session.flush()
    return p.id


async def _link(session, pid: str, plan_id: str, subject_type: str, subject_id: str) -> str:
    lk = PlanCaseLink(id=new_id(), project_id=pid, plan_id=plan_id,
                      subject_type=subject_type, subject_id=subject_id,
                      subject_name="名" + subject_id)
    session.add(lk)
    await session.flush()
    return lk.id


async def _run(session, pid: str, subject_type: str, subject_id: str,
               status: str, trigger: str = "manual") -> None:
    session.add(RunRecord(project_id=pid, subject_type=subject_type, subject_id=subject_id,
                          subject_name="r", trigger=trigger, status=status))
    await session.flush()


async def _perf_run(session, pid: str, case_id: str, status: str) -> None:
    session.add(PerfRun(project_id=pid, case_id=case_id, case_name="压测", status=status))
    await session.flush()


async def _func_exec(session, pid: str, plan_id: str, case_id: str, result: str) -> None:
    session.add(PlanFunctionalExec(
        id=new_id(), project_id=pid, plan_id=plan_id, link_id="lk-" + case_id,
        case_id=case_id, result=result, executed_at=datetime.now(UTC)))
    await session.flush()


async def _defect(session, pid: str, *, num: int, status: str,
                  recycled: bool = False, created_at: datetime | None = None) -> None:
    d = Defect(id=new_id(), project_id=pid, num=num, template_id="tpl-d388",
               title="缺陷" + str(num), status=status, recycled=recycled)
    if created_at is not None:
        d.created_at = created_at
    session.add(d)
    await session.flush()


# ---------- ① slice① /track/bug ----------

async def test_track_bug_counts_and_this_week(client, session, make_user) -> None:
    _, h = await make_user("d388bug", admin=True)
    pid = await _proj(client, h, "D388缺陷")
    now = datetime.now(UTC)
    old = now - timedelta(days=40)
    # 未回收：b1/b2/b3/b4/b6；b5 回收不进数。b6 40 天前建 ⇒ 不在近 7 天。
    await _defect(session, pid, num=1, status="new")
    await _defect(session, pid, num=2, status="in_process")
    await _defect(session, pid, num=3, status="closed")
    await _defect(session, pid, num=4, status="rejected")
    await _defect(session, pid, num=5, status="new", recycled=True)
    await _defect(session, pid, num=6, status="new", created_at=old)
    await session.commit()

    body = (await client.get(_BASE + "/track/bug", params={"project_id": pid}, headers=h)).json()
    assert body["state"]["ok"] is True, body
    assert body["total"] == 5, body                 # 未回收 5 条（回收那条不算）
    assert body["unclosed"] == 3, body              # new×2 + in_process（closed/rejected 是终态）
    assert body["by_status"] == {"new": 2, "in_process": 1, "closed": 1, "rejected": 1}, body
    # 词表三档：本例实见值全在词表内 ⇒ statuses 恒等于 DEFECT_STATUSES
    assert body["statuses"] == list(DEFECT_STATUSES), body
    assert body["this_week"] == 4, body             # b1/b2/b3/b4 近 7 天；b6(40 天前)不算
    # 遗留率＝unclosed/total＝3/5（对位 MS 测试计划遗留缺陷统计的率维度）
    assert body["residual_rate"] == 0.6, body
    # 假缺口：不画「每计划 bug」（note 明示无该数据源）
    assert "每计划" in body["note"], body


# ---------- ② slice② /track/relevance（内部 6 类只显 4 类） ----------

async def test_track_relevance_six_to_four_mapping(client, session, make_user) -> None:
    _, h = await make_user("d388rel", admin=True)
    pid = await _proj(client, h, "D388关联")
    p1 = await _plan(session, pid, "一期")
    p2 = await _plan(session, pid, "二期")
    # 一期挂满 6 类（含 2 类不显示的）；二期再挂一个 api_case ⇒ 跨计划计数也进总数
    await _link(session, pid, p1, "api_case", "a1")
    await _link(session, pid, p1, "scenario", "s1")
    await _link(session, pid, p1, "ui_case", "u1")
    await _link(session, pid, p1, "adb_case", "d1")
    await _link(session, pid, p1, "perf_case", "p1")
    await _link(session, pid, p1, "functional_case", "f1")
    await _link(session, pid, p2, "api_case", "a2")
    await session.commit()

    body = (await client.get(_BASE + "/track/relevance", params={"project_id": pid}, headers=h)).json()
    assert body["state"]["ok"] is True, body
    # 4 显示类恒出卡（含 0 数的那类）；本例 4 类全有数
    by_type = {b["type"]: b["count"] for b in body["buckets"]}
    assert set(by_type) == set(track_schemas.TRACK_DISPLAY_TYPES), body
    assert by_type["api_case"] == 2, by_type         # 跨两个计划都计
    assert by_type["scenario"] == 1 and by_type["perf_case"] == 1 and by_type["ui_case"] == 1
    # 隐藏 2 类真有数才进 undisplayed（词表内、只是没进 4 卡）
    assert set(body["undisplayed"]) == {"adb_case", "functional_case"}, body
    # 6 类词表权威＝testplan 那份（不抄第三份）
    assert set(PLAN_LINK_SUBJECT_TYPES) == set(track_schemas.SUBJECT_TYPE_LABELS), "映射表与权威词表分叉"


# ---------- ③ slice③ /track/failed-cases（失败判定走命名常量，不手抄） ----------

async def test_track_failed_cases_three_sources(client, session, make_user) -> None:
    _, h = await make_user("d388fail", admin=True)
    pid = await _proj(client, h, "D388失败")
    p1 = await _plan(session, pid, "一期")
    p2 = await _plan(session, pid, "二期")
    await _link(session, pid, p1, "api_case", "a1")
    await _link(session, pid, p1, "scenario", "s1")
    await _link(session, pid, p1, "ui_case", "u1")
    await _link(session, pid, p1, "adb_case", "d1")
    await _link(session, pid, p1, "ui_case", "u2")
    await _link(session, pid, p1, "perf_case", "p1")
    await _link(session, pid, p1, "functional_case", "f1")
    await _link(session, pid, p1, "functional_case", "f2")
    await _link(session, pid, p2, "api_case", "a2")
    # 三路失败源 + 各非失败对照
    await _run(session, pid, "api_case", "a1", "failed")          # ✓ 真失败（manual）
    await _run(session, pid, "scenario", "s1", "passed")          # ✗ 通过
    await _run(session, pid, "ui_case", "u1", "error")            # ✓ 真失败
    await _run(session, pid, "adb_case", "d1", "fake_error")      # ✗ fake_error ∉ FAILING
    await _run(session, pid, "ui_case", "u2", "failed", trigger="debug")  # ✗ debug 不算计划结论
    await _run(session, pid, "api_case", "a2", "cancelled")       # ✗ 取消
    await _perf_run(session, pid, "p1", "error")                   # ✓ 性能失败
    await _func_exec(session, pid, p1, "f1", "fail")               # ✓ 功能人工失败
    await _func_exec(session, pid, p1, "f2", "pass")               # ✗ 功能通过
    await session.commit()

    body = (await client.get(_BASE + "/track/failed-cases", params={"project_id": pid}, headers=h)).json()
    assert body["state"]["ok"] is True, body
    failing = {(it["subject_type"], it["subject_name"]) for it in body["items"]}
    assert body["total"] == 4, body                          # a1/u1/p1/f1 四条
    assert ("api_case", "名a1") in failing, failing
    assert ("ui_case", "名u1") in failing, failing
    assert ("perf_case", "名p1") in failing, failing
    assert ("functional_case", "名f1") in failing, failing
    # 四条非失败对照（＝命名常量而非手抄的判别腿）：
    assert not any(n in ("名s1", "名d1", "名u2", "名a2") for _, n in failing), failing
    # plan_name 回填（a1 在一期，a2 在二期——但 a2 不失败，取一条失败行的计划名对一下）
    a1_row = next(it for it in body["items"] if it["subject_name"] == "名a1")
    assert a1_row["plan_name"] == "一期", a1_row


# ---------- 权限：进门位 403 + 内容位逐段降级（200 不 403） ----------

async def test_track_gate_and_degrade(client, session, make_user) -> None:
    boss, hb = await make_user("d388gate", admin=True)
    pid = await _proj(client, hb, "D388权限")
    p1 = await _plan(session, pid, "权限计划")
    await _link(session, pid, p1, "api_case", "a1")
    await _run(session, pid, "api_case", "a1", "failed")
    await _defect(session, pid, num=1, status="new")
    await session.commit()

    async def _role(tag: str, perms: list[str]) -> tuple[str, dict]:
        rr = await client.post(_BASE + "/custom-roles",
                               json={"project_id": pid, "name": "D388" + tag, "template_code": "READONLY"},
                               headers=hb)
        assert rr.status_code in (200, 201), rr.text
        code = rr.json()["code"]
        pr = await client.patch(_BASE + "/custom-roles/" + code,
                                json={"project_id": pid, "perms": perms}, headers=hb)
        assert pr.status_code == 200, pr.text
        u, hu = await make_user("d388" + tag)
        await _member(client, hb, pid, u.id, code)
        return code, hu

    # ① 缺内容位逐段降级：只给 track:read + defect:defect:read ⇒ bug 段给数、relevance/failed 降级点名
    _, hc = await _role("dc", ["track:read", "defect:defect:read"])
    bug = await client.get(_BASE + "/track/bug", params={"project_id": pid}, headers=hc)
    assert bug.status_code == 200 and bug.json()["state"]["ok"] is True, bug.text
    rel = await client.get(_BASE + "/track/relevance", params={"project_id": pid}, headers=hc)
    assert rel.status_code == 200, rel.text
    assert rel.json()["state"] == {"ok": False, "reason": "no_perm", "detail": "缺 testplan:plan:read"}, rel.json()
    assert rel.json()["buckets"] == [] and rel.json()["undisplayed"] == []

    # ② 只给 track:read + testplan:plan:read ⇒ relevance/failed 给数、bug 段降级
    _, ht = await _role("tp", ["track:read", "testplan:plan:read"])
    r2 = (await client.get(_BASE + "/track/relevance", params={"project_id": pid}, headers=ht)).json()
    assert r2["state"]["ok"] is True and r2["buckets"], r2
    b2 = (await client.get(_BASE + "/track/bug", params={"project_id": pid}, headers=ht)).json()
    assert b2["state"] == {"ok": False, "reason": "no_perm", "detail": "缺 defect:defect:read"}, b2

    # ③ 进门位：有内容位、缺 track:read ⇒ 三条都 403（进门位是 ctx.require，缺位 403）
    _, hg = await _role("ng", ["defect:defect:read", "testplan:plan:read"])
    for path in ("bug", "relevance", "failed-cases"):
        r = await client.get(_BASE + "/track/" + path, params={"project_id": pid}, headers=hg)
        assert r.status_code == 403, (path, r.status_code, r.text)


# ---------- 假缺口静态钉：不画「每计划 bug」/「累计失败次数」那两格 ----------

def test_false_gap_pins_no_plan_bug_no_failure_times() -> None:
    # ① defect_case_link 无 plan_id ⇒ 本仓根本没有「按计划累计 bug」这个存储维度。
    #    把这一条钉成可执行断言：一旦有人给 defect_case_link 加了 plan_id，这里先红，
    #    逼着把「每计划 bug」从 track 的假缺口里摘出来（而不是悄悄画一个 0）。
    cols = {c.name for c in DefectCaseLink.__table__.columns}
    assert "plan_id" not in cols, cols
    # ② 失败态清单只给「当前失败态」，无失败累计列（failureTimes）——out-shape 字段面钉死。
    assert set(track_schemas.TrackFailedOut().model_fields) == {"state", "total", "items", "note"}
    # ③ 缺陷计数 out-shape 无「每计划」维度（total 是项目全域，不按 plan 分桶）。
    assert set(track_schemas.TrackBugOut().model_fields) == {
        "state", "total", "unclosed", "residual_rate", "by_status", "statuses", "this_week", "note"}
    # 词表终态集合钉住（unclosed 的判据＝status ∉ 此集合；抄错就红）
    assert DEFECT_END_STATUSES == frozenset({"closed", "rejected"})
