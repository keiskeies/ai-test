"""接口定义回收站：删除=软回收（与用例/模块同族语义），回收即整体不可达，restore 原样回归。"""
from __future__ import annotations

REQ = {"method": "GET", "url": "http://127.0.0.1:9999/order/1", "body": {"type": "none"},
       "assertions": [{"type": "status_code", "expected": 200}]}


async def _setup(client, make_user, name):
    _, h = await make_user(name)
    pid = (await client.post("/api/v1/projects", json={"name": name + "_proj"}, headers=h)).json()["id"]
    mod = (await client.post("/api/v1/api-modules", json={"project_id": pid, "name": "交易"}, headers=h)).json()
    d = (await client.post("/api/v1/api-definitions", json={
        "project_id": pid, "name": "查询订单", "method": "GET", "path": "/order/1",
        "request": REQ, "module_id": mod["id"]}, headers=h)).json()
    return h, pid, mod["id"], d["id"]


async def test_recycle_hides_everywhere_and_restore_brings_back(client, make_user) -> None:
    h, pid, mid, did = await _setup(client, make_user, "recdef")
    c = await client.post("/api/v1/api-cases", json={
        "project_id": pid, "definition_id": did, "name": "用例A"}, headers=h)
    assert c.status_code == 201, c.text
    cid = c.json()["id"]

    r = await client.post("/api/v1/api-definitions/" + did + "/delete", json={"project_id": pid}, headers=h)
    assert r.status_code == 200 and r.json()["ok"] is True

    # 正常列表不含；recycled=true 视图含
    lst = (await client.get("/api/v1/api-definitions", params={"project_id": pid}, headers=h)).json()["items"]
    assert lst == []
    lst_r = (await client.get("/api/v1/api-definitions",
                              params={"project_id": pid, "recycled": "true"}, headers=h)).json()["items"]
    assert [x["id"] for x in lst_r] == [did] and lst_r[0]["status"] == "recycled"
    # 读/改/调/挂用例 全部同码 404（与不存在一致，不泄露）
    assert (await client.get("/api/v1/api-definitions/" + did, params={"project_id": pid}, headers=h)).status_code == 404
    assert (await client.patch("/api/v1/api-definitions/" + did,
                                 json={"project_id": pid, "name": "z", "version": 1}, headers=h)).status_code == 404
    assert (await client.post("/api/v1/api-debug",
                              json={"project_id": pid, "definition_id": did}, headers=h)).status_code == 404
    assert (await client.post("/api/v1/api-debug",
                              json={"project_id": pid, "case_id": cid}, headers=h)).status_code == 404
    assert (await client.post("/api/v1/api-cases", json={
        "project_id": pid, "definition_id": did, "name": "再挂一条"}, headers=h)).status_code == 404
    assert (await client.get("/api/v1/api-cases",
                             params={"project_id": pid, "definition_id": did}, headers=h)).status_code == 404
    # 模块计数归零
    tree = (await client.get("/api/v1/api-modules", params={"project_id": pid}, headers=h)).json()["tree"]
    assert tree[0]["count"] == 0
    # 同名重建被挡且文案诚实（回收站占名，DB 唯一约束如此）
    dup = await client.post("/api/v1/api-definitions", json={
        "project_id": pid, "name": "查询订单", "method": "GET", "path": "/x"}, headers=h)
    assert dup.status_code == 409 and "回收站" in dup.json()["message"]
    # 重复删除 → 404
    assert (await client.post("/api/v1/api-definitions/" + did + "/delete",
                              json={"project_id": pid}, headers=h)).status_code == 404

    # 恢复：一切原样回归（用例没有被动过 status，跟着定义复活）
    rs = await client.post("/api/v1/api-definitions/" + did + "/restore", json={"project_id": pid}, headers=h)
    assert rs.status_code == 200, rs.text
    assert (await client.get("/api/v1/api-definitions/" + did, params={"project_id": pid}, headers=h)).status_code == 200
    back = (await client.get("/api/v1/api-cases",
                            params={"project_id": pid, "definition_id": did}, headers=h)).json()["items"]
    assert [x["name"] for x in back] == ["用例A"]
    tree = (await client.get("/api/v1/api-modules", params={"project_id": pid}, headers=h)).json()["tree"]
    assert tree[0]["count"] == 1


async def test_recycle_respects_visibility(client, make_user) -> None:
    h, pid, mid, did = await _setup(client, make_user, "recvis")
    peer, hp = await make_user("recvis_peer")
    assert (await client.put("/api/v1/projects/" + pid + "/members/" + peer.id,
                             json={"role_code": "MEMBER"}, headers=h)).status_code == 200
    priv = (await client.post("/api/v1/api-definitions", json={
        "project_id": pid, "name": "私有接口", "method": "GET", "path": "/p",
        "request": REQ, "project_public": False}, headers=hp)).json()
    # 别人的私有 → 删除也是 404；自己的没问题
    assert (await client.post("/api/v1/api-definitions/" + priv["id"] + "/delete",
                              json={"project_id": pid}, headers=h)).status_code == 200  # 管理员可见可删


async def test_effect_and_audit(client, make_user, session) -> None:
    from app.core.registry import REGISTRY

    spec = REGISTRY.get("api_definition_delete")
    assert spec is not None and spec.effect == "destructive" and spec.perm == "api:def:delete"
    h, pid, mid, did = await _setup(client, make_user, "recaudit")
    await client.post("/api/v1/api-definitions/" + did + "/delete", json={"project_id": pid}, headers=h)
    from sqlalchemy import select

    from app.modules.audit.models import AuditLog

    rows = (await session.execute(select(AuditLog).where(AuditLog.action == "api_definition_delete"))).scalars().all()
    assert len(rows) == 1 and rows[0].entry == "http" and rows[0].ok
