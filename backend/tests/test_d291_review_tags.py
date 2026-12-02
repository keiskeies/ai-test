"""D291 判据刀：用例评审标签（对齐 MS 评审表单/列表的标签列）。

钉的契约：
1. 创建写标签 → 详情/列表回读（去空白、去重保序、空 = 无）。
2. 编辑 None = 不改、[] = 清空（与功能用例/计划同款哨兵）。
3. 顶层 `tag` 精确筛选走 FIND_IN_SET：bug1 不命中 bug10。
"""
from __future__ import annotations

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _create(client, h, pid: str, name: str, **kw):
    return await client.post(_BASE + "/case-reviews",
                             json={"project_id": pid, "name": name, **kw}, headers=h)


async def _list(client, h, pid: str, **params):
    return await client.get(_BASE + "/case-reviews", params={"project_id": pid, **params}, headers=h)


async def _patch(client, h, rid: str, **kw):
    return await client.patch(_BASE + f"/case-reviews/{rid}", json=kw, headers=h)


async def test_review_tags_roundtrip_clear_and_exact_filter(client, make_user) -> None:
    _, h = await make_user("d291tag", admin=True)
    pid = await _proj(client, h, "D291评审标签")

    a = await _create(client, h, pid, "带标签评审",
                      tags=[" bug1 ", "bug10", "bug1", "  ", "回归"])
    assert a.status_code == 201, a.text
    assert a.json()["tags"] == ["bug1", "bug10", "回归"]

    b = await _create(client, h, pid, "无标签评审")
    assert b.status_code == 201, b.text
    assert b.json()["tags"] == []

    listed = (await _list(client, h, pid)).json()
    by_id = {r["id"]: r for r in listed["items"]}
    assert by_id[a.json()["id"]]["tags"] == ["bug1", "bug10", "回归"]
    assert by_id[b.json()["id"]]["tags"] == []

    # 精确：bug1 不命中 bug10（LIKE 在这里会错）
    exact = (await _list(client, h, pid, tag="bug1")).json()
    assert [r["id"] for r in exact["items"]] == [a.json()["id"]]

    rid = a.json()["id"]
    r = await _patch(client, h, rid, project_id=pid, name="带标签评审")
    assert r.status_code == 200, r.text
    assert r.json()["tags"] == ["bug1", "bug10", "回归"]  # 不带 = 不改
    r = await _patch(client, h, rid, project_id=pid, tags=[])
    assert r.status_code == 200, r.text
    assert r.json()["tags"] == []  # 空数组 = 清空
    assert (await _list(client, h, pid, tag="bug1")).json()["items"] == []
