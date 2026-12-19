"""G1 / 计划 6.2：工作空间配额（D9 先软后硬，quota.check() 唯一入口）。

验收口径逐条钉：
- 「超限提示可读；关闭硬拦截后不阻断」：软模式默认（无配额行 = hard_enforce False），
  超限的新增照常成功、响应带中文可读告警；
- 打开硬拦截后同一操作 409 `quota_exceeded`，文案含「已用/上限」；
- 只存偏离值：limits 只有与平台默认不同的格子；改回默认 = 从偏离表删除；
- 平台默认存 system_parameter（不建新表）；默认值 = 全不限（不编数字）；
- 词表钉死：QUOTA_KEYS 就是五格，计划 §2.2 的 并发/压测时长/VUM 无存储不实现；
- check() 是唯一入口：注册表里除 workspace_quota_check 的投影外没有第二份判定
  （check_quota 全仓唯一定义点，由源码扫描钉）。
"""
from __future__ import annotations

import re

from sqlalchemy import select

import app.modules.iam.quota_services  # noqa: F401 —— 注册进 REGISTRY（build_router 投影）
import app.modules.iam.workspace_services  # noqa: F401 —— 空间口（建空间/成员走这些路由）
from app.modules.iam.quota_services import QUOTA_KEYS, QUOTA_MODULES


async def _org(client, admin, name="组织一", code="o1") -> dict:
    r = await client.post("/api/v1/system/orgs", headers=admin,
                          json={"name": name, "code": code})
    assert r.status_code == 201, r.text
    return r.json()


async def _ws(client, admin, org_id, name="空间一") -> dict:
    r = await client.post("/api/v1/system/workspaces", headers=admin,
                          json={"org_id": org_id, "name": name})
    assert r.status_code == 201, r.text
    return r.json()


async def test_quota_defaults_are_unlimited_and_vocab_is_pinned() -> None:
    """词表与默认值口径：五格、默认全不限（None）。并发/压测时长/VUM 不在词表——
    本仓没有可信计数口径，未实现（计划 §2.2 的口径偏差已回报 leader）。"""
    assert QUOTA_KEYS == ("member", "project", "api", "performance", "resource_pool")
    for k in QUOTA_KEYS:
        assert k not in ("vum", "duration", "max_threads", "concurrency")
    from app.modules.iam.quota_services import QUOTA_DEFAULT_LIMITS

    assert set(QUOTA_DEFAULT_LIMITS) == set(QUOTA_KEYS)
    assert all(v is None for v in QUOTA_DEFAULT_LIMITS.values())  # 默认 = 不限（不编数字）
    # 0130：模块开关词表对齐 MS 六模块（workstation/track/api/ui/performance/report）。
    assert set(QUOTA_MODULES) == {"workstation", "track", "api", "ui", "performance", "report"}


