"""D379 判据刀：键值对词表只有一份，宽度按端显式声明，且「写入层放行 ⇔ 执行层用得上」。

裁定依据 = 台账 §210.15.1（收盘七十），它覆盖了 §210.13.3 里「宽窄未定」的说法：
**performance 不许放宽到 4 元**。写本卡时的理由是它的执行层 `performance/services.py:163`
写死 `if len(h) == 2`——写入层一旦放行四元，四元头会静默消失而压测照跑，那正是 D378 登记的
洞的形状（填了、被丢掉、结果照报成功）。所以「窄」与它的执行层一致，窄不是 bug；真正的洞是
**两份手抄 + 没有任何东西钉过**。
（D490 更新：那条执行层的 `len(h) == 2` 已经没了——四个发送口统一改走 `pairs.pair_kv` 取前两位。
本卡的裁定不变，但理由从「读侧会用不上」变成「perf 的词表只承诺名与值」。W2 的判据是
**行为**（写入层放行 ⇒ 执行层真产出），所以它不依赖那条已经不存在的写法，照旧成立。）

【钉的八条】
W1 **词表只有一份**（静态，基线红 = 当下缺陷）：两份 `check_pairs` 的函数体必须是薄包装，
   不许自己判宽度。判据用 AST，不用文本 grep：文本 grep 会被「注释里写着 len」骗红、
   被「把判断改名成 _w()」骗绿。
W2 **performance 端 写入层放行 ⊆ 执行层用得上**（护栏，基线绿）：写入层放行的每个形状，
   执行层必须真的产出头；写入层拒的形状不参与（它到不了执行层）。这条才是防未来有人放宽的牙。
W3 **api_test 端 同上**（护栏，基线绿）：4 元在这里合法，而 `execution/core.py:63/:65`
   取前两位 ⇒ 用得着 ⇒ 绿。与 W2 的差别就是「宽度按端声明」的内容本身。
W4 **棘轮表**（护栏，基线绿）：把今天两端的「接受 / 拒绝」判定逐形状抄死。它的用处只有一个：
   我把词表并进 `app/shared/pairs.py` 时，任何一个端的任何一个形状的判定悄悄变了，它当场红。
   它**不证明**今天的判定是对的（那是 W2/W3 的活），只证明「重构没改语义」。
W6 **422 文案棘轮**（护栏，基线绿）：逐形状钉死拒绝时抛出的那句话。位置对齐用**下标**、
   不用 `repr(shape)` 当键——第一版用键，那条描述 501 字的形状因 repr 太长从没匹配上、被静默跳过，
   是 W7 的分母门抓出来的（15:16:19），不是我看出来的。表分 NOW / AFTER 两份：AFTER 就是
   「我改完词表之后文案该长什么样」的承诺，差几条由 W7 数着（恰好 4 条）。
W7 **分母门**（护栏，基线绿）：形状表非空、两端判定确有差异、两张文案表与形状表同长且
   放行/拒绝一致、且 NOW→AFTER 恰好差 4 条。
W8 **每个调用点都声明宽度**（护栏，基线绿）：静态扫全 `app/`，调用了 `pairs.py` 里带
   `allow_meta` 的函数却没写这个关键字的，逐个点名。运行时那个强制关键字参数只在**代码被执行到**
   时才抛 ⇒ 覆盖面按「哪条路径跑过」算，不是按「有没有这种调用」算，所以必须有静态这一刀。

【基线（量于 `.tmp/d379_pre/baseline11.log`：15:31:30，rc=1，`2 failed, 15 passed`）】
红 = W1 的两个参数（两份手抄都自己判宽度 ⇒ 这就是本卡登记的洞），其余 15 条绿。
共 17 条 = W1 两条参数 + W2 + W3 + W4 九条参数 + W6 两条参数 + W7 + W8。
判绿判据 = 17 条全绿（= 补丁落地后）。**本文件与两份 schemas 的薄包装必须同批落地**，
否则下一轮门禁 ① 白红 2 条。门禁 ② 也在这份文件上跑（落地后它在 `backend/tests/`）：
15:26:32 实测 ruff rc=0，且同一文件在 15:25:49 报过 5 条（I001 / UP031×3 / B905）——
那次 5→0 就是尺子的阳性对照。

【落地回执（18:30:14 落盘 / 18:30:20 实测 `17 passed`）】`api_test/schemas.py` 39266 -> 39535 B
（+269）/ md5 db5422602974 -> 9b53554f69f9；`performance/schemas.py` 7960 -> 8749 B（+789）/
md5 79620a3f6bb9 -> 5aa3310804b8；`web/src/api/performance.ts` 5420 -> 5710 B（+290）/ md5
b652d7febb21 -> b5ab69252b85；三份都保持**纯 CRLF**（盘上工作副本，见 D375）。

【怎么跑】顶层 `from app.modules... import` ⇒ `app` 必须在 `sys.path` 上。落地前在 `.tmp/` 量
基线时，从仓库根裸跑会 `ModuleNotFoundError: No module named 'app'`（rc=2，收集期就挂，读数只有
`1 error`），当时要么在 `backend/` 下跑、要么带 `PYTHONPATH=backend`。现在文件在 `backend/tests/`，
`conftest.py` 接管路径，这条约束消失——**它从来只是跑法，不是文件里的洞**，别为了「裸跑能过」去改
`sys.path`（那等于把测试的导入路径权威从项目挪到自己兜里）。

【W6 口径方向怎么判（18:28:07 实测修正）】原先写 `PAIRS_LANDED = PAIRS_PY.exists()`，注释里那句
「pairs.py 的存在与否就是 D379 落地与否的事实本身」是**假的**：那本权威由 **D378** 新建。D378
一落地，W6 就去比 `WHY_AFTER`，而两份 `check_pairs` 还是手抄 ⇒ 两端凭空红；连带彩排 P0 与
P2/P3/P4 的「新红集」一起偏（基线已红的腿在增量里看不见）。改成 `LAND[端]` = 该端 schema 里
出现 `pair_problems(it, allow_meta=` —— 这个标记只能来自本卡载荷的函数体（权威自己不会调自己，
`graph.py` 那处传的是 `item`、也不在这两个文件里），且**按端各判各的**：只落一端时另一端不翻。
W6 里那三条 `_pairs_decl_count` 对照是时间不变的（落地前后都成立），钉的就是这条判据本身。
W8 仍用 `PAIRS_PY.exists()`：那里的分母本就是权威本身，权威不在盘上就没有可扫的导出名——
两个判据长得不一样是**应该**的，别再合并成一个。

【彩排（`.tmp/mut_d379.py`，15:31:26 rc=0，问题 0 条）】变异载荷一律用**另一端的真词表**，
不用我重写的校验器，所以「红」证的是门能抓住盘上真实存在的另一种宽度口径：
P1 W1 可满足性 = 把 performance 的 `check_pairs` 换成 AST 合成的薄包装（只写 `.tmp/`）⇒ W1
   转绿；阳性对照「import 了但没调用」⇒ 如期红（否则 W1 其实只是在数 import 语句）。
P2 `perf_check := api_check` ⇒ 新红 = {W2, W4, W6[performance], W7}；
P3 `api_check := perf_check` ⇒ 新红 = {W3, W4, W6[api_test], W7}。
   判定按**相对基线的新红集**（W1 基线就红，拿总红集比「只许红 W2」会把合法变异判成偏差）。
   期望集是**推出来的**（宽度一变，判定维与文案维都会动），不是抄实际读数。
   P3 第一版就是这里抓出 W3 是假腿的：它的分母从 `SHAPES` 表捞、断言只碰执行核 ⇒ 收窄写入层
   它照样绿。修法见 W3 的 docstring —— 分母必须来自被测代码，不能来自我的表。
P4 只改文案不改判定（给 ValueError 的话加尾巴）⇒ 新红 = **只有那一端的 W6**。这条是 W6
   独立存在的理由：P2/P3 里 W6 与 W2/W4 同红，那两格分不开「判定」与「文案」两个维度。
P5 W8 有牙 = 拿两个驱动器的**落地后源码**（`import patch_d378` / `patch_d379.patched_sources()`，
   不重抄）扫三个调用点 ⇒ 每个标签 decl==call；摘掉 perf 那一处的 `allow_meta` ⇒ 该标签落到
   decl<call；阳性对照「只 import 不调用」⇒ 该标签整个从结果里消失。
   18:30:05 起 P5 的载荷**读盘**：pairs.py 与 graph.py 都由 D378 落到了盘上，所以分母取盘上真货，
   并断言它与 `patch_d378.SHARED_SRC` 逐字相等（不等 ⇒ 权威在落地后被人动过，彩排的是旧词表）。
   落地前这一格只能拿内存源码量，理由（「门不许假设未落地的代码在盘上」）当时成立、现在过期。
   15:28:51 这一格还顺手把我自己的一个假前提打掉了：我断言「graph.py 用的是 `pairs.x()` 全限定
   写法」，实测 `quals=[]`——`patch_d378.py:44/:77` 写的是裸名 import + 裸名调用。断言撤成打印。

【前置】D378 先落盘：`app/shared/pairs.py` 由 D378 新建（**已带** `allow_meta` 强制关键字），
本卡的 W1 薄包装目标模块就是它；场景侧调用点的宽度声明也由 D378 自己写完 ⇒ D379 只剩
两份 schemas + 一处 TS 注释（收窄过程见 `.tmp/patch_d379.py` 的模块 docstring）。

【不证明什么】不证明 `scenario` 侧的 422（它没有写入层校验，config 是自由 JSON，那一面由
D378 的 `graph.validate` 挂 `bad_node` 负责）；不证明前端 `string[][]`
（`web/src/api/performance.ts:20/:91` 与 performance 后端同窄，UI 只有 `Key: Value` 文本域）；
不证明 422 文案在**前端**怎么渲染（W6 钉的是后端抛出的那句话本身）；
不证明 `pairs.py` 之外的共享权威也有同样的「逐调用点声明」纪律（W8 的分母只来自 pairs.py）。
"""
from __future__ import annotations

