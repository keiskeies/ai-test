"""D351：公共脚本接进执行链（审计 A15/§154.4，卡片 #28）。

两条执行链共用同一个 `public_script_resolve`（REGISTRY 分发；契约 1——引擎/env 域不 import
project_settings 模型，跨模块只走注册表）：

- 场景 script 步骤：`config.script_id`（公共脚本引用）优先，缺省落 `config.code`（内联）；
  取回正文走**同一个** `run_script`，不另开沙箱。失效引用（未注册/不存在/跨项目）判**该步**
  error，不把 ApiError 抛穿整条 run。
- 环境前后置脚本：`config.scripts.{phase}.script_id` 引用一条公共脚本；`env_resolve`（场景
  runner 与单接口调试的唯一取环境口）把它解析成正文回填 code，`run_phase` 认 code 不变。
  失效引用抛 404 → 调用方记「环境不可用」，**不**静默成「没那段钩子」。

零新表零迁移：script_id 挂在既有自由 JSON（step_graph / Environment.config）上。

靶与手法沿用 test_engine_runner / test_env_config_ext：ASGITransport 内存靶 + fakeredis；
公共脚本/环境/ run 行直接落 ORM 行（conftest 的 conn 已 TRUNCATE 全表），不经 HTTP。
"""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
from fakeredis import FakeAsyncRedis
from fastapi import FastAPI
from httpx import ASGITransport
from sqlalchemy import select

from app.core.errors import ApiError
from app.core.eventbus import EventBus
from app.core.registry import REGISTRY
from app.core.service import ctx_from_actor
from app.modules.env.models import Environment
from app.modules.execution.models import RunRecord, RunStepResult
from app.modules.project_settings.models import PublicScript
from app.modules.project_settings.schemas import ScriptResolveIn
from app.modules.scenario import graph as graph_mod
from app.modules.scenario.engine.runner import run_graph

# —— 内存靶：/ping 回 200（判据③ 渲染腿用），其余路由不需要 —————————————————


def _mk_target() -> FastAPI:
    t = FastAPI()

    @t.get("/ping")
    async def ping():  # noqa: ANN201
        return {"pong": True}

    return t


TARGET = _mk_target()
TR = ASGITransport(app=TARGET)
BASE = "http://tp-target"


@pytest.fixture(autouse=True)
def _boot_registry():
    """public_script_resolve / env_resolve 都从 REGISTRY 取：先装配（与 worker._boot 同手法）。"""
    from app.main import create_app

    create_app()


@pytest.fixture()
def bus():
    return EventBus(FakeAsyncRedis(decode_responses=True))


def node(key, kind, *, config=None, ref=None, children=None, name=None):
    return {"key": key, "kind": kind, "name": name or key, "ref": ref,
            "config": config or {}, "children": children or []}


def _graph(*nodes):
    return {"version": 1, "nodes": list(nodes)}


def _actor_admin():
    """合成系统管理员发起人：env_resolve / public_script_resolve 短路项目成员校验。"""
    return {"user_id": "d351-sys", "user_name": "d351-sys", "is_system_admin": True,
            "perms": {"*"}, "entry": "web"}


async def _mk_script(session, pid, sid, content, *, name="d351 脚本") -> None:
    session.add(PublicScript(project_id=pid, id=sid, name=name, language="python",
                             content=content, enabled=True))
    await session.commit()


async def _mk_run(session, pid, rid):
    session.add(RunRecord(id=rid, project_id=pid, subject_type="scenario",
                          subject_id="sc-1", subject_name="d351 测试", trigger="manual",
                          status="running"))
    await session.commit()


async def _row(session, rid, key="s1"):
    return (await session.execute(
        select(RunStepResult).where(RunStepResult.run_id == rid,
                                     RunStepResult.step_key == key,
                                     RunStepResult.row_no == 0))).scalar_one_or_none()


def _ctx(session):
    """直接构造带 db 的 ServiceCtx（系统管理员），钉解析器行为 404 用。"""
    return ctx_from_actor(_actor_admin(), session)


# —— 判据①：保存期 graph 校验——script 步骤「code 或 script_id」二选一 ——————————


