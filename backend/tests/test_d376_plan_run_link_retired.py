"""D376：plan_run_link 表退役（D374 之后 0 读点 ⇒ 整表 drop，台账 §210.54）。

退役判据（不是「没人读」的猜测，四件各担一门）：

- ① **表在 head 真消失**（DB 腿）：pytest schema 由 conftest 经 `command.upgrade(cfg,"head")`
  建（conftest.py:71），0086 落在 0062 之后 ⇒ 升到 head 时 `plan_run_link` 已被 0086 删掉。
  负断言 information_schema：当前 schema 里**没有** `plan_run_link`（0062 建、0086 删，净消失）。
- ② **零引用普查**（静态腿，这是退役的真门）：`app/` 与 `tests/` 全树对
  `plan_run_link / PlanRunLink / PLAN_RUN_LINK` 三个名字 0 命中——物理表、ORM 类、反射表、
  写点、测试种子全清。分母是 `app/`+`tests/`（**不含** `migrations/versions/`：0062 那条历史
  迁移里的 `op.drop_table("plan_run_link")` 是迁移史、不被 import、不动它，扫它会假红）。
- ③ **普查的阳性对照**：同一把尺子必须活着——兄弟表 `plan_record`（同 testplan 域）在普查分母
  里**确实**有命中。② 若把分母写错（比如目录写反、正则坏了）读到 0，③ 会先红拦住「空普查」。
- ④ **downgrade 可重放**（静态腿，补 ⑧ 对 drop 的那两脚）：0086 的 `downgrade()` 按 0062 原样
  重建表＋索引（5 列＋主键＋`ix_plan_run_link_plan`），`upgrade()` 是 drop_index+drop_table；
  链头 `revision="0086"`/`down_revision="0085"`。⑧ 的判定模型是 up-additive-only（`_effects` 只从
  up 渲染 CREATE TABLE/ADD COLUMN），纯删表成链尾时结构性跑不了（want_t=∅ 而 down 脱掉的是
  up 没建的表）⇒ 这腿 + ① 的 head 负断言，就是 ⑧ 对 drop-tail 的等价替代。

跑法（落地 D374 之后、0086 入树后）：`python -m pytest tests/test_d376_plan_run_link_retired.py`。
"""
from __future__ import annotations

import ast
import re
from pathlib import Path

from sqlalchemy import text

_ROOT = Path(__file__).resolve().parents[2]
APP = _ROOT / "backend" / "app"
TESTS = _ROOT / "backend" / "tests"
MIG_0086 = _ROOT / "backend" / "migrations" / "versions" / "0086_drop_plan_run_link.py"

# 三个名字：物理表名（SQL 里）、ORM 类名（import/引用）、反射表常量名（functional handler 曾用的）
_NAMES = re.compile(r"plan_run_link|PlanRunLink|PLAN_RUN_LINK")
# 阳性对照用的兄弟表名（普查分母里必须真出现，证明尺子活着）
_POSITIVE = re.compile(r"plan_record|PlanRecord|PLAN_RECORD")


def _py_files(root: Path) -> list[Path]:
    """只收 .py；__pycache__ 与 .pyc 天然被扩展名过滤掉。"""
    return [p for p in root.rglob("*.py")]


async def test_plan_run_link_table_gone_at_head(session) -> None:
    """① head 负断言：0086 落在 0062 后 ⇒ 升到 head 这张表已删。"""
    names = await session.execute(text(
        "SELECT table_name FROM information_schema.tables "
        "WHERE table_schema = DATABASE() AND table_name IN ('plan_run_link', 'plan_record')"
    ))
    got = set(names.scalars().all())
    # 负断言是主角：plan_run_link 必须不在；plan_record 仍在（它没被退役，是阳性对照的 DB 侧）
    assert "plan_run_link" not in got, (
        f"plan_run_link 还在 head 快照里 {sorted(got)} ⇒ 0086 的 drop 没落库（或没登记进链）")
    assert "plan_record" in got, "阳性对照：plan_record 应仍在，缺了说明 schema 没建对"


def _census_hits(roots: list[Path], pat: re.Pattern, skip: set[Path] | None = None) -> dict[str, int]:
    """全树 rglob 扫 `pat`；`skip` 里的文件不计（普查自身必须豁免，否则读到自己的字面量假红）。"""
    skip = {p.resolve() for p in (skip or set())}
    hits: dict[str, int] = {}
    for root in roots:
        for f in _py_files(root):
            if f.resolve() in skip:
                continue
            src = f.read_text(encoding="utf-8-sig")
            n = len(pat.findall(src))
            if n:
                hits[str(f.relative_to(_ROOT))] = n
    return hits


