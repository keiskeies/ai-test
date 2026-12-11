"""D496 判据刀：请求级「前置操作 / 后置操作」必须**真执行**，失败口径与场景/环境脚本同尺。

MS 接口编辑页 TEST 签的参数子签有九个，其中 `pane-preOperate`（前置脚本/前置SQL/等待控制器）
与 `pane-postOperate`（后置脚本/后置SQL/提取参数）我方**整块缺席**——请求对象上没有这一位，
编辑器里没有这两个子签，执行核更无从消费。此前脚本钩子只有两处：环境级
`config.scripts.{setup,teardown}`（`shared/env_scripts`）与场景的 script 步骤。于是
「这条接口要在请求前算个签名」只能整环境地配，同环境里别的接口被连带影响。

这一刀收的是**脚本**这一档，钉的三条语义与 `shared/env_scripts.py` 逐字一致——
同一个沙箱、同一把护栏，不许出现第二套尺：

1. **前置脚本改的变量参与本次请求渲染**：它在 `render_deep` 之前跑，脚本里
   `ctx.vars['x']=...` 之后，URL/参数/头里的 `${x}` 读到的就是新值。先渲染再跑脚本
   就是「脚本写了 token 但请求还是旧 token」这种最难查的假失败。
2. **前置脚本失败 ⇒ 请求根本不发**：拿半个模板去打目标系统，比直接报错更糟。
3. **后置脚本读的是本次响应的只读快照**（`ctx.last_response`，形状同 assert/extract），
   它写的变量要能回传给调用方；**后置失败判这次执行不成立**——响应拿到了但脚本坏了，
   不能报「跑完了」。

两条失败腿都走 `ok=False`：误报免罪只在「拿到响应且执行成功」时比对，脚本坏了是配置坏了，
不许被环境里一条响应正则免成「已知问题」（与 handlers 对环境后置失败判 error 同一处置）。
结论进 `error`，同时**追加一行断言**（`env_script` 行的既有先例），调试面板不必改就能看见。

为什么不收「前置SQL / 等待控制器 / 后置SQL」：`run_api` 是**纯引擎无 DB**，SQL 要连接解析
就得把 DB 塞进执行核，那是另一张卡（场景的 sql 步骤有自己的执行器）；等待控制器是场景
控制流的东西，单请求执行里没有等待的位置。**提取参数**也不在这一刀里——用例级 `extractors`
（D356）早就有且真消费，再开第二个提取位就是两份口径。宁可少收一档，不收没有消费方的控件。

形状复用环境脚本的同一份词表 `{setup, teardown}`，不另造 `pre_script: str` 这种第二形状
（同一语义只存一种形状，否则归一化要写两份）。但**只收内联 code**：`script_id` 引用位由
调用方经 REGISTRY 解析，而 `run_api` 不碰 DB——留着它 = 勾了引用却静默不跑，正是 D378
登记的「填了、被丢掉」。写入口直接点名拒绝，比静默强。
"""
from __future__ import annotations

import json

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from httpx import ASGITransport
from pydantic import ValidationError

from app.modules.api_test.schemas import RequestObject
from app.modules.execution.core import run_api

app = FastAPI()
SENT: list[str] = []


@app.get("/ping")
async def ping(request: Request):
    SENT.append(str(request.url))
    return JSONResponse({"ok": True, "q": dict(request.query_params)})


TR = ASGITransport(app=app)
URL = "http://t/ping"


def _one(phase: str, code: str, **kw) -> dict:
    """request.scripts 那一枝：`{setup: {...}}` / `{teardown: {...}}`。"""
    return {phase: {"enabled": True, "code": code, **kw}}


def _off(phase: str, code: str) -> dict:
    return {phase: {"enabled": False, "code": code}}


def _req(**kw) -> dict:
    base = {"method": "GET", "url": URL}
    base.update(kw)
    return base


def _rows(result) -> list[dict]:
    return [a for a in result.assertions if a.get("type") == "request_script"]


def setup_function() -> None:
    SENT.clear()


# ————————————————— 1. 前置：变量进渲染，失败不发请求 —————————————————

async def test_setup_script_var_renders_into_request() -> None:
    req = _req(params=[["t", "${tenants}"]],
               scripts=_one("setup", "ctx.vars['tenants'] = 'from-script'"))
    r = await run_api(req, variables={"tenants": "from-env"}, transport=TR)
    assert r.ok and r.passed(), r.error
    # 脚本写的值赢过调用方传进来的同名变量：脚本就是为「本次请求临算一个值」存在的
    assert json.loads(r.body_text)["q"] == {"t": "from-script"}


async def test_failed_setup_script_never_sends_the_request() -> None:
    req = _req(scripts=_one("setup", "raise RuntimeError('签名缺参数')"))
    r = await run_api(req, variables={}, transport=TR)
    assert SENT == [], "前置脚本失败了还发请求 = 拿半个模板打目标系统"
    assert r.ok is False and r.passed() is False
    assert "前置" in (r.error or "") and "签名缺参数" in (r.error or "")
    assert r.status is None and r.body_text is None
    row = _rows(r)
    assert len(row) == 1 and row[0]["path"] == "setup" and row[0]["passed"] is False


