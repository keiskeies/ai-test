"""D368 判据刀 A：实发请求只有一个来源（测绘与裁定见台账 §185、§210.8）。

`request_snapshot` 的等级由**出生点**决定：`half`（模板）/ `blueprint`（结构）/ `metadata`
（只有元数据）。A 腿要抬的是最常用的一条腿——场景步骤 detail 里的 `request` 从「模板」抬成
「实发」。做法不是把渲染做两遍取其一，而是让**发出去的那一处**把它自己渲染的结果交出来
（`RunResult.sent_request`），报告侧读它，不再自己渲第二遍。

钉的四条契约：

1. **`sent_request` 在两个构造点都写**。成功点之外，网络失败点也必须带：报告页要能回答
   「靶场没起时我们到底把什么发出去了」，缺了它这一格退回 `half`，而同一函数的两条出口
   各交一半是最难查的形状。
2. **detail 里的 request == 线上真正跑过的那只**。判据用记录式 transport：把 transport 收到
   的 `httpx.Request` 存下来，再与 detail 里那份比 URL / method / 头 / body。
   【刻意不用「`${w}` 二次展开」判据】`app/shared/vars.py:106-113` 的 `render` 是单次
   `_PAT.sub`，替换值不再回扫 ⇒ 同一输入渲两遍必然逐字相同，那个判据今天**不存在**
   （§210.8.6 记的这条推翻）。所以 A 腿对**渲染结果**是等价变换，变的只有**来源**；
   取证因此必须落在「与线上那只相等」，不能落在「与某个可分辨的输出形状相等」。
3. **缺变量仍然不发请求**（今日可观察行为逐字不变）。合掉两次渲染之后，原来那条
   「理论上到不了」的 `except MissingVar` 死了，但它携带的 `vars=script_vars` 是活的：
   前置脚本刚写的变量必须照常回传。这一格专为它存在——删 catch 时顺手删掉 `vars=`
   是一次静默行为变更，只有「前置脚本 + 未定义变量」同时出现才看得见。
4. **静态腿：`_send` 里不许再出现第二次渲染**。`render_deep` 一旦回来就是第二来源，
   等价性会在 D352/D353 之后变成假话（那时 `render` 带副作用，探测式渲一遍会白耗一个
   `${__COUNTER}`）——所以用门钉死，而不是留一句注释。

【基线 / 落地后的既定读数】A 腿落地前先量基线（`.tmp/d368_pre/baseline.log`）：
红 4 = `test_sent_request_written_on_success` + `test_sent_request_written_when_network_fails`
（运行期）+ `test_both_runresult_sites_pass_sent_request` + `test_send_has_no_second_render`
（静态）；绿 3 = `test_detail_request_equals_wire_request`（原因见契约 2，它对 A 腿零判别力）
+ `test_missing_var_does_not_send_and_keeps_script_vars` + `test_missingvar_still_reaches_core`。
打补丁后的判绿判据 = **恰好**这 7 条全绿。不写「全绿」这一个词：基线期本来就是 4 红 3 绿，
只写「全绿」会把「一条都没收集到」也读成通过。
（这段是量出来的，不是推的：落笔前我以为红的是「4 条运行期腿 + 静态腿全绿」，
实测正相反——静态腿才是红的，运行期的 wire 腿反倒绿。）

【落地后才浮出来的一格】`test_send_has_no_second_render` 的覆盖面门原本写在
「handlers.py 全文至少还有 1 处渲染」上，那是**不可满足**的：A 腿之后 handlers 全文 0 处渲染
正是设计目标（唯一幸存者 `execution/core.run_api:120`）。基线期它藏在 `assert not hits`
后面没被走到（baseline.log 的红落在前一句），所以「4 红」的读数一直对、门却是死的。
现改成跨 core.py + handlers.py 数渲染调用点 ==1，并配「抹掉执行核那次渲染 ⇒ 读数 0」的
阳性对照。落地后实测 7 passed（`.tmp/d368A_test_fix.log`，15:48:30）。

【不证明什么】不证明 B 腿（前端按等级渲染标签）与实发腿（`runner.py` 里 `new_run` 的
`request_snapshot` 写入）；等级词表仍是三档，加 `sent` 要同时动门、`SNAPSHOT_GRADES`
与前端表（S8 三端集合相等）。
"""
from __future__ import annotations

import ast
import copy
import pathlib

import httpx

from app.modules.execution import core
from app.modules.scenario.engine.context import ExecutionContext
from app.modules.scenario.engine.handlers import dispatch
from app.shared.vars import MissingVar

_URL = "http://svc/t"
# 占位符放 body 而不是 url：`_apply_domain` 会就地改 req["url"]，两处都放会让
# 「detail 那份是不是线上那只」混进域名改写这个无关变量。
# 形状按 shared/request_auth + execution/core._build_kwargs 的口径：headers 是 [[k,v]]
# 对表（dict 会被 `_apply_headers:238` 的 isinstance 过滤整条丢掉），body 是 {type, content}。
_TPL: dict = {
    "method": "POST",
    "url": _URL,
    "headers": [["X-V", "${v}"]],
    "body": {"type": "json", "content": {"v": "${v}"}},
}


