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
    from app.core.db import get_sessionmaker
    from app.core.security import create_access_token, hash_password
    from app.modules.iam.models import User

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


def test_every_http_service_is_routed_by_real_app(client) -> None:
    """凡是标了 http= 的服务，真 app 上就必须有这条路由——结构性钉死。

    来历：T14 的 artifact_download 写完后自测全绿，但 main.py 的 import 行留给「主线」补，
    而它的测试模块自己 import 了 artifacts，于是注册表里有、路由也建得出来，**唯独真
    app 上没有**——下载端点只活在 pytest 里。这类缺口不会让任何单测变红，只能这样兜。

    为什么不查注册表：模块没被 import 时它压根不在 REGISTRY 里，查不出「漏 import」；
    全量跑时别的测试文件又会替它 import，生产是坏的而测试是绿的。所以直接扫源码：
    app/ 下任何写了 http={ 的文件，都必须出现在 create_app 的 import 列表里。
    """
    import inspect
    from pathlib import Path

    from app import main as main_mod

    src = inspect.getsource(main_mod.create_app)
    root = Path(main_mod.__file__).parent
    offenders = []
    for f in sorted(root.rglob("*.py")):
        if "__pycache__" in f.parts:
            continue
        if "http={" not in f.read_text(encoding="utf-8"):
            continue
        mod = ".".join(f.relative_to(root.parent).with_suffix("").parts)
        if "import " + mod not in src:
            offenders.append(mod)
    assert not offenders, ("以下模块带 http 路由却没在 create_app 里 import（端点不会挂上真 app）：\n"
                           + "\n".join(offenders))

    paths = set(client._transport.app.openapi()["paths"].keys())  # type: ignore[attr-defined]
    orphans = [spec.name for spec in REGISTRY.all()
               if spec.http is not None and "/api/v1" + spec.http["path"] not in paths]
    assert not orphans, "已注册但未建路由：" + "、".join(orphans)


async def test_sync_perm_points(session) -> None:
    from sqlalchemy import select

    from app.modules.iam.models import PermPoint
    from app.modules.iam.registry_sync import sync_perm_points

    await sync_perm_points(session)
    codes = {r.code for r in (await session.execute(select(PermPoint))).scalars().all()}
    assert {"sample:thing:create", "sample:thing:read"} <= codes
    await sync_perm_points(session)  # 幂等
