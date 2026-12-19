"""0129/0131 报表统计域判据刀：项目统计（四类用例/轴/筛选/趋势/历史报表）+ 企业报表。

钉的契约（对位 MeterSphere report-stat，范围与差异见各断言注释）：

1. **四类用例与排除表**：用例统计只含 function/api/scenario/perf 四类；按维护人/状态/等级
   统计及维护人/状态/等级筛选时，按 MS TestCaseCountService 排除对应类型（进 excluded，
   计数为 null 而非 0）；缺内容位进 unavailable（null 而非 0，total_partial=true）。
2. **零值补桶与筛选**：xaxis=casetype 时已计算类型全出桶（真实 0 出 0）；与横轴同名的筛选
   值即使 0 条也出桶；And/Or 语义与大小写不敏感状态筛选；order=asc/desc 按合计排序。
3. **用例分析**：只统计功能用例；新增按 created_at、修改按 updated_at 且 updated_at≠created_at；
   指定维护人时树表父行 = 子行之和；多项目合并 + 模块筛选在跨项目时 422；缺内容位降级不画 0。
4. **历史报表**：缺省名；tab=mine；动态时间用例统计报表读取时重算（recomputed=true），固定时间
   原样回放；仅创建人或管理员可改/删；删除只删存档不删数据。
5. **企业报表（stub 诚实）**：默认 stub 不真发（sent=false + stub 回执、状态不变、不写发送记录、
   不置 last_send_time）；TP_REPORT_EMAIL_STUB=0 时走真发腿（monkeypatch senders.send 替身）：
   成功置 SENDED + last_send_time + 发送记录，失败置 SEND_FAILED；SENDED 编辑 409；复制加
   COPY_ 前缀并清空状态/发送时间；预览/测试发送不落库；调度经既有 schedule 服务（report_email
   主体，subject_id=企业报表 id），到点由 analysis_report_email_send 兜底识别并发送（stub 不真发）。
6. **权限**：非项目成员 403；写位 analysis:update；调度写位沿用 schedule:task:create/update。

只跑本文件：cd backend && .venv/Scripts/python.exe -m pytest \
tests/analysis/test_report_statistics_parity_0131.py -q
（与其它 agent 共跑共享 testpilot_pytest 库会互撞 DROP+CREATE；撞了改用
 TP_TEST_SCHEMA=testpilot_pytest_analysis。）
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import func, select

from app.core.registry import REGISTRY
from app.core.service import ServiceCtx
from app.modules.analysis import report_email_schemas as re_schemas
from app.modules.analysis.models import (
    EnterpriseReport,
    EnterpriseReportSendRecord,
    StatisticsReport,
)
from app.modules.api_test.models import ApiCase, ApiDefinition
from app.modules.functional.models import FunctionalCase
from app.modules.iam.models import CustomRole, ProjectMember
from app.modules.iam.project_services import role_by_code
from app.modules.notify import senders
from app.modules.notify.models import NotifyChannel
from app.modules.notify.senders import SendResult
from app.modules.performance.models import PerfCase
from app.modules.schedule.models import ScheduleTask
from app.modules.scenario.models import Scenario
from app.shared.daywindow import day_local

_BASE = "/api/v1"
STUB_RECEIPT = "stub 模式未真实发送"


# ── 造数工具 ───────────────────────────────────────────────────────────────
async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(session, pid: str, uid: str, role: str = "MEMBER") -> None:
    session.add(ProjectMember(project_id=pid, user_id=uid, role_code=role))
    await session.commit()


def _ms(dt: datetime) -> int:
    return int(dt.replace(tzinfo=UTC).timestamp() * 1000)


def _naive(dt: datetime) -> datetime:
    return dt.astimezone(UTC).replace(tzinfo=None)


def _fc(session, pid: str, cid: str, *, num: int, creator: str | None = None,
        owner: str | None = None, priority: str = "P1", case_status: str = "completed",
        module_id: str | None = None, status: str = "normal",
        created_at: datetime, updated_at: datetime | None = None) -> None:
    session.add(FunctionalCase(
        id=cid, project_id=pid, num=num, name="fc-" + cid, module_id=module_id,
        template_id="tpl-0131", priority=priority, case_status=case_status,
        status=status, owner_id=owner, created_by=creator,
        created_at=created_at, updated_at=updated_at or created_at,
    ))


def _api(session, pid: str, cid: str, *, def_id: str, module_id: str | None = None,
         owner: str | None = None, priority: str = "P2", case_status: str = "Prepare",
         status: str = "normal", created_at: datetime,
         updated_at: datetime | None = None) -> None:
    session.add(ApiDefinition(
        id=def_id, project_id=pid, module_id=module_id, name="api-def-" + def_id,
        protocol="http", method="GET", path="/ping", status="draft", version=1,
    ))
    session.add(ApiCase(
        id=cid, project_id=pid, definition_id=def_id, name="ac-" + cid,
        priority=priority, case_status=case_status, status=status, owner_id=owner,
        created_at=created_at, updated_at=updated_at or created_at,
    ))


def _scn(session, pid: str, cid: str, *, creator: str | None = None,
         owner: str | None = None, priority: str = "P2", status: str = "normal",
         module_id: str | None = None, created_at: datetime,
         updated_at: datetime | None = None) -> None:
    session.add(Scenario(
        id=cid, project_id=pid, module_id=module_id, name="scn-" + cid,
        status=status, priority=priority, step_graph={}, owner_id=owner,
        created_by=creator, created_at=created_at, updated_at=updated_at or created_at,
    ))


def _perf(session, pid: str, cid: str, *, creator: str | None = None,
          status: str = "normal", created_at: datetime,
          updated_at: datetime | None = None) -> None:
    session.add(PerfCase(
        id=cid, project_id=pid, name="perf-" + cid, method="GET",
        url="http://example.invalid/load", status=status, created_by=creator,
        created_by_name="perf", created_at=created_at, updated_at=updated_at or created_at,
    ))


# ═══════════ ① init 候选项 ═══════════════════════════════════════════════
async def test_project_stat_init_options(client, make_user, session) -> None:
    u, h = await make_user("rs-init", admin=True, name="初始化管理员")
    pid = await _proj(client, h, "报表初始化")
    r = await client.get(_BASE + "/analysis/project-statistics/init",
                         params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert [i["id"] for i in body["casetype"]] == [
        "testCase", "apiCase", "scenarioCase", "loadCase"]
    assert [i["id"] for i in body["caselevel"]] == ["P0", "P1", "P2", "P3"]
    assert [i["id"] for i in body["casestatus"]] == ["prepare", "underway", "completed"]
    assert any(i["id"] == u.id and i["label"] == "初始化管理员" for i in body["creator"])
    assert body["creator"] == body["maintainer"]


# ═══════════ ② 用例统计：四类用例、轴、排除表、零值补桶、筛选、排序 ═══════
async def test_case_count_four_types_and_zero_buckets(client, make_user, session) -> None:
    alice, h = await make_user("rs-cc-a", admin=True, name="Alice")
    now = datetime.now(UTC).replace(microsecond=0)
    pid = await _proj(client, h, "用例统计四类")
    # 四类各一条；接口用例无创建人列、性能用例无维护人/等级列（本地模型事实）。
    _fc(session, pid, "cc-f1", num=1, creator=alice.id, owner=alice.id,
        priority="P1", case_status="completed", created_at=_naive(now - timedelta(hours=1)))
    _api(session, pid, "cc-a1", def_id="cc-d1", owner=alice.id, priority="P2",
         case_status="Prepare", created_at=_naive(now - timedelta(hours=1)))
    _scn(session, pid, "cc-s1", creator=alice.id, owner=alice.id, priority="P2",
         status="normal", created_at=_naive(now - timedelta(hours=1)))
    _perf(session, pid, "cc-p1", creator=alice.id, status="normal",
          created_at=_naive(now - timedelta(hours=1)))
    # 回收站不进数
    _fc(session, pid, "cc-f2", num=2, creator=alice.id, status="recycled",
        created_at=_naive(now - timedelta(hours=1)))
    await session.commit()
    times = [_ms(now - timedelta(days=1)), _ms(now + timedelta(hours=1))]

    r = await client.post(_BASE + "/analysis/project-statistics/case-count", headers=h, json={
        "project_id": pid, "xaxis": "casetype", "time_type": "fixedTime", "times": times})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["computed_types"] == ["testCase", "apiCase", "scenarioCase", "loadCase"]
    assert body["scanned"] == 4
    assert body["total_partial"] is False
    assert body["excluded"] == [] and body["unavailable"] == []
    groups = {g["key"]: g for g in body["groups"]}
    assert set(groups) == {"testCase", "apiCase", "scenarioCase", "loadCase"}
    assert groups["testCase"]["counts"]["testCase"] == 1
    assert groups["apiCase"]["counts"]["apiCase"] == 1
    assert groups["scenarioCase"]["counts"]["scenarioCase"] == 1
    assert groups["loadCase"]["counts"]["loadCase"] == 1
    # 每类组里其它类型是真实 0（参与计算），不是 null
    assert groups["testCase"]["counts"]["apiCase"] == 0
    assert groups["testCase"]["total"] == 1
    assert body["categories"] == ["功能用例", "接口用例", "场景用例", "性能用例"]
    assert len(body["series"]) == 4

    # 按维护人：apiCase 与 loadCase 被口径排除 → 计数 null（不是 0）
    r = await client.post(_BASE + "/analysis/project-statistics/case-count", headers=h, json={
        "project_id": pid, "xaxis": "maintainer", "time_type": "fixedTime", "times": times})
    body = r.json()
    assert {e["type"] for e in body["excluded"]} == {"apiCase", "loadCase"}
    assert body["computed_types"] == ["testCase", "scenarioCase"]
    g = next(g for g in body["groups"] if g["key"] == alice.id)
    assert g["label"] == "Alice"
    assert g["counts"]["testCase"] == 1 and g["counts"]["scenarioCase"] == 1
    assert g["counts"]["apiCase"] is None and g["counts"]["loadCase"] is None
    assert g["total"] == 2

    # 按用例状态：apiCase 被排除
    r = await client.post(_BASE + "/analysis/project-statistics/case-count", headers=h, json={
        "project_id": pid, "xaxis": "casestatus", "time_type": "fixedTime", "times": times})
    body = r.json()
    assert {e["type"] for e in body["excluded"]} == {"apiCase"}
    g = next(g for g in body["groups"] if g["key"] == "completed")
    assert g["counts"]["testCase"] == 1 and g["counts"]["apiCase"] is None

    # 按等级：loadCase 被排除
    r = await client.post(_BASE + "/analysis/project-statistics/case-count", headers=h, json={
        "project_id": pid, "xaxis": "caselevel", "time_type": "fixedTime", "times": times})
    body = r.json()
    assert {e["type"] for e in body["excluded"]} == {"loadCase"}
    g = next(g for g in body["groups"] if g["key"] == "P1")
    assert g["counts"]["testCase"] == 1 and g["counts"]["loadCase"] is None


async def test_case_count_zero_bucket_filters_and_order(client, make_user, session) -> None:
    alice, h = await make_user("rs-ccb-a", admin=True, name="Alice")
    bob, hb = await make_user("rs-ccb-b", name="Bob")
    now = datetime.now(UTC).replace(microsecond=0)
    pid = await _proj(client, h, "用例统计筛选")
    await _member(session, pid, bob.id)
    t = _naive(now - timedelta(hours=1))
    # Alice 2 条（P1 completed + P2 prepare），Bob 1 条（P1 completed）
    _fc(session, pid, "cb-f1", num=1, creator=alice.id, owner=alice.id, priority="P1",
        case_status="completed", created_at=t)
    _fc(session, pid, "cb-f2", num=2, creator=alice.id, owner=alice.id, priority="P2",
        case_status="prepare", created_at=t)
    _fc(session, pid, "cb-f3", num=3, creator=bob.id, owner=bob.id, priority="P1",
        case_status="completed", created_at=t)
    await session.commit()
    times = [_ms(now - timedelta(days=1)), _ms(now + timedelta(hours=1))]

    # xaxis=creator order=desc：Alice(2) 排在 Bob(1) 前
    r = await client.post(_BASE + "/analysis/project-statistics/case-count", headers=h, json={
        "project_id": pid, "xaxis": "creator", "yaxis": ["testCase"],
        "time_type": "fixedTime", "times": times, "order": "desc"})
    body = r.json()
    assert [g["label"] for g in body["groups"]] == ["Alice", "Bob"]
    assert [g["total"] for g in body["groups"]] == [2, 1]

    # xaxis=creator order=asc：倒序
    r = await client.post(_BASE + "/analysis/project-statistics/case-count", headers=h, json={
        "project_id": pid, "xaxis": "creator", "yaxis": ["testCase"],
        "time_type": "fixedTime", "times": times, "order": "asc"})
    assert [g["label"] for g in r.json()["groups"]] == ["Bob", "Alice"]

    # xaxis=creator 且同名筛 creator=[bob]：Alice 被筛掉；Bob total=1
    r = await client.post(_BASE + "/analysis/project-statistics/case-count", headers=h, json={
        "project_id": pid, "xaxis": "creator", "yaxis": ["testCase"],
        "time_type": "fixedTime", "times": times,
        "filters": [{"type": "creator", "values": [bob.id]}]})
    body = r.json()
    assert body["scanned"] == 1
    assert [g["label"] for g in body["groups"]] == ["Bob"]

    # 同名筛选选中一个 0 条的用户：仍出桶（0 值补桶），不消失
    r = await client.post(_BASE + "/analysis/project-statistics/case-count", headers=h, json={
        "project_id": pid, "xaxis": "creator", "yaxis": ["testCase"],
        "time_type": "fixedTime", "times": times,
        "filters": [{"type": "creator", "values": [alice.id, "ghost-user"]}]})
    body = r.json()
    keys = [g["key"] for g in body["groups"]]
    assert "ghost-user" in keys
    ghost = next(g for g in body["groups"] if g["key"] == "ghost-user")
    assert ghost["total"] == 0 and ghost["counts"]["testCase"] == 0

    # And：priority P1 且 status completed（状态筛选大小写不敏感）
    r = await client.post(_BASE + "/analysis/project-statistics/case-count", headers=h, json={
        "project_id": pid, "xaxis": "creator", "yaxis": ["testCase"],
        "time_type": "fixedTime", "times": times, "filter_type": "And",
        "filters": [{"type": "caselevel", "values": ["P1"]},
                    {"type": "casestatus", "values": ["COMPLETED"]}]})
    body = r.json()
    # 存在 caselevel/casestatus 筛选 → 只有 testCase/scenarioCase 参与（本例 yaxis 只要 testCase）
    assert body["scanned"] == 2
    assert {g["label"]: g["total"] for g in body["groups"]} == {"Alice": 1, "Bob": 1}

    # Or：priority P2 或 status prepare → 只有 Alice 的 cb-f2 命中
    r = await client.post(_BASE + "/analysis/project-statistics/case-count", headers=h, json={
        "project_id": pid, "xaxis": "creator", "yaxis": ["testCase"],
        "time_type": "fixedTime", "times": times, "filter_type": "Or",
        "filters": [{"type": "caselevel", "values": ["P2"]},
                    {"type": "casestatus", "values": ["prepare"]}]})
    assert r.json()["scanned"] == 1

    # 非项目成员访问：403（Bob 已是项目成员，另造一个未加入项目的用户）
    _, outsider_h = await make_user("rs-ccb-out")
    r = await client.post(_BASE + "/analysis/project-statistics/case-count", headers=outsider_h, json={
        "project_id": pid, "xaxis": "creator", "yaxis": ["testCase"]})
    assert r.status_code == 403


async def test_case_count_missing_content_perm_is_null_not_zero(
        client, make_user, session) -> None:
    _, admin_h = await make_user("rs-ccp-admin", admin=True)
    worker, worker_h = await make_user("rs-ccp-worker", name="受限成员")
    now = datetime.now(UTC).replace(microsecond=0)
    pid = await _proj(client, admin_h, "用例统计缺权限")
    _fc(session, pid, "cp-f1", num=1, creator=worker.id, owner=worker.id,
        case_status="completed", created_at=_naive(now - timedelta(hours=1)))
    _api(session, pid, "cp-a1", def_id="cp-d1", owner=worker.id,
         created_at=_naive(now - timedelta(hours=1)))
    await session.commit()
    role_code = "rs-0131-no-api-read"
    session.add(CustomRole(code=role_code, project_id=pid, name="无接口用例读位",
                           template_code="MEMBER",
                           perms=[*role_by_code("MEMBER")["perms"], "-api:case:read"]))
    await _member(session, pid, worker.id, role_code)
    times = [_ms(now - timedelta(days=1)), _ms(now + timedelta(hours=1))]

    r = await client.post(_BASE + "/analysis/project-statistics/case-count", headers=worker_h,
                          json={"project_id": pid, "xaxis": "casetype", "time_type": "fixedTime",
                                "times": times})
    assert r.status_code == 200, r.text
    body = r.json()
    # 缺 api:case:read → apiCase 不进 computed_types，进 unavailable；counts 为 None
    assert body["computed_types"] == ["testCase", "scenarioCase", "loadCase"]
    unavailable = {e["type"]: e for e in body["unavailable"]}
    assert "apiCase" in unavailable
    assert unavailable["apiCase"]["perm"] == "api:case:read"
    assert body["total_partial"] is True
    g = next(g for g in body["groups"] if g["key"] == "testCase")
    assert g["counts"]["testCase"] == 1 and g["counts"]["apiCase"] is None
    assert g["total"] == 1
    assert "接口用例" in body["note"]


async def test_case_count_validation_bounds(client, make_user) -> None:
    _, h = await make_user("rs-ccv", admin=True)
    pid = await _proj(client, h, "用例统计校验")
    # 动态时间「天」上限 31（MS 筛选器上限）
    r = await client.post(_BASE + "/analysis/project-statistics/case-count", headers=h, json={
        "project_id": pid, "xaxis": "creator", "time_filter": {"time_range": 32,
                                                               "time_range_unit": "day"}})
    assert r.status_code == 422
    # 更多筛选最多 5 条（schema max_length）
    r = await client.post(_BASE + "/analysis/project-statistics/case-count", headers=h, json={
        "project_id": pid, "xaxis": "creator",
        "filters": [{"type": "caselevel", "values": ["P1"]}] * 6})
    assert r.status_code == 422
    # 未知横轴 422
    r = await client.post(_BASE + "/analysis/project-statistics/case-count", headers=h, json={
        "project_id": pid, "xaxis": "nope"})
    assert r.status_code == 422
    # 固定时间缺时间戳 422
    r = await client.post(_BASE + "/analysis/project-statistics/case-count", headers=h, json={
        "project_id": pid, "xaxis": "creator", "time_type": "fixedTime"})
    assert r.status_code == 422


# ═══════════ ③ 用例分析（趋势 / 活动统计）═══════════════════════════════
async def test_case_analysis_create_vs_update_and_tree(client, make_user, session) -> None:
    alice, h = await make_user("rs-an-a", admin=True, name="Alice")
    bob, _ = await make_user("rs-an-b", name="Bob")
    now = datetime.now(UTC).replace(microsecond=0)
    pid = await _proj(client, h, "用例分析")
    await _member(session, pid, bob.id)
    start = now - timedelta(days=3)
    end = now + timedelta(hours=1)
    # c1：只新建（updated==created）；c2：今天新建、昨天新建的另一个在今天改了；
    # c3：Bob 新建并改过；c4：回收站不进数
    c1_created = _naive(now - timedelta(hours=1))
    c2_created = _naive(now - timedelta(hours=26))
    c2_updated = _naive(now - timedelta(hours=2))
    c3_created = _naive(now - timedelta(hours=50))
    c3_updated = _naive(now - timedelta(hours=3))
    _fc(session, pid, "an-c1", num=1, owner=alice.id, priority="P1",
        case_status="completed", created_at=c1_created)
    _fc(session, pid, "an-c2", num=2, owner=alice.id, priority="P2",
        case_status="prepare", created_at=c2_created, updated_at=c2_updated)
    _fc(session, pid, "an-c3", num=3, owner=bob.id, priority="P1",
        case_status="completed", created_at=c3_created, updated_at=c3_updated)
    _fc(session, pid, "an-c4", num=4, owner=bob.id, status="recycled", created_at=c1_created)
    await session.commit()
    times = [_ms(start), _ms(end)]

    r = await client.post(_BASE + "/analysis/project-statistics/case-analysis", headers=h, json={
        "project_id": pid, "times": times})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["total_create"] == 3
    assert body["total_update"] == 2  # c2 与 c3 各一次；纯新建不算修改
    rows = {row["date"]: row for row in body["rows"]}
    # c1 只进新增日，不进修改日
    d1 = day_local(c1_created)
    assert rows[d1]["create_count"] >= 1
    d2u = day_local(c2_updated)
    assert rows[d2u]["update_count"] >= 1
    # c1 的新建日不应有来自 c1 的修改：逐日行修改总数 = 2
    assert sum(row["update_count"] for row in body["rows"]) == 2
    assert sum(row["create_count"] for row in body["rows"]) == 3
    # 序列：无 users 时 2 条（新增/修改），长度 = 日期数
    assert len(body["dates"]) == len(body["rows"])
    assert [s["name"] for s in body["series"]] == ["新增用例", "修改用例"]
    assert all(len(s["values"]) == len(body["dates"]) for s in body["series"])

    # 指定维护人 users=[alice,bob]：树表每行两个子项，父行 = 子行之和；按人出 4 条序列
    r = await client.post(_BASE + "/analysis/project-statistics/case-analysis", headers=h, json={
        "project_id": pid, "times": times, "users": [alice.id, bob.id]})
    body = r.json()
    assert body["total_create"] == 3 and body["total_update"] == 2
    assert all(len(row["children"]) == 2 for row in body["rows"])
    assert all(row["create_count"] == sum(c["create_count"] for c in row["children"])
               for row in body["rows"])
    assert all(row["update_count"] == sum(c["update_count"] for c in row["children"])
               for row in body["rows"])
    names = {c["name"] for row in body["rows"] for c in row["children"]}
    assert names == {"Alice", "Bob"}
    assert len(body["series"]) == 4
    assert all(s["user_id"] in (alice.id, bob.id) for s in body["series"])

    # 优先级筛选 P2 → 只剩 c2：新增 1 修改 1
    r = await client.post(_BASE + "/analysis/project-statistics/case-analysis", headers=h, json={
        "project_id": pid, "times": times, "prioritys": ["P2"]})
    body = r.json()
    assert body["total_create"] == 1 and body["total_update"] == 1


async def test_case_analysis_multi_project_and_module_guard(
        client, make_user, session) -> None:
    _, h = await make_user("rs-anm", admin=True)
    now = datetime.now(UTC).replace(microsecond=0)
    p1 = await _proj(client, h, "分析多项目A")
    p2 = await _proj(client, h, "分析多项目B")
    _fc(session, p1, "am-f1", num=1, created_at=_naive(now - timedelta(hours=1)))
    _fc(session, p2, "am-f2", num=1, created_at=_naive(now - timedelta(hours=1)))
    await session.commit()
    times = [_ms(now - timedelta(days=1)), _ms(now + timedelta(hours=1))]
    r = await client.post(_BASE + "/analysis/project-statistics/case-analysis", headers=h, json={
        "project_id": p1, "projects": [p1, p2], "times": times})
    assert r.status_code == 200, r.text
    assert r.json()["total_create"] == 2
    # 跨项目 + 模块筛选 → 422（MS 筛选器多项目禁用模块树）
    r = await client.post(_BASE + "/analysis/project-statistics/case-analysis", headers=h, json={
        "project_id": p1, "projects": [p1, p2], "times": times, "modules": ["m-1"]})
    assert r.status_code == 422


async def test_case_analysis_missing_content_perm_degrades(
        client, make_user, session) -> None:
    _, admin_h = await make_user("rs-and-admin", admin=True)
    worker, worker_h = await make_user("rs-and-worker")
    now = datetime.now(UTC).replace(microsecond=0)
    pid = await _proj(client, admin_h, "用例分析缺权限")
    _fc(session, pid, "ad-f1", num=1, created_at=_naive(now - timedelta(hours=1)))
    await session.commit()
    role_code = "rs-0131-no-func-read"
    session.add(CustomRole(code=role_code, project_id=pid, name="无功能用例读位",
                           template_code="MEMBER",
                           perms=[*role_by_code("MEMBER")["perms"], "-functional:case:read"]))
    await _member(session, pid, worker.id, role_code)
    r = await client.post(_BASE + "/analysis/project-statistics/case-analysis",
                          headers=worker_h, json={"project_id": pid})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["rows"] == [] and body["total_create"] == 0
    assert "functional:case:read" in body["note"]


# ═══════════ ④ 历史报表（保存 / 读取重算 / 改名 / 删除）══════════════════
async def test_statistics_history_save_list_get_rename_delete(client, make_user, session) -> None:
    admin, h = await make_user("rs-h-admin", admin=True, name="管理员")
    owner, ho = await make_user("rs-h-owner", name="报表主人")
    other, hx = await make_user("rs-h-other", name="其他成员")
    now = datetime.now(UTC).replace(microsecond=0)
    pid = await _proj(client, h, "历史报表")
    await _member(session, pid, owner.id, "PROJECT_ADMIN")
    await _member(session, pid, other.id)
    _fc(session, pid, "h-f1", num=1, creator=owner.id, case_status="completed",
        created_at=_naive(now - timedelta(hours=1)))
    await session.commit()

    # 缺省名：用例统计报表；固定时间原样回放
    r = await client.post(_BASE + "/analysis/statistics-history", headers=ho, json={
        "project_id": pid, "report_type": "TEST_CASE_COUNT",
        "select_option": {"xaxis": "casetype", "time_type": "fixedTime",
                          "times": [_ms(now - timedelta(days=1)), _ms(now + timedelta(hours=1))]},
        "data_option": {"kind": "case-count", "result": {"groups": [{"key": "x"}]}}})
    assert r.status_code == 201, r.text
    saved = r.json()
    assert saved["name"] == "用例统计报表"
    assert saved["is_mine"] is True and saved["created_by"] == owner.id
    hid = saved["id"]

    r = await client.post(_BASE + "/analysis/statistics-history", headers=ho, json={
        "project_id": pid, "name": "分析存档", "report_type": "TEST_CASE_ANALYSIS",
        "select_option": {}, "data_option": {"kind": "case-analysis"}})
    assert r.status_code == 201
    assert r.json()["name"] == "分析存档"

    # 列表：all 两条；mine 过滤；report_type/name 过滤
    r = await client.get(_BASE + "/analysis/statistics-history", headers=h,
                         params={"project_id": pid})
    assert r.status_code == 200 and len(r.json()["items"]) == 2
    r = await client.get(_BASE + "/analysis/statistics-history", headers=h,
                         params={"project_id": pid, "report_type": "TEST_CASE_ANALYSIS"})
    assert [i["name"] for i in r.json()["items"]] == ["分析存档"]
    r = await client.get(_BASE + "/analysis/statistics-history", headers=h,
                         params={"project_id": pid, "tab": "mine"})
    assert r.json()["items"] == []
    r = await client.get(_BASE + "/analysis/statistics-history", headers=ho,
                         params={"project_id": pid, "tab": "mine"})
    assert len(r.json()["items"]) == 2

    # 固定时间读取：不重算
    r = await client.get(_BASE + f"/analysis/statistics-history/{hid}", headers=h,
                         params={"project_id": pid})
    assert r.status_code == 200, r.text
    assert r.json()["recomputed"] is False
    assert r.json()["data_option"]["result"]["groups"] == [{"key": "x"}]

    # 非创建人（普通成员）改名 → 403；创建人改名 → 200
    r = await client.post(_BASE + f"/analysis/statistics-history/{hid}/update", headers=hx,
                          json={"project_id": pid, "name": "越权改名"})
    assert r.status_code == 403
    r = await client.post(_BASE + f"/analysis/statistics-history/{hid}/update", headers=ho,
                          json={"project_id": pid, "name": "重命名后的报表"})
    assert r.status_code == 200 and r.json()["name"] == "重命名后的报表"

    # 管理员删除他人存档 → 200；再取 404；存档删除不影响用例数据
    r = await client.post(_BASE + f"/analysis/statistics-history/{hid}/delete", headers=h,
                          json={"project_id": pid})
    assert r.status_code == 200
    r = await client.get(_BASE + f"/analysis/statistics-history/{hid}", headers=h,
                         params={"project_id": pid})
    assert r.status_code == 404
    cnt = (await session.execute(select(func.count(FunctionalCase.id))
                                 .where(FunctionalCase.project_id == pid))).scalar_one()
    assert cnt == 1
    total_rows = (await session.execute(select(func.count(StatisticsReport.id))
                                        .where(StatisticsReport.project_id == pid))).scalar_one()
    assert total_rows == 1


async def test_statistics_history_dynamic_recompute(client, make_user, session) -> None:
    owner, h = await make_user("rs-hd", admin=True)
    now = datetime.now(UTC).replace(microsecond=0)
    pid = await _proj(client, h, "动态重算")
    _fc(session, pid, "hd-f1", num=1, creator=owner.id, case_status="completed",
        created_at=_naive(now - timedelta(hours=1)))
    await session.commit()
    r = await client.post(_BASE + "/analysis/statistics-history", headers=h, json={
        "project_id": pid, "name": "动态统计", "report_type": "TEST_CASE_COUNT",
        "select_option": {"xaxis": "casetype", "yaxis": ["testCase"],
                          "time_type": "dynamicTime",
                          "time_filter": {"time_range": 7, "time_range_unit": "day"}},
        "data_option": {"kind": "case-count", "result": {"groups": [], "stale": True}}})
    assert r.status_code == 201, r.text
    hid = r.json()["id"]
    r = await client.get(_BASE + f"/analysis/statistics-history/{hid}", headers=h,
                         params={"project_id": pid})
    body = r.json()
    assert body["recomputed"] is True
    res = body["data_option"]["result"]
    assert body["data_option"]["kind"] == "case-count"
    assert "stale" not in res
    g = next(g for g in res["groups"] if g["key"] == "testCase")
    assert g["counts"]["testCase"] == 1


# ═══════════ ⑤ 企业报表：CRUD / stub 诚实 / 真发替身 / 复制 / 删除 ══════════
async def test_enterprise_report_crud_preview_and_stub_send(client, make_user, session,
                                                           monkeypatch) -> None:
    monkeypatch.setenv("TP_REPORT_EMAIL_STUB", "1")
    admin, h = await make_user("rs-er-admin", admin=True, name="报表管理员")
    pid = await _proj(client, h, "企业报表")
    now = datetime.now(UTC).replace(microsecond=0)
    _fc(session, pid, "er-f1", num=1, creator=admin.id, case_status="completed",
        created_at=_naive(now - timedelta(hours=1)))
    await session.commit()
    # 先存一份历史报表供 report 段引用
    r = await client.post(_BASE + "/analysis/statistics-history", headers=h, json={
        "project_id": pid, "name": "月度用例统计", "report_type": "TEST_CASE_COUNT",
        "select_option": {"xaxis": "casetype", "yaxis": ["testCase"],
                          "time_type": "dynamicTime",
                          "time_filter": {"time_range": 7, "time_range_unit": "day"}},
        "data_option": {"kind": "case-count", "result": {"groups": []}}})
    hid = r.json()["id"]
    steps = [
        {"name": "说明", "type": "txt", "preview_context": "本月质量概览"},
        {"name": "统计", "type": "report", "report_record_id": hid},
    ]

    # 非法邮箱 422；引用不存在的历史报表 422
    r = await client.post(_BASE + "/analysis/enterprise-reports", headers=h, json={
        "project_id": pid, "name": "坏邮箱", "addressee": ["not-an-email"]})
    assert r.status_code == 422
    r = await client.post(_BASE + "/analysis/enterprise-reports", headers=h, json={
        "project_id": pid, "name": "坏引用",
        "report_content": [{"name": "x", "type": "report",
                            "report_record_id": "no-such-history"}]})
    assert r.status_code == 422

    # 新建草稿
    r = await client.post(_BASE + "/analysis/enterprise-reports", headers=h, json={
        "project_id": pid, "name": "月度质量报表",
        "addressee": ["qa@example.com", "qa@example.com"], "duplicated": ["cc@example.com"],
        "report_content": steps, "status": "NEW"})
    assert r.status_code == 201, r.text
    created = r.json()
    assert created["sent"] is False and created["stub"] is False
    rep = created["report"]
    assert rep["status"] == "NEW"
    assert rep["addressee"] == ["qa@example.com"]  # 去重
    assert rep["schedule_status"] == "NOTSET"
    rid = rep["id"]

    # 列表：名称过滤 / 分页 / created_by_name / is_mine
    r = await client.get(_BASE + "/analysis/enterprise-reports", headers=h,
                         params={"project_id": pid, "name": "月度"})
    assert r.status_code == 200, r.text
    lst = r.json()
    assert lst["total"] == 1 and lst["items"][0]["id"] == rid
    assert lst["items"][0]["created_by_name"] == "报表管理员"
    assert lst["items"][0]["is_mine"] is True
    r = await client.get(_BASE + "/analysis/enterprise-reports", headers=h,
                         params={"project_id": pid, "schedule_status": "NOTSET"})
    assert r.json()["total"] == 1
    r = await client.get(_BASE + "/analysis/enterprise-reports", headers=h,
                         params={"project_id": pid, "schedule_status": "OPEN"})
    assert r.json()["total"] == 0

    # 预览：按引用现渲染 Markdown 表格（不落库）
    r = await client.post(_BASE + "/analysis/enterprise-reports/preview", headers=h, json={
        "project_id": pid, "name": "预览", "report_content": steps})
    assert r.status_code == 200, r.text
    pv = r.json()
    assert "本月质量概览" in pv["markdown"]
    assert "| 分组 | 功能用例 | 合计 |" in pv["markdown"]
    assert "| 功能用例 | 1 | 1 |" in pv["markdown"]
    assert pv["notes"] == []
    # 引用被删历史报表：预览不崩，写 note 不拿 0 行冒充统计
    r = await client.post(_BASE + "/analysis/enterprise-reports/preview", headers=h, json={
        "project_id": pid, "name": "预览坏引用",
        "report_content": [{"name": "统计", "type": "report",
                            "report_record_id": "gone"}]})
    assert r.status_code == 200
    assert any("不存在或已删除" in n for n in r.json()["notes"])

    # stub 模式「保存并发送」：不真发、状态仍 NEW、无发送记录、无 last_send_time
    r = await client.post(_BASE + "/analysis/enterprise-reports", headers=h, json={
        "project_id": pid, "name": "存并发送", "addressee": ["qa@example.com"],
        "report_content": steps, "status": "send"})
    assert r.status_code == 201, r.text
    sent_body = r.json()
    assert sent_body["sent"] is False and sent_body["stub"] is True
    assert STUB_RECEIPT in sent_body["errors"]
    assert sent_body["report"]["status"] == "NEW"
    assert sent_body["report"]["last_send_time"] is None
    sid = sent_body["report"]["id"]
    r = await client.get(_BASE + f"/analysis/enterprise-reports/{sid}/send-records",
                         headers=h, params={"project_id": pid})
    assert r.status_code == 200 and r.json()["items"] == []
    # 发送时缺收件人 → 422
    r = await client.post(_BASE + "/analysis/enterprise-reports", headers=h, json={
        "project_id": pid, "name": "无收件人", "report_content": steps, "status": "send"})
    assert r.status_code == 422

    # 测试发送（stub）：带测试横幅、不落发送记录、不改状态
    r = await client.post(_BASE + f"/analysis/enterprise-reports/{rid}/test-send", headers=h,
                          json={"project_id": pid, "to": ["test@example.com"]})
    assert r.status_code == 200, r.text
    ts = r.json()
    assert ts["stub"] is True and ts["sent"] is False and ts["ok"] is False
    assert STUB_RECEIPT in ts["errors"]
    assert ts["recipients"] == ["test@example.com"]

    # 更新（草稿可改）：改名 + 换收件人
    r = await client.post(_BASE + f"/analysis/enterprise-reports/{rid}/update", headers=h, json={
        "project_id": pid, "report_id": rid, "name": "月度质量报表V2",
        "addressee": ["new@example.com"], "duplicated": [], "report_content": steps,
        "status": "NEW"})
    assert r.status_code == 200, r.text
    assert r.json()["report"]["name"] == "月度质量报表V2"
    assert r.json()["report"]["addressee"] == ["new@example.com"]

    # 复制：COPY_ 前缀 + 状态 NEW + 无 last_send_time
    r = await client.post(_BASE + f"/analysis/enterprise-reports/{sid}/copy", headers=h,
                          json={"project_id": pid, "report_id": sid})
    assert r.status_code == 201, r.text
    copied = r.json()
    assert copied["name"] == "COPY_存并发送"
    assert copied["status"] == "NEW" and copied["last_send_time"] is None
    assert copied["id"] != sid
    # 复制体仍可带原 steps（引用仍存在；响应会把可空字段规整成 null/""，按有效字段比对）
    def _norm(seq):
        return [{k: v for k, v in s.items() if v not in (None, "")} for s in seq]
    assert _norm(copied["report_content"]) == _norm(steps)

    # 批量删除 + 单删
    r = await client.post(_BASE + "/analysis/enterprise-reports/batch-delete", headers=h,
                          json={"project_id": pid, "ids": [rid, copied["id"]]})
    assert r.status_code == 200, r.text
    r = await client.post(_BASE + f"/analysis/enterprise-reports/{sid}/delete", headers=h,
                          json={"project_id": pid})
    assert r.status_code == 200
    r = await client.get(_BASE + "/analysis/enterprise-reports", headers=h,
                         params={"project_id": pid})
    assert r.json()["total"] == 0


async def test_enterprise_report_real_send_with_fake_sender(client, make_user, session,
                                                           monkeypatch) -> None:
    monkeypatch.setenv("TP_REPORT_EMAIL_STUB", "0")
    admin, h = await make_user("rs-er-real", admin=True, name="真发管理员")
    pid = await _proj(client, h, "企业报表真发")
    now = datetime.now(UTC).replace(microsecond=0)
    _fc(session, pid, "es-f1", num=1, creator=admin.id, case_status="completed",
        created_at=_naive(now - timedelta(hours=1)))
    chan = NotifyChannel(
        id="rs-0131-mail", name="测试邮箱", type="EMAIL",
        config={"smtp_host": "smtp.invalid", "to_addr": "ops@example.com",
                "from_addr": "bot@example.com"})
    session.add(chan)
    await session.commit()
    calls: list[dict] = []

    async def _fake_send(target, markdown, to_addrs=None):
        calls.append({"target": target, "markdown": markdown, "to_addrs": list(to_addrs or [])})
        return SendResult(ok=True, latency_ms=7, raw="250 ok")

    monkeypatch.setattr(senders, "send", _fake_send)
    steps = [{"name": "说明", "type": "txt", "preview_context": "真实发送正文"}]

    r = await client.post(_BASE + "/analysis/enterprise-reports", headers=h, json={
        "project_id": pid, "name": "真发报表",
        "addressee": ["qa@example.com"], "duplicated": ["cc@example.com"],
        "report_content": steps, "status": "send"})
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["sent"] is True and body["stub"] is False and body["errors"] == []
    rep = body["report"]
    assert rep["status"] == "SENDED" and rep["last_send_time"] is not None
    rid = rep["id"]
    # 真发腿确实被调用：目标 EMAIL 渠道 + 收件人 = 收件人+抄送
    assert len(calls) == 1
    assert calls[0]["target"]["type"] == "EMAIL"
    assert calls[0]["to_addrs"] == ["qa@example.com", "cc@example.com"]
    assert "真实发送正文" in calls[0]["markdown"]

    # 发送记录落账
    r = await client.get(_BASE + f"/analysis/enterprise-reports/{rid}/send-records",
                         headers=h, params={"project_id": pid})
    assert r.status_code == 200
    recs = r.json()["items"]
    assert len(recs) == 1
    assert recs[0]["addressee"] == ["qa@example.com"]
    assert recs[0]["created_by_name"] == "真发管理员"

    # 已发送（SENDED）不可编辑：409（同 MS 列表对 SENDED 禁用编辑）
    r = await client.post(_BASE + f"/analysis/enterprise-reports/{rid}/update", headers=h, json={
        "project_id": pid, "report_id": rid, "name": "改名试图",
        "addressee": ["qa@example.com"], "report_content": steps, "status": "NEW"})
    assert r.status_code == 409
    # 复制可编辑：状态 NEW
    r = await client.post(_BASE + f"/analysis/enterprise-reports/{rid}/copy", headers=h,
                          json={"project_id": pid, "report_id": rid})
    assert r.status_code == 201 and r.json()["status"] == "NEW"

    # 真发失败：置 SEND_FAILED 并返回原因（不谎称成功）
    async def _fail_send(target, markdown, to_addrs=None):
        return SendResult(ok=False, error="550 mailbox unavailable")

    monkeypatch.setattr(senders, "send", _fail_send)
    r = await client.post(_BASE + "/analysis/enterprise-reports", headers=h, json={
        "project_id": pid, "name": "失败报表", "addressee": ["qa@example.com"],
        "report_content": steps, "status": "send"})
    assert r.status_code == 201, r.text
    fb = r.json()
    assert fb["sent"] is False and fb["stub"] is False
    assert fb["report"]["status"] == "SEND_FAILED"
    assert "550 mailbox unavailable" in fb["error"]
    fid = fb["report"]["id"]
    r = await client.get(_BASE + f"/analysis/enterprise-reports/{fid}/send-records",
                         headers=h, params={"project_id": pid})
    assert r.json()["items"] == []  # 失败不写发送记录


# ═══════════ ⑥ 企业报表：调度（复用 schedule 服务）+ 到点发送兜底 ══════════
async def test_enterprise_report_schedule_and_fire_fallback(client, make_user, session,
                                                             monkeypatch) -> None:
    monkeypatch.setenv("TP_REPORT_EMAIL_STUB", "1")
    admin, h = await make_user("rs-ers-admin", admin=True)
    pid = await _proj(client, h, "企业报表调度")
    chan = NotifyChannel(id="rs-0131-mail2", name="调度邮箱", type="EMAIL",
                         config={"smtp_host": "smtp.invalid", "to_addr": "ops@example.com"})
    chan_id = chan.id
    session.add(chan)
    await session.commit()
    r = await client.post(_BASE + "/analysis/enterprise-reports", headers=h, json={
        "project_id": pid, "name": "定时报表", "addressee": ["qa@example.com"],
        "report_content": [{"name": "段", "type": "txt", "preview_context": "定时正文"}],
        "status": "NEW"})
    rid = r.json()["report"]["id"]

    # 未设置调度：NOTSET
    r = await client.get(_BASE + f"/analysis/enterprise-reports/{rid}/schedule", headers=h,
                         params={"project_id": pid})
    assert r.status_code == 200 and r.json()["status"] == "NOTSET"
    # 非法 cron → 422（沿用 schedule 校验）
    r = await client.post(_BASE + f"/analysis/enterprise-reports/{rid}/schedule", headers=h,
                          json={"project_id": pid, "cron": "0 2 * *", "enabled": 1,
                                "channel_ids": [chan_id]})
    assert r.status_code == 422
    # 建调度：OPEN + 下次触发时刻（schedule next_5 计算）
    r = await client.post(_BASE + f"/analysis/enterprise-reports/{rid}/schedule", headers=h,
                          json={"project_id": pid, "cron": "0 3 * * *", "enabled": 1,
                                "channel_ids": [chan_id]})
    assert r.status_code == 200, r.text
    sc = r.json()
    assert sc["status"] == "OPEN" and sc["cron"] == "0 3 * * *"
    assert sc["execute_time"] and sc["schedule_id"]
    assert sc["channel_ids"] == [chan_id]
    # 落的是 schedule_task：subject_type=report_email、subject_id=企业报表 id
    row = (await session.execute(select(ScheduleTask).where(
        ScheduleTask.id == sc["schedule_id"]))).scalar_one()
    assert row.subject_type == "report_email" and row.subject_id == rid
    # 列表按调度状态筛：OPEN 命中 / NOTSET 不命中；item 带 cron 与 execute_time
    r = await client.get(_BASE + "/analysis/enterprise-reports", headers=h,
                         params={"project_id": pid, "schedule_status": "OPEN"})
    items = r.json()["items"]
    assert len(items) == 1 and items[0]["schedule_cron"] == "0 3 * * *"
    assert items[0]["schedule_execute_time"] == sc["execute_time"]
    r = await client.get(_BASE + "/analysis/enterprise-reports", headers=h,
                         params={"project_id": pid, "schedule_status": "NOTSET"})
    assert r.json()["total"] == 0

    # 到点发送兜底：analysis_report_email_send 找不到报表定义 → 识别企业报表；stub 不真发
    spec = REGISTRY.get("analysis_report_email_send")
    assert spec is not None
    ctx = ServiceCtx(entry="schedule", user_id=admin.id, db=session,
                     user_name="rs-ers-admin", is_system_admin=True, perms={"*"})
    out = await spec.handler(spec.model.model_validate(
        {"project_id": pid, "definition_id": rid, "channel_ids": [chan_id]}), ctx)
    assert isinstance(out, re_schemas.ReportEmailSendOut)
    assert out.stub is True and out.definition_name == "定时报表"
    assert out.ok is True
    assert [x.sent for x in out.results] == [False]
    assert STUB_RECEIPT in (out.results[0].error or "")
    rep_row = await session.get(EnterpriseReport, rid)
    await session.refresh(rep_row)
    assert rep_row.status == "NEW" and rep_row.last_send_time is None
    # 两边都查不到（既不是报表定义也不是企业报表）→ 仍 404
    with pytest.raises(Exception) as ei:
        await spec.handler(spec.model.model_validate(
            {"project_id": pid, "definition_id": "no-such-either",
             "channel_ids": [chan_id]}), ctx)
    assert "404" in str(ei.value) or "不存在" in str(ei.value)

    # 停用调度：SHUT；更新时间；再删报表 → 级联删 schedule_task
    r = await client.post(_BASE + f"/analysis/enterprise-reports/{rid}/schedule", headers=h,
                          json={"project_id": pid, "cron": "30 4 * * *", "enabled": 0,
                                "channel_ids": []})
    sc2 = r.json()
    assert sc2["status"] == "SHUT" and sc2["cron"] == "30 4 * * *"
    assert sc2["execute_time"] is None
    assert sc2["schedule_id"] == sc["schedule_id"]
    r = await client.get(_BASE + f"/analysis/enterprise-reports/{rid}/schedule", headers=h,
                         params={"project_id": pid})
    assert r.json()["status"] == "SHUT"
    r = await client.post(_BASE + f"/analysis/enterprise-reports/{rid}/delete", headers=h,
                          json={"project_id": pid})
    assert r.status_code == 200
    left = (await session.execute(select(func.count(ScheduleTask.id)).where(
        ScheduleTask.subject_type == "report_email",
        ScheduleTask.subject_id == rid))).scalar_one()
    assert left == 0


async def test_enterprise_report_groups_from_org(client, make_user, session) -> None:
    root, h = await make_user("rs-erg-root", admin=True)
    member_user, _ = await make_user("rs-erg-member", name="组员甲")
    member_user.email = "zu@example.com"
    await session.commit()
    # 建组织 + 成员 + 用户组（复用组织 API 的真实路径）
    r = await client.post(_BASE + "/system/orgs", headers=h,
                          json={"name": "报表组织", "code": "rs0131"})
    assert r.status_code == 201, r.text
    org_id = r.json()["id"]
    r = await client.post(_BASE + "/system/orgs/members/set", headers=h,
                          json={"org_id": org_id, "account": "rs-erg-member",
                                "role_code": "ORG_MEMBER"})
    assert r.status_code == 200, r.text
    r = await client.post(_BASE + "/system/orgs/groups", headers=h,
                          json={"org_id": org_id, "name": "质量组", "perms": []})
    assert r.status_code == 201, r.text
    gid = r.json()["id"]
    r = await client.post(_BASE + "/system/orgs/groups/members/set", headers=h,
                          json={"group_id": gid, "account": "rs-erg-member"})
    assert r.status_code == 200, r.text
    pid = await _proj(client, h, "企业报表用户组")
    r = await client.post(_BASE + "/system/orgs/projects/assign", headers=h,
                          json={"org_id": org_id, "target_project_id": pid})
    assert r.status_code == 200, r.text
    r = await client.get(_BASE + "/analysis/enterprise-reports/user-groups", headers=h,
                         params={"project_id": pid})
    assert r.status_code == 200, r.text
    body = r.json()
    assert "组织级用户组" in body["note"]
    grp = next(g for g in body["groups"] if g["group_name"] == "质量组")
    assert "zu@example.com" in grp["emails"]
    assert any(m["name"] == "组员甲" for m in grp["members"])


async def test_enterprise_report_send_records_and_permissions(
        client, make_user, session, monkeypatch) -> None:
    """权限边界：非成员 403；只读成员可看不可写；发送记录按项目隔离。"""
    admin, h = await make_user("rs-erp-admin", admin=True)
    reader, hr = await make_user("rs-erp-reader")
    outsider, hx = await make_user("rs-erp-out")
    pid = await _proj(client, h, "企业报表权限")
    await _member(session, pid, reader.id, "READONLY")
    r = await client.post(_BASE + "/analysis/enterprise-reports", headers=h, json={
        "project_id": pid, "name": "只读可见", "report_content": [
            {"name": "段", "type": "txt", "preview_context": "正文"}]})
    rid = r.json()["report"]["id"]
    r = await client.get(_BASE + "/analysis/enterprise-reports", headers=hr,
                         params={"project_id": pid})
    assert r.status_code == 200 and r.json()["total"] == 1
    r = await client.post(_BASE + "/analysis/enterprise-reports", headers=hr, json={
        "project_id": pid, "name": "只读不能建"})
    assert r.status_code == 403
    r = await client.get(_BASE + "/analysis/enterprise-reports", headers=hx,
                         params={"project_id": pid})
    assert r.status_code == 403
    r = await client.post(_BASE + f"/analysis/enterprise-reports/{rid}/test-send",
                          headers=hx, json={"project_id": pid, "to": ["x@example.com"]})
    assert r.status_code == 403
    # 未挂发送的报表不存在 → 404
    r = await client.get(_BASE + "/analysis/enterprise-reports/no-such-id", headers=h,
                         params={"project_id": pid})
    assert r.status_code == 404
    # 发送记录表与定时任务表存在且口径一致（stub 下无发送记录）
    n = (await session.execute(select(func.count(EnterpriseReportSendRecord.id)))).scalar_one()
    assert n == 0
