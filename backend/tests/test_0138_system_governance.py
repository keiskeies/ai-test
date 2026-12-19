"""0138 系统治理补齐（工作空间描述 + 成员批量加入项目 + 系统级资源池/插件 + 连通性测试）。

钉的口径：
1. 迁移 0138：workspace.description 存在且可空；resource_pool/plugin.project_id 可空（NULL=系统级）。
2. 工作空间描述：建/改/清空/列表/详情回显；存量未填 = null（不冒充空串）。
3. 成员批量加入项目：逐条结果（added/already_member/failed）；项目必须在空间内（409）；
   非系统管理员还需在项目持 project:member:manage（空间角色不自动授予项目权限，403 指名位）；
   非本空间成员进不了项目（failed 逐条）；空间成员无权调用（403 forbidden）。
4. 系统级资源池/插件：仅系统管理员（非管理员 403 指名位）；project_id 为 null；
   系统级重名 409；与项目级互相隔离（列表不串、跨作用域删/改 404）；插件 config 校验与
   loadable 恒 False 的既有口径原样成立。
5. 服务集成连通性测试：私有地址被 SSRF 闸 422 拦下；有令牌时解密后传给探测函数；
   无令牌结果如实标注「匿名探测」；只读/写权限门缺失 403 指名 integration:integration:update。
"""
from __future__ import annotations

from sqlalchemy import inspect

from app.modules.platform_ops import services as po_services

_BASE = "/api/v1"


async def _org(client, headers, name: str = "治理组织", code: str = "gov") -> str:
    r = await client.post(_BASE + "/system/orgs", headers=headers,
                          json={"name": name, "code": code})
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _ws(client, headers, org_id: str, name: str = "治理空间", **kw) -> dict:
    r = await client.post(_BASE + "/system/workspaces", headers=headers,
                          json={"org_id": org_id, "name": name, **kw})
    assert r.status_code == 201, r.text
    return r.json()


async def _proj(client, headers, name: str = "治理项目") -> str:
    r = await client.post(_BASE + "/projects", headers=headers, json={"name": name})
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _ws_member(client, headers, ws_id: str, account: str, role: str = "WORKSPACE_MEMBER"):
    return await client.post(_BASE + "/system/workspaces/members/set", headers=headers,
                             json={"workspace_id": ws_id, "account": account, "role_code": role})


async def _assign(client, headers, ws_id: str, pid: str):
    return await client.post(_BASE + "/system/workspaces/projects/assign", headers=headers,
                             json={"workspace_id": ws_id, "target_project_id": pid})


# ══════════ 1. 迁移形状 ══════════
async def test_0138_migration_shape(conn) -> None:
    def _read(sync_conn) -> dict:
        insp = inspect(sync_conn)
        return {
            "ws_cols": {c["name"]: c for c in insp.get_columns("workspace")},
            "pool_cols": {c["name"]: c for c in insp.get_columns("resource_pool")},
            "plugin_cols": {c["name"]: c for c in insp.get_columns("plugin")},
        }

    got = await conn.run_sync(_read)
    assert "description" in got["ws_cols"], "迁移 0138 没落 workspace.description"
    assert got["ws_cols"]["description"]["nullable"] is True
    assert got["pool_cols"]["project_id"]["nullable"] is True, "系统级资源池用 project_id NULL 表达"
    assert got["plugin_cols"]["project_id"]["nullable"] is True, "系统级插件用 project_id NULL 表达"


