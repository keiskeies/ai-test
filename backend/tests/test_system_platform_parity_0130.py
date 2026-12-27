"""0130 系统设置平台对齐（后端）单测：授权 / 配额 / 日志作用域 / 用户组 / P1 补齐。

钉的口径：
1. 授权：查询/校验/保存/重置；非法或过期 422 不落库；社区版回退值不回归。
2. 配额：模块词表对齐 MS 六模块；工作空间扩展字段（并发/时长/VUM/资源池/默认/重置/删除）；
   项目默认与项目配额（use_default 回落、软告警/硬拦截、删除保留 vum_used、权限边界）。
3. 操作日志：系统/工作空间/项目三级查询与过滤；项目成员可读（不再只限系统管理员）；
   对象类型/模块派生与字段级 diff（changes/request/object_link）；旧行 target 口径兼容。
4. 用户组：SYSTEM/WORKSPACE/PROJECT 三类；组权限并入项目 perms（多组并集、-system:* 不变）；
   工作空间组 cap 生效；组不制造作用域外成员。
5. P1：用户删除/手机号/分配组；工作空间成员邮箱手机号组与批量；模块/显示/全局邮件与测试连接；
   认证源测试连接/登录；个人资料手机号与 API Key 状态/展示。
"""
from __future__ import annotations

import base64
import json

from sqlalchemy import select

import app.modules.platform_ops.services as platform_services
import app.modules.iam.auth_provider_services as auth_services
from app.modules.audit.services import record_project_log
from app.modules.iam.models import User

_BASE = "/api/v1"


async def _org(client, admin, name="0130组织", code="o0130") -> str:
    r = await client.post(_BASE + "/system/orgs", headers=admin,
                          json={"name": name, "code": code})
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _ws(client, admin, org_id, name="0130空间") -> str:
    r = await client.post(_BASE + "/system/workspaces", headers=admin,
                          json={"org_id": org_id, "name": name})
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _proj(client, headers, name="0130项目") -> str:
    r = await client.post(_BASE + "/projects", headers=headers, json={"name": name})
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _assign(client, admin, ws_id, pid) -> None:
    r = await client.post(_BASE + "/system/workspaces/projects/assign", headers=admin,
                          json={"workspace_id": ws_id, "target_project_id": pid})
    assert r.status_code == 200, r.text


async def _ws_member(client, admin, ws_id, account, role="WORKSPACE_MEMBER", **extra):
    r = await client.post(_BASE + "/system/workspaces/members/set", headers=admin,
                          json={"workspace_id": ws_id, "account": account,
                                "role_code": role, **extra})
    assert r.status_code == 200, r.text
    return r.json()


async def _project_member(client, headers, pid, uid, role="MEMBER", **extra):
    r = await client.put(_BASE + f"/projects/{pid}/members/{uid}", headers=headers,
                         json={"role_code": role, **extra})
    assert r.status_code == 200, r.text
    return r.json()


async def _new_user(client, admin, account, **extra) -> dict:
    body = {"account": account, "name": account, "password": "Passw0rd!demo",
            "email": None, "is_system_admin": False, **extra}
    r = await client.post(_BASE + "/system/users", headers=admin, json=body)
    assert r.status_code == 201, r.text
    return r.json()


# ══════════ 1. 授权管理 ══════════
async def test_license_lifecycle_and_validation(client, make_user) -> None:
    _, admin = await make_user("root", admin=True)
    _, member = await make_user("plain")

    # 默认社区版回退（老字段逐项不回归）
    r = await client.get(_BASE + "/system/license", headers=admin)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["edition"] == "community" and body["licensed"] is True
    assert body["enforced"] is False and body["expires_at"] is None
    assert body["features"]["functional_cases"] is True and body["has_license"] is False

    # 普通用户无授权管理位
    assert (await client.get(_BASE + "/system/license/detail", headers=member)).status_code == 403
    bad_perm = await client.post(_BASE + "/system/license", headers=member,
                                 json={"license_code": "{}"})
    assert bad_perm.status_code == 403

    # 校验：不是 JSON / 缺 edition / 已过期
    r = await client.post(_BASE + "/system/license/validate", headers=admin,
                          json={"license_code": "not-json"})
    assert r.status_code == 200 and r.json()["valid"] is False
    assert r.json()["errors"]
    r = await client.post(_BASE + "/system/license/validate", headers=admin,
                          json={"license_code": json.dumps({"edition": ""})})
    assert r.json()["valid"] is False
    r = await client.post(_BASE + "/system/license/validate", headers=admin,
                          json={"license_code": json.dumps({
                              "edition": "enterprise", "expires_at": "2000-01-01"})})
    assert r.json()["valid"] is False and r.json()["expired"] is True

    # 合法（Base64(JSON)，含中文备注）：保存成功
    payload = {
        "edition": "enterprise", "corporation": "示例公司", "product": "TestPilot",
        "license_version": "1.0", "serial_no": "SN-001", "count": 100,
        "expires_at": "2099-12-31", "remark": "测试授权",
        "features": {"mock": False, "reports": True},
    }
    b64 = base64.b64encode(json.dumps(payload, ensure_ascii=False).encode()).decode()
    v = await client.post(_BASE + "/system/license/validate", headers=admin,
                          json={"license_code": b64})
    assert v.status_code == 200 and v.json()["valid"] is True, v.text
    assert v.json()["features"]["mock"] is False and v.json()["features"]["reports"] is True

    # 保存非法 422 不落库
    bad = await client.post(_BASE + "/system/license", headers=admin,
                            json={"license_code": json.dumps({"edition": "x",
                                                              "expires_at": "bad"})})
    assert bad.status_code == 422 and bad.json()["code"] == "invalid_license"
    assert (await client.get(_BASE + "/system/license", headers=admin)).json()["edition"] == "community"

    up = await client.post(_BASE + "/system/license", headers=admin, json={"license_code": b64})
    assert up.status_code == 200, up.text
    b = up.json()
    assert b["edition"] == "enterprise" and b["licensed"] is True and b["has_license"] is True
    assert b["corporation"] == "示例公司" and b["expires_at"] == "2099-12-31"
    assert b["features"]["mock"] is False and b["features"]["reviews"] is True

    # system_info 反映已存授权
    info = await client.get(_BASE + "/system/info", headers=admin)
    assert info.json()["edition"] == "enterprise" and info.json()["license_enforced"] is False
    detail = await client.get(_BASE + "/system/license/detail", headers=admin)
    assert detail.status_code == 200 and detail.json()["serial_no"] == "SN-001"

    # 重置回社区版
    reset = await client.post(_BASE + "/system/license/reset", headers=admin, json={})
    assert reset.status_code == 200 and reset.json()["edition"] == "community"
    assert (await client.get(_BASE + "/system/info", headers=admin)).json()["edition"] == "community"


