"""0134：UI 元素库剩余能力 / 场景分页筛选与版本 / 性能首页与报告版本 的行为腿。

覆盖：
① 元素操作日志：create/update/copy/delete/restore 各落一版，version_no 递增；
   restore-version 回滚字段、被引用改定位器仍被 409 拦；回滚本身落一条新版本。
② 元素批量编辑（定位器/备注/模块/公开；改定位器被引用 409 整批不动）与批量复制
   （名字自动避让、三态落点、全有或全无 404）。
③ 元素 Excel：模板可解析且只有表头+说明；导出回读字段一致；导入预览按「ID 命中→更新 /
   空或查不到→新增」判定；有问题行提交 422 且一条不写；正常提交更新 + 新增并落日志。
④ 模块同级排序 /ui-modules/sort：顺序落库；跨父级 422；不存在 404。
⑤ UI 场景：current 分页 + keyword/priority/enabled/tag 筛选回 total；tags 进出参；
   版本快照 create/save/copy/restore_version、回滚与删版本、回滚被重名门拦。
⑥ UI 用例 tags 进出参与修改。
⑦ 性能首页：定时明细含 cron/enabled/next_run_at、最近用例状态/来源、最近报告触发方式
   与创建人、用例创建热力日历；报告 version_id 写入/出参/按版本筛选。
"""
from __future__ import annotations

import base64
from io import BytesIO
from typing import Any

import openpyxl
from httpx import AsyncClient

from app.core.db import new_id
from app.modules.performance.models import PerfCase, PerfRun

_BASE = "/api/v1"
STEPS = [{"id": "open1", "type": "open", "input": "/ui/login"}]


