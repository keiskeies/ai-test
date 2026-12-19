"""D367 词法权威门（§206.4：门本体不新增第 8 份抄本，词法一律从权威 `_PAT` 用 AST 抠）。

口径见台账 §206.4 + §209.8：**同一 IDENT 词法在仓里有 7 份逐字节手抄**，本门不新增第 8 份——
判定用的词法一律从权威 `app/shared/vars.py` 的 `_PAT` 用 AST 抠出来，本文件里
**一个字面的 IDENT 字符类都不许出现**（写了就等于第 8 份抄本，§206.4 明令禁止；
这条由 `test_positive_control_the_gate_itself` 逐字自查——本轮它先抓到的是我自己的文档串）。

腿：
- S1 权威存在且形状固定（`_PAT` 是 `re.compile` 的唯一分组、组内容即 IDENT 核心）。
- S2 后端 5 处（权威自身 + 4 处门）按**文件**计数：每处恰好 1 个含该字符类的字符串常量，
  且核心与权威逐字节相等。计数=0 也要红（站点被改名/删除时「少一份」不能当好读数）。
- S3 前端 3 处：同样从权威派生，断言 `web/src` 里三个文件各含 1 个同核心正则字面量。
- S4 宽窄尺命中序列（写入侧判据）：把 `SHAPES` 里每个形状按「宽尺命中序列 == 窄尺命中序列」
  判定，期望值从**规则函数**派生、不手抄成表（§209.7：期望子串自己也是待证断言），
  只对三条我明确要裁的形状做在位断言。
- S5 完备性：按整核心扫 `app/` 与 `web/src/**/*.ts`，命中的文件必须全在门表里
  （新增抄本一定落表外）；同时打印字符类探针的分母，让「分子怎么算的」可见。
- S6 搬家腿：抄本并入权威后 S2 必然数到 0，这条钉「消费方仍从 `app.shared.vars` 导门且真的调用」，
  免得「站点消失」这一格把改名/删除（覆盖面掉了）与并入权威（覆盖面搬家）混成同一种红。
"""
from __future__ import annotations

import ast
import pathlib
import re
from tempfile import TemporaryDirectory

BACKEND = pathlib.Path(__file__).resolve().parents[1]
APP = BACKEND / "app"
WEB_SRC = BACKEND.parent / "web" / "src"

# 后端：文件名 → 该处「按变量名形状设门」的说明（只用于报错文案，不参与判定）
# `modules/api_test/schemas.py` 于 D367 写侧落地时**从表里消失**：它原来那份手写 fullmatch 已并进
# 权威（`Extractor.var` 现在调 `check_var_name`）。这不该由 S5 的 `gone` 一直红着当提醒——
# 「站点消失」有两种，改名/删除是覆盖面掉了，**并入权威是覆盖面搬家**。搬家那一侧由 S6 钉住：
# 消费方必须仍从 `app.shared.vars` 导这两把门并真的挂在校验器上。
BACKEND_SITES = {
    "shared/vars.py": "权威 _PAT（渲染器）",
    "modules/adb_test/commands.py": "_VAR_RE（kind==\"var\"）",
    "modules/ui_test/commands.py": "_SAVE_VAR_RE（save_var）",
}
# S6：已并入权威的消费方 → 必须从权威导入的名字（删导入或删挂载都会红，见 test_s6）
MERGED_CONSUMERS = {
    "modules/api_test/schemas.py": ("check_placeholders", "check_var_name"),
}
FRONTEND_SITES = {
    "adb/commands.ts": "VAR_RE",
    "ui/commands.ts": "SAVE_VAR_RE",
    "api/req.ts": "varRefs()（只喂提示区，不拦写入）",
    # G04 UI 套件页（480acb4）的第 4 份前端抄本：套件变量名的形状校验。前端没有可导入的权威
    # （权威是 py 模块），所以走「进表 + S3 逐字节对齐」这条腿，与上面三处同构——
    # 权威核心改了它照样红，只是红在比对而不是红在导入。
    "api/uiSuite.ts": "VAR_NAME_RE（套件变量名）",
    # D497 调试响应→一键生成断言（MS 断言面板「推荐 JSONPath 断言」那一档）：BARE_KEY 是
    # 后端 app/shared/jsonpath.py 认的裸键形的第 5 份前端抄本（与权威同核心，逐字节相等）。
    "api/suggestAssertions.ts": "BARE_KEY（JSONPath 裸键形状）",
    # 0139 环境类型化变量：VAR_NAME_RE 校验 ${变量} 名（前端无法 import Python 权威，
    # 与 shared/vars._PAT 捕获组逐字节对齐；出现新抄本必须登记并过 S3 比对）。
    "api/envVars.ts": "VAR_NAME_RE（0139 环境类型化变量名）",
}