# ══════════ 2. 配额管理 ══════════
async def test_workspace_quota_extended_reset_delete(client, make_user, session) -> None:
    _, admin = await make_user("root", admin=True)
    _, ws_admin_h = await make_user("wsadmin")
    org = await _org(client, admin)
    ws = await _ws(client, admin, org)
    ws2 = await _ws(client, admin, org, name="另一空间")
    await _ws_member(client, admin, ws, "wsadmin", "WORKSPACE_ADMIN")

    # 扩展字段：并发/时长/VUM/资源池/默认
    r = await client.post(_BASE + "/system/workspaces/quota/update", headers=admin, json={
        "workspace_id": ws, "max_threads": 50, "duration": 600,
        "vum_total": 1000.5, "resource_pool": ["pool-a", "pool-b"],
        "limits": {"api": 5}})
    assert r.status_code == 200, r.text
    b = r.json()
    assert b["max_threads"] == 50 and b["duration"] == 600 and b["vum_total"] == 1000.5
    assert b["resource_pool"] == ["pool-a", "pool-b"] and b["use_default"] is False
    from app.modules.iam.models import WorkspaceQuota as _WQ
    session.expire_all()
    _r = (await session.execute(select(_WQ).where(_WQ.workspace_id == ws))).scalar_one()
    # VUM 已用不得大于总量
    bad = await client.post(_BASE + "/system/workspaces/quota/update", headers=admin,
                            json={"workspace_id": ws, "vum_used": 2000})
    assert bad.status_code == 400 and bad.json()["code"] == "bad_request", bad.text
    ok = await client.post(_BASE + "/system/workspaces/quota/update", headers=admin,
                           json={"workspace_id": ws, "vum_used": 10, "hard_enforce": True})
    assert ok.status_code == 200 and ok.json()["vum_used"] == 10

    # 重置：清偏离 + 回落默认，保留 vum_used 与 hard_enforce
    reset = await client.post(_BASE + "/system/workspaces/quota/reset", headers=ws_admin_h,
                              json={"workspace_id": ws})
    assert reset.status_code == 200, reset.text
    rb = reset.json()
    assert rb["use_default"] is True and rb["limits"]["api"] is None
    assert rb["max_threads"] is None and rb["resource_pool"] == []
    assert rb["vum_used"] == 10 and rb["hard_enforce"] is True

    # 删除：保留 vum_used 重新落一行使用默认；硬拦截回落 False
    d = await client.post(_BASE + "/system/workspaces/quota/delete", headers=ws_admin_h,
                          json={"workspace_id": ws})
    assert d.status_code == 200 and d.json()["ok"] is True
    after = (await client.post(_BASE + "/system/workspaces/quota/get", headers=admin,
                               json={"workspace_id": ws})).json()
    assert after["vum_used"] == 10 and after["use_default"] is True
    assert after["hard_enforce"] is False and after["limits"]["api"] is None

    # 另一空间管理员不能操作本空间
    _, other_admin = await make_user("wsadmin2")
    await _ws_member(client, admin, ws2, "wsadmin2", "WORKSPACE_ADMIN")
    assert (await client.post(_BASE + "/system/workspaces/quota/delete", headers=other_admin,
                              json={"workspace_id": ws})).status_code == 403

    # 平台默认扩展字段
    du = await client.post(_BASE + "/system/quota/defaults/update", headers=admin,
                           json={"max_threads": 20, "duration": 120, "vum_total": 100,
                                 "resource_pool": ["pool-x"]})
    assert du.status_code == 200, du.text
    assert du.json()["max_threads"] == 20 and du.json()["resource_pool"] == ["pool-x"]
    dg = await client.post(_BASE + "/system/quota/defaults/get", headers=admin, json={})
    assert dg.json()["max_threads"] == 20 and dg.json()["vum_total"] == 100
    assert set(dg.json()["enabled_modules"]) == {
        "workstation", "track", "api", "ui", "performance", "report"}


