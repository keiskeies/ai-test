"""D699 刀：接口定义「发布版本」（缺口 P2-9，迁移 0124 ref_id 血缘 + 跨版本复制）。

钉的契约（逐条对应 version_services 两个 @service + 0124 约束 replace）：

1. **create_version 继承 ref_id**：给一条血缘在目标版本插新行，新行 ref_id == 源行 ref_id
   （同 MS ApiDefinitionService.java:841），id 是新的；同血缘再拉一次同一版本 → 覆盖那一行
   （同 MS :830-831 命中即 update），不重复插行。
2. **跨版本同名合法**：0124 把唯一约束换成 (project_id, name, version_id) 后，同一条接口在
   不同版本各一行不再撞 1062；同版本内同名仍 409（约束 + 应用层双拦）。
3. **copy_by_version 方向**：version_id 是**源**版本，definition_ids 是**目标**行
   （对 MS ApiList.vue:1289-1291 + batchCopyCaseOrMockByVersion:2344-2356 核实）。
   用例从源定义按 trim 名搬到目标定义：目标无同名 → insert；有 → 覆盖（保留目标 id/sort）。
   **只搬用例，不搬定义**。
4. **latest 纯派生**（lead 裁定）：不加 is_latest 列。一个 ref_id 在「项目 latest=true 版本」
   下最多一行定义，读取时派生——本文件用「同血缘在 latest 版本只有一行」间接钉住。
5. **权限**：create_version 走 api:def:create；copy_by_version 走 api:def:update
   （对位 MS controller PROJECT_API_DEFINITION_READ_EDIT_API）。只读角色 403。

本模块由 @service 注册路由（main.py _SERVICE_MODULES 已登记 version_services）。
"""
from __future__ import annotations

