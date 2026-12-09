"""G1 / 计划 6.1：工作空间层（workspace CRUD / 成员 / 项目归属 / 可切换列表 / 兼容口径）。

验收主线（Plan B 兼容期，不回归）：
- 切换/归属工作空间**只影响治理页与项目列表**：workspace_member 不给任何项目数据
  权限——非项目成员的空间成员打开项目数据仍 403（逐条断言见
  test_workspace_membership_grants_no_project_access）；
- 本模块新增的谓词逐条有测试：可见（成员才见）、可管理（仅 WORKSPACE_ADMIN/系统管理员）、
  同名冲突（同 org 内）、最后一名管理员守卫、跨空间抢项目守卫、删除前必须先移出项目；
- 不在本模块 payload 顶层出现 project_id（R157 口径，本测试文件钉死）；
- 新权限位前缀落在 system 族（不新增前缀家族，R152/矩阵口径）。
"""
from __future__ import annotations

import app.modules.iam.workspace_services  # noqa: F401  —— 注册进 REGISTRY（build_router 投影）
from app.modules.iam.models import Project, WorkspaceMember


async def _create_ws(client, headers, *, org_id: str, name: str = "空间一") -> dict:
    r = await client.post("/api/v1/system/workspaces", headers=headers,
                          json={"org_id": org_id, "name": name})
    assert r.status_code == 201, r.text
    return r.json()


async def _create_org(client, headers, *, name: str, code: str) -> dict:
    r = await client.post("/api/v1/system/orgs", headers=headers,
                          json={"name": name, "code": code})
    assert r.status_code == 201, r.text
    return r.json()


async def _add_ws_member(client, headers, ws_id: str, account: str, role: str) -> dict:
    r = await client.post("/api/v1/system/workspaces/members/set", headers=headers,
                          json={"workspace_id": ws_id, "account": account, "role_code": role})
    assert r.status_code == 200, r.text
    return r.json()


async def test_workspace_crud_and_guards(client, make_user, session) -> None:
    _, admin = await make_user("root", admin=True)
    org = await _create_org(client, admin, name="组织一", code="o1")
    other_org = await _create_org(client, admin, name="组织二", code="o2")
    ws = await _create_ws(client, admin, org_id=org["id"])
    assert ws["my_role"] == "SYSTEM_ADMIN"
    assert ws["member_count"] == 1  # 创建者自动成为空间管理员
    assert ws["project_count"] == 0

    # 同组织内不重名；跨组织重名允许
    r = await client.post("/api/v1/system/workspaces", headers=admin,
                          json={"org_id": org["id"], "name": "空间一"})
    assert r.status_code == 409 and r.json()["code"] == "conflict"
    ws2 = await _create_ws(client, admin, org_id=other_org["id"], name="空间一")
    assert ws2["id"] != ws["id"]

    # 不存在的组织
    r = await client.post("/api/v1/system/workspaces", headers=admin,
                          json={"org_id": "nope", "name": "x"})
    assert r.status_code == 404

    # 列表 + 关键字 + 详情
    r = await client.post("/api/v1/system/workspaces/query", headers=admin, json={"q": "空间"})
    assert r.status_code == 200
    assert {i["id"] for i in r.json()["items"]} == {ws["id"], ws2["id"]}
    r = await client.post("/api/v1/system/workspaces/query", headers=admin,
                          json={"q": "", "org_id": org["id"]})
    assert [i["id"] for i in r.json()["items"]] == [ws["id"]]
    r = await client.post("/api/v1/system/workspaces/get", headers=admin,
                          json={"workspace_id": ws["id"]})
    assert r.status_code == 200 and r.json()["org_name"] == "组织一"

    # 改名：成功改名；名字被同组织另一空间占用则冲突；改回自己的名字 = 幂等通过
    r = await client.post("/api/v1/system/workspaces/update", headers=admin,
                          json={"workspace_id": ws["id"], "name": "研发中心"})
    assert r.status_code == 200 and r.json()["name"] == "研发中心"
    await _create_ws(client, admin, org_id=org["id"], name="空间二")
    r = await client.post("/api/v1/system/workspaces/update", headers=admin,
                          json={"workspace_id": ws["id"], "name": "空间二"})
    assert r.status_code == 409
    r = await client.post("/api/v1/system/workspaces/update", headers=admin,
                          json={"workspace_id": ws["id"], "name": "研发中心"})
    assert r.status_code == 200

    # 有项目的空间不可删；移出后可删（成员行随空间清理）
    proj = await client.post("/api/v1/projects", headers=admin, json={"name": "空间项目"})
    pid = proj.json()["id"]
    r = await client.post("/api/v1/system/workspaces/projects/assign", headers=admin,
                          json={"workspace_id": ws["id"], "target_project_id": pid})
    assert r.status_code == 200, r.text
    r = await client.post("/api/v1/system/workspaces/delete", headers=admin,
                          json={"workspace_id": ws["id"]})
    assert r.status_code == 409 and r.json()["code"] == "workspace_not_empty"
    r = await client.post("/api/v1/system/workspaces/projects/remove", headers=admin,
                          json={"workspace_id": ws["id"], "target_project_id": pid})
    assert r.status_code == 200
    row = (await session.execute(Project.__table__.select().where(Project.id == pid))).first()
    assert row is not None and row.workspace_id is None  # 移出=置空，不删项目
    r = await client.post("/api/v1/system/workspaces/delete", headers=admin,
                          json={"workspace_id": ws["id"]})
    assert r.status_code == 200 and r.json()["ok"] is True
    left = (await session.execute(
        WorkspaceMember.__table__.select().where(WorkspaceMember.workspace_id == ws["id"])
    )).all()
    assert left == []