def test_graph_script_step_needs_code_or_ref() -> None:
    # 只有引用位：可保存（正文来自被引用的公共脚本）
    assert graph_mod.validate({"version": 1, "nodes": [
        node("s1", "script", config={"script_id": "abc"})]}) == []

    # 只有内联正文：可保存
    assert graph_mod.validate({"version": 1, "nodes": [
        node("s1", "script", config={"code": "ctx.vars['x']='1'"})]}) == []

    # 两者都缺：拒绝保存，且报错指到「script_id」
    issues = graph_mod.validate({"version": 1, "nodes": [node("s1", "script", config={})]})
    assert issues, "缺正文的 script 步骤必须被保存期校验拦下"
    assert any("script_id" in m["message"] for m in issues), issues


# —— 判据②：script 步骤按 script_id 取正文并执行（同一个 run_script）——————————


async def test_script_step_runs_public_script_body(session, conn, bus) -> None:
    await _mk_run(session, "p1", "r1")
    sid = "d351-script-1"
    await _mk_script(session, "p1", sid, "ctx.vars['tok']='tk-1'")
    g = _graph(node("s1", "script", config={"script_id": sid}))
    stats = await run_graph(session, project_id="p1", run_id="r1", graph=g, bus=bus,
                            actor=_actor_admin(), transport=TR)
    assert stats["status"] == "passed", stats
    assert stats["pass"] == 1 and stats["error"] == 0, stats
    r1 = await _row(session, "r1", "s1")
    assert r1 is not None and r1.status == "pass", (r1.status if r1 else None, stats)
    # 报告回看「跑的到底是哪条」：引用解析回写的正文落进 detail.script
    assert (r1.detail or {}).get("script") == "ctx.vars['tok']='tk-1'", r1.detail


async def test_script_step_unknown_ref_errors_not_crash(session, conn, bus) -> None:
    await _mk_run(session, "p1", "r2")
    g = _graph(node("s1", "script", config={"script_id": "no-such-script"}))
    stats = await run_graph(session, project_id="p1", run_id="r2", graph=g, bus=bus,
                            actor=_actor_admin(), transport=TR)
    assert stats["status"] == "error", stats
    assert stats["error"] == 1 and stats["pass"] == 0, stats
    r1 = await _row(session, "r2", "s1")
    assert r1 is not None and r1.status == "error", (r1.status if r1 else None, stats)
    # 失效引用是**该步**的 error（detail.error），不是把 run 崩掉；文案指到「公共脚本」
    assert "公共脚本" in (r1.detail or {}).get("error", ""), r1.detail


async def test_script_step_ref_precedes_inline_code(session, conn, bus) -> None:
    """同一步既有 script_id 又有内联 code：以引用为准（正文=公共脚本那条，不是内联）。"""
    await _mk_run(session, "p1", "r3")
    sid = "d351-script-3"
    await _mk_script(session, "p1", sid, "ctx.vars['src']='ref'")
    g = _graph(node("s1", "script",
                    config={"script_id": sid, "code": "ctx.vars['src']='inline'"}))
    await run_graph(session, project_id="p1", run_id="r3", graph=g, bus=bus,
                    actor=_actor_admin(), transport=TR)
    r1 = await _row(session, "r3", "s1")
    assert r1 is not None and r1.status == "pass", (r1.status if r1 else None)
    # 跑掉的正文是公共脚本那条（含 'ref' 而非 'inline'）
    assert "'ref'" in (r1.detail or {}).get("script", ""), r1.detail
    assert "'inline'" not in (r1.detail or {}).get("script", ""), r1.detail


# —— 判据③：环境前后置脚本引用一条公共脚本（env_resolve 解析回填）———————————


