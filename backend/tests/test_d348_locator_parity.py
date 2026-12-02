"""D348 / B1：定位器词表只有一份真值，且每个词都必须有执行分支。

起点取证（台账 §143.1）：`LOCATOR_TYPES`（`ui_test/models.py:29`）被手抄了两份——
`ui_test/commands.py` 的 `ELEMENT_TYPES` 与 `web/src/ui/commands.ts:37`。三份当时逐字相同，
所以本门落地那天**是绿的**：它不修历史，它挡「以后再加一份抄本」和「加了词表忘了加执行分支」。

三条腿对应三个真事故形状：
  ① 抄本分叉（改一处不改另一处）→ `test_frontend_array_matches_the_truth`
  ② 词表有、`_selector` 没有分支 → 存得进去、跑起来 `raise ValueError`
     （`execution/ui_core.py:87` 无 css 兜底）→ `test_every_locator_type_has_a_selector_branch`
  ③ 有人把收口好的别名又改回字面量 → `test_commands_module_reexports_instead_of_recopying`
第 ② 条是台账 §143.1 那条准入规则的机械化：新定位类型必须同批带执行分支。

`HAND_COPY_FILES` 是**当前已知的字面声明点清单**，不是许可清单：新增抄本 ⇒ 红。D348 把
`ui_test/commands.py` 收成 `ELEMENT_TYPES = LOCATOR_TYPES` 别名之后它就不在清单里了——
`test_positive_control_a_recopy_reddens_the_alias_gate` 同时钉住「别名有效」与「改回字面量
会被扫成抄本」，否则清单变短这件事可能是门失效的假象。前端那一份由
`web/src/ui/locatorTypes.contract.test.ts` 同源（画布要即时反馈，不能等后端 422）。

正对照一律在**内存里**植入，不落盘、不回滚（memory 第 14 条：磁盘变异的 `cp` 静默失败会让
NOT_APPLIED 穿着 APPLIED_GREEN 走进来）。
"""
from __future__ import annotations

import ast
import pathlib
import re

_ROOT = pathlib.Path(__file__).resolve().parents[2]
_UI = _ROOT / "backend" / "app" / "modules" / "ui_test"
_WEB_UI = _ROOT / "web" / "src" / "ui"

# 词表的**字面声明点**清单。D348 之后只剩两处：真值本体 + 前端那份（画布要即时反馈，
# 不能等后端 422，见 `web/src/ui/commands.ts` 顶部注释；它的同源由
# `web/src/ui/locatorTypes.contract.test.ts` 钉）。
# 这不是许可清单：新增字面抄本 ⇒ 红；`ui_test/commands.py` 以前在清单里，改成
# `ELEMENT_TYPES = LOCATOR_TYPES` 别名后按本清单的口径消失——这正是 D348 要的效果。
HAND_COPY_FILES = frozenset({
    "backend/app/modules/ui_test/models.py",     # 真值本身
    "web/src/ui/commands.ts",
})

# 前端那一份是 `export const ELEMENT_TYPES = ["id", ...] as const;`
_TS_ARRAY_RE = re.compile(r"export const ELEMENT_TYPES\s*=\s*\[([^\]]*)\]\s*as const")
_STRING_ELTS_RE = re.compile(r'"([^"]+)"')


def _read(rel_dir: pathlib.Path, name: str) -> str:
    path = rel_dir / name
    assert path.is_file(), "文件位置变了：" + str(path)
    # D369：与 `_copy_files_declaring` 同口径，见那里的取证
    return path.read_text(encoding="utf-8-sig")


def _assign_value(tree: ast.AST, name: str):
    """按名字取赋值右边；`x = …` 与 `x: T = …` 都要认（AnnAssign 漏认踩过一次）。"""
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and any(
                isinstance(t, ast.Name) and t.id == name for t in node.targets):
            return node.value
        if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name) \
                and node.target.id == name and node.value is not None:
            return node.value
    return None


def _tuple_from(src: str, name: str, where: str) -> tuple[str, ...]:
    node = _assign_value(ast.parse(src), name)
    assert node is not None, f"{name} 赋值在 {where} 找不到——尺子已失效"
    assert isinstance(node, (ast.Tuple, ast.List)), \
        f"{name} 在 {where} 不再是字面序列（可能是推导/import 转发），本门得跟着改口径"
    vals = tuple(k.value for k in node.elts)
    assert vals, f"{name} 是空的：空词表会让所有比对变成「两边都空」的恒绿"
    assert all(isinstance(v, str) and v for v in vals), f"{name} 里混进非字符串或空元素"
    return vals


