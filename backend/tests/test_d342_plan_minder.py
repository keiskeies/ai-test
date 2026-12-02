"""D342（A6）：计划脑图（作用域树）—— 只画本计划挂进的功能用例 + 用到的模块子树。

钉的契约（每条都能在 `testplan/services.py::plan_minder_tree` 指到实现）：

1. **树是作用域的**：只画本计划真正挂进的功能用例；没挂进来的模块被裁掉（只补祖先链），
   便签不跨进计划（计划脑图无便签层）。`total_cases` = 本计划功能用例关联条数。
2. **结论字段跟关联走**：用例行带 `result`/`comment`/`executed`（来自 plan_functional_exec
   当前结论），`link_id` = 写键（树上批结论走 executeFunctional，不新开结构写端点）。
3. **用例物理删了归未分类**（快照语义）：`_functional_case_rows` 缺键 ⇒ 落 unfiled_cases，
   不从树上消失。
4. **模块裁掉后用例归未分类**：指向未挂进本计划模块的用例，其模块不画、用例落未分类。
5. **跨项目隔离**：别计划的关联不进树。
6. **权限**：READONLY 可读；非成员 403。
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


async def _plan(client, h, pid: str, name: str) -> dict:
    r = await client.post(_BASE + "/plans", json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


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


async def _link(client, h, pid: str, plan_id: str, subject_id: str, subject_type="functional_case"):
    r = await client.post(
        _BASE + f"/plans/{plan_id}/case-links",
        json={"project_id": pid, "subject_type": subject_type, "subject_id": subject_id},
        headers=h,
    )
    assert r.status_code == 201, r.text
    return r.json()


async def _execute(client, h, pid: str, plan_id: str, link_ids: list[str],
                  result: str, comment: str | None = None):
    r = await client.post(
        _BASE + f"/plans/{plan_id}/functional-cases/execute",
        json={"project_id": pid, "link_ids": link_ids, "result": result, "comment": comment},
        headers=h,
    )
    assert r.status_code == 200, r.text
    return r.json()


async def _minder(client, h, pid: str, plan_id: str):
    return await client.get(_BASE + f"/plans/{plan_id}/functional-minder",
                           params={"project_id": pid}, headers=h)


async def test_plan_minder_scopes_to_linked_cases(client, make_user) -> None:
    _, h = await make_user("d342a", admin=True)
    pid = await _proj(client, h, "D342计划树")
    root = await _module(client, h, pid, "登录")
    child = await _module(client, h, pid, "短信", parent=root)
    unused = await _module(client, h, pid, "库存")
    c_linked = await _case(client, h, pid, "密码登录", module_id=root)
    c_child = await _case(client, h, pid, "验证码登录", module_id=child)
    c_orphan = await _case(client, h, pid, "无模块用例")
    await _case(client, h, pid, "库存用例", module_id=unused)  # 不挂进计划（只为占住该模块子树）

    plan = await _plan(client, h, pid, "冒烟")
    await _link(client, h, pid, plan["id"], c_linked["id"])
    await _link(client, h, pid, plan["id"], c_child["id"])
    await _link(client, h, pid, plan["id"], c_orphan["id"])

    body = (await _minder(client, h, pid, plan["id"])).json()
    assert body["total_cases"] == 3  # 库存用例没挂进来，不计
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
    assert [c["name"] for c in tops["登录"]["cases"]] == ["密码登录"]
    assert [c["name"] for c in child_names["短信"]["cases"]] == ["验证码登录"]
    # 无模块的用例落未分类
    assert [c["name"] for c in body["unfiled_cases"]] == ["无模块用例"]
    # 结论字段跟关联走：默认 none，link_id 是写键
    for c in child_names["短信"]["cases"]:
        assert c["result"] == "none" and c["link_id"]

    # 给一条关联写结论，重读应带 result
    lid = child_names["短信"]["cases"][0]["link_id"]
    await _execute(client, h, pid, plan["id"], [lid], "pass", "手工通过")
    body2 = (await _minder(client, h, pid, plan["id"])).json()
    sms = [n for n in body2["nodes"][0]["children"] if n["name"] == "短信"][0]
    assert [c["result"] for c in sms["cases"]] == ["pass"]
    assert [c["comment"] for c in sms["cases"]] == ["手工通过"]
    assert [c["executed"] for c in sms["cases"]] == [True]


async def test_plan_minder_deleted_case_goes_unfiled(client, conn, make_user) -> None:
    """用例被物理删了：关联行还在（快照名兜底），脑图归未分类，不从树上消失。"""
    _, h = await make_user("d342b", admin=True)
    pid = await _proj(client, h, "D342删用例")
    mod = await _module(client, h, pid, "订单")
    gone = await _case(client, h, pid, "要删的", module_id=mod)
    plan = await _plan(client, h, pid, "P")
    await _link(client, h, pid, plan["id"], gone["id"])
    # 物理删（`/delete` 是软回收，行还在；这里直接删行才走得进快照兜底分支）
    from sqlalchemy import text

    await conn.execute(text("DELETE FROM functional_case WHERE id = :id"), {"id": gone["id"]})
    await conn.commit()

    body = (await _minder(client, h, pid, plan["id"])).json()
    # 模块被裁掉（唯一用例已删，无挂进用例），用例落未分类、快照名兜底
    assert body["nodes"] == []
    assert [c["name"] for c in body["unfiled_cases"]] == ["要删的"]
    assert body["total_cases"] == 1


async def test_plan_minder_cross_project(client, make_user) -> None:
    _, h = await make_user("d342c", admin=True)
    p1 = await _proj(client, h, "D342甲")
    p2 = await _proj(client, h, "D342乙")
    a = await _case(client, h, p1, "甲的用例")
    pa = await _plan(client, h, p1, "甲的计划")
    await _link(client, h, p1, pa["id"], a["id"])
    # 别项目里的计划 + 关联
    c = await _case(client, h, p2, "乙的用例")
    pb = await _plan(client, h, p2, "乙的计划")
    await _link(client, h, p2, pb["id"], c["id"])

    body = (await _minder(client, h, p1, pa["id"])).json()
    # 甲的计划只画甲的用例
    assert body["total_cases"] == 1
    flat = []

    def walk(ns):
        for n in ns:
            flat.extend(n["cases"])
            walk(n["children"])

    walk(body["nodes"])
    flat.extend(body["unfiled_cases"])
    assert [x["id"] for x in flat] == [a["id"]]
    assert (await _minder(client, h, p1, pb["id"])).status_code == 404, "跨项目计划读不到"


async def test_plan_minder_permissions(client, make_user) -> None:
    _, h = await make_user("d342d", admin=True)
    pid = await _proj(client, h, "D342权限")
    plan = await _plan(client, h, pid, "P")

    ro, ro_h = await make_user("d342d_ro")
    await _member(client, h, pid, ro.id, "READONLY")
    r = await _minder(client, ro_h, pid, plan["id"])
    assert r.status_code == 200, r.text
    assert r.json()["total_cases"] == 0

    _, out_h = await make_user("d342d_out")
    assert (await _minder(client, out_h, pid, plan["id"])).status_code == 403