import ast
import pathlib

import pytest

BACKEND = pathlib.Path(__file__).resolve().parents[2] / "backend"
API_SCHEMA = BACKEND / "app" / "modules" / "api_test" / "schemas.py"
PERF_SCHEMA = BACKEND / "app" / "modules" / "performance" / "schemas.py"
PAIRS_PY = BACKEND / "app" / "shared" / "pairs.py"

from app.modules.api_test.schemas import check_pairs as api_check  # noqa: E402
from app.modules.execution.core import _build_kwargs as api_exec  # noqa: E402
from app.modules.performance.schemas import check_pairs as perf_check  # noqa: E402
from app.modules.performance.services import _build_request_kwargs as perf_exec  # noqa: E402
from app.shared.pairs import pair_enabled  # noqa: E402

# 形状表：每条 = (形状, api_test 端今天的判定, performance 端今天的判定)。
# 判定写 "accept" / "reject"，W4 直接按它断言 ⇒ 表本身就是棘轮，注释里的理由不参与判定。
# 【D491 重基线】词表加了第五位「启用开关」⇒ 尾部新增 5 格（关 / 开 / 第五位非 1·0 / 五项含
# int / 六元）。这不是"顺手加覆盖"，而是**口径变了就必须重抄棘轮**：留着旧表，W4 会在
# 新形状上零覆盖，而"新增一档宽度"正是最容易只改权威、忘了改某一端的那一类改动。
SHAPES: list[tuple[list, str, str]] = [
    (["X-A", "1"], "accept", "accept"),
    (["X-A", "1", "1", "分页时带上"], "accept", "reject"),      # D288 的四元：api 宽、perf 窄
    (["X-A", "1", "0", ""], "accept", "reject"),
    (["X-A", "1", "9", "x"], "reject", "reject"),               # 第三位不是 1/0
    (["X-A", "1", "1", "长" * 501], "reject", "reject"),        # 描述超 500
    (["X-A"], "reject", "reject"),
    (["X-A", "1", "1"], "reject", "reject"),                    # 三元不存在于词表
    (["X-A", 5], "reject", "reject"),                           # 非 str
    (["", "1"], "accept", "accept"),                            # 空头名：两端都不管（口径见注释）
    (["X-A", "1", "1", "描述", "0"], "accept", "reject"),       # D491 第五位 = 关掉
    (["X-A", "1", "1", "描述", "1"], "accept", "reject"),       # 第五位 = 显式启用（与四元同义）
    (["X-A", "1", "1", "描述", "x"], "reject", "reject"),       # 第五位不是 1/0
    (["X-A", 5, "1", "描述", "0"], "reject", "reject"),         # 五元里的非 str
    (["X-A", "1", "1", "描述", "0", "多余"], "reject", "reject"),  # 六元：词表没有第六位
]