def _frontend_array(src: str) -> tuple[str, ...]:
    m = _TS_ARRAY_RE.search(src)
    assert m, "web/src/ui/commands.ts 里找不到 `export const ELEMENT_TYPES = […] as const`——形状变了"
    parts = tuple(_STRING_ELTS_RE.findall(m.group(1)))
    assert len(parts) >= 2 and all(parts), f"前端数组解析结果不像话：{m.group(1)!r}"
    return parts


def _selector_branches(src: str) -> set[str]:
    """`_selector()` 里 `if t == "x"` 覆盖到的定位类型；兜底 raise 不算分支。"""
    for fn in ast.walk(ast.parse(src)):
        if isinstance(fn, ast.FunctionDef) and fn.name == "_selector":
            got: set[str] = set()
            for node in ast.walk(fn):
                if isinstance(node, ast.Compare) and isinstance(node.left, ast.Name) \
                        and node.left.id == "t" and isinstance(node.ops[0], ast.Eq):
                    for comp in node.comparators:
                        if isinstance(comp, ast.Constant) and isinstance(comp.value, str):
                            got.add(comp.value)
            assert got, "_selector() 解析不出任何 `if t == \"…\"` 分支——尺子失效"
            return got
    raise AssertionError("execution/ui_core.py 里找不到 def _selector")


def _truth() -> tuple[str, ...]:
    return _tuple_from(_read(_UI, "models.py"), "LOCATOR_TYPES", "models.py")


def _py_declares_locator(src: str) -> bool:
    """模块级把这两个名字之一赋成字面元组 ⇒ 这是一个抄本。

    Python 侧用 AST 而不是正则：**注释与 docstring 里提到词表名是正当写法**（本文件自己就写了
    好几处），拿「名字不许出现」去钉会被自己的口径注释打红——memory 第 25 条同族教训。
    第一版确实是正则、且只认 `LOCATOR_TYPES =`，于是 `commands.py:36` 那句
    `ELEMENT_TYPES: tuple[str, ...] = (…)` 整个扫不出来——是正对照红给我看的，不是我想通的。

    D369：解析失败**不吞**。上一版 `except SyntaxError: return False` 把「读不动」和
    「没声明」压成同一个返回值——那份抄本因此可以靠一个语法错误从本门里逃走。
    整树可解析这件事由 `test_d369_encoding_hygiene.py` 单独钉，这里只负责「解析不了就红」。
    """
    tree = ast.parse(src)
    for node in tree.body:
        names: list[str] = []
        val = None
        if isinstance(node, ast.Assign):
            names = [t.id for t in node.targets if isinstance(t, ast.Name)]
            val = node.value
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            names, val = [node.target.id], node.value
        if not set(names) & {"LOCATOR_TYPES", "ELEMENT_TYPES"} or val is None:
            continue
        if isinstance(val, ast.Tuple) and val.elts and all(
                isinstance(k, ast.Constant) and isinstance(k.value, str) for k in val.elts):
            return True
    return False


def _copy_files_declaring() -> set[str]:
    """扫两棵树，找出所有**声明**这套词表的文件（不管叫什么名字）。

    D369：读盘一律 `utf-8-sig`。上一版 `encoding="utf-8"` 配 `_py_declares_locator` 里那句
    `except SyntaxError: return False`，对**带 BOM 的 py 文件**是静默漏扫——`utf-8` 不拒绝
    BOM（解出首字符 U+FEFF），于是 `ast.parse` 抛 SyntaxError 被吞成「没声明」，而清单那条
    断言照样绿。实测漏扫面（2026-11-29）：`app/` 里 `utf-8` + `ast.parse` 抛 SyntaxError 的
    正是那 2 个带 BOM 的文件，且二者都不声明这套词表 ⇒ **现状没有漏报**。修它不是因为今天
    漏了，是因为「将来某个带 BOM 的文件抄了词表」这件事在旧写法下永远不会红。
    """
    found: set[str] = set()
    app = _ROOT / "backend" / "app"
    assert app.is_dir(), "扫描根目录不在了：" + str(app)
    for path in app.rglob("*.py"):
        text = path.read_text(encoding="utf-8-sig")
        if _py_declares_locator(text):
            found.add(path.relative_to(_ROOT).as_posix())
    web = _ROOT / "web" / "src"
    assert web.is_dir(), "扫描根目录不在了：" + str(web)
    for suffix in (".ts", ".tsx"):
        for path in web.rglob("*" + suffix):
            text = path.read_text(encoding="utf-8-sig")
            if _TS_ARRAY_RE.search(text):
                found.add(path.relative_to(_ROOT).as_posix())
    return found