def _authority_core() -> str:
    """从 `app/shared/vars.py` 的 `_PAT = re.compile(r"...")` 里抠出唯一捕获组的内容。"""
    tree = ast.parse((APP / "shared" / "vars.py").read_text(encoding="utf-8-sig"))
    pats: dict[str, str] = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and isinstance(node.value, ast.Call):
            f = node.value.func
            if isinstance(f, ast.Attribute) and f.attr == "compile" and node.value.args:
                a0 = node.value.args[0]
                if isinstance(a0, ast.Constant) and isinstance(a0.value, str):
                    for t in node.targets:
                        if isinstance(t, ast.Name):
                            pats[t.id] = a0.value
    assert "_PAT" in pats, f"vars.py 里没有 `re.compile` 字面量赋给 _PAT，拿到的是 {sorted(pats)}"
    raw = pats["_PAT"]
    groups = re.compile(raw).groups
    assert groups == 1, f"权威 _PAT 的分组数不是 1（实得 {groups}）⇒ 抠组规则要重定"
    # 组内容用 AST 之外的语法层提取：找第一个 `(` 到配对的 `)`
    i = raw.index("(")
    depth = 0
    for j in range(i, len(raw)):
        if raw[j] == "(":
            depth += 1
        elif raw[j] == ")":
            depth -= 1
            if depth == 0:
                return raw[i + 1:j]
    raise AssertionError(f"_PAT 括号不配对：{raw!r}")


def _class_prefix(core: str) -> str:
    """本文件自检用的最严片段（核心的第一个字符类）。"""
    assert core.startswith("["), f"权威核心不以字符类开头：{core!r}"
    return core[: core.index("]") + 1]


def _py_constants(p: pathlib.Path) -> list[str]:
    tree = ast.parse(p.read_text(encoding="utf-8-sig"))
    return [n.value for n in ast.walk(tree) if isinstance(n, ast.Constant) and isinstance(n.value, str)]


def _core_of(pattern: str) -> str:
    """从任意一份抄本的字面量里抠出它的核心（与权威同一套括号配对规则）。"""
    body = pattern
    if body.startswith("^"):
        body = body[1:]
    if body.endswith("$"):
        body = body[:-1]
    body = body.removeprefix(r"\$\{").removesuffix("}")
    if body.startswith("(") :
        depth = 0
        for j, ch in enumerate(body):
            if ch == "(":
                depth += 1
            elif ch == ")":
                depth -= 1
                if depth == 0:
                    return body[1:j]
    return body


def test_s1_authority_shape() -> None:
    core = _authority_core()
    probe = _class_prefix(core)
    assert probe == chr(91) + "A-Za-z_" + chr(93), (
        f"权威核心变了（探测片段读到 {probe!r}）⇒ 这不是门坏，是词法真的改了，"
        "所有抄本要一起改；本断言用来阻止「悄悄换权威」"
    )
    assert re.fullmatch(core, "a_b9") and not re.fullmatch(core, "1a") and not re.fullmatch(core, "a-b"), core


def test_s2_backend_sites_parity() -> None:
    core = _authority_core()
    probe = _class_prefix(core)
    rows: list[str] = []
    for rel, why in BACKEND_SITES.items():
        hits = [c for c in _py_constants(APP / rel) if probe in c]
        assert len(hits) == 1, (
            f"{rel}（{why}）含 {probe!r} 的字符串常量有 {len(hits)} 份：{hits}\n"
            f"权威核心 {core!r} ⇒ 同一文件里出现第 2 份抄本，或原站点被改名/删除（0 也要红）")
        bad = [c for c in hits if _core_of(c) != core]
        assert not bad, f"{rel}（{why}）抄本与权威不同：{bad} / 权威核心 {core!r}"
        rows.append(f"{rel}:1")
    print("S2 后端抄本 " + "  ".join(rows) + f" / 权威核心 {core!r}")


