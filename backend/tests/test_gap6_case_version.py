"""缺口⑥：功能用例版本链（设计 §4.5，对齐 MS test_case 版本语义）。

真实语义守卫（每条都对应一个会被用户看见的谎）：
- 版本链按 ref_id 取：同一条用例的多个版本共享 ref_id，版本链接口按 ref_id 返回全链。
- 编辑插新行（跨版本）：payload 带 version_id 且与当前行不同 + 改了内容字段 → 插新行
  （新 UUID、继承 num/ref_id、旧行 is_latest=0、新行 is_latest=1）。
- 编辑原地 update（同版本 + 空版本）：同 version_id 内编辑、空 version_id 视为默认版本
  内编辑 → 原地 update，不插行（避免无版本项目每次编辑都堆版本链）。
- latest 唯一：同 ref_id 血缘内只有一行 is_latest=1。
- diff 字段级对比：名称/优先级/用例状态/步骤/前置/备注逐字段并排，changed 标记真变化。
- 检出插新行：以旧版本快照插新行（不改历史链），旧行原样不动。
- 存量回填：迁移 0115 把现有行 ref_id 回填为 id、is_latest=1。
- 404/403 门：不存在的用例 404；无权限 403。

本模块由 @service 注册路由；测试导入即 registration。
"""
from __future__ import annotations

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