def _alias_target(src: str, name: str) -> str | None:
    """`X = Y`（Y 是裸名字）⇒ 返回 Y；`X = (...)` 字面量、推导、import 转发都返回 None。"""
    node = _assign_value(ast.parse(src), name)
    if isinstance(node, ast.Name):
        return node.id
    return None


# ══════════════════ 四条腿 ══════════════════
def test_commands_module_reexports_instead_of_recopying() -> None:
    """D348 的收口本身：`commands.ELEMENT_TYPES` 必须是别名，不许是第二份字面量。

    这条比「两份字面量相等」强：相等只挡分叉，别名让分叉**无法表达**。
    """
    src = _read(_UI, "commands.py")
    assert _alias_target(src, "ELEMENT_TYPES") == "LOCATOR_TYPES", \
        "commands.py 的 ELEMENT_TYPES 不是 `= LOCATOR_TYPES` 别名——它又变回手抄了"
    assert re.search(r"from app\.modules\.ui_test\.models import [^\n]*\bLOCATOR_TYPES\b", src), \
        "commands.py 没有从 models import LOCATOR_TYPES，那个别名指向别处"


def test_frontend_array_matches_the_truth() -> None:
    truth = _truth()
    assert _frontend_array(_read(_WEB_UI, "commands.ts")) == truth, \
        "web/src/ui/commands.ts 与后端词表分叉（顺序也算，前端下拉逐字钉在 ElementPicker.test.tsx:227）"


def test_every_locator_type_has_a_selector_branch() -> None:
    truth = _truth()
    branches = _selector_branches(_read(_ROOT / "backend" / "app" / "modules" / "execution",
                                        "ui_core.py"))
    missing = [t for t in truth if t not in branches]
    assert not missing, \
        f"{missing} 在词表里但 _selector 没有分支：存得进去、跑起来必抛 ValueError（无 css 兜底）"
    extra = sorted(set(branches) - set(truth))
    assert not extra, f"_selector 认了词表外的类型：{extra}——校验会先 422，这条分支是死代码"


def test_no_new_hand_copy_of_the_vocabulary() -> None:
    got = _copy_files_declaring()
    assert got, "一个声明点都没扫到——扫描器失效，本门什么都没量"
    assert got == set(HAND_COPY_FILES), (
        "词表声明点清单变了：新增 " + str(sorted(got - set(HAND_COPY_FILES)))
        + " / 消失 " + str(sorted(set(HAND_COPY_FILES) - got))
        + "（收成 import 是好事：同批把它从 HAND_COPY_FILES 摘掉）")


# ══════════════════ 正对照：内存植入，验证尺子本身 ══════════════════
def test_positive_control_a_selector_less_type_reddens_the_branch_gate() -> None:
    """台账 §143.1 准入规则的机械验证：把某个分支改名，该类型必须被判「缺分支」。"""
    truth = _truth()
    rel = _ROOT / "backend" / "app" / "modules" / "execution" / "ui_core.py"
    src = rel.read_text(encoding="utf-8")
    victim = truth[-1]
    needle = f'if t == "{victim}"'
    assert src.count(needle) == 1, f"正对照前提不成立：{needle} 出现 {src.count(needle)} 次"
    mutated = src.replace(needle, f'if t == "{victim}_typo"', 1)
    got = _selector_branches(mutated)
    assert victim not in got, f"改掉了分支名它还在：{sorted(got)} —— 分支解析走的是别的路径"
    assert _selector_branches(src) >= set(truth), "未改的源都过不了：本门本来就是红的"


def test_positive_control_a_short_ts_array_reddens_the_parity_gate() -> None:
    truth = _truth()
    src = _read(_WEB_UI, "commands.ts")
    victim = truth[0]
    needle = f'"{victim}", '
    assert src.count(needle) == 1, f"正对照前提不成立：{needle} 出现 {src.count(needle)} 次"
    got = _frontend_array(src.replace(needle, "", 1))
    assert got == truth[1:], f"删掉首元素后解析结果没按预期变（{got}）：正则没真在读数组"
    assert _frontend_array(src) == truth, "同一份未改的源解析不出真值——上面那个红是假的"


