"""D341/A18（§137.2 裁定）：站内「文档」视图 `GET /api-definitions/doc-page` 的门。

钉住文档视图这一格的**服务端契约**（前端只读它，vitest 只钉 UI 消费链，本文件钉后端）：
1. 文档面只收「非回收 + 可见」的定义——回收行 / 别的项目的行 / 别人私有的行都进不来
   （与 api_definition_list 同一把可见性尺，只是**不带**高级搜索那一路）；
2. 分页走 current/size 的 LIMIT/OFFSET + 真 total（D47-b 口径，与列表页码同源）；
3. 每行是文档卡片投影：带 request（卡片要渲染它）；
4. module_ids / definition_ids 两路过滤；
5. 越权（非成员）403；只读，不落审计。

变异判别（哪条腿会被什么红）：
- 把回收行漏进 doc-page ⇒ test_recycled_excluded 红（谓词里摘掉 `!= recycled`）。
- 摘掉 module_ids IN ⇒ test_module_filter 红。
- total 用 len(items) 冒充 ⇒ test_pagination_total_is_real 红（深页 total 仍报全量）。
- 行投影丢了 request ⇒ test_rows_carry_request 红。
"""
from __future__ import annotations

REQ = {"method": "POST", "url": "http://127.0.0.1:9999/x", "body": {"type": "none"}}


