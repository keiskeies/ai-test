"""D415 排错知识库（`app/shared/adb_errors.py`）的门：可达性、词表闭合、依赖方向。

这张表是**给用户看病的**，所以它的失效方式比一般代码更隐蔽——一条规则永远命中不到，
界面不会报错，只是那段原文永远走 `unknown` 分支，用户看到一句"我们也不知道"。
所以本文件的腿几乎全是**阳性对照型**：不是"断言它不该怎样"，而是"逐条证明它能命中"。

五条常驻口径（都有对应的腿）：

1. **每条 marker 都要被"包一层就能命中"证明可达**（`test_every_marker_is_reachable`）。
   只看表长不看命中，等于对尺子本身下信仰——顺序写错、键里多一个空格、大小写不一致，
   三种都会让一条规则静默失效而全表其余照常工作。
2. **可达性腿要能判别"被前面的规则遮住"**，所以先钉"任何一枚键都不是另一枚的子串"
   （`test_no_marker_is_substring_of_another`）。这条一旦红，上面那条的结论就作废——
   两条腿是一套判据，不是两个独立检查。
3. **词表是闭合集合**：规则表的 kind/where 必须落在声明的词表里，
   状态侧四值必须是合流表子集，且**状态模块真发得出的值**也要是子集（读表算，不靠记忆）。
4. **归属不许被调用方覆盖**：`default_where` 只服务未命中那一格。
5. **依赖方向**：`adb_errors.py` 零 `app.*`；`app/shared/*.py` 全树零 `app.modules.*`。
   阴性腿配同命名空间的阳性对照（本目录确实有 `app.core.*` import），
   否则"扫不出"与"没有"分不清——本仓反复栽过的假绿形状。
"""
from __future__ import annotations

import ast
import pathlib
import re

import pytest

from app.modules.execution import adb_state
from app.shared import adb_errors
from app.shared.adb_errors import (
    ERROR_KINDS,
    ERROR_WHERE,
    STATE_ERROR_KINDS,
    classify_error,
    error_kind,
    ownership_note,
)

BACKEND = pathlib.Path(__file__).resolve().parents[1]
SHARED_DIR = BACKEND / "app" / "shared"
ERRORS_PY = SHARED_DIR / "adb_errors.py"
WEB_ADB_TS = BACKEND.parent / "web" / "src" / "api" / "adb.ts"

_MARKERS = tuple(r[0] for r in adb_errors._RULES)


def _read(path: pathlib.Path) -> str:
    # utf-8-sig：本仓 6 个 AST 门禁文件带 BOM（D369 那轮迁的），读盘统一用它，
    # 免得 BOM 混进源码文本让第一行的 import 正则莫名其妙地不匹配。
    return path.read_text(encoding="utf-8-sig")


def _pkg_of(path: pathlib.Path, root: pathlib.Path) -> str:
    """文件**所属包**的点号名（`app/shared/x.py` 与 `app/shared/__init__.py` 都 → `app.shared`）。

    两种情况都是「去掉最后一段」：普通文件去掉模块名，`__init__.py` 去掉 `__init__`
    之后剩下的正是它自己代表的那个包。相对 import 的 `.` 起点是包而不是模块，所以
    这里**不能**把模块名算进去——算进去会让 `..` 少退一级，把 `app.x` 读成 `app.shared.x`。
    """
    return ".".join(path.relative_to(root).with_suffix("").parts[:-1])