def _transport(captured: list, payload: bytes = b'{"ok":1}'):
    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return httpx.Response(200, content=payload,
                              headers={"content-type": "application/json"})

    return httpx.MockTransport(handler)


def _ctx(transport, **kw) -> ExecutionContext:
    return ExecutionContext(db=None, bus=None, run_id="run-d368", project_id="p1",
                            base_vars={"v": "R"}, transport=transport, **kw)


def _node(body: dict | None = None) -> dict:
    return {"id": "s1", "kind": "http_direct",
            "config": {"url": _URL, "method": "POST", "headers": [["X-V", "${v}"]],
                       "body": {"type": "json",
                                "content": body if body is not None else {"v": "${v}"}}}}


async def _dispatch_http(ctx, body: dict | None = None):
    async def run_children(*a, **k):
        raise AssertionError("A 腿不该触发子树")

    node = _node(body)
    out = await dispatch(node, ctx, run_children=run_children)
    # 模板在这里现拷一份：`_apply_headers` / `_apply_domain` 都就地改 req，
    # 拿 dispatch 之前的那个对象比「是否等于模板」会拿到已被改写的那一份。
    return out, copy.deepcopy(node["config"])


# ── 契约 1：两个构造点都写 sent_request ────────────────────────────────────────
async def test_sent_request_written_on_success():
    captured: list = []
    res = await core.run_api(copy.deepcopy(_TPL), variables={"v": "R"},
                             transport=_transport(captured))
    assert res.ok is True, res.error
    assert res.sent_request is not None
    assert res.sent_request["body"]["content"] == {"v": "R"}
    assert res.sent_request["headers"] == [["X-V", "R"]]
    # 传进去的那份模板仍带 ${v} ⇒ sent_request 不等于入参（否则它就是原样回声）。
    assert _TPL["body"]["content"] == {"v": "${v}"}
    assert res.sent_request is not _TPL


async def test_sent_request_written_when_network_fails():
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("no route to svc")

    res = await core.run_api(copy.deepcopy(_TPL), variables={"v": "R"},
                             transport=httpx.MockTransport(handler))
    assert res.ok is False
    assert res.error and "ConnectError" in res.error
    # 这一格是 A 腿的全部价值所在：没收到响应也要知道发出去的是什么。
    # 只在成功点写的话这里读出来是 None，报告会谎称「这次没有请求记录」。
    assert res.sent_request is not None, "网络失败腿漏写 sent_request"
    assert res.sent_request["body"]["content"] == {"v": "R"}


def test_both_runresult_sites_pass_sent_request():
    """静态腿：`run_api` 里每个 `return RunResult(` 都带 `sent_request=req`。

    运行期探针只能证明「我踩到的那条腿写了」。这条门钉的是**数量**：构造点漏一处时，
    漏的那条腿平时根本不红（要等一次真实的网络故障才暴露）。
    """
    src = pathlib.Path(core.__file__).read_text(encoding="utf-8")
    tree = ast.parse(src)
    fn = next(n for n in tree.body
              if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name == "run_api")
    sites = [n for n in ast.walk(fn)
             if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)
             and n.func.id == "RunResult"]
    assert len(sites) >= 2, ("run_api 里的 RunResult 构造点少于 2 处：" + str(len(sites))
                             + " ⇒ 本门的分母要重定，别拿旧口径继续判绿")
    missing = [n.lineno for n in sites
               if not any(k.arg == "sent_request" for k in n.keywords)]
    assert not missing, ("run_api 里这些 RunResult 构造点没写 sent_request："
                         + ", ".join(str(x) for x in missing))


# ── 契约 2：detail 的 request == 线上那只 ──────────────────────────────────────
async def test_detail_request_equals_wire_request():
    captured: list = []
    ctx = _ctx(_transport(captured))
    out, cfg_tpl = await _dispatch_http(ctx)
    assert out.status == "pass", out.message
    assert len(captured) == 1
    wire = captured[0]
    # 正对照先钉住「transport 记的那只确实是渲染后的」：如果它本身没渲染，
    # 下面四条相等全绿而取证为零（§「阳性对照要过它在什么输入下会绿」）。
    assert b'"R"' in wire.content and b"${v}" not in wire.content
    got = out.detail["request"]
    assert got["url"] == str(wire.url)
    assert got["method"] == wire.method
    assert wire.headers.get("x-v") == "R"
    assert got["body"]["content"] == {"v": "R"}
    # 反向：detail 存的不是用户写的模板（否则快照等级仍是 half）。
    assert got["body"]["content"] != cfg_tpl["body"]["content"]


