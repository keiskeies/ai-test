"""T4 项目 / 成员 / 角色模板与数据权限（Review Focus 3+4）。"""
from __future__ import annotations


async def _mk_project(client, headers, name="交易中心"):
    r = await client.post("/api/v1/projects", json={"name": name, "description": "d"}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()


async def test_create_project_creator_is_admin(client, make_user) -> None:
    u, h = await make_user("boss")
    pid = (await _mk_project(client, h))["id"]
    r = await client.get(f"/api/v1/projects/{pid}", headers=h)
    assert r.status_code == 200
    assert r.json()["my_role"] == "PROJECT_ADMIN"
    # 列表只见自己参与的项目
    r2 = await client.get("/api/v1/projects", headers=h)
    assert r2.status_code == 200
    assert [x["id"] for x in r2.json()["items"]] == [pid]


async def test_member_add_and_list(client, make_user) -> None:
    _, h_boss = await make_user("boss2")
    worker, h_worker = await make_user("worker")
    pid = (await _mk_project(client, h_boss))["id"]

    r = await client.put(f"/api/v1/projects/{pid}/members/{worker.id}", json={"role_code": "MEMBER"}, headers=h_boss)
    assert r.status_code == 200, r.text
    r2 = await client.get(f"/api/v1/projects/{pid}/members", headers=h_boss)
    codes = {m["user_id"]: m["role_code"] for m in r2.json()["items"]}
    assert codes[worker.id] == "MEMBER"

    # 成员可见项目，但改成员需项目管理权限
    r3 = await client.get(f"/api/v1/projects/{pid}", headers=h_worker)
    assert r3.status_code == 200 and r3.json()["my_role"] == "MEMBER"


async def test_nonmember_forbidden_same_as_not_found(client, make_user) -> None:
    """Review Focus 4：非成员 403 与不存在项目 403 响应体逐字段相等（不泄露存在性）。"""
    _, h_boss = await make_user("boss3")
    _, h_outsider = await make_user("outsider")
    pid = (await _mk_project(client, h_boss))["id"]
    ghost = "00000000-0000-0000-0000-000000000000"

    r1 = await client.get(f"/api/v1/projects/{pid}", headers=h_outsider)
    r2 = await client.get(f"/api/v1/projects/{ghost}", headers=h_outsider)
    assert r1.status_code == 403 and r2.status_code == 403
    assert r1.json() == r2.json()
    assert r1.json()["code"] == "forbidden"

    # 系统管理员不是成员也可见（系统级）
    _, h_root = await make_user("root1", admin=True)
    r3 = await client.get(f"/api/v1/projects/{pid}", headers=h_root)
    assert r3.status_code == 200


async def test_member_cannot_remove_members(client, make_user) -> None:
    _, h_boss = await make_user("boss4")
    worker, h_worker = await make_user("worker4")
    other, _ = await make_user("other4")
    pid = (await _mk_project(client, h_boss))["id"]
    await client.put(f"/api/v1/projects/{pid}/members/{worker.id}", json={"role_code": "MEMBER"}, headers=h_boss)
    await client.put(f"/api/v1/projects/{pid}/members/{other.id}", json={"role_code": "READONLY"}, headers=h_boss)

    r = await client.delete(f"/api/v1/projects/{pid}/members/{other.id}", headers=h_worker)
    assert r.status_code == 403, r.text
    assert r.json()["code"] == "insufficient_permission"
    # 但可以移除自己（退出项目）
    r2 = await client.delete(f"/api/v1/projects/{pid}/members/{worker.id}", headers=h_worker)
    assert r2.status_code == 200, r2.text


async def test_roles_endpoint(client, make_user, session) -> None:
    from app.modules.iam.bootstrap import run_bootstrap

    await run_bootstrap(session)
    _, h = await make_user("root3", admin=True)
    r = await client.get("/api/v1/roles", headers=h)
    assert r.status_code == 200
    codes = {x["code"] for x in r.json()["items"]}
    assert {"SYSTEM_ADMIN", "PROJECT_ADMIN", "MEMBER", "READONLY"} <= codes


async def test_project_list_cursor_pagination(client, make_user) -> None:
    _, h = await make_user("boss5")
    for i in range(5):
        await _mk_project(client, h, f"p{i}")
    r = await client.get("/api/v1/projects?size=2", headers=h)
    body = r.json()
    assert len(body["items"]) == 2 and body["next_cursor"]
    r2 = await client.get(f"/api/v1/projects?size=2&cursor={body['next_cursor']}", headers=h)
    b2 = r2.json()
    assert len(b2["items"]) == 2
    assert {x["id"] for x in b2["items"]}.isdisjoint({x["id"] for x in body["items"]})
    r3 = await client.get("/api/v1/projects?cursor=%%%bad", headers=h)
    assert r3.status_code == 400 and r3.json()["code"] == "bad_cursor"


async def test_duplicate_project_name_rejected(client, make_user) -> None:
    _, h = await make_user("boss6")
    await _mk_project(client, h, "同名")
    r = await client.post("/api/v1/projects", json={"name": "同名"}, headers=h)
    assert r.status_code == 409


async def test_update_project_requires_admin(client, make_user) -> None:
    _, h_boss = await make_user("boss7")
    worker, h_worker = await make_user("worker7")
    pid = (await _mk_project(client, h_boss))["id"]
    await client.put(f"/api/v1/projects/{pid}/members/{worker.id}", json={"role_code": "READONLY"}, headers=h_boss)
    r = await client.patch(f"/api/v1/projects/{pid}", json={"name": "改名"}, headers=h_worker)
    assert r.status_code == 403 and r.json()["code"] == "insufficient_permission"
    r2 = await client.patch(f"/api/v1/projects/{pid}", json={"name": "改名"}, headers=h_boss)
    assert r2.status_code == 200 and r2.json()["name"] == "改名"
