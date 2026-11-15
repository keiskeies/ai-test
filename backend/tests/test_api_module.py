"""T9 API 模块树：无限级、环检测、回收站（§4.4）。"""
from __future__ import annotations


async def _setup(client, make_user, tag):
    boss, hb = await make_user("mod9boss" + tag)
    r = await client.post("/api/v1/projects", json={"name": "p9" + tag}, headers=hb)
    return boss, hb, r.json()["id"]


async def _mk(client, h, pid, name, parent=None):
    body = {"project_id": pid, "name": name}
    if parent:
        body["parent_id"] = parent
    r = await client.post("/api/v1/api-modules", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def test_tree_structure_and_counts(client, make_user) -> None:
    _, h, pid = await _setup(client, make_user, "A")
    root = await _mk(client, h, pid, "交易")
    mid = await _mk(client, h, pid, "下单", root["id"])
    leaf = await _mk(client, h, pid, "批量", mid["id"])
    # 直属接口计数
    for name in ("创建订单", "取消订单"):
        rr = await client.post("/api/v1/api-definitions", json={
            "project_id": pid, "name": name, "method": "GET", "path": "/o",
            "module_id": mid["id"], "request": {"method": "GET", "url": "http://t/o"}}, headers=h)
        assert rr.status_code == 201, rr.text
    r = await client.get("/api/v1/api-modules", params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    tree = r.json()["tree"]
    assert len(tree) == 1
    n1 = tree[0]
    assert n1["name"] == "交易" and n1["count"] == 0
    n2 = n1["children"][0]
    assert n2["name"] == "下单" and n2["count"] == 2
    assert n2["children"][0]["id"] == leaf["id"]  # 第三层挂在下单下


async def test_cycle_and_duplicate(client, make_user) -> None:
    _, h, pid = await _setup(client, make_user, "B")
    a = await _mk(client, h, pid, "A")
    b = await _mk(client, h, pid, "B", a["id"])
    c = await _mk(client, h, pid, "C", b["id"])
    # A 挂到自己孙子 C 下 → 400
    r = await client.patch("/api/v1/api-modules/" + a["id"],
                           json={"project_id": pid, "parent_id": c["id"]}, headers=h)
    assert r.status_code == 400 and r.json()["code"] == "invalid_input"
    # 挂到自己下 → 400
    r2 = await client.patch("/api/v1/api-modules/" + a["id"],
                            json={"project_id": pid, "parent_id": a["id"]}, headers=h)
    assert r2.status_code == 400
    # 同父重名 → 409
    r3 = await client.post("/api/v1/api-modules", json={"project_id": pid, "name": "B",
                                "parent_id": a["id"]}, headers=h)
    assert r3.status_code == 409
    # 正常移动 B → 根：ok
    r4 = await client.patch("/api/v1/api-modules/" + b["id"],
                            json={"project_id": pid, "parent_id": None}, headers=h)
    assert r4.status_code == 200, r4.text
    r5 = await client.get("/api/v1/api-modules", params={"project_id": pid}, headers=h)
    assert {n["name"] for n in r5.json()["tree"]} == {"A", "B"}


async def test_recycle_restore(client, make_user) -> None:
    _, h, pid = await _setup(client, make_user, "C")
    top = await _mk(client, h, pid, "顶层")
    mid = await _mk(client, h, pid, "中层", top["id"])
    low = await _mk(client, h, pid, "下层", mid["id"])  # noqa: F841 -> used below
    r = await client.post("/api/v1/api-modules/" + mid["id"] + "/delete",
                          json={"project_id": pid, "module_id": mid["id"]}, headers=h)
    assert r.status_code == 200, r.text
    r2 = await client.get("/api/v1/api-modules", params={"project_id": pid}, headers=h)
    names = {n["name"] for n in r2.json()["tree"]}
    assert names == {"顶层"}  # 中层+下层都不在默认视图
    r3 = await client.get("/api/v1/api-modules",
                          params={"project_id": pid, "include_recycled": True}, headers=h)
    rec = r3.json()["recycled"]
    assert [x["name"] for x in rec] == ["中层"]  # 只回收集群根，子孙挂在 children 里
    assert rec[0]["children"][0]["id"] == low["id"]  # 下层随中层一起回收
    # 恢复中层 → 下层随之回归
    r4 = await client.post("/api/v1/api-modules/" + mid["id"] + "/restore",
                           json={"project_id": pid, "module_id": mid["id"]}, headers=h)
    assert r4.status_code == 200
    r5 = await client.get("/api/v1/api-modules", params={"project_id": pid}, headers=h)
    def walk(ns):
        out = set()
        for n in ns:
            out.add(n["name"])
            out |= walk(n["children"])
        return out
    assert walk(r5.json()["tree"]) == {"顶层", "中层", "下层"}
    # 删除是 destructive：MEMBER 成员无 *:delete → 403
    other, ho = await make_user("mod9mem")
    await client.put("/api/v1/projects/" + pid + "/members/" + other.id,
                     json={"role_code": "MEMBER"}, headers=h)
    r6 = await client.post("/api/v1/api-modules/" + top["id"] + "/delete",
                           json={"project_id": pid, "module_id": top["id"]}, headers=ho)
    assert r6.status_code == 403
    # 非成员连看都不可见
    _, hg = await make_user("mod9out")
    r7 = await client.get("/api/v1/api-modules", params={"project_id": pid}, headers=hg)
    assert r7.status_code == 403


async def test_module_delete_keeps_definitions(client, make_user) -> None:
    # 模块回收不删接口；接口 module_id 保留（恢复后可见）
    _, h, pid = await _setup(client, make_user, "D")
    m = await _mk(client, h, pid, "待回收")
    rd = await client.post("/api/v1/api-definitions", json={
        "project_id": pid, "name": "留存接口", "method": "GET", "path": "/k",
        "module_id": m["id"], "request": {"method": "GET", "url": "http://t/k"}}, headers=h)
    did = rd.json()["id"]
    await client.post("/api/v1/api-modules/" + m["id"] + "/delete",
                      json={"project_id": pid, "module_id": m["id"]}, headers=h)
    r = await client.get("/api/v1/api-definitions/" + did, params={"project_id": pid}, headers=h)
    assert r.status_code == 200 and r.json()["module_id"] == m["id"]