"""caplog 尺子卫生门：`"testpilot"` logger 不许被 alembic 静默（2026-12-06）。

## 为什么这张文件存在

排查 D411 时撞到过一个**完全无声**的假绿：`tests/test_d411_flag_globals.py` 六条
行为腿断言 `len(_warns(caplog, ...)) == 1`，实际拿到的是 `[]`，而**同一个测试单跑必绿**，
把它放在别的测试后面就红。根因两句话：

1. `backend/migrations/env.py` 里 `fileConfig(config.config_file_name)` 用的是
   **默认 `disable_existing_loggers=True`**；
2. `backend/alembic.ini` 的 `[loggers] keys = root,sqlalchemy,alembic` **没列 `testpilot`**。

于是 `tests/conftest.py` 那个 session 夹具跑 `command.upgrade(cfg, "head")` 时，
凡此刻 `"testpilot"` logger **已经存在**，`logging` 就把它 `disabled = True` 且**永久**。
中招与否取决于导入顺序：`test_adb_heartbeat.py` 只在测试体里 import `heartbeat`，
logger 在 upgrade **之后**才建 ⇒ 全绿；而任何在 collection 期就 import 了
`app.core.service` / `adb_test.heartbeat` 这类建 logger 的模块的文件 ⇒ 之后整进程
`caplog` 恒空。

坑在于**所有护栏都显示正常**：`caplog.at_level` 照设 handler 级别、
`caplog.records` 结构完好、`logging.disable` 读数正常，只有
`isEnabledFor(WARNING)` 恒 False。仓里几十处 `caplog` 断言全在这个射程内。

所以这里钉两件事：
  ① `migrations/env.py` 显式传 `disable_existing_loggers=False`（静态，与顺序无关）；
  ② **这个 flag 真能改变命运**（行为，跑真 `alembic.ini`，见 `_run_probe`）。
"""
from __future__ import annotations

import ast
import configparser
import logging
import subprocess
import sys
import textwrap
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
ENV_PY = BACKEND / "migrations" / "env.py"
ALEMBIC_INI = BACKEND / "alembic.ini"

#: 全仓产品日志用的 logger 名（`app/core/errors.py`、`app/core/service.py`、
#: `app/modules/adb_test/heartbeat.py` 等都往这枚上挂）。
APP_LOGGER = "testpilot"


def _fileconfig_kwargs(src: str) -> list[ast.keyword]:
    """从源码里取出**所有** `fileConfig(...)` 调用的关键字实参名。"""
    calls: list[ast.keyword] = []
    for node in ast.parse(src).body:
        for sub in ast.walk(node):
            if (
                isinstance(sub, ast.Call)
                and isinstance(sub.func, ast.Name)
                and sub.func.id == "fileConfig"
            ):
                calls.extend(sub.keywords)
    return calls


# ① 静态：env.py 必须显式关掉 disable_existing_loggers —— 与导入顺序无关，恒可判。
def test_env_py_keeps_existing_loggers_alive() -> None:
    src = ENV_PY.read_text(encoding="utf-8")
    kws = _fileconfig_kwargs(src)
    assert kws, f"{ENV_PY} 里没有 fileConfig 调用，本门已随重构失效"
    hit = [k for k in kws if k.arg == "disable_existing_loggers"]
    assert hit, "env.py 的 fileConfig 没传 disable_existing_loggers：alembic 默认 True，会永久静默 testpilot"
    assert all(isinstance(k.value, ast.Constant) and k.value.value is False for k in hit), (
        "disable_existing_loggers 必须显式 False（True/其它值都会把 testpilot logger 打成 disabled）"
    )


# 尺子 sanity：上面那条是"缺失即红"的门，先证明**这个谓词看得见阳性**。
def test_static_gate_predicate_can_see_the_bug() -> None:
    broken = "from logging.config import fileConfig\nfileConfig('alembic.ini')\n"
    assert _fileconfig_kwargs(broken) == [], "谓词看不见不带 flag 的调用 ⇒ ① 是恒绿的假门"
    also_broken = "from logging.config import fileConfig\nfileConfig('a', disable_existing_loggers=True)\n"
    bad = [k for k in _fileconfig_kwargs(also_broken) if k.arg == "disable_existing_loggers"]
    assert len(bad) == 1
    assert not (isinstance(bad[0].value, ast.Constant) and bad[0].value.value is False), (
        "谓词看不见 disable_existing_loggers=True ⇒ ① 只挡住了漏写、挡不住写反"
    )


# ② 行为：跑**真 alembic.ini**，证明两种 flag 的差别是真的，而不是我的读码想象。
_PROBE = textwrap.dedent(
    """
    import logging, sys
    from logging.config import fileConfig
    logging.getLogger(%(name)r)                 # 先存在，才谈得上"被现有 logger 静默"
    fileConfig(%(ini)r, disable_existing_loggers=%(flag)s)
    print(logging.getLogger(%(name)r).disabled)
    """
)


