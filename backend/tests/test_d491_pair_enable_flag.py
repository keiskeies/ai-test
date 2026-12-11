"""D491：键值对第五位「启用开关」在每个消费口都真的管得住，且只有 `"0"` 算关。

起因是业主对着 MS 的请求参数面板点了六个功能，第二项就是**每一行前面的启用勾选框**（截图里
请求头 / QUERY参数 / 表单 每行左侧都有开关）。D490 先把读侧宽度收进 `pair_kv`，它的前提正是
「读侧对宽度失明」——这一卡才往第五位里放语义。

形状口径（`app/shared/pairs.py`）：2 / 4 / 5 元，第五位 `"1"|"0"`。**只有 `"0"` 算关**，
缺省（2/4 元）一律启用。这条不是随手选的：库里 D491 之前的行全是 2/4 元，若按
`item[4] == "1"` 判启用，改版式那一刻全仓的键值对都会被读成"关掉"——请求安静地什么都不发。

各腿钉的事（方向各不相同）：
① 权威：`pair_enabled` 认 2/4/5 三种形状；`pair_rows` 先过滤再取位，关掉的畸形行不抛。
② 执行核：params / headers / form / form-data / REST 路径参数**五个**消费口都读开关。
   REST 那一口的裁定是「关掉的行留着字面量 `{id}`」，不是拿空串把路径抹平。
③ 场景头合并：**关掉一行 = 这一行在这次请求里不存在**，所以环境同名头照常打底。
   这是合并语义里最容易做错的一种——留着头再"跳过发送"，环境值就被用户已经关掉的东西挡住了。
④ 环境头合并（api-debug 真链路）：开关要管，**宽度也不许裁**——旧码
   `[[str(p[0]), str(p[1])] for p in …]` 把描述与开关一起抹掉，变更记录还会多一条假 diff。
   这一口只有 HTTP 腿能证，所以直接打 `/api/v1/api-debug` + ASGITransport 靶子，
   线上（靶子收到的头）与证据面（run 的 `request_snapshot`）各量一次。
⑤ WebSocket 握手头：关掉的行不进 additional_headers（真服务、真握手，不 mock 传输层）。
⑥ 压测：两个执行口跳过关掉的行；转压测时源接口关着的头**整行不搬**并单独写进 discarded——
   与 D490 那条「宽度不搬」是两个不同的洞（一个语义反了，一个元信息不发）。
⑦ 写侧可达性：五元行经 HTTP 写入门 201 存进库、原样读回（否则上面各腿证的是进不来的形状）。
⑧ 反向护栏：**开关口径只有一处**。消费口不许自己写 `item[4] == "0"` / `!= "0"` / `in (...)`，
   那是第二份「什么算关」——与本仓反复登记的"两份手抄"同族。判据用 AST 不用文本 grep
   （D379/D490 已经为文本 grep 付过学费：我自己写的注释就是第一个撞上来的人）。

【不证明什么】不证明前端的开关长什么样、也不证明 `rowsToPairs` 只在关掉时才长第五位
（那是 `web/src/api/` 的口径，改在浏览器里点验收）；不证明 `check_pairs` 的宽窄裁定变化
（由 `test_d379_pairs_vocab.py` 的 W4/W6/W7 与 D490 的宽度门钉着，本卡一格都没动它们）。
"""
from __future__ import annotations

import ast
import inspect
import textwrap

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI, Request
from websockets.asyncio.server import serve

from app.modules.execution import core, protocols
from app.modules.execution.protocols import run_protocol
from app.modules.performance import executor_map
from app.modules.performance import services as perf_services
from app.modules.scenario.engine.context import ExecutionContext
from app.modules.scenario.engine.handlers import _apply_headers
from app.shared.pairs import pair_enabled, pair_rows

ON = ["X-On", "yes"]                       # 两元：无开关 = 启用
META = ["X-Meta", "m", "1", "分页时带上"]   # 四元（D288）：仍无开关 = 启用
OFF = ["X-Off", "no", "1", "临时关掉", "0"]  # 五元关掉
ON5 = ["X-Five", "5", "1", "显式开着", "1"]  # 五元显式启用（与四元同义）


def _transport(seen: list):
    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, content=b"{}", headers={"content-type": "application/json"})

    return httpx.MockTransport(handler)