def _accepted(fn, shape: list) -> bool:
    """写入层是否放行（pydantic 之外的这一层只管形状，所以裸调就是它的全部语义）。"""
    try:
        fn([shape])
        return True
    except ValueError:
        return False


class _Case:
    """给 `perf_exec` 的最小替身：它只读 `.headers` 与 `.body`（`services.py:162-166`）。"""

    def __init__(self, headers: list) -> None:
        self.headers = headers
        self.body = {"type": "none", "content": None}


def _src(path: pathlib.Path) -> str:
    """读源码给 AST 用：一律 utf-8-sig。

    `backend/app/modules/api_test/services.py` 与 `functional/services.py` 在 HEAD 里就带 BOM
    （15:18:16 实测 `git cat-file -p HEAD:<f> | head -c 3` = efbbbf，D369/#44 登记的那条）。
    用 "utf-8" 读它们，`ast.parse` 会因 U+FEFF 抛 SyntaxError ⇒ 整仓扫描会在**别人**的文件上崩掉，
    而我这条腿只该关心调用点。sig 只是剥 BOM，不改内容语义。
    """
    return path.read_bytes().decode("utf-8-sig")


def _func(src: str, name: str) -> ast.FunctionDef:
    tree = ast.parse(src)
    for n in tree.body:
        if isinstance(n, ast.FunctionDef) and n.name == name:
            return n
    raise AssertionError(f"找不到函数 {name} ⇒ 被测形状搬家，覆盖面要重定，不许判绿")


# ── W1 ───────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("path", [API_SCHEMA, PERF_SCHEMA], ids=["api_test", "performance"])
def test_w1_pairs_vocabulary_is_not_hand_copied(path: pathlib.Path) -> None:
    """`check_pairs` 必须是薄包装：真正调用共享权威，且函数体里不许自己判宽度。

    两条判据都是 AST 级，不用文本 grep：文本 grep 会被「注释里写着 len」骗红、被「把判断改名」骗绿。
    - **必须调用**从 `app.shared.pairs` import 进来的名字。为什么不是「文件里 import 过就行」：
      那样一份**没用上的 import** 就能把这条做绿，而词表照旧是两份。
    - 函数体里不许出现 `len(...)`。为什么不数常量 2/4：常量会出现在**报错文案**里
      （`"实际 2 位"`），那是文案不是判断；`len` 这个名字被用了才说明宽度在这儿算。
    - 允许 `raise`：pydantic 的校验器必须抛，禁 raise 会让这条**永不可满足**＝死门
      （可满足性由 `.tmp/mut_d379.py` 的 P1 腿当场验，不靠我口头保证）。
    """
    src = _src(path)
    tree = ast.parse(src)
    shared = {a.asname or a.name for n in tree.body if isinstance(n, ast.ImportFrom)
              and n.module == "app.shared.pairs" for a in n.names}
    fn = _func(src, "check_pairs")
    called = {n.func.id for n in ast.walk(fn)
              if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)}
    lens = [n for n in ast.walk(fn)
            if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id == "len"]
    assert shared & called and not lens, (
        path.name + " 的 check_pairs 仍是手抄：调用了共享权威=" + str(sorted(shared & called))
        + "（本文件从 app.shared.pairs import 了 " + str(sorted(shared)) + "）"
        + " 函数体内 len()=" + str(len(lens)) + " 处 ⇒ 词表还是两份，宽度改一端另一端不知道")


# ── W2 / W3 ──────────────────────────────────────────────────────────────────
def test_w2_performance_write_width_matches_its_executor() -> None:
    """performance：写入层放行的每个形状，执行层必须真的产出头（不许「放行但丢掉」）。

    这条腿的形状是 D378 那个洞的形状：写入层若比执行层实际消费的宽度宽，用户填了就等于没填
    而结果照报成功。判据是**行为**而不是「源码里有没有 len==2」——D490 把四个发送口的读法
    统一成 `pairs.pair_kv`（宽端取前两位）之后，那条写法不存在了，但这条腿照旧量同一件事。
    """
    widened: list[list] = []
    for shape, _api, _perf in SHAPES:
        if _accepted(perf_check, shape):
            got = perf_exec(_Case([shape])).get("headers")
            assert got and shape[0] in got, (
                "写入层放行但执行层丢弃 " + repr(shape) + " -> " + repr(got)
                + " ⇒ 写入层比 perf 执行层实际消费的宽度宽，复刻 D378")
        else:
            widened.append(shape)
    assert widened, "performance 一个形状都不拒 ⇒ 写入层已放宽成无校验，W2 失去意义"


