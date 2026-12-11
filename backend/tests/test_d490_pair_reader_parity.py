"""D490：宽端键值对在每个发送口都按「取前两位」读，不许 500、也不许静默丢。

起因是给参数行加启用开关（对齐 MS 的请求参数面板）之前先量存储形状：`api_test` 的
`check_pairs` 对 **params 与 headers 用同一条宽校验**（`schemas.py` 的
`_pairs` 一次声明三个字段），也就是 `["X-A","1","1","分页时带上"]` 这样的四元头**今天存得进来**。
而读侧有三种读法，两种是错的（开工前实测，`.tmp` 里一条 `python -c` 就复现）：

| 读法 | 位置 | 宽端头上的后果 |
|---|---|---|
| `for k, _ in own` 解包 | `scenario/engine/handlers._apply_headers` | `ValueError: too many values to unpack` ⇒ 场景步骤 500 |
| `for k, v in headers` 解包 | `shared/ws_exec.ws_roundtrip` | 同上（当前被 `protocols` 的归一掩盖，属"以后有人直调就炸"） |
| `if len(h) == 2` 过滤 | `performance/services._build_request_kwargs`、`executor_map._request_kwargs` | 这个头**凭空消失**，压测照跑照报成功 |

第三种正是 D378 登记的那个洞的形状（「填了、被丢掉、结果照报成功」），第一种比它更糟——
一个用户填了描述的请求头让整场场景运行炸掉。所以「参数行启用开关」落地前先把读法收一处：
`app/shared/pairs.pair_kv` 是键值对在执行侧的唯一读法（取前两位，不足两位抛人话，
由调用方折成 422 / 步骤 error）。开关本身要新增第五槽位，前提就是读侧先不看宽度。

各腿钉的事：
① 执行核：宽端 params / headers 真发得出去，且后两位不进线上。
② 场景头合并：宽端自有头不炸，且仍然按名挡住环境同名头（去重读的是名字，不是宽度）。
③ 压测两个执行口：宽端头产出，不再是 `len(h) == 2` 的静默丢弃。
④ 转压测：perf 自己的词表按口径仍是窄的（两元），所以转换处**整理成两元并说出来**——
   既不存进 perf 写入口会拒的档，也不假装搬全。
⑤ 反向护栏：`check_pairs` 的宽度声明没被顺手改宽/改窄（perf 窄、api 宽），
   以及读侧不许再出现 `for k, v in` / `len(h) == 2` 这两种读法。
"""
from __future__ import annotations

import ast
import inspect
import textwrap

import httpx
import pytest

from app.modules.execution import core
from app.modules.performance import executor_map
from app.modules.performance import services as perf_services
from app.modules.scenario.engine.context import ExecutionContext
from app.modules.scenario.engine.handlers import _apply_headers
from app.shared.pairs import pair_kv

WIDE = ["X-Trace", "on", "1", "分页时带上"]   # 宽端：D288 的「必填/描述」两槽
BASE = "http://svc"


def _transport(seen: list):
    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, content=b"{}", headers={"content-type": "application/json"})

    return httpx.MockTransport(handler)


# ── 权威本身的读法 ────────────────────────────────────────────────────────────
def test_pair_kv_takes_first_two_and_rejects_non_pair() -> None:
    assert pair_kv(["a", "b"]) == ("a", "b")
    assert pair_kv(WIDE) == ("X-Trace", "on")           # 后两位是给界面的，不是要发出去的
    assert pair_kv([1, 2]) == ("1", "2")                # 渲染前的非 str 仍按老口径转 str
    for bad in ("X-V", ["only"], [], 5):
        with pytest.raises(ValueError, match="至少要有名和值两位"):
            pair_kv(bad)


# ── ① 执行核：宽端 params / headers 发得出去，后两位不上线 ──────────────────
async def test_execution_core_sends_wide_rows_without_meta_slots() -> None:
    seen: list = []
    res = await core.run_api(
        {"method": "GET", "url": BASE + "/t", "params": [["p", "1", "1", "分页"]],
         "headers": [list(WIDE)], "body": {"type": "none"}},
        transport=_transport(seen))
    assert res.ok is True, res.error
    req = seen[0]
    assert req.url.params.get("p") == "1"
    assert req.headers.get("x-trace") == "on"
    # 元信息不许以任何形式漏上线（值取错位读成 "1"、读成描述，上面两条等值断言都已经红）
    assert "分页" not in str(req.url) and "分页" not in repr(req.headers)
    # sent_request 是报告的证据面，宽端行原样存着（用户要看自己填了什么）
    assert res.sent_request["headers"] == [list(WIDE)]