async def test_quota_soft_warning_does_not_block_then_hard_blocks(client, make_user) -> None:
    """验收主句：「超限提示可读；关闭硬拦截后不阻断」。"""
    _, admin = await make_user("root", admin=True)
    org = await _org(client, admin)
    ws = await _ws(client, admin, org["id"])
    await make_user("u1")

    # 默认（没配额行）：不限，成员添加无告警
    r = await client.post("/api/v1/system/workspaces/members/set", headers=admin,
                          json={"workspace_id": ws["id"], "account": "u1",
                                "role_code": "WORKSPACE_MEMBER"})
    assert r.status_code == 200 and r.json()["quota_warning"] is None

    # 设成员数限额=1（当前已有创建者一名成员 → 已顶格），软模式（默认）
    r = await client.post("/api/v1/system/workspaces/quota/update", headers=admin,
                          json={"workspace_id": ws["id"], "limits": {"member": 1}})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["hard_enforce"] is False
    assert body["limits"]["member"] == 1
    # 只存偏离值：其余格保持默认不限，不出现在空间行的偏离里
    await make_user("u2")
    r = await client.post("/api/v1/system/workspaces/members/set", headers=admin,
                          json={"workspace_id": ws["id"], "account": "u2",
                                "role_code": "WORKSPACE_MEMBER"})
    assert r.status_code == 200  # 不阻断
    warn = r.json()["quota_warning"]
    assert warn and "成员数" in warn and "上限 1" in warn  # 可读

    # 打开硬拦截 → 同样的新增直接 409，文案可读
    r = await client.post("/api/v1/system/workspaces/quota/update", headers=admin,
                          json={"workspace_id": ws["id"], "hard_enforce": True})
    assert r.status_code == 200 and r.json()["hard_enforce"] is True
    await make_user("u3")
    r = await client.post("/api/v1/system/workspaces/members/set", headers=admin,
                          json={"workspace_id": ws["id"], "account": "u3",
                                "role_code": "WORKSPACE_MEMBER"})
    assert r.status_code == 409 and r.json()["code"] == "quota_exceeded"
    assert "成员数" in r.json()["message"] and "上限 1" in r.json()["message"]

    # 改回软：同一操作立刻放行（开关逐空间、即时生效）
    await client.post("/api/v1/system/workspaces/quota/update", headers=admin,
                      json={"workspace_id": ws["id"], "hard_enforce": False})
    r = await client.post("/api/v1/system/workspaces/members/set", headers=admin,
                          json={"workspace_id": ws["id"], "account": "u3",
                                "role_code": "WORKSPACE_MEMBER"})
    assert r.status_code == 200 and r.json()["quota_warning"]

    # get 视图：超限清单把 member 报出来，用量给实际值
    r = await client.post("/api/v1/system/workspaces/quota/get", headers=admin,
                          json={"workspace_id": ws["id"]})
    body = r.json()
    assert body["exceeded"] == ["member"]
    assert body["usage"]["member"] == 4  # root + u1 + u2 + u3
    assert body["limits"]["project"] is None  # 没设的格 = 不限


async def test_quota_stores_only_deviations_and_project_scope(client, make_user, session) -> None:
    """偏离值语义 + 项目维度的配额定位（内部口按 target_project_id 反查空间）。"""
    _, admin = await make_user("root", admin=True)
    org = await _org(client, admin)
    ws = await _ws(client, admin, org["id"])

    # 设项目数限额 = 0，再建一个项目归档进来：硬模式前先验软
    r = await client.post("/api/v1/system/workspaces/quota/update", headers=admin,
                          json={"workspace_id": ws["id"], "limits": {"project": 0}})
    assert r.status_code == 200
    proj = await client.post("/api/v1/projects", headers=admin, json={"name": "配额项目"})
    pid = proj.json()["id"]
    r = await client.post("/api/v1/system/workspaces/projects/assign", headers=admin,
                          json={"workspace_id": ws["id"], "target_project_id": pid})
    assert r.status_code == 200 and r.json()["quota_warning"]  # 软：归档成功 + 告警

    # 偏离值语义（0093 表语义：limits 只存与平台默认不同的格子）：库里空间行的
    # limits 现在应含 project=0；update 响应给的是生效值（编辑抽屉口径），不是偏离值。
    from app.modules.iam.models import WorkspaceQuota

    row = (await session.execute(
        select(WorkspaceQuota).where(WorkspaceQuota.workspace_id == ws["id"])
    )).scalar_one()
    assert row.limits == {"project": 0}
    # 把限额改回默认（不限）→ 偏离表里该格被删（不存全量快照）
    r = await client.post("/api/v1/system/workspaces/quota/update", headers=admin,
                          json={"workspace_id": ws["id"], "limits": {"project": None}})
    assert r.status_code == 200
    await session.rollback()  # 让上面的 ORM 快照失效，重读提交后的行
    row = (await session.execute(
        select(WorkspaceQuota).where(WorkspaceQuota.workspace_id == ws["id"])
    )).scalar_one()
    assert "project" not in (row.limits or {})

    # 内部口：未归档项目不受配额约束，直接放行
    r = await client.post("/api/v1/system/workspaces/quota/check", headers=admin,
                          json={"target_project_id": pid, "kind": "api"})
    assert r.status_code == 200 and r.json() == {"ok": True, "warning": None,
                                                 "exceeded": False, "usage": None,
                                                 "limit": None, "hard_enforce": False}
    # 未知 kind 也放行（不阻断没有词表的键；防将来加词表时旧调用点全线报错）
    r = await client.post("/api/v1/system/workspaces/quota/check", headers=admin,
                          json={"workspace_id": ws["id"], "kind": "vum"})
    assert r.status_code == 200 and r.json()["ok"] is True
    # 两个定位键都不给 = 用法错误
    r = await client.post("/api/v1/system/workspaces/quota/check", headers=admin,
                          json={"kind": "api"})
    assert r.status_code == 400


