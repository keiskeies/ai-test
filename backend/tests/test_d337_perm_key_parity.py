"""D337：权限位两端口径 —— `ctx.require` 的字面量必须是已投影的权限点。

审计事实（MeterSphere v2.10）：权限字典单源加载，UI 与拦截器读同一张表。
我们的等价物是 `REGISTRY.perm_points()`：装饰器 perm → 权限树（
`iam/role_services.py` 的 `role_perm_tree`）→ `iam/roles.py` 通配 → 前端 `perms.ts`。
所以**不在树上的 key 是死 key**：角色编辑器里选不中，内置角色靠通配兜住看不出来，
自定义角色永远拿不到，一旦被拒就回一个界面上根本不存在的权限名。

实测触发点（本文件写它的理由）：`taskcenter/services.py` 的 `task_rerun` 装饰器写
`perm="task:center:run"`、体内 `ctx.require("task:center:rerun")`，后者在树上不存在。

口径：
① 权限位的**形状**：小写 snake 段、2–4 段（`a:b:c` 是主流，`scenario:read` 与
   `system:org:group:manage` 是既有的合法两端）。形状是树、库、前端 glob 三处共同
   解释一位的前提，而注册表对此毫无约束（`perm: str` 随便写）。
② 体内 `ctx.require("字面量")` 必须在树上 —— 除非所在模块的服务标了 `dynamic_perm`
   （D164：静态 perm 只是投影占位，钥匙执行时才定，字面量只是 fallback）。
③ 多 key 合法（一个服务同时动两类对象就要两把钥匙），但每个都得是树上的真 key。
   现存的唯一一个多 key：`public_case_copy` 除 `publiccase:item:copy` 外还 require
   `functional:case:create` —— 它真的往 `functional_case`
   落一行，与直接用功能用例建用例同尺（`app/modules/publiccase/services.py` 原话），
   有意的，两个 key 都在树上所以不违反本门。
④ 前端 `can(perms, "…")` 的字面量也必须在树上（方向相反、同源）。

本门**故意不写**的一条（写过，删了，理由留在这防止再长回来）：
「装饰器 perm 必须在树上」。`REGISTRY.perm_points()` 就是
`{t.perm for t in self._tools.values()}`（`app/core/registry.py:68`），与
`REGISTRY.all()` 读同一个 dict —— 那条断言是同义反复，任何 perm 写法都恒绿，
包括 `perm="task:center:rerun"`。它给的是安心，不是门。真正非平凡的那一跳
「树上的位 → `perm_point` 库表」由 `test_d337_perm_parity_behavior.py` 的
`test_sync_lands_the_new_bit_without_a_migration`（`perm_points() ⊆ 库中 code`）与
`test_role_services.py::test_perm_tree_is_registry_projection`（树的叶子 == 投影）钉住，
不在此处重复。

不覆盖的：`ctx.require(变量)` —— 值在运行时，静态门看不见，也不假装看得见。
"""
from __future__ import annotations

import ast
import re
import sys
from pathlib import Path

from app.main import create_app

BACKEND = Path(__file__).resolve().parents[1]
APP = BACKEND / "app"
_WEB_SRC = BACKEND.parent / "web" / "src"
SELF = Path(__file__).resolve()


def _perm_points() -> set[str]:
    create_app()  # 注册表随建应用填充
    from app.core.registry import REGISTRY

    return set(REGISTRY.perm_points())


def _require_literals(path: Path) -> list[str]:
    """抽出 `ctx.require("k")` 一类的字面量参数。

    用 ast 而不是正则：正则会把注释/文档串里的 `ctx.require("x")` 当调用点，也会漏掉
    跨行调用（记忆第 21 条：`0 未命中` 与 `0 调用点` 只有分母能区分）。
    """
    tree = ast.parse(path.read_text(encoding="utf-8-sig"), filename=str(path))
    found: list[str] = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        fn = node.func
        if not (isinstance(fn, ast.Attribute) and fn.attr == "require"
                and isinstance(fn.value, ast.Name)
                and fn.value.id in ("ctx", "context", "self")):
            continue
        for arg in node.args:
            if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
                found.append(arg.value)
    return found


def _dynamic_perm_paths() -> set[Path]:
    """标了 dynamic_perm 的服务所在文件（其静态字面量按 D164 是占位，不参与本门）。"""
    create_app()
    from app.core.registry import REGISTRY

    out: set[Path] = set()
    for spec in REGISTRY.all():
        if not spec.dynamic_perm:
            continue
        mod = sys.modules.get(getattr(spec.handler, "__module__", ""))
        f = getattr(mod, "__file__", None)
        if f:
            out.add(Path(f).resolve())
    return out


def scan_app() -> list[tuple[Path, tuple[str, ...]]]:
    """app/ 下每个用到 require 字面量的文件。"""
    exempt = _dynamic_perm_paths()
    rows: list[tuple[Path, tuple[str, ...]]] = []
    for path in sorted(APP.rglob("*.py")):
        if path.resolve() == SELF or path.resolve() in exempt:
            continue
        lits = _require_literals(path)
        if lits:
            rows.append((path, tuple(lits)))
    return rows


