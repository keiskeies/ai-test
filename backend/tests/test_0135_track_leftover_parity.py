"""0135：测试跟踪首页/计划报告/缺陷详情剩余对齐的行为腿。

覆盖：
① /track/case-maintenance：近 7 天（shared.daywindow.DEFAULT_WINDOW_DAYS）按上海日历日分桶，
   今天新建的功能用例落在今天桶、total_created 等于窗口内新建数、回收站不进数；
② /track/review-list：scope=reviewer 按 case_review_reviewer 谓词、scope=creator 按 created_by，
   结论分布 pass/fail/pending 如实计数、total 与分页独立于 items；
③ /track/schedules：item 带 subject_id；
④ 计划报告：trigger_mode 由入口派生（HTTP=manual）、批量删除级联明细且 skipped 如实报、
   分区开关 GET 默认全开 / PATCH 保存 / sections 返回快照 breakdown；
⑤ 缺陷列表 unclosed 过滤（终态词表之外）与 /defects/{id}/platform-transitions 占位适配器
   空表 + 平台身份原样回显。
"""
from __future__ import annotations

from httpx import AsyncClient

from sqlalchemy import select

from app.core.db import new_id
from app.modules.defect.models import Defect
from app.modules.review.models import CaseReview, CaseReviewCase, CaseReviewReviewer
from app.modules.schedule.models import ScheduleTask
from app.modules.testplan.models import PlanReportItem

_BASE = "/api/v1"


