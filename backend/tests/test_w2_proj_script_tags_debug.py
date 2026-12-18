"""D639 P1：公共脚本 tags 标签 + 调试运行。

钉的契约：
1. tags 去重保序、空列表 = None（不存 ""）、超长 422（列宽 500）。
2. update 的 tags：None = 不改，空列表 = 清空。
3. copy 标签跟随源。
4. 调试运行：受限沙箱跑脚本正文，返回 ok/vars/logs/error，不落库（脚本内容一字不改）。
5. 调试 perm 是 project:script:read（只读位）；脚本不存在 404。
"""
from __future__ import annotations

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _script(client, h, pid: str, name: str, **kw) -> dict:
    body = {"project_id": pid, "name": name,
            "content": "def helper(v):\n    return v * 2\n", **kw}
    r = await client.post(_BASE + "/public-scripts", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def test_create_with_tags_dedupes_and_orders(client, make_user) -> None:
    """tags 去重保序；空列表 = 无标签（回显 []）。"""
    _, h = await make_user("d639tag", admin=True)
    pid = await _proj(client, h, "D639脚本标签")
    s = await _script(client, h, pid, "s1", tags=[" 前置 ", "前置", "断言"])
    assert s["tags"] == ["前置", "断言"]
    s2 = await _script(client, h, pid, "s2")
    assert s2["tags"] == []


async def test_update_tags_none_keeps_empty_clears(client, make_user) -> None:
    """update：tags=None 不改，空列表清空。"""
    _, h = await make_user("d639tag2", admin=True)
    pid = await _proj(client, h, "D639脚本标签2")
    s = await _script(client, h, pid, "s1", tags=["a", "b"])
    sid = s["id"]
    r = await client.patch(_BASE + f"/public-scripts/{sid}",
                           json={"project_id": pid, "tags": None}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["tags"] == ["a", "b"]
    r2 = await client.patch(_BASE + f"/public-scripts/{sid}",
                            json={"project_id": pid, "tags": []}, headers=h)
    assert r2.status_code == 200, r2.text
    assert r2.json()["tags"] == []


async def test_tags_overlong_422(client, make_user) -> None:
    """合计超 500 字符 → 422（列宽 500，放给 DB 会在严格模式下抛 1406）。"""
    _, h = await make_user("d639tag3", admin=True)
    pid = await _proj(client, h, "D639脚本标签3")
    long_tag = "x" * 501
    r = await client.post(_BASE + "/public-scripts",
                          json={"project_id": pid, "name": "s1",
                                "content": "x=1\n", "tags": [long_tag]}, headers=h)
    assert r.status_code == 422, r.text


async def test_copy_carries_tags(client, make_user) -> None:
    """复制：标签跟随源。"""
    _, h = await make_user("d639tag4", admin=True)
    pid = await _proj(client, h, "D639脚本标签4")
    s = await _script(client, h, pid, "s1", tags=["前置", "数据"])
    r = await client.post(_BASE + f"/public-scripts/{s['id']}/copy",
                          json={"project_id": pid}, headers=h)
    assert r.status_code == 201, r.text
    assert r.json()["tags"] == ["前置", "数据"]


async def test_debug_runs_script_in_sandbox(client, make_user) -> None:
    """调试：跑脚本正文，返回 ok/vars/logs；脚本内容不落库改变。"""
    _, h = await make_user("d639dbg", admin=True)
    pid = await _proj(client, h, "D639脚本调试")
    # 沙箱语义：顶层赋值进 glb 不进 ctx.vars（场景脚本步骤同口径）；要带出变量得写 ctx.vars。
    code = "log(\"hello\")\nctx.vars[\"result\"] = 1 + 1\n"
    s = await _script(client, h, pid, "dbg", content=code)
    sid = s["id"]
    r = await client.post(_BASE + f"/public-scripts/{sid}/debug",
                          json={"project_id": pid, "ctx_vars": {}}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ok"] is True
    assert body["vars"].get("result") == 2
    assert any("hello" in x for x in body["logs"])
    # 调试不落库：脚本正文一字未改
    g = await client.get(_BASE + f"/public-scripts/{sid}",
                         params={"project_id": pid}, headers=h)
    assert g.json()["content"] == code


async def test_debug_error_does_not_raise(client, make_user) -> None:
    """脚本报错：ok=False + error 带原因，HTTP 仍 200（调试是观察不是执行失败）。"""
    _, h = await make_user("d639dbg2", admin=True)
    pid = await _proj(client, h, "D639脚本调试2")
    s = await _script(client, h, pid, "dbg", content="raise ValueError(\"boom\")\n")
    r = await client.post(_BASE + f"/public-scripts/{s['id']}/debug",
                          json={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ok"] is False
    assert body["error"] and "boom" in body["error"]


async def test_debug_missing_script_404(client, make_user) -> None:
    """调试不存在的脚本 → 404。"""
    _, h = await make_user("d639dbg3", admin=True)
    pid = await _proj(client, h, "D639脚本调试3")
    r = await client.post(_BASE + "/public-scripts/nope/debug",
                          json={"project_id": pid}, headers=h)
    assert r.status_code == 404, r.text