async def test_disabled_setup_script_is_a_noop() -> None:
    """开关是真闸：关掉的脚本不跑，也不会因为正文里有 `raise` 就拦下请求。"""
    req = _req(scripts=_off("setup", "raise RuntimeError('不该跑')"))
    r = await run_api(req, variables={}, transport=TR)
    assert r.ok and len(SENT) == 1
    assert _rows(r) == [] and r.script_vars is None, "没启用就该像没填一样，不许产一行'跳过'"


# ————————————————— 2. 后置：读响应快照、变量回传、失败判这次不成立 —————————————————

async def test_teardown_reads_response_snapshot_and_returns_vars() -> None:
    req = _req(scripts=_one(
        "teardown",
        "ctx.vars['code'] = str(ctx.last_response['status'])\n"
        "ctx.vars['n'] = str(len(ctx.last_response['body']))"))
    r = await run_api(req, variables={"keep": "1"}, transport=TR)
    assert r.ok and r.passed(), r.error
    # 回传的是**整张变量表**（与 run_phase 同口径）：调用方直接拿去喂下一步，不必自己合
    assert r.script_vars == {"keep": "1", "code": "200", "n": str(len(r.body_text))}
    row = _rows(r)
    assert [x["path"] for x in row] == ["teardown"] and row[0]["passed"] is True
    # 成功也留一行：调试面板要能回答「脚本到底跑没跑」，而不是靠没报错反推
    assert row[0]["scope"] == "request"


async def test_teardown_failure_marks_this_run_not_ok_but_keeps_evidence() -> None:
    req = _req(scripts=_one("teardown", "raise RuntimeError('提取字段没了')"))
    r = await run_api(req, variables={}, transport=TR)
    assert r.ok is False and r.passed() is False
    # 证据与结论分家：响应照旧留着，报告能同时看到「请求 200」与「后置脚本坏了」
    assert r.status == 200 and r.body_text
    assert "后置" in (r.error or "") and "提取字段没了" in (r.error or "")
    row = _rows(r)
    assert len(row) == 1 and row[0]["passed"] is False
    assert "提取字段没了" in str(row[0]["actual"])


# ————————————————— 3. 词表与形状：没填过的一律不漂 —————————————————

def test_plain_request_has_no_scripts_value() -> None:
    """没填脚本的请求：缺省是 None，不凭空挂一个空对象（与 auth/timeouts 同一缺省）。"""
    assert RequestObject.model_validate({"method": "GET", "url": URL}).scripts is None


async def test_request_without_scripts_untouched() -> None:
    r = await run_api(_req(), variables={}, transport=TR)
    assert r.ok and r.passed() and r.script_vars is None and _rows(r) == []


def test_enabled_script_without_body_is_rejected() -> None:
    """勾了启用却没正文：存的时候就 422，不是跑的时候静默当没填（环境脚本同一条）。"""
    for body in (_one("setup", ""), _one("teardown", "   ")):
        try:
            RequestObject.model_validate({"method": "GET", "url": URL, "scripts": body})
        except ValidationError as e:
            assert "正文" in str(e), str(e)
        else:
            raise AssertionError("缺正文必须被拒：" + str(body))


def test_non_python_language_is_rejected() -> None:
    """沙箱就是 CPython，语言只有 python：UI 不给选项，写入口也不收（不静默跳过）。"""
    try:
        RequestObject.model_validate({"method": "GET", "url": URL,
                                      "scripts": _one("setup", "x = 1", language="javascript")})
    except ValidationError as e:
        assert "python" in str(e), str(e)
    else:
        raise AssertionError("javascript 必须被拒")


def test_script_id_reference_is_named_not_silently_skipped() -> None:
    """`script_id` 要调用方解析成正文，执行核不碰 DB ⇒ 留这个键 = 勾了却不跑，必须点名拒。"""
    try:
        RequestObject.model_validate({"method": "GET", "url": URL,
                                      "scripts": {"setup": {"enabled": True,
                                                            "script_id": "ps-1"}}})
    except ValidationError as e:
        assert "script_id" in str(e) or "公共脚本" in str(e), str(e)
    else:
        raise AssertionError("请求级 script_id 必须被拒（否则静默不跑）")


def test_script_body_is_not_placeholder_checked() -> None:
    """脚本正文是 Python，不是 `${var}` 模板：执行核不渲染它，写侧门就不该拦它。

    照 D400 `response` 的口径整枝摘掉——门与渲染器的范围必须同步收窄，否则门会拦下
    渲染器压根不碰的东西，那是假失败（`${a-b}` 在 URL 里是坏占位符，在 Python 串里是普通文本）。
    """
    m = RequestObject.model_validate({"method": "GET", "url": URL,
                                      "scripts": _one("setup", "t = '${a-b}'\ns = \"abc\"[1:4]")})
    assert m.scripts is not None
