"""D325 判据刀：误报闭环（规则库 → 执行期判定 → 结果态 → 报告筛选）。

蓝图原话：「这是接口域第一优先补的：规则库、执行期判定、结果态、报告筛选四段要一起接，
只接任何一段都是死代码。」所以这份文件按**段**钉，每段都带一条「只接了这段会怎样」的
正对照：

① 规则库：`subject` × `match_type` 两轴真参与匹配（只有 pattern 的规则库等于只会
   比响应体；主体轴写错会把「响应码 500」这类规则演成永不命中）。
② 执行期判定：默认**关闭**（环境没开判定 ⇒ 同一条响应照旧 failed——否则规则库一有
   行就全平台改判）；开了才按 `higher_than_error` / `higher_than_success` 两条门改判；
   启用的规则才下发；请求没发出去（error）与后置脚本失败都不给免罪。
③ 结果态：误报既不计通过也不计失败、只计已执行（run_record.status=fake_error →
   计划 /status 的 fake_error 格 → 报告快照同值，三处一份口径）。
④ 报告筛选：`GET /runs?status=fake_error` 筛得出、且不误收 passed/failed。
"""
from __future__ import annotations

import httpx
from fastapi import FastAPI, Request

_BASE = "/api/v1"

# 靶：一条「业务失败但平台认为已知」的响应（码 200、正文带失败码、响应头带标记），
# 和一条干净的通过响应。两段用不同 body，避免「规则只比 body」与「比 any」看不出差别。
FLAKY_BODY = {"code": "ORDER_FAILED", "msg": "订单失败：下游超时"}
OK_BODY = {"code": "SUCCESS", "msg": "一切正常"}


def _make_target():
    app = FastAPI()

    @app.get("/flaky")
    async def flaky(request: Request):
        return {"payload": FLAKY_BODY}

    @app.get("/ok")
    async def ok():
        return {"payload": OK_BODY}

    return app


TARGET = _make_target()


def _handler(request: httpx.Request) -> httpx.Response:
    path = request.url.path
    body = FLAKY_BODY if path.endswith("/flaky") else OK_BODY
    return httpx.Response(200, json={"payload": body},
                          headers={"X-Fake-Marker": "known-issue"})


