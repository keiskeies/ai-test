"""0141 收尾：UI 场景加入测试计划/引用检查/批量删除防护/附件 + 性能报告支持面。

钉的契约：
① 词表扩展后 ui_scenario 真能挂进计划（batch-create 201、列表快照名/环境、plan-case-refs 可查）；
② 计划轴保护：被未归档计划引用时场景回收/彻底删除/批量回收全部 409 referenced_by_plan，
   解绑后放行；plan_execute 如实跳过 ui_scenario（不谎报投递）；
③ 统计聚合：run_record(subject_type='ui_scenario') 的结论进 /plans/{id}/status 与
   /plan-status-batch 的 counts.ui_scenario / passed；
④ 附件：file_link 复用 ui_scenario 目标（上传 blob → 关联 → 列表/下载 → 移除；
   文件反向引用能查回 ui_scenario；彻底删除场景同事务清链接）；权限沿用 file_attachment_*。
"""
from __future__ import annotations

from app.core.config import get_settings
from app.modules.execution.models import RunRecord
from app.modules.ui_test.models import STATUS_RECYCLED, UiScenario

_BASE = "/api/v1"
STEPS = [{"id": "open1", "type": "open", "input": "/ui/login"}]


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _scenario(client, h, pid: str, name: str, **kw) -> dict:
    r = await client.post(_BASE + "/ui-scenarios",
                          json={"project_id": pid, "name": name, "steps": STEPS, **kw}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _plan(client, h, pid: str, name: str) -> dict:
    r = await client.post(_BASE + "/plans", json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _batch_link(client, h, pid: str, plan_id: str, subject_ids: list[str], **kw):
    return await client.post(_BASE + f"/plans/{plan_id}/case-links/batch-create",
                             json={"project_id": pid, "plan_id": plan_id,
                                   "subject_type": "ui_scenario",
                                   "subject_ids": subject_ids, **kw}, headers=h)


async def _links(client, h, pid: str, plan_id: str, **params) -> dict:
    r = await client.get(_BASE + f"/plans/{plan_id}/case-links",
                         params=[("project_id", pid)] + [(k, str(v)) for k, v in params.items()],
                         headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _unlink(client, h, pid: str, plan_id: str, link_id: str):
    return await client.request("DELETE", _BASE + f"/plans/{plan_id}/case-links/{link_id}",
                                json={"project_id": pid}, headers=h)


async def test_ui_scenario_plan_link_refs_stats_and_delete_guard(client, session, make_user) -> None:
    _, h = await make_user("u141a", admin=True)
    pid = await _proj(client, h, "0141计划")
    scen = await _scenario(client, h, pid, "登录冒烟场景")
    sid = scen["id"]
    plan = await _plan(client, h, pid, "收尾回归计划")
    plan_id = plan["id"]

    r = await _batch_link(client, h, pid, plan_id, [sid])
    assert r.status_code == 201, r.text
    assert r.json()["created"] == 1 and r.json()["skipped"] == []

    lst = await _links(client, h, pid, plan_id, subject_type="ui_scenario")
    assert lst["total"] == 1, lst
    row = lst["items"][0]
    assert row["subject_type"] == "ui_scenario" and row["subject_name"] == "登录冒烟场景"
    link_id = row["id"]

    refs = await client.post(_BASE + "/plan-case-refs",
                             json={"project_id": pid, "subject_type": "ui_scenario",
                                   "subject_ids": [sid]}, headers=h)
    assert refs.status_code == 200, refs.text
    groups = refs.json()["groups"]
    assert groups and groups[0]["count"] == 1
    assert groups[0]["plans"][0]["plan_name"] == "收尾回归计划"

    # 计划执行：四路投递契约不变，ui_scenario 如实跳过并说明去场景页单独执行
    ex = await client.post(_BASE + f"/plans/{plan_id}/execute",
                           json={"project_id": pid, "plan_id": plan_id}, headers=h)
    assert ex.status_code == 200, ex.text
    body = ex.json()
    assert body["submitted"] == 0 and body["skipped"] == 1, body
    assert "UI 场景" in (body["items"][0]["reason"] or ""), body

    # 被未归档计划引用 → 回收 409 点名计划
    d = await client.post(_BASE + f"/ui-scenarios/{sid}/delete", json={"project_id": pid}, headers=h)
    assert d.status_code == 409, d.text
    db = d.json()
    assert db["code"] == "referenced_by_plan"
    assert db["details"]["count"] == 1
    assert db["details"]["plans"] == [{"plan_id": plan_id, "plan_name": "收尾回归计划"}]

    # 统计聚合：ui_scenario 的 run_record 结论进单计划状态与批量摘要
    session.add(RunRecord(project_id=pid, subject_type="ui_scenario", subject_id=sid,
                          subject_name=scen["name"], trigger="manual", status="passed"))
    await session.commit()
    st = await client.get(_BASE + f"/plans/{plan_id}/status",
                          params={"project_id": pid}, headers=h)
    assert st.status_code == 200, st.text
    sb = st.json()
    assert sb["total"] == 1 and sb["passed"] == 1 and sb["status"] == "completed", sb
    assert sb["links"][0]["subject_type"] == "ui_scenario" and sb["links"][0]["result"] == "passed", sb
    bt = await client.post(_BASE + "/plan-status-batch",
                           json={"project_id": pid, "plan_ids": [plan_id]}, headers=h)
    assert bt.status_code == 200, bt.text
    item = bt.json()["items"][0]
    assert item["counts"]["ui_scenario"] == 1 and item["passed"] == 1, item

    # 解绑后同一回收放行
    ul = await _unlink(client, h, pid, plan_id, link_id)
    assert ul.status_code == 200, ul.text
    d2 = await client.post(_BASE + f"/ui-scenarios/{sid}/delete", json={"project_id": pid}, headers=h)
    assert d2.status_code == 200, d2.text


async def test_ui_scenario_batch_delete_and_purge_blocked_by_plan(client, session, make_user) -> None:
    _, h = await make_user("u141b", admin=True)
    pid = await _proj(client, h, "0141批量回收")
    s1 = await _scenario(client, h, pid, "场景甲")
    s2 = await _scenario(client, h, pid, "场景乙")
    s3 = await _scenario(client, h, pid, "场景丙")
    plan = await _plan(client, h, pid, "挂载计划")
    plan_id = plan["id"]

    r = await _batch_link(client, h, pid, plan_id, [s1["id"], s3["id"]])
    assert r.status_code == 201 and r.json()["created"] == 2, r.text
    links = (await _links(client, h, pid, plan_id, subject_type="ui_scenario"))["items"]
    link_by_subject = {x["subject_id"]: x["id"] for x in links}

    # 批量回收：一条被计划挂着 → 409 整批不动（s2 也不能被回收）
    bd = await client.post(_BASE + "/ui-scenarios/batch-delete",
                           json={"project_id": pid, "scenario_ids": [s1["id"], s2["id"]]},
                           headers=h)
    assert bd.status_code == 409, bd.text
    bb = bd.json()
    assert bb["code"] == "referenced_by_plan"
    assert [x["scenario_id"] for x in bb["details"]["blocked"]] == [s1["id"]]
    left = await client.get(_BASE + "/ui-scenarios",
                            params={"project_id": pid, "include_recycled": "true"}, headers=h)
    assert left.status_code == 200, left.text
    assert {x["id"] for x in left.json()["items"]} >= {s1["id"], s2["id"]}
    assert all(x["status"] == "normal" for x in left.json()["items"])

    # 彻底删除：回收态场景被未归档计划挂着 → 409 referenced_by_plan
    row = await session.get(UiScenario, s3["id"])
    assert row is not None
    row.status = STATUS_RECYCLED
    await session.commit()
    pg = await client.post(_BASE + f"/ui-scenarios/{s3['id']}/purge",
                           json={"project_id": pid, "confirm_name": s3["name"]}, headers=h)
    assert pg.status_code == 409 and pg.json()["code"] == "referenced_by_plan", pg.text

    # 解绑后：批量回收放行；彻底删除放行且回收站清空对应行
    assert (await _unlink(client, h, pid, plan_id, link_by_subject[s1["id"]])).status_code == 200
    bd2 = await client.post(_BASE + "/ui-scenarios/batch-delete",
                            json={"project_id": pid, "scenario_ids": [s1["id"], s2["id"]]},
                            headers=h)
    assert bd2.status_code == 200, bd2.text
    left2 = await client.get(_BASE + "/ui-scenarios",
                             params={"project_id": pid, "include_recycled": "true"}, headers=h)
    recycled_ids = {x["id"] for x in left2.json()["recycled"]}
    assert {s1["id"], s2["id"]} <= recycled_ids

    assert (await _unlink(client, h, pid, plan_id, link_by_subject[s3["id"]])).status_code == 200
    pg2 = await client.post(_BASE + f"/ui-scenarios/{s3['id']}/purge",
                            json={"project_id": pid, "confirm_name": s3["name"]}, headers=h)
    assert pg2.status_code == 200, pg2.text

    # 重复 id 422（与 ui_case batch-delete 同纪律）
    dup = await client.post(_BASE + "/ui-scenarios/batch-delete",
                            json={"project_id": pid, "scenario_ids": [s1["id"], s1["id"]]}, headers=h)
    assert dup.status_code == 422, dup.text


async def test_ui_scenario_attachments_link_list_download_remove_and_purge_cleanup(
    client, session, make_user, monkeypatch, tmp_path
) -> None:
    monkeypatch.setattr(get_settings(), "files_dir", str(tmp_path / "files"))
    boss, hb = await make_user("u141c", admin=True)
    pid = await _proj(client, hb, "0141附件")
    scen = await _scenario(client, hb, pid, "带附件的场景")
    sid = scen["id"]

    up = await client.post(_BASE + "/files/upload", data={"project_id": pid, "name": "脚本.txt"},
                           files={"file": ("脚本.txt", b"hello ui scenario", "text/plain")}, headers=hb)
    assert up.status_code == 200, up.text
    entry = up.json()
    blob_id = entry["blob"]["id"]

    link = await client.post(_BASE + "/attachments", json={
        "project_id": pid, "target_type": "ui_scenario", "target_id": sid,
        "blob_ids": [blob_id], "role": "attachment"}, headers=hb)
    assert link.status_code == 201, link.text
    assert link.json()["created"] == 1

    lst = await client.get(_BASE + "/attachments", params={
        "project_id": pid, "target_type": "ui_scenario", "target_id": sid}, headers=hb)
    assert lst.status_code == 200, lst.text
    items = lst.json()["items"]
    assert len(items) == 1 and items[0]["target_type"] == "ui_scenario"
    assert items[0]["blob"]["id"] == blob_id
    assert items[0]["created_by"] == boss.id
    link_id = items[0]["id"]

    content = await client.get(_BASE + f"/files/{blob_id}/content",
                               params={"project_id": pid}, headers=hb)
    assert content.status_code == 200 and content.content == b"hello ui scenario"

    rel = await client.get(_BASE + f"/files/{entry['id']}/relevance",
                           params={"project_id": pid}, headers=hb)
    assert rel.status_code == 200, rel.text
    assert any(x["target_type"] == "ui_scenario" and x["case_name"] == "带附件的场景"
               for x in rel.json()["items"]), rel.json()

    # 只读成员能读附件列表，但上传/关联/移除被权限门拒绝
    ro, hr = await make_user("u141cr")
    mem = await client.put(_BASE + f"/projects/{pid}/members/{ro.id}",
                           json={"role_code": "READONLY"}, headers=hb)
    assert mem.status_code == 200, mem.text
    ro_list = await client.get(_BASE + "/attachments", params={
        "project_id": pid, "target_type": "ui_scenario", "target_id": sid}, headers=hr)
    assert ro_list.status_code == 200, ro_list.text
    ro_link = await client.post(_BASE + "/attachments", json={
        "project_id": pid, "target_type": "ui_scenario", "target_id": sid,
        "blob_ids": [blob_id], "role": "attachment"}, headers=hr)
    assert ro_link.status_code == 403, ro_link.text
    ro_del = await client.post(_BASE + f"/attachments/{link_id}/delete",
                               json={"project_id": pid, "link_id": link_id}, headers=hr)
    assert ro_del.status_code == 403, ro_del.text

    # 移除链接（零引用 GC 不再断言盘上字节：file_entry 仍引用同一 blob）
    rm = await client.post(_BASE + f"/attachments/{link_id}/delete",
                           json={"project_id": pid, "link_id": link_id}, headers=hb)
    assert rm.status_code == 200, rm.text
    lst2 = await client.get(_BASE + "/attachments", params={
        "project_id": pid, "target_type": "ui_scenario", "target_id": sid}, headers=hb)
    assert lst2.json()["items"] == []

    # 重新关联后彻底删除场景：同事务清掉 file_link，目标消失后附件查询 404
    link2 = await client.post(_BASE + "/attachments", json={
        "project_id": pid, "target_type": "ui_scenario", "target_id": sid,
        "blob_ids": [blob_id], "role": "attachment"}, headers=hb)
    assert link2.status_code == 201, link2.text
    row = await session.get(UiScenario, sid)
    assert row is not None
    row.status = STATUS_RECYCLED
    await session.commit()
    pg = await client.post(_BASE + f"/ui-scenarios/{sid}/purge",
                           json={"project_id": pid, "confirm_name": scen["name"]}, headers=hb)
    assert pg.status_code == 200, pg.text
    from sqlalchemy import text
    cnt = (await session.execute(text(
        "SELECT COUNT(*) FROM file_link WHERE project_id = :p AND target_type = 'ui_scenario' "
        "AND target_id = :t"), {"p": pid, "t": sid})).scalar_one()
    assert int(cnt) == 0, "彻底删除场景后附件链接未清理（孤儿行）"
