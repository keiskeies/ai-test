"""T8 api_definition：金线全形（@service + 域模型 + produced 协议 + 乐观锁）。"""
from __future__ import annotations

REQ = {
    "method": "GET",
    "url": "http://127.0.0.1:9999/order/1",
    "headers": [["X-Tenant", "t1"]],
    "params": [["lang", "zh"]],
    "body": {"type": "none"},
    "timeout_ms": 5000,
    "assertions": [{"type": "status_code", "expected": 200}],
}


async def _setup(client, make_user, name="apiprog"):
    _, h = await make_user(name)
    r = await client.post("/api/v1/projects", json={"name": name + "_proj"}, headers=h)
    return h, r.json()["id"]


async def test_api_def_crud_http(client, make_user) -> None:
    h, pid = await _setup(client, make_user)
    r = await client.post("/api/v1/api-definitions", json={
        "project_id": pid, "name": "查询订单", "method": "GET", "path": "/order/{id}", "request": REQ}, headers=h)
    assert r.status_code == 201, r.text
    body = r.json()
    did = body["id"]
    assert body["status"] == "complete" and body["version"] == 1
    assert body["produced"] == [{"kind": "api_definition", "id": did, "name": "查询订单", "link": "/api/definition/" + did}]

    r2 = await client.get("/api/v1/api-definitions", params={"project_id": pid}, headers=h)
    assert r2.status_code == 200 and [x["id"] for x in r2.json()["items"]] == [did]

    r3 = await client.get("/api/v1/api-definitions/" + did, params={"project_id": pid}, headers=h)
    assert r3.status_code == 200 and r3.json()["name"] == "查询订单"

    r4 = await client.patch("/api/v1/api-definitions/" + did, json={
        "project_id": pid, "name": "查询订单V2", "request": REQ, "version": 1}, headers=h)
    assert r4.status_code == 200, r4.text
    assert r4.json()["version"] == 2


async def test_invalid_request_object(client, make_user) -> None:
    """§7.1：json 体 content 必须为合法 JSON 文本。"""
    h, pid = await _setup(client, make_user, "apiprog2")
    bad = dict(REQ)
    bad["body"] = {"type": "json", "content": "{不是json"}
    r = await client.post("/api/v1/api-definitions", json={
        "project_id": pid, "name": "坏接口", "method": "POST", "path": "/x", "request": bad}, headers=h)
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "validation_failed"


async def test_optimistic_lock_conflict(client, make_user) -> None:
    h, pid = await _setup(client, make_user, "apiprog3")
    r = await client.post("/api/v1/api-definitions", json={
        "project_id": pid, "name": "锁", "method": "GET", "path": "/l", "request": REQ}, headers=h)
    did = r.json()["id"]
    await client.patch("/api/v1/api-definitions/" + did, json={"project_id": pid, "name": "v2", "version": 1}, headers=h)
    r2 = await client.patch("/api/v1/api-definitions/" + did, json={"project_id": pid, "name": "v2again", "version": 1}, headers=h)
    assert r2.status_code == 409 and r2.json()["code"] == "conflict"


async def test_via_dispatcher_produced_and_audit(client, make_user, session) -> None:
    from sqlalchemy import select

    from app.core.service import ServiceCtx
    from app.modules.agent.dispatcher import ToolDispatcher
    from app.modules.audit.models import AuditLog

    h, pid = await _setup(client, make_user, "apiprog4")
    me = (await client.get("/api/v1/auth/me", headers=h)).json()
    ctx = ServiceCtx(entry="agent", user_id=me["id"], perms={"*"}, db=session)
    disp = ToolDispatcher(session)
    r = await disp.call("api_definition_create", {
        "project_id": pid, "name": "agent建接口", "method": "GET", "path": "/a", "request": REQ}, ctx, mode="FULL", grants=set())
    assert r.ok is True, r.error
    assert len(r.produced) == 1 and r.produced[0]["kind"] == "api_definition"
    rows = (await session.execute(select(AuditLog).where(AuditLog.action == "api_definition_create"))).scalars().all()
    assert len(rows) == 1 and rows[0].ok and "produced" in (rows[0].diff or {})


async def test_registry_visibility_shape(client) -> None:
    from app.core.registry import REGISTRY
    from app.modules.iam.roles import match_perm

    spec = REGISTRY.get("api_definition_create")
    assert spec is not None and spec.tool is True and spec.effect == "write"
    assert match_perm({"*:read"}, "api:def:read") and not match_perm({"*:read"}, "api:def:create")


async def test_http_entry_audit(client, make_user, session) -> None:
    """判据 1 五路之审计：HTTP 写操作落 audit_log(entry=http)，GET 不落。"""
    from sqlalchemy import select

    from app.modules.audit.models import AuditLog

    _, h = await make_user("auditboss")
    r = await client.post("/api/v1/projects", json={"name": "auditproj"}, headers=h)
    pid = r.json()["id"]
    r2 = await client.post("/api/v1/api-definitions", json={
        "project_id": pid, "name": "审计接口", "method": "GET", "path": "/a", "request": REQ}, headers=h)
    assert r2.status_code == 201, r2.text
    # 越权写也落（ok=False）；只读 GET 不落
    _, h_outsider = await make_user("auditout")
    r3 = await client.post("/api/v1/api-definitions", json={
        "project_id": pid, "name": "y", "method": "GET", "path": "/b", "request": REQ}, headers=h_outsider)
    assert r3.status_code == 403, r3.text
    await client.get("/api/v1/api-definitions", params={"project_id": pid}, headers=h)

    rows = (await session.execute(select(AuditLog).where(AuditLog.entry == "http"))).scalars().all()
    ok_rows = [a for a in rows if a.action == "api_definition_create" and a.ok]
    bad_rows = [a for a in rows if a.action == "api_definition_create" and not a.ok]
    assert len(ok_rows) == 1 and ok_rows[0].user_id is not None
    assert len(bad_rows) == 1 and bad_rows[0].diff and "error" in bad_rows[0].diff
    assert not any(a.action.startswith("api_definition_list") for a in rows)  # 只读不审计