async def _proj(client, h, name: str) -> str:
    r = await client.post("/api/v1/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _mod(client, h, pid: str, name: str) -> dict:
    r = await client.post("/api/v1/api-modules", json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _def(client, h, pid: str, name: str, *, module_id: str | None = None,
               public: bool = True, with_request: bool = True) -> str:
    body: dict = {"project_id": pid, "name": name, "method": "POST", "path": "/p",
                  "project_public": public}
    if module_id:
        body["module_id"] = module_id
    if with_request:
        body["request"] = REQ
    r = await client.post("/api/v1/api-definitions", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _doc_page(client, h, pid: str, *, size: int = 20, current: int = 1,
                    module_ids: list[str] | None = None, definition_ids: list[str] | None = None) -> dict:
    qs: list[tuple[str, str]] = [("project_id", pid), ("size", str(size)), ("current", str(current))]
    qs += [("module_ids", m) for m in (module_ids or [])]
    qs += [("definition_ids", d) for d in (definition_ids or [])]
    r = await client.get("/api/v1/api-definitions/doc-page", params=qs, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def test_doc_page_reads_only_recycled_excluded(client, make_user) -> None:
    _, h = await make_user("d341")
    pid = await _proj(client, h, "d341_proj")
    ma = await _mod(client, h, pid, "交易")
    await _def(client, h, pid, "A1", module_id=ma["id"])
    await _def(client, h, pid, "A2", module_id=ma["id"])
    await _def(client, h, pid, "B")          # 未分类
    d_r = await _def(client, h, pid, "回收的", module_id=ma["id"])
    rd = await client.post("/api/v1/api-definitions/" + d_r + "/delete",
                           json={"project_id": pid}, headers=h)
    assert rd.status_code == 200, rd.text

    page = await _doc_page(client, h, pid)
    names = [x["name"] for x in page["items"]]
    assert sorted(names) == sorted(["A1", "A2", "B"]), names          # 回收行不在文档面
    assert page["total"] == 3
    # 对照：同一批里回收行确实还在库里、且 normal 列表的 recycled 视图能看见它——
    # 证明「doc-page 没有它」是**文档面**的口径，不是「它被删了」。
    lst = await client.get("/api/v1/api-definitions",
                           params={"project_id": pid, "recycled": "true"}, headers=h)
    assert [x["name"] for x in lst.json()["items"]] == ["回收的"]


async def test_rows_carry_request(client, make_user) -> None:
    """文档卡片要渲染 request，行投影必须带它（不能只带 name/path 的空壳）。"""
    _, h = await make_user("d341b")
    pid = await _proj(client, h, "d341b_proj")
    await _def(client, h, pid, "带请求", with_request=True)
    await _def(client, h, pid, "草稿", with_request=False)
    page = await _doc_page(client, h, pid)
    by_name = {x["name"]: x for x in page["items"]}
    # 卡片要渲染的请求面（我发给它的那几个键）原样带回；后端会补齐默认腿
    # （assertions/headers/params/timeout_ms），那是它的规范化、不在此契约内。
    req = by_name["带请求"]["request"]
    assert req["method"] == REQ["method"] and req["url"] == REQ["url"], req
    assert req["body"] == REQ["body"], req
    assert by_name["草稿"]["request"] is None           # 草稿如实为 None，不补假请求


async def test_pagination_total_is_real(client, make_user) -> None:
    """页码口径：current=2、size=1 落在第二片，但 total 报全量（不拿 len(items) 冒充）。"""
    _, h = await make_user("d341c")
    pid = await _proj(client, h, "d341c_proj")
    for i in range(3):
        await _def(client, h, pid, "接口" + str(i))
    page = await _doc_page(client, h, pid, size=1, current=2)
    assert len(page["items"]) == 1
    assert page["total"] == 3                            # 深页 total 仍是全量
    assert page["current"] == 2 and page["size"] == 1
    # 越过末页不是错误：空 items、total 照实
    over = await _doc_page(client, h, pid, size=1, current=5)
    assert over["items"] == [] and over["total"] == 3


async def test_module_and_definition_filters(client, make_user) -> None:
    _, h = await make_user("d341d")
    pid = await _proj(client, h, "d341d_proj")
    ma = await _mod(client, h, pid, "交易")
    mb = await _mod(client, h, pid, "库存")
    d_a = await _def(client, h, pid, "甲", module_id=ma["id"])
    d_b1 = await _def(client, h, pid, "乙一", module_id=mb["id"])
    await _def(client, h, pid, "乙二", module_id=mb["id"])
    d_free = await _def(client, h, pid, "丙", with_request=False)

    # module_ids 子树筛选：只出该模块的
    got = {x["name"] for x in (await _doc_page(client, h, pid, module_ids=[mb["id"]]))["items"]}
    assert got == {"乙一", "乙二"}, got

    # definition_ids 精确筛：只要指定的两条
    p2 = await _doc_page(client, h, pid, definition_ids=[d_a, d_b1])
    got2 = {x["name"] for x in p2["items"]}
    assert got2 == {"甲", "乙一"}, got2

    # IN 匹配空集：一个没有定义的模块 → total 0（GET 查询串里「present-but-empty」
    # 与「absent」都归零键，无法传空列表，故用「某模块一条定义都没有」来钉 IN 空集语义）
    m0 = await _mod(client, h, pid, "空模块")
    empty = await _doc_page(client, h, pid, module_ids=[m0["id"]])
    assert empty["items"] == [] and empty["total"] == 0

    # 未分类行（module_id=None）：module_ids 筛不到它，但它本身是可见的（对照 d_free 存在）
    assert d_free in {x["id"] for x in (await _doc_page(client, h, pid))["items"]}


async def test_cross_project_and_outsider(client, make_user) -> None:
    _, h = await make_user("d341e")
    pid = await _proj(client, h, "d341e_proj")
    await _def(client, h, pid, "只在A项目")

    # 别人的项目：非成员 → 403（文档面不泄露「这个项目里有文档」这件事）
    _, h2 = await make_user("d341e_outsider")
    r = await client.get("/api/v1/api-definitions/doc-page",
                         params={"project_id": pid, "size": "20", "current": "1"}, headers=h2)
    assert r.status_code == 403, r.text

    # 同项目里另一个成员的私有行不进（可见性尺与列表同源）
    _, h3 = await make_user("d341e_member")
    r3 = await client.put("/api/v1/projects/" + pid + "/members/" +
                          (await _member_uid(client, h, h3)) , json={"role_code": "MEMBER"}, headers=h)
    assert r3.status_code in (200, 201), r3.text
    d_priv = await _def(client, h, pid, "私有接口", public=False)
    page = await _doc_page(client, h3, pid)
    assert d_priv not in {x["id"] for x in page["items"]}     # 私有行不进文档面


async def _member_uid(client, h_owner: dict, h_member: dict) -> str:
    """从 /auth/me 拿成员自己的 uid（加成员要按 uid）。"""
    me = (await client.get("/api/v1/auth/me", headers=h_member)).json()
    return me["id"]


async def test_read_only_no_audit(client, make_user, session) -> None:
    """只读动作不落审计（与 api_definition_list 同口径，判据 1 的审计腿）。"""
    from sqlalchemy import select

    from app.modules.audit.models import AuditLog

    _, h = await make_user("d341f")
    pid = await _proj(client, h, "d341f_proj")
    await _def(client, h, pid, "读我")
    await client.get("/api/v1/api-definitions/doc-page",
                     params={"project_id": pid, "size": "20", "current": "1"}, headers=h)
    rows = (await session.execute(select(AuditLog))).scalars().all()
    assert not any(a.action == "api_definition_doc_page" for a in rows)