def _imported_modules(path: pathlib.Path, *, root: pathlib.Path = BACKEND) -> set[str]:
    """一个 py 文件里所有 import 的**绝对**模块名（含函数体内的延迟 import 与相对 import）。

    三个反直觉但必要的点：

    - 用 `ast.walk` 而不是遍历 `tree.body`：`body` 只看顶层，写在函数里的
      `from app.modules.x import y`（本仓常见，为的就是打破循环）会整条看不见——
      那种"半修即绿"的覆盖面是这类静态门最坏的假绿。
    - **相对 import 必须解析成绝对名**：`from ..modules.execution import x` 写在
      `app/shared/` 里就是真实的领域模块依赖，但 `node.module` 只有 `modules.execution`。
      初版这里写的是 `node.level == 0` 才收，等于给这条不变量留了一扇不用绕道就能
      推开的门。覆盖面＝结论的覆盖面，所以按包路径还原（由
      `test_scanner_resolves_relative_imports` 钉住）。
    - `root` 可换：扫描器自己要被测，而测试不能往产品目录里造文件。

    解析失败**不吞**，直接抛：扫不动的文件必须响亮失败，不能算"零违规"（D369 腿⑤的口径）。
    """
    tree = ast.parse(_read(path), filename=str(path))
    pkg_str = _pkg_of(path, root)
    pkg = pkg_str.split(".") if pkg_str else []
    found: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            found.update(a.name for a in node.names)
            continue
        if not isinstance(node, ast.ImportFrom):
            continue
        if node.level == 0:
            if node.module:
                found.add(node.module)
            continue
        # 相对：level 1 = 当前包，每多一级往上退一段。
        base = pkg[: max(len(pkg) - (node.level - 1), 0)]
        target = ".".join([*base, *([node.module] if node.module else [])])
        if node.module:
            found.add(target)
        else:
            # `from . import sibling`：引入的是同包成员，逐个算一条边（宁可多算不误放）。
            found.update(f"{target}.{a.name}" for a in node.names)
    return found


def test_scanner_resolves_relative_imports(tmp_path: pathlib.Path) -> None:
    """扫描器自己的阳性对照：相对 import 会被解析成绝对名，否则两条阴性腿是假绿。

    用 `tmp_path` 现造一个 `app/shared/` 包，不碰产品代码——测的是**尺子**不是被测物。
    这条腿是自查时补的：初版扫描器把 `from ..modules.execution import x` 整条跳过，
    而那正是本文件要抓的那一行形状。
    """
    (tmp_path / "app").mkdir()
    shared = tmp_path / "app" / "shared"
    shared.mkdir()
    (tmp_path / "app" / "__init__.py").write_text("", encoding="utf-8")
    (shared / "__init__.py").write_text("", encoding="utf-8")
    victim = shared / "inner.py"
    victim.write_text("from ..modules.execution import x\nfrom .. import sibling\n"
                      "from . import neighbor\n", encoding="utf-8")
    found = _imported_modules(victim, root=tmp_path)
    # `..` 从 app.shared 往上退一级 = app，所以 sibling 属于 app 包而不是 app.shared。
    assert "app.modules.execution" in found, found
    assert "app.sibling" in found, found
    assert "app.shared.neighbor" in found, found
    # 阳性对照另一半：绝对 import 走同一条腿（证明不是"只有相对分支在动"）。
    (shared / "abs.py").write_text("from app.core.errors import NotFound\n", encoding="utf-8")
    assert "app.core.errors" in _imported_modules(shared / "abs.py", root=tmp_path)




# ── 1. 可达性（阳性对照逐条）────────────────────────────────────────────────

@pytest.mark.parametrize("idx", range(len(_MARKERS)), ids=[str(i) for i in range(len(_MARKERS))])
def test_no_marker_is_substring_of_another(idx: int) -> None:
    """没有任何一枚键是另一枚的子串——否则下一条"包一层就命中"会被遮蔽效应污染。

    为什么要单独一条腿：匹配是**先命中先赢**。若 A 是 B 的子串且 A 排在前面，
    含 B 的文本永远归 A，而 `test_every_marker_is_reachable` 里我构造的
    `"error: <B> trailing"` 同样含 A ⇒ 那条腿会以错误的归因变绿。
    这条腿红 = 上一条腿的结论不可信，必须先看这条。

    第 20 枚 `' not found` 是特意带引号的：裸 `not found` 会顺带命中
    `command not found` 这类与设备无关的文本。这条腿就是那个决定的机器可执行版本。
    """
    me = _MARKERS[idx]
    for other in _MARKERS:
        if other is not me:
            assert other not in me, f"键 {me!r} 被 {other!r} 包住，命中归因不可信"


