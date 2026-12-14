"""D295：项目版本管理——版本 CRUD / latest 唯一 / 删除双拦 / 资产默认版本与版本列。

真实语义守卫（每条都对应一个会被用户看见的谎）：
- latest：一个项目同时只有一个最新版；建/改/置最新三条路都要先把别人的 latest 清掉，
  否则「新建资产默认落哪个版本」就有两个候选，谁都说不清。
- 删除双拦：最新版不可删（默认值的落脚点）；仍被五类资产引用不可删（409 + 计数，
  不做隐含级联——删版本顺手删用例是不可回退的破坏）。
- 资产默认版本：新建功能用例/场景/接口定义/接口用例不传 version_id 时落到 open+latest；
  传了就照传的走。存量 NULL 现在由迁移 0103 回填到本项目默认版本（业主 2026-12-13 裁定，
  推翻 0065 的「旧数据不回填」），所以本文件只断言这两种 NULL 是**该留的**：开关关着时
  新建的资产、用户自己解绑的资产（出参 version_name=None，前端画「—」）。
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


# ══════════ 4b. 冷启动：一个字节都没读过版本的新项目 ══════════
async def test_cold_project_asset_gets_default_version(client, make_user) -> None:
    """新项目的**第一个**资产必须落到 open+latest，不许落 NULL。

    真实缺陷（e2e layoutParity §9.3 于 2026-12-13 量到，非测试 bug）：v1.0.0 那行
    原先只由**读路径**惰性建（`version_options` → `_ensure_default`），而
    `core/versioning.default_version_id` 只 SELECT 不建行 —— 于是「建完项目直接建资产、
    中间没人打开过任何列表页」这条路上 `resolve_version_id` 返回 None，资产带
    `version_id = NULL` 落库。下一步用户打开接口列表，顶栏的默认版本这时才由 options
    建出来并被应用为筛选条件，精确等值匹配不到 NULL 行 → 界面「共 0 条」：
    **东西建出来了，用户看不见**。Pilot（Agent 工具）就是这条路的常客 —— 它不会先开页面。

    上面那条 `test_assets_default_to_latest_and_filter_by_version` 抓不到它，因为它
    第一件事就是 GET /project-versions（那一下把 v1.0.0 建好了）。所以这里刻意：
    建完项目**只**建资产，一次版本读都不做。
    """
    _, h = await make_user("d295cold", admin=True)
    pid = await _proj(client, h, "D295冷启动")

    r = await client.post(_BASE + "/api-definitions", json={
        "project_id": pid, "name": "冷启动接口", "method": "GET", "path": "/cold",
        "request": {"method": "GET", "url": "/cold"},
    }, headers=h)
    assert r.status_code == 201, r.text
    defn = r.json()
    assert defn["version_id"] is not None, "新建接口定义落到了 NULL 版本 → 默认视图下不可见"
    assert defn["version_name"] == "v1.0.0", defn

    r = await client.post(_BASE + "/functional-cases",
                          json={"project_id": pid, "name": "冷启动用例"}, headers=h)
    assert r.status_code == 201, r.text
    assert r.json()["version_id"] == defn["version_id"], "两类资产落到不同默认版本"

    # 症状本体：默认版本筛选下必须数得出来（e2e 就是在这里读到 rows=0 的）
    r = await client.get(_BASE + f"/api-definitions?project_id={pid}"
                         f"&version_id={defn['version_id']}", headers=h)
    assert r.status_code == 200, r.text
    assert [i["name"] for i in r.json()["items"]] == ["冷启动接口"], r.json()

    # 默认版本只此一条，且就是那行 open+latest（不是给每个资产各建一个 v1.0.0）
    rows = (await client.get(_BASE + f"/project-versions?project_id={pid}", headers=h)).json()["items"]
    assert len(rows) == 1 and rows[0]["name"] == "v1.0.0", rows


async def test_disabled_version_switch_still_not_backfilled(client, make_user) -> None:
    """关掉「启用版本管理」的项目：资产**不许**被偷偷塞进默认版本。

    这条是上一条的边界，防的是「为了 rows>0 把默认版本做成无条件建行」。开关的承诺是
    关闭后表单不显示版本下拉（`version_options` 回空），资产就该带 NULL、界面画「—」。
    这条与迁移 0103 不冲突：0103 只回填**开关开着**时留下的历史 NULL（业主 2026-12-13
    裁定），用户明确关掉版本管理之后的新建资产永远是这条的辖区。
    """
    _, h = await make_user("d295off", admin=True)
    pid = await _proj(client, h, "D295关版本")
    r = await client.post(_BASE + "/project-version-enable",
                          json={"project_id": pid, "enabled": False}, headers=h)
    assert r.status_code == 200, r.text

    r = await client.post(_BASE + "/functional-cases",
                          json={"project_id": pid, "name": "无版本用例"}, headers=h)
    assert r.status_code == 201, r.text
    assert r.json()["version_id"] is None and r.json()["version_name"] is None, r.json()
    # 开关那句承诺本体：关了以后候选就是空（表单因此不画版本下拉）。
    # 这里刻意不问 GET /project-versions —— 那条读路径本来就会无条件 _ensure_default
    # （services.py:135，管理页要能列出系统默认版本），拿它断言「库里没有版本行」测的是
    # 别人的既有口径，不是这条守卫。
    assert await _options(client, h, pid) == []


async def test_core_helper_does_not_fabricate_when_only_closed(session) -> None:
    """有版本、但没有 open+latest → 回 None，不新建也不擅自挑一个。

    这条守的是上一条的对面：为了让 `rows > 0` 而把「查不到默认」一律做成「那就建一个」，
    会盖掉用户自己的决定（把唯一的版本关掉，或取消了最新）。那时「没有默认版本」是事实，
    资产就该带 NULL、界面画「—」。
    """
    from uuid import uuid4

    from sqlalchemy import func, select

    from app.core.versioning import default_version_id
    from app.modules.versioning.models import ProjectVersion

    pid = "closed-" + uuid4().hex[:8]
    session.add(ProjectVersion(project_id=pid, name="v2.0.0", status="closed", latest=False))
    await session.commit()

    assert await default_version_id(session, pid) is None
    # 且没有偷偷多建一行
    n = (await session.execute(
        select(func.count()).select_from(ProjectVersion).where(ProjectVersion.project_id == pid)
    )).scalar_one()
    assert n == 1


async def test_core_default_ensure_is_atomic_under_savepoint(session) -> None:
    """并发建默认版本：输的一方返回赢家那一行，且不牵连调用方同一事务里的半成品。

    读路径那版 `_ensure_default` 用 commit + rollback 兜这个竞态；创建路径**不能** commit
    （那会把别人半成品的活儿一起提交掉），所以这里用 SAVEPOINT。要钉的是保存点的两条语义：

    ① 撞唯一键后返回值必须是赢家那一行 —— 返回自己那个没落库的 id，等于把资产挂到
       一个不存在的版本上（`version_names` 查不到 → 界面画「—」，又是一种看不见）。
    ② 回滚只退到保存点。这里刻意放**两种**半成品，因为 SQLAlchemy 在 begin_nested 里
       会先 flush 一次（`SessionTransaction._take_snapshot` 把保存点当事务边界），
       两种行落点不同：已 flush 的在保存点之前、pending 的正是那次 flush 才写进去的。
       实测语句序（SQL echo）：`INSERT peer → SAVEPOINT → INSERT dup → ROLLBACK TO SAVEPOINT`
       —— flush 在 SAVEPOINT **之前**，所以两种都活得下来。只测已 flush 的那种会漏掉真实形状：
       `api_test/services.py:407` 是先算版本、再 `db.add(资产)`，此刻资产还 pending。
    """
    from uuid import uuid4

    from sqlalchemy import Select, select

    from app.core.versioning import default_version_id
    from app.modules.versioning.models import ProjectVersion

    pid = "atomic-" + uuid4().hex[:8]
    winner = await default_version_id(session, pid)
    assert winner is not None

    flushed_peer = ProjectVersion(project_id=pid, name="已 flush 的半成品",
                                  status="open", latest=False)
    session.add(flushed_peer)
    await session.flush()
    session.add(ProjectVersion(project_id=pid, name="pending 的半成品",
                               status="open", latest=False))

    # 伪造竞态：只把「快照读」的 SELECT 弄瞎（三次探查全看不见），INSERT 放真的 —— 它撞的
    # 就是上面赢家那一条的 uq_project_version_name。手法与下面
    # `test_ensure_default_recovers_from_race` 同款：HTTP 层证不了这条腿。
    orig = session.execute

    async def blind(stmt, *a, **kw):
        # 放行的两类都得放行，否则测的不是真竞态：① INSERT（它得真去撞唯一键）；
        # ② 守卫问「赢家是谁」用的 FOR UPDATE 当前读 —— 弄瞎它就只剩「读不到赢家」这一条路。
        # 判据用私有属性 `_for_update_arg`（SQLAlchemy 没有公开判据）。哪天它改名，
        # `getattr` 回 None → 当前读也被弄瞎 → 下面「没读到赢家」那句响亮地红，不假绿。
        if not isinstance(stmt, Select) or getattr(stmt, "_for_update_arg", None) is not None:
            return await orig(stmt, *a, **kw)

        class _Empty:
            @staticmethod
            def first():
                return None

        return _Empty()

    session.execute = blind
    try:
        again = await default_version_id(session, pid)
    finally:
        session.execute = orig

    assert again == winner, "撞键后没读到赢家那一行 → 资产会挂到一个不存在的版本 id"
    got = (await session.execute(
        select(ProjectVersion.name).where(ProjectVersion.project_id == pid)
        .order_by(ProjectVersion.name))).scalars().all()
    assert "已 flush 的半成品" in got, "回滚越过了保存点：已 flush 的半成品被一起退掉了"
    assert "pending 的半成品" in got, "回滚越过了保存点：保存点入口那次 flush 写进去的行被退掉了"
    assert got.count("v1.0.0") == 1, got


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


# ══════════ 补：迁移 0103 的回填口径（四种 NULL 形状各得其所）══════════
async def test_migration_0103_backfill_predicate_is_narrow(session) -> None:
    """0103 的回填 SQL 只挂该挂的四种形状里的第一种，且 downgrade 精确退回。

    为什么这条要在测试里、而不是只靠 `scripts/check_migration_down.py`：那个工具的判定是
    **整库表/列快照差集**，看不见 `UPDATE … JOIN` 改了几行。它跑的一次性库是空库升上来的，
    五张业务表零行 ⇒ 那条 UPDATE 命中的行数**恒为 0**，0103 靠账本逐行退回的 downgrade
    此前只被**空跑**过（空账本上 `UPDATE … JOIN ledger` 删 0 行也报 OK）。本仓对纯 DML
    迁移早有成例（check_migration_down.py 里 0073 的注释：「真判据在 tests/test_d329_inbox.py，
    这里登记 [] 只是看过一眼的回执」），这条就是 0103 的那份真判据。
    与那个工具**互补不重复**：`op.create_table`/`drop_table` 两条腿仍归它管，
    这条只管 DML 改值对不对 —— 两边都跑才算完整。

    测的是**迁移自己的**两段 SQL：`_JOIN` / `_WHERE` / `LEDGER` 用 importlib 从迁移文件里
    取，不在测试里抄第二份谓词（抄一份就等于测试和迁移可以各说各话）。

    五种形状（前四种是迁移文档串里的四条口径，E 是秒级边界那条裁定）：
      A 早于本项目最早版本行      → 该挂（回填的目标）
      B 晚于最早版本行            → 不动（用户解绑的形状）
      C 项目有两条 open+latest    → 整组跳过（默认版本有歧义，不替用户猜）
      D 项目一条版本行都没有      → 不动（INNER JOIN 天然跳过，没版本可挂）
      E 与最早版本行**同一秒**     → 不动（严格 `<`；两侧都是 DATETIME(0) 秒精度）
    A 之外四种都必须留在 NULL，否则「宁窄勿宽」这句话就没有判据。
    """
    import importlib.util
    from datetime import datetime, timedelta
    from pathlib import Path

    from sqlalchemy import text

    mig_path = (Path(__file__).resolve().parents[1]
                / "migrations" / "versions" / "0103_version_null_backfill.py")
    spec = importlib.util.spec_from_file_location("m0103_under_test", mig_path)
    assert spec is not None and spec.loader is not None
    m0103 = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m0103)
    join, where, ledger = m0103._JOIN, m0103._WHERE, m0103.LEDGER  # noqa: SLF001
    assert m0103.TABLES[:1] == ("api_definition",), "本测试只灌 api_definition，表序变了要同步"

    T0 = datetime(2026, 1, 10, 12, 0, 0)
    shapes = {  # 形状 → (项目, created_at)
        "A": ("p-A", T0 - timedelta(days=1)),
        "B": ("p-B", T0 + timedelta(days=1)),
        "E": ("p-E", T0),
        "C": ("p-C", T0 - timedelta(days=1)),
        "D": ("p-D", T0 - timedelta(days=1)),
    }

    async def ins_ver(vid: str, pid: str, name: str, at: datetime) -> None:
        await session.execute(text(
            "INSERT INTO project_version (id, project_id, name, status, latest, created_at, updated_at)"
            " VALUES (:id, :pid, :nm, 'open', 1, :at, :at)"),
            {"id": vid, "pid": pid, "nm": name, "at": at})

    # A 只有一个 latest；E 同；C 故意两条 open+latest（服务层漏置 false 就能出现）；D 没有版本行。
    await ins_ver("v-a", "p-A", "v1.0.0", T0)
    await ins_ver("v-b", "p-B", "v1.0.0", T0)
    await ins_ver("v-e", "p-E", "v1.0.0", T0)
    await ins_ver("v-c1", "p-C", "v1.0.0", T0)
    await ins_ver("v-c2", "p-C", "v2.0.0", T0)
    for shape, (pid, at) in shapes.items():
        await session.execute(text(
            "INSERT INTO api_definition (id, project_id, name, method, path,"
            " version_id, created_at, updated_at)"
            " VALUES (:id, :pid, :nm, 'GET', :pth, NULL, :at, :at)"),
            {"id": f"case-{shape}", "pid": pid, "nm": f"n-{shape}", "pth": f"/{shape}", "at": at})
    await session.flush()

    async def apply_upgrade() -> None:
        # 与迁移 upgrade 体同序：先记账、再改值（谓词含 `version_id IS NULL`，改完认不出这批行）
        await session.execute(text(
            f"INSERT INTO {ledger} (table_name, row_id, project_id)"
            f" SELECT 'api_definition', api_definition.id, api_definition.project_id"
            f" FROM api_definition" + join.format(t="api_definition")
            + where.format(t="api_definition")))
        await session.execute(text(
            "UPDATE api_definition" + join.format(t="api_definition")
            + " SET api_definition.version_id = f.version_id" + where.format(t="api_definition")))
        await session.flush()

    async def read() -> dict[str, str | None]:
        rows = (await session.execute(text(
            "SELECT id, version_id FROM api_definition ORDER BY id"))).all()
        return {str(r[0]): (str(r[1]) if r[1] is not None else None) for r in rows}

    await apply_upgrade()
    after = await read()
    assert after["case-A"] == "v-a", f"A 该挂上本项目 open+latest，实际 {after['case-A']}"
    assert after["case-B"] is None, f"B 晚于最早版本行 = 用户解绑的形状，不许动：{after['case-B']}"
    assert after["case-E"] is None, f"E 与版本行同一秒，严格 < 该挡住：{after['case-E']}"
    assert after["case-C"] is None, f"C 默认版本有歧义，该整组跳过：{after['case-C']}"
    assert after["case-D"] is None, f"D 项目没有版本行，没版本可挂：{after['case-D']}"
    led = {str(r[0]) for r in (await session.execute(
        text(f"SELECT row_id FROM {ledger} WHERE table_name = 'api_definition'"))).all()}
    assert led == {"case-A"}, f"账本只该记被改的那一行（downgrade 全靠它认行），实际 {led}"

    # downgrade 体（`drop_table` 那条腿归 check_migration_down.py，这里用 DELETE 代替它，
    # 目的是让「同一份账本再跑一次 upgrade」这条幂等路可测）
    await session.execute(text(
        f"UPDATE api_definition JOIN {ledger} l"
        " ON l.table_name = 'api_definition' AND l.row_id = api_definition.id"
        " SET api_definition.version_id = NULL"))
    undone = await read()
    assert undone["case-A"] is None, f"downgrade 没把 A 退回 NULL：{undone['case-A']}"
    assert {k: v for k, v in undone.items() if k != "case-A"} == \
           {k: v for k, v in after.items() if k != "case-A"}, "downgrade 顺手动到了别的形状"

    await session.execute(text(f"DELETE FROM {ledger} WHERE table_name = 'api_definition'"))
    await apply_upgrade()
    again = await read()
    assert again == after, f"账本清空后重放 upgrade 应当回到同一状态：{again} != {after}"


# ══════════ 补：撞唯一键之外的 IntegrityError 不许被咽掉 ══════════
async def test_non_dup_integrity_error_is_not_swallowed(session) -> None:
    """撞唯一键之外的完整性错误必须原样抛出，不许走「问赢家」那条恢复路。

    `_ensure_default_row` 的 `except IntegrityError` 是有意的：冷启动竞态里输的一方就该
    咽下 1062 去读赢家。但「咽下 IntegrityError」这个动作本身会把**别的**完整性错误
    （NOT NULL、外键、CHECK…）一起咽掉，而恢复路的结尾是「读到赢家就返回赢家 id」——
    于是真故障被翻成一次成功的返回，资产安静地挂到一个跟本次写入毫无关系的版本上。

    要造出这个形状，光「随便一个非 1062 错」不够：恢复路只认 `name = v1.0.0` 那一行，
    所以必须让**赢家对恢复路可见**、而这次 INSERT 因为别的原因失败，两条路才会真的分岔：
    - 修好后：1048 原样抛出（下面断言的错误码就是它）；
    - 去掉错误码判断：恢复路读到那个 v1.0.0，**返回它的 id**，测试红。
    所以把 INSERT 的 `created_at` 打成 None（NOT NULL ⇒ MySQL 1048，不是 1062）：
    名字仍是 v1.0.0，恢复路照旧看得见预置那一行。`created_at` 为 None 也不是凭空编的坏值
    —— 时间列正是这个函数唯一自己算的东西（模型侧的默认值在反射表上不生效，见函数说明），
    它坏掉是这条路上真实可能坏的一环。

    竞态本身用 monkey-patch 伪造，手法与 `test_core_default_ensure_is_atomic_under_savepoint`
    同款：把非当前读的 SELECT 弄瞎（`_find_default` / 开关 / `has_any` 三条都走普通 SELECT，
    于是「明明有版本」也一路走到建行分支），当前读（恢复路问赢家是谁）放真的。
    """
    from uuid import uuid4

    from sqlalchemy import Select
    from sqlalchemy.exc import IntegrityError

    from app.core import versioning as core_versioning
    from app.modules.versioning import services

    pid = "notdup-" + uuid4().hex[:8]
    winner = await services._ensure_default(session, pid)  # 预置一行真 v1.0.0，供恢复路读到
    assert winner.name == "v1.0.0"

    class _BrokenNow:
        def replace(self, **_kw):
            return None  # ⇒ INSERT 的 created_at = NULL ⇒ 1048

    class _BrokenDatetime:
        @staticmethod
        def now(_tz):
            return _BrokenNow()

    orig_execute, orig_dt = session.execute, core_versioning.datetime

    async def blind(stmt, *a, **kw):
        if not isinstance(stmt, Select) or getattr(stmt, "_for_update_arg", None) is not None:
            return await orig_execute(stmt, *a, **kw)

        class _Empty:
            @staticmethod
            def first():
                return None

        return _Empty()

    session.execute = blind
    core_versioning.datetime = _BrokenDatetime  # type: ignore[misc]
    try:
        raised: BaseException | None = None
        try:
            got = await core_versioning.default_version_id(session, pid)
        except IntegrityError as exc:
            raised = exc
            got = None
    finally:
        session.execute = orig_execute
        core_versioning.datetime = orig_dt

    assert raised is not None, (
        f"非 1062 的完整性错误被咽掉了，返回了 {got!r} —— 真故障被伪装成一次成功，"
        "资产会挂到跟本次写入无关的版本上")
    assert getattr(raised.orig, "args", (None,))[0] == 1048, \
        f"抛出的不是预期的 1048（列不能为 NULL）：{getattr(raised.orig, 'args', None)}"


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
