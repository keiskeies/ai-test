"""缺口② 判据刀：计划评论（`plan_comment`）。

金线是 test_d675_review_case_comment.py（评审评论）、test_d197_case_comment_relation.py
（功能用例评论）与 defect 的评论面：四套评论必须逐字段、逐口径同形，所以本文件钉的
**不是新功能**，而是「这一套和那三套一模一样」加上计划域独有的三条（单根父指针 plan_id、
无回收站 ⇒ 删计划级联、独立评论位 testplan:plan:comment）。

钉的契约（逐条对应 testplan/services.py 末尾那段 plan_comment_*）：

1. **迁移形状**：表在、列集合与三份金线同形（差别只有父指针根数：计划一根 plan_id）、
   三根索引、零外键。索引名从**真库**读回来钉。
2. **作者名一次 join**：评论作者的显示名出现在出参里；解名的 SELECT 条数**不随评论条数
   增长**（N+1 只能数实际发往 MySQL 的 SQL）。
3. **入参校验**：空正文 422（min_length=1，与三份金线同值）。
4. **父对象门**：计划不存在 404、跨项目计划 404（**而且零新行** —— 报错但不落行才是真拒绝）。
5. **两层嵌套**：回复自动带 reply_user_id = 父评论作者；回复挂在回复上 422；
   父评论属于别的计划 → 404。
6. **所有权口径 = 三份金线的原话**：改/删别人的评论 403 forbidden，改/删自己的生效，
   删父评论连子回复一起删。不给管理员开后门。
7. **权限位**：读走 testplan:plan:read、写走 testplan:plan:comment（新开位）；自定义只读
   角色能列表、写/改/删各 403 且 details.perm 指名缺的那把钥匙。**这一条同时证明新开的位
   零迁移就能生效**（位名由 @service 装饰器投影，不在库里）。
8. **级联**：删计划 → 评论行清空，且**别的计划的评论不受牵连**。
"""
from __future__ import annotations

from sqlalchemy import text

