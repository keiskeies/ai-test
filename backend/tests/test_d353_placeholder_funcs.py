"""D353 占位符函数库 `${__*}`（§174.10 四态词法；比 MS 更严，口径见 functions.py 模块 docstring）。

审计硬约束（§174.11 ①／§收盘廿六）：**验收必须落在 api / adb / ui / 场景四条渲染腿**，
「只给 functions.py 写单测」是「单测全绿而某条腿没接线」的假绿。本文件的腿分两类：

- **运行期腿（真接线）**：api（`run_api` 发出那一次）、adb（`_cfg_of`）、ui（`_render_maybe`）、
  场景（`dispatch` 的 http 步）各喂一个已注册函数调用，断言「发出去 / 存下来的那份」里
  函数已被求值——这是「某条腿没接」唯一能红的地方。
- **纯函数腿**：`UnknownFunc`/`FuncArgs`（未注册名 / 参数错）与 `$${` 转义的字面量归宿。

四态（§174.10 三归一，③ 未裁部分留给 D367 收尾，本条不动）：
  ① 注册 `${__名(参)}` → 求值　② 未注册 `${__…}` → `UnknownFunc`→422　④ `$${` → 字面 `${`。
**保留的既有语义（快败，一字不动）**：`${合法标识符}` 未定义仍 `MissingVar`→422；
裸 `${__UUID}`（无括号）＝变量而非函数，未定义仍 `MissingVar`。
"""
from __future__ import annotations

import httpx

from app.modules.execution import adb_core, core, ui_core
from app.modules.scenario.engine.context import ExecutionContext
from app.modules.scenario.engine.handlers import dispatch
from app.shared.env_domains import apply_domain
from app.shared.vars import FuncArgs, MissingVar, UnknownFunc, check_placeholders, render

# ── 纯函数腿：函数求值 / 未注册 / 参数错 / 转义，四条腿共用的渲染器收口点 ─────────

def test_eval_registered_functions():
    out = render("${__UUID()}${__UUID()}", {})
    assert len(out) == 64 and all(c in "0123456789abcdef" for c in out), out
    # 两次求值应当是两个不同的 uuid（证「被求值了」，不是原样回声字面）
    assert out[:32] != out[32:], out
    assert render("${__Random(7,7)}", {}) == "7"
    assert render("${__time()}", {}).isdigit()  # epoch 毫秒，纯数字


def test_unknown_function_raises_missingvar_subclass():
    try:
        render("${__notRegistered()}", {})
    except UnknownFunc as e:
        assert isinstance(e, MissingVar) and e.name == "__notRegistered"
        assert "未在函数库注册" in str(e)
    else:
        raise AssertionError("未注册函数没抛 UnknownFunc（静默透传＝假绿）")


def test_bad_function_args_raises_missingvar_subclass():
    for bad in ("${__Random(5,2)}", "${__Random(a,b)}", "${__UUID(1)}"):
        try:
            render(bad, {})
        except FuncArgs as e:
            assert isinstance(e, MissingVar), type(e)
        else:
            raise AssertionError(f"参数违规 {bad} 没抛 FuncArgs")


def test_dollar_dollar_escape_is_literal_not_evaluated():
    # 迁移项：`$${x}` 现在是字面 `${x}`（旧语义是「美元符＋变量值」，见台账 §174.10 迁移须知）
    assert render("$${x}", {"x": "VAL"}) == "${x}"
    assert render("$${__UUID()}", {}) == "${__UUID()}"
    assert render("$${token}", {"token": "x"}) == "${token}"


def test_fast_fail_semantics_preserved():
    # 快败语义是既有不变式，D353 不许翻它：
    for s in ("${nope}", "${__UUID}"):  # 第二个＝裸 dunderscore 名（无括号）＝变量，不是函数
        try:
            render(s, {})
        except MissingVar as e:
            assert isinstance(e, MissingVar)  # 必须是 MissingVar 本身（不是 UnknownFunc/FuncArgs）
        else:
            raise AssertionError(f"{s} 该抛 MissingVar（快败），却没抛")


# ── 运行期腿：函数求值真的落在「发出去 / 存下来」的那一份上（某条腿没接就会红） ─────────

def _echo_transport(payload: bytes = b'{"ok":1}'):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=payload,
                              headers={"content-type": "application/json"})
    return httpx.MockTransport(handler)