async def test_quota_platform_defaults_and_module_switch(client, make_user, session) -> None:
    """平台默认存 system_parameter（不建新表）；模块开关：停用 → 硬模式 409 module_disabled。"""
    _, admin = await make_user("root", admin=True)
    org = await _org(client, admin)
    ws = await _ws(client, admin, org["id"])

    r = await client.post("/api/v1/system/quota/defaults/get", headers=admin, json={})
    assert r.status_code == 200
    assert all(v is None for v in r.json()["limits"].values())
    assert all(v is True for v in r.json()["enabled_modules"].values())

    # 平台默认改成员数=9；空间没有偏离 → 生效值 = 9
    r = await client.post("/api/v1/system/quota/defaults/update", headers=admin,
                          json={"limits": {"member": 9}})
    assert r.status_code == 200 and r.json()["limits"]["member"] == 9
    r = await client.post("/api/v1/system/workspaces/quota/get", headers=admin,
                          json={"workspace_id": ws["id"]})
    assert r.json()["limits"]["member"] == 9 and r.json()["defaults"]["member"] == 9

    # 值写进 system_parameter（表名口径断言，不 import platform_ops 模型）
    row = (await session.execute(
        __import__("sqlalchemy").text(
            "SELECT value FROM system_parameter WHERE `key` = 'workspace_quota_defaults'")
    )).scalar_one()
    assert "member" in row and "9" in row

    # 空间层面停用接口测试模块：软模式放行；硬模式 check 报 module_disabled
    r = await client.post("/api/v1/system/workspaces/quota/update", headers=admin,
                          json={"workspace_id": ws["id"],
                                "enabled_modules": {"api": False}})
    assert r.status_code == 200
    assert r.json()["enabled_modules"]["api"] is False
    r = await client.post("/api/v1/system/workspaces/quota/check", headers=admin,
                          json={"workspace_id": ws["id"], "kind": "api", "module": "api"})
    assert r.status_code == 200 and r.json()["warning"] and "接口测试" in r.json()["warning"]
    await client.post("/api/v1/system/workspaces/quota/update", headers=admin,
                      json={"workspace_id": ws["id"], "hard_enforce": True})
    r = await client.post("/api/v1/system/workspaces/quota/check", headers=admin,
                          json={"workspace_id": ws["id"], "kind": "api", "module": "api"})
    assert r.status_code == 409 and r.json()["code"] == "module_disabled"


