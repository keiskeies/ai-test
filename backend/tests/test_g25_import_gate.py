"""G25 配额门 / G10 归档门的**导入腿**接线（配套 test_g25_quota_gate.py）。

单独成文只为一个理由：那两个文件的提交是一前一后两发（计划要求"一轮一个文件、
每个都配一条超限建不出来的测试"），文件也跟着拆，每一发的测试都当场全绿——
把导入腿的钉子塞进第一发，那发就是带着红测试提交的。

为什么导入腿必须单独钉：`api-import-commit` 一次能落几百行，是最省事的绕门路线。
只插单条创建的门等于没插。
"""
from __future__ import annotations

REQ = {
    "method": "GET",
    "url": "http://127.0.0.1:9999/order/1",
    "headers": [],
    "params": [],
    "body": {"type": "none"},
    "timeout_ms": 5000,
    "assertions": [],
}


async def _setup(client, make_user, account: str, code: str, proj: str):
    """admin（管配额）+ 普通用户（项目负责人，负责建接口）+ 已归档进空间的项目。"""
    _, admin = await make_user(account + "root", admin=True)
    _, h = await make_user(account)
    r = await client.post("/api/v1/system/orgs", headers=admin,
                          json={"name": "导入配额组织", "code": code})
    assert r.status_code == 201, r.text
    r = await client.post("/api/v1/system/workspaces", headers=admin,
                          json={"org_id": r.json()["id"], "name": "导入配额空间"})
    assert r.status_code == 201, r.text
    ws_id = r.json()["id"]
    # 项目由普通用户建：create_project 当场把创建人加成 PROJECT_ADMIN
    # （project_services.py:151），用 admin 建再补成员测的是另一条授权路径。
    r = await client.post("/api/v1/projects", headers=h, json={"name": proj})
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    r = await client.post("/api/v1/system/workspaces/projects/assign", headers=admin,
                          json={"workspace_id": ws_id, "target_project_id": pid})
    assert r.status_code == 200, r.text
    return admin, h, ws_id, pid


async def _quota(client, admin, ws_id, body) -> None:
    r = await client.post("/api/v1/system/workspaces/quota/update", headers=admin,
                          json={"workspace_id": ws_id, **body})
    assert r.status_code == 200, r.text


def _item(name: str) -> dict:
    return {"name": name, "method": "GET", "path": "/imp/" + name, "request": REQ,
            "strategy": "overwrite"}


async def test_api_import_leg_is_gated(client, make_user) -> None:
    """导入腿撞的是同一道门、同一句人话，且不是一刀切禁导入。"""
    admin, h, ws_id, pid = await _setup(client, make_user, "g25i1", "g25ic1", "导入试验田")
    await _quota(client, admin, ws_id, {"limits": {"api": 0}, "hard_enforce": True})

    # 上限 0（= 一格都不给）：带新增的批量导入直接 409，文案与单条创建同一份
    r = await client.post("/api/v1/api-import-commit", headers=h, json={
        "project_id": pid, "items": [_item("导入甲")]})
    assert r.status_code == 409 and r.json()["code"] == "quota_exceeded", f"{r.status_code} {r.text}"
    assert "接口数" in r.json()["message"]

    # 放开限额 → 同一批立刻进得来（门随配额走，不是「导入这条路上永远不许写」）
    await _quota(client, admin, ws_id, {"limits": {"api": 5}})
    r = await client.post("/api/v1/api-import-commit", headers=h, json={
        "project_id": pid, "items": [_item("导入甲"), _item("导入乙")]})
    assert r.status_code == 200 and r.json()["created"] == 2, f"{r.status_code} {r.text}"

    # 停用「接口测试」模块同样拦导入（模块开关不只是给单条创建看的）
    await _quota(client, admin, ws_id, {"enabled_modules": {"api": False}})
    r = await client.post("/api/v1/api-import-commit", headers=h, json={
        "project_id": pid, "items": [_item("导入丙")]})
    assert r.status_code == 409 and r.json()["code"] == "module_disabled", f"{r.status_code} {r.text}"


async def test_api_import_adding_is_the_real_batch_size(client, make_user) -> None:
    """`adding` 必须等于**本批真新增的条数**——两个方向都钉。

    数字是挑过的（上限 3）：
    - 用量 2 时导「3 条新增」：真批量 2+3=5 > 3 → 409；写死 adding=1 会算成 2+1≤3
      → 放行，然后一次多出 3 行（用量变 5）。变异实测：改成 adding=1 这一条必红。
    - 用量 2 时导「1 覆盖 + 1 新增」：只该加 1 行 → 2+1=3 ≤ 3 → 200；把整批条数当
      adding 会算成 2+2=4 > 3 → 误拦。覆盖不是新增，拦它就是把导入的门修得比单条
      创建还严，那是另一种假口径。
    """
    admin, h, ws_id, pid = await _setup(client, make_user, "g25i2", "g25ic2", "混合导入田")

    async def _commit(*names: str):
        return await client.post("/api/v1/api-import-commit", headers=h, json={
            "project_id": pid, "items": [_item(n) for n in names]})

    await _quota(client, admin, ws_id, {"limits": {"api": 3}, "hard_enforce": True})
    r = await _commit("甲", "乙")  # 用量 0 → 2，正好留下「还能建 1 条」的余量
    assert r.status_code == 200 and r.json()["created"] == 2, f"{r.status_code} {r.text}"

    r = await _commit("丙", "丁", "戊")
    assert r.status_code == 409 and r.json()["code"] == "quota_exceeded", f"{r.status_code} {r.text}"
    assert "本次新增 3" in r.json()["message"], r.json()["message"]
    listed = (await client.get("/api/v1/api-definitions", params={"project_id": pid},
                               headers=h)).json()
    assert len(listed["items"]) == 2  # 409 是真没落库，不是「报个错继续写」

    r = await _commit("甲", "己")  # 甲已存在 = 覆盖，己是新增 → 真只加 1 行
    assert r.status_code == 200, f"{r.status_code} {r.text}"
    assert (r.json()["created"], r.json()["updated"]) == (1, 1), r.text


async def test_api_import_leg_respects_archive_gate(client, make_user) -> None:
    """导入腿也吃归档门：那一发里插的不只配额门，`ensure_project_writable` 同样得测。"""
    admin, h, ws_id, pid = await _setup(client, make_user, "g25i3", "g25ic3", "归档导入田")
    await _quota(client, admin, ws_id, {"limits": {"api": 99}, "hard_enforce": True})

    r = await client.patch(f"/api/v1/projects/{pid}", headers=h, json={"archived": True})
    assert r.status_code == 200 and r.json()["archived"] is True, r.text
    r = await client.post("/api/v1/api-import-commit", headers=h, json={
        "project_id": pid, "items": [_item("归档里导接口")]})
    assert r.status_code == 403 and r.json()["code"] == "project_archived", f"{r.status_code} {r.text}"

    # 解除归档 → 立刻能导（门不是粘住的）
    r = await client.patch(f"/api/v1/projects/{pid}", headers=h, json={"archived": False})
    assert r.status_code == 200
    r = await client.post("/api/v1/api-import-commit", headers=h, json={
        "project_id": pid, "items": [_item("解除归档后导接口")]})
    assert r.status_code == 200 and r.json()["created"] == 1, f"{r.status_code} {r.text}"