@pytest.mark.parametrize("idx", range(len(_MARKERS)), ids=[str(i) for i in range(len(_MARKERS))])
def test_every_marker_is_reachable(idx: int) -> None:
    """每条规则都真能被一段"像样的 adb 原文"命中，且归因就是这一行声明的那格。

    构造形状照 adb 的真实输出：`error: <原文> <尾注>`（`error: ` 前缀 + 尾部噪声）。
    尾注是故意的——只喂裸键会把"子串匹配"这件事测成"相等匹配"，
    真原文永远带前后缀。
    """
    marker, kind, where, message, action = adb_errors._RULES[idx]
    know = classify_error(f"error: {marker} and some trailing words")
    assert know.marker == marker, f"{marker!r} 被别的规则抢走了（命中 {know.marker!r}）"
    assert know.kind == kind
    assert know.where == where
    assert know.message == message and know.action == action
    assert know.text == f"error: {marker} and some trailing words"


def test_markers_are_lowercase_because_text_is_lowered() -> None:
    """键必须已是小写：匹配前两边都 `.lower()`，键里混进大写就是永不可达的死规则。

    这条与可达性腿互补——可达性喂的是原样键（`_lower()` 后仍相等），所以它抓不到这件事；
    只有直接盯字面量才能发现"将来有人按 adb 源码的大小写抄了一枚键进来"。
    """
    for marker in _MARKERS:
        assert marker == marker.lower(), f"键 {marker!r} 含大写，永远不会命中"


def test_rule_vocab_in_declared_range() -> None:
    """每行的 kind/where 落在声明词表内，且 message/action 非空。

    `where` 只有三档（§9 规则 3）：第四档"不知道"＝没做分诊，所以词表里没有它。
    """
    for marker, kind, where, message, action in adb_errors._RULES:
        assert kind in ERROR_KINDS, f"{marker!r} 的 kind={kind!r} 不在词表"
        assert where in ERROR_WHERE, f"{marker!r} 的 where={where!r} 不在词表"
        assert message.strip() and action.strip(), f"{marker!r} 缺人话或动作"


def test_protocol_fault_outranks_pairing_words() -> None:
    """钉住顺序裁定：PT 34.0.4 起**配对失败**也回 `protocol fault (…)`，必须归 host。

    §2.3 右列明文这一句在 34.0.4+ 是配对失败的文案。放它排最后是两种代价的取舍，
    本仓取的是「端口冲突被说成配对码错」更贵：用户会去翻手机，而端口其实被 IDE 占了。

    下面这段是**构造的遮蔽对照**，不是真机原文：真机上同一句不会同时带两枚键。
    故意把配对那句接在 protocol fault 后面，唯一目的就是让"谁排在前面"成为
    可判别的差异——否则这条腿在任何顺序下都会绿（本仓口径：一条对照要先回答
    「它在什么输入下会绿、绿的途中碰到了我要钉的那一维吗」）。
    """
    text = ("error: protocol fault (couldn't read status message): "
            "failed: wrong password or connection was dropped.")
    know = classify_error(text)
    assert know.kind == "host"
    assert know.where == "host"
    assert know.marker == "protocol fault (couldn't read status"
    # 阳性对照：单独喂那截配对文案确实归配对——证明上面归 host 是**顺序**的结果，不是没命中。
    tail = classify_error("error: failed: wrong password or connection was dropped.")
    assert tail.kind == "pairing" and tail.where == "device_ui"


def test_pairing_literals_both_case_insensitive() -> None:
    """配对两枚只差大小写的拼写必须得到同一种病历（合流的动机本身）。

    `unable to create pairing client.`（小写 u）与 `Unable to start pairing client.`
    （大写 U）来自 adb 源码两处不同 printf。大小写不敏感正是为了让第三枚拼写变体
    不必再补一条规则。
    """
    for text in ("unable to create pairing client.",
                 "Unable to start pairing client.",
                 "ERROR: UNABLE TO START PAIRING CLIENT."):
        know = classify_error(text)
        assert know.kind == "pairing", text
        assert know.where == "host", text


