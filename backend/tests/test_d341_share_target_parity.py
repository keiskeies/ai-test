"""D341 / B5：分享目标词表只有一份真值（审计 §7 第 14 项裁定 3 落的地基）。

现状取证（台账 §137.3）：同一个枚举手抄在**五处**——
  backend `share/models.py` 的 `TARGET_TYPES`、`share/schemas.py` 的 `_TARGET_PATTERN` 正则、
  `share/services.py` 里 `_target()` 的 `tbl = {...}[target_type]` 字典、
  `web/src/api/share.ts` 与 `web/src/ui/ShareButton.tsx` 各自的 TS 联合类型。
字典那一处最阴：只加词表不加字典，症状是公开侧 `KeyError` → 500，而不是任何一条红测。

本门只判「五份清单是否相等」，不判「该不该扩类」——那是口径，已裁在 §137.3。

每个解析器都收一个可选的 `src`，因此正对照能在**内存里**植入真分叉。这一点是被迫的、
也是更好的：门禁 ① 在跑时 `app/` 是冻结的（`test_d337_perm_key_parity.py:101` 与
`test_r143_trust_env_scan.py:56` 都在 `rglob` 整棵 `app/`），而「改磁盘文件再还原」的变异
驱动本来就有把变异留在树上的风险（memory 第 14 条：`cp` 静默失败让 NOT_APPLIED 穿着
APPLIED_GREEN 走进来）。内存植入没有窗口，也没有回滚。

四条正对照：分叉的正则、漏掉的字典键、少一个成员的 TS 联合，以及「分支扫描器到底读没读
那条 `if/elif` 链」（前三个只证解析器，第四个证扫描器——扫描器若是死代码，前三条全绿也护不住）。
"""
from __future__ import annotations

import ast
import pathlib
import re

_ROOT = pathlib.Path(__file__).resolve().parents[2]
_SHARE = _ROOT / "backend" / "app" / "modules" / "share"
_WEB = _ROOT / "web" / "src"

# 只认「全引号的字面量联合」：`target_type: string` 那种松参数不是词表的抄本，不进分母。
_UNION_RE = re.compile(r'target_?[tT]ype:\s*((?:"[^"]*"(?:\s*\|\s*)?)+);')
_QUOTED_RE = re.compile(r'"([^"]+)"')


def _read(rel_dir: pathlib.Path, name: str) -> str:
    path = rel_dir / name
    assert path.is_file(), "文件位置变了：" + str(path)
    # D369：utf-8-sig。`utf-8` 遇到 BOM 不报错、解出首字符 U+FEFF，本文件的 AST 解析会当场抛
    return path.read_text(encoding="utf-8-sig")


def _assign_value(tree: ast.AST, name: str):
    """按名字取赋值右边，同时认 `x = …` 与 `x: T = …`。

    第一版只认 `ast.Assign`，于是 `TARGET_TYPES: tuple[str, ...] = (...)` 直接「找不到赋值」。
    这条是正对照自己抓出来的（台账 §138.2）——不是我想通了，是它红给我看的。
    """
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and any(
                isinstance(t, ast.Name) and t.id == name for t in node.targets):
            return node.value
        if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name) \
                and node.target.id == name and node.value is not None:
            return node.value
    return None


def _tuple_from(src: str, name: str) -> tuple[str, ...]:
    node = _assign_value(ast.parse(src), name)
    assert node is not None, f"{name} 赋值找不到——尺子已失效"
    assert isinstance(node, ast.Tuple), f"{name} 不再是字面元组，本门得跟着改口径"
    vals = tuple(k.value for k in node.elts)
    assert vals, f"{name} 是空的：空词表会让所有比对变成「两边都空」的恒绿"
    assert all(isinstance(v, str) for v in vals), f"{name} 里混进非字符串元素"
    return vals


def _pattern_from(src: str) -> tuple[str, ...]:
    node = _assign_value(ast.parse(src), "_TARGET_PATTERN")
    assert node is not None, "schemas.py 里找不到 _TARGET_PATTERN 赋值"
    raw = node.value
    assert isinstance(raw, str), "_TARGET_PATTERN 不是裸字符串（可能是 f-string/拼接），解析器不认识"
    m = re.fullmatch(r"\^\((.+)\)\$", raw)
    assert m, f"_TARGET_PATTERN 形状变了（{raw!r}），解析器不认识它，本门此刻什么都没量"
    parts = tuple(m.group(1).split("|"))
    assert all(parts), f"正则分支里有空串：{raw!r}"
    return parts


