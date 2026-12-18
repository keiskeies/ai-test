"""D369：静态门的读盘编码与「跳过可见性」（取证见台账 §174.15）。

三条门 + 一条尺子事实，逐条对账 D369 的验收：
① `app/**.py` 在 `utf-8-sig` 口径下必须全部可解析，且回执带分母（scanned/parsed）；
② 带 UTF-8 BOM 的文件必须落在显式白名单里——白名单只能缩小，长出新 BOM 当场红；
③ 「`utf-8` 读 + `except SyntaxError: return False`」这套写法会把声明藏起来（阳性对照）；
④ `utf-8` 解码器不拒绝 BOM ⇒ 任何 `except UnicodeDecodeError` 防护对 BOM 是死的。

为什么白名单不为空也判绿：BOM 的摘除要改 `app/`，而这两个文件此刻归并行批次所有；
把「今天还带着 BOM」写成红门会让别人的树无缘无故红（规则 54：门要钉的是「别长新的」）。
"""
from __future__ import annotations

import pathlib

BACKEND = pathlib.Path(__file__).resolve().parents[1]
APP = BACKEND / "app"

# 白名单＝今天确实带 BOM 的文件，摘一个删一个，清空后本门仍在守「不许长新的」。
# D400：api_test/services.py 已不带 BOM（改协议接线时文件被按无 BOM 重写），按本门自己的
# 规矩从白名单划掉——「已经没有 BOM 了还挂在白名单里」正是它要抓的第二类漂移。
# 本轮：functional/services.py 已不带 BOM（首字节 0x22），同样划掉。
BOM_WHITELIST = frozenset({
})

LOCATOR_DECL = 'LOCATOR_TYPES = ("css", "xpath")\n'
BOM = "\ufeff"
BOM_DECL = BOM + LOCATOR_DECL


def _app_files() -> list[pathlib.Path]:
    files = sorted(p for p in APP.rglob("*.py") if "__pycache__" not in p.parts)
    assert files, f"扫描根不在了：{APP}"
    return files


def _rel(p: pathlib.Path) -> str:
    return p.relative_to(BACKEND).as_posix()


def _declares_locator_via_utf8(text: str) -> bool:
    """复刻 `test_d348_locator_parity.py:113-116` 的形状：解析不了就当「没声明」。"""
    import ast

    try:
        tree = ast.parse(text)
    except SyntaxError:
        return False
    for node in tree.body:
        if isinstance(node, ast.Assign):
            targets = [t.id for t in node.targets if isinstance(t, ast.Name)]
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            targets = [node.target.id]
        else:
            continue
        if "LOCATOR_TYPES" in targets:
            return True
    return False


def test_app_parses_under_utf8_sig_and_reports_denominator() -> None:
    """① 整树可解析（`utf-8-sig` 口径）+ 跳过必须显形。"""
    files = _app_files()
    broken: list[str] = []
    for p in files:
        src = p.read_text(encoding="utf-8-sig")
        try:
            compile(src, str(p), "exec")
        except SyntaxError as exc:
            broken.append(f"{_rel(p)}: {exc.msg}")
    scanned, parsed = len(files), len(files) - len(broken)
    # 回执：跳过集合必须为空且为空要有形状（规则 49——只说「通过」不算扫过）
    assert broken == [], f"app/ 里有解析不了的文件：{broken}"
    assert parsed == scanned, f"scanned {scanned} / parsed {parsed}：差值就是静默漏扫"


def test_bom_files_are_exactly_the_whitelist() -> None:
    """② 白名单穷尽性：新长出来的 BOM 当场红，摘掉一个就划掉一行。"""
    bommed = {_rel(p) for p in _app_files() if p.open("rb").read(3) == b"\xef\xbb\xbf"}
    extra = bommed - set(BOM_WHITELIST)
    assert not extra, (
        f"新文件带了 UTF-8 BOM：{sorted(extra)}——`utf-8` 口径的 AST 门会静默少扫它"
        "（台账 §174.15），请存成无 BOM 的 UTF-8"
    )
    gone = set(BOM_WHITELIST) - bommed
    assert gone == set(), f"这些文件已经没有 BOM 了，把它们从白名单里划掉：{sorted(gone)}"


def test_swallow_shape_hides_a_declaration_from_a_gate(tmp_path: pathlib.Path) -> None:
    """③ 阳性对照：同一份声明，`utf-8` 读被吞、`utf-8-sig` 读被看见。

    两侧必须各自成立——只测「sig 能读到」的对照是死的（规则 49）。
    """
    f = tmp_path / "decl.py"
    f.write_bytes(BOM_DECL.encode("utf-8"))

    blind = _declares_locator_via_utf8(f.read_text(encoding="utf-8"))
    seen = _declares_locator_via_utf8(f.read_text(encoding="utf-8-sig"))
    assert blind is False, "utf-8 + 吞 SyntaxError 竟然看见了：本门要证的失效形状没复现"
    assert seen is True, "utf-8-sig 没看见声明：那是修错了地方，不是修好了"


def test_utf8_decode_never_rejects_a_bom() -> None:
    """④ `except (UnicodeDecodeError, OSError)` 对 BOM 是死的：防护写在这里没用。"""
    raw = BOM_DECL.encode("utf-8")
    assert raw[:3] == b"\xef\xbb\xbf"
    assert raw.decode("utf-8").startswith(BOM), "utf-8 不拒绝 BOM，解出来是首字符 U+FEFF"
    assert not raw.decode("utf-8-sig").startswith(BOM)
    with_raises = False
    try:
        raw.decode("utf-8")
    except UnicodeDecodeError:
        with_raises = True
    assert not with_raises, "若哪天 utf-8 开始因 BOM 抛错，上面那条 `continue` 防护就复活了"


