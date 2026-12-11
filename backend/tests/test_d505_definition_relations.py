"""D505 接口依赖关系（对齐 MS「其他信息 → 依赖关系」的前置/后置接口）。

先纠正上一轮台账里的一处误记：MS 的这套边**不参与执行编排**（`ApiScenarioService` /
`ApiDefinitionService` 的执行路径都不读 relationship edge；读它的只有关系查询、
关系图与「复制接口时把关系一起搬」）。所以本仓也把它做成**纯关联/导航**语义，
不假装它会自动按序带跑——那是「填了看着生效、执行时没人读」的反向洞。

MS 的形状（`RelationshipEdgeKey` + `RelationshipEdgeService`）：
- 边 = (sourceId, targetId)，语义方向由查询那一侧决定：
  **PRE = 以我为源**（这些接口是我的前置）、**POST = 以我为目标**（这些接口把我当前置）。
- 计数 = PRE ∪ POST 的条数。

钉五条：
1. **PRE/POST 方向**：A 关联 B 为前置 ⇒ A 的 PRE 列表含 B、B 的 POST 列表含 A。
2. **同一对方向不能自造**：A→A 自环当场拒；重复边幂等（不报错、不多一条）。
3. **只在本项目内**：跨项目 id 一律拒（关系不泄露别项目的存在性）。
4. **删边按方向**：删（A,B）只删 A 的前置那条；B 视角的那条自然消失（同一条边）。
5. **删接口清边**：接口进回收时它的出入边要清掉，不留悬空引用。
"""
from __future__ import annotations

from app.modules.api_test.schemas import DefinitionRelationIn, RelationListOut


async def _setup(client, make_user, tag):
    boss, hb = await make_user("c505boss" + tag)
    r = await client.post("/api/v1/projects", json={"name": "p505" + tag}, headers=hb)
    pid = r.json()["id"]
    return boss, hb, pid


async def _mkdef(client, h, pid, name):
    r = await client.post("/api/v1/api-definitions", json={
        "project_id": pid, "name": name, "method": "GET", "path": "/" + name,
        "request": {"method": "GET", "url": "http://t/" + name}}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


def test_relation_models_declare_what_the_api_exposes():
    assert "source_id" in DefinitionRelationIn.model_fields
    assert "target_id" in DefinitionRelationIn.model_fields
    assert "items" in RelationListOut.model_fields


async def test_pre_and_post_are_two_views_of_the_same_edge(client, make_user):
    _, h, pid = await _setup(client, make_user, "A")
    a = await _mkdef(client, h, pid, "订单创建")
    b = await _mkdef(client, h, pid, "用户登录")
    r = await client.post("/api/v1/api-definitions/relations", json={
        "project_id": pid, "source_id": a["id"], "target_id": b["id"]}, headers=h)
    assert r.status_code == 200, r.text
    # A 的 PRE = B（B 是我的前置）
    r = await client.get(f"/api/v1/api-definitions/{a['id']}/relations",
                         params={"project_id": pid, "direction": "PRE"}, headers=h)
    assert [x["id"] for x in r.json()["items"]] == [b["id"]]
    # B 的 POST = A（A 把我当前置）
    r = await client.get(f"/api/v1/api-definitions/{b['id']}/relations",
                         params={"project_id": pid, "direction": "POST"}, headers=h)
    assert [x["id"] for x in r.json()["items"]] == [a["id"]]
    # 反过来没有
    r = await client.get(f"/api/v1/api-definitions/{a['id']}/relations",
                         params={"project_id": pid, "direction": "POST"}, headers=h)
    assert r.json()["items"] == []


async def test_count_unions_both_directions(client, make_user):
    _, h, pid = await _setup(client, make_user, "B")
    a = await _mkdef(client, h, pid, "甲")
    b = await _mkdef(client, h, pid, "乙")
    c = await _mkdef(client, h, pid, "丙")
    # a 的前置 b；c 的前置 a
    await client.post("/api/v1/api-definitions/relations", json={
        "project_id": pid, "source_id": a["id"], "target_id": b["id"]}, headers=h)
    await client.post("/api/v1/api-definitions/relations", json={
        "project_id": pid, "source_id": c["id"], "target_id": a["id"]}, headers=h)
    r = await client.get(f"/api/v1/api-definitions/{a['id']}/relations/count",
                         params={"project_id": pid}, headers=h)
    assert r.json()["count"] == 2


async def test_self_loop_rejected_and_duplicate_idempotent(client, make_user):
    _, h, pid = await _setup(client, make_user, "C")
    a = await _mkdef(client, h, pid, "甲")
    b = await _mkdef(client, h, pid, "乙")
    r = await client.post("/api/v1/api-definitions/relations", json={
        "project_id": pid, "source_id": a["id"], "target_id": a["id"]}, headers=h)
    assert r.status_code == 422, r.text
    for _ in range(2):
        r = await client.post("/api/v1/api-definitions/relations", json={
            "project_id": pid, "source_id": a["id"], "target_id": b["id"]}, headers=h)
        assert r.status_code == 200
    r = await client.get(f"/api/v1/api-definitions/{a['id']}/relations",
                         params={"project_id": pid, "direction": "PRE"}, headers=h)
    assert len(r.json()["items"]) == 1


async def test_cross_project_rejected(client, make_user):
    _, h, pid = await _setup(client, make_user, "D")
    _, h2, pid2 = await _setup(client, make_user, "D2")
    a = await _mkdef(client, h, pid, "甲")
    other = await _mkdef(client, h2, pid2, "别项目")
    r = await client.post("/api/v1/api-definitions/relations", json={
        "project_id": pid, "source_id": a["id"], "target_id": other["id"]}, headers=h)
    assert r.status_code in (404, 422), r.text


async def test_delete_edge_by_direction(client, make_user):
    _, h, pid = await _setup(client, make_user, "E")
    a = await _mkdef(client, h, pid, "甲")
    b = await _mkdef(client, h, pid, "乙")
    await client.post("/api/v1/api-definitions/relations", json={
        "project_id": pid, "source_id": a["id"], "target_id": b["id"]}, headers=h)
    r = await client.request("DELETE", f"/api/v1/api-definitions/{a['id']}/relations/{b['id']}",
                             json={"project_id": pid,
                                   "definition_id": a["id"], "target_id": b["id"]}, headers=h)
    assert r.status_code == 200
    r = await client.get(f"/api/v1/api-definitions/{a['id']}/relations",
                         params={"project_id": pid, "direction": "PRE"}, headers=h)
    assert r.json()["items"] == []


async def test_recycle_definition_clears_its_edges(client, make_user):
    _, h, pid = await _setup(client, make_user, "F")
    a = await _mkdef(client, h, pid, "甲")
    b = await _mkdef(client, h, pid, "乙")
    await client.post("/api/v1/api-definitions/relations", json={
        "project_id": pid, "source_id": a["id"], "target_id": b["id"]}, headers=h)
    r = await client.post(f"/api/v1/api-definitions/{b['id']}/delete",
                          json={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    r = await client.get(f"/api/v1/api-definitions/{a['id']}/relations",
                         params={"project_id": pid, "direction": "PRE"}, headers=h)
    assert r.json()["items"] == []