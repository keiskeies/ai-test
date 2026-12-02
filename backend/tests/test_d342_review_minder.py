"""D342（A6）：评审脑图（作用域树）—— 只画本评审挂进的功能用例 + 用到的模块子树。

钉的契约（每条都能在 `review/services.py::review_minder_tree` 指到实现）：

1. **树是作用域的**：只画本评审关联的功能用例；没挂进来的模块被裁掉（只补祖先链），
   便签不跨进评审（评审脑图无便签层）。`total_cases` = 本评审关联条数。
2. **结论字段跟关联走**：用例行带 `result`（pending/pass/fail，当前结论）与 `re_review`，
   `id` = 功能用例本体 id；写侧批结论走 submit / re_review（不新开结构写端点）。
3. **用例物理删了归未分类**（快照语义）：关联行还在、`_minder_case_rows` 缺键 ⇒ 落
   unfiled_cases，不从树上消失（name 空兜底、num=0）。
4. **跨项目隔离**：别评审/别项目的关联不进树。
5. **权限**：READONLY 可读；非成员 403。
"""
from __future__ import annotations

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, h, pid: str, uid: str, role: str) -> None:
    r = await client.put(_BASE + f"/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _module(client, h, pid: str, name: str, parent: str | None = None) -> str:
    body = {"project_id": pid, "name": name}
    if parent:
        body["parent_id"] = parent
    r = await client.post(_BASE + "/functional-modules", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _case(client, h, pid: str, name: str, module_id: str | None = None) -> dict:
    body = {"project_id": pid, "name": name}
    if module_id:
        body["module_id"] = module_id
    r = await client.post(_BASE + "/functional-cases", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _review(client, h, pid: str, name: str) -> dict:
    r = await client.post(_BASE + "/case-reviews", json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _associate(client, h, pid: str, rid: str, case_ids: list[str]) -> None:
    r = await client.post(_BASE + f"/case-reviews/{rid}/cases",
                          json={"project_id": pid, "review_id": rid, "case_ids": case_ids},
                          headers=h)
    assert r.status_code == 200, r.text


async def _submit(client, h, pid: str, rid: str, cid: str, action: str) -> None:
    r = await client.post(_BASE + f"/case-reviews/{rid}/cases/{cid}/results",
                          json={"project_id": pid, "review_id": rid, "case_id": cid, "action": action},
                          headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _minder(client, h, pid: str, rid: str):
    return await client.get(_BASE + f"/case-reviews/{rid}/minder",
                            params={"project_id": pid}, headers=h)


async def test_review_minder_scopes_to_linked_cases(client, make_user) -> None:
    _, h = await make_user("d342r", admin=True)
    pid = await _proj(client, h, "D342评审树")
    root = await _module(client, h, pid, "登录")
    child = await _module(client, h, pid, "短信", parent=root)
    unused = await _module(client, h, pid, "库存")
    c_linked = await _case(client, h, pid, "密码用例", module_id=root)
    c_child = await _case(client, h, pid, "验证码用例", module_id=child)
    c_orphan = await _case(client, h, pid, "无模块用例")
    await _case(client, h, pid, "库存用例", module_id=unused)  # 不挂进评审（只为占住该模块子树）

    rv = await _review(client, h, pid, "登录评审")
    await _associate(client, h, pid, rv["id"], [c_linked["id"], c_child["id"], c_orphan["id"]])

    body = (await _minder(client, h, pid, rv["id"])).json()
    assert body["total_cases"] == 3  # 库存用例没挂进评审，不计
    # 树只画「有挂进用例的模块 + 祖先链」：库存（无挂进用例）被裁掉
    module_names = set()

    def walk(ns):
        for n in ns:
            module_names.add(n["name"])
            walk(n["children"])

    walk(body["nodes"])
    assert module_names == {"登录", "短信"}
    tops = {n["name"]: n for n in body["nodes"]}
    assert set(tops) == {"登录"}
    child_names = {n["name"]: n for n in tops["登录"]["children"]}
    assert set(child_names) == {"短信"}
    # 用例只挂进它们各自用到的模块
    assert [c["name"] for c in tops["登录"]["cases"]] == ["密码用例"]
    assert [c["name"] for c in child_names["短信"]["cases"]] == ["验证码用例"]
    # 无模块的用例落未分类
    assert [c["name"] for c in body["unfiled_cases"]] == ["无模块用例"]
    # 结论字段：默认 pending，re_review 默认 False，id = 用例本体 id
    for c in child_names["短信"]["cases"]:
        assert c["id"] == c_child["id"] and c["result"] == "pending" and c["re_review"] is False

    # 给一条写结论，重读应带 result
    await _submit(client, h, pid, rv["id"], c_linked["id"], "pass")
    body2 = (await _minder(client, h, pid, rv["id"])).json()
    login_cases = [n for n in body2["nodes"] if n["name"] == "登录"][0]["cases"]
    assert [c["result"] for c in login_cases] == ["pass"]


async def test_review_minder_deleted_case_goes_unfiled(client, conn, make_user) -> None:
    """用例被物理删了：关联行还在（评审不存快照名 ⇒ 空名/num=0 兜底），脑图归未分类。"""
    _, h = await make_user("d342rb", admin=True)
    pid = await _proj(client, h, "D342删用例")
    mod = await _module(client, h, pid, "订单")
    gone = await _case(client, h, pid, "要删的", module_id=mod)
    rv = await _review(client, h, pid, "P")
    await _associate(client, h, pid, rv["id"], [gone["id"]])
    # 物理删（`/delete` 是软回收，行还在；这里直接删行才走得进快照兜底分支）
    from sqlalchemy import text

    await conn.execute(text("DELETE FROM functional_case WHERE id = :id"), {"id": gone["id"]})
    await conn.commit()

    body = (await _minder(client, h, pid, rv["id"])).json()
    # 模块被裁掉（唯一用例已删，无挂进用例），用例落未分类；评审关联行不存快照名
    # ⇒ 兜底空名 / num=0（区别于计划脑图：计划 link 存 subject_name 快照，删了仍带名）
    assert body["nodes"] == []
    assert [c["name"] for c in body["unfiled_cases"]] == [""]
    assert [c["num"] for c in body["unfiled_cases"]] == [0]
    assert body["total_cases"] == 1


async def test_review_minder_cross_project(client, make_user) -> None:
    _, h = await make_user("d342rc", admin=True)
    p1 = await _proj(client, h, "D342甲")
    p2 = await _proj(client, h, "D342乙")
    a = await _case(client, h, p1, "甲的用例")
    ra = await _review(client, h, p1, "甲的评审")
    await _associate(client, h, p1, ra["id"], [a["id"]])
    b = await _case(client, h, p2, "乙的用例")
    rb = await _review(client, h, p2, "乙的评审")
    await _associate(client, h, p2, rb["id"], [b["id"]])

    body = (await _minder(client, h, p1, ra["id"])).json()
    assert body["total_cases"] == 1
    flat = list(body["unfiled_cases"])
    assert [x["id"] for x in flat] == [a["id"]]
    assert (await _minder(client, h, p1, rb["id"])).status_code == 404, "跨项目评审读不到"


async def test_review_minder_permissions(client, make_user) -> None:
    _, h = await make_user("d342rd", admin=True)
    pid = await _proj(client, h, "D342权限")
    rv = await _review(client, h, pid, "P")

    ro, ro_h = await make_user("d342rd_ro")
    await _member(client, h, pid, ro.id, "READONLY")
    r = await _minder(client, ro_h, pid, rv["id"])
    assert r.status_code == 200, r.text
    assert r.json()["total_cases"] == 0

    _, out_h = await make_user("d342rd_out")
    assert (await _minder(client, out_h, pid, rv["id"])).status_code == 403
