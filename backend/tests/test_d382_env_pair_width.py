"""D382 判据（环境变量 pair 宽度：写侧有门 + 读侧不硬解包）的常驻守卫。

台账 §210.20 量到的事实：环境写侧**一重宽度防御都没有**（`EnvCreateIn.config` 是
`dict[str, Any]`，`_validate_config` 只校 domains/http/fake_error），而读侧四处
`for k, v in ...` 硬解包 ⇒ 一行 3 元 `config.vars` 存得进来，之后
`resolve_env_layers` 每次解析 `ValueError` ⇒ 500（`core/errors.py:90` 兜底）。

本卡落地后（写侧在 `_validate_config` 对 vars/headers 补窄口径、读侧把 `resolve_env_layers`
的裸解包换成 `_clean_pairs` 的下标取用），本文件是**守卫形态**：下列性质在当前源码上
应当**全绿**——它们锁死「缺陷不再回来」。彩排期（§210.22，`.tmp/d382_pre/`）这些腿在
**基线**上应是 E1/E2/E4 红、E3 绿；修复把红腿翻成绿腿，判据函数体不变、只有叙述翻转。

腿（判据 = 一条性质，钉的是「这一个函数/这一段」，不扩到整文件）：
- E1 写侧必须管到 vars/headers（`_validate_config` 体里对 config 的 vars 与 headers 两键有读取）。
- E2 读侧不许裸解包（`resolve_env_layers` 体里无「二元 Name 目标 + 任意可迭代」的裸
  `for k, v in`；`for` 与推导式两种节点形状都算——§210.22 四分之一分子就漏在推导式上）。
- E3 阳性对照（四条尺子量一份「已修好」的合成源码必须全绿；不装正对照的「0 发现」只是对
  尺子的假设）。
- E4 窄端权威唯一（E4a 不在 vars/headers 那段循环里自己 `len(` 判宽度；E4b 必须调
  `pair_problems`——两条方向相反、缺一就有出路）。
- E5 写侧行为门（纯函数直调，零 DB）：3 元/dict/str 的 vars/headers 行 → 422；两元 → 放行。
- E6 读侧行为门（纯函数直调，零 DB）：脏行跳过、不抛；合法两元照常收成 `[k, v]`。

E5/E6 是「撞红过」的那条证据：静态尺子（E1–E4）证明结构规则，行为腿证明**改完的代码确实
按新口径跑**（§119/§120：「按构造能撞出」≠「撞红过」）。
"""
from __future__ import annotations

import ast
import pathlib

import pytest

from app.modules.env.services import _clean_pairs, _validate_config


def _backend() -> pathlib.Path:
    """解析到承载 `app/shared/pairs.py` 的 `backend/` 层；错路径直接抛，不静默 skip。"""
    here = pathlib.Path(__file__).resolve()
    for cand in (here.parents[1], *here.parents):
        for sub in ("", "backend"):
            root = cand / sub if sub else cand
            if (root / "app" / "shared" / "pairs.py").exists():
                return root
    raise AssertionError("找不到 backend 根（app/shared/pairs.py 不存在）⇒ 宁可抛，不静默 skip")


BACKEND = _backend()
ENV_SVC = BACKEND / "app" / "modules" / "env" / "services.py"

FIELDS = ("vars", "headers")


def _src(path: pathlib.Path) -> str:
    return path.read_text(encoding="utf-8-sig")


def _func(src: str, name: str):
    """按名字取函数（含 `async def`）。`AsyncFunctionDef` 不是 `FunctionDef` 子类。"""
    for n in ast.walk(ast.parse(src)):
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name == name:
            return n
    raise AssertionError("找不到函数 " + name + "（改名了就先改判据，别让门静默放过）")


def _fields_loop_vars(fn: ast.AST) -> dict[str, tuple[str, ...]]:
    """`for field in ("vars", "headers")` 里那个 `field` -> 它可能取到的 FIELDS 成员。

    覆盖面而非贴心：D379/D382 的修法形状就是「字段名放进一个元组里循环」，尺子只认
    `.get("vars")` 字面量会把「已修好」的源码读成「没读到 vars」⇒ E1 恒假门。
    """
    out: dict[str, tuple[str, ...]] = {}
    for n in ast.walk(fn):
        if isinstance(n, (ast.For, ast.AsyncFor)) and isinstance(n.target, ast.Name):
            if not isinstance(n.iter, (ast.Tuple, ast.List)):
                continue
            vals = tuple(
                e.value for e in n.iter.elts
                if isinstance(e, ast.Constant) and isinstance(e.value, str) and e.value in FIELDS
            )
            if vals:
                out[n.target.id] = vals
    return out


