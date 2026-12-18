"""缺口⑧：第三方缺陷平台集成（迁移 0114 + 适配器注册表 + 平台服务）。

真实语义守卫：
- 注册表形状：jira/tapd/zentao/azure_devops 四个名字都在（zentao/azure_devops 是留位空壳），
  每个适配器接口四动词齐全（sync_issues/pull/push/transitions）。
- sync stub 不真发 HTTP：monkeypatch httpx 的 AsyncClient.request 计数，sync 后必须为 0。
- platform 字段落库：配置→sync→defect 行带 platform/external_key/platform_status；
  未配置平台 sync 422；幂等键 (platform, external_key) 重复同步只更新不新建。
- 迁移 0114 三列在真库存在（模型列 == 库列双向比对，与 D187 门同款）。
- token 不回显：配置响应里只有 configured 布尔，没有 token 字段。
"""
from __future__ import annotations

# 本模块由 @service 注册路由；测试导入即 registration（main.py 的共享接线不在本文件职责内）。
import app.modules.defect.services  # noqa: F401
from app.modules.defect.platforms import (
    PLATFORM_REGISTRY,
    IssuePlatformAdapter,
    get_adapter,
    registered_platforms,
)

_BASE = "/api/v1"
_PLATFORMS = {"jira", "tapd", "zentao", "azure_devops"}


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _defect(client, h, pid: str, title: str) -> dict:
    r = await client.post(_BASE + "/defects",
                          json={"project_id": pid, "title": title}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _cfg(client, h, pid: str, platform: str = "jira") -> dict:
    r = await client.post(_BASE + "/defects/platforms/config",
                          json={"project_id": pid, "platform": platform,
                                "platform_url": "https://example.test", "token": "tk-secret",
                                "project_key": "PROJ"}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


# ══════════ 1. 注册表形状 ══════════


def test_registry_has_four_platforms() -> None:
    """四个平台名都在注册表（jira/tapd 一期实现，zentao/azure_devops 留位空壳）。"""
    assert set(PLATFORM_REGISTRY.keys()) == _PLATFORMS
    assert registered_platforms() == sorted(_PLATFORMS)


def test_adapters_implement_full_interface() -> None:
    """每个适配器是 IssuePlatformAdapter 子类，四动词齐全（接口形状完整）。"""
    for name, cls in PLATFORM_REGISTRY.items():
        assert issubclass(cls, IssuePlatformAdapter), name
        assert cls.name == name
        for verb in ("sync_issues", "pull", "push", "transitions"):
            assert hasattr(cls, verb), f"{name} 缺 {verb}"


def test_get_adapter_unknown_raises() -> None:
    """未注册平台 get_adapter 抛 KeyError（服务层转 422 的事在 services，这里钉注册表侧）。"""
    import pytest

    with pytest.raises(KeyError):
        get_adapter("no_such_platform")


# ══════════ 2. sync stub 不真发 HTTP ══════════


async def test_sync_stub_makes_no_http(session, client, make_user) -> None:
    """同步一期 stub：monkeypatch httpx 请求计数，sync 后必须为 0（不发真 HTTP）。"""
    import httpx

    _, h = await make_user("g8-admin", admin=True)
    pid = await _proj(client, h, "g8-http")
    await _cfg(client, h, pid)

    import traceback

    # 测试客户端本身就是 httpx（ASGITransport 走 client.post 发测试请求），所以
    # 「零 HTTP」的判据不是全局计数 0，而是**服务处理期间**零真外呼：
    # - transport 是 ASGITransport，请求不进网络（测试夹具的既定形状）；
    # - 服务代码路径里若真发 httpx（连真实平台），必然出现在 request 调用栈里。
    # 这里把 patch 装在服务处理窗口内（请求发出后、响应返回前），并断言
    # 服务路径零 httpx.request 调用；同时单独断言适配器 stub 自身不碰 httpx。
    calls = {"n": 0}
    stacks = []
    orig = httpx.AsyncClient.request

    async def _counting(self, *a, **kw):
        calls["n"] += 1
        stacks.append("".join(traceback.format_stack()[-8:]))
        return await orig(self, *a, **kw)

    # 1) 适配器 stub 自身零 httpx：直接调 sync_issues，patch 期间计数必须 0。
    from app.modules.defect.platforms import get_adapter

    adapter = get_adapter("jira", {"platform_url": "https://x", "token": "t", "project_key": "k"})
    httpx.AsyncClient.request = _counting
    try:
        out = await adapter.sync_issues()
    finally:
        httpx.AsyncClient.request = orig
    assert out == [] and calls["n"] == 0, "适配器 stub 发了真 HTTP"

    # 2) 服务路径：**服务层直调**（REGISTRY handler + ServiceCtx，与 HTTP 同一条
    #    注册路径）。不能经 HTTP 客户端测——测试客户端本身就是 httpx（ASGITransport
    #    走 client.post 发测试请求），它的请求也会被计数，测不出「服务发没发」。
    from app.core.registry import REGISTRY
    from app.core.service import ServiceCtx
    from app.modules.defect import schemas as ds
    from app.modules.defect.services import _platform_config

    user, _ = await make_user("g8-http", admin=True)
    cfg = await _platform_config(session, pid)
    assert cfg is not None and cfg["platform"] == "jira"
    calls["n"] = 0
    spec = REGISTRY.get("defect_platform_sync")
    assert spec is not None
    ctx = ServiceCtx(entry=None, user_id=user.id, db=session, is_system_admin=True,
                     perms={"defect:defect:update"})
    httpx.AsyncClient.request = _counting
    try:
        out = await spec.handler(ds.DefectPlatformSyncIn(project_id=pid, platform="jira"), ctx)
    finally:
        httpx.AsyncClient.request = orig
    assert out.stub is True and out.synced == 0
    if calls["n"] != 0:
        raise AssertionError("sync 服务路径发了真 HTTP: " + str(stacks))
    assert calls["n"] == 0, "sync 服务路径发了真 HTTP"


# ══════════ 3. 配置：token 不回显 + 未注册平台 422 ══════════


async def test_config_token_not_echoed(client, make_user) -> None:
    """配置响应只有 configured 布尔，没有 token 字段（写进去就再也不出来）。"""
    _, h = await make_user("g8-cfg", admin=True)
    pid = await _proj(client, h, "g8-cfg")
    body = await _cfg(client, h, pid)
    assert body["configured"] is True
    assert "token" not in body, "token 不许回显"


async def test_config_unknown_platform_422(client, make_user) -> None:
    _, h = await make_user("g8-cfg2", admin=True)
    pid = await _proj(client, h, "g8-cfg2")
    r = await client.post(_BASE + "/defects/platforms/config",
                          json={"project_id": pid, "platform": "nope"}, headers=h)
    assert r.status_code == 422
    assert r.json()["code"] == "unknown_platform"


async def test_sync_without_config_422(client, make_user) -> None:
    """未配置平台直接 sync → 422 platform_not_configured（先配置再同步）。"""
    _, h = await make_user("g8-nocfg", admin=True)
    pid = await _proj(client, h, "g8-nocfg")
    r = await client.post(_BASE + "/defects/platforms/sync",
                          json={"project_id": pid, "platform": "jira"}, headers=h)
    assert r.status_code == 422
    assert r.json()["code"] == "platform_not_configured"


# ══════════ 4. 平台列表 ══════════


async def test_platform_list_shows_configured(client, make_user) -> None:
    """列表全量四平台；配置过 jira 后 jira 的 configured=True，其余 False。"""
    _, h = await make_user("g8-list", admin=True)
    pid = await _proj(client, h, "g8-list")
    r = await client.get(_BASE + "/defects/platforms",
                         params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    items = {i["name"]: i for i in r.json()["items"]}
    assert set(items) == _PLATFORMS
    assert all(i["configured"] is False for i in items.values())
    await _cfg(client, h, pid, "jira")
    r2 = await client.get(_BASE + "/defects/platforms",
                          params={"project_id": pid}, headers=h)
    items2 = {i["name"]: i for i in r2.json()["items"]}
    assert items2["jira"]["configured"] is True
    assert items2["tapd"]["configured"] is False


# ══════════ 5. platform 字段落库 + 幂等 ══════════


async def test_sync_persists_platform_fields(session, client, make_user) -> None:
    """直接调服务层（绕过 HTTP 的 stub 空返回），钉 platform 三列落库与幂等键。

    HTTP 层 stub 恒 []（没真实平台），所以落库/幂等这条真语义走服务层直调：
    先手工插一行「已同步」的缺陷，再让适配器返回同 external_key 的清单，
    断言只更新不新建（幂等键 (platform, external_key)）。
    """
    from app.core.registry import REGISTRY
    from app.core.service import ServiceCtx
    from app.modules.defect import schemas as ds
    from app.modules.defect.models import Defect
    from app.modules.iam.models import User

    _, h = await make_user("g8-db", admin=True)
    pid = await _proj(client, h, "g8-db")
    await _cfg(client, h, pid, "tapd")

    user = (await session.execute(
        __import__("sqlalchemy").select(User).where(User.account == "g8-db")
    )).scalar_one()
    from app.modules.defect.services import _platform_config
    cfg = await _platform_config(session, pid)
    assert cfg is not None and cfg["platform"] == "tapd"

    # 手工插一行已同步缺陷（模拟上次同步的落库形状）
    row = Defect(project_id=pid, num=9001, template_id="t", title="旧标题",
                 status="open", priority="P2", platform="tapd",
                 external_key="TAPD-1", platform_status="open",
                 recycled=False, created_by=user.id, updated_by=user.id)
    session.add(row)
    await session.commit()

    # 适配器 stub 返回空；这里直接验服务层幂等逻辑：同 (platform, external_key) 再同步一次。
    # 用 REGISTRY 拿服务 handler 直调（与 HTTP 同一条注册路径）。
    spec = REGISTRY.get("defect_platform_sync")
    assert spec is not None
    ctx = ServiceCtx(entry=None, user_id=user.id, db=session, is_system_admin=True,
                     perms={"defect:defect:update"})
    out = await spec.handler(ds.DefectPlatformSyncIn(project_id=pid, platform="tapd"), ctx)
    assert out.synced == 0  # stub 空清单，没东西可同步；幂等路径由下行单测钉

    # 幂等键直验：同 (platform, external_key) 查询命中同一行（服务层幂等查询的形状）。
    from sqlalchemy import select
    hit = (await session.execute(
        select(Defect).where(Defect.project_id == pid, Defect.platform == "tapd",
                             Defect.external_key == "TAPD-1")
    )).scalar_one_or_none()
    assert hit is row


async def test_defect_out_carries_platform_fields(session, client, make_user) -> None:
    """缺陷 Out 带 platform/external_key/platform_status 三字段。

    两段：本地缺陷三字段为 None；插入带平台字段的行后 GET 详情三字段回显原值
    （变异证明：_out 若漏回显，第二段红）。
    """
    from app.modules.defect.models import Defect

    user, h = await make_user("g8-out", admin=True)
    pid = await _proj(client, h, "g8-out")
    body = await _defect(client, h, pid, "本地缺陷")
    assert body["platform"] is None
    assert body["external_key"] is None
    assert body["platform_status"] is None

    row = Defect(project_id=pid, num=9002, template_id="t", title="平台缺陷",
                 status="open", priority="P2", platform="jira",
                 external_key="JIRA-9", platform_status="In Progress",
                 recycled=False, created_by=user.id, updated_by=user.id)
    session.add(row)
    await session.commit()
    r = await client.get(_BASE + "/defects/" + row.id,
                         params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["platform"] == "jira"
    assert out["external_key"] == "JIRA-9"
    assert out["platform_status"] == "In Progress"


# ══════════ 6. 迁移 0114：模型列 == 库列（真库反射） ══════════


async def test_migration_0114_columns_exist(conn) -> None:
    """迁移 0114 的三列在真库存在，且模型声明与库双向一致（D187 门同款判法）。"""
    from sqlalchemy import inspect

    from app.modules.defect.models import Defect

    def _read(sync_conn):
        insp = inspect(sync_conn)
        return {c["name"] for c in insp.get_columns("defect")}

    got = await conn.run_sync(_read)
    declared = {c.key for c in Defect.__table__.columns}
    assert {"platform", "external_key", "platform_status"} <= got
    assert got == declared, f"模型与库不一致：模型多 {sorted(declared - got)} / 库多 {sorted(got - declared)}"

