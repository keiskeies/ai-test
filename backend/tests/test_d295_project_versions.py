"""D295：项目版本管理——版本 CRUD / latest 唯一 / 删除双拦 / 资产默认版本与版本列。

真实语义守卫（每条都对应一个会被用户看见的谎）：
- latest：一个项目同时只有一个最新版；建/改/置最新三条路都要先把别人的 latest 清掉，
  否则「新建资产默认落哪个版本」就有两个候选，谁都说不清。
- 删除双拦：最新版不可删（默认值的落脚点）；仍被五类资产引用不可删（409 + 计数，
  不做隐含级联——删版本顺手删用例是不可回退的破坏）。
- 资产默认版本：新建功能用例/场景/接口定义/接口用例不传 version_id 时落到 open+latest；
  传了就照传的走；旧数据不回填假版本（出参 version_name=None，前端画「—」）。
- 版本筛选与回显：列表按 version_id 筛，出参带 version_name（一页一次 IN 查，不逐行问）。

本模块由 @service 注册路由；测试导入即 registration（main.py 的共享接线不在本文件职责内）。
"""
from __future__ import annotations

import app.modules.versioning.services  # noqa: F401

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


async def _options(client, h, pid: str) -> list[dict]:
    r = await client.get(_BASE + "/project-version-options?project_id=" + pid, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


# ══════════ 1. 迁移形状 ══════════
async def test_version_tables_shape(conn) -> None:
    from sqlalchemy import inspect

    def _read(sync_conn) -> dict:
        insp = inspect(sync_conn)
        return {
            "tables": set(insp.get_table_names()),
            "ver_cols": {c["name"] for c in insp.get_columns("project_version")},
            "ver_uq": {u["name"] for u in insp.get_unique_constraints("project_version")},
            "assets": {
                t: {c["name"] for c in insp.get_columns(t)}
                for t in ("functional_case", "scenario", "api_definition", "api_case", "perf_case")
            },
        }

    got = await conn.run_sync(_read)
    assert {"project_version", "project_version_setting"} <= got["tables"]
    assert {"name", "status", "latest", "publish_time", "start_time", "end_time",
            "create_user"} <= got["ver_cols"]
    assert "uq_project_version_name" in got["ver_uq"]
    for table, cols in got["assets"].items():
        assert "version_id" in cols, table


# ══════════ 2. 默认版本 / latest 唯一 ══════════
async def test_list_auto_creates_default_and_latest_is_unique(client, make_user) -> None:
    _, h = await make_user("d295ver", admin=True)
    pid = await _proj(client, h, "D295默认版本")

    # 首次列表：自动建 v1.0.0 并置为最新（MS 同款「项目建好就有一个版本」）
    r = await client.get(_BASE + f"/project-versions?project_id={pid}", headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["total"] == 1, body
    first = body["items"][0]
    assert first["name"] == "v1.0.0" and first["latest"] is True and first["status"] == "open"
    assert [o["name"] for o in await _options(client, h, pid)] == ["v1.0.0"]

    # 新建第二个并置 latest：旧的必须被清掉（不是两个都 true）
    v2 = await _version(client, h, pid, "v1.1.0", latest=True)
    assert v2["latest"] is True
    r = await client.get(_BASE + f"/project-versions?project_id={pid}", headers=h)
    latests = [v for v in r.json()["items"] if v["latest"]]
    assert len(latests) == 1 and latests[0]["name"] == "v1.1.0", r.json()

    # 同名 409
    r = await client.post(_BASE + "/project-versions",
                          json={"project_id": pid, "name": "v1.1.0"}, headers=h)
    assert r.status_code == 409, r.text

    # set-latest 换回来，且 closed 的版本被强制 open（最新版不可能同时是历史版本）
    r = await client.patch(_BASE + f"/project-versions/{first['id']}", headers=h,
                           json={"project_id": pid, "version_id": first["id"], "status": "closed"})
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "closed"
    r = await client.post(_BASE + f"/project-versions/{first['id']}/set-latest",
                          json={"project_id": pid, "version_id": first["id"]}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["latest"] is True and r.json()["status"] == "open"
    # closed 的版本不出现在下拉里（v1.0.0 已被 set-latest 强制 open，两个都在）
    names = [o["name"] for o in await _options(client, h, pid)]
    assert names == ["v1.0.0", "v1.1.0"], names
    # 再关掉 v1.1.0 → 下拉只剩 v1.0.0（closed = 只留历史）
    r = await client.patch(_BASE + f"/project-versions/{v2['id']}", headers=h,
                           json={"project_id": pid, "version_id": v2["id"], "status": "closed"})
    assert r.status_code == 200, r.text
    names = [o["name"] for o in await _options(client, h, pid)]
    assert names == ["v1.0.0"], names


# ══════════ 3. 删除双拦 ══════════
async def test_delete_blocked_by_latest_then_by_usage(client, make_user) -> None:
    _, h = await make_user("d295del", admin=True)
    pid = await _proj(client, h, "D295删除拦截")
    v1 = (await client.get(_BASE + f"/project-versions?project_id={pid}", headers=h)).json()["items"][0]
    v2 = await _version(client, h, pid, "v2.0.0", latest=False)

    # 最新版不能删
    r = await client.post(_BASE + f"/project-versions/{v1['id']}/delete",
                          json={"project_id": pid, "version_id": v1["id"]}, headers=h)
    assert r.status_code == 409 and "最新" in r.json()["message"], r.text

    # 建一条属于 v2 的功能用例（显式传 version_id）
    r = await client.post(_BASE + "/functional-cases",
                          json={"project_id": pid, "name": "绑定版本的用例", "version_id": v2["id"]},
                          headers=h)
    assert r.status_code == 201, r.text
    assert r.json()["version_id"] == v2["id"]
    assert r.json()["version_name"] == "v2.0.0", r.json()

    # 仍被引用 → 409 version_in_use + 计数（不是静默级联）
    r = await client.post(_BASE + f"/project-versions/{v2['id']}/delete",
                          json={"project_id": pid, "version_id": v2["id"]}, headers=h)
    assert r.status_code == 409, r.text
    err = r.json()
    assert err["code"] == "version_in_use", err
    assert err["details"]["functional_case"] == 1, err

    # usage 端点同一套计数
    r = await client.get(_BASE + f"/project-versions/{v2['id']}/usage?project_id={pid}", headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["total"] == 1 and r.json()["functional_case"] == 1


# ══════════ 4. 资产默认版本 + 版本筛选 ══════════
async def test_assets_default_to_latest_and_filter_by_version(client, make_user) -> None:
    _, h = await make_user("d295asset", admin=True)
    pid = await _proj(client, h, "D295资产版本")
    v1 = (await client.get(_BASE + f"/project-versions?project_id={pid}", headers=h)).json()["items"][0]
    v2 = await _version(client, h, pid, "v9.9.9", latest=True)  # v2 成为最新

    # 功能用例：不传 → 落到 latest（v9.9.9）
    r = await client.post(_BASE + "/functional-cases", json={"project_id": pid, "name": "默认版本用例"},
                          headers=h)
    assert r.status_code == 201, r.text
    assert r.json()["version_id"] == v2["id"] and r.json()["version_name"] == "v9.9.9"

    # 显式传 v1 → 照传的走
    r = await client.post(_BASE + "/functional-cases",
                          json={"project_id": pid, "name": "旧版本用例", "version_id": v1["id"]},
                          headers=h)
    assert r.status_code == 201, r.text
    assert r.json()["version_name"] == "v1.0.0"

    # 接口定义 → 用例继承定义的版本
    r = await client.post(_BASE + "/api-definitions", json={
        "project_id": pid, "name": "版本接口", "method": "GET", "path": "/v",
        "request": {"method": "GET", "url": "/v"},
    }, headers=h)
    assert r.status_code == 201, r.text
    defn = r.json()
    assert defn["version_id"] == v2["id"] and defn["version_name"] == "v9.9.9", defn

    r = await client.post(_BASE + "/api-cases",
                          json={"project_id": pid, "definition_id": defn["id"], "name": "继承版本用例"},
                          headers=h)
    assert r.status_code == 201, r.text
    assert r.json()["version_id"] == v2["id"] and r.json()["version_name"] == "v9.9.9"

    # 列表按版本筛：v1 下只有一条功能用例
    r = await client.get(_BASE + "/functional-cases",
                         params={"project_id": pid, "version_id": v1["id"]}, headers=h)
    assert r.status_code == 200, r.text
    items = r.json()["items"]
    assert len(items) == 1 and items[0]["name"] == "旧版本用例", items

    # 接口定义列表按版本筛 + 出参带版本名
    r = await client.get(
        _BASE + f"/api-definitions?project_id={pid}&version_id={v2['id']}", headers=h)
    assert r.status_code == 200, r.text
    defs = r.json()["items"]
    assert len(defs) == 1 and defs[0]["version_name"] == "v9.9.9", defs


# ══════════ 5. 版本三态更新 + 启用开关 ══════════
async def test_version_update_tristate_and_enable_switch(client, make_user) -> None:
    _, h = await make_user("d295upd", admin=True)
    pid = await _proj(client, h, "D295版本更新")
    v = (await client.get(_BASE + f"/project-versions?project_id={pid}", headers=h)).json()["items"][0]

    # 三态：description_set=false 不动；true + null 清空
    r = await client.patch(_BASE + f"/project-versions/{v['id']}", headers=h, json={
        "project_id": pid, "version_id": v["id"], "description": "发布说明"})
    assert r.status_code == 200 and r.json()["description"] == "系统默认版本", r.text
    r = await client.patch(_BASE + f"/project-versions/{v['id']}", headers=h, json={
        "project_id": pid, "version_id": v["id"], "description": "发布说明", "description_set": True})
    assert r.status_code == 200 and r.json()["description"] == "发布说明", r.text
    r = await client.patch(_BASE + f"/project-versions/{v['id']}", headers=h, json={
        "project_id": pid, "version_id": v["id"], "description": None, "description_set": True})
    assert r.status_code == 200 and r.json()["description"] is None, r.text

    # 时间三态：publish_time_set + 值 才写
    r = await client.patch(_BASE + f"/project-versions/{v['id']}", headers=h, json={
        "project_id": pid, "version_id": v["id"],
        "publish_time": "2026-12-01T10:00:00", "publish_time_set": True})
    assert r.status_code == 200 and r.json()["publish_time"].startswith("2026-12-01"), r.text

    # 启用开关：默认 true；关掉后 GET 读回 false
    r = await client.get(_BASE + f"/project-version-enable?project_id={pid}", headers=h)
    assert r.status_code == 200 and r.json()["enabled"] is True
    r = await client.post(_BASE + "/project-version-enable",
                          json={"project_id": pid, "enabled": False}, headers=h)
    assert r.status_code == 200 and r.json()["enabled"] is False
    r = await client.get(_BASE + f"/project-version-enable?project_id={pid}", headers=h)
    assert r.json()["enabled"] is False

    # 关掉必须**真的关掉**点什么：options 回空 = 全站版本下拉一起消失（消费点的既有
    # 约定是「候选为空 = 不画控件」）。只测 GET/POST 往返还漏着那个真话——当年就是这个形状：
    # 标志存得下来、读得回来，开关却什么也不管（tooltip 那句承诺没人兑现）。
    assert await _options(client, h, pid) == []

    # 重新启用后候选回来（关掉不是删版本：行还在、latest 还在）
    r = await client.post(_BASE + "/project-version-enable",
                          json={"project_id": pid, "enabled": True}, headers=h)
    assert r.status_code == 200 and r.json()["enabled"] is True
    assert [o["name"] for o in await _options(client, h, pid)] == ["v1.0.0"]

    # 非法状态 422（词表只有 open/closed）
    r = await client.patch(_BASE + f"/project-versions/{v['id']}", headers=h, json={
        "project_id": pid, "version_id": v["id"], "status": "archived"})
    assert r.status_code == 422, r.text


# ══════════ 补：冷启动竞态（e2e versionChain ④ 打成 409 才暴露）══════════
async def test_ensure_default_recovers_from_race(session) -> None:
    """顶栏的 options 与页面的 list 在同一次进入项目时会各打一次；两条都走 `_ensure_default`。

    此前两条各自 SELECT→空→INSERT v1.0.0，第二条撞 `uq_project_version_name` 抛 IntegrityError，
    被最外层 exception handler 翻成 409 Conflict；顶栏把这一发 catch 成"没候选"、`VersionSwitcher`
    return null——用户看板变成"版本下拉就是不出现"（e2e versionChain ④ 就是这么红的）。
    修法：捕获 IntegrityError → rollback 自己那次 INSERT → 新事务里读到赢家那一条。

    这里用 monkey-patch 把第一次 SELECT 硬替成 None，逼出真·竞态（HTTP 层的 asyncio.gather 共用
    session 反而证不了这条腿）。第二次 SELECT 走真的，读到 first——就是回滚后赢家查的读路径。
    """
    from app.modules.versioning import services

    pid = "race-" + __import__("uuid").uuid4().hex[:8]
    first = await services._ensure_default(session, pid)
    assert first.name == "v1.0.0"
    first_id = first.id  # 提前抓：rollback 会让 session 里所有 ORM 实例过期，避免下面访问 first.id 触发再读

    orig_execute = session.execute
    calls = {"n": 0}

    async def fake_execute(stmt, *a, **kw):
        calls["n"] += 1
        if calls["n"] == 1:
            class _Empty:
                def scalar_one_or_none(self_inner):
                    return None
            return _Empty()
        return await orig_execute(stmt, *a, **kw)

    session.execute = fake_execute
    try:
        second = await services._ensure_default(session, pid)
    finally:
        session.execute = orig_execute
    # 走 IntegrityError 分支：session.rollback() + 新事务 SELECT 读到赢家（就是 first）
    assert second.id == first_id
    # 快路径没被误动：第三次进入直接读到既有那一条，不再 INSERT 也不 rollback。
    third = await services._ensure_default(session, pid)
    assert third.id == first_id