def test_w3_api_test_write_width_matches_its_executor() -> None:
    """api_test：4 元在这里是**合法**的（D288），执行层取前两位 ⇒ 用得着 ⇒ 必须产出头。

    与 W2 同构：先问**写入层**（`api_check`，从码量）放行哪些形状，再问执行层是否真产出。
    这条腿的第一版是假腿，两个原因都记在这里以免再犯：
    ① 分母从 `SHAPES` 表里捞（`a == "accept"`）⇒ `assert four` 证的是「我表里写了四元」，
       不是「码放行四元」；把 `api_check` 换成 performance 的窄词表，这条照样绿
       （15:07:35 彩排 P3 实测新红集里没有 W3）。**分母必须来自被测代码，不能来自我的表。**
    ② 断言只碰 `api_exec`（执行核）而从不碰 `api_check` ⇒ 它对「写入层宽度」零覆盖面，
       实际是 `core.py:63-65` 的现状留证，挂在 W3 这个名字下会让人以为它守的是写入层。
    现在收窄写入层会让 `four_ok` 变空 ⇒ 这条以「D288 契约被收窄」的红法变红，红得有含义。
    """
    four_ok = [s for s, _a, _p in SHAPES if len(s) == 4 and _accepted(api_check, s)]
    assert four_ok, ("写入层不再放行四元 ⇒ D288 的参数元信息契约（[名,值,是否必填,描述]）被收窄，"
                     "前端参数表填的「描述」列会当场吃 422；若这是有意变更，"
                     "同步改 `SHAPES` 表与本腿，别删断言")
    for shape in four_ok:
        kw = api_exec({"headers": [shape], "params": []})
        assert kw.get("headers") == [(shape[0], shape[1])], (
            "四元 " + repr(shape) + " 被执行层读成 " + repr(kw.get("headers")))
    # 【D491】写侧放行 ≠ 一定发得出：第五位关掉的行**就该**没输出（关掉 = 这次请求里不存在）。
    # 所以这里按开关分两问，而不是简单 `continue` 跳过——跳过会让"关掉的行照发"这个洞变绿，
    # 而它和 D378 的"填了被丢"是同一族里的另一半。开关的判定用权威 `pair_enabled` 现算，
    # 不从我这张表里捞（W3 第一版的错就是把自己的表当分母）。
    for shape, _a, _p in SHAPES:
        if not _accepted(api_check, shape):
            continue
        out = api_exec({"headers": [shape]}).get("headers")
        if pair_enabled(shape):
            assert out, "写入层放行且启用，但执行层无输出：" + repr(shape)
        else:
            assert not out, "关掉的行仍然发出：" + repr(shape) + " -> " + repr(out)


# ── W4 ───────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("shape,api,perf", [pytest.param(s, a, p, id=f"api={a}/perf={p}")
                                            for s, a, p in SHAPES])
def test_w4_accept_reject_is_pinned(shape: list, api: str, perf: str) -> None:
    """棘轮：今天的判定逐形状抄死。重构（并词表）之后必须一模一样。"""
    assert ("accept" if _accepted(api_check, shape) else "reject") == api, \
        "api_test 端形状判定漂了：" + repr(shape)
    assert ("accept" if _accepted(perf_check, shape) else "reject") == perf, \
        "performance 端形状判定漂了：" + repr(shape)


# ── W6 ───────────────────────────────────────────────────────────────────────
# 拒因文案：与 `SHAPES` **同序同长**的列，None = 该端放行（不参与判定）。
# 为什么按位置而不是按形状内容做键：我第一版用 `repr(shape)` 当键，把 `"长" * 501` 写成了
# 字面量 `'["X-A", "1", "1", "长" * 501]'` ⇒ 键永远匹配不上，而 W6 会因为「查不到就不判」
# 静默漏掉那一个形状。是 W7 的分母门在 15:16:19 把它抓红的（不是我看出来的）。
# `SHAPES` 本来就是按位置带三列（形状 / api 判定 / perf 判定），再加一列同构，
# 且长度门（W7）让「加了形状忘了加文案」当场红，而不是悄悄少测一个。
_WIDE = ('键值对必须是 ["key","value"] 或 ["key","value","1|0","描述"] '
         '或 ["key","value","1|0","描述","1|0"] 形式')
_NARROW = '键值对必须是 ["key","value"] 形式'
_STR_INT = "每一项必须是字符串，实际含 int"
# D491 第五位（启用开关）非 1/0 的拒因，与权威 `pair_problems` 现拼的那句逐字相同。
_ENABLE_BAD = '键值对第五位（启用开关）必须是 "1" 或 "0"，实际是 \'x\''