async def test_project_quota_defaults_enforcement_and_guard(client, make_user, session) -> None:
    _, admin = await make_user("root", admin=True)
    _, ws_admin_h = await make_user("wsadmin")
    _, outsider = await make_user("outsider")
    org = await _org(client, admin)
    ws = await _ws(client, admin, org)
    await _ws_member(client, admin, ws, "wsadmin", "WORKSPACE_ADMIN")
    pid = await _proj(client, admin, "项目配额项目")
    await _assign(client, admin, ws, pid)

    # 未配置项目配额：configured False，不受项目级约束
    g = await client.get(_BASE + "/system/projects/quota", headers=ws_admin_h,
                         params={"target_project_id": pid})
    assert g.status_code == 200, g.text
    assert g.json()["configured"] is False and g.json()["use_default"] is True
    # 非空间管理员/非系统管理员不可见
    assert (await client.get(_BASE + "/system/projects/quota", headers=outsider,
                             params={"target_project_id": pid})).status_code == 403
    # 空间管理员可设项目默认（仅本项目空间）
    d = await client.post(_BASE + "/system/projects/quota/default/update",
                          headers=ws_admin_h,
                          json={"workspace_id": ws, "limits": {"api": 2},
                                "enabled_modules": {"ui": False},
                                "max_threads": 5, "duration": 60, "vum_total": 50,
                                "resource_pool": ["p1"]})
    assert d.status_code == 200, d.text
    dg = await client.get(_BASE + "/system/projects/quota/default", headers=ws_admin_h,
                          params={"workspace_id": ws})
    assert dg.status_code == 200 and dg.json()["limits"]["api"] == 2
    assert dg.json()["enabled_modules"]["ui"] is False and dg.json()["max_threads"] == 5

    # 项目配额使用默认：生效值来自项目默认
    up = await client.post(_BASE + "/system/projects/quota/update", headers=ws_admin_h,
                           json={"target_project_id": pid, "use_default": True})
    assert up.status_code == 200, up.text
    ub = up.json()
    assert ub["configured"] is True and ub["use_default"] is True
    assert ub["limits"]["api"] == 2 and ub["enabled_modules"]["ui"] is False
    assert ub["max_threads"] == 5 and ub["resource_pool"] == ["p1"]

    # 硬拦截打开（空间 hard_enforce=True）：项目级 api 限额 2，先建 2 条再建第 3 条 409
    await client.post(_BASE + "/system/workspaces/quota/update", headers=admin,
                      json={"workspace_id": ws, "hard_enforce": True})
    def _api_body(name):
        return {"project_id": pid, "name": name, "method": "GET", "path": "/q/" + name,
                "request": {"method": "GET", "url": "http://127.0.0.1:9999/q",
                            "headers": [], "params": [],
                            "body": {"type": "none"}, "timeout_ms": 5000, "assertions": []}}
    for i in range(2):
        r = await client.post(_BASE + "/api-definitions", headers=admin, json=_api_body(f"甲{i}"))
        assert r.status_code == 201, r.text
    # 项目停用模块 ui：软模式告警、硬模式 409 module_disabled
    await client.post(_BASE + "/system/workspaces/quota/update", headers=admin,
                      json={"workspace_id": ws, "hard_enforce": False})
    c = await client.post(_BASE + "/system/workspaces/quota/check", headers=admin,
                          json={"target_project_id": pid, "kind": "ui", "module": "ui"})
    assert c.status_code == 200 and c.json()["warning"] and "项目配额" in c.json()["warning"]
    await client.post(_BASE + "/system/workspaces/quota/update", headers=admin,
                      json={"workspace_id": ws, "hard_enforce": True})
    c = await client.post(_BASE + "/system/workspaces/quota/check", headers=admin,
                          json={"target_project_id": pid, "kind": "ui", "module": "ui"})
    assert c.status_code == 409 and c.json()["code"] == "module_disabled"
    # 项目级 api 超限硬拦
    c = await client.post(_BASE + "/system/workspaces/quota/check", headers=admin,
                          json={"target_project_id": pid, "kind": "api"})
    assert c.status_code == 409 and c.json()["code"] == "quota_exceeded"
    assert "项目配额" in c.json()["message"]
    r = await client.post(_BASE + "/api-definitions", headers=admin, json=_api_body("丙"))
    assert r.status_code == 409 and r.json()["code"] == "quota_exceeded"

    # 关闭硬拦截：同一操作放行（不再阻断）
    await client.post(_BASE + "/system/workspaces/quota/update", headers=admin,
                      json={"workspace_id": ws, "hard_enforce": False})
    r = await client.post(_BASE + "/api-definitions", headers=admin, json=_api_body("丙"))
    assert r.status_code == 201, r.text

    # 项目自身配额覆盖：use_default=False + limits.project=0；再重置回默认
    ov = await client.post(_BASE + "/system/projects/quota/update", headers=ws_admin_h,
                           json={"target_project_id": pid, "use_default": False,
                                 "limits": {"api": 99}, "vum_total": 10, "vum_used": 5})
    assert ov.status_code == 200 and ov.json()["use_default"] is False
    assert ov.json()["limits"]["api"] == 99 and ov.json()["vum_used"] == 5
    rs = await client.post(_BASE + "/system/projects/quota/reset", headers=ws_admin_h,
                           json={"target_project_id": pid})
    assert rs.status_code == 200
    assert rs.json()["use_default"] is True and rs.json()["limits"]["api"] == 2
    assert rs.json()["vum_used"] == 5
    # 删除：保留 vum_used 并留一行 use_default
    de = await client.post(_BASE + "/system/projects/quota/delete", headers=ws_admin_h,
                           json={"target_project_id": pid})
    assert de.status_code == 200
    after = (await client.get(_BASE + "/system/projects/quota", headers=admin,
                              params={"target_project_id": pid})).json()
    assert after["use_default"] is True and after["vum_used"] == 5 and after["limits"]["api"] == 2

    # 列表
    lst = await client.get(_BASE + "/system/projects/quota/list", headers=ws_admin_h,
                           params={"workspace_id": ws})
    assert lst.status_code == 200 and [i["project_id"] for i in lst.json()["items"]] == [pid]