import app.modules.versioning.services  # noqa: F401  注册 /project-versions 路由

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _version(client, h, pid: str, name: str, **kw) -> dict:
    r = await client.post(_BASE + "/project-versions",
                          json={"project_id": pid, "name": name, **kw}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _enable(client, h, pid: str, enabled: bool = True) -> None:
    r = await client.post(_BASE + "/project-version-enable",
                          json={"project_id": pid, "enabled": enabled}, headers=h)
    assert r.status_code == 200, r.text


def _req(raw: str = '{"a":1}') -> dict:
    return {"method": "POST", "url": "http://svc/login",
            "headers": [["X-T", "1"]], "body": {"type": "json", "content": raw}}


async def _def(client, h, pid: str, name: str, **kw) -> dict:
    body = {"project_id": pid, "name": name, "method": "POST", "path": "/login",
            "request": _req(), **kw}
    r = await client.post(_BASE + "/api-definitions", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _case(client, h, pid: str, did: str, name: str, **kw) -> dict:
    r = await client.post(_BASE + "/api-cases",
                          json={"project_id": pid, "definition_id": did, "name": name, **kw},
                          headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _defs(client, h, pid: str) -> list[dict]:
    r = await client.get(_BASE + "/api-definitions", params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()["items"]


async def _cases_of(client, h, pid: str, did: str) -> list[dict]:
    r = await client.get(_BASE + "/api-cases", params={"project_id": pid, "definition_id": did},
                         headers=h)
    assert r.status_code == 200, r.text
    return r.json()["items"]


async def _get_def(client, h, pid: str, did: str):
    return await client.get(_BASE + "/api-definitions/" + did, params={"project_id": pid}, headers=h)


# ══════════ 1. create_version：继承 ref_id + 覆盖不重复插行 ══════════
async def test_create_version_inherits_ref_id(client, make_user) -> None:
    """给血缘在目标版本插新行：ref_id 继承、id 新、定义字段照搬；同版本再拉 → 覆盖不插行。"""
    _, h = await make_user("d699a", admin=True)
    pid = await _proj(client, h, "D699版本A")
    await _enable(client, h, pid)
    v1 = await _version(client, h, pid, "v1.0.0")
    v2 = await _version(client, h, pid, "v2.0.0")
    src = await _def(client, h, pid, "登录接口", version_id=v1["id"])

    r = await client.post(_BASE + "/api-definitions/create-version",
                          json={"project_id": pid, "definition_id": src["id"], "version_id": v2["id"]},
                          headers=h)
    assert r.status_code == 200, r.text
    new = r.json()
    assert new["id"] != src["id"], "新版本行必须是新 id"
    assert new["version_id"] == v2["id"]
    assert new["name"] == "登录接口" and new["path"] == "/login", "定义字段照搬源行"
    # ref_id 继承：用 DB 直查（出参 ApiDefOut 不含 ref_id，血缘是内部键）
    from sqlalchemy import select

    from app.core.db import get_sessionmaker
    from app.modules.api_test.models import ApiDefinition
    async with get_sessionmaker()() as s:
        rows = (await s.execute(select(ApiDefinition).where(
            ApiDefinition.project_id == pid, ApiDefinition.name == "登录接口"))).scalars().all()
    assert len(rows) == 2, "同血缘两版本应各一行"
    refs = {row.ref_id for row in rows}
    assert len(refs) == 1, f"两行必须共享同一 ref_id，实际 {refs}"
    assert src["id"] in refs or rows[0].ref_id == rows[1].ref_id

    # 同血缘再拉一次同一版本 → 覆盖那一行，不重复插行（MS :830-831 命中即 update）
    r2 = await client.post(_BASE + "/api-definitions/create-version",
                           json={"project_id": pid, "definition_id": src["id"], "version_id": v2["id"]},
                           headers=h)
    assert r2.status_code == 200, r2.text
    async with get_sessionmaker()() as s:
        cnt = (await s.execute(select(ApiDefinition).where(
            ApiDefinition.project_id == pid, ApiDefinition.name == "登录接口",
            ApiDefinition.version_id == v2["id"]))).scalars().all()
    assert len(cnt) == 1, f"同血缘同版本只应一行，实际 {len(cnt)}"


# ══════════ 2. 跨版本同名合法 + 同版本同名 409 ══════════
async def test_cross_version_same_name_allowed_same_version_409(client, make_user) -> None:
    """0124 约束 replace：跨版本同名不再撞约束；同版本内同名仍 409（约束+应用层双拦）。"""
    _, h = await make_user("d699b", admin=True)
    pid = await _proj(client, h, "D699版本B")
    await _enable(client, h, pid)
    v1 = await _version(client, h, pid, "v1.0.0")
    v2 = await _version(client, h, pid, "v2.0.0")
    # 跨版本同名：create_version 拉进 v2 后，v1/v2 各一行「登录接口」，都不撞约束
    src = await _def(client, h, pid, "登录接口", version_id=v1["id"])
    r = await client.post(_BASE + "/api-definitions/create-version",
                          json={"project_id": pid, "definition_id": src["id"], "version_id": v2["id"]},
                          headers=h)
    assert r.status_code == 200, r.text
    names = await _defs(client, h, pid)
    assert sum(1 for x in names if x["name"] == "登录接口") == 2, "跨版本同名应各一行"
    # 同版本内同名：直接在 v2 再建一条同名 → 409（应用层查重，作用域=同版本）
    dup = await client.post(_BASE + "/api-definitions",
                            json={"project_id": pid, "name": "登录接口", "method": "POST",
                                  "path": "/x", "version_id": v2["id"]}, headers=h)
    assert dup.status_code == 409, dup.text
    assert "已存在" in dup.json()["message"]


# ══════════ 3. copy_by_version：源→目标按名搬用例 ══════════
async def test_copy_by_version_moves_cases_source_to_target(client, make_user) -> None:
    """version_id=源版本，definition_ids=目标行：源用例按 trim 名搬到目标定义。

    目标无同名 → insert；有同名 → 覆盖（保留目标 id/sort）。只搬用例，不搬定义。"""
    _, h = await make_user("d699c", admin=True)
    pid = await _proj(client, h, "D699版本C")
    await _enable(client, h, pid)
    v1 = await _version(client, h, pid, "v1.0.0")
    v2 = await _version(client, h, pid, "v2.0.0")
    # 源：v1 下的「登录接口」挂两条用例
    src = await _def(client, h, pid, "登录接口", version_id=v1["id"])
    await _case(client, h, pid, src["id"], "用例甲", priority="P0")
    await _case(client, h, pid, src["id"], "用例乙")
    # 目标：v2 下的同血缘行（create_version 拉过去）+ 一条同名用例（将被覆盖）
    tgt = (await client.post(_BASE + "/api-definitions/create-version",
                             json={"project_id": pid, "definition_id": src["id"], "version_id": v2["id"]},
                             headers=h)).json()
    await _case(client, h, pid, tgt["id"], "用例甲", priority="P2")

    r = await client.post(_BASE + "/api-definitions/copy-by-version",
                          json={"project_id": pid, "version_id": v1["id"],
                                "definition_ids": [tgt["id"]]}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ok"] is True
    assert len(body["copied"]) == 1 and body["copied"][0]["moved"] == 2, body

    # 目标定义下现在有三条用例：甲（被源覆盖成 P0）、乙（新插入）、以及源里没有的不动
    tgt_cases = {c["name"]: c for c in await _cases_of(client, h, pid, tgt["id"])}
    assert set(tgt_cases) == {"用例甲", "用例乙"}, tgt_cases.keys()
    assert tgt_cases["用例甲"]["priority"] == "P0", "同名用例被源覆盖"
    assert tgt_cases["用例乙"]["priority"] == "P2", "新插入用例继承源"
    # 源定义不受影响（只读源）
    assert len(await _cases_of(client, h, pid, src["id"])) == 2


async def test_copy_by_version_no_source_row_copies_nothing(client, make_user) -> None:
    """目标血缘在源版本下没有行 → moved=0，不报错（源版本没这条是事实，不是失败）。"""
    _, h = await make_user("d699d", admin=True)
    pid = await _proj(client, h, "D699版本D")
    await _enable(client, h, pid)
    v1 = await _version(client, h, pid, "v1.0.0")
    v2 = await _version(client, h, pid, "v2.0.0")
    only_v2 = await _def(client, h, pid, "只在v2", version_id=v2["id"])
    r = await client.post(_BASE + "/api-definitions/copy-by-version",
                          json={"project_id": pid, "version_id": v1["id"],
                                "definition_ids": [only_v2["id"]]}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["copied"] == [{"definition_id": only_v2["id"], "moved": 0, "mock_moved": 0}], body


# ══════════ 4. 权限：只读角色 403 ══════════
async def test_copy_by_version_needs_update_perm(client, make_user) -> None:
    """copy_by_version 走 api:def:update（对位 MS 编辑位）；只读成员 403。"""
    from app.core.registry import REGISTRY
    spec = REGISTRY.get("api_definition_copy_by_version")
    assert spec is not None and spec.perm == "api:def:update" and spec.effect == "write"
    _, h = await make_user("d699e_admin", admin=True)
    pid = await _proj(client, h, "D699版本E")
    _, h_ro = await make_user("d699e_ro")
    # 只读成员对项目可见但无写位 → 403
    r = await client.post(_BASE + "/api-definitions/copy-by-version",
                          json={"project_id": pid, "version_id": "x", "definition_ids": ["y"]},
                          headers=h_ro)
    assert r.status_code == 403, r.text
    assert r.json()["code"] == "forbidden"


# ══════════ 5. latest 纯派生：同血缘在 latest 版本只一行 ══════════
async def test_latest_version_has_single_row_per_lineage(client, make_user) -> None:
    """lead 裁定 latest 纯派生（不加 is_latest 列）。一个 ref_id 在 latest 版本下最多一行。

    用「latest 版本下该血缘只有一行」间接钉住：把 latest 切到 v2 后，v2 下该血缘仅一行。"""
    _, h = await make_user("d699f", admin=True)
    pid = await _proj(client, h, "D699版本F")
    await _enable(client, h, pid)
    v1 = await _version(client, h, pid, "v1.0.0")
    v2 = await _version(client, h, pid, "v2.0.0")
    src = await _def(client, h, pid, "登录接口", version_id=v1["id"])
    await client.post(_BASE + "/api-definitions/create-version",
                      json={"project_id": pid, "definition_id": src["id"], "version_id": v2["id"]},
                      headers=h)
    # 切 latest 到 v2
    v2id = v2["id"]
    r = await client.post(_BASE + f"/project-versions/{v2id}/set-latest",
                          json={"project_id": pid, "version_id": v2id}, headers=h)
    assert r.status_code == 200, r.text
    # latest 版本（v2）下该血缘只有一行
    from sqlalchemy import select

    from app.core.db import get_sessionmaker
    from app.modules.api_test.models import ApiDefinition
    async with get_sessionmaker()() as s:
        rows = (await s.execute(select(ApiDefinition).where(
            ApiDefinition.project_id == pid, ApiDefinition.name == "登录接口",
            ApiDefinition.version_id == v2["id"]))).scalars().all()
    assert len(rows) == 1, f"latest 版本下该血缘应只一行，实际 {len(rows)}"