def _reads_config_keys(fn: ast.FunctionDef) -> set[str]:
    """函数体里对 `config` 的 `.get(...)` 读到的键（字面量键 + 循环变量键）。

    接收者形态三种：`config.get(...)`、`(config or {}).get(...)`、先把 `config or {}` 赋给
    局部名再 `.get(...)`——第三种要连赋值语句看，这里先收「被赋成 config-or-dict 的局部名」。
    """
    alias: set[str] = set()
    for n in ast.walk(fn):
        if isinstance(n, ast.Assign) and isinstance(n.value, ast.BoolOp):
            names = [x.id for x in ast.walk(n.value) if isinstance(x, ast.Name) and x.id == "config"]
            if names:
                for t in n.targets:
                    if isinstance(t, ast.Name):
                        alias.add(t.id)
    field_vars = _fields_loop_vars(fn)
    out: set[str] = set()
    for n in ast.walk(fn):
        if not (isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == "get"):
            continue
        recv_names = {x.id for x in ast.walk(n.func.value) if isinstance(x, ast.Name)}
        if not ("config" in recv_names or (recv_names & alias)):
            continue
        if n.args and isinstance(n.args[0], ast.Constant) and isinstance(n.args[0].value, str):
            out.add(n.args[0].value)
        elif n.args and isinstance(n.args[0], ast.Name) and n.args[0].id in field_vars:
            out.update(field_vars[n.args[0].id])
    return out


def _get_field_calls(node: ast.AST, field_vars: dict[str, tuple[str, ...]]) -> set[str]:
    """节点子树里对 FIELDS 的 `.get(...)` —— 认出「这一段是从 config 的哪一段取的」。"""
    out: set[str] = set()
    for n in ast.walk(node):
        if not (isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)
                and n.func.attr == "get" and n.args):
            continue
        a = n.args[0]
        if isinstance(a, ast.Constant) and a.value in FIELDS:
            out.add(a.value)
        elif isinstance(a, ast.Name) and a.id in field_vars:
            out.update(field_vars[a.id])
    return out


def _pair_field_loops(fn: ast.FunctionDef) -> list[int]:
    """`for item in <config 的 vars/headers>` 的行号——E4b 的分母（钉这段，不钉整文件）。"""
    field_vars = _fields_loop_vars(fn)
    return sorted(
        n.lineno for n in ast.walk(fn)
        if isinstance(n, (ast.For, ast.AsyncFor)) and _get_field_calls(n.iter, field_vars)
    )


def _bare_two_targets(fn) -> list[int]:
    """函数体里所有「目标恰为两个 Name 的裸解包」行号——`for` 语句**和推导式**都算。

    推导式的 `for` 不是 `ast.For`（挂在 `ast.comprehension.generators` 上），只认 `ast.For`
    会漏掉旧源码的 `[[str(k), str(v)] for k, v in cfg.get("headers") or []]`——那正是
    §210.22 记的四分之一分子。漏它的后果是**半修即绿**：两条 `for` 语句改安全迭代、
    推导式原样留着，E2 会绿而洞完好。
    """
    hits = []
    for n in ast.walk(fn):
        targets: list[ast.AST] = []
        if isinstance(n, (ast.For, ast.AsyncFor)):
            targets.append(n.target)
        elif isinstance(n, ast.comprehension):
            targets.append(n.target)
        for t in targets:
            if isinstance(t, ast.Tuple) and len(t.elts) == 2 \
                    and all(isinstance(e, ast.Name) for e in t.elts):
                hits.append(getattr(n, "lineno", t.lineno))
    return sorted(hits)