# ══════════ 2. 工作空间描述 ══════════
async def test_workspace_description_crud_and_list(client, make_user) -> None:
    _, admin = await make_user("root", admin=True)
    org_id = await _org(client, admin)
    ws = await _ws(client, admin, org_id, name="带描述空间", description="  核心平台治理  ")
    assert ws["description"] == "核心平台治理"

    got = await client.post(_BASE + "/system/workspaces/get", headers=admin,
                            json={"workspace_id": ws["id"]})
    assert got.status_code == 200 and got.json()["description"] == "核心平台治理"

    lst = await client.post(_BASE + "/system/workspaces/query", headers=admin, json={})
    row = next(i for i in lst.json()["items"] if i["id"] == ws["id"])
    assert row["description"] == "核心平台治理"

    # 只改名不动描述（description 缺省不传 = 不改）
    r = await client.post(_BASE + "/system/workspaces/update", headers=admin,
                          json={"workspace_id": ws["id"], "name": "改名空间"})
    assert r.status_code == 200, r.text
    assert r.json()["name"] == "改名空间" and r.json()["description"] == "核心平台治理"

    # 改描述；空串清除 → null（不是空串冒充）
    r = await client.post(_BASE + "/system/workspaces/update", headers=admin,
                          json={"workspace_id": ws["id"], "name": "改名空间", "description": "新描述"})
    assert r.status_code == 200 and r.json()["description"] == "新描述"
    r = await client.post(_BASE + "/system/workspaces/update", headers=admin,
                          json={"workspace_id": ws["id"], "name": "改名空间", "description": ""})
    assert r.status_code == 200 and r.json()["description"] is None

    # 未填描述的存量口径 = null（UI 画 —）
    ws2 = await _ws(client, admin, org_id, name="无描述空间")
    assert ws2["description"] is None


