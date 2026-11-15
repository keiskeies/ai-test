"""1B T22 后端半边 + 1C T12 扩组：search_assets 五路关键词检索
（接口定义/用例/场景 + 元素/UI 用例，§11.4.19/§9.10/R109）。

钉的行为（Ctrl+K 命令面板按类型分组消费这份契约）：
  ① 名称与路径关键词都能命中：定义按 name+path，用例/场景/元素/UI 用例按 name；
     分组返回、组内有序；出参恒有五组（空组是前端「这一组无匹配」的契约的一部分）；
  ② 软删不可见：回收的定义/用例/场景/元素/UI 用例搜不到；**定义回收后其用例整体不可达**
     （assert_def_alive 同口径）——用例行还是 normal 也不许出现在结果里；
  ③ 私有可见性沿用 1A 谓词（visible_clause）：别人的私有行不可见，自己的可见
     （UI 两表同尺，ui_element/ui_case 都有 project_public + owner_id 两列）；
  ④ 权限：READONLY（*:read）可用；自定义角色不含 search:read → 403；非成员 403；
  ⑤ LIKE 元字符按字面匹配（q="100%" 不得匹配一切）；q 全空白 422；
  ⑥ 注册表面：tool=True / effect=read / perm=search:read / GET /search-assets；
  ⑦ kind 收窄（1C 扩到五类）：kind=ui_element 只回 ui_elements 组；非法 kind 422。
"""
from __future__ import annotations


async def _setup(client, make_user, tag):
    boss, hb = await make_user("srchboss" + tag)
    r = await client.post("/api/v1/projects", json={"name": "ps" + tag}, headers=hb)
    return boss, hb, r.json()["id"]


async def _mk_login_trio(client, h, pid):
    """造一套「登录」资产：定义(/login) + 用例 + 场景，返回三 id。"""
    d = await client.post("/api/v1/api-definitions", headers=h, json={
        "project_id": pid, "name": "登录接口", "method": "POST", "path": "/login",
        "request": {"method": "POST", "url": "http://t/login"}})
    assert d.status_code == 201, d.text
    did = d.json()["id"]
    c = await client.post("/api/v1/api-cases", headers=h, json={
        "project_id": pid, "definition_id": did, "name": "登录成功用例"})
    assert c.status_code == 201, c.text
    cid = c.json()["id"]
    g = {"version": 1, "nodes": [{"key": "s1", "kind": "set_var", "name": "s1",
                                  "config": {"vars": {"a": "1"}}}]}
    s = await client.post("/api/v1/scenarios", headers=h, json={
        "project_id": pid, "name": "登录冒烟场景", "step_graph": g})
    assert s.status_code == 201, s.text
    return did, cid, s.json()["id"]