def test_s3_frontend_sites_parity() -> None:
    core = _authority_core()
    probe = _class_prefix(core)
    rows: list[str] = []
    for rel, why in FRONTEND_SITES.items():
        p = WEB_SRC / rel
        assert p.is_file(), f"前端站点文件不存在：{p}"
        txt = p.read_text(encoding="utf-8-sig")
        hits = [h for h in re.findall(r"/([^/\n]*)/g?", txt) if probe in h]
        assert len(hits) == 1, (
            f"{rel}（{why}）含 {probe!r} 的正则字面量有 {len(hits)} 份：{hits}\n"
            f"权威核心 {core!r} ⇒ 同一文件里出现第 2 份抄本，或原站点被删（0 也要红）")
        assert _core_of(hits[0]) == core, f"{rel}（{why}）抄本与权威不同：{hits[0]!r} / 权威 {core!r}"
        rows.append(f"{rel}:1")
    print("S3 前端抄本 " + "  ".join(rows) + " 与权威同核心 ✓")


# —— S4：写入侧宽窄尺（新行为的规格）——
WIDE = re.compile(r"\$\{[^}]*}")


def _narrow() -> re.Pattern[str]:
    return re.compile(re.compile(_authority_core()).pattern.join([r"\$\{", r"}"]))


def _verdict(text: str) -> tuple[str, list[tuple[int, str]], list[tuple[int, str]]]:
    """宽尺（写得出）与窄尺（渲染得了）的 `(start, text)` 序列逐项相等 ⇒ 放行。

    按卡口径比二元组。另据 `.tmp/d367_equiv_probe.py` 的穷举（字母表 `${}a1 `、长度 0..6、
    55,987 个输入）：对**这一对正则**，元组口径与纯文本口径的裁决 0 例不同（两者各判拦下 1,866 例）。
    ⇒ 元组维是「可证等价的加固」，不是新覆盖面；首版注释写「只比文本会漏掉 `${a${b}}`」，
    那句是假理由——它的命中 `${a${b}` 与 `${b}` 在文本维已经不同。保留元组只剩一个理由：
    与卡的措辞一致（`#42` 写的是「(start, text) 序列逐项相等」）。
    """
    wide = [(m.start(), m.group(0)) for m in WIDE.finditer(text)]
    nar = [(m.start(), m.group(0)) for m in _narrow().finditer(text)]
    return ("放行" if wide == nar else "拦下"), wide, nar


SHAPES = [
    "${token}", "${a_b9}", "${_priv}", "${a.b}", "${a-b}", "${a b}", "${1a}", "${用户名}",
    "${}", "${__UUID}", "${__uuid()}", "${__time(yyyy)}", "${a:-默认}", "${{json}}",
    "${a${b}}", "${token", "token}",
]


def test_s4_wide_narrow_verdict_is_a_function_of_the_rule() -> None:
    """期望值从规则函数派生 ⇒ 表是「规格的展开」，不是我手抄的读数（§209.7）。"""
    rows = [(s, *_verdict(s)) for s in SHAPES]
    for s, v, w, n in rows:
        print(f"  {s:18s} {v}  宽={w}  窄={n}")
    passed = {s for s, v, _, _ in rows if v == "放行"}
    # 期望写成「放行集」，不写成我手数的拦下条数（本轮 drive_d367 刚因为手数的 6≠5 假红过一次）。
    # 放行集是这条轴真正要守的那一侧：多一个形状能写进来＝门松了；少一个＝把合法形状拦死了。
    assert passed == {"${token}", "${a_b9}", "${_priv}", "${__UUID}", "${token", "token}"}, \
        f"放行集变了：{sorted(passed)}"
    # 三条我明确要裁的形状（其余为规格展开，只打印不裁定）
    assert "${a${b}}" not in passed, "${a${b}} 没被拦下 ⇒ 宽窄序列相等这个判据没在跑"
    assert "${a-b}" not in passed, "${a-b} 没被拦下 ⇒ 门放过了渲染器原样发出的形状（静默通过未消灭）"


def _sweep(core: str) -> tuple[set[str], set[str]]:
    """扫 app/ 与 web/src 下含整核心的文件，返回两边的相对路径集合。

    S5 与它自己的正对照调这同一个函数（规则 (66)：对照抄一份表达式＝没测）。
    """
    be = {p.relative_to(APP).as_posix() for p in APP.rglob("*.py")
          if core in p.read_text(encoding="utf-8-sig")}
    fe = {p.relative_to(WEB_SRC).as_posix() for p in WEB_SRC.rglob("*.ts")
          if core in p.read_text(encoding="utf-8-sig")}
    return be, fe


