"""D356 判据刀：接口用例的声明式提取器（审计 B8 第二刀）。

钉的契约（测绘与裁定见台账 §165）：

1. **一列的形状**：`api_case.extractors` 可空 JSON。空 = 零迁移语义（老用例逐字不变），
   纯加列在门禁 ⑧ 的整库快照差集里是「没有新表」看不见 ⇒ 这一段就是 0077 的真断言。
2. **提取的三件产物同时出现**：响应字段 `extracted`、断言表里的 `scope="extract"` 证据行、
   以及（腿 B）回传给引擎的变量。少任何一件这条腿就没取证价值——`save_run` 只把
   `result.assertions` 落进 run_record，报告页读的就是那一列；只给响应字段的话，
   「提取过」这件事在历史里一次都查不到。
3. **取不到 = 判负**（不是宽容给空串）：上游换字段是**真故障**，静默给空值会让后面每一步
   拿空 token 去跑、错报在第三步。误报规则免的是**被测系统**的响应，不免我们自己的提取失败，
   所以 fake_error 也救不回一次提取失败。
4. **失败成套作废**：任一条失败 ⇒ `extracted` 是空字典（成功的几条也不写）+ 变量表不动 +
   失败即停（后续规则一条不跑）。半途写回会让下游一半读新、一半读旧，报告只写「提取到两个变量」。
5. **存的时候 422**：变量名不是合法标识符、`from` 不在词表 ⇒ 门口拒。运行期才报「来源不支持」
   等于把错误报在跑之后而不是存之前（与 extractSources.contract.test.ts 钉的同一份词表）。
6. **老用例零变化**：没配提取器的用例，响应里 `extracted` 是 null、断言行里一条 extract 都没有。
   「资产往返」那条门不能因为我新增的字段而红。
7. **腿 B 的时机**：提取在响应之后、判定之前；没收到响应 ⇒ 不提取，但必须留一行
   「未执行」说明（没有 `passed` 键 = 不参与全绿判定，这一步的结论由请求失败那层给）。
   取到的变量经 StepOutcome.vars 回传，dispatch 处 `ctx.vars.update` 认领 ——
   这正是 test_engine_runner.py 判据⑩/⑪ 注释里预告的「行内 extract」那一步。

【不证明什么】前端编辑器与 DebugPanel 的显示在 web/ 的 vitest 里钉（含
extractSources.contract.test.ts 那份前后端词表对表），这里只钉后端行为。
【不用注入式假 handler】两条腿 B 用例走真 dispatch + 真注册表 + 真 session，
与 test_engine_handlers.py 里 api_case 那三条同一手法（伪造 perms 的 ctx 测不出权限）。
"""
from __future__ import annotations

import httpx
from fakeredis import FakeAsyncRedis
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, PlainTextResponse

from app.core.eventbus import EventBus
from app.modules.scenario.engine.context import ExecutionContext
from app.modules.scenario.engine.handlers import dispatch, make_runner

_BASE = "/api/v1"


def _make_target():
    app = FastAPI()

    @app.post("/login")
    async def login(request: Request):
        raw = await request.body()
        return JSONResponse({"token": "tk-1", "uid": 42, "code": "0",
                             "echo": raw.decode("utf-8", "replace"),
                             "cn": {"名字": "张三"}},
                            headers={"X-Trace-Id": "tr-9"})

    @app.get("/plain")
    async def plain():
        return PlainTextResponse("not json at all")

    return app


TARGET = _make_target()
TR = httpx.ASGITransport(app=TARGET)


class BoomTransport(httpx.AsyncBaseTransport):
    """必炸的传输层：注入式靶子不看 host，「连不上」只能自己造（同 test_engine_handlers）。"""

    async def handle_async_request(self, request):  # pragma: no cover - 必须先抛
        raise httpx.ConnectError("connection refused（测试注入：模拟目标不可达）")


def _inject() -> None:
    from app.modules.api_test import services as svc

    svc.set_debug_transport(lambda: TR)


