# W1（MeterSphere 全功能复刻）新增 6 个场景步骤类型：事务控制器 / 自定义请求 /
# JDBC 前后置 / JSR223 前后置。本文件只钉这 6 个新 kind 的语义，不去碰任何存量用例：
#   ① 保存期校验（graph.validate）：必填 config、容器 children 合法、叶子 children 非法；
#   ② 注册表齐全（HANDLERS 有这 6 个、名字对得上）；
#   ③ 执行语义（走真 handler + 真 run_children）：事务聚合、自定义请求发请求 + 串子步骤、
#      JDBC 回写变量、JSR223 跑脚本回写变量。
# 内存靶手法与 test_engine_handlers.py 同款：给 run_api 传 ASGITransport，不占端口。
from __future__ import annotations

from fakeredis import FakeAsyncRedis
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from httpx import ASGITransport

from app.core.eventbus import EventBus
from app.modules.scenario.engine.context import ExecutionContext
from app.modules.scenario.engine.handlers import HANDLERS, dispatch, make_runner
from app.modules.scenario.graph import KINDS, validate

# —— 内存靶：一个够小的「被测系统」————————————————————————
target = FastAPI()


@target.get("/order")
async def order():
    return JSONResponse({"state": "open"})


TR = ASGITransport(app=target)
BASE = "http://tp-target"


# —— 脚手架 —————————————————————————————————————————
def make_ctx(vars_=None):
    raw = FakeAsyncRedis(decode_responses=True)
    return ExecutionContext(None, EventBus(raw), "run-w1", "p-w1",
                            {"base": BASE, **(vars_ or {})}, {}, 10_000, transport=TR)


def node(key, kind, *, config=None, ref=None, children=None, name=None, disable=False):
    return {"key": key, "kind": kind, "name": name or key, "ref": ref, "disable": disable,
            "config": config or {}, "children": children or []}


async def run_one(n, ctx, **kw):
    """走注册表分发（注册表本身就是被测契约），容器默认用真 runner 递归。"""
    kw.setdefault("run_children", make_runner(ctx))
    return await dispatch(n, ctx, **kw)


def wrap(*nodes):
    return {"version": 1, "nodes": list(nodes)}


def codes(issues):
    return sorted(i["code"] for i in issues)


# —— ① 保存期校验 —————————————————————————————————————————
def test_new_kinds_are_in_KINDS() -> None:
    assert KINDS >= {"transaction", "customize", "jdbc_pre", "jdbc_post",
                     "jsr223_pre", "jsr223_post"}


def test_transaction_and_customize_accept_children() -> None:
    # 容器语义：transaction/customize 的子步骤走 children，不该报 children_not_allowed。
    tx = wrap({"key": "tx", "kind": "transaction",
               "children": [{"key": "tx.1", "kind": "sleep", "config": {"ms": 1}}]})
    assert validate(tx) == [], tx
    cz = wrap({"key": "cz", "kind": "customize", "config": {"request": {"url": "${base}/order"}},
               "children": [{"key": "cz.1", "kind": "sleep", "config": {"ms": 1}}]})
    assert validate(cz) == [], cz


def test_jdbc_and_jsr223_are_leaves() -> None:
    # 叶子语义：jdbc/jsr223 带 children 必须被拦（与 sql_request 同尺）。
    for kind, cfg in (("jdbc_pre", {"data_source": "d", "sql": "select 1"}),
                      ("jdbc_post", {"data_source": "d", "sql": "select 1"}),
                      ("jsr223_pre", {"code": "1"}), ("jsr223_post", {"code": "1"})):
        n = {"key": "x", "kind": kind, "config": cfg,
             "children": [{"key": "y", "kind": "sleep", "config": {"ms": 1}}]}
        assert "children_not_allowed" in codes(validate(wrap(n))), kind


def test_jdbc_requires_data_source_and_sql() -> None:
    for kind in ("jdbc_pre", "jdbc_post"):
        issues = validate(wrap({"key": "j", "kind": kind, "config": {}}))
        assert codes(issues).count("missing_config") == 2, issues


def test_jsr223_requires_code_or_script_id() -> None:
    for kind in ("jsr223_pre", "jsr223_post"):
        issues = validate(wrap({"key": "s", "kind": kind, "config": {}}))
        assert codes(issues) == ["missing_config"], issues


def test_customize_requires_request_url() -> None:
    issues = validate(wrap({"key": "c", "kind": "customize", "config": {}}))
    assert codes(issues) == ["missing_config"], issues
    ok = wrap({"key": "c", "kind": "customize", "config": {"request": {"url": "${base}/x"}}})
    assert validate(ok) == [], ok


def test_customize_missing_config_text_matches_frontend() -> None:
    # d378 生产漂移：customize 的「缺什么」文案此前 PY 只有一句「url 缺失」，
    # 于是 config.request 根本不是对象时，用户被告知去填 url——照着找半天找不到地方。
    # 目标侧是 web/src/scene/graphOps.ts:652-660（graphOps.test.ts:524-538 钉着它），
    # 这里逐字对账，防止两侧再漂开。
    # 断言的是 validate 的**成品** message（含 graph.py:569 加的「<kind> 缺少必填配置 」
    # 前缀）——TS 侧 graphOps.ts:723 用同一套信封，所以这句在两边逐字相同。
    def msgs(cfg: dict) -> list[str]:
        found = validate(wrap({"key": "c", "kind": "customize", "config": cfg}))
        return [i["message"] for i in found]

    NOT_OBJ = "customize 缺少必填配置 config.request（请求描述对象）"
    NO_URL = "customize 缺少必填配置 config.request.url"
    # request 整块缺失 / 是字符串 / 是列表 → 都是「请求描述对象」这一句
    assert msgs({}) == [NOT_OBJ], msgs({})
    assert msgs({"request": "http://x"}) == [NOT_OBJ]
    assert msgs({"request": [1, 2]}) == [NOT_OBJ]
    # request 是对象但没 url（空串/空白也算没）→ 换另一句，这才是「缺 url」
    assert msgs({"request": {"method": "GET"}}) == [NO_URL]
    assert msgs({"request": {"url": "   "}}) == [NO_URL]