def offenders(entries: list[tuple[Path, tuple[str, ...]]], points: set[str]) -> list[str]:
    bad = []
    for path, lits in entries:
        for key in lits:
            if key not in points:
                # 正对照喂的是 tmp_path 里的文件，不在仓库树内——点名不许依赖 relative_to
                # 成功（实测：ValueError 会让那条正对照以「异常」而不是「点名」收场）。
                try:
                    label = path.relative_to(BACKEND).as_posix()
                except ValueError:
                    label = path.as_posix()
                bad.append(f"{label} require {key!r}")
    return sorted(set(bad))


def test_denominator_is_a_nonempty_tree():
    """分母哨：树上真有权限点、app 里真有一堆 require。空 allow-list ＝ 永不失败。"""
    points = _perm_points()
    assert len(points) > 100, f"权限树只有 {len(points)} 项，注册表没加载完，此时本门什么都能过"
    assert all(":" in p for p in points)
    entries = scan_app()
    occurrences = sum(len(lits) for _, lits in entries)
    distinct = {k for _, lits in entries for k in lits}
    # 阈值按实测分母定（2026-11-28：50 个文件 / 350 次出现 / 48 个不同位名）。文件数不是
    # 好分母（模块合并就会掉），出现次数与去重位名才是「扫描真的跑到了东西」的证据。
    assert len(entries) > 30 and occurrences > 200 and len(distinct) > 30, (
        f"分母异常（文件 {len(entries)} / 出现 {occurrences} / 去重 {len(distinct)}）——"
        "扫描器或 ast 解析坏了，此时本门什么都能过")


# 权限位的形状：2–4 段小写 snake。三处解释器都靠它——权限树按「前两段」分组出两级
# （`role_services.role_perm_tree`）、`registry_sync` 按整位入库、前端 `match_perm` 按段
# 做 glob。写歪一段（`file.file.create`、`File:file:create`、`a:b:c:d:e`）不会有任何一层
# 报错，只会让那位在编辑器里落到一个看不见的分组里。实测存量 221 位全过（2 段 9 位、
# 3 段 208 位、4 段 4 位）。
PERM_SHAPE = re.compile(r"^[a-z][a-z0-9_]*(:[a-z][a-z0-9_]*){1,3}$")


def test_perm_key_shape_is_snake_two_to_four_segments():
    bad = sorted(p for p in _perm_points() if not PERM_SHAPE.match(p))
    assert bad == [], "这些权限位的形状不是 2–4 段小写 snake：\n" + "\n".join(bad)


def test_shape_scanner_is_alive():
    """正对照打在解析器身上：形状门必须认得合法的两端，也认得出错的写法。"""
    ok = ["scenario:read", "file:file:create", "system:org:group:manage"]
    assert all(PERM_SHAPE.match(p) for p in ok), "形状正则把存量合法位判成非法：门会恒红"
    for bad in ["file.file.create", "File:file:create", "a:b:c:d:e", "file:file:create:",
                ":file:file:create", "file::create", "file:file-cr", "file"]:
        assert not PERM_SHAPE.match(bad), f"形状正则放过了 {bad!r}：门是死的"


def test_every_ctx_require_literal_is_a_projected_perm_point():
    """核心门：代码里敲的 key 必须是界面上选得中的 key。"""
    bad = offenders(scan_app(), _perm_points())
    assert bad == [], (
        "这些 ctx.require 的权限位不在权限树上（角色编辑器选不中，自定义角色永远拿不到，"
        "被拒时报的权限名界面里根本不存在）：\n" + "\n".join(bad))


def test_gate_is_alive_when_an_orphan_perm_is_injected(tmp_path):
    """正对照：喂一条树上没有的 key，`offenders` 必须点名。

    没有这一条，「零不一致」只是对尺子的假设。走真函数、不复制实现。
    """
    points = _perm_points()
    orphan = tmp_path / "wired.py"
    key = "zznotaperm:thing:do"
    orphan.write_text(
        'async def fake(ctx):\n    ctx.require("' + key + '")\n', encoding="utf-8")
    assert _require_literals(orphan) == [key], "解析器没认出字面量 —— 整道门是死门"
    got = offenders([(orphan, (key,))], points)
    assert got and key in got[0], "植入孤儿权限位却没有被点名 —— 本门是死门"
    # 反向哨：真 key 喂进去不该被冤枉（否则上面那条门只是恒红）
    real = next(iter(sorted(points)))
    assert offenders([(orphan, (real,))], points) == []


# ───────────── ③ 前端这一端：`can(perms, "…")` 也必须是树上的位 ─────────────

# `can(perms, "a:b:c")` / `can(perms, "a:b:c") || …`：段数与形状门同尺（2–4 段）。
# 原本写死三段，于是 `can(perms, "scenario:run")` 这一类（实测前端有 6 个 2 段位：
# scenario:{read,create,update,delete,run} + skill:manage）根本不进分母——「0 未命中」
# 与「0 调用点」只有分母能区分（记忆第 21 条）。模式串（`*`、`api:*`、`-system:*`）
# 不是权限点，形状正则本身就把它排除（实测：`can(perms, "*")` 出现 0 次，通配一律走
# `matchPerm`），所以这条排除是防御不是依赖。
FE_CALL = re.compile(r"""can\(\s*perms\s*,\s*["']([a-z][a-z0-9_]*(?::[a-z][a-z0-9_]*){1,3})["']""")