# 盘上今天（15:14:26 现量：api_test/schemas.py:27/:29/:31 与 performance/schemas.py:28）
# 【D491 重基线】SHAPES 尾部加了 5 格（第五位关 / 第五位开 / 第五位非1·0 / 五元里的非str / 六元），
# 两张文案表必须同步加 5 格，否则 W6/W7 的长度门当场红。这 5 格在 NOW 与 AFTER 里**逐字相同**：
# 它们既不存在于 D379 并词表**之前**（那时没有第五位），也不是并词表改掉的那 4 条文案之一；
# 两端都已落地薄包装 ⇒ 盘上现产的就是下面这几句。所以新格 NOW=AFTER，把 W7 的 `changed==4`
# 守住（并词表改掉的仍是旧 9 格里的那 4 条，D491 一格都没动）。api 端 index12 报 _STR_INT 不报
# 启用句：权威先查「每项须 str」再查第五位，五元里混 int 时宽度合法但 str 先红。
WHY_NOW: dict[str, list[str | None]] = {
    # 顺序严格对应 SHAPES：2元 / 4元合法 / 4元空描述 / 第三位非1·0 / 描述超500 / 1元 / 3元 / 非str / 空头名
    # ／ 第五位关 / 第五位开 / 第五位非1·0 / 五元非str / 六元
    "api_test": [None, None, None, '键值对第三位（必填）必须是 "1" 或 "0"',
                 "参数描述最长 500 字", _WIDE, _WIDE, _WIDE, None,
                 None, None, _ENABLE_BAD, _STR_INT, _WIDE],
    "performance": [None, _NARROW, _NARROW, _NARROW, _NARROW,
                    _NARROW, _NARROW, _NARROW, None,
                    _NARROW, _NARROW, _NARROW, _NARROW, _NARROW],
}

# D379 并词表**之后**（预期）。变的是 4 条，两端各占：
#   api 端 3 条：
#     1. 第三位：追加「实际是 '9'」——同一个洞，报出实际值才可诊断；
#     2. 描述超长：追加「实际 501 字」——同上；
#     3. 非 str：今天 `api_test/schemas.py:26` 把「宽度不对」与「含非 str」写进同一个 if，
#        于是 `["X-A", 5]` 报的是宽度句 ⇒ 用户以为是位数错。
#   perf 端 1 条：同一个 `or` 折叠在窄端也有（`performance/schemas.py:27`），所以它同样
#        从「宽度句」换成「每一项必须是字符串，实际含 int」。
# ⇒ 宽度句本身**两端一字不改**：共享权威按 `allow_meta` 现拼该端允许的宽度清单，
#   所以窄端不会看到「4 元也可以」这种误导性文案（这正是「不许把消息写死在权威里」的原因）。
# 数一数变几条不是洁癖：W7 用 `len(changed) == 4` 钉住它，改词表时动了第 5 条就当场红。
# 【D491 重基线】尾部 5 格同 WHY_NOW（见上）：新增形状不并词表，AFTER 照抄盘上现产文案。
WHY_AFTER: dict[str, list[str | None]] = {
    "api_test": [None, None, None, '键值对第三位（必填）必须是 "1" 或 "0"，实际是 \'9\'',
                 "参数描述最长 500 字，实际 501 字", _WIDE, _WIDE, _STR_INT, None,
                 None, None, _ENABLE_BAD, _STR_INT, _WIDE],
    "performance": [None, _NARROW, _NARROW, _NARROW, _NARROW,
                    _NARROW, _NARROW, _STR_INT, None,
                    _NARROW, _NARROW, _NARROW, _NARROW, _NARROW],
}

# 切换判据 = **这一端的 `check_pairs` 是否已改成薄包装**，按端各读各的盘。
# 【18:28:07 改：原判据是 `PAIRS_PY.exists()`，那是假的】
# 注释原本写着「pairs.py 的存在与否就是 D379 落地与否的事实本身」——这句话在 D378 落盘那一刻
# 就不成立了：`app/shared/pairs.py` 是 **D378** 新建的（见本文件【前置】段）。于是 D378 一落地，
# W6 就去比 `WHY_AFTER`，而两份 schemas 还是手抄 ⇒ 两端 W6 凭空转红。彩排实测（mut_d379
# 18:28:10）：P0 的 W6 两格红、P2/P3/P4 的「新红集」里 W6 全数缺席（基线已红 ⇒ 增量看不见），
# 五条问题同源。**一张卡片不许拿别人的交付物当自己的落地标记。**
# 现在的标记 `pair_problems(it, allow_meta=` 只能来自本卡载荷的函数体（`A_NEW`/`B_NEW`）：
# 共享权威自己不会调自己，`graph.py` 里那处写的是 `item` 不是 `it`、也不在这两个文件里。
# 按端分开的理由与 D378 的「宽度按字段定」同轴：将来若只落一端，另一端不该跟着翻。
# 这条判据同时是「变异彩排不受影响」的原因：彩排改的是 `m.perf_check` 这个模块属性，
# 不改盘 ⇒ 变异体永远拿基线那一侧的文案表比，正是想要的（变异只动判定，不动口径方向）。
_PAIRS_MARK = "pair_problems(it, allow_meta="


def _pairs_decl_count(src: str) -> int:
    """源码里「调共享权威且当场声明宽度」的出现次数（判据的唯一计数口径，只在这里算一次）。"""
    return src.count(_PAIRS_MARK)


def _end_landed(path: pathlib.Path) -> bool:
    return _pairs_decl_count(path.read_text(encoding="utf-8")) >= 1


LAND = {"api_test": _end_landed(API_SCHEMA), "performance": _end_landed(PERF_SCHEMA)}


def _rejected_message(fn, shape: list) -> str | None:
    try:
        fn([shape])
        return None
    except ValueError as e:
        return str(e)