async def test_env_setup_script_ref_feeds_rendering(session, conn, bus) -> None:
    await _mk_run(session, "p1", "r4")
    sid = "d351-env-1"
    await _mk_script(session, "p1", sid, "ctx.vars['t']='http://tp-target'")
    # 环境 config 只存引用位（不存正文）：正文由公共脚本行提供
    session.add(Environment(project_id="p1", id="d351-env-1-id", name="d351 环境", config={
        "scripts": {"setup": {"enabled": True, "script_id": sid},
                    "teardown": {"enabled": False, "code": ""}}}))
    await session.commit()
    eid = "d351-env-1-id"
    g = _graph(node("s1", "http_direct",
                    config={"url": "${t}/ping", "method": "GET",
                           "assertions": [{"type": "status_code", "expected": 200}]}))
    stats = await run_graph(session, project_id="p1", run_id="r4", graph=g,
                            env_id=eid, bus=bus, actor=_actor_admin(), transport=TR)
    assert stats["status"] == "passed", stats
    assert stats["pass"] == 1 and stats["error"] == 0, stats
    r1 = await _row(session, "r4", "s1")
    assert r1 is not None and r1.status == "pass", (r1.status if r1 else None, stats)
    # 前置脚本（引用正文）写的变量参与本次渲染：detail.request 记的是**渲染后**的 url
    rendered = (r1.detail or {}).get("request") or {}
    assert "http://tp-target/ping" in json.dumps(rendered, ensure_ascii=False), r1.detail


async def test_env_setup_broken_ref_marks_env_unavailable(session, conn, bus) -> None:
    """失效引用＝环境不可用：run 判 error，不静默跑成「没那段前置脚本」。"""
    await _mk_run(session, "p1", "r5")
    session.add(Environment(project_id="p1", id="d351-env-2-id", name="d351 坏环境", config={
        "scripts": {"setup": {"enabled": True, "script_id": "no-such-script"},
                    "teardown": {"enabled": False, "code": ""}}}))
    await session.commit()
    eid = "d351-env-2-id"
    g = _graph(node("s1", "set_var", config={"vars": {"a": "1"}}))
    stats = await run_graph(session, project_id="p1", run_id="r5", graph=g,
                            env_id=eid, bus=bus, actor=_actor_admin(), transport=TR)
    assert stats["status"] == "error", stats
    # 环境不可用发生在取环境那一步，run 层 message 如实说「环境不可用」
    assert "环境不可用" in (stats.get("message") or ""), stats
    # 那一步没跑成 pass（未执行的步骤不产行，或产了也非 pass）
    r1 = await _row(session, "r5", "s1")
    assert r1 is None or r1.status != "pass", (r1.status if r1 else None, stats)


# —— 判据④：解析器本身——本项目取回、跨项目 404，不泄露存在性 ——————————————


async def test_resolver_returns_content_and_404s_cross_project(session, conn) -> None:
    spec = REGISTRY.get("public_script_resolve")
    assert spec is not None
    assert spec.http is None  # 仅注册表分发，不开 HTTP 面
    assert spec.model is ScriptResolveIn

    await _mk_script(session, "p1", "sc-a", "ctx.vars['x']='1'", name="取数")
    out = await spec.handler(ScriptResolveIn(project_id="p1", script_id="sc-a"),
                             _ctx(session))
    assert out.content == "ctx.vars['x']='1'"
    assert out.language == "python" and out.enabled is True

    # 跨项目取另一条 id：404（不泄露「别的库里有」）
    with pytest.raises(ApiError) as exc:
        await spec.handler(ScriptResolveIn(project_id="p2", script_id="sc-a"), _ctx(session))
    assert exc.value.http_status == 404

    # 同项目内查不存在的 id：同样 404（与跨项目同码，不泄露存在性）
    with pytest.raises(ApiError) as exc2:
        await spec.handler(ScriptResolveIn(project_id="p1", script_id="nope"), _ctx(session))
    assert exc2.value.http_status == 404


# —— 契约 1 自证：引擎不 import project_settings，引用位只经 REGISTRY 取数 ——————


def test_handler_resolves_ref_via_registry_only() -> None:
    src = Path("app/modules/scenario/engine/handlers.py").read_text(encoding="utf-8")
    # 只钉「import 语句」，不钉整词（docstring/注释里提 project_settings 是正常的）
    imports = re.findall(r"^\s*(?:from|import)\s+.*project_settings.*$", src, re.MULTILINE)
    assert imports == [], "引擎不得 import project_settings（契约 1），公共脚本取数只走 REGISTRY"
    assert 'REGISTRY.get("public_script_resolve")' in src, "公共脚本取数必须经注册表出口"