def scan_frontend() -> list[tuple[Path, tuple[str, ...]]]:
    """web/src 下每个用 `can(perms, …)` 的字面量（测试文件除外）。"""
    rows: list[tuple[Path, tuple[str, ...]]] = []
    for path in sorted(_WEB_SRC.rglob("*.ts*")):
        if ".test." in path.name or path.suffix not in (".ts", ".tsx"):
            continue
        lits = tuple(FE_CALL.findall(path.read_text(encoding="utf-8-sig")))
        if lits:
            rows.append((path, lits))
    return rows


def test_frontend_perm_literals_are_projected_too():
    """前端按位放出的按钮，后端必须有一把同名钥匙——否则按钮按了必 403。

    方向与后端那两条相反但同源：后端多一把没投影的位 = 拒人时报一个界面上没有的名字；
    前端多一个没投影的位 = 按钮永远亮、永远 403。`file:file:create` 正是两头同时缺中间
    那一环（前端有、后端有、注册表没有），所以两头都要扫。
    """
    points = _perm_points()
    rows = scan_frontend()
    occurrences = sum(len(lits) for _, lits in rows)
    # 阈值按 2026-11-28 实测分母定：42 个文件 / 219 次出现（收窄到三段时是 32/149，
    # 差额全是 `scenario:*` 与 `skill:manage`）。
    assert len(rows) > 35 and occurrences > 180, (
        f"前端分母异常（文件 {len(rows)} / 出现 {occurrences}）——正则没扫到东西，本门是死门")
    bad = offenders(rows, points)
    assert bad == [], (
        "这些前端 can(perms, …) 的权限位不在权限树上（按钮会亮但按了必 403）：\n"
        + "\n".join(bad))


def test_frontend_scanner_is_alive_by_injecting_an_orphan(tmp_path, monkeypatch):
    """正对照：解析器认得出前端字面量、且孤儿位会被点名（第 21 条：正对照要打在解析器身上）。"""
    points = _perm_points()
    key = "zznotaperm:thing:do"
    f = tmp_path / "wired.tsx"
    f.write_text('const a = can(perms, "' + key + '");\n'
                 'const b = can(perms, "task:center:run");\n'
                 'const c = matchPerm(perms, "*");\n', encoding="utf-8")
    lits = FE_CALL.findall(f.read_text(encoding="utf-8"))
    assert lits == [key, "task:center:run"], "前端解析器没认出字面量：整条前端门是死门"
    # 段数覆盖：收窄到三段之前，这一类根本进不了分母，所以它必须有名字。
    assert FE_CALL.findall('const d = can(perms, "scenario:run");') == ["scenario:run"], \
        "两段位扫不到——正是本轮从 `a:b:c` 放宽前漏掉的那 6 位"
    assert FE_CALL.findall('const e = can(perms, "system:org:group:manage");') == \
        ["system:org:group:manage"], "四段位扫不到"
    got = offenders([(f, tuple(lits))], points)
    assert got and key in got[0], "孤儿位没被点名：" + str(got)
    assert all("task:center:run" not in g for g in got), "真位被冤枉了：" + str(got)
    # 模式串（`*`）不该被当成权限点扫进来（否则内置角色的通配会制造一片假红）
    assert FE_CALL.findall('const c = matchPerm(perms, "*");\n') == []
    assert FE_CALL.findall('const f = can(perms, "api:*");\n') == [], \
        "模式串被当成权限点：内置角色的通配会制造一片假红"
    # 正对照要打在「点名」那一句上。两个实测坑：
    # ① 直接把 scan_frontend 换成一条假记录，先红的是分母哨（1 > 35），不是点名句；
    # ② 而 pytest 的断言改写会把 `assert (1 > 35)` 连同那条记录整体拼进异常文本，注入的
    #    位名因此白出现在报错里 —— `key in str(exc)` 会白给，这条正对照看着有效其实是空的
    #    （2026-11-28 探针实测：`PROBE full len: 233`，命中来自 pytest 的 where 子句）。
    # 所以：保留真分母、只额外塞一条孤儿，并且认「哪一句红」（前缀）而不是认 token 是否存在。
    real = scan_frontend()
    monkeypatch.setattr("tests.test_d337_perm_key_parity.scan_frontend",
                        lambda: real + [(f, (key,))])
    try:
        test_frontend_perm_literals_are_projected_too()
    except AssertionError as exc:
        msg = str(exc)
        assert msg.startswith("这些前端"), "红的不是点名那一句，正对照没落在门上：" + msg[:160]
        assert key in msg, "点名句里没有注入的位名：" + msg[:200]
    else:
        raise AssertionError("前端门植入孤儿位却没有变红 —— 本门是死门")