async def test_api_leg_sends_evaluated_function():
    res = await core.run_api({"method": "GET", "url": "http://t/x?k=${__UUID()}",
                              "params": [], "headers": [], "assertions": []},
                             transport=_echo_transport())
    assert res.ok, res.error
    assert len(res.sent_request["url"].rsplit("k=", 1)[1]) == 32, res.sent_request["url"]
    # 靶机真的收到的是渲染后的 uuid，不是字面 `${__UUID()}`（§174.10 那条注入面）
    assert "${__UUID()" not in res.sent_request["url"]


async def test_api_leg_unknown_function_422s_up():
    # 执行核不吞 UnknownFunc：它沿 MissingVar 同路向上抛，由入口转 422。
    try:
        await core.run_api({"method": "GET", "url": "http://t/x?f=${__nope(1)}",
                            "params": [], "headers": [], "assertions": []},
                           transport=_echo_transport())
    except UnknownFunc as e:
        assert isinstance(e, MissingVar)
    else:
        raise AssertionError("api 腿没把 UnknownFunc 向上抛")


def test_adb_leg_evaluates_function_in_config():
    step = {"config": {"pkg": "com.x", "id": "${__UUID()}", "n": "${__Random(3,3)}"}}
    cfg, err = adb_core._cfg_of(step, {})
    assert err is None, err
    assert len(cfg["id"]) == 32 and cfg["n"] == "3", cfg
    # 未注册函数走 adb 的 error 腿（cfg 原样留 + 人话错误），不抛穿
    step2 = {"config": {"id": "${__ghost()}", "x": "v"}}
    cfg2, err2 = adb_core._cfg_of(step2, {})
    assert err2 is not None and "ghost" in err2 and cfg2["id"] == "${__ghost()}", (err2, cfg2)


def test_ui_leg_evaluates_function_in_text():
    out, err = ui_core._render_maybe("run ${__UUID()}", {})
    assert err is None and len(out.split(" ", 1)[1]) == 32, (out, err)
    out2, err2 = ui_core._render_maybe("$${__UUID()}", {})
    assert out2 == "${__UUID()}" and err2 is None, (out2, err2)  # 转义腿落在 ui 也是字面


async def test_scenario_leg_sends_evaluated_function():
    captured: list = []
    def cap(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return httpx.Response(200, content=b'{"ok":1}',
                              headers={"content-type": "application/json"})
    ctx = ExecutionContext(db=None, bus=None, run_id="run-d353", project_id="p1",
                          base_vars={}, transport=httpx.MockTransport(cap))
    node = {"id": "s1", "kind": "http_direct",
            "config": {"url": "http://svc/t?u=${__UUID()}", "method": "GET",
                       "headers": [], "body": {"type": "none"}}}

    async def run_children(*a, **k):
        raise AssertionError("不该触发子树")

    out = await dispatch(node, ctx, run_children=run_children)
    assert out.status == "pass", out.message
    assert len(captured) == 1
    assert "u=" in str(captured[0].url) and "${__UUID()" not in str(captured[0].url)
    assert len(captured[0].url.params["u"]) == 32, str(captured[0].url)


# ── 写侧门腿：函数调用形状存得进（§174.10 ①②④ 的写入面）────────────────────────────

def test_write_gate_accepts_function_shape_rejects_malformed():
    for ok in ("http://t/x?id=${__UUID()}", "h=${__Random(1,9)};b=${__time(%Y)}"):
        assert check_placeholders(ok, where="request.url") == ok
    # 畸形（括号不配平 / 参数带嵌套花括号）仍拦下
    for bad in ("${__UUID(}", "${__t({a})}"):
        try:
            check_placeholders(bad, where="request.url")
        except ValueError:
            pass
        else:
            raise AssertionError(f"{bad!r} 该拦下却没拦（写侧门松了）")


# ── env_domains 同批硬约束（§176）：转义 URL 不当相对路径拼域名 ─────────────────────

def test_escaped_url_is_not_treated_as_relative():
    # `$$` 是 D353 转义符（渲染层落字面 `${`）：它开头的 URL 是「用户要的字面量」，
    # 不能被判成相对路径去拼域名（§176 的硬约束——转义没进这条腿就会把字面量拖进缺域名桶）。
    doms = [["", "http://env-host"]]
    assert apply_domain("$${base}/x", doms, []) == "$${base}/x"
    # 对照：普通模板 `${` 仍走原样返回（既有语义不动）
    assert apply_domain("${base}/x", doms, []) == "${base}/x"