def _inject(*, raise_error: bool = False) -> None:
    from app.modules.api_test import services as svc

    if raise_error:
        def boom(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError("connection refused")

        svc.set_debug_transport(lambda: httpx.MockTransport(boom))
    else:
        svc.set_debug_transport(lambda: httpx.MockTransport(_handler))


def _reset() -> None:
    from app.modules.api_test import services as svc

    svc.set_debug_transport(None)


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _env(client, h, pid: str, fake_error: dict | None, *, name: str = "预发") -> str:
    """建一个环境；fake_error=None 表示压根不写这一段（＝上线前的旧环境）。"""
    cfg: dict = {}
    if fake_error is not None:
        cfg["fake_error"] = fake_error
    r = await client.post(_BASE + "/envs", json={"project_id": pid, "name": name,
                                                 "config": cfg}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _rule(client, h, pid: str, *, name: str, pattern: str, subject: str = "any",
                match_type: str = "contains", enabled: bool = True) -> str:
    r = await client.post(_BASE + "/fake-errors", json={
        "project_id": pid, "name": name, "pattern": pattern, "subject": subject,
        "match_type": match_type, "enabled": enabled,
    }, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _def(client, h, pid: str, *, path: str = "/flaky", assert_ok: bool = True) -> str:
    """一条打到靶接口的定义；assert_ok=True 时断言 `$.payload.code == SUCCESS`
    （跑 /flaky 就必然断言失败——误报免罪的对象正是这种「业务失败」响应）。"""
    assertions = ([{"type": "status_code", "expected": 200}] if not assert_ok else
                  [{"type": "json_path_equals", "path": "$.payload.code", "expected": "SUCCESS"}])
    r = await client.post(_BASE + "/api-definitions", json={
        "project_id": pid, "name": "下单" + path, "method": "GET", "path": path,
        "request": {"method": "GET", "url": "http://target" + path, "assertions": assertions},
    }, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _debug(client, h, pid: str, did: str, env_id: str):
    r = await client.post(_BASE + "/api-debug", json={
        "project_id": pid, "definition_id": did, "env_id": env_id}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _runs(client, h, pid: str, **params):
    r = await client.get(_BASE + "/runs", params={"project_id": pid, **params}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()["items"]


async def test_default_off_the_same_response_stays_failed(client, session, make_user) -> None:
    """段 2 的门：规则在库里、环境没开判定 ⇒ 判据一切照旧。

    这条是整个功能的安全带：enabled 默认 False，若实现漏读这份开关，规则库里随便一行
    就会把全平台的失败响应改判成误报（把真实故障静默免掉）。
    """
    _inject()
    try:
        _, h, pid = await _setup(client, make_user, "A")
        await _rule(client, h, pid, name="已知下游超时", pattern="ORDER_FAILED")
        did = await _def(client, h, pid)
        env_off = await _env(client, h, pid, None)
        b = await _debug(client, h, pid, did, env_off)
        assert b["passed"] is False and b["ok"] is True
        assert b["run_status"] == "failed" and b["fake_error"] is None
        # 连「环境里显式 enabled=false」也一样（不是缺省值的巧合）
        env_explicit = await _env(client, h, pid, {"enabled": False,
                                                   "higher_than_error": True}, name="预发2")
        b2 = await _debug(client, h, pid, did, env_explicit)
        assert b2["run_status"] == "failed" and b2["fake_error"] is None
        assert await _runs(client, h, pid, status="fake_error") == []
    finally:
        _reset()


async def test_hit_and_marked_by_higher_than_error(client, session, make_user) -> None:
    """段 2+3+4 一次跑通：断言失败 + 命中 + higher_than_error ⇒ fake_error 落库、可筛。"""
    _inject()
    try:
        _, h, pid = await _setup(client, make_user, "B")
        rid = await _rule(client, h, pid, name="已知下游超时", pattern="ORDER_FAILED",
                          subject="body", match_type="contains")
        did = await _def(client, h, pid)
        env = await _env(client, h, pid, {"enabled": True, "higher_than_error": True})
        b = await _debug(client, h, pid, did, env)
        assert b["passed"] is False, "误报不改写断言结论本身（passed 是断言事实）"
        assert b["run_status"] == "fake_error"
        assert b["fake_error"] is not None
        assert b["fake_error"]["rule_names"] == ["已知下游超时"]
        assert b["fake_error"]["rule_ids"] == [rid]
        assert b["fake_error"]["subjects"] == ["body"]
        # 证据行：光一个状态字回答不了「凭哪条规则、比的哪一段」
        rows = [a for a in b["assertions"] if a.get("scope") == "fake_error"]
        assert len(rows) == 1 and rows[0]["passed"] is True
        assert "已知下游超时" in rows[0]["expected"]
        assert rows[0]["actual"] == "响应体（包含）"  # 两轴都上屏（中文标签）
        # 段 4：筛得出，且不把 failed 误收进来（这条运行 passed=False，若按「非通过」筛就露馅）
        fe = await _runs(client, h, pid, status="fake_error")
        assert [i["status"] for i in fe] == ["fake_error"]
        assert fe[0]["id"] == b["run_id"]
        assert await _runs(client, h, pid, status="failed") == []
    finally:
        _reset()


async def test_rules_are_fetched_zero_times_when_the_switch_is_off(
    client, session, make_user, monkeypatch,
) -> None:
    """段 1↔2 的接缝：环境没开判定 ⇒ 一次库往返都不发（钉住 `_fake_error_rules` 的注释）。

    口径写的是「没开就不查不是省事的借口」，那就得有门：若哪天有人把门挪到匹配之后
    （先查规则再判开关），功能默认关闭时每条执行都白付一趟查询——测试只在行为上
    看到「没改判」，看不到这趟净退化。正对照（enabled=true ⇒ 恰好 1 次）保证这条
    断言不是因为压根没走到那个函数才绿的。
    """
    from app.core.registry import REGISTRY

    spec = REGISTRY.get("fake_error_rules")
    assert spec is not None
    real = spec.handler
    seen: list[str] = []

    async def counting(payload, ctx):
        seen.append(payload.project_id)
        return await real(payload, ctx)

    monkeypatch.setattr(spec, "handler", counting)
    _inject()
    try:
        _, h, pid = await _setup(client, make_user, "L")
        await _rule(client, h, pid, name="已知下游超时", pattern="ORDER_FAILED")
        did = await _def(client, h, pid)

        off = await _env(client, h, pid, None, name="不开判定")
        assert (await _debug(client, h, pid, did, off))["run_status"] == "failed"
        assert seen == [], "环境未开判定却查了规则库（默认关闭也在付费）"

        on = await _env(client, h, pid, {"enabled": True, "higher_than_error": True},
                        name="开判定")
        assert (await _debug(client, h, pid, did, on))["run_status"] == "fake_error"
        assert seen == [pid], "开判定后规则查询次数不是恰好一次：" + str(seen)
    finally:
        _reset()


async def test_higher_than_error_off_keeps_failure_visible(client, session, make_user) -> None:
    """段 2 反向腿：higher_than_error=false ⇒ 命中了也不改判（画在设置页上就得真管用）。"""
    _inject()
    try:
        _, h, pid = await _setup(client, make_user, "C")
        await _rule(client, h, pid, name="已知下游超时", pattern="ORDER_FAILED")
        did = await _def(client, h, pid)
        env = await _env(client, h, pid, {"enabled": True, "higher_than_error": False})
        b = await _debug(client, h, pid, did, env)
        assert b["run_status"] == "failed" and b["fake_error"] is None
        assert "环境未开启" not in str(b["assertions"])  # 不改判时也不往断言表里塞话
    finally:
        _reset()


async def test_higher_than_success_marks_a_passing_run(client, session, make_user) -> None:
    """段 2 第三条腿：本来通过 + higher_than_success ⇒ 同样置误报。

    这条腿此前没有写入方（口径注释里承诺了却没实现＝假控件）。钉住它才算「两轴门都在
    读」：否则设置页那个开关改了等于没改。
    """
    _inject()
    try:
        _, h, pid = await _setup(client, make_user, "D")
        await _rule(client, h, pid, name="响应头带已知标记", pattern="known-issue",
                    subject="headers")
        did = await _def(client, h, pid, path="/ok")  # 断言成立：payload.code == SUCCESS
        env = await _env(client, h, pid, {"enabled": True, "higher_than_error": True,
                                          "higher_than_success": True})
        b = await _debug(client, h, pid, did, env)
        assert b["passed"] is True and b["run_status"] == "fake_error"
        # 关掉这条腿（另一条开着）⇒ 同一次运行回到 passed：证明读的是这条开关，不是 enabled
        env2 = await _env(client, h, pid, {"enabled": True, "higher_than_error": True,
                                           "higher_than_success": False}, name="预发2")
        b2 = await _debug(client, h, pid, did, env2)
        assert b2["run_status"] == "passed" and b2["fake_error"] is None
    finally:
        _reset()


async def test_subject_axis_decides_what_is_compared(client, session, make_user) -> None:
    """段 1 主体轴：同一条 pattern 换主体就从「不命中」变「命中」。

    pattern="known-issue" 只出现在响应头里 ⇒ subject=body 不命中、subject=any 命中。
    这条腿钉的是「规则库真带 subject 下去」：若执行核把 subject 丢了按 body 比，前半红。
    """
    _inject()
    try:
        _, h, pid = await _setup(client, make_user, "E")
        await _rule(client, h, pid, name="响应头标记", pattern="known-issue", subject="body")
        did = await _def(client, h, pid, path="/ok")
        env = await _env(client, h, pid, {"enabled": True, "higher_than_success": True})
        b = await _debug(client, h, pid, did, env)
        assert b["run_status"] == "passed", "响应体里没有这个词，按 body 比就不该命中"

        await _rule(client, h, pid, name="响应头标记2", pattern="known-issue", subject="status")
        b2 = await _debug(client, h, pid, did, env)
        assert b2["run_status"] == "passed", "status 主体比的是 \"200\"，也不该命中"

        await _rule(client, h, pid, name="响应头标记3", pattern="known-issue", subject="headers")
        b3 = await _debug(client, h, pid, did, env)
        assert b3["run_status"] == "fake_error"
        assert b3["fake_error"]["subjects"] == ["headers"]
    finally:
        _reset()


async def test_match_type_axis(client, session, make_user) -> None:
    """段 1 条件轴：regex / equals / not_contains 各自真参与匹配。

    三段用同一条规则位（PATCH 改 match_type）而不是三条规则——若三条并存，前一条命中
    就能把后两条喂饱，等于没测。
    """
    _inject()
    try:
        _, h, pid = await _setup(client, make_user, "F")
        rid = await _rule(client, h, pid, name="码等于失败", pattern="ORDER_FAILED",
                          subject="body", match_type="equals")
        did = await _def(client, h, pid)
        env = await _env(client, h, pid, {"enabled": True, "higher_than_error": True})
        # equals：整段文本 == pattern？body 里还包着 msg，不等 ⇒ 不命中
        assert (await _debug(client, h, pid, did, env))["run_status"] == "failed"

        r = await client.patch(_BASE + f"/fake-errors/{rid}", json={
            "project_id": pid, "match_type": "regex",
            "pattern": r"ORDER_[A-Z]+"}, headers=h)
        assert r.status_code == 200, r.text
        assert (await _debug(client, h, pid, did, env))["run_status"] == "fake_error"

        r = await client.patch(_BASE + f"/fake-errors/{rid}", json={
            "project_id": pid, "match_type": "not_contains", "pattern": "NEVER-APPEARS"},
            headers=h)
        assert r.status_code == 200, r.text
        # not_contains 命中＝规则库写反了还「永远免罪」，所以这条必须算命中（口径见
        # fake_error.matches 注释：拿不到那一段才一律不命中，拿得到就照字面比）
        assert (await _debug(client, h, pid, did, env))["run_status"] == "fake_error"
    finally:
        _reset()


async def test_only_enabled_rules_reach_the_executor(client, session, make_user) -> None:
    """段 1 取规则只取启用的：禁用一条＝这条不参与判定（不是「规则库整块失效」）。"""
    _inject()
    try:
        _, h, pid = await _setup(client, make_user, "G")
        rid = await _rule(client, h, pid, name="已知下游超时", pattern="ORDER_FAILED")
        did = await _def(client, h, pid)
        env = await _env(client, h, pid, {"enabled": True, "higher_than_error": True})
        assert (await _debug(client, h, pid, did, env))["run_status"] == "fake_error"
        r = await client.patch(_BASE + f"/fake-errors/{rid}",
                               json={"project_id": pid, "enabled": False}, headers=h)
        assert r.status_code == 200, r.text
        b = await _debug(client, h, pid, did, env)
        assert b["run_status"] == "failed" and b["fake_error"] is None
    finally:
        _reset()


async def test_request_never_sent_and_teardown_failure_are_not_forgiven(
    client, session, make_user,
) -> None:
    """两条不给免罪的腿：请求没发出去（没有响应可比）与环境后置脚本失败（本平台自己的错）。"""
    try:
        _, h, pid = await _setup(client, make_user, "H")
        await _rule(client, h, pid, name="万能规则", pattern="NEVER-APPEARS",
                    subject="any", match_type="not_contains")  # 任何响应都命中（含空响应）
        did = await _def(client, h, pid)
        env = await _env(client, h, pid, {"enabled": True, "higher_than_error": True})
        _inject(raise_error=True)
        b = await _debug(client, h, pid, did, env)
        assert b["ok"] is False and b["run_status"] == "error", "连接失败不是误报"
        assert b["fake_error"] is None
    finally:
        _reset()

    try:
        _inject()  # 靶恢复：这一段要的是「请求成功但后置脚本炸了」，不是网络失败
        _, h2, pid2 = await _setup(client, make_user, "I")
        await _rule(client, h2, pid2, name="万能规则", pattern="NEVER-APPEARS",
                    subject="any", match_type="not_contains")
        did2 = await _def(client, h2, pid2)
        r = await client.post(_BASE + "/envs", json={
            "project_id": pid2, "name": "坏后置", "config": {
                "fake_error": {"enabled": True, "higher_than_error": True},
                "scripts": {"teardown": {"enabled": True, "code": "raise ValueError('boom')"}}}},
            headers=h2)
        assert r.status_code == 201, r.text
        b = await _debug(client, h2, pid2, did2, r.json()["id"])
        assert b["run_status"] == "failed", "环境后置脚本失败不能被一条响应正则一起免掉"
        assert b["fake_error"] is None
        assert any(a.get("scope") == "env" and a["passed"] is False for a in b["assertions"])
    finally:
        _reset()


async def test_fake_error_counts_as_executed_not_passed_in_plan_and_report(
    client, session, make_user,
) -> None:
    """段 3 的下游：同一份口径从 run_record 流到计划实时态与报告快照（三处一份）。

    口径（MS：executedCount = 未通过 + 误报 + 通过）：误计入「已执行」、不计「通过」、
    不计「未通过」、不计「未执行」。通过率分子里没有它。
    """
    _inject()
    try:
        _, h, pid = await _setup(client, make_user, "J")
        await _rule(client, h, pid, name="已知下游超时", pattern="ORDER_FAILED")
        did = await _def(client, h, pid)
        rc = await client.post(_BASE + "/api-cases", json={
            "project_id": pid, "definition_id": did, "name": "下单用例"}, headers=h)
        assert rc.status_code == 201, rc.text
        case_id = rc.json()["id"]
        env_id = await _env(client, h, pid, {"enabled": True, "higher_than_error": True})
        rp = await client.post(_BASE + "/plans", json={"project_id": pid, "name": "回归"},
                               headers=h)
        assert rp.status_code == 201, rp.text
        plan_id = rp.json()["id"]
        rl = await client.post(_BASE + f"/plans/{plan_id}/case-links", json={
            "project_id": pid, "plan_id": plan_id, "subject_type": "api_case",
            "subject_id": case_id}, headers=h)
        assert rl.status_code == 201, rl.text

        # 用「运行用例」入口（trigger=manual），不是调试：计划里跑的就是这条链
        rr = await client.post(_BASE + f"/api-cases/{case_id}/run",
                               json={"project_id": pid, "case_id": case_id, "env_id": env_id},
                               headers=h)
        assert rr.status_code == 200, rr.text
        assert await _runs(client, h, pid, status="fake_error", trigger="manual")

        s = (await client.get(_BASE + f"/plans/{plan_id}/status",
                              params={"project_id": pid}, headers=h)).json()
        assert (s["total"], s["executed"], s["passed"], s["failed"]) == (1, 1, 0, 0)
        assert s["fake_error"] == 1 and s["not_executed"] == 0
        assert s["pass_rate"] == 0.0 and s["execute_rate"] == 1.0
        link = next(i for i in s["links"] if i["subject_id"] == case_id)
        assert link["result"] == "fake_error" and link["executed"] is True

        rep = await client.post(_BASE + f"/plans/{plan_id}/reports",
                                json={"project_id": pid, "name": "报告"}, headers=h)
        assert rep.status_code == 201, rep.text
        head = rep.json()
        assert head["fake_error"] == 1 and head["passed"] == 0 and head["failed"] == 0
        assert head["executed"] == 1 and head["total"] == 1
        got = (await client.get(_BASE + f"/plan-reports/{head['id']}",
                                params={"project_id": pid}, headers=h)).json()
        assert got["fake_error"] == 1, "报告详情与生成时刻不同值＝读路径现算了"
        assert got["passed"] == 0 and got["failed"] == 0 and got["executed"] == 1
    finally:
        _reset()


async def test_plan_link_real_failure_beats_a_fake_error_hit(
    client, session, make_user,
) -> None:
    """段 3 保守口径：同一条关联先误报后真失败 ⇒ 结论是 failed，不是 fake_error。

    真失败永远压过误报——一条规则不该把真实故障免成「已知问题」（口径同 _link_result：
    终态里出现过 failed/error 即 failed，不看最后一次）。
    """
    from app.modules.execution.models import RunRecord

    _inject()
    try:
        _, h, pid = await _setup(client, make_user, "K")
        await _rule(client, h, pid, name="已知下游超时", pattern="ORDER_FAILED")
        did = await _def(client, h, pid)
        rc = await client.post(_BASE + "/api-cases", json={
            "project_id": pid, "definition_id": did, "name": "下单用例"}, headers=h)
        case_id = rc.json()["id"]
        env_id = await _env(client, h, pid, {"enabled": True, "higher_than_error": True})
        rp = await client.post(_BASE + "/plans", json={"project_id": pid, "name": "回归"},
                               headers=h)
        plan_id = rp.json()["id"]
        await client.post(_BASE + f"/plans/{plan_id}/case-links", json={
            "project_id": pid, "plan_id": plan_id, "subject_type": "api_case",
            "subject_id": case_id}, headers=h)
        assert (await client.post(_BASE + f"/api-cases/{case_id}/run",
                                  json={"project_id": pid, "case_id": case_id,
                                        "env_id": env_id}, headers=h)).status_code == 200
        s = (await client.get(_BASE + f"/plans/{plan_id}/status",
                              params={"project_id": pid}, headers=h)).json()
        assert s["fake_error"] == 1 and s["failed"] == 0

        # 补一次真失败的历史运行（直接写库：这里要的是「库里出现过 failed」这个事实）
        session.add(RunRecord(project_id=pid, subject_type="api_case", subject_id=case_id,
                              subject_name="下单用例", trigger="manual", status="failed"))
        await session.commit()
        s2 = (await client.get(_BASE + f"/plans/{plan_id}/status",
                               params={"project_id": pid}, headers=h)).json()
        assert s2["failed"] == 1 and s2["fake_error"] == 0, "误报把真实故障免掉了"
        assert s2["executed"] == 1 and s2["pass_rate"] == 0.0
    finally:
        _reset()


async def _setup(client, make_user, tag: str):
    _, h = await make_user("fe325" + tag, admin=True)
    return _, h, await _proj(client, h, "误报" + tag)