def test_zero_reference_census() -> None:
    """② app/+tests/ 全树对 plan_run_link 三个名字 0 命中（退役真门）。

    ⚠ 必须 `skip={本文件}`：本测试是退役证据、必然写这些名字（`_NAMES` 正则、SQL 串
    `'plan_run_link'`、0086 列名、ORM 类名检查）；不豁免就扫到自己 ⇒ `hits` 非空 ⇒ 假红
    （「计数器数自己」）。落地后跑：`pytest tests/test_d376_plan_run_link_retired.py`，
    本腿在 D374+D376 全落、且 tests/ 里无残留引用时＝绿。
    """
    hits = _census_hits([APP, TESTS], _NAMES, skip={Path(__file__)})
    assert not hits, (
        "plan_run_link 仍被引用（应为 0，物理表/ORM/反射/写点/种子全清；本普查文件已豁免）：\n"
        + "\n".join(f"  {k}: {v}" for k, v in sorted(hits.items())))


def test_census_scanner_is_alive() -> None:
    """③ 阳性对照：同一把尺子在分母里读得到兄弟表 plan_record ⇒ 普查没写空。"""
    got = _census_hits([APP], _POSITIVE)
    assert got, "普查分母里 plan_record/PlanRecord 0 命中 ⇒ 尺子坏了（目录/正则错），② 的 0 不可信"
    # testplan 域的服务层今天必然引用 plan_record（plan CRUD），至少一处
    assert any("testplan" in k for k in got), got


def test_downgrade_reconstructs_table() -> None:
    """④ 0086 downgrade 按 0062 原样重建表＋索引；upgrade 删表删索引；链头对。"""
    assert MIG_0086.exists(), "0086 迁移文件缺失（D376 没落迁移）"
    src = MIG_0086.read_text(encoding="utf-8-sig")
    tree = ast.parse(src)
    rev = down = None
    up = dn = None
    for node in tree.body:
        # revision/down_revision 在本仓迁移里是带注解的赋值（`revision: str = "0086"`）
        # ＝ ast.AnnAssign，纯 ast.Assign 的 walker 读不到 ⇒ 两种都认。
        if isinstance(node, ast.Assign) and [t.id for t in node.targets if isinstance(t, ast.Name)] == ["revision"]:
            rev = node.value.value
        if isinstance(node, ast.Assign) and [t.id for t in node.targets if isinstance(t, ast.Name)] == ["down_revision"]:
            down = node.value.value
        if isinstance(node, ast.AnnAssign) and getattr(node.target, "id", None) == "revision":
            rev = node.value.value
        if isinstance(node, ast.AnnAssign) and getattr(node.target, "id", None) == "down_revision":
            down = node.value.value
        if isinstance(node, ast.FunctionDef) and node.name == "upgrade":
            up = node
        if isinstance(node, ast.FunctionDef) and node.name == "downgrade":
            dn = node
    assert rev == "0086" and down == "0085", f"链头错：revision={rev!r} down_revision={down!r}"
    # upgrade：先删索引再删表（与 0062 downgrade 形状一致）
    up_calls = [n.func.attr for n in ast.walk(up) if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)]
    assert "drop_index" in up_calls and "drop_table" in up_calls, up_calls
    assert up_calls.index("drop_index") < up_calls.index("drop_table"), "必须先删索引再删表"
    # downgrade：重建表（5 列）＋主键＋索引 ⇒ ⑧ 式临时库回放能升回
    dn_src = ast.get_source_segment(src, dn) or ""
    assert "create_table" in dn_src and '"plan_run_link"' in dn_src, dn_src
    for col in ("run_id", "project_id", "plan_id", "link_id", "created_at"):
        assert col in dn_src, f"downgrade 没重建列 {col}"
    assert "PrimaryKeyConstraint" in dn_src and "ix_plan_run_link_plan" in dn_src, dn_src


def test_model_class_deleted() -> None:
    """⑤ ORM 类删净：testplan/models.py 里不再有 class PlanRunLink（退役的物理证据）。"""
    src = (APP / "modules" / "testplan" / "models.py").read_text(encoding="utf-8-sig")
    tree = ast.parse(src)
    classes = [n.name for n in ast.walk(tree) if isinstance(n, ast.ClassDef)]
    assert "PlanRunLink" not in classes, f"PlanRunLink 仍在 models.py（{classes}）"
    # 阳性对照：同文件里兄弟类 PlanRecord 还在（证明我没把整份 models 清空、尺子活着）
    assert "PlanRecord" in classes, classes