def test_wrong_password_is_pairing_on_device_side() -> None:
    """配对码错归 `device_ui`：处置动作在手机上（重开对话框取新码），不在宿主机。"""
    know = classify_error("error: failed: Wrong password or connection was dropped.")
    assert know.kind == "pairing"
    assert know.where == "device_ui"
    assert ownership_note(know.where) is None


def test_two_auth_markers_in_one_text_stay_coherent() -> None:
    """一段同时含两枚 auth 键的原文，只会被判一次病，且落在可执行的那句上。

    PT 的 `device unauthorized.` 那段固定回显里就带 "check for a confirmation dialog"，
    所以"同时含两枚"是**真机形状**，不是构造。先命中的是确认框那条（表里在前的直接后果），
    这也是更可执行的一句：告诉用户点哪个框，比告诉他"未授权"有用。
    钉住具体 marker 是为了让"调整表顺序"这件事在改的人身上留下一次痕迹。
    """
    text = ("error: device unauthorized. This adb server's $ADB_VENDOR_KEYS is not set "
            "Please check for a confirmation dialog on your device.")
    know = classify_error(text)
    assert know.kind == "auth"
    assert know.where == "device_ui"
    assert know.marker == "check for a confirmation dialog on your device"


# ── 2. 未命中的诚实口径（§9 规则 2）──────────────────────────────────────────

def test_unknown_keeps_verbatim_and_no_advice() -> None:
    """没命中：`kind=unknown` + 原文照抄 + message/action 为 None。

    绝不套一句通用排错建议——装了懂比装死更贵（`shared/adb_host.py:10` 的同口径：
    未取证的能力要明说不支持，不许装懂）。UI 那一侧因此必须把 `<pre>` 里的原文展示出来。
    """
    raw = "error: something adb said that we have never seen before"
    know = classify_error(raw)
    assert know.kind == "unknown"
    assert know.marker is None
    assert know.message is None and know.action is None
    assert know.text == raw, "原文必须原样带回，UI 要拿它去展示与报障"


def test_unknown_preserves_case_but_matching_ignores_it() -> None:
    """命中时 `text` 保留原始大小写（给人看），匹配用小写（给规则用）。"""
    know = classify_error("Error: DEVICE OFFLINE")
    assert know.kind == "connection"
    assert know.text == "Error: DEVICE OFFLINE"


@pytest.mark.parametrize("raw", [None, "", "   \n "])
def test_blank_text_is_unknown_without_text(raw: str | None) -> None:
    """空/全空白 → unknown 且 `text=None`（与"看见一段没认出的原文"是两件事）。"""
    know = classify_error(raw)
    assert know.kind == "unknown"
    assert know.text is None
    assert know.message is None


def test_default_where_only_for_misses() -> None:
    """`default_where` 只给未命中那格兜底；命中时调用方**不许**覆盖归因。"""
    assert classify_error("never seen").where == "device_ui"
    assert classify_error("never seen", default_where="host").where == "host"
    know = classify_error("error: device offline", default_where="platform")
    assert know.where == "device_ui", "命中后归因由表说了算，否则服务层能把 host 问题洗成设备问题"
    assert error_kind("error: device offline") == know.kind


# ── 3. 归属免责句（§9 规则 3）───────────────────────────────────────────────

def test_host_and_platform_carry_ownership_note() -> None:
    """规则表里每一行 host/platform 都必须配得上那句"这不是你的设备的问题"。

    漏一句的次生伤害很具体：用户拿着我们的宿主机缺驱动／我们平台的下发形状错误，
    去折腾一台好手机（重启、拔插线、恢复出厂）。
    """
    kinds_seen = set()
    for marker, _kind, where, _msg, _act in adb_errors._RULES:
        note = ownership_note(where)
        if where == "device_ui":
            assert note is None, f"{marker!r} 是设备侧问题，不该甩锅"
        else:
            kinds_seen.add(where)
            assert note is not None and "不是你的设备的问题" in note
    assert kinds_seen == {"host", "platform"}, "host/platform 两档都得有实例，否则免责句是死代码"


