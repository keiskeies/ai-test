"""D676 刀：功能用例「批量移动到模块」。

对标的是 `api_test.services.api_definition_batch_move`（以及 ui/adb 两个 batch_move）：
四套批量移动同形，前端才能只写一个移动组件。所以本文件钉的**不是**新语义，而是
「功能用例这一路没有偷偷长成第五种形状」。

钉的契约（逐条对应 services.functional_case_batch_move）：

1. **移动生效**：两条一起移 → 两条 module_id 都变、`moved` 是真实条数、`updated_by` 落账。
   只动模块与更新人：名称/优先级/描述/模板值一根毫毛不动（移动不是覆盖内容）。
2. **module_id=null = 移到未分类**：与单条 PATCH 的 module_set+null 同口径。批量移动端点
   的语义就是「移动」，所以不需要 module_set 声明位——那会让它长成第五种形状。
3. **全有或全无**：混入不存在 / 已回收 / 别项目的 id → 404，且**同批那条正常用例一行都不动**；
   缺的 id 全列进 `details.case_ids`（分母是用户勾的那批，不许悄悄缩成能移的那几条）。
4. **目标模块必须是本项目、未回收的模块**：跨项目与不存在同码同文案，不泄露存在性；
   回收站里的模块同样 404（与单条 PATCH 用同一个 `_module` helper，两处不许分叉）。
5. **重复 id → 422 整批不动**；**空列表 → 422**（schema min_length=1）。
6. **权限**：走 `functional:case:update`；READONLY（只有 *:read）→ 403 且 `details.perm`
   指名这一位，库里的模块归属一动不动。
"""
from __future__ import annotations