def _pair_width_len_lines(fn: ast.FunctionDef) -> list[int]:
    """在 vars/headers 那条循环里对循环变量调 `len(` 的行号——那才是「第二份 pair 宽度词表」。

    `len(domains)` 这种**不在这两条循环里**的长度判定不算：domains 用 `len(item) < 2` 判的是
    行形状、不是 pair 宽度，把它一起禁就是把门写成落盘即红。
    """
    field_vars = _fields_loop_vars(fn)
    targets: set[str] = set()
    for n in ast.walk(fn):
        if isinstance(n, (ast.For, ast.AsyncFor)) and _get_field_calls(n.iter, field_vars):
            for e in ast.walk(n.target):
                if isinstance(e, ast.Name):
                    targets.add(e.id)
    return sorted(
        n.lineno for n in ast.walk(fn)
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id == "len"
        and n.args and any(x.id in targets for x in ast.walk(n.args[0]) if isinstance(x, ast.Name))
    )


def _calls_authority(fn: ast.FunctionDef) -> bool:
    return any(isinstance(n, ast.Call)
               and ((isinstance(n.func, ast.Name) and n.func.id == "pair_problems")
                    or (isinstance(n.func, ast.Attribute) and n.func.attr == "pair_problems"))
               for n in ast.walk(fn))


FIXED_ENV_SVC = '''
from app.shared.pairs import pair_problems


def _validate_config(config):
    for field in ("vars", "headers"):
        for item in (config or {}).get(field) or []:
            problems = pair_problems(item, allow_meta=False)
            if problems:
                raise ValueError(problems[0])
    domains = (config or {}).get("domains")
    if domains is not None and len(domains) > 10:
        raise ValueError("too many")


async def resolve_env_layers(db, project_id, env_id):
    rows = []
    for row in (cfg.get("vars") or []):
        rows.append(normalize_pair(row))
    return rows
'''


def test_e1_write_side_must_gate_vars_and_headers() -> None:
    """E1：`_validate_config` 必须读到 `vars` 与 `headers` 两键（旧码只读 domains/http/fake_error）。"""
    assert ENV_SVC.exists(), "ENV_SVC 路径解析失败：" + str(ENV_SVC)
    keys = _reads_config_keys(_func(_src(ENV_SVC), "_validate_config"))
    missing = [f for f in FIELDS if f not in keys]
    assert not missing, (
        "环境写侧没管这几段：" + str(missing) + "｜实测读到：" + str(sorted(keys))
        + "｜后果：非 2 元行存得进来，`resolve_env_layers` 每次解析 ValueError → 500")


def test_e2_read_side_must_not_barely_unpack() -> None:
    """E2：`resolve_env_layers` 不许裸解包——钉这一个函数，不扩到整文件。"""
    hits = _bare_two_targets(_func(_src(ENV_SVC), "resolve_env_layers"))
    assert not hits, (
        "resolve_env_layers 里有裸的两元解包，行号 " + str(hits)
        + " ⇒ 脏行让整次环境解析抛 ValueError（无 try）而不是只丢那一行"
        + "｜`for` 与推导式都算；477 那格解的是 476 的产物，修好 476 后按构造安全，"
        "仍留在分子里是口径选择：本腿钉「这一个函数零裸解包」的结构规则")


def test_e3_positive_control_rulers_can_go_green() -> None:
    """E3：四条尺子量同一份「已修好」的合成源码必须全绿，否则上面的红/绿都没资格被引用。"""
    fixed_validate = _func(FIXED_ENV_SVC, "_validate_config")
    keys = _reads_config_keys(fixed_validate)
    assert all(f in keys for f in FIELDS), (
        "正对照自身没过 E1 的形状（实测读到 " + str(sorted(keys)) + "）⇒ E1 是恒假门")
    assert not _bare_two_targets(_func(FIXED_ENV_SVC, "resolve_env_layers")), \
        "正对照自身没过 E2 的形状 ⇒ E2 是恒假门"
    assert _pair_field_loops(fixed_validate), "正对照没有 vars/headers 循环 ⇒ E4 的分母是空的"
    assert not _pair_width_len_lines(fixed_validate), "正对照自身没过 E4a ⇒ E4a 恒假"
    assert _calls_authority(fixed_validate), "正对照自身没过 E4b ⇒ E4b 恒假"