# ── ① 权威本身 ────────────────────────────────────────────────────────────────
def test_pair_enabled_reads_all_three_shapes() -> None:
    assert pair_enabled(ON) is True, "两元被读成关掉 ⇒ D491 之前的所有行一起静默停发"
    assert pair_enabled(META) is True, "四元被读成关掉 ⇒ 同上（D288 交付的就是这一档）"
    assert pair_enabled(ON5) is True
    assert pair_enabled(OFF) is False
    # 不是列表也要能回答"开着"：本函数不是校验器，宽度归 pair_problems（见其 docstring）。
    assert pair_enabled("X-V") is True and pair_enabled(None) is True


def test_pair_rows_only_filters_and_never_softens_a_bad_row() -> None:
    assert pair_rows([ON, OFF, META, ON5]) == [("X-On", "yes"), ("X-Meta", "m"), ("X-Five", "5")]
    assert pair_rows(None) == [] and pair_rows([]) == []
    # 启用却不成对 ⇒ 照旧抛（宁抛不装绿的 D157）。这条不是重复 pair_kv 的腿：
    # 它钉的是"加了开关过滤之后，抛的口径没被顺手放宽成静默丢"——`[p for p in rows if ...]`
    # 里多写一个 `len(p) > 1` 就能把它变成静默丢，而那正是 D378 的形状。
    with pytest.raises(ValueError, match="至少要有名和值两位"):
        pair_rows([ON, ["broken"]])


# ── ② 执行核的五个消费口 ─────────────────────────────────────────────────────
async def test_execution_core_skips_disabled_params_and_headers() -> None:
    seen: list = []
    res = await core.run_api(
        {"method": "GET", "url": "http://svc/t",
         "params": [["p", "1"], ["p2", "2", "1", "描述", "0"]],
         "headers": [list(OFF), list(META), list(ON5)], "body": {"type": "none"}},
        transport=_transport(seen))
    assert res.ok is True, res.error
    req = seen[0]
    assert req.url.params.multi_items() == [("p", "1")], req.url
    assert req.headers.get("x-meta") == "m" and req.headers.get("x-five") == "5"
    assert "x-off" not in req.headers, "关掉的头照发 ⇒ 这个开关只是存了个数字"
    # 启用行**没被顺手改窄**：宽端整行仍是报告的证据面
    assert res.sent_request["headers"] == [list(OFF), list(META), list(ON5)]


def test_execution_core_form_and_formdata_honor_the_flag() -> None:
    # urlencoded：pair_rows 那一刀
    kw = core._build_kwargs({"method": "POST", "url": "http://svc/t",
                             "body": {"type": "form",
                                      "content": [["a", "1"], ["b", "2", "1", "d", "0"]]}})
    assert kw["data"] == {"a": "1"}, kw
    assert core._multipart_fields([["x", "1"], ["z", "3", "1", "d", "0"]]) == [("x", (None, "1"))]
    # 阳性对照：启用但空名的行照旧丢（发不出去），启用但空字段的表照旧抛——加了开关过滤之后
    # 「不装绿」那一族的两个口径都没被放宽（D489 交付的形状，这里只补 D491 可能碰到的那一下）。
    assert core._multipart_fields([["", "1"], ["b", "2"]]) == [("b", (None, "2"))]
    with pytest.raises(ValueError, match="form-data 字段"):
        core._multipart_fields([["a", "1"], []])


def test_disabled_rest_param_leaves_the_placeholder_in_the_url() -> None:
    """关掉 REST 参数 = 留着字面量 `{id}`，不是拿空串把路径抹平。

    两种读法都会 404，但只有留字面量那一种**看得出为什么**：`/x/` 让人以为是接口写错，
    `/x/{id}` 直接指向那一行被关掉的参数表。
    """
    assert core._expand_path("/x/{id}", [["id", "7"]]) == "/x/7"
    assert core._expand_path("/x/{id}", [["id", "7", "1", "d", "0"]]) == "/x/{id}"