# ══════════ 3. 操作日志作用域 ══════════
async def test_audit_scopes_filters_and_project_channel(client, make_user, session) -> None:
    _, admin = await make_user("root", admin=True)
    u, member_h = await make_user("auduser")
    _, readonly_h = await make_user("audro")
    _, outsider = await make_user("audout")
    _, ws_admin_h = await make_user("audwsadmin")
    org = await _org(client, admin)
    ws = await _ws(client, admin, org)
    await _ws_member(client, admin, ws, "audwsadmin", "WORKSPACE_ADMIN")
    pid = await _proj(client, admin, "日志项目")
    await _assign(client, admin, ws, pid)
    await _project_member(client, admin, pid, u.id, "MEMBER")
    ro_user = (await session.execute(select(User).where(User.account == "audro"))).scalar_one()
    await _project_member(client, admin, pid, ro_user.id, "READONLY")

    # 一次真实写操作（env_create）：新行应带 project_id/workspace_id/object_type/module
    env = await client.post(_BASE + "/envs", headers=admin, json={
        "project_id": pid, "name": "预发",
        "config": {"vars": [["base_url", "http://127.0.0.1:9999"]]}})
    assert env.status_code == 201, env.text

    # 项目级日志：成员与只读成员可读（不再只限系统管理员）；非成员 403
    for h in (admin, member_h, readonly_h):
        r = await client.get(_BASE + "/audit/project", headers=h,
                             params={"project_id": pid})
        assert r.status_code == 200, r.text
        items = r.json()["items"]
        assert any(i["action"] == "env_create" for i in items)
        row = next(i for i in items if i["action"] == "env_create")
        assert row["project_id"] == pid and row["workspace_id"] == ws
        assert row["object_type"] == "env" and row["module"] == "环境配置"
        assert row["workspace_name"] == "0130空间" and row["project_name"] == "日志项目"
    assert (await client.get(_BASE + "/audit/project", headers=outsider,
                             params={"project_id": pid})).status_code == 403

    # 结构化项目日志写入通道（字段级 diff / 请求详情 / 对象跳转）
    await record_project_log(
        session, user_id=(await session.execute(select(User.id).where(
            User.account == "root"))).scalar_one(), project_id=pid,
        action="env_update", object_type="env", object_id="env-123",
        object_name="预发环境", title="更新环境预发环境",
        changes={"before": {"name": "预发"}, "after": {"name": "预发环境"}},
        request={"method": "PATCH", "path": "/envs/env-123"},
        diff={"produced": [{"kind": "env", "id": "env-123"}]})
    # 存量旧行（project_id 为 NULL，只有 target=pid）同样落在项目作用域里
    session.add(__import__("app.modules.audit.models", fromlist=["AuditLog"]).AuditLog(
        id="legacy-audit-1", ts=__import__("datetime").datetime.now(
            __import__("datetime").UTC).replace(tzinfo=None),
        user_id=None, entry="http", action="file_upload", target=pid, ok=True,
        diff={"produced": [{"kind": "file", "id": "f1"}]}))
    await session.commit()

    r = await client.get(_BASE + "/audit/project", headers=readonly_h,
                         params={"project_id": pid, "object_type": "env"})
    assert r.status_code == 200, r.text
    acts = {i["action"] for i in r.json()["items"]}
    assert "env_update" in acts and "env_create" in acts and "file_upload" not in acts
    upd = next(i for i in r.json()["items"] if i["action"] == "env_update")
    assert upd["object_id"] == "env-123" and upd["object_name"] == "预发环境"
    assert upd["changes"]["before"]["name"] == "预发"
    assert upd["request"]["method"] == "PATCH" and upd["object_link"] == "/environments"
    assert upd["diff"] == {"produced": [{"kind": "env", "id": "env-123"}]}

    # 关键字与模块过滤（含存量行按 action 前缀派生）
    r = await client.get(_BASE + "/audit/project", headers=readonly_h,
                         params={"project_id": pid, "keyword": "预发环境"})
    assert [i["action"] for i in r.json()["items"]] == ["env_update"]
    r = await client.get(_BASE + "/audit/project", headers=readonly_h,
                         params={"project_id": pid, "module": "文件管理"})
    assert {i["action"] for i in r.json()["items"]} == {"file_upload"}
    legacy = r.json()["items"][0]
    assert legacy["id"] == "legacy-audit-1" and legacy["object_type"] == "file"
    assert legacy["project_id"] == pid and legacy["workspace_id"] == ws

    # 工作空间级日志：空间管理员/成员可读，外人 403；target_project_id 必须在空间内
    r = await client.get(_BASE + "/audit/workspace", headers=ws_admin_h,
                         params={"workspace_id": ws})
    assert r.status_code == 200, r.text
    assert any(i["action"] == "env_update" for i in r.json()["items"])
    r = await client.get(_BASE + "/audit/workspace", headers=ws_admin_h,
                         params={"workspace_id": ws, "target_project_id": pid,
                                 "object_type": "file"})
    assert {i["action"] for i in r.json()["items"]} == {"file_upload"}
    assert (await client.get(_BASE + "/audit/workspace", headers=outsider,
                             params={"workspace_id": ws})).status_code == 403
    other_pid = await _proj(client, admin, "别处项目")
    assert (await client.get(_BASE + "/audit/workspace", headers=ws_admin_h,
                             params={"workspace_id": ws,
                                     "target_project_id": other_pid})).status_code == 403

    # 系统级日志：仅系统管理员；可按工作空间/项目/对象类型/关键字筛
    r = await client.get(_BASE + "/audit/system", headers=admin,
                         params={"workspace_id": ws, "module": "环境配置"})
    assert r.status_code == 200, r.text
    assert {"env_create", "env_update"} <= {i["action"] for i in r.json()["items"]}
    assert (await client.get(_BASE + "/audit/system", headers=ws_admin_h)).status_code == 403
    # 旧 /audit 门不变：项目成员仍 403
    assert (await client.get(_BASE + "/audit", headers=member_h,
                             params={"project_id": pid})).status_code == 403

    # 筛选词表（任何登录用户可取）
    meta = await client.get(_BASE + "/audit/meta", headers=readonly_h)
    assert meta.status_code == 200
    assert any(x["value"] == "env" for x in meta.json()["object_types"])
    assert any(x["value"] == "环境配置" for x in meta.json()["modules"])


