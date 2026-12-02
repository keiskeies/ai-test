"""D307：UI / ADB 用例批量移动到模块（模块维度的「移动」这一半）。

D303/D304 已把「左树 + 模块筛选 + 详情选择器」补齐，只剩「批量移动」——
没有它，用户要把 20 条用例归到一个模块，只能一条条开详情改。

钉的契约（两端点同构，纪律抄 D273 批量回收）：
1. 全有或全无：任一 id 不存在/已回收 → 404，整批 **一行不动**（勾的是「这一批」）。
2. 重复 id → 422（拼错列表，不是「移两次」）。
3. module_id 缺省/null = 移到「未分类」（端点语义就是移动，不需要 module_set 声明位）。
4. 目标模块必须是本项目的（跨项目模块 404，不泄露存在性）。
5. 回执 moved = 真实移动条数。
"""
from __future__ import annotations

UI_STEPS = [{"id": "open1", "type": "open", "input": "/ui/login"}]
ADB_STEPS = [{"id": "s1", "type": "home"}]


async def _setup(client, make_user, name):
    _, h = await make_user(name)
    pid = (await client.post("/api/v1/projects", json={"name": name + "_proj"},
                             headers=h)).json()["id"]
    return h, pid


async def _mk_ui_case(client, h, pid, name):
    r = await client.post("/api/v1/ui-cases", json={
        "project_id": pid, "name": name, "steps": UI_STEPS}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _mk_adb_case(client, h, pid, name):
    r = await client.post("/api/v1/adb-cases", json={
        "project_id": pid, "name": name, "steps": ADB_STEPS}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _mk_module(client, h, pid, name, base):
    r = await client.post(base, json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _move(client, h, pid, case_ids, module_id, base):
    body = {"project_id": pid, "case_ids": case_ids}
    if module_id is not None:
        body["module_id"] = module_id
    return await client.post(base, json=body, headers=h)


async def _case(client, h, pid, case_id, base):
    r = await client.get(base + "/" + case_id, params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


# ══════════ UI ══════════

async def test_ui_case_batch_move_into_module_and_back(client, make_user) -> None:
    """移进模块 → 两条 module_id 都变；再移到未分类（不带 module_id）→ 都变 null。"""
    h, pid = await _setup(client, make_user, "d307ui")
    m = await _mk_module(client, h, pid, "登录模块", "/api/v1/ui-modules")
    a = await _mk_ui_case(client, h, pid, "UI用例A")
    b = await _mk_ui_case(client, h, pid, "UI用例B")
    assert a["module_id"] is None

    r = await _move(client, h, pid, [a["id"], b["id"]], m["id"], "/api/v1/ui-cases/batch-move")
    assert r.status_code == 200, r.text
    assert r.json()["moved"] == 2
    for cid in (a["id"], b["id"]):
        assert (await _case(client, h, pid, cid, "/api/v1/ui-cases"))["module_id"] == m["id"]

    # 移到未分类：body 不带 module_id（null 语义）
    r2 = await _move(client, h, pid, [a["id"], b["id"]], None, "/api/v1/ui-cases/batch-move")
    assert r2.status_code == 200, r2.text
    assert r2.json()["moved"] == 2
    for cid in (a["id"], b["id"]):
        assert (await _case(client, h, pid, cid, "/api/v1/ui-cases"))["module_id"] is None


async def test_ui_case_batch_move_is_all_or_nothing(client, make_user) -> None:
    """混一个不存在的 id → 404，**已存在那条的 module_id 也不许变**。"""
    h, pid = await _setup(client, make_user, "d307ui404")
    m = await _mk_module(client, h, pid, "模块", "/api/v1/ui-modules")
    a = await _mk_ui_case(client, h, pid, "UI用例A")

    r = await _move(client, h, pid, [a["id"], "no-such-case"], m["id"],
                    "/api/v1/ui-cases/batch-move")
    assert r.status_code == 404, r.text
    assert "no-such-case" in (r.json().get("details") or {}).get("case_ids", [])
    assert (await _case(client, h, pid, a["id"], "/api/v1/ui-cases"))["module_id"] is None

    # 重复 id → 422（不是「移两次」）
    r2 = await _move(client, h, pid, [a["id"], a["id"]], m["id"], "/api/v1/ui-cases/batch-move")
    assert r2.status_code == 422, r2.text


async def test_ui_case_batch_move_rejects_other_projects_module(client, make_user) -> None:
    """目标模块在别的项目 → 404（跨项目与不存在同码同文案，不泄露存在性）。"""
    h, pid = await _setup(client, make_user, "d307ui2")
    _, h2 = await make_user("d307ui2b")
    pid2 = (await client.post("/api/v1/projects", json={"name": "d307ui2b_proj"},
                              headers=h2)).json()["id"]
    foreign = await _mk_module(client, h2, pid2, "别人的模块", "/api/v1/ui-modules")
    a = await _mk_ui_case(client, h, pid, "UI用例A")

    r = await _move(client, h, pid, [a["id"]], foreign["id"], "/api/v1/ui-cases/batch-move")
    assert r.status_code == 404, r.text
    assert (await _case(client, h, pid, a["id"], "/api/v1/ui-cases"))["module_id"] is None


# ══════════ ADB ══════════

async def test_adb_case_batch_move(client, make_user) -> None:
    """ADB 同构：移进模块 + 全有或全无各一条（两端点共用一套纪律，不许一处严一处松）。"""
    h, pid = await _setup(client, make_user, "d307adb")
    m = await _mk_module(client, h, pid, "支付模块", "/api/v1/adb-modules")
    a = await _mk_adb_case(client, h, pid, "ADB用例A")

    r = await _move(client, h, pid, [a["id"]], m["id"], "/api/v1/adb-cases/batch-move")
    assert r.status_code == 200, r.text
    assert r.json()["moved"] == 1
    assert (await _case(client, h, pid, a["id"], "/api/v1/adb-cases"))["module_id"] == m["id"]

    b = await _mk_adb_case(client, h, pid, "ADB用例B")
    r2 = await _move(client, h, pid, [b["id"], "no-such"], m["id"], "/api/v1/adb-cases/batch-move")
    assert r2.status_code == 404, r2.text
    assert (await _case(client, h, pid, b["id"], "/api/v1/adb-cases"))["module_id"] is None