# ── ③ 场景头合并：关掉 = 这行不存在，环境同名头照常打底 ──────────────────────
def test_disabled_own_header_lets_the_env_value_through() -> None:
    """关掉 = 这行不存在 ⇒ 环境同名头照常打底；启用 = 这行说话 ⇒ 环境同名头被挡住。

    两种读法各挡一半：只按名字去重（不看开关）时，用户关掉的行仍然把环境值挡掉，
    于是"关掉一行"在两处消费口有两种含义——`core._build_kwargs` 那层是"不发"，这一层却是
    "替环境做了决定"。反向（启用行也不挡）更坏：Authorization 变成 "tk-a, tk-b" 那种
    谁也没写过的拼接头。
    """
    ctx = ExecutionContext(db=None, bus=None, run_id="r", project_id="p",
                           headers={"x-off": "from-env", "x-on": "env-on"})
    req = _apply_headers({"headers": [list(OFF), list(ON)]}, ctx)
    rows = req["headers"]
    # 自有行在前、环境打底补在后面是这一层的既有顺序（`merged = list(own)` 再 append 环境项，
    # handlers.py:273-279）。注意 api_test/services.py 那两处合并是反的（环境补 + own）——
    # 同一个"去重"在两模块有两种拼接顺序，本断言钉的是场景这一层，不是它。
    assert rows == [list(OFF), list(ON), ["x-off", "from-env"]], rows
    # 关掉的行不挡环境同名头 ⇒ 环境那条被补进来了；启用那条挡住了 ⇒ 只剩自己。
    names = [str(r[0]).lower() for r in rows]
    assert names.count("x-on") == 1, rows
    assert names.count("x-off") == 2, rows


# ── ④ api-debug 真链路：环境头 + 证据面 ──────────────────────────────────────
def _target(seen: dict):
    app = FastAPI()

    @app.get("/ping")
    async def ping(request: Request):
        seen["headers"] = dict(request.headers)
        seen["query"] = str(request.url.query)
        return {"pong": True}

    return app


async def test_api_debug_env_merge_keeps_width_and_respects_flag(client, session, make_user) -> None:
    """关掉的那行不许把环境同名头挡住，且库里存的仍是五元（合并没裁宽度）。

    为什么非要走 HTTP：这一口的两种错（裁宽度 / 关掉的行仍参与去重）都在 `_run_*` 的服务层，
    直接调 `core` 与 `_apply_headers` 的腿一点都碰不到它——那两处今天各自都是对的。
    证据面（`request_snapshot`）与线上（靶子收到的头）**分别量**：只量线上的话，
    变更记录读到的是被裁窄的快照，用户看到的"我填了什么"仍然是错的。
    """
    from app.modules.api_test import services as svc

    seen: dict = {}
    svc.set_debug_transport(lambda: httpx.ASGITransport(app=_target(seen)))
    try:
        _, hb, pid = await _setup(client, make_user, "D491")
        await client.post("/api/v1/envs/global-config",
                          json={"project_id": pid, "scope_type": "HEADER",
                                "items": [["X-Off", "from-env"]]}, headers=hb)
        r = await client.post("/api/v1/api-debug", json={
            "project_id": pid,
            "request": {"method": "GET", "url": "http://target/ping",
                        "headers": [list(OFF), list(META)],
                        "params": [["keep", "1"], ["drop", "x", "1", "d", "0"]]}}, headers=hb)
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["ok"] is True, body["error"]
        assert seen["headers"].get("x-off") == "from-env", seen["headers"]
        assert seen["headers"].get("x-meta") == "m", seen["headers"]
        assert "keep" in seen["query"] and "drop" not in seen["query"], seen["query"]
        snap = (await client.get("/api/v1/runs/" + body["run_id"],
                                 params={"project_id": pid}, headers=hb)).json()["request_snapshot"]
        # 证据面 = 环境打底 + 自己的行（原宽度）。关掉的行**不挡**环境同名头，所以 X-Off 出现两次
        # 是对的：打底那条参与发送，自己那条到执行核被开关滤掉。断言整个列表逐字相等，是为了
        # 同时钉住「没裁宽度」——旧码在这里 `[[str(p[0]), str(p[1])] …]`，描述与开关会一起消失。
        assert snap["headers"] == [["X-Off", "from-env"], list(OFF), list(META)], snap["headers"]
        assert snap["params"] == [["keep", "1"], ["drop", "x", "1", "d", "0"]], snap["params"]
    finally:
        svc.set_debug_transport(None)


async def _setup(client, make_user, tag):
    _boss, hb = await make_user("d491boss" + tag)
    pid = (await client.post("/api/v1/projects", json={"name": "p" + tag},
                             headers=hb)).json()["id"]
    return None, hb, pid