_BASE = "/api/v1"
_TABLE = "plan_comment"
# 与 functional/models.py / defect/models.py / review/models.py 的评论表逐字段对照：
# 只有父指针不同（功能用例/缺陷一根 case_id/defect_id，评审两根 review_id+case_id，
# 计划一根 plan_id），其余必须一字不差。
_COLUMNS = {"id", "project_id", "plan_id", "parent_id", "content",
            "reply_user_id", "created_by", "created_at", "updated_at"}


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, h, pid: str, uid: str, role: str) -> None:
    r = await client.put(_BASE + f"/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _plan(client, h, pid: str, name: str) -> dict:
    r = await client.post(_BASE + "/plans", json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _add(client, h, pid: str, plan_id: str, content: str, **kw):
    return await client.post(_BASE + f"/plans/{plan_id}/comments",
                             json={"project_id": pid, "content": content, **kw}, headers=h)


async def _list(client, h, pid: str, plan_id: str):
    return await client.get(_BASE + f"/plans/{plan_id}/comments",
                            params={"project_id": pid}, headers=h)


async def _count(conn, pid: str) -> int:
    return (await conn.execute(text(
        f"SELECT COUNT(*) FROM {_TABLE} WHERE project_id=:p"), {"p": pid})).scalar_one()


async def _rows(conn, plan_id: str) -> int:
    return (await conn.execute(text(
        f"SELECT COUNT(*) FROM {_TABLE} WHERE plan_id=:p"), {"p": plan_id})).scalar_one()


# ══════════ 1. 迁移形状 ══════════

async def test_migration_shape_matches_the_three_golden_comments(conn) -> None:
    """表在、列集合与三份金线同形、三根索引、零外键。

    索引名从真库读（ix_<表>_<列> 是 alembic 对 index=True 的默认命名）：写死名字的话，
    命名约定哪天变了这条会跟着一起变绿，等于没钉。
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
    assert _TABLE in got["tables"], "0112 没建表：pytest 建库时 upgrade head 没吃到这条迁移"
    assert set(got["cols"]) == _COLUMNS, (
        f"评论表的列集合与金线分叉：多 {set(got['cols']) - _COLUMNS} / "
        f"少 {_COLUMNS - set(got['cols'])}")
    assert got["pk"] == ("id",)
    assert got["idx"] == {f"ix_{_TABLE}_{c}" for c in
                         ("project_id", "plan_id", "parent_id")}, got["idx"]
    assert got["fks"] == [], "全库无外键纪律：级联必须写在 services 里"
    # parent_id 可空（顶层评论）、created_by 非空、content 非空、reply_user_id 可空。
    assert got["cols"]["parent_id"]["nullable"] is True
    assert got["cols"]["reply_user_id"]["nullable"] is True
    assert got["cols"]["created_by"]["nullable"] is False
    assert got["cols"]["content"]["nullable"] is False


# ══════════ 2. 发得出、读得回、带作者名，且不解名不解成 N+1 ══════════

async def test_add_then_list_carries_author_name_without_n_plus_one(
    client, session, make_user
) -> None:
    """作者显示名在出参里；且解名的 SELECT 条数不随评论条数长。"""
    from sqlalchemy import event

    _, h = await make_user("gap2a", admin=True, name="评论甲")
    pid = await _proj(client, h, "缺口2评论")
    p = await _plan(client, h, pid, "缺口2计划")

    for i in range(3):
        got = await _add(client, h, pid, p["id"], f"第{i}条")
        assert got.status_code == 201, got.text

    captured: list[str] = []

    def _hook(conn_, cursor, statement, parameters, context, executemany) -> None:
        captured.append(statement)

    def _selects() -> int:
        return len([s for s in captured if s.lstrip().upper().startswith("SELECT")])

    bind = session.get_bind()
    sync = getattr(bind, "sync_connection", bind)
    engine = getattr(getattr(sync, "engine", sync), "sync_engine", sync)

    captured.clear()
    event.listen(engine, "before_cursor_execute", _hook)
    try:
        first = await _list(client, h, pid, p["id"])
        assert first.status_code == 200, first.text
        n3 = _selects()
    finally:
        event.remove(engine, "before_cursor_execute", _hook)

    # 两个窗口里**只放列表请求**：写请求会走审计 SELECT，算进窗口就失去相等断言的意义。
    await _add(client, h, pid, p["id"], "第四条")
    await _add(client, h, pid, p["id"], "第五条")

    captured.clear()
    event.listen(engine, "before_cursor_execute", _hook)
    try:
        second = await _list(client, h, pid, p["id"])
        assert second.status_code == 200, second.text
        n5 = _selects()
    finally:
        event.remove(engine, "before_cursor_execute", _hook)

    assert n3 > 0, "一条 SELECT 都没抓到：钩子没挂上，本例在证空气"
    assert n3 == n5, (f"3 条评论发 {n3} 条 SELECT、5 条发 {n5} 条 —— 解名退化成逐条查询")
    body = first.json()
    assert body["total"] == 3
    assert {x["content"] for x in body["items"]} == {"第0条", "第1条", "第2条"}
    assert body["items"][0]["created_by_name"] == "评论甲"
    assert body["items"][0]["created_at"].endswith("+00:00"), (
        "时刻列必须走模型侧 UtcDateTime（TimestampMixin）：出参形状与三份金线一致")
    assert second.json()["total"] == 5


# ══════════ 3. 入参校验与父对象门 ══════════

async def test_blank_content_is_422(client, conn, make_user) -> None:
    _, h = await make_user("gap2b", admin=True)
    pid = await _proj(client, h, "缺口2空正文")
    p = await _plan(client, h, pid, "计划")

    blank = await _add(client, h, pid, p["id"], "")
    assert blank.status_code == 422, blank.text
    assert await _count(conn, pid) == 0
    # 金线不 strip（四套评论同口径），所以「纯空格」过的是 min_length；
    spaces = await _add(client, h, pid, p["id"], "   ")
    assert spaces.status_code == 201, spaces.text


async def test_missing_and_cross_project_are_404(client, conn, make_user) -> None:
    _, h = await make_user("gap2c", admin=True)
    pid = await _proj(client, h, "缺口2门A")
    pid2 = await _proj(client, h, "缺口2门B")
    p = await _plan(client, h, pid, "A项目计划")
    other = await _plan(client, h, pid2, "B项目计划")

    # 1) 计划 id 不存在 → 404（留言与列表都照面）
    assert (await _add(client, h, pid, "no-such-plan", "留言")).status_code == 404
    assert (await _list(client, h, pid, "no-such-plan")).status_code == 404
    # 2) 跨项目：拿 B 的真实计划 id 配 A 的项目 id（两道 tenant 门各自都过，
    #    只有「计划不属于这个项目」这一条能拦）→ 404 且零新行。
    cross = await _add(client, h, pid, other["id"], "串门的")
    assert cross.status_code == 404, cross.text
    # 反向：拿 A 的计划 id 配 B 的项目 id 同样 404。
    cross2 = await _add(client, h, pid2, p["id"], "串门的")
    assert cross2.status_code == 404, cross2.text
    assert await _count(conn, pid) == 0 and await _count(conn, pid2) == 0, \
        "报错却没落行才算拒绝"


# ══════════ 4. 两层嵌套 ══════════

async def test_two_level_nesting_reply_user_and_depth_guard(client, make_user) -> None:
    boss, hb = await make_user("gap2d1", admin=True, name="计划人甲")
    mem, hm = await make_user("gap2d2", name="计划人乙")
    pid = await _proj(client, hb, "缺口2嵌套")
    await _member(client, hb, pid, mem.id, "MEMBER")
    p1 = await _plan(client, hb, pid, "计划一")
    p2 = await _plan(client, hb, pid, "计划二")

    root = await _add(client, hb, pid, p1["id"], "顶层评论")
    assert root.status_code == 201, root.text
    rid = root.json()["id"]
    # 被回复者由服务端从父评论算（客户端报不出别人），与三份金线同口径
    child = await _add(client, hm, pid, p1["id"], "回复", parent_id=rid)
    assert child.status_code == 201, child.text
    assert child.json()["reply_user_id"] == boss.id
    assert child.json()["reply_user_name"] == "计划人甲"

    grand = await _add(client, hm, pid, p1["id"], "三层", parent_id=child.json()["id"])
    assert grand.status_code == 422, grand.text
    assert grand.json()["code"] == "bad_request"

    # 父评论必须挂在同一个计划：只校 project_id 会让两个计划的评论流互相串
    elsewhere = await _add(client, hm, pid, p2["id"], "串", parent_id=rid)
    assert elsewhere.status_code == 404, elsewhere.text

    tree = await _list(client, hb, pid, p1["id"])
    assert tree.status_code == 200, tree.text
    assert tree.json()["total"] == 2
    assert [x["content"] for x in tree.json()["items"]] == ["顶层评论"]
    assert tree.json()["items"][0]["children"][0]["content"] == "回复"
    # 另一个计划的评论流不受影响（父指针真的在收范围）
    assert (await _list(client, hb, pid, p2["id"])).json()["items"] == []


# ══════════ 5. 所有权：改/删别人的评论（金线原话口径）══════════

async def test_only_author_may_edit_and_delete(client, conn, make_user) -> None:
    boss, hb = await make_user("gap2e1", admin=True)
    mem, hm = await make_user("gap2e2")
    pid = await _proj(client, hb, "缺口2所有权")
    await _member(client, hb, pid, mem.id, "MEMBER")  # MEMBER 有 `*` ⇒ 有 :comment 写位
    p = await _plan(client, hb, pid, "计划")
    cid = (await _add(client, hb, pid, p["id"], "甲写的")).json()["id"]

    # 有写位但不是作者 → 403 forbidden（不是 insufficient_permission），金线原话口径
    deny = await client.patch(_BASE + f"/plan-comments/{cid}",
                              json={"project_id": pid, "comment_id": cid, "content": "乙改"},
                              headers=hm)
    assert deny.status_code == 403, deny.text
    assert deny.json()["code"] == "forbidden", deny.json()
    deny_del = await client.post(_BASE + f"/plan-comments/{cid}/delete",
                                 json={"project_id": pid, "comment_id": cid}, headers=hm)
    assert deny_del.status_code == 403 and deny_del.json()["code"] == "forbidden"
    assert (await _list(client, hb, pid, p["id"])).json()["items"][0]["content"] == "甲写的"

    own = await client.patch(_BASE + f"/plan-comments/{cid}",
                             json={"project_id": pid, "comment_id": cid, "content": "甲改过"},
                             headers=hb)
    assert own.status_code == 200, own.text
    assert own.json()["content"] == "甲改过"

    # 删父评论连子回复一起（留孤儿会被升格成没有上文的顶层评论）
    kid = (await _add(client, hm, pid, p["id"], "回复", parent_id=cid)).json()["id"]
    dl = await client.post(_BASE + f"/plan-comments/{cid}/delete",
                           json={"project_id": pid, "comment_id": cid}, headers=hb)
    assert dl.status_code == 200 and dl.json()["affected"] == 1, dl.text
    assert (await _list(client, hb, pid, p["id"])).json()["total"] == 0
    assert (await conn.execute(text(
        f"SELECT COUNT(*) FROM {_TABLE} WHERE id=:i"), {"i": kid})).scalar_one() == 0

    # 改/删不存在的评论 → 404
    gone = await client.patch(_BASE + "/plan-comments/no-such",
                              json={"project_id": pid, "comment_id": "no-such", "content": "x"},
                              headers=hb)
    assert gone.status_code == 404


# ══════════ 6. 权限位（真自定义角色，证明新位零迁移生效）══════════

async def test_readonly_role_reads_but_cannot_write(client, make_user) -> None:
    boss, hb = await make_user("gap2f", admin=True)
    pid = await _proj(client, hb, "缺口2权限")
    p = await _plan(client, hb, pid, "计划")
    await _add(client, hb, pid, p["id"], "已有评论")

    async def _role(perms: list[str], tag: str):
        got = await client.post(_BASE + "/custom-roles", json={
            "project_id": pid, "name": "缺口2角色" + tag, "template_code": "READONLY",
            "perms": perms}, headers=hb)
        assert got.status_code == 201, got.text
        u, h = await make_user("gap2u" + tag)
        await _member(client, hb, pid, u.id, got.json()["code"])
        return h

    # 只给读位：列表 200，写 403 且 details.perm 指名那把没给的钥匙
    ro = await _role(["testplan:plan:read"], "ro")
    assert (await _list(client, ro, pid, p["id"])).status_code == 200
    deny = await _add(client, ro, pid, p["id"], "只读别评")
    assert deny.status_code == 403, deny.text
    assert deny.json()["details"]["perm"] == "testplan:plan:comment", deny.json()

    # 补上写位就能写 —— 证明新开的 testplan:plan:comment 零迁移生效
    wr = await _role(["testplan:plan:read", "testplan:plan:comment"], "wr")
    assert (await _add(client, wr, pid, p["id"], "有评论位")).status_code == 201

    # 只有写位读不到：评论列表守读位，写位不顺手扩权成读
    wo = await _role(["testplan:plan:comment"], "wo")
    assert (await _list(client, wo, pid, p["id"])).status_code == 403
    assert (await _list(client, wo, pid, p["id"])
            ).json()["details"]["perm"] == "testplan:plan:read"

    # 内置只读角色（`*:read`）：能读、不能写
    view, hv = await make_user("gap2view")
    await _member(client, hb, pid, view.id, "READONLY")
    assert (await _list(client, hv, pid, p["id"])).status_code == 200
    blocked = await _add(client, hv, pid, p["id"], "只读别评")
    assert blocked.status_code == 403, blocked.text
    assert blocked.json()["details"]["perm"] == "testplan:plan:comment"


# ══════════ 7. 级联：删计划 → 评论清空，别的计划不受牵连 ══════════

async def test_comments_cascade_with_plan_delete(client, conn, make_user) -> None:
    """删计划 → 该计划评论行清空，另一个计划的评论一行都不动。

    计划**没有回收站**（plan_delete 是硬删），所以这里不存在 defect 那条「软删不清、
    恢复后评论还在」的分叉：删了就必须清干净。
    """
    _, h = await make_user("gap2g", admin=True)
    pid = await _proj(client, h, "缺口2级联")
    p1 = await _plan(client, h, pid, "要删的计划")
    p2 = await _plan(client, h, pid, "留下的计划")
    assert (await _add(client, h, pid, p1["id"], "留言一")).status_code == 201
    assert (await _add(client, h, pid, p1["id"], "留言二")).status_code == 201
    assert (await _add(client, h, pid, p2["id"], "隔壁留言")).status_code == 201

    dele = await client.request("DELETE", _BASE + f"/plans/{p1['id']}",
                                json={"project_id": pid}, headers=h)
    assert dele.status_code == 200, dele.text
    assert await _rows(conn, p1["id"]) == 0
    assert await _rows(conn, p2["id"]) == 1, "删计划级联按 plan_id 走，不许波及隔壁计划"
    await conn.commit()
    # 死对象上不许留言：计划是硬删，_plan 取不到行 ⇒ 404。
    dead = await _add(client, h, pid, p1["id"], "计划已删")
    assert dead.status_code == 404, dead.text
    assert await _rows(conn, p1["id"]) == 0