@pytest.mark.parametrize("end", ["api_test", "performance"])
def test_w6_rejection_wording_is_pinned(end: str) -> None:
    """422 的**人读文案**也进棘轮：并词表是一次受登记的文案变更，不是顺手改掉。

    为什么这条不是 W4 的重复（W4 已经逐形状钉了接受/拒绝）：W4 只看布尔，文案今天
    **零测试钉**（台账 §210.15.2，`test_d288_api_param_meta.py:61-62` 钉的是状态码与 code）。
    词表并进 `app/shared/pairs.py` 之后，报错句子由共享权威提供 ⇒ 一次改文案同时改掉两端，
    而其余腿全绿（彩排 P4 实测：只加文案尾巴 ⇒ 新红 = 仅该端 W6）。这条逼我把
    「改完长什么样」提前写下来（`WHY_AFTER`）。
    """
    fn = api_check if end == "api_test" else perf_check
    table = (WHY_AFTER if LAND[end] else WHY_NOW)[end]
    # 判据自己的阳性对照（时间不变，落地前后都成立）：口径方向只能由**调用点带宽度声明**翻，
    # 单纯 import 不算。这正是原判据翻车的机制——D378 让 pairs.py 落了盘，却没有在任何一端的
    # `check_pairs` 里留下这个标记，于是「权威在不在」与「这端改没改」在那一刻分离了。
    assert _pairs_decl_count("from app.shared.pairs import pair_problems\n"
                             "def check_pairs(it):\n    return pair_problems(it)\n") == 0, \
        "判据把 import 或无宽度声明的调用也算成已落地 ⇒ 会被别的批次误翻"
    assert _pairs_decl_count("def check_pairs(it):\n"
                             "    return pair_problems(it, allow_meta=False)\n") == 1, \
        "判数读不到真正的薄包装 ⇒ 落地后 W6 一直拿 WHY_NOW 比，棘轮失效"
    if PAIRS_PY.exists():
        assert _pairs_decl_count(PAIRS_PY.read_text(encoding="utf-8")) == 0, \
            "共享权威自己写出了调用点标记 ⇒ 判据会被 D378 的交付物满足，换标记"
    assert len(table) == len(SHAPES), (
        end + " 文案表 " + str(len(table)) + " 条 vs 形状表 " + str(len(SHAPES))
        + " 条 ⇒ 按位置对齐已经失效，逐条判定不可信")
    checked = 0
    for idx, (shape, _a, _p) in enumerate(SHAPES):
        got = _rejected_message(fn, shape)
        want = table[idx]
        assert (got is None) == (want is None), (
            end + " 第 " + str(idx) + " 个形状 " + repr(shape)[:40]
            + " 放行与文案表不一致：盘上文案 " + repr(got) + " / 表里 " + repr(want))
        if got is None:
            continue
        checked += 1
        assert got == want, (
            end + " 第 " + str(idx) + " 个形状 " + repr(shape)[:40] + " 的文案漂了："
            + "本端 check_pairs 已落地=" + str(LAND[end]) + " ⇒ 对照 "
            + ("WHY_AFTER" if LAND[end] else "WHY_NOW")
            + "；盘上 " + repr(got) + " != 表里 " + repr(want))
    assert checked >= 4, end + " 只核了 " + str(checked) + " 条文案 ⇒ 分母塌了，本腿会真空变绿"


# ── W7 ───────────────────────────────────────────────────────────────────────
def test_w7_denominators_are_non_empty() -> None:
    assert len(SHAPES) >= 8, "形状表只剩 " + str(len(SHAPES)) + " 条 ⇒ 分母塌了，W4 会真空变绿"
    assert sum(1 for _s, a, _p in SHAPES if a != _p) >= 1, "两端判定完全相同 ⇒ 漂移消失或表被抹平"
    for end, fn in (("api_test", api_check), ("performance", perf_check)):
        for name, table in (("NOW", WHY_NOW[end]), ("AFTER", WHY_AFTER[end])):
            assert len(table) == len(SHAPES), (
                end + " 的 WHY_" + name + " 与形状表不同长 ⇒ 有形状的文案从没被核过")
        rejected = [_rejected_message(fn, s) is not None for s, _a, _p in SHAPES]
        assert rejected == [w is not None for w in WHY_NOW[end]] == [
            w is not None for w in WHY_AFTER[end]], (
            end + " 放行/拒绝与两张文案表不符 ⇒ W6 的分母是假的")
    # 两张表必须真的只差我声明的那 4 条（api 3 + perf 1）。若差 0 条，AFTER 是 NOW 的副本 ⇒ 白写；
    # 若差 >4 条，说明我改词表时动了没打算动的文案。
    # `strict=True` 不是装饰：上面 :284 已经断过同长，所以它今天不可能触发——正因如此才写 True，
    # 万一将来有人把同长断言删了，这里会报 ValueError 而不是静默按短的截断。
    changed = [(e, i) for e in ("api_test", "performance")
               for i, (a, b) in enumerate(zip(WHY_NOW[e], WHY_AFTER[e], strict=True)) if a != b]
    assert len(changed) == 4, (
        "并词表预期只改 4 条文案（api 端：第三位加实际值、描述加实际值、非 str 分开报；"
        "perf 端：非 str 分开报），实差 " + str(len(changed)) + " 条：" + str(changed))
    print("W7：并词表将改掉的文案位置 " + str(changed))
    for p in (API_SCHEMA, PERF_SCHEMA):
        assert p.exists(), p.name + " 读不到 ⇒ 尺子没在读东西"
        _func(_src(p), "check_pairs")


# ── W8 ───────────────────────────────────────────────────────────────────────
def _alias_map(tree: ast.AST) -> dict[str, str]:
    """本文件里「本地名字 -> `app.shared.pairs` 的导出名」；模块本身用哨兵 `@module`。"""
    alias: dict[str, str] = {}
    for imp in ast.walk(tree):
        if isinstance(imp, ast.ImportFrom) and imp.module == "app.shared.pairs":
            for a in imp.names:
                alias[a.asname or a.name] = a.name
        elif isinstance(imp, ast.ImportFrom) and imp.module == "app.shared":
            for a in imp.names:
                if a.name == "pairs":
                    alias[a.asname or a.name] = "@module"
    return alias