# ══════════ 4. 用户组与权限模型 ══════════
async def test_user_groups_scope_caps_and_project_perms(client, make_user, session) -> None:
    _, admin = await make_user("root", admin=True)
    u_alice, h_alice = await make_user("alice")
    u_bob, h_bob = await make_user("bob")
    alice_id, bob_id = u_alice.id, u_bob.id
    _, outsider = await make_user("carol")
    org = await _org(client, admin)
    ws = await _ws(client, admin, org)
    pid = await _proj(client, admin, "组权限项目")
    await _assign(client, admin, ws, pid)
    await _ws_member(client, admin, ws, "alice", "WORKSPACE_MEMBER")
    await _ws_member(client, admin, ws, "bob", "WORKSPACE_ADMIN")

    # SYSTEM 组：仅系统管理员可管；普通用户 403
    r = await client.post(_BASE + "/system/user-groups", headers=admin,
                          json={"name": "平台运维组", "type": "SYSTEM",
                                "perms": ["system:user:read"]})
    assert r.status_code == 201, r.text
    sg_id = r.json()["id"]
    assert (await client.post(_BASE + "/system/user-groups", headers=h_bob,
                              json={"name": "越权组", "type": "SYSTEM"})).status_code == 403
    # 全局受保护组不可删（先建后改 is_global）
    r = await client.post(_BASE + "/system/user-groups/update", headers=admin,
                          json={"group_id": sg_id, "is_global": True})
    assert r.status_code == 200 and r.json()["is_global"] is True
    r = await client.post(_BASE + "/system/user-groups/delete", headers=admin,
                          json={"group_id": sg_id})
    assert r.status_code == 409 and r.json()["code"] == "group_global_protected"

    # WORKSPACE 组：仅允许空间 cap 白名单；非成员不能进组；持 cap 后可管成员
    r = await client.post(_BASE + "/system/user-groups", headers=h_bob,
                          json={"name": "成员管理员", "type": "WORKSPACE", "scope_id": ws,
                                "perms": ["system:workspace:member:manage"]})
    assert r.status_code == 201, r.text
    wg_id = r.json()["id"]
    bad_perm = await client.post(_BASE + "/system/user-groups", headers=h_bob,
                                 json={"name": "非法位", "type": "WORKSPACE",
                                       "scope_id": ws, "perms": ["project:update"]})
    assert bad_perm.status_code == 422
    # 组员必须先空间成员
    out_join = await client.post(_BASE + "/system/user-groups/members/set", headers=h_bob,
                                 json={"group_id": wg_id, "account": "carol"})
    assert out_join.status_code == 409 and out_join.json()["code"] == "not_workspace_member"
    r = await client.post(_BASE + "/system/user-groups/members/set", headers=h_bob,
                          json={"group_id": wg_id, "account": "alice", "source_id": "manual"})
    assert r.status_code == 200, r.text
    assert r.json()["account"] == "alice" and r.json()["source_id"] == "manual"
    # alice 原本是普通成员（无管理权）→ 组 cap 让她能加成员
    _, dave = await make_user("dave")
    r = await client.post(_BASE + "/system/workspaces/members/set", headers=h_alice,
                          json={"workspace_id": ws, "account": "dave",
                                "role_code": "WORKSPACE_MEMBER"})
    assert r.status_code == 200, r.text
    # 但不能管配额/改空间（不同 cap）
    assert (await client.post(_BASE + "/system/workspaces/update", headers=h_alice,
                              json={"workspace_id": ws, "name": "改不动"})).status_code == 403
    cat = await client.get(_BASE + "/system/user-groups/permission-catalog", headers=h_bob,
                           params={"group_type": "WORKSPACE"})
    assert cat.status_code == 200
    assert {p["key"] for p in cat.json()["perms"]} >= {"system:workspace:member:manage"}

    # 组列表：非管理员必须给作用域
    assert (await client.get(_BASE + "/system/user-groups", headers=h_alice)).status_code == 403
    lst = await client.get(_BASE + "/system/user-groups", headers=h_alice,
                           params={"group_type": "WORKSPACE", "scope_id": ws})
    assert lst.status_code == 200 and [g["name"] for g in lst.json()["items"]] == ["成员管理员"]

    # 项目用户组：权限位禁止 system:/auth: 前缀
    r = await client.post(_BASE + "/project-user-groups", headers=admin, json={
        "project_id": pid, "name": "项目成员管理",
        "perms": ["project:member:manage"]})
    assert r.status_code == 201, r.text
    pg_id = r.json()["id"]
    bad = await client.post(_BASE + "/project-user-groups", headers=admin, json={
        "project_id": pid, "name": "越权项目组", "perms": ["system:user:read"]})
    assert bad.status_code == 422
    # 非项目成员不能看/建项目组
    assert (await client.get(_BASE + "/project-user-groups", headers=outsider,
                             params={"project_id": pid})).status_code == 403

    # READONLY 成员初始不能管成员；加入项目组后可以，移出后又不可以（多组并集生效）
    await _project_member(client, admin, pid, alice_id, "READONLY")
    u_ro_user, _ = await make_user("ro")
    ro_id = u_ro_user.id
    r = await _project_member(client, admin, pid, ro_id, "MEMBER",
                              group_ids=[pg_id])
    assert r["group_ids"] == [pg_id] and r["groups"][0]["name"] == "项目成员管理"
    # alice (READONLY) 通过组获得 project:member:manage：可改 u_ro 角色
    r = await client.post(_BASE + "/project-user-groups/members/set", headers=admin,
                          json={"project_id": pid, "group_id": pg_id,
                                "user_id": str(alice_id)})
    assert r.status_code == 200, r.text
    r = await client.put(_BASE + f"/projects/{pid}/members/{ro_id}", headers=h_alice,
                         json={"role_code": "READONLY"})
    assert r.status_code == 200, r.text
    # 成员列表带出邮箱/电话/组标签
    mems = (await client.get(_BASE + f"/projects/{pid}/members", headers=admin)).json()["items"]
    alice_row = next(m for m in mems if m["account"] == "alice")
    assert alice_row["group_ids"] == [pg_id]
    # 移出组后权限立刻消失
    r = await client.post(_BASE + "/project-user-groups/members/remove", headers=admin,
                          json={"project_id": pid, "group_id": pg_id,
                                "user_id": str(alice_id)})
    assert r.status_code == 200
    r = await client.put(_BASE + f"/projects/{pid}/members/{ro_id}", headers=h_alice,
                         json={"role_code": "MEMBER"})
    assert r.status_code == 403
    # 成员组归属查询/整体替换
    r = await client.post(_BASE + "/project-user-groups/member-groups", headers=admin,
                          json={"project_id": pid, "user_id": str(alice_id),
                                "group_ids": [pg_id]})
    assert r.status_code == 200 and r.json()["group_ids"] == [pg_id]
    g = await client.get(_BASE + "/project-user-groups/member-groups", headers=admin,
                         params={"project_id": pid, "user_id": str(alice_id)})
    assert g.status_code == 200 and g.json()["groups"][0]["id"] == pg_id
    # 删项目组后组员关系清空
    r = await client.post(_BASE + "/project-user-groups/delete", headers=admin,
                          json={"project_id": pid, "group_id": pg_id})
    assert r.status_code == 200