async def test_workspace_members_and_last_admin_guard(client, make_user) -> None:
    admin_user, admin = await make_user("root", admin=True)
    admin_id = admin_user.id
    org = await _create_org(client, admin, name="组织一", code="o1")
    ws = await _create_ws(client, admin, org_id=org["id"])
    await make_user("u1")
    await make_user("u2")

    m = await _add_ws_member(client, admin, ws["id"], "u1", "WORKSPACE_MEMBER")
    assert m["role_code"] == "WORKSPACE_MEMBER"
    r = await client.post("/api/v1/system/workspaces/members/query", headers=admin,
                          json={"workspace_id": ws["id"]})
    assert {i["account"] for i in r.json()["items"]} == {admin_user.account, "u1"}

    # 最后一名管理员不可降为成员、不可移出
    r = await client.post("/api/v1/system/workspaces/members/set", headers=admin,
                          json={"workspace_id": ws["id"], "account": admin_user.account,
                                "role_code": "WORKSPACE_MEMBER"})
    assert r.status_code == 409 and r.json()["code"] == "last_workspace_admin"
    r = await client.post("/api/v1/system/workspaces/members/remove", headers=admin,
                          json={"workspace_id": ws["id"], "user_id": admin_id})
    assert r.status_code == 409 and r.json()["code"] == "last_workspace_admin"

    # 未知账号 / 未知成员 / 非法角色（schema 层 422）
    r = await client.post("/api/v1/system/workspaces/members/set", headers=admin,
                          json={"workspace_id": ws["id"], "account": "nobody",
                                "role_code": "WORKSPACE_MEMBER"})
    assert r.status_code == 404
    r = await client.post("/api/v1/system/workspaces/members/remove", headers=admin,
                          json={"workspace_id": ws["id"], "user_id": "nope"})
    assert r.status_code == 404
    r = await client.post("/api/v1/system/workspaces/members/set", headers=admin,
                          json={"workspace_id": ws["id"], "account": "u1",
                                "role_code": "ORG_ADMIN"})
    assert r.status_code == 422