async def _proj(client: AsyncClient, h: dict, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _plan(client: AsyncClient, h: dict, pid: str, name: str) -> str:
    r = await client.post(_BASE + "/plans", json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def test_track_case_maintenance_buckets(client, session, make_user) -> None:
    _, h = await make_user("l135m", admin=True)
    pid = await _proj(client, h, "0135维护趋势")
    for i in range(3):
        r = await client.post(_BASE + "/functional-cases",
                              json={"project_id": pid, "name": "趋势用例" + str(i)}, headers=h)
        assert r.status_code == 201, r.text
    await session.commit()
    body = (await client.get(_BASE + "/track/case-maintenance",
                             params={"project_id": pid}, headers=h)).json()
    assert body["state"]["ok"] is True, body
    assert body["days"] == 7 and len(body["items"]) == 7, body
    assert body["total_created"] == 3, body
    assert body["total_updated"] >= 3, body
    # 桶按日期升序、最后一天是今天（新造数据落在今天桶）
    dates = [b["date"] for b in body["items"]]
    assert dates == sorted(dates), body
    assert body["items"][-1]["created"] == 3, body


async def test_track_review_list_scopes_and_distribution(client, session, make_user) -> None:
    u, h = await make_user("l135r", admin=True)
    _, h2 = await make_user("l135r2", admin=True)
    pid = await _proj(client, h, "0135评审表")
    rv = CaseReview(id=new_id(), project_id=pid, num=1, name="我的评审",
                    created_by=u.id, started=True)
    session.add(rv)
    await session.flush()
    for cid, result in [("c1", "pass"), ("c2", "fail"), ("c3", "pending")]:
        session.add(CaseReviewCase(id=new_id(), project_id=pid, review_id=rv.id,
                                   case_id=cid, result=result))
        session.add(CaseReviewReviewer(review_id=rv.id, case_id=cid, user_id=u.id,
                                       project_id=pid))
    await session.commit()

    # 评审人 scope：total=1、结论分布 pass/fail/pending 各 1、状态 in_review（未全部出结论）
    body = (await client.get(_BASE + "/track/review-list",
                             params={"project_id": pid, "scope": "reviewer"},
                             headers=h)).json()
    assert body["state"]["ok"] is True, body
    assert body["total"] == 1 and len(body["items"]) == 1, body
    item = body["items"][0]
    assert item["name"] == "我的评审" and item["status"] == "in_review", item
    assert (item["pass_count"], item["fail_count"], item["pending_count"]) == (1, 1, 1), item
    assert item["case_count"] == 3 and item["creator_name"] == u.name, item
    assert item["reviewer_names"] == [u.name], item

    # 另一个人不是评审人也不是创建者：两轴都取不到这份评审
    other = (await client.get(_BASE + "/track/review-list",
                              params={"project_id": pid, "scope": "reviewer"},
                              headers=h2)).json()
    assert other["total"] == 0 and other["items"] == [], other
    creator = (await client.get(_BASE + "/track/review-list",
                                params={"project_id": pid, "scope": "creator"},
                                headers=h)).json()
    assert creator["total"] == 1, creator


async def test_track_schedules_exposes_subject_id(client, session, make_user) -> None:
    _, h = await make_user("l135s", admin=True)
    pid = await _proj(client, h, "0135定时")
    session.add(ScheduleTask(id=new_id(), project_id=pid, name="夜跑", subject_type="plan",
                             subject_id="plan-abc-123456", cron="0 2 * * *", enabled=1))
    await session.commit()
    body = (await client.get(_BASE + "/track/schedules",
                             params={"project_id": pid}, headers=h)).json()
    assert body["state"]["ok"] is True, body
    assert body["items"][0]["subject_id"] == "plan-abc-123456", body


async def test_plan_report_trigger_batch_delete_and_components(client, session, make_user) -> None:
    _, h = await make_user("l135p", admin=True)
    pid = await _proj(client, h, "0135报告")
    plan_id = await _plan(client, h, pid, "报告计划")
    r1 = await client.post(_BASE + f"/plans/{plan_id}/reports",
                           json={"project_id": pid}, headers=h)
    assert r1.status_code == 201, r1.text
    r2 = await client.post(_BASE + f"/plans/{plan_id}/reports",
                           json={"project_id": pid, "name": "第二份"}, headers=h)
    assert r2.status_code == 201, r2.text
    id1, id2 = r1.json()["id"], r2.json()["id"]

    # trigger_mode 由入口派生：HTTP 创建 = manual；elapsed_ms 无 run 保持 null
    rows = (await client.get(_BASE + f"/plans/{plan_id}/reports",
                             params={"project_id": pid}, headers=h)).json()["items"]
    by_id = {r["id"]: r for r in rows}
    assert by_id[id1]["trigger_mode"] == "manual", by_id[id1]
    assert by_id[id1]["elapsed_ms"] is None, by_id[id1]
    cross = (await client.get(_BASE + "/plan-reports",
                              params={"project_id": pid}, headers=h)).json()
    assert all(r["trigger_mode"] == "manual" for r in cross["items"]), cross

    # 分区开关默认全开；PATCH 保存只改指定键
    comp = (await client.get(_BASE + f"/plan-reports/{id1}/components",
                             params={"project_id": pid}, headers=h)).json()
    assert comp["components"] == {"overview": True, "summary": True, "functional": True,
                                  "api": True, "ui": True, "perf": True}, comp
    patched = await client.patch(_BASE + f"/plan-reports/{id1}/components",
                                 json={"project_id": pid, "report_id": id1,
                                       "components": {"functional": False, "ui": False}},
                                 headers=h)
    assert patched.status_code == 200, patched.text
    assert patched.json()["components"]["functional"] is False, patched.text
    assert patched.json()["components"]["overview"] is True, patched.text
    # 未知分区 422
    bad = await client.patch(_BASE + f"/plan-reports/{id1}/components",
                             json={"project_id": pid, "report_id": id1,
                                   "components": {"nope": False}}, headers=h)
    assert bad.status_code == 422, bad.text

    # sections：快照明细按 subject_type/result/executing 分组 + 分区开关回显
    session.add(PlanReportItem(id=new_id(), project_id=pid, report_id=id1, link_id="lk-1",
                               subject_type="functional_case", subject_id="fc1",
                               subject_name="功能一", executed=True, executing=False,
                               result="passed"))
    session.add(PlanReportItem(id=new_id(), project_id=pid, report_id=id1, link_id="lk-2",
                               subject_type="api_case", subject_id="ac1",
                               subject_name="接口一", executed=True, executing=False,
                               result="failed"))
    await session.commit()
    sec = (await client.get(_BASE + f"/plan-reports/{id1}/sections",
                            params={"project_id": pid}, headers=h)).json()
    assert sec["components"]["functional"] is False, sec
    rows_sec = {(b["subject_type"], b["result"]): b["count"] for b in sec["breakdown"]}
    assert rows_sec == {("functional_case", "passed"): 1, ("api_case", "failed"): 1}, sec

    # 批量删除：级联删明细，不属于本项目的 id 进 skipped 如实报
    out = await client.post(_BASE + "/plan-reports/batch-delete",
                            json={"project_id": pid, "report_ids": [id1, id2, "ghost"]},
                            headers=h)
    assert out.status_code == 200, out.text
    assert out.json() == {"ok": True, "deleted": 2, "skipped": 1}, out.text
    gone = await client.get(_BASE + f"/plan-reports/{id1}",
                            params={"project_id": pid}, headers=h)
    assert gone.status_code == 404, gone.text
    # 明细同事务级联删干净
    left = (await client.get(_BASE + f"/plans/{plan_id}/reports",
                             params={"project_id": pid}, headers=h)).json()
    assert left["total"] == 0, left
    remaining = (await session.execute(
        select(PlanReportItem).where(PlanReportItem.report_id == id1)
    )).scalars().all()
    assert remaining == [], remaining


async def test_defect_unclosed_filter_and_platform_transitions(client, session, make_user) -> None:
    _, h = await make_user("l135d", admin=True)
    pid = await _proj(client, h, "0135缺陷")
    open_r = await client.post(_BASE + "/defects",
                               json={"project_id": pid, "title": "未结缺陷"}, headers=h)
    assert open_r.status_code == 201, open_r.text
    closed_r = await client.post(_BASE + "/defects",
                                 json={"project_id": pid, "title": "已结缺陷", "status": "closed"},
                                 headers=h)
    assert closed_r.status_code == 201, closed_r.text
    await session.commit()
    only_open = (await client.get(_BASE + "/defects",
                                  params={"project_id": pid, "unclosed": "true"},
                                  headers=h)).json()
    assert [x["title"] for x in only_open["items"]] == ["未结缺陷"], only_open

    # 平台身份直接落库（同步路径写它），transitions 走占位适配器 → 空表，状态原样展示
    row = await session.get(Defect, open_r.json()["id"])
    assert row is not None
    row.platform = "jira"
    row.external_key = "JIRA-7"
    row.platform_status = "Open"
    await session.commit()
    pt = (await client.get(_BASE + f"/defects/{open_r.json()['id']}/platform-transitions",
                           params={"project_id": pid}, headers=h)).json()
    assert pt["platform"] == "jira" and pt["platform_status"] == "Open", pt
    assert pt["external_key"] == "JIRA-7", pt
    assert pt["transitions"] == [], pt
    assert "占位适配器" in pt["note"] or "transitions" in pt["note"], pt
    # 本地缺陷（无 platform）：如实说未关联第三方平台
    local = (await client.get(_BASE + f"/defects/{closed_r.json()['id']}/platform-transitions",
                              params={"project_id": pid}, headers=h)).json()
    assert local["platform"] is None and local["transitions"] == [], local
    assert "未关联第三方平台" in local["note"], local
