"""缺口④：公共用例库条目就地编辑 / 从库移除（PATCH/DELETE /public-cases/{item_id}）。

真实语义守卫：
- 写门 = 库归属项目（_assert_owner）：读到库不等于能写，跨项目一律 403（与库级写同构）。
- 快照可改内容列，来源追踪列（source_project_id/source_case_id/added_by）改不了。
- 三态哨兵：不带 = 不改、带值 = 改、带 null/[] = 清空（与 functional 更新同口径）。
- 从库移除只删快照，已复制到各项目的 functional_case 不受影响。
- MEMBER 角色带 -*:delete deny：归属项目成员也删不掉（真边界在角色位 + 归属判定双门）。
"""
from __future__ import annotations

# 本模块由 @service 注册路由；测试导入即 registration（main.py 的共享接线不在本文件职责内）。
import app.modules.publiccase.services  # noqa: F401

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _case(client, h, pid: str, name: str, **kw) -> dict:
    r = await client.post(_BASE + "/functional-cases",
                          json={"project_id": pid, "name": name, **kw}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _lib(client, h, pid: str, name: str, visibility: str = "public") -> dict:
    r = await client.post(_BASE + "/public-libraries", json={
        "project_id": pid, "name": name, "visibility": visibility,
    }, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _add(client, h, pid: str, lib_id: str, case_id: str) -> dict:
    r = await client.post(_BASE + f"/public-libraries/{lib_id}/items",
                          json={"project_id": pid, "library_id": lib_id, "case_id": case_id}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _member(session, pid: str, account: str, role: str) -> dict:
    """造一个项目成员（非系统管理员），返回其鉴权头。"""
    from app.core.security import create_access_token, hash_password
    from app.modules.iam.models import ProjectMember, User

    u = User(account=account, name=account, password_hash=hash_password("Passw0rd!"),
             is_system_admin=False, status="active")
    session.add(u)
    await session.commit()
    session.add(ProjectMember(project_id=pid, user_id=u.id, role_code=role))
    await session.commit()
    return {"Authorization": "Bearer " + create_access_token(u.id)}


# ══════════ 1. 就地编辑 ══════════
async def test_item_update_edits_snapshot_and_guards_source(client, make_user) -> None:
    _, h = await make_user("gap4edit", admin=True)
    p1 = await _proj(client, h, "缺口4归属")
    src = await _case(client, h, p1, "登录成功", priority="P0",
                      description="原始描述", precondition="已有账号",
                      steps=[{"desc": "点登录", "expected": "进首页"}],
                      remark="冒烟", case_status="underway", tags=["回归", "核心"])
    lib = await _lib(client, h, p1, "回归公共库")
    item = await _add(client, h, p1, lib["id"], src["id"])

    # 全字段就地编辑：内容列全改，来源追踪列原样。
    upd = await client.patch(_BASE + f"/public-cases/{item['id']}", json={
        "project_id": p1,
        "case_name": "登录成功（改）",
        "priority": "P1",
        "description": "新描述", "description_set": True,
        "precondition": "新前置", "precondition_set": True,
        "steps": [{"desc": "点登录按钮", "expected": "跳到首页"}],
        "remark": "回归用", "remark_set": True,
        "case_status": "completed",
        "tags": ["回归", "P1验证"],
    }, headers=h)
    assert upd.status_code == 200, upd.text
    out = upd.json()
    assert out["case_name"] == "登录成功（改）"
    assert out["priority"] == "P1"
    assert out["description"] == "新描述"
    assert out["precondition"] == "新前置"
    assert out["steps"] == [{"desc": "点登录按钮", "expected": "跳到首页"}]
    assert out["remark"] == "回归用"
    assert out["case_status"] == "completed"
    assert out["tags"] == ["回归", "P1验证"]
    # 来源追踪列不可改（快照的出处是真话）。
    assert out["source_project_id"] == p1 and out["source_case_id"] == src["id"]
    assert out["added_by"] == item["added_by"]

    # 落库复读一致（不是只改了内存对象）。
    items = await client.get(_BASE + f"/public-libraries/{lib['id']}/items",
                             params={"project_id": p1}, headers=h)
    assert items.json()["items"][0]["case_name"] == "登录成功（改）"


async def test_item_update_partial_and_clear_sentinels(client, make_user) -> None:
    """三态哨兵：不带 = 不改、带值 = 改、带 null/[] = 清空。"""
    _, h = await make_user("gap4sentinel", admin=True)
    p1 = await _proj(client, h, "缺口4哨兵")
    src = await _case(client, h, p1, "用例A", priority="P2", description="描述",
                      precondition="前置", steps=[{"desc": "步骤1", "expected": "结果1"}],
                      remark="备注", case_status="prepare", tags=["标签1"])
    lib = await _lib(client, h, p1, "哨兵库")
    item = await _add(client, h, p1, lib["id"], src["id"])

    # 只改名字：其余字段全不动。
    r1 = await client.patch(_BASE + f"/public-cases/{item['id']}", json={
        "project_id": p1, "case_name": "只改名",
    }, headers=h)
    assert r1.status_code == 200, r1.text
    assert r1.json()["case_name"] == "只改名"
    assert r1.json()["priority"] == "P2" and r1.json()["description"] == "描述"
    assert r1.json()["steps"] == [{"desc": "步骤1", "expected": "结果1"}]

    # 带 null + _set=True = 清空描述/前置/备注；steps=[] = 清空步骤；tags=[] = 清空标签。
    r2 = await client.patch(_BASE + f"/public-cases/{item['id']}", json={
        "project_id": p1, "description": None, "description_set": True,
        "precondition": None, "precondition_set": True,
        "remark": None, "remark_set": True,
        "steps": [], "tags": [],
    }, headers=h)
    assert r2.status_code == 200, r2.text
    assert r2.json()["description"] is None
    assert r2.json()["precondition"] is None
    assert r2.json()["remark"] is None
    assert r2.json()["steps"] == []
    assert r2.json()["tags"] == []
    # 名字还是上一步改的（没带 = 不改）。
    assert r2.json()["case_name"] == "只改名"


async def test_item_update_validates_priority_and_status(client, make_user) -> None:
    """优先级/用例状态走白名单正则：词表外的值 422，不入库。"""
    _, h = await make_user("gap4valid", admin=True)
    p1 = await _proj(client, h, "缺口4校验")
    src = await _case(client, h, p1, "校验用例")
    lib = await _lib(client, h, p1, "校验库")
    item = await _add(client, h, p1, lib["id"], src["id"])

    bad_pri = await client.patch(_BASE + f"/public-cases/{item['id']}", json={
        "project_id": p1, "priority": "P9",
    }, headers=h)
    assert bad_pri.status_code == 422 and bad_pri.json()["code"] == "validation_failed"
    bad_st = await client.patch(_BASE + f"/public-cases/{item['id']}", json={
        "project_id": p1, "case_status": "done",
    }, headers=h)
    assert bad_st.status_code == 422 and bad_st.json()["code"] == "validation_failed"
    # 词表内的值放行。
    ok = await client.patch(_BASE + f"/public-cases/{item['id']}", json={
        "project_id": p1, "priority": "P3", "case_status": "underway",
    }, headers=h)
    assert ok.status_code == 200 and ok.json()["priority"] == "P3"
    assert ok.json()["case_status"] == "underway"


# ══════════ 2. 从库移除 ══════════
async def test_item_remove_only_deletes_snapshot(client, make_user) -> None:
    """移除只删快照；已复制到项目的用例不受影响；条目数随之减。"""
    _, h = await make_user("gap4remove", admin=True)
    p1 = await _proj(client, h, "缺口4移除归属")
    p2 = await _proj(client, h, "缺口4移除目标")
    src = await _case(client, h, p1, "将被移除的用例")
    lib = await _lib(client, h, p1, "移除库")
    item = await _add(client, h, p1, lib["id"], src["id"])
    cp = await client.post(_BASE + f"/public-cases/{item['id']}/copy",
                           json={"project_id": p2, "item_id": item["id"]}, headers=h)
    assert cp.status_code == 201, cp.text

    removed = await client.request("DELETE", _BASE + f"/public-cases/{item['id']}",
                                   json={"project_id": p1, "item_id": item["id"]}, headers=h)
    assert removed.status_code == 200 and removed.json()["ok"] is True

    # 条目列表少了一条；再编辑/再删都按不存在处理。
    items = await client.get(_BASE + f"/public-libraries/{lib['id']}/items",
                             params={"project_id": p1}, headers=h)
    assert items.json()["total"] == 0
    again = await client.patch(_BASE + f"/public-cases/{item['id']}", json={
        "project_id": p1, "case_name": "幽灵",
    }, headers=h)
    assert again.status_code == 404 and again.json()["code"] == "not_found"

    # 已复制到 p2 的用例不受影响（快照移除不追悔已发生的复制）。
    copied = await client.get(_BASE + f"/functional-cases/{cp.json()['case_id']}",
                              params={"project_id": p2}, headers=h)
    assert copied.status_code == 200 and copied.json()["name"] == "将被移除的用例"


# ══════════ 3. 归属门 + 角色位 ══════════
async def test_item_write_requires_owner_project(client, make_user) -> None:
    """读到库 ≠ 能写：非归属项目（哪怕 public 库可读）编辑/移除一律 403。"""
    _, h = await make_user("gap4owner", admin=True)
    p1 = await _proj(client, h, "缺口4门归属")
    p2 = await _proj(client, h, "缺口4门外人")
    src = await _case(client, h, p1, "门用例")
    lib = await _lib(client, h, p1, "门库", "public")
    item = await _add(client, h, p1, lib["id"], src["id"])

    # p2 能读到条目（public 全项目可读），但写不了。
    readable = await client.get(_BASE + f"/public-libraries/{lib['id']}/items",
                                params={"project_id": p2}, headers=h)
    assert readable.status_code == 200 and readable.json()["total"] == 1
    upd = await client.patch(_BASE + f"/public-cases/{item['id']}", json={
        "project_id": p2, "case_name": "偷改",
    }, headers=h)
    assert upd.status_code == 403 and upd.json()["code"] == "forbidden"
    rm = await client.request("DELETE", _BASE + f"/public-cases/{item['id']}",
                              json={"project_id": p2, "item_id": item["id"]}, headers=h)
    assert rm.status_code == 403 and rm.json()["code"] == "forbidden"


async def test_member_role_cannot_delete_item(session, client, make_user) -> None:
    """MEMBER 角色带 -*:delete deny：归属项目成员也删不掉条目（角色位与归属双门）。"""
    _, h = await make_user("gap4member", admin=True)
    p1 = await _proj(client, h, "缺口4角色")
    src = await _case(client, h, p1, "角色用例")
    lib = await _lib(client, h, p1, "角色库")
    item = await _add(client, h, p1, lib["id"], src["id"])
    mh = await _member(session, p1, "gap4mem", "MEMBER")

    # MEMBER 能编辑（item:update 不在 deny 列）。
    upd = await client.patch(_BASE + f"/public-cases/{item['id']}", json={
        "project_id": p1, "case_name": "成员改名",
    }, headers=mh)
    assert upd.status_code == 200, upd.text
    # MEMBER 删不掉（-*:delete 命中 publiccase:item:delete）。
    rm = await client.request("DELETE", _BASE + f"/public-cases/{item['id']}",
                              json={"project_id": p1, "item_id": item["id"]}, headers=mh)
    assert rm.status_code == 403 and rm.json()["code"] == "insufficient_permission"


async def test_item_edit_not_found(client, make_user) -> None:
    """编辑/移除不存在的条目：404，与库级写同码。"""
    _, h = await make_user("gap4nf", admin=True)
    p1 = await _proj(client, h, "缺口4不存在")
    ghost = await client.patch(_BASE + "/public-cases/ghost-id", json={
        "project_id": p1, "case_name": "幽灵",
    }, headers=h)
    assert ghost.status_code == 404 and ghost.json()["code"] == "not_found"
    ghost2 = await client.request("DELETE", _BASE + "/public-cases/ghost-id",
                                  json={"project_id": p1, "item_id": "ghost-id"}, headers=h)
    assert ghost2.status_code == 404 and ghost2.json()["code"] == "not_found"