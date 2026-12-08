"""B2 判据刀：1.5 脑图工作视图读面（/functional-mind/tree）。

钉的契约（每条对应 `functional/mind_services.py` 的实现点）：

1. **计划卡验收「12 条用例的模块树与脑图节点一致」**：脑图节点（模块 + 用例叶 +
   未归类合成节点）与服务端遍历一致，且 `total_nodes/total_cases/module_count`
   与树里数出来的严格相等——计数是单一真相，消费侧不许再聚合一遍就算对账。
2. **步骤骨架进叶**：`steps/step_count` 按 `_load_steps` 口径（NULL = 空列表）。
3. **模块子树过滤**：`module_id` 只回子树；不存在的模块 404（0 不是没有数据）。
4. **回收站不进脑图**；脏模块引用归未分类且 total_nodes 把合成节点算进去。
5. **权限/隔离**：READONLY 可读；非成员 403；跨项目用例不进树。

服务登记（`main.py::_SERVICE_MODULES`）归 leader；登记前本文件靠顶层 import
触发注册让路由存在（先例：test_d293 顶层 import 私有服务模块）。
"""
from __future__ import annotations

from app.modules.functional import mind_services  # noqa: F401  顶层触发 @service 注册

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


async def _case(client, h, pid: str, name: str, module_id: str | None = None,
                steps: list[dict] | None = None) -> dict:
    body: dict = {"project_id": pid, "name": name}
    if module_id:
        body["module_id"] = module_id
    if steps:
        body["steps"] = steps
    r = await client.post(_BASE + "/functional-cases", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _wb(client, h, pid: str, module_id: str | None = None):
    params = {"project_id": pid}
    if module_id:
        params["module_id"] = module_id
    return await client.get(_BASE + "/functional-mind/tree", params=params, headers=h)


def _flatten(nodes: list[dict]) -> list[dict]:
    out: list[dict] = []

    def walk(ns: list[dict]) -> None:
        for n in ns:
            out.append(n)
            walk(n["children"])

    walk(nodes)
    return out


async def test_12_cases_tree_matches_nodes(client, make_user) -> None:
    """验收主句：12 条用例的模块树与脑图节点一致（服务端计数 = 树里数出来）。"""
    _, h = await make_user("b2a", admin=True)
    pid = await _proj(client, h, "B2树")
    root = await _module(client, h, pid, "登录")
    sms = await _module(client, h, pid, "短信", parent=root)
    await _module(client, h, pid, "扫码", parent=root)
    pay = await _module(client, h, pid, "支付")
    for i in range(4):
        await _case(client, h, pid, f"短信{i}", module_id=sms)
    for i in range(3):
        await _case(client, h, pid, f"登录{i}", module_id=root)
    for i in range(5):
        await _case(client, h, pid, f"支付{i}", module_id=pay)

    r = await _wb(client, h, pid)
    assert r.status_code == 200, r.text
    body = r.json()
    flat = _flatten(body["nodes"])
    leaves = sum(len(n["cases"]) for n in flat)
    assert len(flat) == 4, [n["name"] for n in flat]      # 4 个模块节点
    assert leaves == 12                                    # 12 条用例叶
    assert body["module_count"] == 4
    assert body["total_cases"] == 12
    assert body["total_nodes"] == 4 + 12                   # 无未分类 ⇒ 不加合成节点
    # 嵌套形状：登录下挂 3 叶 + 2 子模块；每模块 case_count 与 cases 条数一致
    login = next(n for n in body["nodes"] if n["name"] == "登录")
    assert login["case_count"] == len(login["cases"]) == 3
    assert {c["name"] for c in login["cases"]} == {"登录0", "登录1", "登录2"}
    assert sorted(x["name"] for x in login["children"]) == ["扫码", "短信"]
    sms_node = next(x for x in login["children"] if x["name"] == "短信")
    assert sms_node["case_count"] == len(sms_node["cases"]) == 4
    # 叶上 kind 只有 module（工作视图不掺便签）
    assert {n["kind"] for n in flat} == {"module"}


async def test_steps_on_leaves(client, make_user) -> None:
    _, h = await make_user("b2b", admin=True)
    pid = await _proj(client, h, "B2步骤")
    mod = await _module(client, h, pid, "下单")
    await _case(client, h, pid, "有步骤", module_id=mod,
                steps=[{"desc": "打开页面", "expected": "可见"}, {"desc": "点提交", "expected": "成单"}])
    await _case(client, h, pid, "没步骤", module_id=mod)

    body = (await _wb(client, h, pid)).json()
    by_name = {c["name"]: c for n in _flatten(body["nodes"]) for c in n["cases"]}
    assert by_name["有步骤"]["step_count"] == 2
    assert by_name["有步骤"]["steps"] == [
        {"desc": "打开页面", "expected": "可见"}, {"desc": "点提交", "expected": "成单"}]
    # NULL 步骤 = 空列表，不猜内容（_load_steps 口径）
    assert by_name["没步骤"]["steps"] == [] and by_name["没步骤"]["step_count"] == 0


async def test_module_subtree_filter(client, make_user) -> None:
    _, h = await make_user("b2c", admin=True)
    pid = await _proj(client, h, "B2过滤")
    root = await _module(client, h, pid, "甲")
    kid = await _module(client, h, pid, "乙", parent=root)
    other = await _module(client, h, pid, "丙")
    await _case(client, h, pid, "根用例", module_id=root)
    await _case(client, h, pid, "子用例", module_id=kid)
    await _case(client, h, pid, "外人", module_id=other)
    await _case(client, h, pid, "未归类")  # 子树口径下未归类不属于任何子树

    r = await _wb(client, h, pid, module_id=root)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["module_id"] == root
    names = sorted(n["name"] for n in _flatten(body["nodes"]))
    assert names == ["乙", "甲"]
    assert body["total_cases"] == 2 and body["total_nodes"] == 2 + 2
    assert body["unfiled_cases"] == []

    # 不存在的模块 404：不能装成「这个模块下没有用例」
    r = await _wb(client, h, pid, module_id="nope")
    assert r.status_code == 404 and r.json()["code"] == "not_found", r.text


async def test_recycled_out_and_unfiled_counted(client, make_user) -> None:
    _, h = await make_user("b2d", admin=True)
    pid = await _proj(client, h, "B2回收")
    mod = await _module(client, h, pid, "模块")
    await _case(client, h, pid, "在场", module_id=mod)
    gone = await _case(client, h, pid, "进回收站", module_id=mod)
    await _case(client, h, pid, "未归类")
    r = await client.post(_BASE + f"/functional-cases/{gone['id']}/delete",
                          json={"project_id": pid, "case_id": gone["id"]}, headers=h)
    assert r.status_code == 200, r.text

    body = (await _wb(client, h, pid)).json()
    assert body["total_cases"] == 2                      # 回收的不算
    assert [c["name"] for c in body["unfiled_cases"]] == ["未归类"]
    # 画面口径：1 模块 + 1 模块下叶 + 1 未归类合成组 + 1 组内叶（CaseMindmap
    # 把每条未归类用例也画成叶，合成组只是容器）——total_nodes 与画得出来的节点一致
    assert body["total_nodes"] == 1 + 1 + 1 + 1


async def test_perms_and_isolation(client, make_user) -> None:
    _, h = await make_user("b2e", admin=True)
    pid = await _proj(client, h, "B2权限")
    mod = await _module(client, h, pid, "模块")
    await _case(client, h, pid, "本项目的", module_id=mod)

    other_h = (await make_user("b2f"))[1]
    other_pid = await _proj(client, other_h, "B2别家")
    await _case(client, other_h, other_pid, "别家的")

    # READONLY 可读（read 位即够）
    ro_u, ro_h = await make_user("b2g")
    await _member(client, h, pid, ro_u.id, "READONLY")
    r = await _wb(client, ro_h, pid)
    assert r.status_code == 200, r.text
    assert r.json()["total_cases"] == 1

    # 非成员 403
    r = await _wb(client, other_h, pid)
    assert r.status_code == 403, r.text

    # 隔离：别家项目的用例不进本项目的树
    body = (await _wb(client, h, pid)).json()
    names = {c["name"] for n in _flatten(body["nodes"]) for c in n["cases"]}
    assert "别家的" not in names

    # 这确实是只读面：不占任何写动词（r158 口径的本地自证——路由只挂在 GET 上）
    from app.core.registry import REGISTRY

    spec = REGISTRY.get("functional_mind_workbench_tree")
    assert spec.effect == "read" and spec.perm == "functional:case:read"
    assert spec.tool is False
