"""D202：分享链接（公开读取、密码、过期、吊销、计划报告）。

D318 起 share.enable 默认关（那行「允许生成报告/文档分享链接」的文案终于有人兑现了），
本文件的建链用例因此都要先开开关——入口与断言同批翻。开关本身的行为
（默认关 409、只拦新建、读取口对全角色开放）在 test_d318_application_switch_consumers.py。
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

from sqlalchemy import select

from app.modules.execution.models import RunRecord, RunStepResult
from app.modules.performance.models import PerfRun, PerfRunSample
from app.modules.share.models import ShareLink
from app.modules.testplan.models import PlanReport, PlanReportItem

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _share_on(client, h, pid: str) -> None:
    """开项目的分享开关（D318 前这条用例不需要，现在建链的前提）。"""
    r = await client.patch(_BASE + "/project-applications/share.enable",
                           json={"project_id": pid, "key": "share.enable", "enabled": True}, headers=h)
    assert r.status_code == 200, r.text


def _run(session, pid: str, uid: str, rid: str = "r-share") -> RunRecord:
    r = RunRecord(id=rid, project_id=pid, subject_type="scenario", subject_id="s1",
                  subject_name="分享场景", trigger="manual", status="passed",
                  elapsed_ms=1234, stats={"total": 2, "pass": 2}, created_by=uid,
                  summary_graph={"version": 1, "nodes": []})
    session.add(r)
    return r


async def test_report_share_public_and_views(client, session, make_user) -> None:
    boss, h = await make_user("d202a", admin=True)
    pid = await _proj(client, h, "D202报告")
    _run(session, pid, boss.id)
    await session.commit()
    await _share_on(client, h, pid)
    c = await client.post(_BASE + "/share-links", json={
        "project_id": pid, "target_type": "report", "target_id": "r-share",
    }, headers=h)
    assert c.status_code == 201, c.text
    token = c.json()["token"]
    assert c.json()["share_path"] == "/share/" + token and c.json()["view_count"] == 0

    pub = await client.get(_BASE + "/share/" + token)  # 不带 Authorization
    assert pub.status_code == 200, pub.text
    body = pub.json()
    assert body["type"] == "report" and body["title"] == "分享场景"
    assert body["report"]["status"] == "passed" and body["report"]["stats"]["pass"] == 2

    lst = await client.get(_BASE + "/share-links", params={"project_id": pid}, headers=h)
    assert lst.json()["items"][0]["view_count"] == 1
    assert lst.json()["items"][0]["last_viewed_at"]


async def test_share_password_expiry_revoke(client, session, make_user) -> None:
    boss, h = await make_user("d202p", admin=True)
    pid = await _proj(client, h, "D202密码")
    _run(session, pid, boss.id, "r-pw")
    await session.commit()
    await _share_on(client, h, pid)
    c = await client.post(_BASE + "/share-links", json={
        "project_id": pid, "target_type": "report", "target_id": "r-pw", "password": "s3cret",
    }, headers=h)
    sid, token = c.json()["id"], c.json()["token"]
    assert c.json()["has_password"] is True
    no_pw = await client.get(_BASE + "/share/" + token)
    assert no_pw.status_code == 401 and no_pw.json()["details"]["password_required"] is True
    wrong = await client.get(_BASE + "/share/" + token, params={"password": "bad"})
    assert wrong.status_code == 401
    ok = await client.get(_BASE + "/share/" + token, params={"password": "s3cret"})
    assert ok.status_code == 200
    # 过期：直接改库到过去
    row = await session.get(ShareLink, sid)
    row.expires_at = datetime.now(UTC) - timedelta(minutes=1)
    await session.commit()
    assert (await client.get(_BASE + "/share/" + token,
                             params={"password": "s3cret"})).status_code == 410
    # 吊销另一条有效链接
    c2 = await client.post(_BASE + "/share-links", json={
        "project_id": pid, "target_type": "report", "target_id": "r-pw",
    }, headers=h)
    rv = await client.post(_BASE + f"/share-links/{c2.json()['id']}/revoke",
                           json={"project_id": pid, "share_id": c2.json()["id"]}, headers=h)
    assert rv.status_code == 200
    assert (await client.get(_BASE + "/share/" + c2.json()["token"])).status_code == 404


async def test_plan_report_share_items(client, session, make_user) -> None:
    boss, h = await make_user("d202pr", admin=True)
    pid = await _proj(client, h, "D202计划报告")
    rep = PlanReport(id="pr1", project_id=pid, plan_id="pl1", name="回归报告",
                     status="completed", total=1, passed=1, failed=0, executed=1, executing=0,
                     created_by=boss.id)
    item = PlanReportItem(id="pri1", project_id=pid, report_id="pr1", link_id="lk1",
                          subject_type="scenario", subject_id="s1", subject_name="结算场景",
                          executed=True, executing=False, result="passed")
    session.add_all([rep, item])
    await session.commit()
    await _share_on(client, h, pid)
    c = await client.post(_BASE + "/share-links", json={
        "project_id": pid, "target_type": "plan_report", "target_id": "pr1",
    }, headers=h)
    assert c.status_code == 201, c.text
    pub = await client.get(_BASE + "/share/" + c.json()["token"])
    assert pub.status_code == 200
    body = pub.json()
    assert body["report"]["name"] == "回归报告"
    assert body["report"]["items"][0]["subject_name"] == "结算场景"
    assert body["report"]["items"][0]["result"] == "passed"


def _perf_run(session, pid: str, rid: str = "prf-share") -> PerfRun:
    run = PerfRun(id=rid, project_id=pid, case_id="pc1", case_name="压测首页",
                   status="passed", total_requests=100, success=98, failed=1, error=1,
                   avg_ms=12.5, rps=20.0, error_rate=0.02, duration_seconds=5,
                   actual_seconds=4.8, concurrency=10)
    sample = PerfRunSample(id=rid + "-s0", project_id=pid, run_id=rid, second=0,
                           requests=20, success=20, failed=0, error=0, rps=20.0, avg_ms=12.5)
    session.add_all([run, sample])
    return run


async def test_perf_report_share_public_and_samples(client, session, make_user) -> None:
    """D383：压测报告能分享——perf_report 目标公开解析回 case_name 标题 + 每秒采样。"""
    boss, h = await make_user("d383a", admin=True)
    pid = await _proj(client, h, "D383压测")
    _perf_run(session, pid)
    await session.commit()
    await _share_on(client, h, pid)
    c = await client.post(_BASE + "/share-links", json={
        "project_id": pid, "target_type": "perf_report", "target_id": "prf-share",
    }, headers=h)
    assert c.status_code == 201, c.text
    token = c.json()["token"]
    assert c.json()["title"] == "压测首页"

    pub = await client.get(_BASE + "/share/" + token)  # 不带 Authorization
    assert pub.status_code == 200, pub.text
    body = pub.json()
    assert body["type"] == "perf_report" and body["title"] == "压测首页"
    rep = body["report"]
    assert rep["case_name"] == "压测首页" and rep["status"] == "passed"
    assert rep["total_requests"] == 100 and rep["rps"] == 20.0
    assert rep["samples"] and rep["samples"][0]["second"] == 0 and rep["samples"][0]["rps"] == 20.0
    # D621：分位列的 0 是引擎占位，载荷要带 samples_enough 让分享页画「样本不足」。
    # 这一场 total_requests=100 > 0，所以分位是真测出来的，字段必须为 True。
    assert rep["samples_enough"] is True


async def test_share_permissions_and_cross_project(client, session, make_user) -> None:
    boss, hb = await make_user("d202x", admin=True)
    ro, hr = await make_user("d202x2")
    pid = await _proj(client, hb, "D202权限")
    pid2 = await _proj(client, hb, "D202权限B")
    r = await client.put(_BASE + f"/projects/{pid}/members/{ro.id}", json={"role_code": "READONLY"},
                         headers=hb)
    assert r.status_code == 200
    _run(session, pid, boss.id, "r-perm")
    await session.commit()
    assert (await client.get(_BASE + "/share-links", params={"project_id": pid},
                             headers=hr)).status_code == 200
    deny = await client.post(_BASE + "/share-links", json={
        "project_id": pid, "target_type": "report", "target_id": "r-perm",
    }, headers=hr)
    # 权限 403 排在开关 409 之前（D318）：pid 的 share.enable 一直关着，只读角色拿到的
    # 仍是权限回执而不是「项目没开分享」——先答「你能不能建」，再答「项目让不让建」。
    assert deny.status_code == 403 and deny.json()["details"]["perm"] == "share:link:create"
    # 跨项目 404 同理排在开关之前：pid2 也没开分享，若开关先拦就会把越界哨兵说成 409。
    cross = await client.post(_BASE + "/share-links", json={
        "project_id": pid2, "target_type": "report", "target_id": "r-perm",
    }, headers=hb)
    assert cross.status_code == 404


# ══════════ D619：分享有效期上限（安全类）══════════
#
# 台账 2026-12-15-gap-E-perf-report.md:364 的判据：任何持 share:link:create 的人都能
# 建一条**永不过期**的公开链接，而链接发出去就收不回（吊销只对本仓可见）。这三条钉住
# 「不给永久」这个默认值：留空兜底、超上限夹逼、上限内原样。


def _expires_of(body: dict) -> datetime:
    """把回执里的 ISO 串读回 aware datetime，便于与上限比对。"""
    raw = body["expires_at"]
    assert raw is not None, "D619：回执的 expires_at 不许为空——没有「永不过期」这个档了"
    dt = datetime.fromisoformat(raw)
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


async def test_share_expiry_defaults_to_cap_not_forever(client, session, make_user) -> None:
    """D619 留空：不再等于永久，而是按 share_expire_max_days 兜底出一个真到期时间。"""
    from app.core.config import get_settings

    boss, h = await make_user("d619a", admin=True)
    pid = await _proj(client, h, "D619上限")
    _run(session, pid, boss.id, "r-exp")
    await session.commit()
    await _share_on(client, h, pid)
    cap_days = get_settings().share_expire_max_days
    before = datetime.now(UTC)
    c = await client.post(_BASE + "/share-links", json={
        "project_id": pid, "target_type": "report", "target_id": "r-exp",
    }, headers=h)
    assert c.status_code == 201, c.text
    exp = _expires_of(c.json())
    # 兜底值落在「现在 + 上限」附近（给 1 分钟容差给两次 datetime.now 之间的差）
    assert before + timedelta(days=cap_days) - timedelta(minutes=1) <= exp
    assert exp <= datetime.now(UTC) + timedelta(days=cap_days) + timedelta(minutes=1)
    # 库里那一行也必须是有到期时间的（回执与落库同源）
    row = (await session.execute(
        select(ShareLink).where(ShareLink.token == c.json()["token"]))).scalar_one()
    assert row.expires_at is not None


async def test_share_expiry_beyond_cap_is_clamped(client, session, make_user) -> None:
    """D619 超上限：夹到上限而不是报错——报错会让用户以为「必须填得更近」。"""
    from app.core.config import get_settings

    boss, h = await make_user("d619b", admin=True)
    pid = await _proj(client, h, "D619夹逼")
    _run(session, pid, boss.id, "r-cap")
    await session.commit()
    await _share_on(client, h, pid)
    cap_days = get_settings().share_expire_max_days
    want = datetime.now(UTC) + timedelta(days=cap_days + 365)  # 故意要一年
    c = await client.post(_BASE + "/share-links", json={
        "project_id": pid, "target_type": "report", "target_id": "r-cap",
        "expires_at": want.isoformat(),
    }, headers=h)
    assert c.status_code == 201, c.text
    exp = _expires_of(c.json())
    assert exp <= datetime.now(UTC) + timedelta(days=cap_days) + timedelta(minutes=1)
    assert exp > datetime.now(UTC) + timedelta(days=cap_days - 1)  # 确实是「贴着上限」，不是随手一个近日期


async def test_share_expiry_within_cap_is_kept(client, session, make_user) -> None:
    """D619 上限内：原样落库，不被兜底或夹逼动过（防「一律改成上限」的假绿）。"""
    from app.core.config import get_settings

    boss, h = await make_user("d619c", admin=True)
    pid = await _proj(client, h, "D619原样")
    _run(session, pid, boss.id, "r-keep")
    await session.commit()
    await _share_on(client, h, pid)
    cap_days = get_settings().share_expire_max_days
    want = datetime.now(UTC) + timedelta(days=min(3, cap_days))  # 取上限内的一个小值
    c = await client.post(_BASE + "/share-links", json={
        "project_id": pid, "target_type": "report", "target_id": "r-keep",
        "expires_at": want.isoformat(),
    }, headers=h)
    assert c.status_code == 201, c.text
    exp = _expires_of(c.json())
    assert abs((exp - want).total_seconds()) < 60


async def test_share_expiry_in_past_still_rejected(client, session, make_user) -> None:
    """D619 不许把「晚于现在」这条原有校验弄丢：过去的日期仍 422。"""
    boss, h = await make_user("d619d", admin=True)
    pid = await _proj(client, h, "D619过去")
    _run(session, pid, boss.id, "r-past")
    await session.commit()
    await _share_on(client, h, pid)
    c = await client.post(_BASE + "/share-links", json={
        "project_id": pid, "target_type": "report", "target_id": "r-past",
        "expires_at": (datetime.now(UTC) - timedelta(hours=1)).isoformat(),
    }, headers=h)
    assert c.status_code == 422 and c.json()["code"] == "bad_expiry"


# ══════════ D688：UI 测试报告分享 ══════════
#
# UI 报告本质是一条 run_record（subject_type="ui_case"），但命令级明细住在 run_step_result
# （一命令一行 R102）。通用 report 分支只给 run_record 汇总、没有命令步，所以 ui_report 单列：
# 公开载荷的 report 里多带 steps。这一支钉住：标题取 subject_name、命令步逐条出、case 汇总节点
# 不混进 steps（同 ui_test/report_services.ui_report_get 的口径）。


def _ui_run(session, pid: str, uid: str, rid: str = "r-ui") -> RunRecord:
    run = RunRecord(id=rid, project_id=pid, subject_type="ui_case", subject_id="uc1",
                  subject_name="登录用例", trigger="manual", status="failed",
                  elapsed_ms=2500, stats={"total": 3, "pass": 2, "fail": 1, "skip": 0, "error": 0},
                  created_by=uid, summary_graph={"version": 1, "nodes": []})
    session.add(run)
    # case 汇总节点：它的耗时/结论是顶层字段，不该重复混进命令步列表。
    session.add(RunStepResult(id=rid + "-case", run_id=rid, step_key="case", row_no=0,
                             kind="case", status="failed", parent_step_key=None,
                             elapsed_ms=2500, detail={"commands": [], "message": None}))
    # 三条命令步（parent_step_key="case"，R102）。assertions 一条真、一条空、一条没存（None）。
    session.add(RunStepResult(id=rid + "-s1", run_id=rid, step_key="open", row_no=0,
                             kind="open", status="pass", parent_step_key="case",
                             elapsed_ms=800, detail={"message": "打开成功", "assertions": []}))
    session.add(RunStepResult(id=rid + "-s2", run_id=rid, step_key="assert_text", row_no=0,
                             kind="assert_text", status="fail", parent_step_key="case",
                             elapsed_ms=300, detail={"message": "断言失败", "assertions": [
                                 {"type": "text", "passed": False, "expected": "你好", "actual": "再见"}]}))
    session.add(RunStepResult(id=rid + "-s3", run_id=rid, step_key="screenshot", row_no=0,
                             kind="screenshot", status="skip", parent_step_key="case",
                             elapsed_ms=None, detail=None))
    return run


async def test_ui_report_share_public_with_command_steps(client, session, make_user) -> None:
    """D688：UI 报告能分享——ui_report 目标公开解析回 subject_name 标题 + 命令级明细。"""
    boss, h = await make_user("d688a", admin=True)
    pid = await _proj(client, h, "D688UI报告")
    _ui_run(session, pid, boss.id)
    await session.commit()
    await _share_on(client, h, pid)
    c = await client.post(_BASE + "/share-links", json={
        "project_id": pid, "target_type": "ui_report", "target_id": "r-ui",
    }, headers=h)
    assert c.status_code == 201, c.text
    token = c.json()["token"]
    # 标题取 run_record.subject_name（UI 用例名快照），与 report 分支同尺。
    assert c.json()["title"] == "登录用例"

    pub = await client.get(_BASE + "/share/" + token)  # 不带 Authorization
    assert pub.status_code == 200, pub.text
    body = pub.json()
    assert body["type"] == "ui_report" and body["title"] == "登录用例"
    rep = body["report"]
    assert rep["subject_type"] == "ui_case" and rep["subject_name"] == "登录用例"
    assert rep["status"] == "failed" and rep["stats"]["fail"] == 1
    # 命令步逐条出，按 (step_key, row_no) 排；case 汇总节点不在其中。
    steps = rep["steps"]
    assert [s["step_key"] for s in steps] == ["assert_text", "open", "screenshot"]
    by_key = {s["step_key"]: s for s in steps}
    assert by_key["open"]["kind"] == "open" and by_key["open"]["status"] == "pass"
    assert by_key["open"]["message"] == "打开成功"
    assert by_key["open"]["assertions"] == []  # 真·零断言：存了空列表，不是 None。
    assert by_key["assert_text"]["status"] == "fail"
    assert by_key["assert_text"]["message"] == "断言失败"
    assert by_key["assert_text"]["assertions"][0]["passed"] is False
    # 老行缺 detail（None）：message/assertions 都如实给 None（「没记」不演成「没有断言」）。
    assert by_key["screenshot"]["status"] == "skip" and by_key["screenshot"]["message"] is None
    assert by_key["screenshot"]["assertions"] is None


async def test_ui_report_share_cross_project_404(client, session, make_user) -> None:
    """D688：ui_report 也守跨项目围栏——目标不在本项目 ⇒ 404（与 report 分支同口径）。"""
    boss, h = await make_user("d688x", admin=True)
    pid = await _proj(client, h, "D688UI甲")
    pid2 = await _proj(client, h, "D688UI乙")
    _ui_run(session, pid, boss.id, "r-uix")
    await session.commit()
    await _share_on(client, h, pid)
    # 用别的项目的 id 建链：_target 查不到（project_id 不匹配）⇒ 404。
    c = await client.post(_BASE + "/share-links", json={
        "project_id": pid2, "target_type": "ui_report", "target_id": "r-uix",
    }, headers=h)
    assert c.status_code == 404, c.text