def test_unknown_where_defaults_to_device_ui_and_gets_no_note() -> None:
    """未命中缺省落 device_ui ⇒ 不带免责句：没证据时不许替宿主机或平台认领，也不许甩给用户平台。"""
    assert ownership_note(classify_error("never seen").where) is None


# ── 4. 词表关系（与 adb_state 的合流不许漂）──────────────────────────────────

def test_state_kinds_is_subset_of_merged_vocab() -> None:
    """`STATE_ERROR_KINDS` ⊂ `ERROR_KINDS`（`adb_state` 里那句"子集"注释的机器版）。"""
    assert set(STATE_ERROR_KINDS) < set(ERROR_KINDS)
    assert len(set(ERROR_KINDS)) == len(ERROR_KINDS), "合流词表里有重复值"


def test_state_module_only_emits_state_kinds() -> None:
    """`adb_state` **真发得出**的病历值必须 ⊂ `STATE_ERROR_KINDS`——读表算，不靠记忆。

    为什么不用现成的常量列表：`adb_state` 的病历值散在三处（`_STATE_TABLE` 的值、
    `_HOST_MARKERS` 那一支写死的 `host`、词表外兜底的 `other`）＋
    `parse_get_state` 里"transport 表没这台"那一支写死的 `connection`。
    手抄一份分子就是把回归面重新发明一遍，所以要遍历 `_STATE_TABLE` 本身。
    """
    emitted = {kind for _auth, kind in adb_state._STATE_TABLE.values()} - {None}
    # 另外三处写死在代码路径里、不在表里：_HOST_MARKERS 那支的 "host"、
    # 词表外兜底的 "other"、parse_get_state 里"transport 表没这台"那支的 "connection"。
    emitted_kinds = emitted | {"host", "other", "connection"}
    assert emitted_kinds <= set(STATE_ERROR_KINDS), (
        f"状态侧发出了建连动作的病历值：{emitted_kinds - set(STATE_ERROR_KINDS)}")
    # 阳性对照（同一命名空间）：本模块确实是从合流表拿的那四枚，不是恰好写了个相等的元组。
    assert adb_state.ERROR_KINDS == STATE_ERROR_KINDS


def test_five_values_have_no_rule_yet_and_three_are_pure_residue() -> None:
    """词表里有五枚值本表发不出——逐枚钉住"为什么发不出"，防止将来加规则时改错语义。

    - `credential` / `permission`：**留位**（§4.2 要求，本仓暂无产生动作）。
    - `unknown`：**本表**没命中的那一格，由 `classify_error` 的兜底分支发，不进规则表。
    - `other`：**状态词表**没命中的那一格，由 `adb_state` 发。
    有人给规则表加了发 `credential` 的规则 ⇒ 这条红，那是好事：留位变成有主，
    注释与本腿要同批改，别让人以为它还是空位。
    """
    rule_kinds = {kind for _m, kind, _w, _msg, _a in adb_errors._RULES}
    assert set(ERROR_KINDS) - rule_kinds == {"credential", "permission", "unknown", "other"}
    assert rule_kinds <= set(ERROR_KINDS)
    # 状态侧与动作侧的重叠只有 auth/connection/host 三枚（其余各管各的表）。
    assert rule_kinds & set(STATE_ERROR_KINDS) == {"auth", "connection", "host"}


# ── 5. 与相邻表的关系（不许互相吞）──────────────────────────────────────────

def test_already_connected_is_not_a_connect_fail_marker() -> None:
    """`already connected to …` 是幂等成功（rc 0），**必须不出现**在 connect 失败矫正表里。

    进了那张表就意味着把幂等成功记成失败：重放逻辑会把一台在线设备越退避判得越死。
    这枚键在本表里的作用是给排错抽屉用的——心跳回显它时界面不许渲染成红字。
    """
    from app.modules.execution import adb_cli

    assert "already connected to " not in adb_cli._CONNECT_FAIL_MARKERS
    # 阳性对照：同一张表里的词本表也认得（证明不是"表空所以都不在"）
    assert adb_cli._CONNECT_FAIL_MARKERS
    assert classify_error("error: failed to connect to 10.0.0.9:5555").kind == "network"