def _scan_tree(tree: ast.AST, exported: set[str]) -> tuple[dict[str, int], dict[str, int], bool]:
    """一棵树里的三件事：每个导出名的「声明了 allow_meta 的调用次数」「总调用次数」、有无全限定写法。

    为什么是**次数**而不是集合：用集合的话，「这个导出名有人声明了宽度」是按名字成立的——
    三处调用点漏掉一处，名字仍在集合里，读数一点没变。`call_n` 与 `decl_n` 逐名比大小，
    漏的那一处才看得见（`MEMORY` 收盘七一规则 113 的判别问句：把被测对象换成一个明显不同的
    实现，这条断言会不会变读数）。腿名写的是「每个调用点都声明」，断言就得真的按调用点算。

    两种引用写法都要认。15:28:51 实测：**今天**三处调用点全是裸名写法（`patch_d378.py:44` 与
    D379 的两个包装都 `from app.shared.pairs import pair_problems`），`pairs.pair_problems(...)`
    这种全限定写法盘上一处都没有。仍然要认它，因为它是这条路径上最自然的第二种写法
    （`from app.shared import pairs` 在别处是合法 import，门禁 ④ 也拦不住）——今天零覆盖面的
    分支不等于不会有人写；它由 `_FIX_QUALIFIED` 这个 fixture 钉着，不靠盘上的量。
    只看其中一种会把另一类调用点整类漏掉——那正是本腿要防的「覆盖面小于结论覆盖面」。
    """
    alias = _alias_map(tree)
    decl_n: dict[str, int] = {}
    call_n: dict[str, int] = {}
    qualified = False
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        f = node.func
        target = None
        if isinstance(f, ast.Name):
            target = alias.get(f.id)
        elif isinstance(f, ast.Attribute) and isinstance(f.value, ast.Name) \
                and alias.get(f.value.id) == "@module":
            target, qualified = f.attr, True
        if target in exported:
            call_n[target] = call_n.get(target, 0) + 1
            if any(k.arg == "allow_meta" for k in node.keywords):
                decl_n[target] = decl_n.get(target, 0) + 1
    return decl_n, call_n, qualified


def _scan_sources(exported: set[str], items):
    """扫「(标签, 源码)」序列：标签 -> (声明次数表, 调用次数表)，外加用过全限定写法的标签集合。

    判定逻辑放这里而不是埋在 rglob 里，是为了让 `.tmp/mut_d379.py` 能拿**内存里的补丁后源码**
    量它的牙：盘上没有 pairs.py 的时候，也能证明「摘掉一处 allow_meta ⇒ 那个标签的
    decl_n 比 call_n 少 1」。
    """
    per_label: dict[str, tuple[dict[str, int], dict[str, int]]] = {}
    quals: set[str] = set()
    for label, source in items:
        decl_n, call_n, qualified = _scan_tree(ast.parse(source), exported)
        if qualified:
            quals.add(label)
        if decl_n or call_n:
            per_label[label] = (decl_n, call_n)
    return per_label, quals


def _app_sources():
    """盘上 `app/` 的全部源码，`pairs.py` 本身除外（它是权威，不是调用点）。

    标签用**相对 app/ 的路径**而不是 `py.name`：`app/modules/api_test/schemas.py` 与
    `app/modules/performance/schemas.py` 同名，用 basename 会让两个文件的计数并进同一个标签 ⇒
    「哪个文件漏了声明」报出来的是错的归属（覆盖面看着够，归属是假的）。
    """
    for py in sorted((BACKEND / "app").rglob("*.py")):
        if py.name != "pairs.py":
            yield str(py.relative_to(BACKEND / "app")).replace("\\", "/"), _src(py)


def _scan_app(exported: set[str]):
    return _scan_sources(exported, _app_sources())


def _width_funcs_from_source(source: str) -> set[str]:
    """`pairs.py` 里「带强制关键字 `allow_meta` 的模块级函数」的名字。

    为什么不用「pairs.py 的全部导出名」：那会把 `MAX_PAIR_LEN` / `DESC_LIMIT` / `_SHAPE_*`
    这些**常量**也算进来，而常量永远不可能「被调用且声明宽度」⇒ 落地那一刻本腿必红，
    而这个红跟任何真实的洞都没关系（分母里混进了不可能满足的元素 = 永真式反面的永假式）。
    为什么也不写死 `{"pair_problems"}`：那是把我的记忆当分母（W3 那个老错）——将来权威再加一个
    带宽度的函数，写死的表不会跟着长。现在分母由代码本身决定：谁要求声明宽度，谁就进分母。
    """
    out: set[str] = set()
    for n in ast.parse(source).body:
        if not isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        if any(a.arg == "allow_meta" for a in n.args.kwonlyargs):
            out.add(n.name)
    return out


def _width_funcs(pairs_py: pathlib.Path) -> set[str]:
    if not pairs_py.exists():
        return set()
    return _width_funcs_from_source(_src(pairs_py))


# `_FIX_PAIRS_SRC`：权威自己的三种形状，用来量 `_width_funcs` 有没有牙。
# 常量不算分母成员；没有 allow_meta 的函数也不算（它不要求声明宽度，禁它就是无中生有）。
_FIX_PAIRS_SRC = (
    "MAX_PAIR_LEN = 4\n"
    "DESC_LIMIT = 500\n"
    "def pair_problems(item, *, allow_meta):\n    return []\n"
    "def is_shape(item):\n    return True\n"
)


# 扫描器的正/负样本：不依赖盘上有几个调用点，D378 落没落地都能量出扫描器有没有牙。
_FIX_QUALIFIED = ("from app.shared import pairs\n"
                  "def f(x):\n    return pairs.pair_problems(x, allow_meta=False)\n")
