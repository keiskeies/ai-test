"""`web/scripts/*.py` 必须过 ruff —— 补 CI 的一道口径缺口。

**这条守卫凭什么存在**（2026-12-08 量出来的，不是猜的）：CI 的 lint 步是
`ruff check app tests migrations scripts`，跑在 `working-directory: backend`
（`.github/workflows/ci.yml:32,44`）。四条路径全是**后端相对**，所以 `web/` 下一枚 `.py`
都不在 CI 的读集里；而 `pnpm lint`＝`eslint .` 只吃 JS/TS（`web/eslint.config.js`
的 rules 分别挂 `**/*.{ts,tsx}` 与 `scripts/**/*.{mjs,js}`，`:39/:66/:76`），压根不认 `.py`。
⇒ 本仓第一枚进版本库的 `web/scripts/*.py`（`commit_tree_import_check.py`，本批收口时入库）
落在**所有**静态门之外。按本仓口径「护栏本身没人钉 = 装饰」，入库当天就得把门立起来。

**为什么不改 `.github/workflows/ci.yml`**：那是多个工具共享的流水线，属破坏性面
（AGENTS.md §4）。这条门挂在 pytest 车道里，本地与 CI 的 ① 都会跑到，零共享面改动。

**规则集怎么进命令行（这节是被实测打回来重写的，别照抄直觉）**：直接把
`backend/pyproject.toml` 的绝对路径交给 `ruff --config`，**不**在测试里读出来再逐条翻译。
两种写法都试过：

- 叠多个 `--config 'lint.select = [...]'` `--config 'lint.ignore = [...]'` **只有一条生效**
  （实测：植入的超长行被判 `E501`，而 `E501` 明明在 `ignore` 里）。于是本门会比项目自己的口径
  **更严**——4 项测试全绿也是假绿，因为它查的不是团队真正约定的那套规则。
- 传路径则 `select`/`ignore`/`per-file-ignores`/将来新增的键**一并生效**，且真源只有一处：
  把权威**按引用**传进去，比读出来再抄进命令行更彻底（连"抄漏一个键"这种错都不可能出现）。

**为什么不带 `--isolated`**：`--isolated` 与 `--config <路径>` 互斥（ruff 直接报错），
而且带上它会退回 ruff 默认规则集 + 默认 `line-length = 88`，恰好把本门要复用的项目口径换掉。
配置发现被 `--config` 顶掉了，所以门与"站在哪个目录敲命令"无关——从仓库根与从 `web/`
跑同一份绝对路径配置，命中集合实测完全一致。
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

# 现位置上溯到 `parents[2]`（与邻居测试同深度）。用「找标记」而不是写死下标：文件若被搬走，
# 写死的下标会**静默解析到别的目录**、把扫描域换成空集（假绿），而标记法要么抛要么让
# test_web_scripts_dir_is_still_the_right_place 当场红。
REPO = next(p for p in Path(__file__).resolve().parents if (p / "backend" / "pyproject.toml").is_file())
PYPROJECT = REPO / "backend" / "pyproject.toml"
_REPO_WEB_SCRIPTS = REPO / "web" / "scripts"
_WEB_PY = "web/scripts/"


def _ruff_args() -> list[str]:
    """按引用把权威配置交给 ruff（绝对路径 ⇒ 与 cwd 无关）。"""
    assert PYPROJECT.is_file(), f"权威配置不在盘上：{PYPROJECT}"
    return ["--no-cache", "--config", str(PYPROJECT)]


def _tracked_web_py() -> list[str]:
    out = subprocess.run(
        ["git", "-C", str(REPO), "ls-files", "-z"], capture_output=True, check=True
    ).stdout
    paths = [x.decode() for x in out.split(b"\0") if x]
    return [p for p in paths if p.startswith(_WEB_PY) and p.endswith(".py")]


def _run(targets: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-m", "ruff", "check", *_ruff_args(), *targets],
        capture_output=True,
        cwd=REPO,
        text=True,
    )


def test_tracked_web_scripts_pass_ruff() -> None:
    """主判据：版本库里每一枚 `web/scripts/*.py` 都得过项目自己的 ruff 口径。"""
    files = _tracked_web_py()
    assert files, f"{_WEB_PY} 下一枚 .py 都没扫到 = 守卫在假绿（前缀写错或还没提交）"
    r = _run(files)
    assert r.returncode == 0, f"ruff 判红：\n{r.stdout}{r.stderr}"


def test_ruff_config_path_is_passed_verbatim() -> None:
    """门必须**按引用**把权威交给 ruff。命令行里出现规则字面量 = 我偷偷抄了第二真源。"""
    args = _ruff_args()
    assert str(PYPROJECT) in args, "没把 backend/pyproject.toml 传给 ruff"
    joined = " ".join(args)
    for leaked in ("lint.select", "lint.ignore", '"F"', "B006"):
        assert leaked not in joined, f"命令行里出现 {leaked} = 又变成抄规则，本门口径应为『传路径』"


@pytest.mark.parametrize(
    ("snippet", "rule", "fires"),
    [
        # 未用导入：ruff 默认集也有 F ⇒ 只证明"ruff 会响"，是地基不是判据。
        pytest.param("import os\n", "F401", True, id="unused-import-fires"),
        # 默认参数是可变对象：`B` 不在 ruff 默认里，只有项目 `select` 生效才响
        # ⇒ 这条证明 select 从权威进了命令行。
        pytest.param("def f(a=[]):\n    return a\n", "B006", True, id="select-reaches-ruff"),
        # 默认参数是函数调用：`B` 里含 B008，但项目 `ignore` 明确豁免它。
        # **叠多个 --config 只有一条生效时这条会红**（select 到了、ignore 丢了）——
        # 它就是为抓我自己上一版那个 bug 而存在的。
        pytest.param(
            "def g():\n    return 1\n\n\ndef f(x=g()):\n    return x\n",
            "B008",
            False,
            id="ignore-reaches-ruff-too",
        ),
    ],
)
def test_ruff_invocation_matches_project_agreement(
    tmp_path: Path, snippet: str, rule: str, fires: bool
) -> None:
    """正/负对照成对：不植入的话，「N 枚全过」在一条写坏的命令行上照样绿。"""
    bad = tmp_path / "planted.py"
    bad.write_text(snippet, encoding="utf-8")
    r = _run([str(bad)])
    out = r.stdout + r.stderr
    if fires:
        assert r.returncode != 0, f"植入的 {rule} 没被判红——命令行或配置传参坏了：\n{out}"
        assert rule in out, f"判红了但不是 {rule}（规则集没生效？）：\n{out}"
    else:
        assert rule not in out, f"{rule} 本该被项目 ignore 掉却响了——ignore 没进命令行：\n{out}"
        assert r.returncode == 0, f"除了 {rule} 还有别的东西在响：\n{out}"


def test_web_scripts_dir_is_still_the_right_place() -> None:
    """口径钉：`.py` 若被搬去 backend/，CI 那条 ruff 就自己盖到了，本门该当场失效让人看见。"""
    assert (_REPO_WEB_SCRIPTS / "commit_tree_import_check.py").is_file(), (
        "web/scripts/commit_tree_import_check.py 不在了——要么改名要么搬走，"
        "本门的分母口径需要重看（搬进 backend/ 就该删本文件，CI 的 ruff 已覆盖）"
    )