def _tbl_keys_from(src: str) -> tuple[str, ...]:
    """`_target()` 里 `tbl = {...}[target_type]` 的键——漏一类就是 500。"""
    for fn in ast.walk(ast.parse(src)):
        if isinstance(fn, ast.AsyncFunctionDef) and fn.name == "_target":
            node = _assign_value(fn, "tbl")
            assert node is not None, "_target() 里没有 tbl 赋值"
            d = node.value if isinstance(node, ast.Subscript) else node
            assert isinstance(d, ast.Dict), "_target 的 tbl 不再是字典字面量，本门要跟着改"
            keys = tuple(k.value for k in d.keys)
            assert all(isinstance(k, str) for k in keys), "tbl 字典有非字符串键"
            return keys
    raise AssertionError("services.py 里找不到 async def _target")


def _branches_from(src: str) -> tuple[set[str], bool]:
    """payload 侧 `if link.target_type == "x"` 链覆盖到的类型 + 链尾是否有 else 兜底。"""
    explicit: set[str] = set()
    has_else = False
    for node in ast.walk(ast.parse(src)):
        if isinstance(node, ast.Compare) and isinstance(node.left, ast.Attribute) \
                and node.left.attr == "target_type":
            for comp in node.comparators:
                if isinstance(comp, ast.Constant) and isinstance(comp.value, str):
                    explicit.add(comp.value)
        # 只看挂在 target_type 上的 if/elif 链：其它 if 的 else 不算这一条链的兜底
        if isinstance(node, ast.If) and isinstance(node.test, ast.Compare) \
                and isinstance(node.test.left, ast.Attribute) \
                and node.test.left.attr == "target_type" and node.orelse:
            tail = node
            while tail.orelse and isinstance(tail.orelse[0], ast.If) \
                    and isinstance(tail.orelse[0].test, ast.Compare) \
                    and isinstance(tail.orelse[0].test.left, ast.Attribute) \
                    and tail.orelse[0].test.left.attr == "target_type":
                tail = tail.orelse[0]
            if not (len(tail.orelse) == 1 and isinstance(tail.orelse[0], ast.If)):
                has_else = True
    return explicit, has_else


def _union_from(src: str, where: str) -> tuple[str, ...]:
    hits = _UNION_RE.findall(src)
    assert len(hits) == 1, \
        f"{where} 的字面量联合命中 {len(hits)} 处（期望 1）——正则与文件形状脱节，本门什么都没量"
    parts = tuple(_QUOTED_RE.findall(hits[0]))
    assert len(parts) >= 2 and all(parts), f"{where} 解析出的联合类型不像话：{hits[0]!r}"
    return parts


# ══════════════════ 五份真值（读磁盘） ══════════════════
def _truth() -> tuple[str, ...]:
    return _tuple_from(_read(_SHARE, "models.py"), "TARGET_TYPES")


def _fe_union(rel: str) -> tuple[str, ...]:
    return _union_from(_read(_WEB, rel), rel)


def test_the_five_lists_are_one_truth() -> None:
    truth = _truth()
    svc = _read(_SHARE, "services.py")
    assert _pattern_from(_read(_SHARE, "schemas.py")) == truth, \
        "schemas 的正则与 TARGET_TYPES 分叉（加类只改一处的经典形状）"
    tbl = _tbl_keys_from(svc)
    assert set(truth) <= set(tbl), \
        f"TARGET_TYPES 有 {sorted(set(truth) - set(tbl))} 但 _target() 的字典没有：公开侧 KeyError→500"
    assert set(tbl) <= set(truth), f"tbl 字典认了词表外的类型：{sorted(set(tbl) - set(truth))}"
    assert _fe_union(str(pathlib.Path("api") / "share.ts")) == truth, "web/src/api/share.ts 与后端分叉"
    assert _fe_union(str(pathlib.Path("ui") / "ShareButton.tsx")) == truth, "ShareButton 与后端分叉"