def test_positive_control_a_bommed_copy_cannot_be_invisible() -> None:
    """D369 的两条腿分别可判别：读盘编码 ＋ 不许吞 SyntaxError。

    只测「utf-8-sig 看得见」是死的——那等于只测修法、不测失效形状。这里两侧都要成立：
    - 同一份字节用 `utf-8` 读：`ast.parse` **抛**（旧写法在这里抛完被吞成 False＝隐身）；
    - 用 `utf-8-sig` 读：解析得到且判成抄本（修好后真的能看见）。
    两者一减才说明「隐身」这个失效面是被哪一条腿关掉的。
    """
    raw = b'LOCATOR_TYPES: tuple[str, ...] = ("id", "css", "xpath")\n'
    assert raw[:3] != b"\xef\xbb\xbf"
    bommed = b"\xef\xbb\xbf" + raw

    # 腿 A：utf-8 读进来的文本，现在的 `_py_declares_locator` 必须**抛**而不是返回 False
    raised = False
    try:
        _py_declares_locator(bommed.decode("utf-8"))
    except SyntaxError:
        raised = True
    assert raised, "utf-8 读 BOM 后没抛 ⇒ 吞异常那半腿没被钉住（本文件不 import pytest，故手写 try）"
    # 腿 B：utf-8-sig 读进来了同一条声明 ⇒ 必须判成抄本
    assert _py_declares_locator(bommed.decode("utf-8-sig")) is True
    # 反向对照（防「函数永远 True」）：不含词表的同尺寸源码必须判 False
    assert _py_declares_locator('OTHER: tuple[str, ...] = ("id",)\n') is False


def test_positive_control_a_recopy_reddens_the_alias_gate() -> None:
    """把别名改回字面量（这正是历史上的形状），别名腿必须红。

    没有这条，`_alias_target` 可能压根读不到那个赋值而永远返回 None——那时断言
    「!= LOCATOR_TYPES」会成立，门看着是红的但其实是对的；反过来若它把字面元组也
    认成别名，门就恒绿。植入真形状才能区分这两种失败。
    """
    src = _read(_UI, "commands.py")
    needle = "ELEMENT_TYPES: tuple[str, ...] = LOCATOR_TYPES"
    assert src.count(needle) == 1, f"正对照前提不成立：{needle} 出现 {src.count(needle)} 次"
    mutated = src.replace(needle, 'ELEMENT_TYPES: tuple[str, ...] = ("id", "css", "xpath")', 1)
    assert _alias_target(mutated, "ELEMENT_TYPES") is None, \
        "改回字面量后仍被判成别名——别名判定失效，那条断言是恒绿的"
    assert _alias_target(src, "ELEMENT_TYPES") == "LOCATOR_TYPES"
    # 植入的这份字面量还必须是**旧形状**：扫描器要能把它算回抄本清单
    assert _py_declares_locator(mutated), "字面量抄本扫不出来 ⇒ 清单那条腿也是死的"


def test_positive_control_a_new_hand_copy_is_detected() -> None:
    """第四份抄本必须被扫出来，否则 `HAND_COPY_FILES` 那条断言是恒绿的。"""
    # 正对照 1：真值本体必须被判成声明点（扫不到 ⇒ 整条清单腿是空的）
    assert _py_declares_locator(_read(_UI, "models.py")), "models.py 都扫不出来——扫描器失效"
    # 反向：commands.py 收成别名后**必须**不在清单里，否则 D348 那步收口等于没做
    assert not _py_declares_locator(_read(_UI, "commands.py")), \
        "commands.py 还带字面元组 ⇒ 别名那一步没落地，HAND_COPY_FILES 却已按收口后写"
    # 正对照 2：凭空植入一份新抄本，必须立刻判真
    probe = 'LOCATOR_TYPES: tuple[str, ...] = ("id", "css", "xpath", "text", "name")\n'
    assert _py_declares_locator(probe), "独立声明的一行都认不出"
    # 反对照：注释/docstring/非字面值/函数内局部变量都不算抄本
    assert not _py_declares_locator("# LOCATOR_TYPES 见 models.py\n")
    assert not _py_declares_locator('"""ELEMENT_TYPES = ("id",) 只是文档里的例子"""\n')
    assert not _py_declares_locator("LOCATOR_TYPES = tuple(x for x in ('id',))\n")
    assert not _py_declares_locator("def f():\n    LOCATOR_TYPES = (\"id\",)\n    return LOCATOR_TYPES\n")
    # 前端那份必须被 TS 正则扫到（否则 web 侧新增抄本永远隐形）
    assert _TS_ARRAY_RE.search(_read(_WEB_UI, "commands.ts")), "前端抄本扫不出来"