# —— ② 注册表齐全 —————————————————————————————————————————
def test_new_handlers_registered() -> None:
    assert HANDLERS["transaction"].__name__ == "h_transaction"
    assert HANDLERS["customize"].__name__ == "h_customize"
    assert HANDLERS["jdbc_pre"].__name__ == "h_jdbc_pre"
    assert HANDLERS["jdbc_post"].__name__ == "h_jdbc_post"
    assert HANDLERS["jsr223_pre"].__name__ == "h_jsr223_pre"
    assert HANDLERS["jsr223_post"].__name__ == "h_jsr223_post"


# —— ③ 执行语义 —————————————————————————————————————————
async def test_transaction_runs_children_and_aggregates() -> None:
    ctx = make_ctx()
    tx = node("tx", "transaction", children=[
        node("tx.1", "http_direct", config={"url": "${base}/order", "method": "GET"}),
        node("tx.2", "sleep", config={"ms": 1}),
    ])
    out = await run_one(tx, ctx)
    assert out.status == "pass", out.message
    assert len(out.children) == 2
    agg = out.detail["aggregate"]
    assert agg["total"] == 2
    assert agg["passed"] == 2
    assert agg["success_rate"] == 1.0
    assert agg["elapsed_ms"] >= 0
    assert out.elapsed_ms is not None and out.elapsed_ms >= 0


async def test_transaction_success_rate_none_when_no_children() -> None:
    # 分母 0 → success_rate=None（报告页画「—」，绝不写 0%）。这是「不编造」的核心口径。
    ctx = make_ctx()
    out = await run_one(node("tx", "transaction"), ctx)
    assert out.status == "pass", out.message
    assert out.detail["aggregate"]["total"] == 0
    assert out.detail["aggregate"]["success_rate"] is None


async def test_transaction_fails_when_child_fails() -> None:
    ctx = make_ctx()
    tx = node("tx", "transaction", children=[
        node("tx.1", "http_direct",
             config={"url": "${base}/order", "method": "GET",
                     "assertions": [{"type": "status_code", "expected": 500}]}),
    ])
    out = await run_one(tx, ctx)
    # 子步骤断言不过 → 容器 fail；成功率 0/1。
    assert out.status == "fail", out.message
    assert out.detail["aggregate"]["success_rate"] == 0.0


async def test_customize_sends_request_and_runs_children() -> None:
    ctx = make_ctx()
    cz = node("cz", "customize", config={"request": {"url": "${base}/order", "method": "GET"}},
              children=[node("cz.1", "sleep", config={"ms": 1})])
    out = await run_one(cz, ctx)
    assert out.status == "pass", out.message
    # 请求 + 子步骤都进了 children（请求结论在前）。
    assert len(out.children) == 2
    assert out.detail["children_summary"] == 1


async def test_customize_without_url_is_error() -> None:
    ctx = make_ctx()
    out = await run_one(node("cz", "customize", config={}), ctx)
    assert out.status == "error", out.message
    assert "url" in out.message


async def test_jsr223_runs_script_and_writes_vars() -> None:
    ctx = make_ctx()
    n = node("s", "jsr223_pre", config={"code": "ctx.vars['greeting'] = '你好'"})
    out = await run_one(n, ctx)
    assert out.status == "pass", out.message
    # run_script 交出的是整张 ctx 快照（含入参 base），所以这里断言「新增了 greeting」
    # 而不是「只有 greeting」——脚本写的变量一定在，且值对。
    assert out.vars is not None and out.vars.get("greeting") == "你好"
    assert ctx.vars.get("greeting") == "你好", "脚本写出的变量必须回灌 ctx.vars"


async def test_jsr223_missing_body_is_error() -> None:
    ctx = make_ctx()
    out = await run_one(node("s", "jsr223_post", config={}), ctx)
    assert out.status == "error", out.message


async def test_jsr223_assert_failure_is_fail() -> None:
    ctx = make_ctx()
    n = node("s", "jsr223_pre", config={"code": "assert 1 == 2, 'x 不等于 y'"})
    out = await run_one(n, ctx)
    assert out.status == "fail", out.message


async def test_jdbc_missing_data_source_is_error() -> None:
    ctx = make_ctx()
    out = await run_one(node("j", "jdbc_pre", config={"sql": "select 1"}), ctx)
    assert out.status == "error", out.message
    assert "数据源" in out.message


async def test_jdbc_unknown_data_source_is_error() -> None:
    # 环境里没配这个数据源 → error，不静默当成功。
    ctx = make_ctx()
    n = node("j", "jdbc_post", config={"data_source": "nope", "sql": "select 1"})
    out = await run_one(n, ctx)
    assert out.status == "error", out.message
    assert "nope" in out.message