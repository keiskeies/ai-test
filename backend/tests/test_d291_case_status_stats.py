"""D291 判据刀：功能用例统计开放 `case_status` 轴（D289 真列的下游读者）。

钉的契约：
1. 三态固定列出（缺的记 0），与优先级轴同款「横轴不因数据缺口变形」。
2. 分组之和 = total；回收站视图跟随 `recycled` 开关（与列表同源）。
3. 词表外的值（历史脏数据）另起一组，不静默丢弃。
"""
from __future__ import annotations

_BASE = "/api/v1"


async def _case(client, h, pid: str, name: str, **kw) -> dict:
    r = await client.post(_BASE + "/functional-cases",
                          json={"project_id": pid, "name": name, **kw}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _stats(client, h, pid: str, **body):
    return await client.post(_BASE + "/functional-cases/stats",
                             json={"project_id": pid, **body}, headers=h)


async def test_case_status_axis_three_buckets_fixed(client, make_user) -> None:
    _, h = await make_user("d291a", admin=True)
    r = await client.post(_BASE + "/projects", json={"name": "D291状态统计"}, headers=h)
    assert r.status_code == 201, r.text
    pid = r.json()["id"]

    await _case(client, h, pid, "默认准备中")
    await _case(client, h, pid, "进行中", case_status="underway")
    await _case(client, h, pid, "已完成", case_status="completed")

    r = await _stats(client, h, pid, group_by="case_status")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["group_by"] == "case_status"
    assert body["total"] == 3
    groups = {g["key"]: g for g in body["groups"]}
    assert [g["key"] for g in body["groups"]] == ["prepare", "underway", "completed"]
    assert groups["prepare"]["label"] == "准备中"
    assert groups["prepare"]["count"] == 1
    assert groups["underway"]["count"] == 1
    assert groups["completed"]["count"] == 1
    assert sum(g["count"] for g in body["groups"]) == body["total"]


async def test_case_status_axis_missing_bucket_and_recycled_view(client, make_user) -> None:
    _, h = await make_user("d291b", admin=True)
    r = await client.post(_BASE + "/projects", json={"name": "D291空档"}, headers=h)
    assert r.status_code == 201, r.text
    pid = r.json()["id"]

    a = await _case(client, h, pid, "准备中", case_status="prepare")
    await _case(client, h, pid, "已完成", case_status="completed")

    body = (await _stats(client, h, pid, group_by="case_status")).json()
    groups = {g["key"]: g["count"] for g in body["groups"]}
    assert groups == {"prepare": 1, "underway": 0, "completed": 1}

    r = await client.post(_BASE + f"/functional-cases/{a['id']}/delete",
                          json={"project_id": pid, "case_id": a["id"]}, headers=h)
    assert r.status_code == 200, r.text
    trash = (await _stats(client, h, pid, group_by="case_status", recycled=True)).json()
    assert trash["total"] == 1
    assert {g["key"]: g["count"] for g in trash["groups"]}["prepare"] == 1
