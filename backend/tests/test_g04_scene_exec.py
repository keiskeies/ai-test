"""G04 后端半边（§L15）：ui_case 的两条死列（performance_mode / browser）接成真消费方。

这个文件钉五条腿，每条腿的存在理由：

① performance_mode=True 的**失败**用例 → 库里零制品，但失败结论（fail 行、run=failed、
   断言消息）一条不少。这条腿钉的是裁定 A 的正面：开关砍的是取证，不是结论。
② performance_mode=True + 用户显式 `screenshot` 命令 → 该截图仍在（恰好 1 张，
   reason=screenshot 命令）。钉的是裁定 A 的边界：显式命令是测试内容，不是取证。
③ 默认（performance_mode 从未设置）失败用例 → 自动取证三条照常在：
   失败当场 1 图 + 1 DOM、终态 1 图。开关的默认值必须保持既有行为。
④ browser → browser_channel 的解析表（None→跟随全局 / chromium→"" / chrome、msedge→
   原值）。**不真起 chrome/msedge**：解析腿走 resolve 出参；launch  kwargs 腿把
   playwright 整个换成假件（channel 原样进 `pw.chromium.launch` 的 kw 即算接上，
   真 chrome/msedge 在本机没装，装没装、能不能起没测过——报告里如实标）。
⑤ debug（HTTP /debug）与场景（引擎 ui_case 步骤）两条路径拿到**同一个** browser_channel
   与 auto_capture——单一真相源的行为证据。全局故意配成与用例列不同值：哪条路径还在
   硬填 settings，谁的 kw 就跟另一条对不上。

真浏览器判据照 test_ui_core / test_ui_debug：module 级真起一次 chromium，起不来整文件
skip 并打印原因（绝不静默绿）。⑤ 两条腿都是假驱动（monkeypatch ui_core.run_ui 这个
既有接缝），不依赖真浏览器。靶场走 8322 起顺延（前端车道端口绝不占）。
"""
from __future__ import annotations

import asyncio
import socket
import threading
import time
from contextlib import asynccontextmanager

import pytest
from fakeredis import FakeAsyncRedis
from httpx import AsyncClient

DEFAULT_UI_TARGET_PORT = 8322  # 与 test_ui_debug 同段；9999/8321/5173 是前端车道，不碰


def _pick_port() -> int:
    import os

    base = int(os.environ.get("TP_UI_TARGET_PORT", str(DEFAULT_UI_TARGET_PORT)))
    for p in range(base, base + 8):
        with socket.socket() as s:
            try:
                s.bind(("127.0.0.1", p))
            except OSError:
                continue
            return p
    raise RuntimeError(f"{base}..{base + 7} 全被占用，起不了 UI 靶场")


@pytest.fixture(scope="module")
def base_url():
    """靶场 uvicorn 线程，module 级复用（起停一次），teardown 必关。"""
    import uvicorn

    from scripts.target_app import app

    port = _pick_port()
    cfg = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error")
    server = uvicorn.Server(cfg)
    th = threading.Thread(target=server.run, daemon=True)
    th.start()
    deadline = time.time() + 15
    while not server.started:
        if time.time() > deadline:
            raise RuntimeError("靶场 uvicorn 15s 没起来")
        time.sleep(0.05)
    yield f"http://127.0.0.1:{port}"
    server.should_exit = True
    th.join(timeout=8)
    assert not th.is_alive(), "靶场线程没收尾，会拖住后续测试"


@pytest.fixture(scope="module")
def browser_version():
    """真浏览器判据：起得来才跑，起不来整文件 skip（打印原因，绝不静默）。"""
    async def probe() -> str:
        from playwright.async_api import async_playwright

        async with async_playwright() as pw:
            b = await pw.chromium.launch(headless=True)
            v = b.version
            await b.close()
            return v

    try:
        return asyncio.run(probe())
    except Exception as e:  # noqa: BLE001 skip 判据就是一切启动失败
        pytest.skip(f"真实 chromium 启动失败，本文件全部跳过（这不是通过）："
                    f"{type(e).__name__}: {str(e)[:300]}")