# ══════════ 5. P1：用户 / 工作空间成员 / 系统参数 / 认证源 / 个人中心 ══════════
async def test_users_phone_delete_and_group_assignment(client, make_user, session) -> None:
    _, admin = await make_user("root", admin=True)
    _, outsider = await make_user("plain")
    created = await _new_user(client, admin, "phoneuser", phone="13800000000")
    assert created["phone"] == "13800000000"
    uid = created["id"]
    # 更新手机号（空串清除）
    r = await client.patch(_BASE + f"/system/users/{uid}", headers=admin,
                           json={"user_id": uid, "phone": "13900000000"})
    assert r.status_code == 200 and r.json()["phone"] == "13900000000"
    r = await client.patch(_BASE + f"/system/users/{uid}", headers=admin,
                           json={"user_id": uid, "phone": ""})
    assert r.status_code == 200 and r.json()["phone"] is None

    # 建系统组并分配；scope 约束：空间组要求已是空间成员
    _, alice = await make_user("alice")
    org = await _org(client, admin)
    ws = await _ws(client, admin, org)
    sg = (await client.post(_BASE + "/system/user-groups", headers=admin,
                            json={"name": "管理员组", "type": "SYSTEM",
                                  "perms": ["system:user:read"]})).json()
    wg = (await client.post(_BASE + "/system/user-groups", headers=admin,
                            json={"name": "空间组", "type": "WORKSPACE", "scope_id": ws,
                                  "perms": ["system:workspace:read"]})).json()
    r = await client.post(_BASE + f"/system/users/{uid}/groups", headers=admin,
                          json={"user_id": uid, "group_ids": [sg["id"], wg["id"]]})
    assert r.status_code == 409 and r.json()["code"] == "not_in_group_scope"
    r = await client.post(_BASE + f"/system/users/{uid}/groups", headers=admin,
                          json={"user_id": uid, "group_ids": [sg["id"]]})
    assert r.status_code == 200, r.text
    assert r.json()["group_ids"] == [sg["id"]]
    got = await client.get(_BASE + f"/system/users/{uid}/groups", headers=admin)
    assert got.status_code == 200 and got.json()["items"][0]["type"] == "SYSTEM"
    # 批量加入：合法/已存在/非法逐条记账
    await _ws_member(client, admin, ws, "phoneuser", "WORKSPACE_MEMBER")
    b = await client.post(_BASE + "/system/users/groups/batch-add", headers=admin,
                          json={"user_ids": [uid, "missing-user"],
                                "group_ids": [sg["id"], wg["id"]]})
    assert b.status_code == 200, b.text
    bb = b.json()
    assert bb["added"] == 1 and bb["skipped"] == 1 and len(bb["failures"]) == 2
    # D1440：列表接口批量带出用户组归属（UserOut.groups）——MS 用户表「用户组」列的真数据源；
    # 必须是列表自带（不是逐用户 GET），顺序同 /groups：type,name。
    listed = (await client.get(_BASE + "/system/users", headers=admin,
                               params={"size": 200})).json()["items"]
    row = next(u for u in listed if u["id"] == uid)
    assert [g["name"] for g in row["groups"]] == ["管理员组", "空间组"], row["groups"]
    assert [g["type"] for g in row["groups"]] == ["SYSTEM", "WORKSPACE"]
    # 没被加过组的账号在列表里是空数组（前端据此画「—」），不是缺键。
    assert all(u["groups"] == [] for u in listed if u["id"] != uid), \
        [(u["account"], u["groups"]) for u in listed if u["id"] != uid]
    # 非管理员不做不了
    assert (await client.get(_BASE + f"/system/users/{uid}/groups",
                             headers=outsider)).status_code == 403

    # 删除：不能删自己；普通用户删除后成员/组关系清空
    root_id = str((await session.execute(select(User.id).where(
        User.account == "root"))).scalar_one())
    del_self = await client.post(_BASE + f"/system/users/{root_id}/delete", headers=admin,
                                 json={"user_id": root_id})
    assert del_self.status_code == 400 and del_self.json()["code"] == "invalid_input"
    # 最后一个可用管理员不可删（另建一个 admin，删掉后只剩 root？这里直接验证普通用户删除）
    uid2 = (await _new_user(client, admin, "todelete"))["id"]
    r = await client.post(_BASE + f"/system/users/{uid2}/delete", headers=admin,
                          json={"user_id": uid2})
    assert r.status_code == 200 and r.json()["ok"] is True
    remaining = (await client.get(_BASE + "/system/users", headers=admin,
                                  params={"size": 200})).json()["items"]
    assert uid2 not in [u["id"] for u in remaining]
    from app.modules.iam.models import UserGroupMember, WorkspaceMember
    assert (await session.execute(select(UserGroupMember).where(
        UserGroupMember.user_id == uid2))).first() is None
    assert (await session.execute(select(WorkspaceMember).where(
        WorkspaceMember.user_id == uid2))).first() is None


