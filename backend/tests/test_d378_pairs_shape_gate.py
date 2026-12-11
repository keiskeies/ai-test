"""D378 写入门：场景步骤的 headers/params 只认「键值对表」，形状不对保存期就得红（台账 §210.11.4、§210.12）。

洞的两个面（都是实测，不是推理；读数是本卡开工前的基线，② 在 D490 已修，见契约 4）：
① `scenario/engine/handlers.py:238 _apply_headers` 只保留 `isinstance(p, (list, tuple))` 的条目
   ⇒ dict 形状（`{"X-V": "R"}`）迭代出来的是键（str），整表被丢掉，**步骤还判 pass**；
② `execution/core.py:63-65` 是 `[(p[0], p[1]) for p in hdrs]` ⇒ 同一个 dict 绕过 ① 直达执行核时
   不丢弃，而是**改成别的头**：14:47:59 实测 `{"X-V":"R"}` 上线变成 `x: -`（键被按下标拆字符），
   `ok=True`。第二个面比第一个更坏——静默丢弃还能靠「头没生效」察觉，语义改写没人会去查。

修在写入门（`graph.validate` 里对 `http_direct` 挂一条独立的结构校验，词表来自
`app/shared/pairs.py`），不在读侧：让 `_apply_headers` 兼容 dict 是把词汇表加宽成四种形状
（两份权威），与 D367 的宽窄尺裁定同向，不做。【D490 的读侧重写不推翻这条裁定】那一刀改的是
「键值对怎么取前两位」（统一成 `pairs.pair_kv`），不是「认不认 dict」——四种形状仍然只认一种。
也不塞进 `_required_config`：那张表在 `graph.py:214` 一律渲染成「缺少必填配置 …」，而这里
的字段是**填了但形状不对**——走那条路文案会撒谎。⇒ 结构问题用 `bad_node`（见 `_BAD_CODES`）。

钉的七条：

1. **dict 形状在保存期就红**（运行期腿，基线红）——这是本批的交付判据。
2. **合法形状不误伤**：2 元对、4 元对（D288 的参数词表 `["名","值","1|0","描述"]`）、缺省/空表
   都必须零 issue。这条基线也绿，它是护栏：把「形状校验」写成「一律拒绝」它会立刻红。
3. **`validate` 对任何输入不抛异常**（它自己的 docstring 承诺）。新增校验读的是用户可控的
   自由 JSON，所以 `headers = 5 / "x" / [[None]]` 这类必须进 issue 而不是炸 `TypeError`——
   炸了的话保存面会变成 500 而不是 422。
4. **执行核不再被喂垃圾**：写入门拦住之后，`core.run_api` 收到 dict headers 这件事
   在场景链上不可能发生；本条只做**现状留证**（直接喂 dict 仍会产出 `x: -`），
   这样将来若有人给执行核加宽容，这条会提醒他「那个洞的现场长这样」。
5. **跨端词表相等**：`graph._required_config` 与 `graphOps.ts:520 requiredConfig` 的 `config.*`
   文案集合必须相等。两份手抄今天相等（14:51:40 实测 13/13），所以这是**反扩展腿**——
   基线绿，只改一端才红。理由见 §210.12.2：三份注释互相承诺同尺，但没有任何东西钉过。
6. **分母门**：文案集合为空 ⇒ 解析锚点失效，不许把空集相等读成通过。

【基线（量于 `.tmp/d378_pre/baseline4.log`：15:00:23，rc=1，`10 failed, 9 passed`）】
红 = 契约 1 的 4 个参数 + 契约 3 的 6 个参数。契约 3 基线红**不是笔误**：它从「不抛异常」
加强成「不抛 **且** 落到 `bad_node`」，后半句今天必然不成立（今天根本没有形状校验）。
加强的理由见 M6 彩排（§210.14）：只判「不抛」时，「整段 try/except 吞掉一切」这种实现也能
把这条做绿——那等于没有门。绿 = 契约 2（护栏）、契约 3b（挂载条件今天就成立，因为今天根本
没有这条校验）、契约 4（当时是现场照片；D490 修掉执行核的读法后，`x: -` 那次读数不再成立，
本条改成断言新行为，见契约 4 自己的 docstring）、契约 5+6（反扩展腿，两份手抄今天
13/13 相等）。
判绿判据 = **20 条全绿**（收盘七三起从 19 变 20：口径改成「按字段」后补了契约 1 的
`headers-4-pairs`，与契约 2 的 `params-4-pairs` 成对）。成对的理由是**方向覆盖**，各自只挡一半：
只留 `params-4-pairs`（须放行）时，「两个字段都判宽」那种错实现看不见它；只留
`headers-4-pairs`（须拒绝）时，「两个字段都判窄」看不见它。两条都在，宽度互换（M7）才两边同时红。
**本文件与 graph.py + `app/shared/pairs.py` 的补丁必须同批**（否则
下一轮门禁 ① 白红 10 条）。

【落地回执】15:51:42 落盘：`graph.py` 28782 -> 32064 B（+3282）/ md5 f9c8855b00ca ->
9be57cb5826f，新建 `app/shared/pairs.py` 4413 B；本文件同批移入 `backend/tests/` ⇒
15:51:46 实测 `20 passed`（基线那 10 红全翻绿，新增那条也绿）。

【不证明什么】不证明 `_apply_headers` / `core._build_kwargs` 变得宽容或不宽容（裁定是它们**不改**）；
不证明 duplicate / batch-copy 两个搬运入口会校验——它们按 R42 口径不重复校验，
本门保护的是「库里进得来」这一面。
"""
from __future__ import annotations