def test_every_target_type_has_a_payload_branch() -> None:
    explicit, has_else = _branches_from(_read(_SHARE, "services.py"))
    assert explicit, "payload 侧一个 target_type 显式分支都没解析出来——解析器失效了"
    uncovered = set(_truth()) - explicit
    if uncovered:
        assert has_else and len(uncovered) == 1, \
            f"{sorted(uncovered)} 没有显式分支（else 兜底={has_else}，未覆盖 {len(uncovered)} 类）：" \
            "分享出去会抛或给空 payload"


# ══════════════════ 正对照：在内存里植入真分叉 ══════════════════
def test_positive_control_a_forked_pattern_reddens_the_gate() -> None:
    truth = _truth()
    assert len(truth) >= 2, "真值只剩一类，正对照无从下手"
    dropped = truth[-1]
    src = _read(_SHARE, "schemas.py")
    old = re.search(r'_TARGET_PATTERN = "[^"]*"', src)
    assert old, "schemas.py 里找不到 `_TARGET_PATTERN = \"…\"` 这一行，正对照没有落点"
    mutated = src.replace(old.group(0), '_TARGET_PATTERN = "^({})$"'.format("|".join(truth[:-1])), 1)
    got = _pattern_from(mutated)
    assert got == truth[:-1], f"植入分叉后解析结果没变（{got}）：正则根本没在读这个常量"
    assert dropped not in got and set(got) < set(truth)
    assert _pattern_from(src) == truth, "同一份未改的源解析不出真值——上面那个红是假的"


def test_positive_control_a_missing_tbl_key_reddens_the_gate() -> None:
    """最贵的那种分叉：词表有、字典没有 ⇒ 运行时 500，而行为测试可能全绿。

    第一版把 `"report"` 换成 `'report'`，那在 AST 里是**同一个常量**，变异等于没发生
    ——正对照会把自己的无能读成「门是假的」。现在改成真改名，并直接断言门禁谓词翻转。
    """
    truth = _truth()
    src = _read(_SHARE, "services.py")
    victim = f'"{truth[0]}": '
    assert src.count(victim) == 1, f"正对照前提不成立：{victim} 在 services.py 出现 {src.count(victim)} 次"
    mutated = src.replace(victim, f'"{truth[0]}_typo": ', 1)
    got = _tbl_keys_from(mutated)
    assert truth[0] not in got, f"改掉键名后它还在：{got} —— 键解析走的是别的路径，门是假的"
    assert not set(truth) <= set(got), "植入分叉后门禁谓词仍然成立：那条断言是恒绿的"
    assert set(truth) <= set(_tbl_keys_from(src)), "未改的源都过不了门：本门本来就是红的"


def test_positive_control_a_short_ts_union_reddens_the_gate() -> None:
    truth = set(_truth())
    rel = str(pathlib.Path("api") / "share.ts")
    src = _read(_WEB, rel)
    mutated = src.replace('target_type: "report" |', "target_type:", 1)
    got = set(_union_from(mutated, rel + "(mutated)"))
    assert "report" not in got and got < truth, "删掉一个成员后集合没变：联合类型压根没被解析"
    assert set(_union_from(src, rel)) == truth


def test_positive_control_the_branch_scanner_sees_the_real_chain() -> None:
    explicit, has_else = _branches_from(_read(_SHARE, "services.py"))
    assert explicit and explicit <= set(_truth()), \
        f"分支扫出词表外的字面量：{sorted(explicit - set(_truth()))}"
    assert len(explicit) >= 2, f"只扫出 {len(explicit)} 个分支，不像解析成功的样子"
    # 植入：把某个显式分支的字符串改掉，该类型必须从 explicit 里消失（否则兜底判定是空话）
    victim = sorted(explicit)[0]
    mutated = _read(_SHARE, "services.py").replace(f'link.target_type == "{victim}"',
                                                  f'link.target_type == "{victim}_x"', 1)
    got, _ = _branches_from(mutated)
    # 期望是精确替换，不是子集：改写会**新增**一个名字，所以别拿 `<` 判（第一版就是这么写错的，
    # 于是扫描器明明是好的，却被自己的断言判成「看空气」）。
    assert got == (explicit - {victim}) | {f"{victim}_x"}, \
        "植入改写后 explicit={}（期望 {}）：扫描器没在读这条链".format(
            sorted(got), sorted((explicit - {victim}) | {f"{victim}_x"}))