# ══════════ 3. 成员批量加入项目 ══════════
async def test_workspace_members_add_to_project_results_and_guards(client, make_user, session) -> None:
    _, admin = await make_user("root", admin=True)
    u_a, _ = await make_user("ma")
    u_b, _ = await make_user("mb")
    u_c, h_c = await make_user("mc")   # 不是空间成员
    u_d, h_d = await make_user("md")   # 空间管理员但非项目成员
    ua_id, ub_id, uc_id, ud_id = u_a.id, u_b.id, u_c.id, u_d.id
    org_id = await _org(client, admin)
    ws = await _ws(client, admin, org_id)
    pid = await _proj(client, admin, "空间内项目")
    other_pid = await _proj(client, admin, "空间外项目")
    await _assign(client, admin, ws["id"], pid)
    other_ws = await _ws(client, admin, org_id, name="另一空间")
    assert other_ws["id"] != ws["id"]
    for acc in ("ma", "mb"):
        assert (await _ws_member(client, admin, ws["id"], acc)).status_code == 200
    assert (await _ws_member(client, admin, ws["id"], "md", "WORKSPACE_ADMIN")).status_code == 200

    # 空间管理员 md 不能在项目越权加人（未在该项目持 project:member:manage）
    deny = await client.post(_BASE + "/system/workspaces/members/add-to-project", headers=h_d,
                             json={"workspace_id": ws["id"], "target_project_id": pid,
                                   "user_ids": [ua_id], "role_code": "MEMBER"})
    assert deny.status_code == 403
    assert deny.json()["code"] == "insufficient_permission"
    assert deny.json()["details"]["perm"] == "project:member:manage"

    # 项目不在该空间 → 409（即便系统管理员也不能拿空间口往别的项目加人）
    out = await client.post(_BASE + "/system/workspaces/members/add-to-project", headers=admin,
                            json={"workspace_id": ws["id"], "target_project_id": other_pid,
                                  "user_ids": [ua_id], "role_code": "MEMBER"})
    assert out.status_code == 409 and out.json()["code"] == "project_not_in_workspace"

    # 普通空间成员无权
    m_deny = await client.post(_BASE + "/system/workspaces/members/add-to-project", headers=h_c,
                               json={"workspace_id": ws["id"], "target_project_id": pid,
                                     "user_ids": [ua_id], "role_code": "MEMBER"})
    assert m_deny.status_code == 403

    # 系统管理员：逐条结果（新增 / 已存在 / 不存在 / 非本空间成员）
    r = await client.post(_BASE + "/system/workspaces/members/add-to-project", headers=admin,
                          json={"workspace_id": ws["id"], "target_project_id": pid,
                                "user_ids": [ua_id, uc_id, "nope"], "role_code": "MEMBER"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["added"] == 1 and body["skipped"] == 0 and body["failed"] == 2
    by_uid = {it["user_id"]: it for it in body["items"]}
    assert by_uid[ua_id]["status"] == "added"
    assert by_uid[uc_id]["status"] == "failed" and "不是本工作空间成员" in by_uid[uc_id]["reason"]
    assert by_uid["nope"]["status"] == "failed" and by_uid["nope"]["reason"] == "用户不存在"

    # 再次提交 → 已是成员记 skipped，不重复插入
    r2 = await client.post(_BASE + "/system/workspaces/members/add-to-project", headers=admin,
                           json={"workspace_id": ws["id"], "target_project_id": pid,
                                 "user_ids": [ua_id, ub_id], "role_code": "READONLY"})
    assert r2.status_code == 200
    assert r2.json()["added"] == 1 and r2.json()["skipped"] == 1
    assert {it["user_id"]: it["status"] for it in r2.json()["items"]} == {
        ua_id: "already_member", ub_id: "added"}

    # 项目成员真实落库（角色按请求）
    mem = await client.get(_BASE + f"/projects/{pid}/members", headers=admin)
    assert mem.status_code == 200, mem.text
    roles = {m["user_id"]: m["role_code"] for m in mem.json()["items"]}
    assert roles[ua_id] == "MEMBER" and roles[ub_id] == "READONLY"

    # 未知角色 → 404
    bad_role = await client.post(_BASE + "/system/workspaces/members/add-to-project", headers=admin,
                                 json={"workspace_id": ws["id"], "target_project_id": pid,
                                       "user_ids": [ub_id], "role_code": "NO_SUCH_ROLE"})
    assert bad_role.status_code == 404

    # workspace_project_list 逐项目投影 can_manage_members：管理员 md 无项目权限 → False；
    # 把 md 以 MEMBER 加入项目（项目管理员可管成员）后仍 False（MEMBER 无 member:manage）；
    # 提升为 PROJECT_ADMIN 后变 True。
    rl = await client.post(_BASE + "/system/workspaces/projects/query", headers=h_d,
                           json={"workspace_id": ws["id"]})
    assert rl.status_code == 200
    assert next(i for i in rl.json()["items"] if i["id"] == pid)["can_manage_members"] is False
    await client.post(_BASE + "/system/workspaces/members/add-to-project", headers=admin,
                      json={"workspace_id": ws["id"], "target_project_id": pid,
                            "user_ids": [ud_id], "role_code": "PROJECT_ADMIN"})
    rl2 = await client.post(_BASE + "/system/workspaces/projects/query", headers=h_d,
                            json={"workspace_id": ws["id"]})
    assert next(i for i in rl2.json()["items"] if i["id"] == pid)["can_manage_members"] is True


# ══════════ 4. 系统级资源池 / 插件 ══════════
async def test_system_resource_pools_crud_scope_and_perms(client, make_user) -> None:
    _, admin = await make_user("root", admin=True)
    _, normal = await make_user("norm")
    pid = await _proj(client, admin, "项目池项目")

    # 非管理员 403 且指名权限位
    deny = await client.get(_BASE + "/system/resource-pools", headers=normal)
    assert deny.status_code == 403 and deny.json()["details"]["perm"] == "system:resource_pool:read"

    # 项目级行不串到系统列表；系统列表只出 project_id=null
    proj_pool = await client.post(_BASE + "/resource-pools", headers=admin,
                                  json={"project_id": pid, "name": "项目池", "capacity": 2})
    assert proj_pool.status_code == 201
    c = await client.post(_BASE + "/system/resource-pools", headers=admin,
                          json={"name": "系统池", "kind": "ui", "capacity": 5})
    assert c.status_code == 201, c.text
    sp = c.json()
    assert sp["project_id"] is None and sp["capacity"] == 5 and sp["enabled"] is True

    # 系统级重名 409
    dup = await client.post(_BASE + "/system/resource-pools", headers=admin,
                            json={"name": "系统池"})
    assert dup.status_code == 409 and dup.json()["code"] == "conflict"

    # 系统列表与项目列表互不可见
    sl = await client.get(_BASE + "/system/resource-pools", headers=admin)
    assert [i["name"] for i in sl.json()["items"]] == ["系统池"]
    pl = await client.get(_BASE + "/resource-pools", headers=admin, params={"project_id": pid})
    assert [i["name"] for i in pl.json()["items"]] == ["项目池"]

    # 编辑 + 启停
    up = await client.patch(_BASE + f"/system/resource-pools/{sp['id']}", headers=admin,
                            json={"pool_id": sp["id"], "name": "系统池2", "capacity": 8})
    assert up.status_code == 200 and up.json()["name"] == "系统池2" and up.json()["capacity"] == 8
    st = await client.post(_BASE + f"/system/resource-pools/{sp['id']}/status", headers=admin,
                           json={"pool_id": sp["id"], "enabled": False})
    assert st.status_code == 200 and st.json()["enabled"] is False
    only = await client.get(_BASE + "/system/resource-pools", headers=admin,
                            params={"enabled_only": True})
    assert only.json()["items"] == []

    # 跨作用域：系统口看不到/改不了项目池，项目口看不到系统池
    cross = await client.get(_BASE + f"/system/resource-pools/{proj_pool.json()['id']}",
                             headers=admin)
    assert cross.status_code == 404
    gone = await client.post(_BASE + f"/system/resource-pools/{proj_pool.json()['id']}/delete",
                             headers=admin, json={"pool_id": proj_pool.json()["id"]})
    assert gone.status_code == 404
    no_sys = await client.get(_BASE + f"/resource-pools/{sp['id']}", headers=admin,
                              params={"project_id": pid})
    assert no_sys.status_code == 404

    # 删除
    rm = await client.post(_BASE + f"/system/resource-pools/{sp['id']}/delete", headers=admin,
                           json={"pool_id": sp["id"]})
    assert rm.status_code == 200 and rm.json()["ok"] is True
    assert (await client.get(_BASE + f"/system/resource-pools/{sp['id']}", headers=admin)
            ).status_code == 404


async def test_system_plugins_crud_scope_and_perms(client, make_user) -> None:
    _, admin = await make_user("root", admin=True)
    _, normal = await make_user("norm2")
    pid = await _proj(client, admin, "项目插件项目")

    deny = await client.post(_BASE + "/system/plugins", headers=normal,
                             json={"name": "越权插件"})
    assert deny.status_code == 403 and deny.json()["details"]["perm"] == "system:plugin:create"

    meta = await client.get(_BASE + "/system/plugins/meta", headers=admin)
    assert meta.status_code == 200
    assert meta.json()["kinds"] == ["protocol", "assertion"]
    assert "没有动态装载点" in meta.json()["note"]

    bad = await client.post(_BASE + "/system/plugins", headers=admin,
                            json={"name": "坏系统插件", "config": "{oops"})
    assert bad.status_code == 422 and bad.json()["code"] == "bad_json"

    c = await client.post(_BASE + "/system/plugins", headers=admin,
                          json={"name": "系统插件", "config": '{"a": 1}'})
    assert c.status_code == 201, c.text
    plug = c.json()
    assert plug["project_id"] is None and plug["loadable"] is False and plug["enabled"] is True
    dup = await client.post(_BASE + "/system/plugins", headers=admin,
                            json={"name": "系统插件"})
    assert dup.status_code == 409

    # 项目级行不串到系统列表
    pp = await client.post(_BASE + "/plugins", headers=admin,
                           json={"project_id": pid, "name": "项目插件"})
    assert pp.status_code == 201
    sl = await client.get(_BASE + "/system/plugins", headers=admin)
    assert [i["name"] for i in sl.json()["items"]] == ["系统插件"]
    pl = await client.get(_BASE + "/plugins", headers=admin, params={"project_id": pid})
    assert [i["name"] for i in pl.json()["items"]] == ["项目插件"]
    assert (await client.get(_BASE + f"/system/plugins/{pp.json()['id']}", headers=admin)
            ).status_code == 404

    up = await client.patch(_BASE + f"/system/plugins/{plug['id']}", headers=admin,
                            json={"plugin_id": plug["id"], "version": "2.0.0",
                                  "config": '{"a": 2}'})
    assert up.status_code == 200 and up.json()["version"] == "2.0.0"
    bad_up = await client.patch(_BASE + f"/system/plugins/{plug['id']}", headers=admin,
                                json={"plugin_id": plug["id"], "config": "["})
    assert bad_up.status_code == 422
    st = await client.post(_BASE + f"/system/plugins/{plug['id']}/status", headers=admin,
                           json={"plugin_id": plug["id"], "enabled": False})
    assert st.status_code == 200 and st.json()["enabled"] is False and st.json()["loadable"] is False
    rm = await client.post(_BASE + f"/system/plugins/{plug['id']}/delete", headers=admin,
                           json={"plugin_id": plug["id"]})
    assert rm.status_code == 200
    assert (await client.get(_BASE + f"/system/plugins/{plug['id']}", headers=admin)
            ).status_code == 404


# ══════════ 5. 服务集成连通性测试 ══════════
def test_probe_result_never_fakes_authentication() -> None:
    ok_auth = po_services._probe_result(200, "HEAD", True)
    assert ok_auth.ok is True and ok_auth.authenticated is True
    assert "匿名" not in ok_auth.message

    ok_anon = po_services._probe_result(200, "HEAD", False)
    assert ok_anon.ok is True and ok_anon.authenticated is False
    assert "匿名探测" in ok_anon.message

    # 401 不能当成功；无令牌时如实说是匿名探测
    fail_anon = po_services._probe_result(401, "HEAD", False)
    assert fail_anon.ok is False and fail_anon.http_status == 401
    assert "匿名探测" in fail_anon.message and "成功" not in fail_anon.message


async def test_integration_test_ssrf_gate_and_token(client, make_user, monkeypatch) -> None:
    _, admin = await make_user("root", admin=True)
    ro, h_ro = await make_user("int_ro")
    outsider, h_out = await make_user("int_out")
    ro_id = ro.id
    pid = await _proj(client, admin, "集成测试项目")
    pid2 = await _proj(client, admin, "集成测试项目2")

    # 私有字面量 IP：创建允许（登记面只校验 http(s)），测试时被 SSRF 闸 422 拦下
    priv = await client.post(_BASE + "/service-integrations", headers=admin, json={
        "project_id": pid, "kind": "github", "name": "内网地址",
        "base_url": "http://127.0.0.1:8080"})
    assert priv.status_code == 201, priv.text
    r = await client.post(_BASE + f"/service-integrations/{priv.json()['id']}/test",
                          headers=admin,
                          json={"project_id": pid, "integration_id": priv.json()["id"]})
    assert r.status_code == 422 and "SSRF" in r.json()["message"]

    # 有令牌：解密后的明文传给探测函数（不落库、响应不回显令牌）
    seen: dict[str, str] = {}

    async def _fake_probe(url: str, token: str):
        seen["url"], seen["token"] = url, token
        return po_services.schemas.IntegrationTestOut(
            ok=True, message="fake ok", http_status=200, authenticated=bool(token))

    monkeypatch.setattr(po_services, "_probe_integration", _fake_probe)
    ok = await client.post(_BASE + "/service-integrations", headers=admin, json={
        "project_id": pid, "kind": "github", "name": "公网",
        "base_url": "https://api.github.com", "token": "ghp_1234567890abcd"})
    iid = ok.json()["id"]
    res = await client.post(_BASE + f"/service-integrations/{iid}/test", headers=admin,
                            json={"project_id": pid, "integration_id": iid})
    assert res.status_code == 200, res.text
    assert res.json()["ok"] is True and res.json()["authenticated"] is True
    assert seen == {"url": "https://api.github.com", "token": "ghp_1234567890abcd"}
    assert "ghp_1234567890abcd" not in res.text

    # 跨项目 404
    cross = await client.post(_BASE + f"/service-integrations/{iid}/test", headers=admin,
                              json={"project_id": pid2, "integration_id": iid})
    assert cross.status_code == 404

    # 只读成员缺写位：403 且指名 integration:integration:update
    r_mem = await client.put(_BASE + f"/projects/{pid}/members/{ro_id}", headers=admin,
                             json={"role_code": "READONLY"})
    assert r_mem.status_code == 200, r_mem.text
    deny = await client.post(_BASE + f"/service-integrations/{iid}/test", headers=h_ro,
                             json={"project_id": pid, "integration_id": iid})
    assert deny.status_code == 403
    assert deny.json()["details"]["perm"] == "integration:integration:update"

    # 非成员 403
    out = await client.post(_BASE + f"/service-integrations/{iid}/test", headers=h_out,
                            json={"project_id": pid, "integration_id": iid})
    assert out.status_code == 403