# ── ⑤ WebSocket 握手头 ───────────────────────────────────────────────────────
@pytest_asyncio.fixture
async def header_probe_server():
    """把握手头原样回一帧：这样"发没发出去"量的是真握手，不是我 mock 出来的形状。"""
    async def handler(conn):
        await conn.send(" ".join(sorted(k.lower() for k in conn.request.headers)))

    server = await serve(handler, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    try:
        yield port
    finally:
        server.close()
        await server.wait_closed()


async def test_ws_handshake_drops_disabled_headers(header_probe_server) -> None:
    res = await run_protocol("websocket", {
        "url": "ws://127.0.0.1:" + str(header_probe_server) + "/x",
        "headers": [list(ON), list(OFF), list(META)]},
        ws_options={"receive": {"mode": "first"}})
    assert res.ok is True, res.error
    names = res.body_text.split()
    assert "x-on" in names and "x-meta" in names
    assert "x-off" not in names, names
    # 阳性对照：启用却不成对的行照旧判形状错（加了开关跳过之后，"宁抛不装绿"没被放宽成静默丢）。
    res2 = await run_protocol("websocket", {
        "url": "ws://127.0.0.1:" + str(header_probe_server) + "/x",
        "headers": [["broken"]]},
        ws_options={"receive": {"mode": "first"}})
    assert res2.ok is False and "不是 [name, value]" in (res2.error or ""), res2


# ── ⑥ 压测：两个执行口 + 转压测 ──────────────────────────────────────────────
def test_perf_executors_skip_disabled_rows() -> None:
    case = perf_services.PerfCase(project_id="p", name="n", method="GET", url="http://svc/t",
                                  headers=[list(ON), list(OFF)])
    assert perf_services._build_request_kwargs(case)["headers"] == {"X-On": "yes"}
    sampler = executor_map.PlanSampler(name="s", url="http://svc/t",
                                       headers=[list(OFF), list(ON5)])
    assert executor_map._request_kwargs(sampler, {})["headers"] == {"X-Five": "5"}


def test_convert_does_not_resurrect_disabled_headers() -> None:
    """关掉行整行不搬，并且**单独点名**——与"宽度不搬"是两个洞，两份清单各自存在。"""
    fields, discarded = perf_services._perf_from_request(
        {"method": "GET", "url": "http://svc/t", "headers": [list(ON), list(OFF)]})
    assert fields["headers"] == [["X-On", "yes"]], fields["headers"]
    hit = [d for d in discarded if d.field == "headers"]
    assert len(hit) == 1 and "关掉" in hit[0].reason, discarded
    from app.modules.performance.schemas import check_pairs

    assert check_pairs(fields["headers"]) == [["X-On", "yes"]]


def test_enabled_wide_header_still_reports_the_width_discard_only() -> None:
    """反向：只有宽度问题时必须只报一条，别把"关掉"那条也捎上（否则丢弃清单变噪音）。"""
    _fields, discarded = perf_services._perf_from_request(
        {"method": "GET", "url": "http://svc/t", "headers": [list(META)]})
    hit = [d for d in discarded if d.field == "headers"]
    assert len(hit) == 1 and "必填/描述" in hit[0].reason, discarded


# ── ⑦ 写侧可达性：五元今天确实存得进来 ───────────────────────────────────────
async def test_disabled_row_is_stored_through_http(client, make_user) -> None:
    boss, hb = await make_user("d491owner")
    pid = (await client.post("/api/v1/projects", json={"name": "p-d491"}, headers=hb)).json()["id"]
    r = await client.post("/api/v1/api-definitions", json={
        "project_id": pid, "name": "关掉的头", "method": "GET", "path": "/t",
        "request": {"method": "GET", "url": "http://svc/t", "headers": [list(OFF)]}}, headers=hb)
    assert r.status_code == 201, r.text
    assert r.json()["request"]["headers"] == [list(OFF)], "存的时候被悄悄改窄/改写了开关？"


def test_fifth_slot_vocabulary_rejects_non_boolean() -> None:
    from app.modules.api_test.schemas import check_pairs as api_check

    assert api_check([list(OFF)])[0] == OFF
    with pytest.raises(ValueError, match="启用开关"):
        api_check([["X-A", "1", "1", "d", "yes"]])


# ── ⑧ 反向护栏：「什么算关」只许有一处 ───────────────────────────────────────
def _slot_five_tests(fn) -> int:
    """函数体里「拿第五位下标做判断」的次数：`x[4] == "0"` / `!= "0"` / `in (...)` 都算。

    为什么用 AST 不用文本 grep：本仓 D379/D490 各付过一次学费——文本 grep 会被注释里的
    `item[4]` 骗红，却挡不住把判断换个写法。`dedent` 同 D490 的理由：嵌套函数源码带缩进，
    不 dedent 会在 `ast.parse` 抛 IndentationError ⇒ 恒返回 0 ⇒ 本门永远绿。
    """
    tree = ast.parse(textwrap.dedent(inspect.getsource(fn)))
    parents: dict[ast.AST, ast.AST] = {}
    for node in ast.walk(tree):
        for child in ast.iter_child_nodes(node):
            parents[child] = node
    hits = 0
    for node in ast.walk(tree):
        if not (isinstance(node, ast.Subscript) and isinstance(node.slice, ast.Constant)
                and node.slice.value == 4):
            continue
        # 只看「直接父节点是比较」：`n = item[4]` 的父节点是 Assign，不算在判开关。
        if isinstance(parents.get(node), ast.Compare):
            hits += 1
    return hits


def test_slot_five_counter_has_teeth() -> None:
    """计数器的牙（与 D490 的 `_len_two_comparisons` 同一纪律：门自己也要被量）。

    三件事方向各不相同：
    - 第二份开关口径必须数得出来，否则门是死的；
    - 「先存进变量再判」数不出来——**已知缺口**，写在这里而不是假装没有。补它要数据流分析，
      代价超过收益：本门拦的是"当场照抄旧写法"，兜底是 ①②③④⑤⑥ 那几条行为腿 + 代码评审；
    - 权威自己那一句 `item[4] != "0"` 也长这样 ⇒ **扫描面必须只含消费口**。这条由
      `test_authority_is_the_only_reader_of_slot_five` 钉（它把权威点名，确认它落在名单之外）。
    """
    def dropper(rows):
        return [r for r in rows if r[4] == "0"]

    def alias(rows):
        flag = rows[0][4]
        return [r for r in rows if not flag]

    assert _slot_five_tests(dropper) == 1, "第二份开关口径数不出来 ⇒ 门是死的"
    assert _slot_five_tests(alias) == 0, "本门只做单节点匹配（已知缺口，见上一条 docstring）"


# 消费口名单：每一个"会用第五位"的地方。新增发送口就把它加进来——漏一个就是漏一个洞，
# 与 D378 的「分母必须来自被测代码」同源，所以名单不写注释里让人数，写成下面的名字核对腿。
CONSUMERS = [(core._build_kwargs, "execution.core._build_kwargs"),
             (core._multipart_fields, "execution.core._multipart_fields"),
             (core._expand_path, "execution.core._expand_path"),
             (protocols._run_ws, "execution.protocols._run_ws"),
             (_apply_headers, "scenario.handlers._apply_headers"),
             (perf_services._build_request_kwargs, "performance.services._build_request_kwargs"),
             (executor_map._request_kwargs, "performance.executor_map._request_kwargs"),
             (perf_services._perf_from_request, "performance.services._perf_from_request")]


def test_consumers_do_not_reimplement_the_flag() -> None:
    """消费口只许调权威，不许自己判第五位：`pair_enabled` 是「什么算关」的唯一一份。

    为什么不写成「必须出现 pair_enabled 字样」（D490 那条门的做法）：这里的失败形状不是"没走
    权威"，而是"走了权威之外又多判一次"——那种写法里 `pair_rows` 的字样照在，字符串门全绿。
    所以判据只能是「第五位下标不许出现在比较里」。行为面由上面各腿钉，两面互相指认。
    """
    for fn, name in CONSUMERS:
        assert name != "占位", "名单里留了占位 ⇒ 有一个消费口没被真名钉住"
        assert _slot_five_tests(fn) == 0, (
            name + " 自己判第五位 ⇒ 第二份「什么算关」，权威改口径时这一处不会跟着变")


def test_authority_is_the_only_reader_of_slot_five() -> None:
    """权威里确实有第五位判断（否则上面那条门是在空扫），且它不在消费口名单里。

    这是「扫描面选得对」的阳性对照：`pair_enabled` 的函数体必然数得出 1；若哪天有人把它列进
    CONSUMERS，本门立刻红——红的是名单，不是权威被冤枉。
    """
    assert _slot_five_tests(pair_enabled) == 1, \
        "权威自己都不判第五位 ⇒ 开关口径搬家了，本卡的判据与行为腿要一起重定"
    names = {n for _f, n in CONSUMERS}
    assert "shared.pairs.pair_enabled" not in names
    # 名单不许塌成一条（和 D378/D379 的分母门同一理由）
    assert len(CONSUMERS) >= 7, "消费口名单塌了 ⇒ 新增的发送口不会有人想起来登记"