async def _case(client, h, pid: str, name: str, **kw) -> dict:
    r = await client.post(_BASE + "/functional-cases",
                          json={"project_id": pid, "name": name, **kw}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


# ══════════ 1. 迁移形状：两新列 + num 唯一约束已 drop ══════════
async def test_version_chain_columns_shape(conn) -> None:
    from sqlalchemy import inspect

    def _read(sync_conn) -> dict:
        insp = inspect(sync_conn)
        return {
            "cols": {c["name"]: c for c in insp.get_columns("functional_case")},
            "uq": {u["name"] for u in insp.get_unique_constraints("functional_case")},
        }

    got = await conn.run_sync(_read)
    # 两新列存在：ref_id 可空（旧数据未回填前）、is_latest 非空
    assert got["cols"]["ref_id"]["nullable"] is True
    assert got["cols"]["is_latest"]["nullable"] is False
    # num 唯一约束已 drop（对齐 MS：test_case 本体无任何 num 相关唯一约束）
    assert "uq_functional_case_project_num" not in got["uq"]
    # 没有任何 num 相关唯一约束（版本链里同一条用例所有版本行共享 num/ref_id）
    num_uqs = [n for n in got["uq"] if "num" in n]
    assert num_uqs == [], num_uqs


# ══════════ 2. 版本链按 ref_id 取 + latest 唯一 ══════════
async def test_versions_by_ref_id_and_latest_unique(client, make_user) -> None:
    _, h = await make_user("gap6ver", admin=True)
    pid = await _proj(client, h, "缺口⑥版本链")
    v1 = (await client.get(_BASE + f"/project-versions?project_id={pid}", headers=h)).json()["items"][0]
    v2 = await _version(client, h, pid, "v2.0.0", latest=False)

    # 建一条用例（落默认版本 v1）
    c1 = await _case(client, h, pid, "登录用例", version_id=v1["id"])
    assert c1["version_id"] == v1["id"]

    # 跨版本编辑（version_id 变 + 改内容）→ 插新行
    r = await client.patch(_BASE + "/functional-cases/" + c1["id"],
                           json={"project_id": pid, "name": "登录用例v2",
                                 "version_id": v2["id"], "version_set": True},
                           headers=h)
    assert r.status_code == 200, r.text
    c2 = r.json()
    assert c2["id"] != c1["id"]  # 新行新 UUID
    assert c2["num"] == c1["num"]  # num 继承（跨版本复用）
    assert c2["version_id"] == v2["id"]

    # 版本链按 ref_id 返回全链（两行），latest 唯一
    r = await client.get(_BASE + "/functional-cases/" + c2["id"] + "/versions",
                         params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert len(body["items"]) == 2, body
    latests = [i for i in body["items"] if i["is_latest"]]
    assert len(latests) == 1, body  # latest 唯一
    assert latests[0]["id"] == c2["id"]  # 新行是 latest
    # 老行在链里且 is_latest=false
    old = [i for i in body["items"] if i["id"] == c1["id"]][0]
    assert old["is_latest"] is False
    # num 跨版本复用：两行 num 相同
    assert body["items"][0]["num"] == body["items"][1]["num"] == c1["num"]


# ══════════ 3. 同版本/空版本编辑原地 update（不插行） ══════════
async def test_same_version_edit_updates_in_place(client, make_user) -> None:
    _, h = await make_user("gap6same", admin=True)
    pid = await _proj(client, h, "缺口⑥原地更新")
    v1 = (await client.get(_BASE + f"/project-versions?project_id={pid}", headers=h)).json()["items"][0]
    c1 = await _case(client, h, pid, "登录用例", version_id=v1["id"])

    # 同 version_id 编辑 → 原地 update，不插行
    r = await client.patch(_BASE + "/functional-cases/" + c1["id"],
                           json={"project_id": pid, "name": "登录用例改名",
                                 "version_id": v1["id"], "version_set": True},
                           headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["id"] == c1["id"]  # 还是同一行
    assert r.json()["name"] == "登录用例改名"
    # 版本链只有一行
    r = await client.get(_BASE + "/functional-cases/" + c1["id"] + "/versions",
                         params={"project_id": pid}, headers=h)
    assert len(r.json()["items"]) == 1

    # 空 version_id（不带 version_set）编辑 → 原地 update，不插行
    r = await client.patch(_BASE + "/functional-cases/" + c1["id"],
                           json={"project_id": pid, "name": "登录用例再改名"},
                           headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["id"] == c1["id"]
    r = await client.get(_BASE + "/functional-cases/" + c1["id"] + "/versions",
                         params={"project_id": pid}, headers=h)
    assert len(r.json()["items"]) == 1


# ══════════ 4. diff 字段级对比 ══════════
async def test_diff_field_level(client, make_user) -> None:
    _, h = await make_user("gap6diff", admin=True)
    pid = await _proj(client, h, "缺口⑥diff")
    v1 = (await client.get(_BASE + f"/project-versions?project_id={pid}", headers=h)).json()["items"][0]
    v2 = await _version(client, h, pid, "v2.0.0", latest=False)
    c1 = await _case(client, h, pid, "登录用例", version_id=v1["id"],
                     priority="P1", precondition="已登录")
    r = await client.patch(_BASE + "/functional-cases/" + c1["id"],
                           json={"project_id": pid, "name": "登录用例v2",
                                 "priority": "P0", "version_id": v2["id"], "version_set": True},
                           headers=h)
    c2 = r.json()

    r = await client.post(_BASE + "/functional-cases/diff",
                          json={"project_id": pid, "ref_id": c1["id"],
                                "left_id": c1["id"], "right_id": c2["id"]},
                          headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ref_id"] == c1["id"]
    by_field = {f["field"]: f for f in body["fields"]}
    # 改了的字段：changed=true，left/right 是两版本的值
    assert by_field["name"]["changed"] is True
    assert by_field["name"]["left"] == "登录用例"
    assert by_field["name"]["right"] == "登录用例v2"
    assert by_field["priority"]["changed"] is True
    assert by_field["priority"]["left"] == "P1"
    assert by_field["priority"]["right"] == "P0"
    # 没改的字段：changed=false
    assert by_field["precondition"]["changed"] is False
    assert by_field["precondition"]["left"] == "已登录"


# ══════════ 5. 检出插新行（不改历史链） ══════════
async def test_checkout_inserts_new_row(client, make_user) -> None:
    _, h = await make_user("gap6co", admin=True)
    pid = await _proj(client, h, "缺口⑥检出")
    v1 = (await client.get(_BASE + f"/project-versions?project_id={pid}", headers=h)).json()["items"][0]
    v2 = await _version(client, h, pid, "v2.0.0", latest=False)
    c1 = await _case(client, h, pid, "登录用例", version_id=v1["id"])
    r = await client.patch(_BASE + "/functional-cases/" + c1["id"],
                           json={"project_id": pid, "name": "登录用例v2",
                                 "version_id": v2["id"], "version_set": True},
                           headers=h)
    c2 = r.json()

    # 检出 v1（旧版本行）→ 以旧版本行快照插新行。
    # 口径：版本链的行就是 functional_case 行（同 MS test_case），「检出某版本」=
    # 以那个版本行（case_id）的快照插新行——version_id 参数传的是版本行的 case_id，
    # 不是 project_version 的 id。
    r = await client.post(_BASE + "/functional-cases/checkout",
                          json={"project_id": pid, "case_id": c2["id"], "version_id": c1["id"]},
                          headers=h)
    assert r.status_code == 200, r.text
    c3 = r.json()
    assert c3["id"] != c1["id"] and c3["id"] != c2["id"]  # 新行新 UUID
    assert c3["name"] == "登录用例"  # 快照是 v1 的内容
    assert c3["num"] == c1["num"]  # num 继承

    # 版本链三行，latest 唯一（新行 c3 是 latest）
    r = await client.get(_BASE + "/functional-cases/" + c3["id"] + "/versions",
                         params={"project_id": pid}, headers=h)
    body = r.json()
    assert len(body["items"]) == 3, body
    latests = [i for i in body["items"] if i["is_latest"]]
    assert len(latests) == 1 and latests[0]["id"] == c3["id"], body


# ══════════ 6. 404/403 门 ══════════
async def test_version_endpoints_guards(client, make_user) -> None:
    _, h = await make_user("gap6guard", admin=True)
    pid = await _proj(client, h, "缺口⑥门")
    # 不存在的用例 → 404
    r = await client.get(_BASE + "/functional-cases/nope/versions",
                         params={"project_id": pid}, headers=h)
    assert r.status_code == 404, r.text
    # diff 两个不属于同一用例的版本 → 422
    c1 = await _case(client, h, pid, "用例A")
    c2 = await _case(client, h, pid, "用例B")
    r = await client.post(_BASE + "/functional-cases/diff",
                          json={"project_id": pid, "ref_id": c1["id"],
                                "left_id": c1["id"], "right_id": c2["id"]},
                          headers=h)
    assert r.status_code == 422, r.text


async def test_version_endpoints_need_update_perm(client, make_user) -> None:
    # 无 functional:case:update 权限的用户：检出/跨版本编辑 403
    u, h = await make_user("gap6ro", admin=False)
    pid = await _proj(client, h, "缺口⑥只读")
    # 建项目的人默认有权限；用另一个用户（非项目成员）测 403
    _, h2 = await make_user("gap6out", admin=False)
    r = await client.post(_BASE + "/functional-cases/checkout",
                          json={"project_id": pid, "case_id": "x", "version_id": "y"},
                          headers=h2)
    assert r.status_code == 403, r.text