async def test_quota_authorization_boundary(client, make_user) -> None:
    """配额管理口：仅系统管理员 / 该空间 WORKSPACE_ADMIN；平台默认口仅系统管理员。"""
    _, admin = await make_user("root", admin=True)
    _, h1 = await make_user("u1")
    _, h2 = await make_user("u2")
    _, h3 = await make_user("u3")
    org = await _org(client, admin)
    ws = await _ws(client, admin, org["id"])
    other = await _ws(client, admin, org["id"], name="另一空间")
    await _ws_member(client, admin, ws["id"], "u1", "WORKSPACE_ADMIN")
    await _ws_member(client, admin, ws["id"], "u2", "WORKSPACE_MEMBER")

    r = await client.post("/api/v1/system/workspaces/quota/get", headers=h1,
                          json={"workspace_id": ws["id"]})
    assert r.status_code == 200
    r = await client.post("/api/v1/system/workspaces/quota/update", headers=h1,
                          json={"workspace_id": ws["id"], "hard_enforce": True})
    assert r.status_code == 200
    # 普通成员：管理口 403（不泄露存在性同 403）
    r = await client.post("/api/v1/system/workspaces/quota/get", headers=h2,
                          json={"workspace_id": ws["id"]})
    assert r.status_code == 403
    # 别的空间管理员：不可编辑
    await _ws_member(client, admin, other["id"], "u3", "WORKSPACE_ADMIN")
    r = await client.post("/api/v1/system/workspaces/quota/update", headers=h3,
                          json={"workspace_id": ws["id"], "hard_enforce": False})
    assert r.status_code == 403
    # 列表：系统管理员全见，空间管理员只见自己的
    r = await client.post("/api/v1/system/workspaces/quota/query", headers=h1, json={})
    assert [i["workspace_id"] for i in r.json()["items"]] == [ws["id"]]
    r = await client.post("/api/v1/system/workspaces/quota/query", headers=admin, json={})
    assert {i["workspace_id"] for i in r.json()["items"]} == {ws["id"], other["id"]}
    # 平台默认口：非系统管理员 403
    r = await client.post("/api/v1/system/quota/defaults/get", headers=h1, json={})
    assert r.status_code == 403
    r = await client.post("/api/v1/system/quota/defaults/update", headers=h1,
                          json={"limits": {"member": 1}})
    assert r.status_code == 403


async def _ws_member(client, admin, ws_id, account, role):
    r = await client.post("/api/v1/system/workspaces/members/set", headers=admin,
                          json={"workspace_id": ws_id, "account": account, "role_code": role})
    assert r.status_code == 200, r.text
    return r.json()


async def test_check_quota_is_the_single_entry_point() -> None:
    """「quota.check() 必须是唯一入口」的源码钉：
    - REGISTRY 里唯一的配额判定服务是 workspace_quota_check；
    - 它的 handler 只转发 check_quota，check_quota 是全仓唯一的超限判定（409 quota_exceeded
      只出现在 quota_services.py 一处）。"""
    from app.core.registry import REGISTRY

    quota_services = [s for s in REGISTRY.all()
                      if "quota" in s.name and s.name != "workspace_quota_check"]
    # 0130 追加：工作空间配额重置/删除 + 项目配额（查询/设置/重置/删除/列表）与项目默认配额。
    assert {s.name for s in quota_services} == {
        "workspace_quota_get", "workspace_quota_update", "workspace_quota_list",
        "workspace_quota_reset", "workspace_quota_delete",
        "quota_default_get", "quota_default_update",
        "project_quota_get", "project_quota_update", "project_quota_reset",
        "project_quota_delete", "project_quota_list",
        "project_quota_default_get", "project_quota_default_update"}
    import inspect
    import pathlib

    src = inspect.getsource(REGISTRY.get("workspace_quota_check").handler)
    assert "check_quota(" in src
    root = pathlib.Path(__file__).resolve().parents[1]
    hits = []
    for p in root.rglob("*.py"):
        # 只钉「真正抛错」的调用点（raise ApiError + 该错误码的组合）：docstring、
        # 注释、给其他 agent 的插入点清单里出现关键字是允许的。
        if re.search(r'ApiError\(\s*"quota_exceeded"',
                     p.read_text(encoding="utf-8", errors="ignore")):
            hits.append(p)
    # 全仓唯一抛点：词表与判定都在 quota_services.py（check_quota 唯一入口）。
    assert {h.name for h in hits} == {"quota_services.py"}