async def test_workspace_roles_scope_and_isolation(client, make_user) -> None:
    _, admin = await make_user("root", admin=True)
    _, h1 = await make_user("u1")
    _, h2 = await make_user("u2")
    _, h3 = await make_user("u3")
    org = await _create_org(client, admin, name="组织一", code="o1")
    ws = await _create_ws(client, admin, org_id=org["id"])
    other = await _create_ws(client, admin, org_id=org["id"], name="隔离空间")
    await _add_ws_member(client, admin, ws["id"], "u1", "WORKSPACE_ADMIN")
    await _add_ws_member(client, admin, ws["id"], "u2", "WORKSPACE_MEMBER")
    proj = await client.post("/api/v1/projects", headers=admin, json={"name": "空间内项目"})
    pid = proj.json()["id"]
    await client.post("/api/v1/system/workspaces/projects/assign", headers=admin,
                      json={"workspace_id": ws["id"], "target_project_id": pid})

    # WORKSPACE_ADMIN：只见自己的空间，可管成员/项目归属/改名，但不能建/删空间
    r = await client.post("/api/v1/system/workspaces/query", headers=h1, json={})
    assert [i["id"] for i in r.json()["items"]] == [ws["id"]]
    assert r.json()["items"][0]["my_role"] == "WORKSPACE_ADMIN"
    r = await client.post("/api/v1/system/workspaces/update", headers=h1,
                          json={"workspace_id": ws["id"], "name": "改名了"})
    assert r.status_code == 200
    r = await client.post("/api/v1/system/workspaces", headers=h1,
                          json={"org_id": org["id"], "name": "越权空间"})
    assert r.status_code == 403
    r = await client.post("/api/v1/system/workspaces/delete", headers=h1,
                          json={"workspace_id": ws["id"]})
    assert r.status_code == 403
    # 别的空间不可见/不可改（响应同形 403，不泄露存在性）
    r = await client.post("/api/v1/system/workspaces/get", headers=h1,
                          json={"workspace_id": other["id"]})
    assert r.status_code == 403

    # WORKSPACE_MEMBER：可见空间/成员/项目清单，不能改任何形状
    r = await client.post("/api/v1/system/workspaces/members/query", headers=h2,
                          json={"workspace_id": ws["id"]})
    assert r.status_code == 200
    r = await client.post("/api/v1/system/workspaces/members/set", headers=h2,
                          json={"workspace_id": ws["id"], "account": "u3",
                                "role_code": "WORKSPACE_MEMBER"})
    assert r.status_code == 403
    r = await client.post("/api/v1/system/workspaces/projects/remove", headers=h2,
                          json={"workspace_id": ws["id"], "target_project_id": pid})
    assert r.status_code == 403

    # 跨空间抢项目：u1（ws 管理员）不能把 other 空间的项目抢过来
    await _add_ws_member(client, admin, other["id"], "u3", "WORKSPACE_ADMIN")
    other_proj = await client.post("/api/v1/projects", headers=admin, json={"name": "他空间项目"})
    opid = other_proj.json()["id"]
    await client.post("/api/v1/system/workspaces/projects/assign", headers=admin,
                      json={"workspace_id": other["id"], "target_project_id": opid})
    r = await client.post("/api/v1/system/workspaces/projects/assign", headers=h1,
                          json={"workspace_id": ws["id"], "target_project_id": opid})
    assert r.status_code == 409 and r.json()["code"] == "project_in_other_workspace"

    # 外部用户（u4：没有任何空间成员身份）：列表为空、详情 403、mine 为空
    _, h4 = await make_user("u4")
    r = await client.post("/api/v1/system/workspaces/query", headers=h4, json={})
    assert r.status_code == 200 and r.json()["items"] == []
    r = await client.post("/api/v1/system/workspaces/get", headers=h4,
                          json={"workspace_id": ws["id"]})
    assert r.status_code == 403
    r = await client.post("/api/v1/my-workspaces", headers=h4, json={})
    assert r.status_code == 200 and r.json()["items"] == []

    # mine：成员见自己的空间；系统管理员见全部
    r = await client.post("/api/v1/my-workspaces", headers=h2, json={})
    assert [i["workspace_id"] for i in r.json()["items"]] == [ws["id"]]
    assert r.json()["items"][0]["role_code"] == "WORKSPACE_MEMBER"
    r = await client.post("/api/v1/my-workspaces", headers=admin, json={})
    assert {i["workspace_id"] for i in r.json()["items"]} == {ws["id"], other["id"]}