from sqlalchemy import text

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _module(client, h, pid: str, name: str) -> dict:
    r = await client.post(_BASE + "/functional-modules",
                          json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _case(client, h, pid: str, name: str, **kw) -> dict:
    r = await client.post(_BASE + "/functional-cases",
                          json={"project_id": pid, "name": name, **kw}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _move(client, h, pid: str, ids: list[str], **kw):
    return await client.post(_BASE + "/functional-cases/batch-move",
                             json={"project_id": pid, "case_ids": ids, **kw}, headers=h)


async def _get(client, h, pid: str, cid: str) -> dict:
    r = await client.get(_BASE + f"/functional-cases/{cid}",
                         params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


# ══════════ 1. 移动生效 / 移到未分类 ══════════

async def test_batch_move_into_module_moves_every_row(client, conn, make_user) -> None:
    u, h = await make_user("d676a", admin=True)
    pid = await _proj(client, h, "D676移入")
    mod = await _module(client, h, pid, "登录")
    c1 = await _case(client, h, pid, "用例甲", priority="P0", description="原始描述")
    c2 = await _case(client, h, pid, "用例乙", module_id=(await _module(client, h, pid, "支付"))["id"])

    r = await _move(client, h, pid, [c1["id"], c2["id"]], module_id=mod["id"])
    assert r.status_code == 200, r.text
    assert r.json() == {"ok": True, "moved": 2}
    for cid in (c1["id"], c2["id"]):
        assert (await _get(client, h, pid, cid))["module_id"] == mod["id"]

    # 只动模块与更新人：内容列不改（批量移动不是覆盖内容，同 D232 批量编辑那条纪律）
    a = await _get(client, h, pid, c1["id"])
    assert a["name"] == "用例甲" and a["priority"] == "P0" and a["description"] == "原始描述"
    row = (await conn.execute(
        text("SELECT updated_by FROM functional_case WHERE id=:i"), {"i": c1["id"]})).one()
    assert row.updated_by == u.id, "更新人不落账 = 这一行看起来没人改过"


async def test_batch_move_null_module_means_unfiled(client, make_user) -> None:
    """`module_id=null`（以及干脆不带这个字段）= 移到未分类，与单条 PATCH 同口径。"""
    _, h = await make_user("d676b", admin=True)
    pid = await _proj(client, h, "D676未分类")
    mod = await _module(client, h, pid, "登录")
    c1 = await _case(client, h, pid, "用例甲", module_id=mod["id"])
    c2 = await _case(client, h, pid, "用例乙", module_id=mod["id"])

    r = await _move(client, h, pid, [c1["id"], c2["id"]], module_id=None)
    assert r.status_code == 200, r.text
    assert r.json()["moved"] == 2
    assert (await _get(client, h, pid, c1["id"]))["module_id"] is None
    assert (await _get(client, h, pid, c2["id"]))["module_id"] is None

    # 字段整个缺省走的必须是同一条路：JSON 里 null 与缺省在 Pydantic 都是 None，
    # 前端少传一个字段不该变成「什么都没干」
    again = await _move(client, h, pid, [c1["id"]])
    assert again.status_code == 200, again.text
    assert (await _get(client, h, pid, c1["id"]))["module_id"] is None


# ══════════ 2. 全有或全无 ══════════

async def test_batch_move_is_all_or_nothing(client, conn, make_user) -> None:
    """混一个不存在的 id → 404，且同批那条正常用例的 module_id 一动不动。"""
    _, h = await make_user("d676c", admin=True)
    pid = await _proj(client, h, "D676全有全无")
    mod = await _module(client, h, pid, "登录")
    alive = await _case(client, h, pid, "正常")
    trashed = await _case(client, h, pid, "回收站")
    pid_b = await _proj(client, h, "D676别项目")
    foreign = await _case(client, h, pid_b, "别项目的用例")

    d = await client.post(_BASE + f"/functional-cases/{trashed['id']}/delete",
                          json={"project_id": pid, "case_id": trashed["id"]}, headers=h)
    assert d.status_code == 200, d.text

    # 三种「拿不到」同码同文案：不存在 / 已回收 / 在别项目（后者不泄露存在性）
    r = await _move(client, h, pid, [alive["id"], "no-such-case"], module_id=mod["id"])
    assert r.status_code == 404, r.text
    assert r.json()["code"] == "not_found"
    assert "no-such-case" in r.json()["details"]["case_ids"]
    assert (await _get(client, h, pid, alive["id"]))["module_id"] is None

    r = await _move(client, h, pid, [alive["id"], trashed["id"]], module_id=mod["id"])
    assert r.status_code == 404, r.text
    assert r.json()["details"]["case_ids"] == [trashed["id"]]
    assert (await _get(client, h, pid, alive["id"]))["module_id"] is None

    r = await _move(client, h, pid, [alive["id"], foreign["id"]], module_id=mod["id"])
    assert r.status_code == 404, r.text
    assert r.json()["details"]["case_ids"] == [foreign["id"]]

    # 三次拒绝之后仍然一行未动（不是「先把能移的移完再报错」）
    assert (await _get(client, h, pid, alive["id"]))["module_id"] is None
    trashed_row = (await conn.execute(
        text("SELECT module_id, status FROM functional_case WHERE id=:i"),
        {"i": trashed["id"]})).one()
    assert trashed_row.module_id is None and trashed_row.status == "recycled"
    foreign_row = (await conn.execute(
        text("SELECT module_id FROM functional_case WHERE id=:i"),
        {"i": foreign["id"]})).scalar_one()
    assert foreign_row is None


async def test_target_module_must_be_here_and_not_recycled(client, make_user) -> None:
    """目标模块不存在 / 在别项目 / 在回收站 → 都是 404，用例不许被塞进去。"""
    _, h = await make_user("d676d", admin=True)
    pid = await _proj(client, h, "D676目标模块")
    c = await _case(client, h, pid, "用例甲")

    r = await _move(client, h, pid, [c["id"]], module_id="no-such-module")
    assert r.status_code == 404, r.text
    assert r.json()["details"]["module_id"] == "no-such-module"

    _, h2 = await make_user("d676d_other")
    pid_b = await _proj(client, h2, "D676别人的项目")
    foreign = await _module(client, h2, pid_b, "别人的模块")
    r = await _move(client, h, pid, [c["id"]], module_id=foreign["id"])
    assert r.status_code == 404, r.text

    doomed = await _module(client, h, pid, "要回收的模块")
    d = await client.post(_BASE + f"/functional-modules/{doomed['id']}/delete",
                          json={"project_id": pid}, headers=h)
    assert d.status_code == 200, d.text
    r = await _move(client, h, pid, [c["id"]], module_id=doomed["id"])
    assert r.status_code == 404, r.text

    assert (await _get(client, h, pid, c["id"]))["module_id"] is None


# ══════════ 3. 入参形状 ══════════

async def test_duplicate_and_empty_id_lists_rejected(client, conn, make_user) -> None:
    """重复 id → 422（不是「移两次」）；空列表 → 422。两条都整批不动。"""
    _, h = await make_user("d676e", admin=True)
    pid = await _proj(client, h, "D676入参")
    mod = await _module(client, h, pid, "登录")
    c = await _case(client, h, pid, "用例甲")

    r = await _move(client, h, pid, [c["id"], c["id"]], module_id=mod["id"])
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "validation_failed"
    assert r.json()["details"]["case_ids"] == [c["id"], c["id"]]

    r = await _move(client, h, pid, [], module_id=mod["id"])
    assert r.status_code == 422, r.text

    assert (await _get(client, h, pid, c["id"]))["module_id"] is None


# ══════════ 4. 权限 ══════════

async def test_readonly_cannot_batch_move(client, conn, make_user) -> None:
    _, h = await make_user("d676f", admin=True)
    pid = await _proj(client, h, "D676只读")
    mod = await _module(client, h, pid, "登录")
    c = await _case(client, h, pid, "用例甲")

    ro, roh = await make_user("d676f_ro")
    g = await client.put(_BASE + f"/projects/{pid}/members/{ro.id}",
                         json={"role_code": "READONLY"}, headers=h)
    assert g.status_code == 200, g.text

    r = await _move(client, roh, pid, [c["id"]], module_id=mod["id"])
    assert r.status_code == 403, r.text
    assert r.json()["code"] == "insufficient_permission"
    assert r.json()["details"]["perm"] == "functional:case:update"

    row = (await conn.execute(
        text("SELECT module_id FROM functional_case WHERE id=:i"), {"i": c["id"]})).scalar_one()
    assert row is None, "权限被拒之后模块归属不许已经改了"