def test_state_host_markers_agree_with_shared_table() -> None:
    """`adb_state` 认作 host 的两枚原文，在合流表里也必须归 host——两张表不许互相打脸。"""
    for marker in adb_state._HOST_MARKERS:
        assert classify_error(f"error: {marker}detail)").kind == "host", marker


# ── 6. 依赖方向（静态，不连库）──────────────────────────────────────────────

def test_adb_errors_imports_nothing_from_app() -> None:
    """本文件零 `app.*`：它是被 execution/adb_test 两层共用的叶子，任何 app 依赖都可能成环。

    放在 `shared/` 而不是 `execution/` 的理由就在这里——`adb_test` 为了一句排错文案
    去 import 执行核是方向性错误（契约 4 只禁 `app.modules.*`，`app.shared` 不在其列）。
    """
    bad = sorted(m for m in _imported_modules(ERRORS_PY) if m == "app" or m.startswith("app."))
    assert bad == [], f"adb_errors.py 引入了 app 依赖：{bad}"


def test_shared_tree_has_no_module_imports() -> None:
    """`app/shared/*.py` 全树零 `app.modules.*`——这才是本仓真正守着的不变量。

    不要写成"shared 零 app.*"：盘上 `filter_registry.py`/`visibility.py` 等确实 import
    `app.core.*`（core 在 shared 下方，不构成环），那条断言从写下那天就是假的。
    """
    files = sorted(p for p in SHARED_DIR.glob("*.py") if p.name != "__init__.py")
    assert files, "shared 目录空了？分母读没读盘"
    offenders: dict[str, list[str]] = {}
    for path in files:
        hits = sorted(m for m in _imported_modules(path) if m.startswith("app.modules."))
        if hits:
            offenders[path.name] = hits
    assert offenders == {}, f"shared 反向依赖领域模块：{offenders}"


def test_shared_tree_scanner_is_not_blind() -> None:
    """同命名空间阳性对照：shared 里确实存在 `app.core.*` import ⇒ 上一条的"零"是真零。

    没有这条，上一条绿可能只是扫描器没走进目录、或 glob 没匹配到文件。
    分母与分子必须分别被证明活着（本仓口径：阴性 grep 必须配阳性对照）。
    """
    core_importers = sorted(
        p.name for p in SHARED_DIR.glob("*.py")
        if any(m.startswith("app.core.") for m in _imported_modules(p)))
    assert core_importers, "shared 里一个 app.core import 都没有？先确认扫描器在扫什么"
    assert "adb_errors.py" not in core_importers, "本文件是唯一零依赖的叶子，别把它拖进 core 依赖"


def test_frontend_error_kind_is_an_open_string() -> None:
    """前端 `error_kind` 是开放 string ⇒ 词表加值在读侧安全（不必与后端同批发版）。

    反向也要钉：不许出现"把九值抄成前端字面量联合"的写法。抄一份的必然结果是
    后端先发、前端着色分支漏一档，而那档设备的病历在界面上会静默变成"没有分类"。
    """
    text = _read(WEB_ADB_TS)
    assert re.search(r"error_kind\?\s*:\s*string\s*\|\s*null", text), \
        "error_kind 不再是开放 string：前端抄了闭集字面量，词表加值会静默漏档"


def test_table_shape_matches_docstring_count() -> None:
    """规则表非空且每行五元组——防止有人把一行拆成两行时逗号写漏。

    五元组的形状由 `_Rule(*r)` 在建 `_RULES_PARSED` 时兜住，但那条只在 import 时抛；
    这里给出**可定位**的红（直接指出第几行长度不对）。
    """
    assert adb_errors._RULES, "规则表空了"
    for i, row in enumerate(adb_errors._RULES):
        assert len(row) == 5, f"第 {i} 行不是 (marker, kind, where, message, action)"
    assert len(adb_errors._RULES_PARSED) == len(adb_errors._RULES)