def test_e4_no_second_pair_vocab_in_env() -> None:
    """E4：宽度口径只许在 `shared/pairs.py`——env 侧既不许自己 `len(` 判宽度，也不许绕过权威。

    两条子腿方向相反，缺一条门就有出路：
    E4a 不许在 vars/headers 那段循环里对行调 `len(`（第二份词表）；
    E4b 必须真的调用 `pair_problems`（否则「没写 len」也可以是压根没校验——E1 的红正是这一格）。
    """
    fn = _func(_src(ENV_SVC), "_validate_config")
    lens = _pair_width_len_lines(fn)
    assert not lens, (
        "env 侧在自己判 pair 宽度（行号 " + str(lens) + "）⇒ 第二份词表；"
        "宽度只许 `shared/pairs.py` 说了算")
    assert _calls_authority(fn), (
        "`_validate_config` 没调用 `pair_problems` ⇒ 写侧对 vars/headers 零宽度防御，"
        "3 元/dict/字符串行全存得进来（台账 §210.20 实测）")


def test_e5_write_side_rejects_non_two_tuplet() -> None:
    """E5（行为门，纯函数直调）：写侧对 vars/headers 真拦非两元行、放行两元行。

    静态 E1 只证明「读到了 vars/headers 这两个键」，没证明「读到了就按窄口径拦」。这条把
    `_validate_config` 真正跑一遍，3 元/dict/str 各撞一次 422，两元对照放行。
    """
    from app.core.errors import ApiError
    # 两元合法 → 不抛
    _validate_config({"vars": [["a", "1"]], "headers": [["Host", "x"]],
                     "domains": [["", "http://d"]], "http": {"follow_redirects": True},
                     "fake_error": {"enabled": False}})
    # 3 元 vars（旧码静默放行、读侧硬解包 500 的那格）→ 422
    with pytest.raises(ApiError) as e:
        _validate_config({"vars": [["a", "1", "meta"]]})
    assert e.value.http_status == 422 and "vars" in e.value.message
    # dict 行 headers → 422
    with pytest.raises(ApiError) as e:
        _validate_config({"headers": [{"k": "v"}]})
    assert e.value.http_status == 422 and "headers" in e.value.message
    # 裸字符串 vars 行 → 422
    with pytest.raises(ApiError) as e:
        _validate_config({"vars": ["just-a-string"]})
    assert e.value.http_status == 422 and "vars" in e.value.message
    # 一元 vars 行 → 422
    with pytest.raises(ApiError) as e:
        _validate_config({"vars": [["only-key"]]})
    assert e.value.http_status == 422 and "vars" in e.value.message
    # 四元 vars 行也必须拒（窄口径）：这是**钉 allow_meta=False 的判别输入**——
    # 接口参数允许四元（allow_meta=True，「必填/描述」两位），环境 vars/headers 是窄的，
    # 四元存进来读侧照样硬解包 500。改成 allow_meta=True 这条就绿了 ⇒ 它把窄宽两口径分开。
    with pytest.raises(ApiError) as e:
        _validate_config({"vars": [["k", "v", "1", "desc"]]})
    assert e.value.http_status == 422 and "vars" in e.value.message
    with pytest.raises(ApiError) as e:
        _validate_config({"headers": [["H", "v", "1", "desc"]]})
    assert e.value.http_status == 422 and "headers" in e.value.message


def test_e6_read_side_skips_dirty_rows_not_raise() -> None:
    """E6（行为门，纯函数直调）：读侧 `_clean_pairs` 跳过脏行、不抛，两元行照收成 [k, v]。

    这条钉的是「存量脏行不再把整个环境 500」：一行 3 元混在一堆两元里，产物只含合法两元，
    不抛 ValueError。对应 resolve_env_layers 里五个解包点现在全走它。
    """
    got = _clean_pairs([["a", "1"], ["b", "2"], ["c", "3", "meta"], {"k": "v"},
                        "junk", ["only-key"]])
    assert got == [["a", "1"], ["b", "2"]], got
    # 非 list（历史行可能是 dict/None/str）一律空，不抛
    assert _clean_pairs(None) == []
    assert _clean_pairs({"k": "v"}) == []
    assert _clean_pairs("not-a-list") == []
    assert _clean_pairs([]) == []
    # 非 str 行（如 [1, 2]）不满足权威的「每项必须字符串」⇒ 与脏行同格跳过、不硬转。
    # 写侧现在只放行全 str 的两元行，非 str 行本就是写侧拦下的形状，读侧跳过它是对的。
    assert _clean_pairs([[1, 2]]) == []