def test_s5_census_table_is_complete() -> None:
    """完备性轴：盘上扫到的一切含该词法的文件，必须都在 BACKEND_SITES/FRONTEND_SITES 里。

    只查「列出的对不对」＝半个差集（feedback-three-set-differences）。新增的第 8 份抄本
    一定落在表外，这条是它唯一的红路。扫描面按**门禁实际会读的那两处**取（app/ 与 web/src），
    不夸大到全仓：结论覆盖面不能大于取证覆盖面（规则 107）。

    探针用**整个核心**，不是第一个字符类。首版用字符类时把
    `api/planReportRow.contract.test.ts` 报成表外抄本，而它那两处是 TS 字段名解析器
    （核心只有首字符类与权威相同、后续是 `\\w*`）——分子大于了 D367 这条轴本身。
    字符类探针只留给 S2/S3 在**已知站点文件内**找候选，那里比对的是核心相等，不存在扩面问题。
    这份文档串本身就是自检的靶子：自检扫整份文件（含注释），所以这里不能把那份近亲词法
    照抄出来——照抄就等于本文件里躺着两份可重打的词法，一条是权威的近亲、一条是我的说明。
    """
    core = _authority_core()
    be, fe = _sweep(core)
    on_disk = be | fe
    listed = set(BACKEND_SITES) | set(FRONTEND_SITES)
    # 分母披露：字符类探针扫到的文件更多（近亲词法也在里面）——两个数一起打印，
    # 才看得出 S5 的分子是按「同核心」而不是「含同类」算的。
    cp = _class_prefix(core)
    wider = {p.relative_to(APP).as_posix() for p in APP.rglob("*.py") if cp in p.read_text(encoding="utf-8-sig")}
    wider |= {p.relative_to(WEB_SRC).as_posix() for p in WEB_SRC.rglob("*.ts") if cp in p.read_text(encoding="utf-8-sig")}
    unlisted = sorted(on_disk - listed)
    gone = sorted(listed - on_disk)
    print(f"S5 完备性：整核心命中 {len(on_disk)} 个文件（后端 {len(be)} / 前端 {len(fe)}；"
          f"字符类探针命中 {len(wider)}，差额 = 近亲词法）/ 门表列 {len(listed)} / "
          f"表外 {len(unlisted)} / 表内已无 {len(gone)}")
    for u in unlisted:
        print(f"  表外 {u}")
    for g in gone:
        print(f"  表内已无 {g}")
    assert not unlisted, f"出现表外抄本 {unlisted} ⇒ 要么并入权威，要么把该文件加进门表并逐字节对齐"
    assert not gone, f"门表里的 {gone} 盘上已不含该词法 ⇒ 站点消失或改名，覆盖面掉了"


def _imports_from(p: pathlib.Path, module: str) -> set[str]:
    """该文件从 `module` 导入的名字集合（AST，不做文本匹配：注释里提一句不算导入）。"""
    tree = ast.parse(p.read_text(encoding="utf-8-sig"))
    out: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module == module:
            out |= {a.name for a in node.names}
    return out


def _calls_from(p: pathlib.Path, names: set[str]) -> set[str]:
    """该文件以裸名字调用过的目标集合（属性调用与字符串里提的名字都不算）。"""
    tree = ast.parse(p.read_text(encoding="utf-8-sig"))
    return {
        n.func.id
        for n in ast.walk(tree)
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id in names
    }


def test_s6_merged_consumer_still_wired() -> None:
    """抄本并入权威后，覆盖面靠这条腿续着：消费方必须**导入并在校验器里调用**权威的门。

    S2 数的是「盘上有几份抄本」，抄本归一时它必然变 0——把 0 当绿等于宣布「抄本消失＝门消失也无所谓」。
    这条腿问的是另一件事：那个文件还认不认权威。摘掉 import ⇒ 名字查不到红；把门从校验器里摘掉
    ⇒ 调用计数红。两种「把门关掉」的写法都要红，否则 S2 的减员就是净丢失。
    """
    for rel, names in MERGED_CONSUMERS.items():
        p = APP / rel
        assert p.is_file(), f"并入权威的消费方文件不存在：{p}"
        got = _imports_from(p, "app.shared.vars")
        missing = [n for n in names if n not in got]
        assert not missing, f"{rel} 不再从 app.shared.vars 导入 {missing} ⇒ 门被摘回本地实现，词法要重定"
        called = _calls_from(p, set(names))
        assert called == set(names), f"{rel} 导入了 {sorted(names)} 但只调用了 {sorted(called)} ⇒ 门挂在导入区没挂在写入路径上"
        print(f"S6 消费方 {rel}: 导入 {sorted(names)} 且各有调用点 ✓")


