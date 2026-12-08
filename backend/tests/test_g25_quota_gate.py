"""G25 配额门 / G10 归档门的**创建入口接线**（api 域这一腿）。

`test_g1_quota.py` 钉的是判定本身（check_quota 软/硬、偏离值、模块开关），
`test_g2_project_lifecycle.py:169` 钉的是归档门自己的形状。两边都不碰"接线"这一环——
而缺的正是它：`workspace_quota_check` 注册了却只有 iam 自己两处调用，配额页能把接口数
上限改成 3、接口照样能建到第 300 条；`ensure_project_writable` 更是全仓零生产调用点。
一个能设、能显示、但不拦任何东西的控件，就是计划 D10 说的假门。

所以这里打的是真请求：建项目 → 归档进空间 → 把限额调到打不住 → 再建接口，看它到底
建不建得出来。导入腿（`api-import-commit`，一次能落几百行的那条绕门路线）在配套文件
`test_g25_import_gate.py`——拆两个文件是为了跟着两发提交走，每一发都当场测试全绿。
"""
from __future__ import annotations

REQ = {
    "method": "GET",
    "url": "http://127.0.0.1:9999/order/1",
    "headers": [],
    "params": [],
    "body": {"type": "none"},
    "timeout_ms": 5000,
    "assertions": [],
}


async def _org(client, admin, code="g25o") -> str:
    r = await client.post("/api/v1/system/orgs", headers=admin, json={"name": "配额组织", "code": code})
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _ws(client, admin, org_id, name="配额空间") -> str:
    r = await client.post("/api/v1/system/workspaces", headers=admin,
                          json={"org_id": org_id, "name": name})
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _project_in_ws(client, admin, owner, ws_id, name) -> str:
    """以普通项目负责人身份建项目并归档进空间。

    项目由 owner 自己建（create_project 当场把创建人加成 PROJECT_ADMIN，
    project_services.py:151）——用 admin 建再补成员，测的就是另一条授权路径了。
    归档进空间是必须的：配额按「项目所属空间」定位，没归档的项目不受约束。
    """
    r = await client.post("/api/v1/projects", headers=owner, json={"name": name})
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    r = await client.post("/api/v1/system/workspaces/projects/assign", headers=admin,
                          json={"workspace_id": ws_id, "target_project_id": pid})
    assert r.status_code == 200, r.text
    return pid


async def _quota(client, admin, ws_id, body) -> dict:
    r = await client.post("/api/v1/system/workspaces/quota/update", headers=admin,
                          json={"workspace_id": ws_id, **body})
    assert r.status_code == 200, r.text
    return r.json()


async def _mk_api(client, h, pid, name) -> tuple[int, dict]:
    r = await client.post("/api/v1/api-definitions", headers=h, json={
        "project_id": pid, "name": name, "method": "GET", "path": "/q/" + name, "request": REQ})
    return r.status_code, r.json()


async def test_api_quota_soft_then_hard_blocks_create(client, make_user) -> None:
    """主句：配额超限「软模式建得出来、硬模式建不出来」，且 409 文案是人话。"""
    _, admin = await make_user("g25root", admin=True)
    _, h = await make_user("g25boss")
    ws = await _ws(client, admin, await _org(client, admin))
    pid = await _project_in_ws(client, admin, h, ws, "配额下的项目")

    # 软模式（默认没配额行 = hard_enforce False）：限额 1，先建一条占住，再建第二条照样过
    await _quota(client, admin, ws, {"limits": {"api": 1}})
    code, body = await _mk_api(client, h, pid, "接口甲")
    assert code == 201, body
    code, body = await _mk_api(client, h, pid, "接口乙")
    assert code == 201, f"软模式不该阻断，却回了 {code}：{body}"

    # 打开硬拦截 → 第二条（用量 1 + 本次 1 > 上限 1）409，文案能直接给用户看
    await _quota(client, admin, ws, {"hard_enforce": True})
    code, body = await _mk_api(client, h, pid, "接口丙")
    assert code == 409 and body["code"] == "quota_exceeded", f"{code} {body}"
    assert "接口数" in body["message"] and "上限 1" in body["message"], body["message"]

    # 关掉硬拦截 → 同一操作立刻放行（开关逐空间、即时生效，不用重登）
    await _quota(client, admin, ws, {"hard_enforce": False})
    code, body = await _mk_api(client, h, pid, "接口丙")
    assert code == 201, f"关掉硬拦截后仍被拦：{code} {body}"


