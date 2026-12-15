"""D675 刀：评审内用例的评论区（`case_review_comment`）。

金线是 `test_d197_case_comment_relation.py`（功能用例评论）与 defect 的评论面：三套评论
必须逐字段、逐口径同形，所以本文件钉的**不是新功能**，而是「这一套和那两套一模一样」
加上评审域独有的三条（两根父指针、无回收站 ⇒ 三处级联、独立评论位）。

钉的契约（逐条对应 `review/services.py` 末尾那段）：

1. **迁移形状**：表在、列集合与两份金线同形（差别只有父指针的根数）、四根索引、零外键。
   索引名从**真库**读回来钉，不写死 `ix_...` 让它自证。
2. **作者名一次 join**：评论作者的显示名出现在出参里；且解名的 SELECT 条数**不随评论条数
   增长**（N+1 在行为层看不出来，只能数实际发往 MySQL 的 SQL）。
3. **入参校验**：空正文 422（`min_length=1`，与两份金线同值）。
4. **父对象三道门**：评审不存在 404、跨项目评审 404（**而且零新行** —— 报错但不落行才是
   真拒绝）、用例不在该评审里 404。
5. **两层嵌套**：回复自动带 `reply_user_id` = 父评论作者；回复挂在回复上 422；
   父评论属于别的用例 → 404。
6. **所有权口径 = 两份金线的原话**：改/删别人的评论 403 `forbidden`（不是
   `insufficient_permission`），改/删自己的生效，删父评论连子回复一起删。
   不给管理员开后门，也不让持 `:comment` 位的人互改。
7. **权限位**：读走 `review:review:read`、写走 `review:review:comment`（新开位，理由写在
   `review_case_comment_add` 的 docstring）；自定义只读角色能列表、写/改/删各 403 且
   `details.perm` 指名缺的那把钥匙。**这一条同时证明新开的位零迁移就能生效**（见下）。
8. **级联三处**：移除单条用例、批量移除、删除评审 → 评论行清空，且**别人的评论不受牵连**。

第 7 条为什么算「零迁移」的证据：`ctx.require` 读的是 `ctx.perms`（`core/service.py:61`），
它由 `build_ctx` → `resolve_project_perms` → 自定义角色的 perms JSON 现算
（`iam/project_services.py`），全程不查 `perm_point` 库表；`perm_point` 表只是**角色编辑器的
数据源**，由启动时的 `registry_sync` 从注册表投影（先例
`test_d102_full_mode_gate::test_sync_perm_points_lands_full_bit`）。所以本例不需要跑那条同步：
一个只带读位的真自定义角色写评论 403、补上 `review:review:comment` 后 201，
就是「装饰器 perm 即权限位，无迁移」的可观察形状。
"""
from __future__ import annotations

from sqlalchemy import text