def _run_probe(name: str, flag: str) -> bool:
    """在**子进程**里跑探针。

    必须子进程：`disable_existing_loggers=True` 会把**本测试进程**的 testpilot logger
    一起打成 disabled，而且不可逆（没有 API 恢复 fileConfig 的批量禁用）。在进程内做
    阳性对照，等于亲手把这个 session 的后半截全变成假绿——正是本文件要防的事。
    """
    code = _PROBE % {"name": name, "ini": str(ALEMBIC_INI), "flag": flag}
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, cwd=str(BACKEND))
    assert out.returncode == 0, out.stderr
    return out.stdout.strip() == "True"


def test_alembic_ini_really_omits_the_app_logger() -> None:
    """前提核对：ini 没列 testpilot ⇒ env.py 那个 flag 是**必需**的而不是装饰。

    红了有两种读法，都得改东西：要么 ini 被改过（那 flag 变冗余，本门可撤，但要连
    `test_env_py_keeps_existing_loggers_alive` 的注释一起更新）；要么 logger 名换了
    （那全仓口径要跟着换）。不许只是把这条断言删掉。
    """
    cp = configparser.ConfigParser()
    cp.read(ALEMBIC_INI, encoding="utf-8")
    keys = [k.strip() for k in cp.get("loggers", "keys", fallback="").split(",") if k.strip()]
    assert keys, "alembic.ini 没有 [loggers] keys，本门失去意义"
    assert _run_probe(APP_LOGGER, "True") is True, (
        f"真 ini + True 都没有把 `{APP_LOGGER}` 打成 disabled ⇒ ini 已列它，前提变了，见 docstring"
    )


def test_the_flag_actually_saves_the_logger() -> None:
    """同一枚 ini、同一枚 logger，只差那个 flag —— 证明修复真的起作用。

    刻意做成**成对实验**而不是只测 False 一侧：`disable_existing_loggers=False` 在语义上
    不可能禁用任何东西，单独断言它"没禁用"是恒真句、不构成证据（只有把它和同名的 True
    那次放在一起，False 这一侧才说明"是 flag 救了它"）。

    canary 用独立名字：证明的是 ini 驱动的"没在 [loggers] 里 ⇒ 被禁"这条规则本身，
    而不是恰好命中某个 special-case 名字。
    """
    canary = "testpilot_canary_logger"
    disabled_with_true = _run_probe(canary, "True")
    disabled_with_false = _run_probe(canary, "False")
    assert disabled_with_true is True, "canary 在 True 下都没被禁 ⇒ ini 或 logging 语义变了，本门失去意义"
    assert disabled_with_false is False, "flag=False 仍被禁 ⇒ env.py 那处修复没有起作用"


def test_session_scoped_migration_leaves_the_app_logger_enabled() -> None:
    """终点判据：`alembic.ini` 的 fileConfig 跑两遍——默认一遍、修复后一遍——
    症状（logger 被静默）只在默认那遍出现，且修复那遍能把已静默的 logger **救活**。

    这是 `tests/conftest.py` 里 alembic 加载 env.py 的**最小复刻**：`fileConfig` 在
    env.py 的**模块体**里（任何 upgrade 之前），所以"跑过一次 alembic"对 logger 的全部
    影响就是这一次 fileConfig 调用。

    为什么不真跑 `command.upgrade`：online 会连库，而 env.py 回落到 `app.core.config`
    的 dev 库（`testpilot`，DROP/CREATE 是毁灭级风险）；`sql=True` 的 offline 又会在
    0029 这种数据迁移上 `op.get_bind()` 拿 None 崩掉（2026-12-06 实测
    `AttributeError: 'NoneType' object has no attribute 'all'`），永远到不了断言。
    模块级 fileConfig 恰好是**唯一**与库相关的部分之外需要取证的东西。

    本测试会真的把本进程 logger 先禁再救：中间不许插断言（红了会把 disabled=True 留给
    后续测试＝本文件自己制造假绿），所以先采集读数、最后统一断言。
    """
    from logging.config import fileConfig

    lg = logging.getLogger(APP_LOGGER)
    assert lg.disabled is False, "进本测试时 testpilot 已是 disabled——上游有别的东西在静默它，先查那个"

    fileConfig(str(ALEMBIC_INI))                        # 旧 env.py 的确切形状
    disabled_by_default = lg.disabled
    fileConfig(str(ALEMBIC_INI), disable_existing_loggers=False)   # 修复后的确切形状
    revived = lg.disabled is False and lg.isEnabledFor(logging.WARNING)

    assert disabled_by_default is True, (
        f"默认参数都没有把 `{APP_LOGGER}` 打成 disabled ⇒ ini 前提变了（见 docstring 的两种读法）"
    )
    assert revived, "flag=False 没能把已静默的 logger 救活 ⇒ 修复不成立"


def test_env_py_calls_fileconfig_exactly_once() -> None:
    """`env.py` 只许一处 fileConfig：本文件的行为判据把"跑过一次 alembic"等价成
    "跑过一次 ini 的 fileConfig"，这个等价只在模块体只调一次时成立。第二处若不带
    flag，等于把根因重新引进来，而上面的复刻探针看不见它。"""
    n = sum(
        1
        for node in ast.walk(ast.parse(ENV_PY.read_text(encoding="utf-8")))
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "fileConfig"
    )
    assert n == 1, f"env.py 里 fileConfig 出现 {n} 次（应为 1），本文件的行为等价假设失效"