async def test_api_module_switch_blocks_create(client, make_user) -> None:
    """模块开关与计数配额是两道不同的东西：停用「接口测试」也要拦得住创建。"""
    _, admin = await make_user("g25root2", admin=True)
    _, h = await make_user("g25boss2")
    ws = await _ws(client, admin, await _org(client, admin, code="g25o2"))
    pid = await _project_in_ws(client, admin, h, ws, "停用模块下的项目")

    await _quota(client, admin, ws, {"enabled_modules": {"api": False}})
    code, body = await _mk_api(client, h, pid, "停用后建接口")
    assert code == 201, f"软模式停用模块不该阻断：{code} {body}"

    await _quota(client, admin, ws, {"hard_enforce": True})
    code, body = await _mk_api(client, h, pid, "停用后建接口2")
    assert code == 409 and body["code"] == "module_disabled", f"{code} {body}"
    assert "接口测试" in body["message"]


async def test_archived_project_blocks_api_create(client, make_user) -> None:
    """归档门（G10）在同一位置成对生效，且**两道门同时撞上时归档优先**。

    限额 0 + 硬拦截让配额从头就是超限的（`_count_in_workspace` 只按 workspace_id 数，
    不看 archived——归档不会让用量回落，所以"同时撞上"是能构造的真状态，下面用
    quota/check 当场证明它确实同时成立）。此时创建接口报的必须是 403 project_archived
    而不是 409：归档项目里根本不该计数，让用户去"找管理员调配额"是误导——
    调配额也解不开，只有解除归档才行。
    """
    _, admin = await make_user("g25root4", admin=True)
    _, h = await make_user("g25boss4")
    ws = await _ws(client, admin, await _org(client, admin, code="g25o4"))
    pid = await _project_in_ws(client, admin, h, ws, "要归档的项目")
    await _quota(client, admin, ws, {"limits": {"api": 0}, "hard_enforce": True})

    r = await client.patch(f"/api/v1/projects/{pid}", headers=h, json={"archived": True})
    assert r.status_code == 200 and r.json()["archived"] is True, r.text

    # 归档状态下配额依旧超限（= 两道门此刻都热）。限额 0 与"有没有归档"无关，
    # 所以这是一个能构造的真状态，不是靠注释声明的顺序。
    # quota/check 在硬模式本来就抛 409——那一声 409 就是"配额门也热"的证据。
    r = await client.post("/api/v1/system/workspaces/quota/check", headers=admin,
                          json={"target_project_id": pid, "kind": "api"})
    assert r.status_code == 409 and r.json()["code"] == "quota_exceeded", r.text

    code, body = await _mk_api(client, h, pid, "归档里建接口")
    assert code == 403 and body["code"] == "project_archived", f"归档门必须抢在配额门前：{code} {body}"

    # 读路径一律照旧（归档 = 只读浏览可以）
    r = await client.get("/api/v1/api-definitions", params={"project_id": pid}, headers=h)
    assert r.status_code == 200

    # 解除归档 → 配额门接管（还是那个超限空间，报错换成配额口径；也排除
    # 「归档门一拦就把后面的门短路掉了、其实从没接过」这类半瘫）
    r = await client.patch(f"/api/v1/projects/{pid}", headers=h, json={"archived": False})
    assert r.status_code == 200
    code, body = await _mk_api(client, h, pid, "解除归档后建接口")
    assert code == 409 and body["code"] == "quota_exceeded", f"{code} {body}"


async def test_quota_gate_helper_passes_when_unscoped(session) -> None:
    """shared/quota_gate 自己的边界：不挂项目放行、注册表缺项时炸而不是静默放行。"""
    import pytest

    from app.core.registry import REGISTRY
    from app.core.service import ServiceCtx
    from app.shared.quota_gate import quota_gate

    ctx = ServiceCtx(entry="http", user_id="u-gate", db=session, perms={"*"})
    await quota_gate(ctx, None, kind="api")            # 不挂项目的服务不归本门管
    await quota_gate(ctx, "", kind="api")              # 空串同理
    # 查无此项目 → check_quota 反查不到空间 → 放行（存在性门是调用方的）
    await quota_gate(ctx, "00000000-0000-0000-0000-000000000000", kind="api")

    # 注册表缺项时必须炸：这道门一旦因为 main 漏注册而静默消失，宁可 500 也不要
    # "看起来核过了其实没核"。ServiceRegistry 没有公开的删除口（删除本就不是运行期
    # 动作），所以这里直接动内部字典、finally 原样放回。
    spec = REGISTRY.get("workspace_quota_check")
    assert spec is not None
    REGISTRY._tools.pop("workspace_quota_check")
    try:
        with pytest.raises(AssertionError):
            await quota_gate(ctx, "00000000-0000-0000-0000-000000000000", kind="api")
    finally:
        REGISTRY.register(spec)

    # kind 是必填且 min_length=1：空串在投影口就被 Pydantic 拒掉，不会被当成「不核」
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        spec.model.model_validate({"target_project_id": "p", "kind": ""})