# ══════════ ⑤ 棘轮：`ast.parse` 不许被包在「吞 SyntaxError」里 ══════════

# 唯一的合法条目＝本文件里那份**刻意复刻失效形状**的helper（③ 的阳性对照要用它）。
# `app/shared/sandbox.py:165/182` 也有同形状，但那里在校验用户提交的脚本，吞 SyntaxError
# 正是职责所在——所以本门只扫 `tests/`：静态门吞掉语法错误＝漏报，业务代码吞掉＝功能。
SWALLOW_WHITELIST = frozenset({"tests/test_d369_encoding_hygiene.py"})


def _swallow_sites(src: str) -> list[int]:
    """返回「`ast.parse` 落在一个会接住 SyntaxError 的 try 里」的 try 行号。

    判定挂在**结构**上不挂在编码字符串上，理由是实测：`tests/` 里 `read_text(encoding="utf-8")`
    有 72 处，其中喂给 `ast.parse` 的只有 8 处，而那 8 处里 7 处根本没包 try——BOM 会让它们
    当场抛、响亮报错，不是洞。真正致命的是「抛完被吞成 False/None」这一种形状。
    """
    import ast

    # `except Exception` / `BaseException` 也接得住 SyntaxError ⇒ 必须算，
    # 否则换个写法就绕过本门（这条是正对照 `broad` 红出来给我看的）。
    catches_names = {"SyntaxError", "Exception", "BaseException"}

    def _hits(t: ast.expr | None) -> bool:
        if t is None:
            return True  # 裸 except
        names = ({t.id} if isinstance(t, ast.Name)
                 else {e.id for e in t.elts if isinstance(e, ast.Name)}
                 if isinstance(t, ast.Tuple) else set())
        return bool(names & catches_names)

    out: list[int] = []
    for node in ast.walk(ast.parse(src)):
        if not isinstance(node, ast.Try):
            continue
        if not any(_hits(h.type) for h in node.handlers):
            continue
        if any(isinstance(x, ast.Call) and isinstance(x.func, ast.Attribute)
               and x.func.attr == "parse" and isinstance(x.func.value, ast.Name)
               and x.func.value.id == "ast"
               for x in ast.walk(node)):
            out.append(node.lineno)
    return out


def test_no_gate_swallows_a_syntax_error_from_ast_parse() -> None:
    """⑤ 棘轮：静态门里不许出现「解析不了就当作没内容」。"""
    tests = BACKEND / "tests"
    files = sorted(p for p in tests.rglob("*.py") if "__pycache__" not in p.parts)
    assert len(files) > 100, f"扫描根错了：{tests}（只扫到 {len(files)} 个文件）"
    offenders = []
    scanned = 0
    for p in files:
        src = p.read_text(encoding="utf-8-sig")
        scanned += 1
        sites = _swallow_sites(src)
        if sites:
            offenders.append(f"{_rel(p)}:{sites}")
    got = {o.split(":")[0] for o in offenders}
    assert got <= set(SWALLOW_WHITELIST), (
        f"静态门把 SyntaxError 吞成了「没扫到」：{sorted(offenders)}——"
        "BOM、语法错误、将来任何解析失败都会让这条门静默少扫一个文件（台账 §174.15）"
    )
    assert got == set(SWALLOW_WHITELIST), \
        f"白名单里这些文件已经没有吞异常的形状了，划掉它：{sorted(set(SWALLOW_WHITELIST) - got)}"
    print(f"scanned {scanned} / 命中 {len(offenders)} / 白名单 {len(SWALLOW_WHITELIST)}")


def test_positive_control_the_swallow_detector_itself() -> None:
    """⑤ 的尺子自检：植入形状必须被检出，同尺寸的良性源码必须不被检出。

    只有阳性侧的对照会漏掉「检测器永远返回非空」这种失效（规则 49）。
    """
    bad = "try:\n    tree = ast.parse(src)\nexcept SyntaxError:\n    return False\n"
    # 返回值是 **try 的行号**（1），不是 ast.parse 那行（2）——期望值先跑探针读实际再写，
    # 别写「我希望它报哪一行」（规则 48；这一版本来就写错了 2，红给我看的）。
    assert _swallow_sites(bad) == [1], f"植入了吞 SyntaxError 却检不出：{bad!r}"
    # 接住别的异常 ⇒ 不算（沙箱、类型错误都可能出现在合法代码里）
    ok_other = "try:\n    tree = ast.parse(src)\nexcept ValueError:\n    return False\n"
    assert _swallow_sites(ok_other) == []
    # 同样吞 SyntaxError，但 try 里没有 ast.parse ⇒ 也不算（本门只管这一种形状）
    ok_noparse = "try:\n    json.loads(src)\nexcept SyntaxError:\n    return False\n"
    assert _swallow_sites(ok_noparse) == []
    # `except Exception` 也接得住 SyntaxError ⇒ 必须算（漏了它，换个写法就绕过本门）
    broad = "try:\n    ast.parse(src)\nexcept Exception:\n    pass\n"
    assert _swallow_sites(broad) == [1], "宽异常接住了 SyntaxError 却没被判命中：门可绕过"
    # 真库现状：`app/shared/sandbox.py` 的同形状**不该**被本门管（见白名单注释），
    # 但检测器必须能扫到它——扫不到说明尺子对真代码失灵，而不是说明沙箱有问题。
    sb = APP / "shared" / "sandbox.py"
    assert sb.is_file(), "沙箱文件位置变了：本门的分母取证失效"
    assert _swallow_sites(sb.read_text(encoding="utf-8-sig")), \
        "检测器扫不到 app/shared/sandbox.py 的既有形状 ⇒ 上面那条「0 命中」是尺子失灵"


BOM_DECL = BOM + LOCATOR_DECL