import pathlib
import re

import pytest

from app.modules.execution import core
from app.modules.scenario import graph

_SVC = pathlib.Path(graph.__file__)
BACKEND = _SVC.parents[3]        # graph.py → scenario → modules → app → backend
# 层级由这条断言负责，不靠「后面碰巧读到了文件」：只读 PY_SRC 的腿在错位时照样绿，
# 而读 TS 的腿报的是 FileNotFoundError（看起来像前端路径问题，其实是这里）。
assert (BACKEND / "app" / "modules" / "scenario" / "graph.py").samefile(_SVC), \
    "路径层级推导错位：BACKEND = " + str(BACKEND)
PY_SRC = _SVC.read_text(encoding="utf-8")
TS_SRC = (BACKEND.parent / "web" / "src" / "scene" / "graphOps.ts").read_text(encoding="utf-8")

# 形状不对用 `bad_node`，不用 `missing_config`。这不是口味：`_required_config` 返回的每条
# 字符串在 `graph.py:214` 都被渲染成 `kind + " 缺少必填配置 " + m`，走那条路只能说「缺少」，
# 而用户明明填了（填成 dict）——文案会当场撒谎。`bad_node` 才是既有词表里「填了但结构不对」
# 那一族：`:232`「if 的 config.branches 必须是数组」、`:263`「children 必须是数组」、
# `:527`「nodes 必须是数组」。⇒ 形状校验必须是独立一条腿，不能塞进 `_required_config` 的 miss 表。
_BAD_CODES = {"bad_node"}


def _graph(cfg: dict) -> dict:
    return {"version": 1, "nodes": [{"key": "s1", "kind": "http_direct",
                                     "name": "n", "config": cfg}]}


def _codes(cfg: dict) -> list[str]:
    return [i["code"] for i in graph.validate(_graph(cfg))]


def _msgs(cfg: dict) -> str:
    return " | ".join(i["message"] for i in graph.validate(_graph(cfg)))


# ── 契约 1：坏形状保存期就红 ──────────────────────────────────────────────────
BAD_SHAPES = [
    pytest.param({"url": "http://s", "headers": {"X-V": "R"}}, id="headers-dict"),
    pytest.param({"url": "http://s", "headers": ["X-V: R"]}, id="headers-list-of-str"),
    # 这条与 OK_SHAPES 的 `params-4-pairs` 是一对，缺一条就不是门：宽度按**字段**定，
    # 同一模块内 headers 窄 / params 宽。15:45 探针（`.tmp/probe_d378_executor_width.py`）
    # 直接调真实执行层量到的：4 元 headers 在 `handlers.py:238` 的 `for k, _ in own` 当场
    # `ValueError`，4 元 params 在 `core.py:62` 的 `(p[0], p[1])` 正常发出（D288 的后两位是文档信息）。
    # 【D490 更新】那两个读数都已过期——读侧统一走 `pairs.pair_kv`，对宽度失明，4 元 headers
    # 不再抛。这一格**照旧要求拒绝**，但依据换成「场景端没有 headers 的元信息列 ⇒ 没有消费方」。
    # 只留「params 4 元合法」⇒ 把两端同宽的写法判绿；只留这条 ⇒ 把两端同窄的写法判绿。
    pytest.param({"url": "http://s", "headers": [["X-V", "R", "1", "追踪头"]]}, id="headers-4-pairs"),
    pytest.param({"url": "http://s", "params": {"a": "1"}}, id="params-dict"),
    pytest.param({"url": "http://s", "params": [["a"]]}, id="params-1-elem-pair"),
]