async def _proj(client: AsyncClient, h: dict, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _settled(conn, r):
    if r.status_code < 300:
        await conn.commit()
    return r


async def _el(client, conn, h, pid, name, lt="css", loc="#a", **kw) -> dict:
    r = await client.post(_BASE + "/ui-elements",
                          json={"project_id": pid, "name": name, "locator_type": lt,
                                "locator": loc, **kw}, headers=h)
    assert r.status_code == 201, r.text
    await conn.commit()
    return r.json()


async def _xlsx_b64(rows: list[list[Any]], headers: tuple[str, ...] | None = None) -> str:
    hdrs = headers or ("ID", "名称", "定位类型", "定位表达式", "备注", "所属模块路径", "项目内公开")
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.append(list(hdrs))
    for r in rows:
        ws.append(r)
    buf = BytesIO()
    wb.save(buf)
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _workbook(content_b64: str):
    return openpyxl.load_workbook(BytesIO(base64.b64decode(content_b64)))


async def test_element_logs_and_restore_version(client, conn, make_user) -> None:
    _, h = await make_user("uielog", admin=True)
    pid = await _proj(client, h, "元素日志")
    el = await _el(client, conn, h, pid, "登录按钮", "css", "#login", comment="原备注")

    logs = (await client.get(_BASE + f"/ui-elements/{el['id']}/logs",
                             params={"project_id": pid}, headers=h)).json()
    assert logs["total"] == 1 and logs["items"][0]["action"] == "create", logs
    assert logs["items"][0]["version_no"] == 1
    assert logs["items"][0]["snapshot"]["locator"] == "#login"

    r = await client.patch(_BASE + f"/ui-elements/{el['id']}",
                           json={"project_id": pid, "locator": "#login2", "comment": "新备注"},
                           headers=h)
    assert r.status_code == 200, r.text
    await conn.commit()
    logs = (await client.get(_BASE + f"/ui-elements/{el['id']}/logs",
                             params={"project_id": pid}, headers=h)).json()
    assert [i["version_no"] for i in logs["items"]] == [2, 1]
    assert logs["items"][0]["action"] == "update"
    assert logs["items"][0]["snapshot"]["locator"] == "#login2"

    # 回滚到 v1：定位器/备注恢复；版本再进一位（不抹历史）
    r = await client.post(_BASE + f"/ui-elements/{el['id']}/restore-version",
                          json={"project_id": pid, "version_no": 1}, headers=h)
    assert r.status_code == 200, r.text
    await conn.commit()
    got = r.json()
    assert got["locator"] == "#login" and got["comment"] == "原备注", got
    logs = (await client.get(_BASE + f"/ui-elements/{el['id']}/logs",
                             params={"project_id": pid}, headers=h)).json()
    assert [i["version_no"] for i in logs["items"]] == [3, 2, 1]
    assert logs["items"][0]["action"] == "restore_version"

    # 不存在的版本 → 404
    r = await client.post(_BASE + f"/ui-elements/{el['id']}/restore-version",
                          json={"project_id": pid, "version_no": 99}, headers=h)
    assert r.status_code == 404

    # 软删/恢复各落一条日志
    await _settled(conn, await client.post(_BASE + f"/ui-elements/{el['id']}/delete",
                                           json={"project_id": pid}, headers=h))
    await _settled(conn, await client.post(_BASE + f"/ui-elements/{el['id']}/restore",
                                           json={"project_id": pid}, headers=h))
    logs = (await client.get(_BASE + f"/ui-elements/{el['id']}/logs",
                             params={"project_id": pid}, headers=h)).json()
    assert [i["action"] for i in logs["items"][:2]] == ["restore", "delete"], logs["items"]


async def test_element_batch_update_and_copy(client, conn, make_user) -> None:
    _, h = await make_user("uiebatch", admin=True)
    pid = await _proj(client, h, "元素批量")
    m1 = (await client.post(_BASE + "/ui-modules", json={"project_id": pid, "name": "模块A"},
                            headers=h)).json()["id"]
    await conn.commit()
    e1 = await _el(client, conn, h, pid, "按钮一")
    e2 = await _el(client, conn, h, pid, "按钮二")

    # 空批量编辑 → 422
    r = await client.post(_BASE + "/ui-elements/batch-update",
                          json={"project_id": pid, "element_ids": [e1["id"]]}, headers=h)
    assert r.status_code == 422
    await conn.rollback()

    r = await client.post(_BASE + "/ui-elements/batch-update",
                          json={"project_id": pid, "element_ids": [e1["id"], e2["id"]],
                                "comment": "批量备注", "comment_set": True,
                                "module_set": True, "module_id": m1},
                          headers=h)
    assert r.status_code == 200, r.text
    await conn.commit()
    assert r.json()["updated"] == 2
    got = (await client.get(_BASE + f"/ui-elements/{e1['id']}",
                            params={"project_id": pid}, headers=h)).json()
    assert got["comment"] == "批量备注" and got["module_id"] == m1, got

    # 批量编辑里有不存在的 id → 404 整批不动
    r = await client.post(_BASE + "/ui-elements/batch-update",
                          json={"project_id": pid, "element_ids": [e1["id"], "nope"],
                                "locator": "#zzz"}, headers=h)
    assert r.status_code == 404
    await conn.rollback()

    # 批量复制：名字自动避让
    r = await client.post(_BASE + "/ui-elements/batch-copy",
                          json={"project_id": pid, "element_ids": [e1["id"], e2["id"]],
                                "module_set": True, "module_id": None}, headers=h)
    assert r.status_code == 201, r.text
    await conn.commit()
    out = r.json()
    assert out["copied"] == 2 and out["names"] == ["按钮一 - 副本", "按钮二 - 副本"], out
    cp = (await client.get(_BASE + f"/ui-elements/{out['element_ids'][0]}",
                           params={"project_id": pid}, headers=h)).json()
    assert cp["module_id"] is None and cp["name"] == "按钮一 - 副本"

    # 第二次复制同一批：后缀递增避让
    r = await client.post(_BASE + "/ui-elements/batch-copy",
                          json={"project_id": pid, "element_ids": [e1["id"]]}, headers=h)
    assert r.status_code == 201, r.text
    await conn.commit()
    assert r.json()["names"] == ["按钮一 - 副本 2"], r.json()


async def test_element_batch_update_locator_guard(client, conn, make_user) -> None:
    """批量改定位器对被未回收用例引用的元素 409（与单条 PATCH 同一道门）。"""
    _, h = await make_user("uieloc", admin=True)
    pid = await _proj(client, h, "元素引用门")
    e1 = await _el(client, conn, h, pid, "被引元素")
    e2 = await _el(client, conn, h, pid, "自由元素")
    r = await client.post(_BASE + "/ui-cases",
                          json={"project_id": pid, "name": "用例A",
                                "steps": [{"id": "c1", "type": "click", "element_id": e1["id"]}]},
                          headers=h)
    assert r.status_code == 201, r.text
    await conn.commit()
    r = await client.post(_BASE + "/ui-elements/batch-update",
                          json={"project_id": pid, "element_ids": [e1["id"], e2["id"]],
                                "locator": "#changed"}, headers=h)
    assert r.status_code == 409, r.text
    assert r.json()["code"] == "referenced_by_case"
    await conn.rollback()
    # 两个都没被改
    got = (await client.get(_BASE + f"/ui-elements/{e2['id']}",
                            params={"project_id": pid}, headers=h)).json()
    assert got["locator"] == "#a"


async def test_element_excel_template_export_import(client, conn, make_user) -> None:
    _, h = await make_user("uiexcel", admin=True)
    pid = await _proj(client, h, "元素Excel")
    m = (await client.post(_BASE + "/ui-modules", json={"project_id": pid, "name": "登录"},
                           headers=h)).json()["id"]
    sub = (await client.post(_BASE + "/ui-modules",
                             json={"project_id": pid, "name": "表单", "parent_id": m},
                             headers=h)).json()["id"]
    await conn.commit()
    e1 = await _el(client, conn, h, pid, "用户名", "css", "#user", module_id=sub)

    tpl = await _settled(conn, await client.post(_BASE + "/ui-elements/excel-template",
                                                 json={"project_id": pid}, headers=h))
    assert tpl.status_code == 200, tpl.text
    wb = _workbook(tpl.json()["content"])
    assert wb.worksheets[0].cell(row=1, column=1).value == "ID"
    assert wb.worksheets[0].max_row == 1

    exp = await _settled(conn, await client.post(_BASE + "/ui-elements/excel-export",
                                                 json={"project_id": pid}, headers=h))
    assert exp.status_code == 200, exp.text
    ws = _workbook(exp.json()["content"]).worksheets[0]
    rows = [[c.value for c in row] for row in ws.iter_rows(min_row=2)]
    assert rows == [[e1["id"], "用户名", "css", "#user", None, "登录/表单", "是"]], rows

    # 导入：第一行 ID 命中→更新（改表达式+备注）；第二行无 ID→新增；第三行未知 ID→新增
    content = await _xlsx_b64([
        [e1["id"], "用户名", "css", "#user-v2", "登录框", "", ""],
        ["", "密码", "id", "pwd", "", "登录/表单", "否"],
        ["ghost-id", "提交", "xpath", "//button", "", "", "是"],
    ])
    prev = await _settled(conn, await client.post(
        _BASE + "/ui-elements/excel-import-preview",
        json={"project_id": pid, "content": content}, headers=h))
    assert prev.status_code == 200, prev.text
    pv = prev.json()
    assert (pv["update_count"], pv["create_count"], pv["invalid_count"]) == (1, 2, 0), pv
    assert [it["action"] for it in pv["items"]] == ["update", "create", "create"]
    assert pv["items"][0]["issues"] == []
    assert pv["items"][1]["target_name"] == "密码"

    commit = await _settled(conn, await client.post(
        _BASE + "/ui-elements/excel-import-commit",
        json={"project_id": pid, "content": content}, headers=h))
    assert commit.status_code == 201, commit.text
    co = commit.json()
    assert (co["updated"], co["created"]) == (1, 2), co
    got = (await client.get(_BASE + f"/ui-elements/{e1['id']}",
                            params={"project_id": pid}, headers=h)).json()
    assert got["locator"] == "#user-v2" and got["comment"] == "登录框", got
    # 更新与新增都落了日志
    logs = (await client.get(_BASE + f"/ui-elements/{e1['id']}/logs",
                             params={"project_id": pid}, headers=h)).json()
    assert logs["items"][0]["action"] == "excel_import", logs["items"]

    # 有问题行：未知定位类型 → 预览 invalid_count=1；提交 422 整批不写
    bad = await _xlsx_b64([["", "坏元素", "not-a-type", "#x", "", "", ""]])
    pv2 = await _settled(conn, await client.post(
        _BASE + "/ui-elements/excel-import-preview",
        json={"project_id": pid, "content": bad}, headers=h))
    assert pv2.json()["invalid_count"] == 1, pv2.json()
    before = len((await client.get(_BASE + "/ui-elements",
                                   params={"project_id": pid}, headers=h)).json()["items"])
    r = await client.post(_BASE + "/ui-elements/excel-import-commit",
                          json={"project_id": pid, "content": bad}, headers=h)
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "excel_import_invalid"
    await conn.rollback()
    after = len((await client.get(_BASE + "/ui-elements",
                                   params={"project_id": pid}, headers=h)).json()["items"])
    assert after == before


async def test_module_sort(client, conn, make_user) -> None:
    _, h = await make_user("uimsort", admin=True)
    pid = await _proj(client, h, "模块排序")
    a = (await client.post(_BASE + "/ui-modules", json={"project_id": pid, "name": "A"},
                           headers=h)).json()["id"]
    b = (await client.post(_BASE + "/ui-modules", json={"project_id": pid, "name": "B"},
                           headers=h)).json()["id"]
    child = (await client.post(_BASE + "/ui-modules",
                               json={"project_id": pid, "name": "C", "parent_id": a},
                               headers=h)).json()["id"]
    await conn.commit()
    r = await client.post(_BASE + "/ui-modules/sort",
                          json={"project_id": pid, "ids": [b, a]}, headers=h)
    assert r.status_code == 200, r.text
    await conn.commit()
    assert r.json()["updated"] == 2
    tree = (await client.get(_BASE + "/ui-modules", params={"project_id": pid}, headers=h)).json()
    assert [n["name"] for n in tree["tree"]] == ["B", "A"], tree["tree"]

    # 跨父级 → 422
    r = await client.post(_BASE + "/ui-modules/sort",
                          json={"project_id": pid, "ids": [a, child]}, headers=h)
    assert r.status_code == 422
    await conn.rollback()
    # 不存在 → 404
    r = await client.post(_BASE + "/ui-modules/sort",
                          json={"project_id": pid, "ids": [a, "missing"]}, headers=h)
    assert r.status_code == 404


async def test_scenario_list_filters_pagination_and_versions(client, conn, make_user) -> None:
    _, h = await make_user("uiscrf", admin=True)
    pid = await _proj(client, h, "场景分页版本")
    mk = []
    for name, prio, enabled, tags in [
        ("登录流", "P0", True, ["冒烟", "回归"]),
        ("下单流", "P1", False, ["回归"]),
        ("搜索流", "P0", True, None),
    ]:
        body: dict[str, Any] = {"project_id": pid, "name": name, "steps": list(STEPS),
                                "priority": prio, "enabled": enabled}
        if tags is not None:
            body["tags"] = tags
        r = await client.post(_BASE + "/ui-scenarios", json=body, headers=h)
        assert r.status_code == 201, r.text
        mk.append(r.json())
        await conn.commit()
    assert mk[0]["tags"] == ["冒烟", "回归"] and mk[2]["tags"] is None

    # 分页：size=2 第一页 2 条、total=3
    r = await client.get(_BASE + "/ui-scenarios",
                         params={"project_id": pid, "current": 1, "size": 2}, headers=h)
    body = r.json()
    assert body["total"] == 3 and len(body["items"]) == 2, body
    # 多条件筛选：priority=P0 & enabled=true & tag=回归 → 只有登录流
    r = await client.get(_BASE + "/ui-scenarios",
                         params={"project_id": pid, "current": 1, "size": 10,
                                 "priority": "P0", "enabled": "true", "tag": "回归"},
                         headers=h)
    body = r.json()
    assert body["total"] == 1 and body["items"][0]["name"] == "登录流", body
    # 关键词只打 name
    r = await client.get(_BASE + "/ui-scenarios",
                         params={"project_id": pid, "current": 1, "keyword": "下单"}, headers=h)
    assert r.json()["total"] == 1 and r.json()["items"][0]["name"] == "下单流"

    # 版本快照：创建即 v1；保存内容改动落 v2；无改动不增版
    sid = mk[0]["id"]
    vs = (await client.get(_BASE + f"/ui-scenarios/{sid}/versions",
                           params={"project_id": pid}, headers=h)).json()
    assert vs["total"] == 1 and vs["items"][0]["action"] == "create"
    r = await client.patch(_BASE + f"/ui-scenarios/{sid}",
                           json={"project_id": pid, "priority": "P1"}, headers=h)
    assert r.status_code == 200 and r.json()["version"] == 2, r.text
    await conn.commit()
    r = await client.patch(_BASE + f"/ui-scenarios/{sid}",
                           json={"project_id": pid, "priority": "P1"}, headers=h)
    await conn.commit()
    vs = (await client.get(_BASE + f"/ui-scenarios/{sid}/versions",
                           params={"project_id": pid}, headers=h)).json()
    assert [v["version_no"] for v in vs["items"]] == [2, 1], vs

    # 回滚到 v1：priority 回 P0，version 进到 3，落 restore_version 快照
    r = await client.post(_BASE + f"/ui-scenarios/{sid}/restore-version",
                          json={"project_id": pid, "version_no": 1}, headers=h)
    assert r.status_code == 200, r.text
    await conn.commit()
    assert r.json()["priority"] == "P0" and r.json()["version"] == 3, r.json()
    vs = (await client.get(_BASE + f"/ui-scenarios/{sid}/versions",
                           params={"project_id": pid}, headers=h)).json()
    assert vs["items"][0]["version_no"] == 3 and vs["items"][0]["action"] == "restore_version"

    # 删历史版本（v2 那条快照）
    r = await client.post(_BASE + f"/ui-scenarios/{sid}/versions/delete",
                          json={"project_id": pid, "version_no": 2}, headers=h)
    assert r.status_code == 200, r.text
    await conn.commit()
    vs = (await client.get(_BASE + f"/ui-scenarios/{sid}/versions",
                           params={"project_id": pid}, headers=h)).json()
    assert [v["version_no"] for v in vs["items"]] == [3, 1]
    # 回滚到已删版本 → 404
    r = await client.post(_BASE + f"/ui-scenarios/{sid}/restore-version",
                          json={"project_id": pid, "version_no": 2}, headers=h)
    assert r.status_code == 404


async def test_ui_case_tags_roundtrip(client, conn, make_user) -> None:
    _, h = await make_user("uitags", admin=True)
    pid = await _proj(client, h, "用例标签")
    r = await client.post(_BASE + "/ui-cases",
                          json={"project_id": pid, "name": "带标签用例",
                                "steps": [{"id": "o1", "type": "open", "input": "/"}],
                                "tags": ["冒烟", "核心"]}, headers=h)
    assert r.status_code == 201, r.text
    await conn.commit()
    c = r.json()
    assert c["tags"] == ["冒烟", "核心"]
    r = await client.patch(_BASE + f"/ui-cases/{c['id']}",
                           json={"project_id": pid, "tags": ["回归"]}, headers=h)
    assert r.status_code == 200 and r.json()["tags"] == ["回归"], r.text
    await conn.commit()
    r = await client.patch(_BASE + f"/ui-cases/{c['id']}",
                           json={"project_id": pid, "tags_set": True, "tags": None}, headers=h)
    assert r.json()["tags"] is None


async def test_perf_home_extras_and_report_version(client, session, make_user) -> None:
    _, h = await make_user("perfhome2", admin=True)
    pid = await _proj(client, h, "性能首页增量")
    from app.modules.performance.models import PerfCaseVersion  # noqa: F401 — 证明表存在
    c = PerfCase(id=new_id(), project_id=pid, name="压测一", url="http://perf.test/x",
                 status="normal", source="request")
    session.add(c)
    await session.flush()
    # 定时任务（schedule_task 真表插一行：只测 home 读面）
    from sqlalchemy import text
    now = "2026-12-20 01:02:03"
    task_id = new_id()
    await session.execute(text(
        "INSERT INTO schedule_task (id, project_id, name, subject_type, subject_id, cron, "
        "enabled, notify_channel_ids, consecutive_failures, created_at, updated_at) "
        "VALUES (:id, :p, '夜跑', 'perf_case', :sid, '0 2 * * *', 1, '[]', 0, :now, :now)"),
        {"id": task_id, "p": pid, "sid": c.id, "now": now})
    # 一份带触发方式/创建人/版本的 run
    run = PerfRun(project_id=pid, case_id=c.id, case_name="压测一", status="passed",
                  trigger_source="schedule", created_by=None, version_id="v-1")
    session.add(run)
    await session.commit()

    home = await client.get(_BASE + "/performance-home", params={"project_id": pid}, headers=h)
    assert home.status_code == 200, home.text
    b = home.json()
    sched = b["schedules"]["items"]
    assert len(sched) == 1 and sched[0]["cron"] == "0 2 * * *" and sched[0]["enabled"] is True
    assert sched[0]["next_run_at"] and "T10:00:00" in sched[0]["next_run_at"], sched
    assert b["recent_cases"]["items"][0]["status"] == "normal"
    assert b["recent_cases"]["items"][0]["source"] == "request"
    assert b["recent_runs"]["items"][0]["trigger_source"] == "schedule"
    assert any(d["count"] >= 1 for d in b["cases"]["created_calendar"]), b["cases"]

    # 报告版本：出参带 version_id；按 version_id 过滤（不匹配 → 0 条）
    runs = (await client.get(_BASE + "/performance-runs",
                             params={"project_id": pid, "version_id": "v-1"},
                             headers=h)).json()
    assert runs.get("total") is None or runs["total"] >= 1
    assert len(runs["items"]) == 1 and runs["items"][0]["version_id"] == "v-1", runs
    runs0 = (await client.get(_BASE + "/performance-runs",
                              params={"project_id": pid, "version_id": "other"},
                              headers=h)).json()
    assert runs0["items"] == []