def _reset() -> None:
    from app.modules.api_test import services as svc

    svc.set_debug_transport(None)


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _definition(client, h, pid: str, *, method: str = "POST", path: str = "/login") -> str:
    r = await client.post(_BASE + "/api-definitions", json={
        "project_id": pid, "name": "登录接口", "method": method, "path": path,
        "request": {"method": method, "url": "http://target" + path,
                    **({"body": {"type": "json", "content": "{}"}} if method == "POST" else {}),
                    "assertions": [{"type": "status_code", "expected": 200}]},
    }, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _case(client, h, pid: str, did: str, **kw):
    """原始 Response：钉 422 的几条要 status_code 与 text，不能被 json 化掉。"""
    return await client.post(_BASE + "/api-cases", json={
        "project_id": pid, "definition_id": did, "name": "登录用例", **kw}, headers=h)


async def _mk(client, h, pid: str, did: str, **kw) -> dict:
    r = await _case(client, h, pid, did, **kw)
    assert r.status_code == 201, f"创建用例失败 {r.status_code}: {r.text}"
    return r.json()


async def _patch(client, h, pid: str, cid: str, **kw):
    return await client.patch(_BASE + "/api-cases/" + cid,
                              json={"project_id": pid, "case_id": cid, **kw}, headers=h)


async def _run(client, h, pid, cid, env_id: str | None = None) -> dict:
    payload: dict = {"project_id": pid, "case_id": cid}
    if env_id:
        payload["env_id"] = env_id
    r = await client.post(_BASE + f"/api-cases/{cid}/run", json=payload, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _env(client, h, pid: str, fake_error: dict, name: str = "预发") -> str:
    r = await client.post(_BASE + "/envs", json={"project_id": pid, "name": name,
                                                 "config": {"fake_error": fake_error}}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _rule(client, h, pid: str, *, name: str, pattern: str) -> str:
    r = await client.post(_BASE + "/fake-errors", json={
        "project_id": pid, "name": name, "pattern": pattern, "subject": "body",
        "match_type": "contains", "enabled": True}, headers=h)
    assert r.status_code in (200, 201), r.text
    return r.json()["id"]


async def _run_detail(client, h, pid, cid) -> dict:
    """该用例最近一次 run 的详情（断言证据就存在 run_record.assertions 那一列里）。"""
    rows = (await client.get(_BASE + "/runs", params={
        "project_id": pid, "subject_id": cid}, headers=h)).json()["items"]
    assert len(rows) == 1, f"期望恰好一条 run，实得 {len(rows)}"
    d = await client.get(_BASE + f"/runs/{rows[0]['id']}", params={"project_id": pid}, headers=h)
    assert d.status_code == 200, d.text
    return d.json()


def _extract_rows(detail: dict) -> list:
    return [a for a in (detail.get("assertions") or []) if a.get("scope") == "extract"]


# —— 判据 1/5：往返与门口校验 ——————————————————————————


async def test_extractors_round_trip_keeps_from_key(client, session, make_user) -> None:
    """写得进、读得出、持久化后键名仍是 `from`（不是 python 的 `from_`）。"""
    _, h = await make_user("d356a", admin=True)
    pid = await _proj(client, h, "D356往返")
    did = await _definition(client, h, pid)
    rules = [{"var": "tk", "expr": "$.token", "from": "last_response"},
             {"var": "trace", "expr": "X-Trace-Id", "from": "header"},
             {"var": "code", "from": "status"}]
    c = await _mk(client, h, pid, did, extractors=rules)
    assert [e["var"] for e in c["extractors"]] == ["tk", "trace", "code"]
    assert c["extractors"][0]["from"] == "last_response", \
        "持久化必须 by_alias=True，否则前端按 `from` 读不到已存的值"
    assert c["extractors"][2]["from"] == "status"

    got = await client.get(_BASE + f"/api-cases/{c['id']}",
                           params={"project_id": pid}, headers=h)
    assert got.status_code == 200, got.text
    assert got.json()["extractors"] == c["extractors"]

    # 更新 = 整表替换（不是按 var 合并：合并口径要把删除交给 UI，两侧迟早对不上）
    u = await _patch(client, h, pid, c["id"], extractors=[{"var": "uid", "expr": "$.uid"}])
    assert u.status_code == 200, u.text
    assert [e["var"] for e in u.json()["extractors"]] == ["uid"]


async def test_empty_update_does_not_clear_extractors(client, session, make_user) -> None:
    """不带 `extractors` 键 = 不改。否则「只改优先级」会把提取器清空（payload 默认值同洞）。"""
    _, h = await make_user("d356b", admin=True)
    pid = await _proj(client, h, "D356不动")
    did = await _definition(client, h, pid)
    c = await _mk(client, h, pid, did, extractors=[{"var": "tk", "expr": "$.token"}])
    r = await _patch(client, h, pid, c["id"], priority="P0")
    assert r.status_code == 200, r.text
    assert [e["var"] for e in r.json()["extractors"]] == ["tk"], "改优先级不许清掉提取器"
    # 显式清空是能力，不是副作用
    r2 = await _patch(client, h, pid, c["id"], extractors=[])
    assert r2.status_code == 200, r2.text
    assert r2.json()["extractors"] == []


async def test_bad_extractor_rejected_at_store(client, session, make_user) -> None:
    """变量名与来源在门口 422：运行期才报错等于让人跑完再猜。"""
    _, h = await make_user("d356c", admin=True)
    pid = await _proj(client, h, "D356校验")
    did = await _definition(client, h, pid)

    r = await _case(client, h, pid, did, extractors=[{"expr": "$.t"}])
    assert r.status_code == 422, f"缺 var 应 422，实得 {r.status_code}: {r.text}"
    r2 = await _case(client, h, pid, did, extractors=[{"var": "a-b", "expr": "$.t"}])
    assert r2.status_code == 422 and "变量名" in r2.text, r2.text
    r3 = await _case(client, h, pid, did,
                     extractors=[{"var": "tk", "expr": "$.t", "from": "cookie"}])
    assert r3.status_code == 422, r3.text
    # 文案点名可选词表：`cookie` 只差一个词就「看着像能用」
    assert "cookie" in r3.text and "last_response" in r3.text, r3.text
    # 更新口同样拦（否则能绕过创建口写进去）
    c = await _mk(client, h, pid, did)
    r4 = await _patch(client, h, pid, c["id"], extractors=[{"var": "tk", "expr": "$.t",
                                                            "from": "url"}])
    assert r4.status_code == 422, r4.text


# —— 判据 2/3/4/6：执行期三件产物、判负、成套作废、老用例零变化 ————


async def test_run_echoes_vars_and_assertion_rows(client, session, make_user) -> None:
    """三种来源各取一次：响应字段 + 落库证据行 + 值一律 str。"""
    _inject()
    try:
        _, h = await make_user("d356d", admin=True)
        pid = await _proj(client, h, "D356回显")
        did = await _definition(client, h, pid)
        cid = (await _mk(client, h, pid, did, extractors=[
            {"var": "tk", "expr": "$.token"},
            {"var": "trace", "expr": "X-Trace-Id", "from": "header"},
            {"var": "st", "from": "status"}]))["id"]
        body = await _run(client, h, pid, cid)
        assert body["ok"] and body["passed"], body
        assert body["extracted"] == {"tk": "tk-1", "trace": "tr-9", "st": "200"}, \
            "值一律 str（T6 口径），status 也是字符串"

        detail = await _run_detail(client, h, pid, cid)
        rows = _extract_rows(detail)
        assert [r["var"] for r in rows] == ["tk", "trace", "st"], \
            "提取证据必须落进 run_record.assertions——报告页读的就是这一列"
        assert all(r["passed"] for r in rows)
        assert rows[0]["type"] == "extract" and rows[0]["actual"] == "tk-1"
        assert rows[1]["from"] == "header" and rows[2]["from"] == "status"
        # 自己的断言（1 条 status_code）与 3 条提取行并存，顺序是「断言在前、提取在后」
        # （执行核自己产的行没有 `scope` 键 —— 用 .get，别假设每行都带作用域）
        assert [a.get("scope") for a in detail["assertions"]] == \
            [None, "extract", "extract", "extract"], detail["assertions"]
    finally:
        _reset()


async def test_extractor_failure_fails_the_run_and_stops(client, session, make_user) -> None:
    """取不到 = 判负 + 失败即停 + 成功的也不写（成套作废）。"""
    _inject()
    try:
        _, h = await make_user("d356e", admin=True)
        pid = await _proj(client, h, "D356判负")
        did = await _definition(client, h, pid)
        cid = (await _mk(client, h, pid, did, extractors=[
            {"var": "tk", "expr": "$.token"},
            {"var": "nope", "expr": "$.missing.deep"},
            {"var": "never", "expr": "$.uid"}]))["id"]
        body = await _run(client, h, pid, cid)
        assert body["ok"] is True and body["passed"] is False, "响应拿到了但取不到 = 判负"
        assert body["extracted"] == {}, "失败 ⇒ 成套作废，成功的 tk 也不写"
        assert body["run_status"] == "failed", body

        rows = _extract_rows(await _run_detail(client, h, pid, cid))
        assert [r["var"] for r in rows] == ["tk", "nope"], "失败之后一条都不该存在"
        bad = rows[1]
        assert bad["passed"] is False and "$.missing.deep" in bad["error"]
        assert "提取失败：变量 nope" in bad["error"], bad["error"]
    finally:
        _reset()


async def test_extractor_on_non_json_body_reports_verbally(client, session, make_user) -> None:
    """响应体不是 JSON ⇒ 判负且说清原因，不抛栈也不静默给空值。"""
    _inject()
    try:
        _, h = await make_user("d356f", admin=True)
        pid = await _proj(client, h, "D356非JSON")
        did = await _definition(client, h, pid, method="GET", path="/plain")
        cid = (await _mk(client, h, pid, did, extractors=[{"var": "x", "expr": "$.a"}]))["id"]
        body = await _run(client, h, pid, cid)
        assert body["ok"] is True and body["passed"] is False
        assert body["extracted"] == {}
        rows = _extract_rows(await _run_detail(client, h, pid, cid))
        assert len(rows) == 1 and rows[0]["passed"] is False
        assert "不是合法 JSON" in rows[0]["error"], rows[0]["error"]
    finally:
        _reset()


async def test_extractor_failure_not_excused_by_higher_than_success(client, session,
                                                                    make_user) -> None:
    """误报免罪的是**被测系统的响应**，不免我们自己的提取失败（正对照成对钉）。

    两条运行共用同一条规则、同一个环境（`higher_than_success=true`、`higher_than_error`
    关着），只有提取器成不成不同：

    - 提取成功 ⇒ 这次运行**通过** ⇒ 命中规则 + 那道门允许 ⇒ `fake_error`；
    - 提取失败 ⇒ 这次运行**不通过** ⇒ 那道门的前提（「本来通过」）不成立 ⇒ 判 `failed`。

    为什么必须成对写：只写第二条，把提取挪到误报判定**之后**也能过（判定时 passed 还是
    True，但它已经把结论写完了），那条门就成了摆设。成对之后两侧同结论＝覆盖面 0 的
    情形一眼可见，而且「挪位置」这个改法会把第一条也改掉。
    """
    _inject()
    try:
        _, h = await make_user("d356m", admin=True)
        pid = await _proj(client, h, "D356误报")
        did = await _definition(client, h, pid)
        await _rule(client, h, pid, name="已知登录回声", pattern="tk-1")
        env = await _env(client, h, pid, {"enabled": True, "higher_than_success": True,
                                          "higher_than_error": False})
        ok_case = (await _mk(client, h, pid, did,
                             extractors=[{"var": "tk", "expr": "$.token"}]))["id"]
        bad_case = (await _mk(client, h, pid, did,
                              extractors=[{"var": "tk", "expr": "$.missing"}]))["id"]

        a = await _run(client, h, pid, ok_case, env)
        assert a["run_status"] == "fake_error", a
        assert a["extracted"] == {"tk": "tk-1"}

        b = await _run(client, h, pid, bad_case, env)
        assert b["run_status"] == "failed", \
            "提取失败被 higher_than_success 免罪了：判定时读到的 passed 还是提取前的那份"
        assert b["fake_error"] is None, b
        assert b["extracted"] == {}
    finally:
        _reset()


async def test_case_without_extractors_unchanged(client, session, make_user) -> None:
    """老用例零变化：extracted=null，断言行里一条 extract 都没有。"""
    _inject()
    try:
        _, h = await make_user("d356g", admin=True)
        pid = await _proj(client, h, "D356老用例")
        did = await _definition(client, h, pid)
        cid = (await _mk(client, h, pid, did))["id"]
        body = await _run(client, h, pid, cid)
        assert body["ok"] and body["passed"]
        assert body["extracted"] is None, \
            "没有提取器时不写空字典——那是「提取过但一个没取到」的意思"
        detail = await _run_detail(client, h, pid, cid)
        assert [a["type"] for a in detail["assertions"]] == ["status_code"]
        assert _extract_rows(detail) == []
    finally:
        _reset()


async def test_debug_echoes_same_vars_as_run(client, session, make_user) -> None:
    """调试台与「运行用例」对同一条用例给同一个提取结论（同一条链、同一时机）。"""
    _inject()
    try:
        _, h = await make_user("d356h", admin=True)
        pid = await _proj(client, h, "D356调试")
        did = await _definition(client, h, pid)
        cid = (await _mk(client, h, pid, did,
                         extractors=[{"var": "tk", "expr": "$.token"}]))["id"]
        d = await client.post(_BASE + "/api-debug",
                              json={"project_id": pid, "case_id": cid}, headers=h)
        assert d.status_code == 200, d.text
        assert d.json()["extracted"] == {"tk": "tk-1"}
        assert (await _run(client, h, pid, cid))["extracted"] == d.json()["extracted"]
    finally:
        _reset()


async def test_extracted_value_keeps_chinese_and_after_assertions(client, session,
                                                                  make_user) -> None:
    """提取读的是终态响应；dict 值用 ensure_ascii=False 保中文（勘误⑥口径）。"""
    _inject()
    try:
        _, h = await make_user("d356i", admin=True)
        pid = await _proj(client, h, "D356终态")
        did = await _definition(client, h, pid)
        cid = (await _mk(client, h, pid, did, extractors=[
            {"var": "cn", "expr": "$.cn.名字"},
            {"var": "who", "expr": "$.cn"}]))["id"]
        body = await _run(client, h, pid, cid)
        assert body["extracted"] == {"cn": "张三", "who": '{"名字": "张三"}'}, body["extracted"]
    finally:
        _reset()


# —— 判据 7：腿 B，变量回传场景上下文 ————————————————


def _ctx(session, pid, u, *, transport=TR, run_id="run-x"):
    return ExecutionContext(session, EventBus(FakeAsyncRedis(decode_responses=True)),
                            run_id, pid, {}, {}, 10_000, transport=transport,
                            actor={"user_id": u.id, "user_name": u.name,
                                   "is_system_admin": u.is_system_admin,
                                   "perms": {"api:case:read"}, "entry": "web"})


async def test_scenario_api_case_step_returns_case_vars(client, session, make_user) -> None:
    """用例提取器取到的值经 StepOutcome.vars 交出，dispatch 处回写 ctx.vars。

    = runner 判据⑩/⑪ 注释里预告的那个「行内 extract」handler：handler 只交增量
    （可审计），认领是 dispatch 那一处 `ctx.vars.update` 的职责（handlers.py:1441）。
    """
    u, h = await make_user("d356j", admin=True)
    pid = await _proj(client, h, "D356腿B")
    did = await _definition(client, h, pid)
    cid = (await _mk(client, h, pid, did, extractors=[
        {"var": "tk", "expr": "$.token"},
        {"var": "trace", "expr": "X-Trace-Id", "from": "header"}]))["id"]
    ctx = _ctx(session, pid, u)
    out = await dispatch({"key": "c1", "kind": "api_case", "name": "c1", "ref": cid,
                          "config": {}, "children": []}, ctx, run_children=make_runner(ctx))
    assert out.status == "pass", out.message
    assert out.vars == {"tk": "tk-1", "trace": "tr-9"}, "取到的值必须从 vars 出口交出去"
    rows = [a for a in out.detail["assertions"] if a.get("scope") == "extract"]
    assert [r["var"] for r in rows] == ["tk", "trace"]
    assert ctx.vars["tk"] == "tk-1" and ctx.vars["trace"] == "tr-9", \
        "dispatch 不认领 = 提取白做：下一步渲染根本读不到这些变量"


async def test_scenario_no_response_skips_extraction_with_row(client, session,
                                                              make_user) -> None:
    """没收到响应 ⇒ 不提取，但留一行「未执行」说明（无 `passed` 键 = 不改判这一步）。"""
    u, h = await make_user("d356k", admin=True)
    pid = await _proj(client, h, "D356腿B跳过")
    did = await _definition(client, h, pid)
    cid = (await _mk(client, h, pid, did,
                     extractors=[{"var": "tk", "expr": "$.token"}]))["id"]
    ctx = _ctx(session, pid, u, transport=BoomTransport(), run_id="run-y")
    out = await dispatch({"key": "c2", "kind": "api_case", "name": "c2", "ref": cid,
                          "config": {}, "children": []}, ctx, run_children=make_runner(ctx))
    assert out.status == "error", "网络失败这一步本来就是 error（提取不背锅也不改判）"
    assert not out.vars, "没有响应就没有变量"
    rows = [a for a in out.detail["assertions"] if a.get("scope") == "extract"]
    assert len(rows) == 1 and "passed" not in rows[0], "说明行不参与全绿判定"
    assert "未执行提取" in rows[0]["error"] and "不是提取器写错" in rows[0]["error"]


async def test_scenario_case_without_extractors_adds_no_rows(client, session,
                                                             make_user) -> None:
    """场景侧的老用例零变化：一条 extract 行都不冒出来（golden 快照的门）。"""
    u, h = await make_user("d356k2", admin=True)
    pid = await _proj(client, h, "D356腿B老用例")
    did = await _definition(client, h, pid)
    cid = (await _mk(client, h, pid, did))["id"]
    ctx = _ctx(session, pid, u, run_id="run-y2")
    out = await dispatch({"key": "c3", "kind": "api_case", "name": "c3", "ref": cid,
                          "config": {}, "children": []}, ctx, run_children=make_runner(ctx))
    assert out.status == "pass", out.message
    assert not out.vars
    assert _rows_scope(out) == [None], "没配提取器时断言表必须逐字不变"


def _rows_scope(out) -> list:
    return [a.get("scope") for a in out.detail["assertions"]]


async def test_scenario_partial_failure_returns_no_vars(client, session, make_user) -> None:
    """场景侧的「失败成套作废」：第一条取到了也不交出去。

    这条是 B4 变异逼出来的：判据原本只钉了「取到就交」，于是「失败时也把半个变量表交出去」
    这个改法全绿。半途写回的实际后果是 ctx.vars 里 tk 是新的、trace 还是上一轮的旧值，
    而步骤消息写着「提取失败」——下游读到的是一份报告里不存在的混合变量表。
    """
    u, h = await make_user("d356n", admin=True)
    pid = await _proj(client, h, "D356腿B作废")
    did = await _definition(client, h, pid)
    cid = (await _mk(client, h, pid, did, extractors=[
        {"var": "tk", "expr": "$.token"},
        {"var": "nope", "expr": "$.missing"},
        {"var": "never", "expr": "$.uid"}]))["id"]
    ctx = _ctx(session, pid, u, run_id="run-z")
    ctx.vars["tk"] = "旧的"
    out = await dispatch({"key": "c4", "kind": "api_case", "name": "c4", "ref": cid,
                          "config": {}, "children": []}, ctx, run_children=make_runner(ctx))
    assert out.status == "fail", out.message
    assert not out.vars, "任一条失败 ⇒ 一条变量都不交（成功的 tk 也不算）"
    assert ctx.vars["tk"] == "旧的", "dispatch 不许把半套结论写进上下文"
    rows = [a for a in out.detail["assertions"] if a.get("scope") == "extract"]
    assert [r["var"] for r in rows] == ["tk", "nope"], "失败即停，never 不该出现"
    assert rows[0]["passed"] is True and rows[1]["passed"] is False, \
        "证据要留着：tk 确实取到了，判负是因为 nope"


async def test_resolve_hands_extractors_to_engine(client, session, make_user) -> None:
    """`api_case_resolve` 随有效形态交出提取器（引擎拿不到 ORM 行，只能一起交）。"""
    from app.core.registry import REGISTRY
    from app.core.service import ctx_from_actor

    u, h = await make_user("d356l", admin=True)
    pid = await _proj(client, h, "D356resolve")
    did = await _definition(client, h, pid)
    cid = (await _mk(client, h, pid, did,
                     extractors=[{"var": "tk", "expr": "$.token", "from": "last_response"}]))["id"]
    spec = REGISTRY.get("api_case_resolve")
    assert spec is not None, "api_case_resolve 未注册"
    sctx = ctx_from_actor({"user_id": u.id, "entry": "web", "perms": ["*"],
                           "is_system_admin": u.is_system_admin}, session)
    out = await spec.handler(spec.model.model_validate({"project_id": pid, "case_id": cid}), sctx)
    assert out.extractors == [{"var": "tk", "expr": "$.token", "from": "last_response"}]