async def test_workspace_member_fields_and_batch(client, make_user) -> None:
    _, admin = await make_user("root", admin=True)
    org = await _org(client, admin)
    ws = await _ws(client, admin, org)
    await _new_user(client, admin, "m1", phone="13800000001")
    await _new_user(client, admin, "m2", phone="13800000002")
    wg = (await client.post(_BASE + "/system/user-groups", headers=admin,
                            json={"name": "空间成员组", "type": "WORKSPACE", "scope_id": ws,
                                  "perms": ["system:workspace:read"]})).json()
    r = await client.post(_BASE + "/system/workspaces/members/batch-set", headers=admin,
                          json={"workspace_id": ws, "accounts": ["m1", "m2", "nobody"],
                                "role_code": "WORKSPACE_MEMBER",
                                "group_ids": [wg["id"]]})
    assert r.status_code == 200, r.text
    b = r.json()
    assert b["created"] == 2 and len(b["items"]) == 2
    assert len(b["failures"]) == 1 and b["failures"][0]["account"] == "nobody"
    assert b["items"][0]["groups"][0]["name"] == "空间成员组"
    assert b["items"][0]["phone"] in ("13800000001", "13800000002")
    # 列表带 email/phone/groups
    lst = (await client.post(_BASE + "/system/workspaces/members/query", headers=admin,
                             json={"workspace_id": ws})).json()["items"]
    m1 = next(i for i in lst if i["account"] == "m1")
    assert m1["phone"] == "13800000001" and m1["group_ids"] == [wg["id"]]
    # 单成员设置也能改组归属（[] = 清空）
    r = await client.post(_BASE + "/system/workspaces/members/set", headers=admin,
                          json={"workspace_id": ws, "account": "m1",
                                "role_code": "WORKSPACE_MEMBER", "group_ids": []})
    assert r.status_code == 200 and r.json()["group_ids"] == []
    # 批量移出（含不存在的 uid 记 not_member；最后一管理员保护：root 是唯一管理员）
    from app.modules.iam.models import WorkspaceMember
    ids = {i["account"]: i["user_id"] for i in lst}
    root_row = next(i for i in lst if i["account"] == "root")
    bad = await client.post(_BASE + "/system/workspaces/members/batch-remove", headers=admin,
                            json={"workspace_id": ws, "user_ids": [root_row["user_id"]]})
    assert bad.status_code == 409 and bad.json()["code"] == "last_workspace_admin"
    r = await client.post(_BASE + "/system/workspaces/members/batch-remove", headers=admin,
                          json={"workspace_id": ws,
                                "user_ids": [ids["m1"], ids["m2"], "ghost"]})
    assert r.status_code == 200, r.text
    assert set(r.json()["removed"]) == {ids["m1"], ids["m2"]}
    assert r.json()["not_member"] == ["ghost"]


async def test_system_modules_display_smtp_and_test(client, make_user, monkeypatch) -> None:
    _, admin = await make_user("root", admin=True)
    _, plain = await make_user("plain")
    # 模块开关：默认六模块全开；停用 api 只存显式 False；未知模块 422
    r = await client.get(_BASE + "/system/modules", headers=admin)
    assert r.status_code == 200
    assert r.json()["modules"] == {"workstation": True, "track": True, "api": True,
                                   "ui": True, "performance": True, "report": True}
    r = await client.put(_BASE + "/system/modules", headers=admin,
                         json={"modules": {"api": False}})
    assert r.status_code == 200 and r.json()["modules"]["api"] is False
    assert (await client.put(_BASE + "/system/modules", headers=admin,
                             json={"modules": {"nope": False}})).status_code == 422
    assert (await client.get(_BASE + "/system/modules", headers=plain)).status_code == 403
    r = await client.put(_BASE + "/system/modules", headers=admin,
                         json={"modules": {"api": True}})
    assert r.json()["modules"]["api"] is True

    # 显示品牌：默认值；部分更新；非法主题色 422
    d = await client.get(_BASE + "/system/display", headers=admin)
    assert d.status_code == 200 and d.json()["theme_style"] == "theme-default"
    assert d.json()["sys_title"] == ""
    d = await client.put(_BASE + "/system/display", headers=admin, json={
        "sys_title": "内部测试平台", "theme_style": "theme-customize",
        "theme_color": "#112233", "css": "body{color:#333}"})
    assert d.status_code == 200, d.text
    assert d.json()["sys_title"] == "内部测试平台" and d.json()["theme_color"] == "#112233"
    # 局部更新不动其它字段；非法色 422 不落库
    d = await client.put(_BASE + "/system/display", headers=admin,
                         json={"page_title": "首页标题"})
    assert d.json()["sys_title"] == "内部测试平台" and d.json()["page_title"] == "首页标题"
    bad = await client.put(_BASE + "/system/display", headers=admin,
                           json={"theme_color": "red"})
    assert bad.status_code == 422
    assert (await client.put(_BASE + "/system/display", headers=plain,
                             json={"sys_title": "越权"})).status_code == 403

    # 全局邮件：口令加密不回显；SSL/TLS 互斥；测试连接走可注入的 _smtp_probe
    s = await client.get(_BASE + "/system/smtp-config", headers=admin)
    assert s.status_code == 200 and s.json()["has_password"] is False
    s = await client.put(_BASE + "/system/smtp-config", headers=admin, json={
        "host": "smtp.example.com", "port": 587, "account": "bot@example.com",
        "password": "s3cret-pass", "from_addr": "bot@example.com",
        "recipient": "qa@example.com", "tls": True, "ssl": False})
    assert s.status_code == 200, s.text
    sb = s.json()
    assert sb["has_password"] is True
    assert sb["password_hint"] and "s3cret-pass" not in str(sb["password_hint"])
    assert "s3cret-pass" not in s.text and "password" not in sb
    bad = await client.put(_BASE + "/system/smtp-config", headers=admin,
                           json={"ssl": True, "tls": True})
    assert bad.status_code == 422 and bad.json()["code"] == "invalid_smtp_config"
    # 密码 None 保留
    s = await client.put(_BASE + "/system/smtp-config", headers=admin,
                         json={"host": "smtp2.example.com"})
    assert s.json()["has_password"] is True and s.json()["host"] == "smtp2.example.com"

    captured: dict = {}

    def fake_probe(cfg, send_test):
        captured["cfg"] = dict(cfg)
        captured["send_test"] = send_test
        return platform_services.schemas.SmtpTestOut(
            ok=True, message="测试邮件已发送至 " + cfg["recipient"], sent_to=cfg["recipient"])

    monkeypatch.setattr(platform_services, "_smtp_probe", fake_probe)
    t = await client.post(_BASE + "/system/smtp-test", headers=admin,
                          json={"send_test": True})
    assert t.status_code == 200, t.text
    assert t.json()["ok"] is True and t.json()["sent_to"] == "qa@example.com"
    assert captured["cfg"]["host"] == "smtp2.example.com"
    assert captured["cfg"]["password"] == "s3cret-pass"  # 用已存口令（解密后）探测
    assert "s3cret-pass" not in t.text
    # 只连接不发信：不要求收件人也可
    t2 = await client.post(_BASE + "/system/smtp-test", headers=admin,
                           json={"send_test": False, "recipient": ""})
    assert t2.status_code == 200 and captured["send_test"] is False
    # 缺 host 422（先清空再测）
    await client.put(_BASE + "/system/smtp-config", headers=admin, json={"host": ""})
    miss = await client.post(_BASE + "/system/smtp-test", headers=admin, json={})
    assert miss.status_code == 422 and miss.json()["code"] == "bad_smtp_config"