async def test_search_three_way_hit(client, make_user) -> None:
    _, h, pid = await _setup(client, make_user, "A")
    did, cid, sid = await _mk_login_trio(client, h, pid)
    # 名称关键词：三路都命中
    r = await client.get("/api/v1/search-assets",
                         params={"project_id": pid, "q": "登录"}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert [x["id"] for x in body["definitions"]] == [did]
    assert [x["id"] for x in body["cases"]] == [cid]
    assert [x["id"] for x in body["scenarios"]] == [sid]
    assert body["definitions"][0]["name"] == "登录接口"
    # 路径关键词：只有定义按 path 命中（用例/场景名里没有 /login）
    r2 = await client.get("/api/v1/search-assets",
                          params={"project_id": pid, "q": "/login"}, headers=h)
    assert r2.status_code == 200, r2.text
    b2 = r2.json()
    assert [x["id"] for x in b2["definitions"]] == [did]
    assert b2["cases"] == [] and b2["scenarios"] == []
    # 不相关词：三组皆空（空结果分节是前端契约的一部分）
    r3 = await client.get("/api/v1/search-assets",
                          params={"project_id": pid, "q": "不存在的词"}, headers=h)
    b3 = r3.json()
    assert b3["definitions"] == [] and b3["cases"] == [] and b3["scenarios"] == []


async def test_search_respects_soft_delete(client, make_user) -> None:
    _, h, pid = await _setup(client, make_user, "B")
    did, cid, sid = await _mk_login_trio(client, h, pid)
    await client.post("/api/v1/api-definitions/" + did + "/delete",
                      json={"project_id": pid}, headers=h)
    await client.post("/api/v1/api-cases/" + cid + "/delete",
                      json={"project_id": pid}, headers=h)
    await client.post("/api/v1/scenarios/" + sid + "/delete",
                      json={"project_id": pid}, headers=h)
    r = await client.get("/api/v1/search-assets",
                         params={"project_id": pid, "q": "登录"}, headers=h)
    body = r.json()
    assert body["definitions"] == [] and body["cases"] == [] and body["scenarios"] == []


async def test_search_case_under_recycled_definition_hidden(client, make_user) -> None:
    """用例行还是 normal，但定义回收了 → 整体不可达（assert_def_alive 同口径），搜不到。"""
    _, h, pid = await _setup(client, make_user, "B2")
    did, cid, _ = await _mk_login_trio(client, h, pid)
    await client.post("/api/v1/api-definitions/" + did + "/delete",
                      json={"project_id": pid}, headers=h)
    r = await client.get("/api/v1/search-assets",
                         params={"project_id": pid, "q": "登录成功"}, headers=h)
    assert r.json()["cases"] == [], "回收定义下的 normal 用例不得出现在搜索结果"


async def test_search_private_visibility(client, make_user) -> None:
    boss, h, pid = await _setup(client, make_user, "C")
    # 私有定义 + 私有场景（owner=boss），另一个 MEMBER 搜不到、boss 自己能搜到
    d = await client.post("/api/v1/api-definitions", headers=h, json={
        "project_id": pid, "name": "私有登录口", "method": "POST", "path": "/plogin",
        "request": {"method": "POST", "url": "http://t/p"}, "project_public": False})
    assert d.status_code == 201, d.text
    mem, hm = await make_user("srchmem")
    await client.put("/api/v1/projects/" + pid + "/members/" + mem.id,
                     json={"role_code": "MEMBER"}, headers=h)
    r = await client.get("/api/v1/search-assets",
                         params={"project_id": pid, "q": "私有登录"}, headers=hm)
    assert r.json()["definitions"] == [], "别人的私有定义不可见"
    r2 = await client.get("/api/v1/search-assets",
                          params={"project_id": pid, "q": "私有登录"}, headers=h)
    assert [x["id"] for x in r2.json()["definitions"]] == [d.json()["id"]]


async def test_search_perms(client, make_user, session) -> None:
    from app.core.db import get_sessionmaker
    from app.modules.iam.models import RoleTemplate

    _, h, pid = await _setup(client, make_user, "D")
    await _mk_login_trio(client, h, pid)
    # READONLY：*:read 命中 search:read → 200
    ro, ho = await make_user("srchro")
    await client.put("/api/v1/projects/" + pid + "/members/" + ro.id,
                     json={"role_code": "READONLY"}, headers=h)
    r = await client.get("/api/v1/search-assets",
                         params={"project_id": pid, "q": "登录"}, headers=ho)
    assert r.status_code == 200, r.text
    assert r.json()["definitions"], "只读成员应能全局查找"
    # 自定义角色不含 search:read → 403（内置角色都是通配，必须造模板才能钉这条）
    async with get_sessionmaker()() as s:
        s.add(RoleTemplate(code="NOCASE_NORCH", name="无搜索位", builtin=False,
                           perms=["api:*", "project:read"]))
        await s.commit()
    nc, hn = await make_user("srchnc")
    assert (await client.put("/api/v1/projects/" + pid + "/members/" + nc.id,
                             json={"role_code": "NOCASE_NORCH"}, headers=h)).status_code == 200
    r2 = await client.get("/api/v1/search-assets",
                          params={"project_id": pid, "q": "登录"}, headers=hn)
    assert r2.status_code == 403, r2.text
    # 非成员 → 403（数据权限门在 require 之前）
    out, ho2 = await make_user("srchout")
    r3 = await client.get("/api/v1/search-assets",
                          params={"project_id": pid, "q": "登录"}, headers=ho2)
    assert r3.status_code == 403, r3.text


async def test_search_like_metacharacters_and_blank(client, make_user) -> None:
    _, h, pid = await _setup(client, make_user, "E")
    d = await client.post("/api/v1/api-definitions", headers=h, json={
        "project_id": pid, "name": "覆盖率 100% 报告", "method": "GET", "path": "/cov",
        "request": {"method": "GET", "url": "http://t/cov"}})
    did = d.json()["id"]
    # 判别行：含 "100" 但不含 "100%"——未转义时 "%100%%" 会把它也捞进来
    await client.post("/api/v1/api-definitions", headers=h, json={
        "project_id": pid, "name": "报告 1000", "method": "GET", "path": "/rep",
        "request": {"method": "GET", "url": "http://t/rep"}})
    # 判别行：a?b 形态——未转义时 "_ " 通配会把 axb 也捞进来
    await client.post("/api/v1/api-definitions", headers=h, json={
        "project_id": pid, "name": "axb流程", "method": "GET", "path": "/axb",
        "request": {"method": "GET", "url": "http://t/axb"}})
    # 元字符按字面：q="100%" 只命中名字里真有「100%」的那条
    r = await client.get("/api/v1/search-assets",
                         params={"project_id": pid, "q": "100%"}, headers=h)
    assert [x["id"] for x in r.json()["definitions"]] == [did], \
        "LIKE 通配符必须转义，否则 % 匹配一切"
    # 下划线同理：q="a_b" 谁都不该命中（axb 里的 x 不该被 ? 顶替）
    r1 = await client.get("/api/v1/search-assets",
                          params={"project_id": pid, "q": "a_b"}, headers=h)
    assert r1.json()["definitions"] == [], "下划线必须按字面匹配，axb流程 不该命中"
    # 空白 q → 422（pydantic min_length/校验）
    r2 = await client.get("/api/v1/search-assets",
                          params={"project_id": pid, "q": "   "}, headers=h)
    assert r2.status_code == 422, r2.text


async def _mk_ui_rows(session, pid, *, name_tag="登录", public=True, owner_id=None,
                      element_status="normal", case_status="normal"):
    """直插 ui_element / ui_case 行（1C T12 时点还没有 UI CRUD API——T5/T6 才落，
    搜索只读这两张表，测试从表这一侧造数据，与读侧口径完全对齐）。"""
    from app.modules.ui_test.models import UiCase, UiElement

    el = UiElement(project_id=pid, name=name_tag + "页提交按钮", locator_type="css",
                   locator="button.submit", project_public=public, owner_id=owner_id,
                   status=element_status)
    uc = UiCase(project_id=pid, name=name_tag + "页冒烟UI用例", priority="P1",
                steps=[{"id": "c1", "type": "open", "input": "http://t/login"}],
                project_public=public, owner_id=owner_id, status=case_status)
    session.add_all([el, uc])
    await session.commit()
    return el.id, uc.id


async def test_search_ui_groups_hit(client, make_user, session) -> None:
    """1C T12①：元素名 / UI 用例名可搜，进各自分组；其余三组不受影响。"""
    _, h, pid = await _setup(client, make_user, "F")
    did, cid, sid = await _mk_login_trio(client, h, pid)
    eid, uid = await _mk_ui_rows(session, pid)
    r = await client.get("/api/v1/search-assets",
                         params={"project_id": pid, "q": "登录"}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert [x["id"] for x in body["ui_elements"]] == [eid]
    assert [x["id"] for x in body["ui_cases"]] == [uid]
    assert body["ui_elements"][0]["name"] == "登录页提交按钮"
    assert body["ui_cases"][0]["priority"] == "P1"
    # 原有三组不受影响（扩组不许动旧口径）
    assert [x["id"] for x in body["definitions"]] == [did]
    assert [x["id"] for x in body["cases"]] == [cid]
    assert [x["id"] for x in body["scenarios"]] == [sid]
    # 无关词：五组皆空——「恒有五组、空组也是键」是前端分组说「无匹配」的前提
    r2 = await client.get("/api/v1/search-assets",
                          params={"project_id": pid, "q": "不存在的词"}, headers=h)
    b2 = r2.json()
    assert set(b2) == {"definitions", "cases", "scenarios", "ui_elements", "ui_cases"}
    assert b2["ui_elements"] == [] and b2["ui_cases"] == []


async def test_search_ui_respects_soft_delete(client, make_user, session) -> None:
    """1C T12②：回收的元素 / UI 用例（status=recycled）搜不到（R53 两态，同族口径）。"""
    _, h, pid = await _setup(client, make_user, "G")
    eid, uid = await _mk_ui_rows(session, pid)
    r = await client.get("/api/v1/search-assets",
                         params={"project_id": pid, "q": "登录"}, headers=h)
    assert [x["id"] for x in r.json()["ui_elements"]] == [eid]
    assert [x["id"] for x in r.json()["ui_cases"]] == [uid]
    from sqlalchemy import update

    from app.modules.ui_test.models import UiCase, UiElement

    await session.execute(update(UiElement).where(UiElement.id == eid)
                          .values(status="recycled"))
    await session.execute(update(UiCase).where(UiCase.id == uid)
                          .values(status="recycled"))
    await session.commit()
    r2 = await client.get("/api/v1/search-assets",
                          params={"project_id": pid, "q": "登录"}, headers=h)
    assert r2.json()["ui_elements"] == [], "回收元素不得出现在搜索结果"
    assert r2.json()["ui_cases"] == [], "回收 UI 用例不得出现在搜索结果"


async def test_search_ui_private_visibility(client, make_user, session) -> None:
    """1C T12③：UI 行走 1A 可见性谓词——别人的私有元素/UI 用例不可见，owner 自己可见。"""
    boss, h, pid = await _setup(client, make_user, "H")
    await _mk_ui_rows(session, pid, public=False, owner_id=boss.id)
    mem, hm = await make_user("srchmem_ui")
    await client.put("/api/v1/projects/" + pid + "/members/" + mem.id,
                     json={"role_code": "MEMBER"}, headers=h)
    r = await client.get("/api/v1/search-assets",
                         params={"project_id": pid, "q": "登录"}, headers=hm)
    assert r.json()["ui_elements"] == [], "别人的私有元素不可见"
    assert r.json()["ui_cases"] == [], "别人的私有 UI 用例不可见"
    r2 = await client.get("/api/v1/search-assets",
                          params={"project_id": pid, "q": "登录"}, headers=h)
    assert len(r2.json()["ui_elements"]) == 1 and len(r2.json()["ui_cases"]) == 1


async def test_search_kind_narrowing_ui(client, make_user, session) -> None:
    """1C T12⑦：kind 收窄扩到五类；非法 kind 仍 422（pattern 是白名单不是摆设）。"""
    _, h, pid = await _setup(client, make_user, "I")
    await _mk_login_trio(client, h, pid)
    eid, uid = await _mk_ui_rows(session, pid)
    r = await client.get("/api/v1/search-assets",
                         params={"project_id": pid, "q": "登录", "kind": "ui_element"},
                         headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert [x["id"] for x in body["ui_elements"]] == [eid]
    assert body["ui_cases"] == [] and body["definitions"] == [] \
        and body["cases"] == [] and body["scenarios"] == []
    r2 = await client.get("/api/v1/search-assets",
                          params={"project_id": pid, "q": "登录", "kind": "ui_case"},
                          headers=h)
    assert [x["id"] for x in r2.json()["ui_cases"]] == [uid]
    assert r2.json()["ui_elements"] == []
    r3 = await client.get("/api/v1/search-assets",
                          params={"project_id": pid, "q": "登录", "kind": "not_a_kind"},
                          headers=h)
    assert r3.status_code == 422, "非法 kind 必须 422，pattern 收窄是白名单语义"


async def test_search_registry_surface() -> None:
    import app.modules.search.services  # noqa: F401
    from app.core.registry import REGISTRY

    spec = REGISTRY.get("search_assets")
    assert spec is not None
    assert spec.tool is True, "Ctrl+K 是读工具，必须进工具面"
    assert spec.effect == "read"
    assert spec.perm == "search:read"
    assert spec.http is not None and spec.http["method"] == "GET"