@pytest.mark.parametrize("cfg", BAD_SHAPES)
def test_bad_pairs_shape_is_rejected_at_save(cfg: dict) -> None:
    field = "headers" if "headers" in cfg else "params"
    codes = _codes(cfg)
    assert codes and set(codes) <= _BAD_CODES, (
        "坏形状 " + repr(cfg.get(field)) + " 的 issue code = " + str(codes)
        + " ⇒ 写入门没拦住；它会一路走到执行核（core.py:63-65 把 dict 拆成垃圾头）"
          "或被 _apply_headers 静默丢弃后照样判 pass")
    assert field in _msgs(cfg), ("issue 没点名是哪个字段坏了：" + _msgs(cfg))


# ── 契约 2：合法形状不误伤 ────────────────────────────────────────────────────
OK_SHAPES = [
    pytest.param({"url": "http://s"}, id="absent"),
    pytest.param({"url": "http://s", "headers": []}, id="headers-empty"),
    pytest.param({"url": "http://s", "headers": [["X-V", "${v}"]]}, id="headers-2-pairs"),
    pytest.param({"url": "http://s", "params": [["a", "1", "1", "分页"]]}, id="params-4-pairs"),
    pytest.param({"url": "http://s", "headers": [["X-V", "R"]],
                  "params": [["a", "1"]]}, id="both-ok"),
]


@pytest.mark.parametrize("cfg", OK_SHAPES)
def test_good_shapes_still_save(cfg: dict) -> None:
    assert _codes(cfg) == [], "合法形状被挡：" + _msgs(cfg)


# ── 契约 3：validate 不抛异常（docstring 承诺）─────────────────────────────────
CRASH_SHAPES = [
    pytest.param({"url": "http://s", "headers": 5}, id="headers-int"),
    pytest.param({"url": "http://s", "headers": "x"}, id="headers-str"),
    pytest.param({"url": "http://s", "headers": [[None]]}, id="pair-of-none"),
    pytest.param({"url": "http://s", "headers": [{}]}, id="pair-is-dict"),
    pytest.param({"url": "http://s", "params": [{"a": 1}]}, id="pair-is-obj"),
    # `headers: 5` 与 `headers: {}` 都被「整表必须是数组」那一层拦住，**到不了** pair 层；
    # 只有「整表是数组、但某一项连长度都没有」才真正探到 `pair_problems` 的
    # `isinstance(item, (list, tuple))` 那一行。这条是 14:58:03 变异彩排 M6 逼出来的：
    # 摘掉那行守卫后前 5 个输入读数全同（等价变异），本批唯一的判别输入是它。
    pytest.param({"url": "http://s", "headers": [5]}, id="list-of-int"),
]


@pytest.mark.parametrize("cfg", CRASH_SHAPES)
def test_validate_never_raises_on_hostile_shape(cfg: dict) -> None:
    """新增校验读的是用户可控自由 JSON ⇒ 只能进 issue，不能抛。

    抛出去的话保存面从 422 变 500（`validate` 的 docstring 明写「对任何输入都不抛异常」）。
    这六个同时是坏形状 ⇒ 除了「不抛」还必须落到 `bad_node`：只判「不抛」的话，
    把校验整体 try/except 吞掉的实现也照样绿（那样洞就换了个形式活着）。
    """
    issues = graph.validate(_graph(cfg))
    assert isinstance(issues, list)
    assert "bad_node" in [i["code"] for i in issues], (
        repr(cfg) + " 没落到 bad_node：" + str([i["code"] for i in issues]))


# ── 契约 3b：挂载条件——只有 http_direct 读这两个字段 ─────────────────────────
def test_shape_check_only_mounts_on_http_direct() -> None:
    """其它 kind 带 dict headers 不得出 `bad_node`。

    为什么单独一条：`.tmp/patch_d378.py` 的挂载是 `if kind == "http_direct"`，依据是
    「只有 `handlers._build_request` 会读 config.headers/params」。把它写成对所有 kind 生效
    看着更严，实际是给 api_case / script / sleep 制造假红——那些 kind 的 config 里根本没有
    这两个字段的语义（api_case 的请求在 api_definition 自己身上，另一套 schemas 校）。
    这条基线绿、落地后照绿，它的牙在「挂载条件被放宽」那天才显：那时它会红。
    """
    for kind in ("api_case", "script", "sleep", "set_var"):
        cfg = {"url": "http://s", "headers": {"X-V": "R"}, "params": {"a": "1"}}
        issues = graph.validate({"version": 1, "nodes": [
            {"key": "s1", "kind": kind, "name": "n", "config": cfg, "ref": "r1"}]})
        bad = [i for i in issues if i["code"] == "bad_node"]
        assert not bad, kind + " 被形状校验误伤：" + str(bad)