# ── 契约 3：缺变量不发请求，但前置脚本的变量照常回传 ──────────────────────────
async def test_missing_var_does_not_send_and_keeps_script_vars():
    captured: list = []
    ctx = _ctx(_transport(captured),
               env_scripts={"setup": {"enabled": True,
                                      "code": "ctx.vars['v'] = 'from-script'"}})
    # ${v} 由前置脚本提供；${nope} 谁都没给 ⇒ 到渲染那一遍才炸。
    out, _ = await _dispatch_http(ctx, body={"v": "${v}", "n": "${nope}"})
    assert out.status == "error", out.status
    assert "缺少变量" in str(out.message) and "nope" in str(out.message)
    assert captured == [], "缺变量还发了请求"
    # detail 里留的是模板：请求没发出去，任何「渲染后」的样子都是编的（等级 half）。
    assert out.detail["request"]["body"]["content"]["v"] == "${v}"
    # 这一格钉的是「删掉第二条 except 时不许顺手删 vars=」：前置脚本写的 v 必须回传，
    # dispatch 靠 out.vars 认领进 ctx.vars。少了它，后续步骤会读回旧值 R。
    assert out.vars is not None and out.vars.get("v") == "from-script", out.vars
    assert ctx.vars.get("v") == "from-script"


# ── 契约 4：_send 里不许有第二次渲染 ──────────────────────────────────────────
def test_send_has_no_second_render():
    import app.modules.scenario.engine.handlers as h

    path = pathlib.Path(h.__file__)
    src = path.read_text(encoding="utf-8")
    tree = ast.parse(src)
    fn = next(n for n in tree.body
              if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name == "_send")
    hits = [n.lineno for n in ast.walk(fn)
            if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)
            and n.func.id in ("render", "render_deep")]
    assert not hits, ("_send 里又出现了渲染（第 " + ", ".join(map(str, hits))
                      + " 行）：那是 request_snapshot 的第二个来源。"
                        "D352/D353 之后 render 带副作用，多渲一次会白耗一个 ${__COUNTER}。")
    # 覆盖面门：本腿只禁 `_send` 里的那一次渲染，所以它不能靠「渲染整个消失了」变绿。
    # 分母因此**跨两个文件**（执行核 + handlers），不是 handlers 自己：A 腿落地后 handlers
    # 全文 0 处渲染正是**期望结果**（渲染唯一幸存者 = `execution/core.run_api:120`），
    # 把这条写成「handlers 全文不许为 0」会在落地后永红 —— 那是 15:47:17 实测撞出来的
    # （复原落地前那份文本后 AST 数到 handlers 只有 1 处渲染、就在 `_send:285`，
    # 即「_send 之外还有别的渲染必须活着」这个原始理由在本文件里从来没有对象）。
    def _calls(src: str) -> list[int]:
        tree = ast.parse(src)
        return [n.lineno for n in ast.walk(tree)
                if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)
                and n.func.id in ("render", "render_deep")]

    survivors = _calls(src) + _calls(pathlib.Path(core.__file__).read_text(encoding="utf-8"))
    # D503 之后 core.py 有 3 处 render_deep：:671 run_api 实发请求（唯一实发来源）、
    # :428/:429 前置/后置 SQL 的请求与参数渲染（D503 JDBC 处理器，落库前一次性渲染）；
    # 0139 又加 1 处 :210 HTTP 条件表条件头的变量渲染（环境配置里允许写 ${var}，与请求头
    # 同一份 render_vars）——它不重渲请求对象本身、也不改写 sent_request 的来源。
    assert len(survivors) == 4, (
        "渲染调用点应为 4 处（实发 + 前置/后置 SQL 两处 + HTTP 条件头一处），实际 "
        + str(len(survivors)) + " 处：" + str(survivors)
        + " ⇒ 0 处＝渲染被执行链整体删掉了，本腿的「_send 里没有」就成了空洞的胜利；"
          "新增第 5 处＝多了来源，先确认不是双渲染再更新本门")
    # 阳性对照：分母门在什么输入下会红？把执行核全部 render_deep 抹掉 ⇒ 必须是 0 处。
    _no_render_core = pathlib.Path(core.__file__).read_text(encoding="utf-8").replace(
        "render_deep(", "_removed_render(")
    assert len(_calls(src) + _calls(_no_render_core)) == 0, (
        "尺子是死的：抹掉执行核全部渲染后读数仍非 0 ⇒ 上面那条 ==3 看不见删除")


def test_missingvar_still_reaches_core():
    """执行核仍向上抛 MissingVar（A 腿只搬渲染结果的**去向**，不改渲染语义）。

    从 `app.shared.vars` 引这个名字，不是从 `execution.core`：core.py:15 只 import 了
    `render_deep`，MissingVar 是穿透它向上的（docstring 里那句「向上抛 MissingVar」是
    穿透，不是引用）。基线期这条就是踩在这个区别上报 AttributeError 的。
    """
    raised = False
    try:
        core.render_deep({"a": "${gone}"}, {})
    except MissingVar as e:
        raised = True
        assert e.name == "gone"
    assert raised