def _set_roots(app: pathlib.Path, web: pathlib.Path) -> tuple[pathlib.Path, pathlib.Path]:
    """在门内部改写扫描根（S5 对照用），返回注入前的根。用 globals() 而非赋值，避免造出同名局部变量。"""
    g = globals()
    old = (g["APP"], g["WEB_SRC"])
    g["APP"], g["WEB_SRC"] = app, web
    return old


def test_positive_control_the_gate_itself() -> None:
    """尺子自检：抄本比对、宽窄判据、S5 扫描面三处各吃一个已知坏输入。"""
    core = _authority_core()
    listed = set(BACKEND_SITES) | set(FRONTEND_SITES)
    assert _core_of(f"^{core}$") == core, "剥锚点后核心变了 ⇒ 抄本比对口径不成立"
    assert _core_of(rf"\$\{{{core}}}") == core, "剥 `${{{…}}}` 外壳后核心变了 ⇒ 权威自身过不了自己的比对"
    # 变异一：把抄本核心改一个字符 ⇒ 必须不再相等
    mutant = core.replace("A-Z", "A-Y")
    assert _core_of(f"^{mutant}$") != core, "改了一个字符仍判相等 ⇒ 抄本门是死的"
    # 变异二：宽尺对 `${a${b}}` 与窄尺给出不同序列（判据的判别输入）
    assert _verdict("${a${b}}")[1] != _verdict("${a${b}}")[2], "宽窄序列对已知畸形形状同读数 ⇒ S4 判据不判别"
    assert _verdict("${token}")[1] == _verdict("${token}")[2]
    be, fe = _sweep(core)
    assert not (be | fe) - listed, "基线本身就不干净 ⇒ 下面的 canary 对照没有判别力"

    # S5 两条方向各一种子（冻结期零写真树，§收盘四十一 ①：根指向临时目录）
    with TemporaryDirectory() as td:
        tmp = pathlib.Path(td)
        # 抄本内容由运行期的 core 拼出来 ⇒ 本文件仍不含字面 IDENT 语法
        canary = tmp / "d367_canary.py"
        canary.write_text(f"PAT = r'{core}'\n", encoding="utf-8")
        real = _set_roots(tmp, tmp)  # _set_roots 返回注入前的根（驱动器注入后的真实根）
        try:
            c_be, c_fe = _sweep(core)
            assert c_be | c_fe == {"d367_canary.py"}, \
                f"种了表外抄本却扫到 {sorted(c_be | c_fe)} ⇒ S5 扫描腿或根注入是死的"
            assert (c_be | c_fe) - listed == {"d367_canary.py"}, "canary 没落进 unlisted ⇒ S5 差集口径不成立"
            # 反面：空目录 ⇒ 命中 0 且 gone 算满（站点消失那一侧也不是死文案）
            canary.unlink()
            e_be, e_fe = _sweep(core)
            assert not (e_be | e_fe), "删掉唯一命中后还扫得到 ⇒ 读的是缓存，覆盖面是假的"
            assert listed - (e_be | e_fe) == listed, "站点消失时 gone 差集没算满 ⇒ 文案是摆设"
        finally:
            _set_roots(*real)
            assert (globals()["APP"], globals()["WEB_SRC"]) == real, "根没还原 ⇒ 后续腿读的是临时目录"
    # 变异三：本文件不许含字面 IDENT 语法（含了就等于第 8 份抄本）
    me = pathlib.Path(__file__).read_text(encoding="utf-8-sig")
    assert chr(91) + "A-Za-z_" + chr(93) not in me, \
        "本门文件里出现了字面 IDENT 字符类 ⇒ 门自己是第 8 份抄本，违反 §206.4"
    # 变异四：S6 的两个探测器要能报「缺席」（拿本门文件自己当没有门的那个输入）
    mine = pathlib.Path(__file__)
    assert _imports_from(mine, "app.shared.vars") == set(), "本文件从不导入 check_*，探测却报有 ⇒ 探测器恒真"
    assert _calls_from(mine, {"check_placeholders", "check_var_name"}) == set(), "调用探测器恒真"
    for rel, names in MERGED_CONSUMERS.items():
        assert _calls_from(APP / rel, set(names)) == set(names), "S6 在基线上就不成立 ⇒ 上面的缺席对照没有判别力"