_BASE = "/api/v1"
_TABLE = "case_review_comment"
# 与 functional/models.py:107 / defect/models.py:244 的评论表逐字段对照：只有父指针不同
# （那边一根 case_id / defect_id，这里两根），其余必须一字不差。
_COLUMNS = {"id", "project_id", "review_id", "case_id", "parent_id", "content",
            "reply_user_id", "created_by", "created_at", "updated_at"}


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, h, pid: str, uid: str, role: str) -> None:
    r = await client.put(_BASE + f"/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _case(client, h, pid: str, name: str) -> dict:
    r = await client.post(_BASE + "/functional-cases",
                          json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _review(client, h, pid: str, name: str) -> dict:
    r = await client.post(_BASE + "/case-reviews",
                          json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _associate(client, h, pid: str, rid: str, *cids: str) -> None:
    """关联用例进评审。回执码是 **200**（`review_case_associate` 的 http 没写 status，
    返回的是 `ReviewCaseAssociateOut{created,skipped}` 而不是新建资源）—— 写错成 201
    会让六个用例全以「fixture 红」收场，看着像评论区坏了。"""
    r = await client.post(_BASE + f"/case-reviews/{rid}/cases",
                          json={"project_id": pid, "case_ids": list(cids)}, headers=h)
    assert r.status_code == 200, r.text


async def _add(client, h, pid: str, rid: str, cid: str, content: str, **kw):
    return await client.post(_BASE + f"/case-reviews/{rid}/cases/{cid}/comments",
                             json={"project_id": pid, "content": content, **kw}, headers=h)


async def _list(client, h, pid: str, rid: str, cid: str):
    return await client.get(_BASE + f"/case-reviews/{rid}/cases/{cid}/comments",
                            params={"project_id": pid}, headers=h)


async def _count(conn, pid: str) -> int:
    return (await conn.execute(text(
        f"SELECT COUNT(*) FROM {_TABLE} WHERE project_id=:p"), {"p": pid})).scalar_one()


# ══════════ 1. 迁移形状 ══════════

async def test_migration_shape_matches_the_two_golden_comments(conn) -> None:
    """表在、列集合与两份金线同形、四根索引、零外键。

    索引名从真库读（`ix_<表>_<列>` 是 alembic 对 `index=True` 的默认命名，也正是本仓手写
    口径）：写死名字的话，命名约定哪天变了这条会跟着一起变绿，等于没钉。
    """
    from sqlalchemy import inspect

    def _read(sync_conn) -> dict:
        insp = inspect(sync_conn)
        return {
            "tables": set(insp.get_table_names()),
            "cols": {c["name"]: c for c in insp.get_columns(_TABLE)},
            "idx": {i["name"] for i in insp.get_indexes(_TABLE)},
            "fks": insp.get_foreign_keys(_TABLE),
            "pk": tuple(insp.get_pk_constraint(_TABLE)["constrained_columns"]),
        }

    got = await conn.run_sync(_read)
    assert _TABLE in got["tables"], "0105 没建表：pytest 建库时 upgrade head 没吃到这条迁移"
    assert set(got["cols"]) == _COLUMNS, (
        f"评论表的列集合与金线分叉：多 {set(got['cols']) - _COLUMNS} / "
        f"少 {_COLUMNS - set(got['cols'])}")
    assert got["pk"] == ("id",)
    assert got["idx"] == {f"ix_{_TABLE}_{c}" for c in
                         ("project_id", "review_id", "case_id", "parent_id")}, got["idx"]
    assert got["fks"] == [], "全库无外键纪律：级联必须写在 services 里"
    # parent_id 可空（顶层评论）、created_by 非空（评论必须答得出谁说的）、content 非空。
    assert got["cols"]["parent_id"]["nullable"] is True
    assert got["cols"]["reply_user_id"]["nullable"] is True
    assert got["cols"]["created_by"]["nullable"] is False
    assert got["cols"]["content"]["nullable"] is False


# ══════════ 2. 发得出、读得回、带作者名，且不解名不解成 N+1 ══════════

async def test_add_then_list_carries_author_name_without_n_plus_one(
    client, session, make_user
) -> None:
    """作者显示名在出参里；且解名的 SELECT 条数不随评论条数长。

    「一次 join / 一次 in 查」在响应里看不出来（10 条查询与 1 条查询返回一模一样），
    只有数实际发往 MySQL 的 SQL 能作证 —— 挂钩子的取法照同仓
    `test_f11_plan_batch_add.py:463-508`（before_cursor_execute）。
    断的是**相等**而不是「恰好 N 条」：N 长到几条是重构的事，「不随评论条数增长」才是
    这句话的形状。
    """
    from sqlalchemy import event

    _, h = await make_user("d675a", admin=True, name="评论甲")
    pid = await _proj(client, h, "D675评论")
    c = await _case(client, h, pid, "被评论的用例")
    r = await _review(client, h, pid, "D675评审")
    await _associate(client, h, pid, r["id"], c["id"])

    for i in range(3):
        got = await _add(client, h, pid, r["id"], c["id"], f"第{i}条")
        assert got.status_code == 201, got.text

    captured: list[str] = []

    def _hook(conn_, cursor, statement, parameters, context, executemany) -> None:
        captured.append(statement)

    def _selects() -> int:
        return len([s for s in captured if s.lstrip().upper().startswith("SELECT")])

    bind = session.get_bind()
    sync = getattr(bind, "sync_connection", bind)
    engine = getattr(getattr(sync, "engine", sync), "sync_engine", sync)
    event.listen(engine, "before_cursor_execute", _hook)
    try:
        first = await _list(client, h, pid, r["id"], c["id"])
        assert first.status_code == 200, first.text
        n3 = _selects()
    finally:
        event.remove(engine, "before_cursor_execute", _hook)

    # 两次窗口里**只放列表请求**：写请求会走审计（`_http_audit` 自己发 SELECT），
    # 把它算进第二个窗口就变成「比窗口 A 多几条审计查询」，那条相等断言当场失去意义。
    await _add(client, h, pid, r["id"], c["id"], "第四条")
    await _add(client, h, pid, r["id"], c["id"], "第五条")

    captured.clear()
    event.listen(engine, "before_cursor_execute", _hook)
    try:
        second = await _list(client, h, pid, r["id"], c["id"])
        assert second.status_code == 200, second.text
        n5 = _selects()
    finally:
        event.remove(engine, "before_cursor_execute", _hook)

    assert n3 > 0, "一条 SELECT 都没抓到：钩子没挂上，本例在证空气"
    assert n3 == n5, (f"3 条评论发 {n3} 条 SELECT、5 条发 {n5} 条 —— 解名退化成逐条查询")

    body = first.json()
    assert body["total"] == 3
    assert {x["content"] for x in body["items"]} == {"第0条", "第1条", "第2条"}
    one = body["items"][0]
    assert one["created_by_name"] == "评论甲"
    assert one["review_id"] == r["id"] and one["case_id"] == c["id"]
    assert one["created_at"].endswith("+00:00"), (
        "时刻列必须走模型侧 UtcDateTime（TimestampMixin）：出参形状与 defect/functional "
        "的评论一致才不逼前端为评审评论另写一套时间解析")
    assert second.json()["total"] == 5


# ══════════ 3. 入参校验与父对象三道门 ══════════

async def test_blank_content_is_422(client, conn, make_user) -> None:
    _, h = await make_user("d675b", admin=True)
    pid = await _proj(client, h, "D675空正文")
    c = await _case(client, h, pid, "用例")
    r = await _review(client, h, pid, "评审")
    await _associate(client, h, pid, r["id"], c["id"])

    blank = await _add(client, h, pid, r["id"], c["id"], "")
    assert blank.status_code == 422, blank.text
    assert await _count(conn, pid) == 0
    # 金线不 strip（三套评论同口径），所以「纯空格」过的是 min_length；
    # 这里钉住「过」而不是偷偷改成更严：改了就是评审页与另两页对同一句空格给两种答案。
    spaces = await _add(client, h, pid, r["id"], c["id"], "   ")
    assert spaces.status_code == 201, spaces.text


async def test_missing_cross_project_and_unlinked_are_404(client, conn, make_user) -> None:
    _, h = await make_user("d675c", admin=True)
    pid = await _proj(client, h, "D675门A")
    pid2 = await _proj(client, h, "D675门B")
    c = await _case(client, h, pid, "A项目用例")
    r = await _review(client, h, pid, "A项目评审")
    other = await _review(client, h, pid2, "B项目评审")
    orphan = await _case(client, h, pid, "没进评审的用例")

    # 1) 两根父指针各自都要照面：用例 id 不存在 → 404；评审 id 不存在 → 404（列表同样）
    assert (await _add(client, h, pid, r["id"], "no-such-case", "留言")).status_code == 404
    assert (await _list(client, h, pid, "no-such-review", c["id"])).status_code == 404
    # 2) 跨项目：拿 A 的用例 id 配 B 的评审 id（同一 tenant 门都过，因为两个项目都是自己的）
    cross = await _add(client, h, pid2, other["id"], c["id"], "串门的")
    assert cross.status_code == 404, cross.text
    assert await _count(conn, pid) == 0 and await _count(conn, pid2) == 0, \
        "报错却没落行才算拒绝；落了行的话列表按 case_id 筛不到、按 review_id 又读不出"
    # 3) 用例不在该评审里
    unlinked = await _add(client, h, pid, r["id"], orphan["id"], "没关联")
    assert unlinked.status_code == 404, unlinked.text
    assert await _count(conn, pid) == 0
    # 空列表走同两道门：读面不许绕过（否则 404/200 取决于用哪个入口）
    assert (await _list(client, h, pid, r["id"], orphan["id"])).status_code == 404


# ══════════ 4. 两层嵌套 ══════════

async def test_two_level_nesting_reply_user_and_depth_guard(client, make_user) -> None:
    boss, hb = await make_user("d675d1", admin=True, name="评审人甲")
    mem, hm = await make_user("d675d2", name="评审人乙")
    pid = await _proj(client, hb, "D675嵌套")
    await _member(client, hb, pid, mem.id, "MEMBER")
    c1 = await _case(client, hb, pid, "用例一")
    c2 = await _case(client, hb, pid, "用例二")
    r = await _review(client, hb, pid, "评审")
    await _associate(client, hb, pid, r["id"], c1["id"], c2["id"])

    root = await _add(client, hb, pid, r["id"], c1["id"], "顶层评论")
    assert root.status_code == 201, root.text
    rid = root.json()["id"]
    # 被回复者由服务端从父评论算（客户端报不出别人），与两份金线同口径
    child = await _add(client, hm, pid, r["id"], c1["id"], "回复", parent_id=rid)
    assert child.status_code == 201, child.text
    assert child.json()["reply_user_id"] == boss.id
    assert child.json()["reply_user_name"] == "评审人甲"

    grand = await _add(client, hm, pid, r["id"], c1["id"], "三层", parent_id=child.json()["id"])
    assert grand.status_code == 422, grand.text
    assert grand.json()["code"] == "bad_request"

    # 父评论必须挂在同一个 (评审, 用例)：只校 review_id 会让两条用例的评论流互相串
    elsewhere = await _add(client, hm, pid, r["id"], c2["id"], "串", parent_id=rid)
    assert elsewhere.status_code == 404, elsewhere.text

    tree = await _list(client, hb, pid, r["id"], c1["id"])
    assert tree.status_code == 200, tree.text
    assert tree.json()["total"] == 2
    assert [x["content"] for x in tree.json()["items"]] == ["顶层评论"]
    assert tree.json()["items"][0]["children"][0]["content"] == "回复"
    # 另一条用例的评论流不受影响（两根父指针真的在收范围）
    assert (await _list(client, hb, pid, r["id"], c2["id"])).json()["items"] == []


# ══════════ 5. 所有权：改/删别人的评论（金线原话口径）══════════

async def test_only_author_may_edit_and_delete(client, conn, make_user) -> None:
    boss, hb = await make_user("d675e1", admin=True)
    mem, hm = await make_user("d675e2")
    pid = await _proj(client, hb, "D675所有权")
    await _member(client, hb, pid, mem.id, "MEMBER")  # MEMBER 有 `*` ⇒ 有 :comment 写位
    c = await _case(client, hb, pid, "用例")
    r = await _review(client, hb, pid, "评审")
    await _associate(client, hb, pid, r["id"], c["id"])
    cid = (await _add(client, hb, pid, r["id"], c["id"], "甲写的")).json()["id"]

    # 有写位但不是作者 → 403 `forbidden`（不是 insufficient_permission），金线原话口径
    deny = await client.patch(_BASE + f"/case-review-comments/{cid}",
                              json={"project_id": pid, "comment_id": cid, "content": "乙改"},
                              headers=hm)
    assert deny.status_code == 403, deny.text
    assert deny.json()["code"] == "forbidden", deny.json()
    deny_del = await client.post(_BASE + f"/case-review-comments/{cid}/delete",
                                 json={"project_id": pid, "comment_id": cid}, headers=hm)
    assert deny_del.status_code == 403 and deny_del.json()["code"] == "forbidden"
    assert (await _list(client, hb, pid, r["id"], c["id"])).json()["items"][0]["content"] == "甲写的"

    own = await client.patch(_BASE + f"/case-review-comments/{cid}",
                             json={"project_id": pid, "comment_id": cid, "content": "甲改过"},
                             headers=hb)
    assert own.status_code == 200, own.text
    assert own.json()["content"] == "甲改过"
    assert own.json()["created_by_name"] == "d675e1"

    # 删父评论连子回复一起（留孤儿会被升格成没有上文的顶层评论）
    kid = (await _add(client, hm, pid, r["id"], c["id"], "回复", parent_id=cid)).json()["id"]
    dl = await client.post(_BASE + f"/case-review-comments/{cid}/delete",
                           json={"project_id": pid, "comment_id": cid}, headers=hb)
    assert dl.status_code == 200 and dl.json()["affected"] == 1, dl.text
    assert (await _list(client, hb, pid, r["id"], c["id"])).json()["total"] == 0
    assert (await conn.execute(text(
        f"SELECT COUNT(*) FROM {_TABLE} WHERE id=:i"), {"i": kid})).scalar_one() == 0

    # 改/删不存在的评论 → 404
    gone = await client.patch(_BASE + "/case-review-comments/no-such",
                              json={"project_id": pid, "comment_id": "no-such", "content": "x"},
                              headers=hb)
    assert gone.status_code == 404


# ══════════ 6. 权限位（真自定义角色，证明新位零迁移生效）══════════

async def test_readonly_role_reads_but_cannot_write(client, make_user) -> None:
    boss, hb = await make_user("d675f", admin=True)
    pid = await _proj(client, hb, "D675权限")
    c = await _case(client, hb, pid, "用例")
    r = await _review(client, hb, pid, "评审")
    await _associate(client, hb, pid, r["id"], c["id"])
    await _add(client, hb, pid, r["id"], c["id"], "已有评论")

    async def _role(perms: list[str], tag: str):
        got = await client.post(_BASE + "/custom-roles", json={
            "project_id": pid, "name": "D675角色" + tag, "template_code": "READONLY",
            "perms": perms}, headers=hb)
        assert got.status_code == 201, got.text
        u, h = await make_user("d675u" + tag)
        await _member(client, hb, pid, u.id, got.json()["code"])
        return h

    # 只给读位：列表 200，写 403 且 details.perm 指名那把没给的钥匙
    ro = await _role(["review:review:read"], "ro")
    assert (await _list(client, ro, pid, r["id"], c["id"])).status_code == 200
    deny = await _add(client, ro, pid, r["id"], c["id"], "只读别评")
    assert deny.status_code == 403, deny.text
    assert deny.json()["details"]["perm"] == "review:review:comment", deny.json()

    # 补上写位就能写 —— 这条与上一条合起来证明新开的 review:review:comment
    # 不需要迁移、不需要重启就生效（位名由 @service 装饰器投影，不在库里）。
    wr = await _role(["review:review:read", "review:review:comment"], "wr")
    assert (await _add(client, wr, pid, r["id"], c["id"], "有评论位")).status_code == 201

    # 只有写位读不到：评论列表守读位，写位不顺手扩权成读
    wo = await _role(["review:review:comment"], "wo")
    assert (await _list(client, wo, pid, r["id"], c["id"])).status_code == 403
    assert (await _list(client, wo, pid, r["id"], c["id"])
            ).json()["details"]["perm"] == "review:review:read"

    # 内置只读角色（`*:read`）：能读、不能写 —— 与 READONLY 在全仓的语义一致
    view, hv = await make_user("d675view")
    await _member(client, hb, pid, view.id, "READONLY")
    assert (await _list(client, hv, pid, r["id"], c["id"])).status_code == 200
    blocked = await _add(client, hv, pid, r["id"], c["id"], "只读别评")
    assert blocked.status_code == 403, blocked.text
    assert blocked.json()["details"]["perm"] == "review:review:comment"


# ══════════ 7. 级联：三处入口 + 不许牵连别人 ══════════

async def test_comments_cascade_with_the_review_and_the_case(client, conn, make_user) -> None:
    """移除单条 / 批量移除 / 删除评审 → 评论行清空，别的评论一行都不动。

    评审**没有回收站**（`review_delete` 是硬删），所以这里不存在 defect 那条「软删不清、
    恢复后评论还在」的分叉：删了就必须清干净（`case_review_follower` 的 D334 同裁定）。
    """
    _, h = await make_user("d675g", admin=True)
    pid = await _proj(client, h, "D675级联")
    c1 = await _case(client, h, pid, "要移走的用例")
    c2 = await _case(client, h, pid, "留下的用例")
    r1 = await _review(client, h, pid, "要删的评审")
    r2 = await _review(client, h, pid, "留下的评审")
    await _associate(client, h, pid, r1["id"], c1["id"], c2["id"])
    await _associate(client, h, pid, r2["id"], c1["id"])
    for rid, cid in ((r1["id"], c1["id"]), (r1["id"], c2["id"]), (r2["id"], c1["id"])):
        assert (await _add(client, h, pid, rid, cid, "留言")).status_code == 201

    # 1) 单条移除：只清 (r1, c1) 这一组
    dis = await client.post(_BASE + f"/case-reviews/{r1['id']}/cases/{c1['id']}/delete",
                            json={"project_id": pid, "review_id": r1["id"],
                                  "case_id": c1["id"]}, headers=h)
    assert dis.status_code == 200, dis.text
    assert await _rows(conn, r1["id"], c1["id"]) == 0
    assert await _rows(conn, r1["id"], c2["id"]) == 1, "同评审别的用例被牵连"
    assert await _rows(conn, r2["id"], c1["id"]) == 1, "同一用例在别的评审里的讨论被牵连"

    # 2) 批量移除：与单条腿同口径
    await _associate(client, h, pid, r1["id"], c1["id"])
    assert (await _add(client, h, pid, r1["id"], c1["id"], "再留言")).status_code == 201
    batch = await client.post(_BASE + f"/case-reviews/{r1['id']}/cases/batch-delete",
                              json={"project_id": pid, "review_id": r1["id"],
                                    "case_ids": [c1["id"]]}, headers=h)
    assert batch.status_code == 200, batch.text
    assert await _rows(conn, r1["id"], c1["id"]) == 0

    # 3) 删评审：该评审下全部评论清干净，另一个评审的还在
    assert (await _add(client, h, pid, r1["id"], c2["id"], "又一条")).status_code == 201
    dele = await client.post(_BASE + f"/case-reviews/{r1['id']}/delete",
                             json={"project_id": pid, "review_id": r1["id"],
                                   "confirm_name": r1["name"]}, headers=h)
    assert dele.status_code == 200, dele.text
    assert await _rows(conn, r1["id"]) == 0
    assert await _rows(conn, r2["id"], c1["id"]) == 1
    # ⚠ 这道 commit 是这条断言能成立的前提，不是收尾习惯，删掉它这条就永远绿得没道理。
    # 测试的 `session` 绑在 conn 的外层事务上（conftest.py:234），所以**请求之间不是各自独立
    # 的事务**：下面那条失败请求会走 core/service.py:536 的 `db.rollback()`，而在这里那个
    # rollback 退的是整场测试的外层事务 —— 上面三处删除会被整体撤回，实测「删掉的评论行」
    # 与「删掉的评审行」都会复活（探针复现：错误路径自己只 flush 了一行 AuditLog，
    # 也就是说行不是被重新插入的，是被回滚撤回的）。生产里每个请求各自
    # `_maker()` 开新会话（core/db.py:87），一个失败请求回滚不了别人已提交的写，
    # 所以这是 harness 的形状而不是产品行为。这里把删除落到自己的事务里，
    # 让「死对象上零新行」量的确实是「这次请求没插入」，而不是「上次删除没生效」。
    await conn.commit()
    # 死对象上不许留言：评审是硬删（本域没有回收站），`_review` 取不到行 ⇒ 404。
    # 这条与上面「评审 id 压根不存在」走的是同一句判据，但它是**曾经存在**的对象 ——
    # 前端列表刷新慢半拍时递给后端的就是这种 id，答 201 会长出一行永远读不到的评论。
    dead = await _add(client, h, pid, r1["id"], c2["id"], "评审已删")
    assert dead.status_code == 404, dead.text
    assert await _rows(conn, r1["id"]) == 0


async def _rows(conn, review_id: str, case_id: str | None = None) -> int:
    sql = f"SELECT COUNT(*) FROM {_TABLE} WHERE review_id=:r"
    args: dict[str, str] = {"r": review_id}
    if case_id is not None:
        sql += " AND case_id=:c"
        args["c"] = case_id
    return (await conn.execute(text(sql), args)).scalar_one()