# ── ② 场景头合并：宽端自有头不炸，去重照旧按名生效 ───────────────────────────
def test_scenario_header_merge_survives_wide_rows() -> None:
    ctx = ExecutionContext(db=None, bus=None, run_id="r", project_id="p",
                           headers={"x-trace": "from-env", "X-Extra": "e"})
    req = _apply_headers({"headers": [list(WIDE)]}, ctx)
    names = [pair_kv(h)[0] for h in req["headers"]]
    assert names == ["X-Trace", "X-Extra"], req["headers"]   # 同名挡住环境值，异名补上
    assert req["headers"][0] == list(WIDE), "自有行被合并改写了宽度 ⇒ 用户的描述列没了"


# ── ③ 压测两个执行口：宽端头产出 ─────────────────────────────────────────────
def test_perf_case_kwargs_keep_wide_rows() -> None:
    case = perf_services.PerfCase(project_id="p", name="n", method="GET", url=BASE + "/t",
                                  headers=[list(WIDE), ["X-Plain", "1"]])
    kw = perf_services._build_request_kwargs(case)
    assert kw["headers"] == {"X-Trace": "on", "X-Plain": "1"}, kw


def test_perf_plan_sampler_kwargs_keep_wide_rows() -> None:
    sampler = executor_map.PlanSampler(name="s", url=BASE + "/t", headers=[list(WIDE)])
    kw = executor_map._request_kwargs(sampler, {})
    assert kw["headers"] == {"X-Trace": "on"}, kw


# ── ④ 转压测：perf 的窄词表在这里被「整理 + 说出来」，不是静默丢 ──────────────
def test_convert_narrows_wide_headers_and_says_so() -> None:
    fields, discarded = perf_services._perf_from_request(
        {"method": "GET", "url": BASE + "/t", "headers": [list(WIDE)]})
    assert fields["headers"] == [["X-Trace", "on"]], fields
    hit = [d for d in discarded if d.field == "headers"]
    assert len(hit) == 1 and "不搬" in hit[0].reason, discarded
    # 存得回来的形状必须是 perf 写入口认的那一种（下次在页面上改用例不得 422）
    from app.modules.performance.schemas import check_pairs

    assert check_pairs(fields["headers"]) == [["X-Trace", "on"]]


def test_two_slot_headers_are_not_reported_as_discarded() -> None:
    """反向：普通两元头不许也进丢弃清单，否则这一栏变成永久噪音。"""
    _fields, discarded = perf_services._perf_from_request(
        {"method": "GET", "url": BASE + "/t", "headers": [["X-A", "1"]]})
    assert [d.field for d in discarded] == [], discarded


# ── 写入面：宽端头今天确实存得进来（可达性证据，不是我对校验器的读解）────────
async def test_wide_header_row_is_stored_through_http(client, make_user) -> None:
    """本卡的洞是**可达的**：写入门对 headers 用宽校验，四元头 201 存进库。

    为什么要单独一条 HTTP 腿：其余各腿都是直接调函数，若写入门其实比我想的窄，那些腿
    证的就是一个进不来的形状（门是空的，绿得没有意义）。UI 今天还不产出宽端头
    （`req.ts:cleanRequest` 把 headers 折回两位），但**写入门已经收了**——直连接口、
    脚本、以及"请求头描述列"那一刀落地之后的编辑器，都从这里进。
    """
    boss, hb = await make_user("d490owner")
    pid = (await client.post("/api/v1/projects", json={"name": "p-d490"}, headers=hb)).json()["id"]
    r = await client.post("/api/v1/api-definitions", json={
        "project_id": pid, "name": "宽端头", "method": "GET", "path": "/t",
        "request": {"method": "GET", "url": "http://svc/t", "headers": [list(WIDE)]}}, headers=hb)
    assert r.status_code == 201, r.text
    assert r.json()["request"]["headers"] == [list(WIDE)], "存的时候被悄悄改窄了？"


