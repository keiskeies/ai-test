"""0138：UI 报告列表的类型筛选（subject_type）与重命名标题关键词匹配。

跑法（只跑本文件）：
    cd backend && TP_TEST_SCHEMA=testpilot_uiperf_closeout .venv/Scripts/python.exe -m pytest tests/test_0138_ui_report_filter.py -q

钉死：
① 不传 subject_type 时 ui_case 与 ui_scenario 两类都回（存量口径不变）；
② subject_type 精确切片；词表外 422（不静默忽略）；
③ 关键词同时匹配 subject_name 快照与 title 自有名（改过名的报告按屏上名字也能搜到）。
"""
from __future__ import annotations

from datetime import UTC, datetime

from app.core.db import new_id
from app.modules.execution.models import RunRecord
from app.modules.ui_test import report_services  # noqa: F401  # 注册读路由

BASE = "/api/v1"


async def _proj(client, headers: dict, name: str) -> str:
    r = await client.post(BASE + "/projects", json={"name": name}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _run(pid: str, *, subject_type: str, name: str, title: str | None = None) -> RunRecord:
    at = datetime.now(UTC).replace(tzinfo=None)
    return RunRecord(
        project_id=pid, subject_type=subject_type, subject_id=new_id(),
        subject_name=name, title=title, trigger="manual", status="passed",
        created_by=new_id(), started_at=at, finished_at=at, elapsed_ms=100,
        env_name=None, stats=None,
    )


async def test_ui_report_subject_type_filter_and_title_keyword(client, session, make_user) -> None:
    _, h = await make_user("uirep0138", admin=True)
    pid = await _proj(client, h, "报告类型筛选")
    case_run = _run(pid, subject_type="ui_case", name="用例报告", title="改名后的自有标题")
    scen_run = _run(pid, subject_type="ui_scenario", name="场景报告")
    other_run = _run(pid, subject_type="scenario", name="接口场景不是UI")
    session.add_all([case_run, scen_run, other_run])
    await session.commit()

    async def _list(**params) -> dict:
        r = await client.get(BASE + "/ui-reports",
                             params={"project_id": pid, **params}, headers=h)
        assert r.status_code == 200, r.text
        return r.json()

    both = await _list()
    assert sorted(i["subject_type"] for i in both["items"]) == ["ui_case", "ui_scenario"]
    assert [i["subject_name"] for i in both["items"]] != []

    only_case = await _list(subject_type="ui_case")
    assert [i["id"] for i in only_case["items"]] == [case_run.id]
    only_scen = await _list(subject_type="ui_scenario")
    assert [i["id"] for i in only_scen["items"]] == [scen_run.id]

    bad = await client.get(BASE + "/ui-reports",
                           params={"project_id": pid, "subject_type": "scenario"}, headers=h)
    assert bad.status_code == 422, bad.text

    # 关键词：既有快照名也有重命名后的自有名，两处都按字面量命中。
    by_title = await _list(keyword="改名后的")
    assert [i["id"] for i in by_title["items"]] == [case_run.id]
    by_name = await _list(keyword="用例报告")
    assert [i["id"] for i in by_name["items"]] == [case_run.id]