@pytest.fixture
def fake_bus():
    from app.core.eventbus import init_bus

    return init_bus(client=FakeAsyncRedis(decode_responses=True))


@asynccontextmanager
async def _settings_patch(**kw):
    """临时改 Settings（lru_cache 单例，setattr+finally 还原，test_ui_debug._concurrency 先例）。"""
    from app.core.config import get_settings

    s = get_settings()
    old = {k: getattr(s, k) for k in kw}
    for k, v in kw.items():
        setattr(s, k, v)
    try:
        yield
    finally:
        for k, v in old.items():
            setattr(s, k, v)


# —— 资产构造小工具（形状照 test_ui_debug，命名各文件独立不互 import） ——————


async def _setup(client: AsyncClient, make_user, tag: str):
    boss, hb = await make_user("g04be" + tag)
    pid = (await client.post("/api/v1/projects", json={"name": "g04be" + tag},
                             headers=hb)).json()["id"]
    return boss, hb, pid


async def _env(client: AsyncClient, h, pid, base: str) -> str:
    r = await client.post("/api/v1/envs", json={
        "project_id": pid, "name": "env" + str(time.time_ns() % 10**9),
        "config": {"vars": [["base_url", base]]}}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _el(client: AsyncClient, h, pid, name, locator_type, locator) -> str:
    r = await client.post("/api/v1/ui-elements", json={
        "project_id": pid, "name": name, "locator_type": locator_type, "locator": locator},
        headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


def login_steps(eaccount: str, epassword: str, esubmit: str) -> list[dict]:
    """真通过的登录序列（靶场 /ui/login，demo/demo123 正确口令落 /ui/home）。"""
    return [
        {"id": "u1", "type": "open", "input": "${base_url}/ui/login"},
        {"id": "u2", "type": "input", "element_id": eaccount, "input": "demo"},
        {"id": "u3", "type": "input", "element_id": epassword, "input": "demo123"},
        {"id": "u4", "type": "click", "element_id": esubmit},
        {"id": "u5", "type": "assert_title", "input": "工作台"},
    ]


def failing_login_steps(ea: str, ep: str, es: str) -> list[dict]:
    """错口令 → 停在登录页 → 标题断言不过（test_ui_debug 同款「跑成了但没过」形状）。"""
    steps = login_steps(ea, ep, es)
    steps[2]["input"] = "wrong-password"
    steps[4] = {"id": "u5", "type": "assert_text",
                "inline_locator": {"type": "id", "value": "login-tip"}, "input": "登录成功"}
    return steps


async def _login_case(client, h, pid, base, *, fail: bool = False,
                      extra: list[dict] | None = None) -> str:
    """建三个真元素 + 环境 + 用例，返回用例 id（元素 id 现造现用，步骤里填的是 id）。"""
    ea = await _el(client, h, pid, "账号框", "id", "account")
    ep = await _el(client, h, pid, "口令框", "css", "#password")
    es = await _el(client, h, pid, "登录按钮", "id", "submit")
    env_id = await _env(client, h, pid, base)
    steps = failing_login_steps(ea, ep, es) if fail else login_steps(ea, ep, es)
    steps = steps + list(extra or [])
    r = await client.post("/api/v1/ui-cases", json={
        "project_id": pid, "name": "g04案" + str(time.time_ns() % 10**9),
        "steps": steps, "env_id": env_id}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _patch(client: AsyncClient, h, pid, cid, **body):
    r = await client.patch("/api/v1/ui-cases/" + cid,
                           json={"project_id": pid, **body}, headers=h)
    assert r.status_code == 200, r.text
    return r


async def _resolve(client, session, pid, cid):
    """注册表直调（ui_case_resolve 是 http=None 的内部件，没有 HTTP 面）。"""
    from app.core.registry import REGISTRY
    from app.core.service import ServiceCtx

    spec = REGISTRY.get("ui_case_resolve")
    assert spec is not None, "ui_case_resolve 未注册（create_app 没装配 ui_test？）"
    ctx = ServiceCtx(entry="http", user_id="u", user_name="",
                     is_system_admin=True, perms={"*"}, db=session)
    out = await spec.handler(spec.model.model_validate({"project_id": pid, "case_id": cid}), ctx)
    return out.model_dump()


# ══════════════════ ① perf=True：失败无制品，但结论一条不少 ══════════════════


async def test_perf_mode_fail_no_artifacts_but_conclusion_intact(
        client, session, make_user, base_url, fake_bus, browser_version) -> None:
    _, h, pid = await _setup(client, make_user, "P1")
    cid = await _login_case(client, h, pid, base_url, fail=True)
    assert (await _patch(client, h, pid, cid, performance_mode=True)).json()[
        "performance_mode"] is True

    r = await client.post(f"/api/v1/ui-cases/{cid}/debug", json={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ok"] is True and body["passed"] is False and body["status"] == "failed", \
        "关掉取证不等于跑赢：失败结论必须原样成立"
    assert body["artifacts"] == [], "performance_mode 下零自动取证：" + str(body["artifacts"])

    from sqlalchemy import select

    from app.modules.execution.models import RunArtifact, RunRecord, RunStepResult

    arts = (await session.execute(
        select(RunArtifact).where(RunArtifact.run_id == body["run_id"]))).scalars().all()
    assert arts == [], "制品库必须一行都没有（截图/DOM 都不许进）"
    rec = await session.get(RunRecord, body["run_id"])
    assert rec.status == "failed", "run 终态仍是 failed（不是被开关洗成 passed）"
    rows = {r.step_key: r for r in (await session.execute(
        select(RunStepResult).where(RunStepResult.run_id == body["run_id"]))).scalars().all()}
    assert rows["u5"].status == "fail" and rows["case"].status == "fail"
    assert rows["u5"].detail and rows["u5"].detail.get("message"), \
        "失败命令的 message 是查因的唯一线索，取证可以省、话不能省"


# ══════════════ ② perf=True + 显式 screenshot：用户命令永远照常执行 ══════════════


async def test_perf_mode_explicit_screenshot_survives(
        client, session, make_user, base_url, fake_bus, browser_version) -> None:
    _, h, pid = await _setup(client, make_user, "P2")
    cid = await _login_case(client, h, pid, base_url, extra=[{"id": "u6", "type": "screenshot"}])
    await _patch(client, h, pid, cid, performance_mode=True)

    r = await client.post(f"/api/v1/ui-cases/{cid}/debug", json={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["passed"] is True, body
    # perf=True：终态截图被闸掉 ⇒ 只剩用户那一张。恰好等于 1 才钉得住边界——
    # 「>=1」会把「闸没生效、终态图混进来」放过去。
    assert [a["kind"] for a in body["artifacts"]] == ["SCREENSHOT"], \
        "恰好一张且只有显式命令那张：" + str(body["artifacts"])
    assert body["artifacts"][0]["reason"] == "screenshot 命令"
    assert body["artifacts"][0]["bytes"] > 1000, "截图必须是真字节，不是空占位"


# ══════════════ ③ 默认值保持既有行为：失败自动取证照常三条 ══════════════


async def test_default_captures_auto_evidence_on_fail(
        client, session, make_user, base_url, fake_bus, browser_version) -> None:
    """performance_mode 从未设置的存量形状：2 图 + 1 DOM 一条不少（默认=既有行为）。"""
    _, h, pid = await _setup(client, make_user, "P3")
    cid = await _login_case(client, h, pid, base_url, fail=True)
    got = (await client.get("/api/v1/ui-cases/" + cid, params={"project_id": pid},
                            headers=h)).json()
    assert got["performance_mode"] is False, "新建默认必须关（存量行的 0 是真话）"

    r = await client.post(f"/api/v1/ui-cases/{cid}/debug", json={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["status"] == "failed"
    reasons = sorted(a["reason"] for a in body["artifacts"])
    assert reasons == sorted(["命令失败自动截图", "命令失败自动 DOM 快照", "整案终态截图"]), \
        "默认失败 = 当场 1 图 + 1 DOM + 终态 1 图，一条不多一条不少：" + str(reasons)


# ══════════════ ③b 循环体内的失败取证同样吃开关（第四个闸位） ══════════════


async def test_perf_mode_loop_body_fail_no_artifacts(
        client, session, make_user, base_url, fake_bus, browser_version) -> None:
    """主循环、循环体、终态是三个独立闸位——只闸前两处的实现能骗过 ①。

    loop(2) 体内一条必挂断言：第一轮 fail 即中断循环（确定语义），制品口径同 ①。
    """
    from sqlalchemy import select

    from app.modules.execution.models import RunArtifact, RunRecord

    _, h, pid = await _setup(client, make_user, "P3B")
    # 轮数给 int 而不是 "2"：保存闸（commands._loop_rounds）放行纯数字串，但执行核
    # _control_plan 只收整数——串能存进去、跑出来是 error 行，两闸口径本来就漂
    # （既有问题，不属本卡，报告里记一笔）。这里用两种闸都认的形状。
    steps = [{"id": "u1", "type": "open", "input": "${base_url}/ui/login"},
             {"id": "u2", "type": "loop", "input": 2, "loop_body": 1},
             {"id": "u3", "type": "assert_text",
              "inline_locator": {"type": "id", "value": "login-tip"}, "input": "登录成功"}]
    env_id = await _env(client, h, pid, base_url)
    r = await client.post("/api/v1/ui-cases", json={
        "project_id": pid, "name": "g04循环案" + str(time.time_ns() % 10**9),
        "steps": steps, "env_id": env_id}, headers=h)
    assert r.status_code == 201, r.text
    cid = r.json()["id"]

    # 先钉默认形状：体内 1 图 + 1 DOM + 终态 1 图（闸位在这里也在生效）
    body0 = (await client.post(f"/api/v1/ui-cases/{cid}/debug",
                               json={"project_id": pid}, headers=h)).json()
    assert body0["status"] == "failed", str(body0.get("error")) + " | " \
        + str([(c.get("id"), c.get("status"), c.get("message")) for c in body0["commands"]])
    assert sorted(a["reason"] for a in body0["artifacts"]) == sorted(
        ["命令失败自动截图", "命令失败自动 DOM 快照", "整案终态截图"])

    await _patch(client, h, pid, cid, performance_mode=True)
    body = (await client.post(f"/api/v1/ui-cases/{cid}/debug",
                              json={"project_id": pid}, headers=h)).json()
    assert body["status"] == "failed" and body["artifacts"] == []
    arts = (await session.execute(
        select(RunArtifact).where(RunArtifact.run_id == body["run_id"]))).scalars().all()
    assert arts == []
    rec = await session.get(RunRecord, body["run_id"])
    assert rec.status == "failed", "循环体取证可关，失败结论不可关"


# ══════════════ ④ browser → channel 解析表 + launch kwargs ══════════════


async def test_browser_channel_resolution_table(client, session, make_user) -> None:
    """解析表逐格钉：None→跟随全局 / chromium→"" / chrome→"chrome" / msedge→"msedge"。

    词表只有这三个（schemas.BROWSER_VALUES 写侧闸死）；firefox 进不来，这里不设防——
    多写一层"防御"反而暗示存在第四种值。
    """
    _, h, pid = await _setup(client, make_user, "C4")
    r = await client.post("/api/v1/ui-cases", json={
        "project_id": pid, "name": "词表案" + str(time.time_ns() % 10**9),
        "steps": [{"id": "u1", "type": "open", "input": "${base_url}/ui/login"}]}, headers=h)
    assert r.status_code == 201, r.text
    cid = r.json()["id"]

    # 格 1：browser=NULL + 全局留空（默认）→ ""
    assert (await _resolve(client, session, pid, cid))["browser_channel"] == ""
    # 格 2：browser=NULL + 全局配了 chrome → 跟随全局（全局只在这一格有发言权）
    async with _settings_patch(ui_browser_channel="chrome"):
        assert (await _resolve(client, session, pid, cid))["browser_channel"] == "chrome"
        # 格 2b：用例列 chromium 压过全局 chrome —— 用例语义优先于部署默认
        await _patch(client, h, pid, cid, browser="chromium", browser_set=True)
        assert (await _resolve(client, session, pid, cid))["browser_channel"] == ""
    # 格 3/4：chrome / msedge 原值当 channel
    for value in ("chrome", "msedge"):
        await _patch(client, h, pid, cid, browser=value, browser_set=True)
        assert (await _resolve(client, session, pid, cid))["browser_channel"] == value, \
            f"browser={value} 必须原样进 channel"
    # resolve 出参必须同时带 performance_mode（两个消费方共用的另一半）
    out = await _resolve(client, session, pid, cid)
    assert out["performance_mode"] is False and "browser_channel" in out


async def test_run_ui_passes_channel_to_launch_kwargs(monkeypatch) -> None:
    """channel 一路进 `pw.chromium.launch` 的 kw；playwright 整体换假件，**不真起** chrome/msedge。

    本机没装 chrome/msedge，它们起不起得来没测过（报告如实标）；这条腿钉的是
    「解析出的最终值确实交给了启动调用」这一段，不是那两个浏览器的可用性。
    """
    import playwright.async_api as pa

    from app.modules.execution.ui_core import run_ui

    launches: list[dict] = []

    class _Page:
        def on(self, event, handler):  # _Browser._instrument 挂 dialog 监听
            pass

        def set_default_timeout(self, ms):
            pass

        async def screenshot(self, **kw):
            return b"png"

        async def content(self):
            return "<html></html>"

    class _Ctx:
        def on(self, event, handler):  # _Browser 挂新窗口监听
            pass

        async def new_page(self):
            return _Page()

    class _Browser:
        async def new_context(self, **kw):
            return _Ctx()

        async def close(self):
            pass

    class _Chromium:
        async def launch(self, **kw):
            launches.append(kw)
            return _Browser()

    class _PW:
        chromium = _Chromium()

    class _CM:
        async def __aenter__(self):
            return _PW()

        async def __aexit__(self, *exc):
            return False

    monkeypatch.setattr(pa, "async_playwright", lambda: _CM())

    res = await run_ui([], elements={}, headless=True, browser_channel="")
    assert res.ok is True and launches == [{"headless": True}], \
        'channel="" 时 launch 参数里必须没有 channel 键（内置引擎不是名为 chromium 的 channel）'
    # **签名默认值的正对照**（缺了它，下面那条 0 件的断言是半瞎的）：同一个假页上
    # 不写 auto_capture ⇒ 终态截图必须真出 1 件。这一腿把"默认=既有行为"钉成行为差异
    # ——把签名默认翻成 False（一处改动、所有省略该参的调用方一起变），这条立刻变红。
    # 只有"关闭 ⇒ 0 件"、没有"默认 ⇒ 1 件"，默认值怎么翻都测不出来（实测过：翻默认
    # 后本文件仍 7 passed，就是一间只测"关灯后是黑的"、不测"开灯是亮的"的房间）。
    default_shots = [a for a in res.artifacts if a["reason"] == "整案终态截图"]
    assert len(default_shots) == 1, \
        "auto_capture 默认必须开（省略该参=既有行为）：" + str(res.artifacts)
    res = await run_ui([], elements={}, headless=True, browser_channel="msedge")
    assert launches[-1] == {"headless": True, "channel": "msedge"}
    res = await run_ui([], elements={}, headless=True, browser_channel="chrome",
                       auto_capture=False)
    assert launches[-1] == {"headless": True, "channel": "chrome"}
    assert res.artifacts == [], "auto_capture=False ⇒ 终态截图也不采（同页默认出 1 件，见上）"


# ══════════════ ⑤ debug 与场景两条路径拿到同一个解析结果 ══════════════


async def test_debug_and_scenario_share_one_resolution(
        client, session, make_user, fake_bus, monkeypatch) -> None:
    """全局故意配成 chrome、用例列配成 msedge + performance_mode=True。

    两条路径必须都交出 msedge/auto_capture=False：
    - 谁还在硬填 settings，谁的 channel 就是 chrome（和另一条对不上）；
    - 谁没把 performance_mode 折成 auto_capture=False，谁就是 True。
    场景腿经注册表拿 resolve 出参（契约 1：不许直连用例模块），所以这条同时钉住
    「传送带」本身通不通。
    """
    from app.modules.execution import ui_core
    from app.modules.execution.ui_core import UiResult
    from app.modules.scenario.engine.context import ExecutionContext
    from app.modules.scenario.engine.handlers import dispatch, make_runner

    owner, h, pid = await _setup(client, make_user, "S5")
    r = await client.post("/api/v1/envs", json={
        "project_id": pid, "name": "s5env",
        "config": {"vars": [["base_url", "http://fake-target"]]}}, headers=h)
    assert r.status_code == 201, r.text
    env_id = r.json()["id"]
    r = await client.post("/api/v1/ui-cases", json={
        "project_id": pid, "name": "s5案",
        "steps": [{"id": "u1", "type": "open", "input": "${base_url}/ui/login"},
                  {"id": "u2", "type": "assert_title", "input": "演示商城"}],
        "env_id": env_id}, headers=h)
    assert r.status_code == 201, r.text
    cid = r.json()["id"]
    await _patch(client, h, pid, cid, browser="msedge", browser_set=True,
                 performance_mode=True)

    calls: list[dict] = []

    async def fake_run_ui(commands, **kw):
        calls.append({"commands": commands, **kw})
        return UiResult(ok=True, passed=True,
                        commands=[{"id": str(c.get("id")), "type": c.get("type"),
                                   "status": "pass", "message": "fake", "elapsed_ms": 1,
                                   "assertions": [], "detail": {}} for c in commands])

    monkeypatch.setattr(ui_core, "run_ui", fake_run_ui)

    async with _settings_patch(ui_browser_channel="chrome"):
        # —— 腿 A：debug（HTTP 端点 → _execute_ui_run，worker 与它共用同一函数）——
        d = await client.post(f"/api/v1/ui-cases/{cid}/debug",
                              json={"project_id": pid}, headers=h)
        assert d.status_code == 200, d.text
        # —— 腿 B：场景引擎的 ui_case 步骤（经 REGISTRY 的 resolve 出参）——
        from app.core.eventbus import EventBus

        ctx = ExecutionContext(session, EventBus(FakeAsyncRedis(decode_responses=True)),
                               "run-g04", pid, {}, {}, 10_000,
                               actor={"user_id": owner.id, "user_name": owner.name,
                                      "is_system_admin": False,
                                      "perms": {"ui:case:read"}, "entry": "web"})
        node = {"key": "uc1", "kind": "ui_case", "name": "s5", "ref": cid, "disable": False,
                "config": {}, "children": []}
        outcome = await dispatch(node, ctx, run_children=make_runner(ctx))
        assert outcome.status == "pass", outcome.message

    assert len(calls) == 2, "debug 一次 + 场景一次：" + str(len(calls))
    a, b = calls
    assert a["browser_channel"] == "msedge", "debug 路径必须吃用例列，不是全局 chrome"
    assert b["browser_channel"] == "msedge", "场景路径必须经 resolve 出参拿到同一个值"
    assert a["auto_capture"] is False and b["auto_capture"] is False, \
        "performance_mode=True ⇒ 两条路径都交出 auto_capture=False"
    assert a["base_url"] == b["base_url"] == "http://fake-target"