async def test_workspace_membership_grants_no_project_access(client, make_user) -> None:
    """Plan B 兼容主线（新增谓词之一）：工作空间成员身份 ≠ 项目数据权限。

    逐条钉「不回归」：非项目成员的空间成员，项目列表仍按成员制、项目数据仍 403。
    这就是方案 B 的越权兜底在后端真实落下的证据。
    """
    _, admin = await make_user("root", admin=True)
    _, h1 = await make_user("u1")
    org = await _create_org(client, admin, name="组织一", code="o1")
    ws = await _create_ws(client, admin, org_id=org["id"])
    await _add_ws_member(client, admin, ws["id"], "u1", "WORKSPACE_ADMIN")  # 连空间管理员都不给
    proj = await client.post("/api/v1/projects", headers=admin, json={"name": "私有项目"})
    pid = proj.json()["id"]
    await client.post("/api/v1/system/workspaces/projects/assign", headers=admin,
                      json={"workspace_id": ws["id"], "target_project_id": pid})

    # u1 在治理面看得到「这个项目属于我的空间」（治理口径）……
    r = await client.post("/api/v1/system/workspaces/projects/query", headers=h1,
                          json={"workspace_id": ws["id"]})
    assert r.status_code == 200 and [i["id"] for i in r.json()["items"]] == [pid]
    # ……但项目本体不在他的项目列表里（列表谓词=项目成员制，未被本模块改动）
    r = await client.get("/api/v1/projects", headers=h1)
    assert r.status_code == 200
    assert pid not in [i["id"] for i in r.json()["items"]]
    # ……也打不开项目数据（既有数据门原样为真）
    r = await client.get(f"/api/v1/projects/{pid}", headers=h1)
    assert r.status_code == 403


async def test_workspace_payloads_have_no_toplevel_project_id() -> None:
    """R157 口径钉：本模块 payload 顶层不得出现 project_id（授权来自空间角色，
    不是项目成员制；出现即说明有人把治理口误接成了项目作用域口）。"""
    from app.core.registry import REGISTRY

    for spec in REGISTRY.all():
        if not spec.name.startswith("workspace_") and spec.name != "workspace_quota_check":
            continue
        fields = set(spec.model.model_fields)
        assert "project_id" not in fields, spec.name


async def test_workspace_perms_stay_in_system_family() -> None:
    """新增权限位不落新前缀家族（矩阵 KNOWN_PREFIX_FAMILIES 口径），
    写动词全在白名单尾缀内（R158 防漂移）。"""
    from app.core.registry import REGISTRY

    tail = ("create", "update", "delete", "run", "debug", "manage", "write", "disable",
            "comment", "stop", "execute", "add", "copy", "grant")
    names = {f"system:workspace:{x}" for x in
             ("read", "create", "update", "delete", "member:manage", "quota:manage")}
    seen = set()
    for spec in REGISTRY.all():
        if not (spec.name.startswith("workspace_") or spec.name.startswith("quota_default")):
            continue
        if spec.perm == "auth:self":  # workspace_mine：自助口，不属治理位
            continue
        seen.add(spec.perm)
        assert spec.perm.startswith("system:"), spec.perm
        if spec.effect in ("write", "destructive"):
            assert spec.perm.split(":")[-1] in tail, spec.perm
    assert seen == names


async def test_org_with_workspace_cannot_be_deleted(client, make_user) -> None:
    """组织删除闸：名下还有空间就删不掉。

    没有这道闸时 org_delete 只拦「名下还有项目」，删掉组织会把空间留在库里变成孤儿行
    ——`workspace_list` 是 inner join org 的，孤儿既列不出来（前端删不到）也再没有入口删
    （`workspace_get` 走 `_require_read`，同样要 org 在场）。2026-12-09 e2e 清残实测到四条
    这种行，只能拿库里的 id 直递 delete 口才收得掉。
    """
    _, admin = await make_user("root", admin=True)
    org = await _create_org(client, admin, name="有空间的组织", code="hasws")
    ws = await _create_ws(client, admin, org_id=org["id"])

    r = await client.post("/api/v1/system/orgs/delete", headers=admin, json={"org_id": org["id"]})
    assert r.status_code == 409 and r.json()["code"] == "org_has_workspace"
    # 409 必须是一条什么都没改的失败：空间还在、还读得到
    r = await client.post("/api/v1/system/workspaces/get", headers=admin,
                          json={"workspace_id": ws["id"]})
    assert r.status_code == 200

    r = await client.post("/api/v1/system/workspaces/delete", headers=admin,
                          json={"workspace_id": ws["id"]})
    assert r.status_code == 200
    r = await client.post("/api/v1/system/orgs/delete", headers=admin, json={"org_id": org["id"]})
    assert r.status_code == 200 and r.json()["ok"] is True