# ── 契约 4：执行核不再被喂垃圾（D490 起从「现场照片」升级成「修复证明」）──────
async def test_execution_core_rejects_dict_headers() -> None:
    """直接喂执行核（绕过场景引擎）时，dict headers 抛人话，不再拆成 `x: -`。

    本条原本是**现状留证**：它断言的是洞（`core.py` 的 `p[0]/p[1]` 把 `"X-V"` 这个字符串
    按下标拆成 `x`=`-`），落地后照旧绿。D490 把执行核的读法换成 `pairs.pair_kv`（键值对
    权威的唯一读法，宽端取前两位、不足两位抛），洞没了 ⇒ 按本卡原话「真要改执行核，
    先删这条并写明理由」，改成断言新行为而不是删掉：现场照片可以擦，但擦掉之后得有人
    说「这里现在立着的是什么」，否则下一次重构又把 `pair_kv` 换回 `(p[0], p[1])` 时，
    没有任何东西会红。

    抛 `ValueError` 是终点口径：调用方（`api_test/services` 的两处 except ValueError）
    把它折成 422 人话，不落裸 500；宁抛不装的 D157 纪律同 form 垃圾 body 那一路。
    """
    import httpx

    seen: list = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append(req)
        return httpx.Response(200, content=b"{}",
                              headers={"content-type": "application/json"})

    with pytest.raises(ValueError, match="至少要有名和值两位"):
        await core.run_api(
            {"method": "POST", "url": "http://svc/t", "headers": {"X-V": "R"},
             "body": {"type": "none"}}, variables={}, transport=httpx.MockTransport(handler))
    assert not seen, "抛之前已经把请求发出去了 ⇒ 洞换了形状（先发出再报错更坏）"


# ── 契约 5+6：跨端必填词表相等（反扩展腿）+ 分母门 ───────────────────────────
def _py_config_words() -> set[str]:
    import ast

    tree = ast.parse(PY_SRC)
    fn = next(n for n in tree.body
              if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
              and n.name == "_required_config")
    out: set[str] = set()
    for node in ast.walk(fn):
        if (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)
                and node.func.attr == "append" and node.args):
            for part in ast.walk(node.args[0]):
                if (isinstance(part, ast.Constant) and isinstance(part.value, str)
                        and part.value.startswith("config.")):
                    out.add(part.value)
    return out


def _ts_config_words() -> set[str]:
    i = TS_SRC.index("function requiredConfig(")
    block = TS_SRC[i:TS_SRC.index("\nfunction ", i + 10)]
    block = re.sub(r"/\*.*?\*/", "", block, flags=re.S)
    block = re.sub(r"//[^\n]*", "", block)          # 注释里的字符串不是词表
    return {m for m in re.findall(r'push\(\s*"((?:[^"\\]|\\.)*)"', block)
            if m.startswith("config.")}


def test_required_config_wordlist_parity() -> None:
    """两份手抄的必填项文案必须逐字相等（反扩展腿：今天相等 ⇒ 绿，改一端 ⇒ 红）。"""
    a, b = _py_config_words(), _ts_config_words()
    # 分母门：空集与空集相等是假绿（解析锚点早就失效了）
    assert len(a) >= 10, "后端只解析到 " + str(len(a)) + " 条 config.* 文案（测绘时 13）" \
                         " ⇒ 锚点/形状变了，本门覆盖面已缩水"
    assert b, "前端解析到 0 条 ⇒ 锚点失效"
    assert a == b, ("graph.py:_required_config 与 graphOps.ts:requiredConfig 漂移："
                    + "仅后端 " + str(sorted(a - b)) + " / 仅前端 " + str(sorted(b - a))
                    + " ⇒ 后果是画布不报错、点保存才吃 422（§210.12.2）")


def test_positive_control_parity_leg_has_teeth() -> None:
    """阳性对照：给一侧凭空加一条，相等判据必须给出差集。

    反扩展腿基线绿，所以它的牙只能这样量——否则「13 == 13」与「尺子坏了」读起来一样。
    """
    a = _py_config_words()
    assert len(a) >= 10
    assert (a | {"config.只有后端有的假条目"}) != _ts_config_words()
    assert (a - {next(iter(a))}) != _ts_config_words(), "少一条也必须判不等（窄尺不是宽尺）"
