"""T5 @service 装饰器与注册表（金线核心：一处标注五路同生）。"""
from __future__ import annotations

import pytest
from pydantic import BaseModel, Field

from app.core.registry import REGISTRY, ToolSpec
from app.core.service import ServiceCtx, service


class SampleIn(BaseModel):
    project_id: str
    name: str = Field(min_length=2, max_length=50)
    count: int = Field(ge=1, le=10)


class SampleOut(BaseModel):
    echo: str
    doubled: int


@service(
    perm="sample:thing:create",
    effect="write",
    name="_t5_sample_create",
    description="样例写服务（测试专用）",
    http={"method": "POST", "path": "/_t5/sample", "tags": ["_t5"], "status": 201},
)
async def sample_create(payload: SampleIn, ctx: ServiceCtx) -> SampleOut:
    assert ctx.entry in ("http", "agent", "schedule")
    return SampleOut(echo=payload.name, doubled=payload.count * 2)


@service(
    perm="sample:thing:read",
    effect="read",
    name="_t5_sample_read",
    description="样例读服务（隐藏于 http）",
    http=None,
)
async def sample_read(payload: SampleIn, ctx: ServiceCtx) -> SampleOut:
    return SampleOut(echo="read", doubled=0)


def test_json_schema_from_pydantic() -> None:
    spec = REGISTRY.get("_t5_sample_create")
    assert spec is not None
    js = spec.json_schema
    assert js["properties"]["name"].get("minLength") == 2
    assert js["properties"]["count"].get("minimum") == 1
    assert set(js["required"]) >= {"project_id", "name"}
    assert spec.effect == "write" and spec.perm == "sample:thing:create"


def test_duplicate_registration_raises() -> None:
    with pytest.raises(RuntimeError):
        REGISTRY.register(
            ToolSpec(
                name="_t5_sample_create", description="dup", json_schema={}, perm="x:y:read",
                effect="read", handler=sample_create, model=SampleIn, tool=True, resident=False, http=None,
            )
        )


def test_perm_points_collected() -> None:
    pts = REGISTRY.perm_points()
    assert {"sample:thing:create", "sample:thing:read"} <= pts


def test_list_tools_filters_by_perms() -> None:
    from app.modules.iam.roles import match_perm

    def visible(perms: set[str]) -> set[str]:
        return {t.name for t in REGISTRY.list_tools(perms)}

    # READONLY（*:read）只见读工具
    ro = {"*:read"}
    vis = visible(ro)
    assert "_t5_sample_read" in vis and "_t5_sample_create" not in vis
    # 管理员全见
    assert {"_t5_sample_read", "_t5_sample_create"} <= visible({"*"})
    assert match_perm({"*:read"}, "sample:thing:read") is True


async def test_http_route_created_and_perm_enforced(client, make_user) -> None:
    # 系统管理员：路由存在且可通
    _, h_root = await make_user("t5root", admin=True)
    r = await client.post("/api/v1/_t5/sample", json={"project_id": "p1", "name": "ab", "count": 3}, headers=h_root)
    assert r.status_code == 201, r.text
    assert r.json() == {"echo": "ab", "doubled": 6}

    # 非成员/不存在项目 → 数据权限门 403 forbidden（与不存在项目同码同文案）
    _, h_plain = await make_user("t5plain")
    r2 = await client.post("/api/v1/_t5/sample", json={"project_id": "p1", "name": "ab", "count": 3}, headers=h_plain)
    assert r2.status_code == 403
    assert r2.json()["code"] == "forbidden"

    # 成员但权限点不足（READONLY 无写权限）→ 403 insufficient_permission
    _, h_boss = await make_user("t5boss")
    pr = await client.post("/api/v1/projects", json={"name": "t5proj"}, headers=h_boss)
    pid = pr.json()["id"]
    await client.put(f"/api/v1/projects/{pid}/members/{u_plain_id(h_plain)}", json={"role_code": "READONLY"},
                     headers=h_boss) if False else None
    member = await make_user_named(client, h_boss, pid, "t5ro", "READONLY")
    r2b = await client.post("/api/v1/_t5/sample", json={"project_id": pid, "name": "ab", "count": 3}, headers=member)
    assert r2b.status_code == 403, r2b.text
    assert r2b.json()["code"] == "insufficient_permission"

    # 非法 payload → 422 validation_failed
    r3 = await client.post("/api/v1/_t5/sample", json={"project_id": "p1", "name": "a", "count": 99}, headers=h_root)
    assert r3.status_code == 422
    assert r3.json()["code"] == "validation_failed"


async def make_user_named(client, boss_headers, pid, account, role):
    """造用户并加为项目成员，返回其 headers。"""
    from app.core.security import create_access_token, hash_password
    from app.modules.iam.models import User
    from app.core.db import get_sessionmaker

    async with get_sessionmaker()() as s:
        u = User(account=account, name=account, password_hash=hash_password("Passw0rd!"), status="active")
        s.add(u)
        await s.commit()
        uid = u.id
    r = await client.put(f"/api/v1/projects/{pid}/members/{uid}", json={"role_code": role}, headers=boss_headers)
    assert r.status_code == 200, r.text
    return {"Authorization": "Bearer " + create_access_token(uid)}


def test_build_router_registered_on_app(client) -> None:
    app = client._transport.app  # type: ignore[attr-defined]
    paths = set(app.openapi()["paths"].keys())
    assert "/api/v1/_t5/sample" in paths


async def test_sync_perm_points(session) -> None:
    from sqlalchemy import select

    from app.modules.iam.models import PermPoint
    from app.modules.iam.registry_sync import sync_perm_points

    await sync_perm_points(session)
    codes = {r.code for r in (await session.execute(select(PermPoint))).scalars().all()}
    assert {"sample:thing:create", "sample:thing:read"} <= codes
    await sync_perm_points(session)  # 幂等