_FIX_PLAIN = ("from app.shared.pairs import pair_problems\n"
              "def f(x):\n    return pair_problems(x, allow_meta=True)\n")
_FIX_FORGOT = ("from app.shared.pairs import pair_problems\n"
               "def f(x):\n    return pair_problems(x)\n")
_FIX_ALIAS = ("from app.shared.pairs import pair_problems as pp\n"
              "def f(x):\n    return pp(x)\n")
# `_FIX_MIXED`：同一个文件里一处声明、一处漏。这是「按名字判」与「按调用点判」唯一的分水岭——
# 前四个 fixture 两种写法给出同样读数，所以它们证不了这条腿真的在数调用点。
_FIX_MIXED = ("from app.shared.pairs import pair_problems\n"
              "def f(x):\n    return pair_problems(x, allow_meta=True)\n"
              "def g(x):\n    return pair_problems(x)\n")


def test_w8_every_call_site_declares_its_width() -> None:
    """`pair_problems` 的每个调用点必须显式写 `allow_meta=`——静态扫，不等运行时 `TypeError`。

    为什么运行时的强制关键字参数不够：`TypeError` 只在**那条代码真的被执行**时才抛。
    今天（D378 未落盘）确实一处调用都没有，所以「漏了会炸」这句承诺是空的；
    D379 落盘后有 3 处，但它们将来新增的那种调用点——只在某条异常路径里、门禁 ①
    本轮不 collect 的那条——可以一直不被执行、一直绿，直到某个用户踩到 500。
    那正是「注释里写着由 X 兜底」那一族的运行版：兜底是真的，覆盖面是零。

    为什么扫全仓而不是只数我自己知道的那几个文件：权威会被任何模块 import，
    把分母写在自己的表里就是 W3 那个老错。
    """
    # 扫描器自己的牙（五个 fixture，与盘上状态无关）。
    exp = {"pair_problems"}
    q_decl, q_call, q_flag = _scan_tree(ast.parse(_FIX_QUALIFIED), exp)
    p_decl, p_call, _ = _scan_tree(ast.parse(_FIX_PLAIN), exp)
    f_decl, f_call, _ = _scan_tree(ast.parse(_FIX_FORGOT), exp)
    a_decl, a_call, _ = _scan_tree(ast.parse(_FIX_ALIAS), exp)
    m_decl, m_call, _ = _scan_tree(ast.parse(_FIX_MIXED), exp)
    assert q_decl == {"pair_problems": 1} and q_flag and q_call == {"pair_problems": 1}, \
        "扫描器认不出 `pairs.pair_problems(..., allow_meta=…)`"
    assert p_decl == {"pair_problems": 1} and p_call == {"pair_problems": 1}, \
        "扫描器认不出 `from … import pair_problems` + 关键字调用"
    assert f_decl == {} and f_call == {"pair_problems": 1}, \
        "漏写 allow_meta 的调用必须落在「调用但未声明」里（现在 decl 非空 ⇒ 尺子是宽的）"
    assert a_decl == {} and a_call == {"pair_problems": 1}, \
        "import 改名后漏写 allow_meta 同样要算成未声明"
    # 这条是「按调用点算」的证据：声明 1 次、调用 2 次 ⇒ 名字仍「有人声明」，但缺口必须可见。
    assert m_decl == {"pair_problems": 1} and m_call == {"pair_problems": 2}, \
        (f"混合 fixture 读数 decl={m_decl} call={m_call}（应为 1/2）⇒ 扫描器按名字而不是按调用点算，"
         + "同文件漏一处会被另一处盖掉")

    # 分母本身的牙：`_width_funcs` 只把「要求声明宽度的函数」算进来，常量与普通函数都不算。
    wf = _width_funcs_from_source(_FIX_PAIRS_SRC)
    assert wf == {"pair_problems"}, ("分母构造器读数 " + str(sorted(wf)) + " != ['pair_problems'] ⇒ "
                                     "常量进了分母（落地即永红）或函数漏了（覆盖面为零）")

    exported = _width_funcs(PAIRS_PY)
    # 这里用 `PAIRS_PY.exists()` 是**对的**（与 W6 的口径不同）：W8 的分母就是那本权威，
    # 权威不在盘上就没有可扫的导出名。W6 当时错在拿它当「本卡落地」的代理 —— 见 LAND 那段。
    if not PAIRS_PY.exists():
        print("W8：pairs.py 尚未落盘 ⇒ 只验扫描器有牙（6 个 fixture 已过），跳过全仓判定")
        return
    assert exported, "pairs.py 在盘上却没有一个带 allow_meta 的函数 ⇒ 权威的形状变了，本腿要重定"
    per_label, quals = _scan_app(exported)
    total_decl = {n: sum(d.get(n, 0) for d, _c in per_label.values()) for n in exported}
    missing = sorted(n for n in exported if not total_decl[n])
    assert not missing, (
        "这些共享权威的导出名没有任何调用点声明宽度：" + str(missing)
        + "（全限定写法出现在 " + str(sorted(quals)) + "）"
        + " ⇒ 要么它已无人使用（删掉，别留死代码），要么调用点全漏了 allow_meta")
    # 逐调用点那一维：调用了却没声明的，一个都不许有。漏一处就在这里点名，
    # 而不是像上一版那样被同名的另一处声明盖掉。
    silent = {lab: {n: c - d.get(n, 0) for n, c in c_map.items() if c > d.get(n, 0)}
              for lab, (d, c_map) in per_label.items()}
    silent = {k: v for k, v in silent.items() if v}
    assert not silent, ("这些文件调用了共享权威但没声明宽度（运行时会 TypeError，"
                        "但只有执行到那一行才抓）：" + str(silent))
    print("W8：声明宽度 " + str({lab: d for lab, (d, _c) in per_label.items()}))
