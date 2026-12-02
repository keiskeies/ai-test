"""D308：停用 = 拒绝正式执行（业主定调「停用按拒绝入列」的执行侧延伸）。

入列那半在 D306（plan_link_create 的 409 subject_disabled）。执行这半要钉的是：

1. 停用的 UI / ADB 用例调**正式执行**入口 → 409 subject_disabled，带用例名；
2. **一条 run 行都不许落**——拦截发生在 new_run 之前，不是「建了记录再标失败」；
3. 启用态不走这条拦截（对照组）：它继续往后走到 broker 探活（默认 celery 无 broker
   → 503 executor_unavailable）。这一条同时证明「停用判据在前、不是把所有请求都拦了」；
4. 调试入口**不拦**（本文件不测调试的浏览器行为，只用源码断言钉住没有误加拦截）——
   调试的定义是「不产生正式结论的试跑」，停用要拦的恰恰是产生结论的那条路。
"""
from __future__ import annotations

UI_STEPS = [{"id": "open1", "type": "open", "input": "/ui/login"}]
ADB_STEPS = [{"id": "s1", "type": "home"}]


async def _setup(client, make_user, name):
    _, h = await make_user(name)
    pid = (await client.post("/api/v1/projects", json={"name": name + "_proj"},
                             headers=h)).json()["id"]
    return h, pid


async def _mk_case(client, h, pid, name, base, steps):
    r = await client.post(base, json={"project_id": pid, "name": name, "steps": steps},
                          headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _disable(client, h, pid, case_id, base):
    r = await client.patch(base + "/" + case_id, json={
        "project_id": pid, "enabled": False, "steps_set": False,
    }, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["enabled"] is False
    return r.json()


async def _run_rows(conn, project_id: str, subject_id: str) -> int:
    from sqlalchemy import text

    r = await conn.execute(
        text("SELECT COUNT(*) FROM run_record WHERE project_id = :p AND subject_id = :s"),
        {"p": project_id, "s": subject_id})
    return int(r.scalar_one())


async def test_disabled_ui_case_run_is_rejected_without_run_row(client, make_user, conn) -> None:
    h, pid = await _setup(client, make_user, "d308ui")
    c = await _mk_case(client, h, pid, "停用的UI用例", "/api/v1/ui-cases", UI_STEPS)
    await _disable(client, h, pid, c["id"], "/api/v1/ui-cases")

    r = await client.post("/api/v1/ui-cases/" + c["id"] + "/run",
                          json={"project_id": pid}, headers=h)
    assert r.status_code == 409, r.text
    body = r.json()
    assert body["code"] == "subject_disabled"
    assert "已停用" in body["message"]
    assert body["details"]["name"] == "停用的UI用例"
    # 拦截在 new_run 之前：库里不许有这条用例的 run（不是「建了再标失败」）
    assert await _run_rows(conn, pid, c["id"]) == 0


async def test_disabled_adb_case_run_is_rejected_without_run_row(client, make_user, conn) -> None:
    h, pid = await _setup(client, make_user, "d308adb")
    c = await _mk_case(client, h, pid, "停用的ADB用例", "/api/v1/adb-cases", ADB_STEPS)
    await _disable(client, h, pid, c["id"], "/api/v1/adb-cases")

    r = await client.post("/api/v1/adb-cases/" + c["id"] + "/run",
                          json={"project_id": pid}, headers=h)
    assert r.status_code == 409, r.text
    assert r.json()["code"] == "subject_disabled"
    assert "已停用" in r.json()["message"]
    assert await _run_rows(conn, pid, c["id"]) == 0


async def test_enabled_case_passes_the_disabled_gate(client, make_user) -> None:
    """对照组：启用态不被这道拦截命中，继续走到 broker 探活（默认 celery、测试里无 broker
    → 503 executor_unavailable）。断言「不是 subject_disabled」而不是断言 503——
    本机若有 broker，它会 200，那也是对的结果。"""
    h, pid = await _setup(client, make_user, "d308on")
    c = await _mk_case(client, h, pid, "启用的UI用例", "/api/v1/ui-cases", UI_STEPS)

    r = await client.post("/api/v1/ui-cases/" + c["id"] + "/run",
                          json={"project_id": pid}, headers=h)
    assert r.status_code != 409, r.text
    if r.status_code != 200:
        assert r.json()["code"] == "executor_unavailable", r.text


def test_debug_entries_do_not_gate_on_enabled() -> None:
    """调试入口不拦停用（语义：调试 = 不产生正式结论的试跑）。

    用源码断言而不是真跑：调试会起真浏览器（5~15s、还要设备/Playwright），
    在单元测试里跑它等于把「有没有加拦截」绑在环境上。这里只钉「没加」。
    """
    root = "app/modules"
    for path, fn in (("ui_test/debug_services.py", "async def ui_case_debug"),
                     ("adb_test/debug_services.py", "async def adb_case_debug")):
        with open(root + "/" + path, encoding="utf-8") as fh:
            src = fh.read()
        i = src.index(fn)
        # 函数体到下一个顶层 def/decorator 之前（调试函数都很短，取 3000 字符足够）
        body = src[i:i + 3000]
        assert "subject_disabled" not in body, path