async def test_auth_provider_test_connect_and_login(client, make_user, monkeypatch) -> None:
    _, admin = await make_user("root", admin=True)
    _, plain = await make_user("plain")
    # 建 LDAP 提供者（口令加密落库）
    r = await client.post(_BASE + "/system/auth-providers", headers=admin, json={
        "provider_type": "ldap", "name": "企业 LDAP", "enabled": True,
        "login_entry_enabled": True,
        "config": {"url": "ldap://ldap.example.com", "manager_password": "ldap-secret"}})
    assert r.status_code == 201, r.text

    seen: dict = {}

    async def fake_tcp(host, port, timeout):
        seen["tcp"] = (host, port, timeout)

    monkeypatch.setattr(auth_services, "_probe_tcp", fake_tcp)
    r = await client.post(_BASE + "/system/auth-providers/ldap/test-connect", headers=admin,
                          json={"provider_type": "ldap"})
    assert r.status_code == 200, r.text
    assert r.json()["ok"] is True and r.json()["target"] == "ldap.example.com:389"
    assert seen["tcp"] == ("ldap.example.com", 389, auth_services.PROBE_TIMEOUT_SECONDS)
    assert "ldap-secret" not in r.text
    # 未保存 config 覆盖（打码占位保留旧密文；新 url 生效）
    r = await client.post(_BASE + "/system/auth-providers/ldap/test-connect", headers=admin,
                          json={"provider_type": "ldap",
                                "config": {"url": "ldaps://ldap2.example.com:636",
                                           "manager_password": "****cret"}})
    assert r.json()["target"] == "ldap2.example.com:636"
    # 普通用户 403；缺 url 422
    assert (await client.post(_BASE + "/system/auth-providers/ldap/test-connect",
                              headers=plain, json={"provider_type": "ldap"})).status_code == 403
    bad = await client.post(_BASE + "/system/auth-providers/cas/test-connect", headers=admin,
                            json={"provider_type": "cas", "config": {}})
    assert bad.status_code == 422

    async def fake_http(url, timeout):
        seen["http"] = (url, timeout)
        return 200

    monkeypatch.setattr(auth_services, "_probe_http", fake_http)
    r = await client.post(_BASE + "/system/auth-providers/cas/test-connect", headers=admin,
                          json={"provider_type": "cas",
                                "config": {"server_url": "https://cas.example.com"}})
    assert r.status_code == 200 and r.json()["ok"] is True and r.json()["status"] == 200
    assert seen["http"][0] == "https://cas.example.com"

    # 测试登录：占位适配器如实返回未通过；绝不回显口令；未知类型 422
    r = await client.post(_BASE + "/system/auth-providers/ldap/test-login", headers=admin,
                          json={"provider_type": "ldap", "account": "alice",
                                "password": "pw-123456"})
    assert r.status_code == 200, r.text
    assert r.json()["ok"] is False and r.json()["user"] is None
    assert "pw-123456" not in r.text and "ldap-secret" not in r.text
    bad = await client.post(_BASE + "/system/auth-providers/nope/test-login", headers=admin,
                            json={"provider_type": "nope", "account": "a", "password": "b"})
    assert bad.status_code == 422


async def test_personal_phone_and_api_key_status(client, make_user) -> None:
    _, h = await make_user("meuser")
    p = await client.get(_BASE + "/personal/profile", headers=h)
    assert p.status_code == 200 and p.json()["phone"] is None
    p = await client.patch(_BASE + "/personal/profile", headers=h,
                           json={"phone": "13700000000"})
    assert p.status_code == 200 and p.json()["phone"] == "13700000000"
    p = await client.patch(_BASE + "/personal/profile", headers=h, json={"phone": ""})
    assert p.json()["phone"] is None

    created = await client.post(_BASE + "/personal/api-keys", headers=h, json={"name": "CI"})
    assert created.status_code == 201, created.text
    body = created.json()
    key, kid = body["key"], body["id"]
    assert body["status"] == "active" and body["active"] is True
    assert body["key_display"] == body["prefix"] + "..."
    lst = (await client.get(_BASE + "/personal/api-keys", headers=h)).json()["items"]
    assert lst[0]["status"] == "active" and "key" not in lst[0] and "key_hash" not in lst[0]

    # 禁用 → 用该 key 请求 401；再启用 → 200；状态可重复设置幂等
    r = await client.post(_BASE + f"/personal/api-keys/{kid}/status", headers=h,
                          json={"key_id": kid, "enabled": False})
    assert r.status_code == 200 and r.json()["status"] == "disabled"
    assert r.json()["active"] is False and r.json()["disabled_at"]
    assert (await client.get(_BASE + "/personal/profile",
                             headers={"Authorization": "Bearer " + key})).status_code == 401
    r = await client.post(_BASE + f"/personal/api-keys/{kid}/status", headers=h,
                          json={"key_id": kid, "enabled": True})
    assert r.status_code == 200 and r.json()["status"] == "active" and r.json()["disabled_at"] is None
    assert (await client.get(_BASE + "/personal/profile",
                             headers={"Authorization": "Bearer " + key})).status_code == 200

    # 吊销后不可再启停；别人的 key 404
    await client.post(_BASE + f"/personal/api-keys/{kid}/revoke", headers=h,
                      json={"key_id": kid})
    r = await client.post(_BASE + f"/personal/api-keys/{kid}/status", headers=h,
                          json={"key_id": kid, "enabled": True})
    assert r.status_code == 409 and r.json()["code"] == "revoked"
    _, ho = await make_user("other")
    c2 = (await client.post(_BASE + "/personal/api-keys", headers=ho, json={"name": "O"})).json()
    r = await client.post(_BASE + f"/personal/api-keys/{c2['id']}/status", headers=h,
                          json={"key_id": c2["id"], "enabled": False})
    assert r.status_code == 404