# ── ⑤ 反向护栏：读法不许退回「按长度判宽度」，宽度声明不许被顺手改动 ──────────
def _len_two_comparisons(fn) -> int:
    """函数体里 `len(...) == 2` 的判断次数（AST，不用文本 grep）。

    为什么不 grep 文本：本仓 D379 已经为这件事付过一次学费——文本 grep 会被「注释里
    写着 len」骗红（本卡落盘时我自己写的注释就是第一个撞上来的人），却挡不住「把判断
    改个名」。判断就是判断，用 AST 数比较节点，注释与文案随便写。
    `dedent` 是必需的：`inspect.getsource` 对嵌套函数会带回原缩进，直接 `ast.parse` 抛
    IndentationError ⇒ 恒返回 0 ⇒ 下面那条门永远是绿的。
    """
    tree = ast.parse(textwrap.dedent(inspect.getsource(fn)))
    hits = 0
    for node in ast.walk(tree):
        if not isinstance(node, ast.Compare) or not isinstance(node.left, ast.Call):
            continue
        f = node.left.func
        if not (isinstance(f, ast.Name) and f.id == "len"):
            continue
        # 只数 `== 2`：权威 `pair_kv` 自己写的 `len(item) < 2` 是「不成对就抛」，不是丢弃
        if any(isinstance(op, ast.Eq) and isinstance(c, ast.Constant) and c.value == 2
               for op, c in zip(node.ops, node.comparators, strict=True)):
            hits += 1
    return hits


def test_len_two_counter_has_teeth() -> None:
    """计数器的牙：不写这一条，`_len_two_comparisons` 恒返回 0 也能让上面那条永远绿。

    三件事都要量到，方向各不相同：
    - 丢弃写法必须数得出，否则门是死的；
    - 权威的 `len < 2`（抛）不许数进来，否则门把权威自己禁了；
    - **先把 len 的结果存进变量再比**数不出来——这是已知缺口，写在这里而不是假装没有。
      不补它是因为补它要开始做数据流分析，代价超过收益：这一门的定位是"当场拦住照抄旧写法
      的人"，真正的兜底是 ①③④ 那几条行为腿 + 代码评审。改名能绕过文本 grep，也能绕过本门，
      绕不过行为测试。
    """
    def dropper(rows):
        return [r for r in rows if len(r) == 2]

    def shaper(item):
        if len(item) < 2:
            raise ValueError("不成对")
        return item

    def aliased(rows):
        n = len(rows)
        return [r for r in rows if n == 2]

    assert _len_two_comparisons(dropper) == 1, "丢弃写法数不出来 ⇒ 门是死的"
    assert _len_two_comparisons(shaper) == 0, "权威的 len<2 抛被当成丢弃判断 ⇒ 门会误伤"
    assert _len_two_comparisons(aliased) == 0, "本门只做单节点匹配（已知缺口，见 docstring）"


def test_readers_do_not_branch_on_row_width() -> None:
    """四个发送口都不许按长度判宽度：`len(...) == 2` 是静默丢弃的写法，权威读法是 pair_kv。

    为什么行为测试不够：库里今天恰好没有宽端行，`if len(h) == 2` 在**当前数据**下与
    正确实现读数一致 ⇒ 行为腿全绿，洞要等某个用户填了描述列才复现得出来。文本/AST 门
    是当场红的；它的代价是只禁写法不禁意图，所以 ①③④ 那几条行为腿留着，两边互相指认。

    【D491 更新权威读法名】加了第五位启用开关之后，权威读法多了一个名字：`pair_rows`
    = `pair_kv` + 开关过滤，定义就在 `pairs.py` 里。各发送口改用哪个名字**不算放宽**——
    只要宽度与开关的判断都留在权威里。所以判据从"必须写 pair_kv"换成
    "必须写这两个权威名之一"，而它仍然抓得住真正要防的那两种写法（裸解包 / `len==2`），
    那两条由下面的 `_len_two_comparisons` 与行为腿继续钉。
    """
    for fn, name in ((core._build_kwargs, "execution.core._build_kwargs"),
                     (perf_services._build_request_kwargs, "performance.services._build_request_kwargs"),
                     (executor_map._request_kwargs, "performance.executor_map._request_kwargs"),
                     (_apply_headers, "scenario.handlers._apply_headers")):
        src = inspect.getsource(fn)
        assert "pair_kv" in src or "pair_rows" in src, name + " 不走权威读法"
        assert _len_two_comparisons(fn) == 0, name + " 里按 len==2 判宽度 ⇒ 宽端行又会静默消失"


def test_width_declarations_are_unchanged() -> None:
    """宽窄按字段定的裁定（D378/D379）不因本卡而变：api 宽、perf 窄。"""
    from app.modules.api_test.schemas import check_pairs as api_check
    from app.modules.performance.schemas import check_pairs as perf_check

    assert api_check([WIDE])[0] == WIDE, "api 端被改窄 ⇒ D288 的参数元信息存不进来"
    with pytest.raises(ValueError):
        perf_check([WIDE])   # perf 保持窄：执行层只发两元，放宽就是复刻 D378
