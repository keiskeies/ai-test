"""1C 的工具面 / 权限面 / 契约回归（计划 T3 起骨架，T21 补全六项）。

本文件当前只有 **⑥ 契约登记**那一段——它是 T3 的全部内容，其余五项（工具面、
PLAN 门、perm 同步、只读双层、seed 幂等）要等服务把 @service 装上才有东西可测。
先把这一段立起来的原因是 1B 立下的手法：**先暴露再补**，避免「写了清单再写测试」
那种自证（清单和测试同一轮写出来，测试永远绿，漏登记照样漏）。

契约登记为什么值得一条测试：import-linter 的 independence 契约只扫**清单里点名**的
模块，没点名的模块是「未分析且静默跳过」——打印「4 kept」听起来全绿，实际漏数。
"""
from __future__ import annotations


def _pyproject_contracts() -> dict:
    import tomllib
    from pathlib import Path

    p = Path(__file__).resolve().parents[1] / "pyproject.toml"
    data = tomllib.loads(p.read_text(encoding="utf-8"))
    return {c["name"]: c for c in data["tool"]["importlinter"]["contracts"]}


def test_1c_contract_membership_not_undercounted() -> None:
    """⑥ ui_test 的登记事实：清单少一个名字，「4 kept」就是漏数撑出来的假绿。

    - 契约 1（modules 之间只经 service/事件总线互调）必须含 `app.modules.ui_test`：
      漏了它，ui_test 与 api_test/iam/scenario 的横向 import 无人看守；
    - 契约 3（领域模块不得反向依赖 agent）必须含 ui_test：ui_test 是领域模块，
      不是 composition 层，它认识 agent 就等于把业务复用能力废掉（R26）；
    - **反向钉**：ui_test 不许出现在契约 2（core 不得依赖 modules）与契约 4
      （execution 依赖闭包最小）的 source 侧——那两条是包级 glob（`app.modules` /
      `app.modules.execution`），逐名列举业务模块反而是外行做法（列了也不生效，
      只会让人以为「我登记过了」）。
    """
    cs = _pyproject_contracts()
    ind = next(c for c in cs.values() if c["type"] == "independence")
    assert "app.modules.ui_test" in set(ind["modules"]), \
        "契约 1 漏登记 ui_test：独立性契约根本不扫它，kept 是假绿"

    forbidden = [c for c in cs.values() if c["type"] == "forbidden"]
    agent_c3 = next(c for c in forbidden if c["forbidden_modules"] == ["app.modules.agent"])
    assert "app.modules.ui_test" in agent_c3["source_modules"], "契约 3 漏登记 ui_test"

    core_c2 = next(c for c in forbidden if c["source_modules"] == ["app.core"])
    exec_c4 = next(c for c in forbidden if c["source_modules"] == ["app.modules.execution"])
    for c in (core_c2, exec_c4):
        blob = str(c)
        assert "ui_test" not in blob, \
            f"契约「{c['name']}」是包级 glob，不该逐名列举 ui_test（写了也不生效，纯误导）"


def test_contract_count_is_still_four() -> None:
    """加登记**不改契约条数**。这条防的是「顺手开了第五个契约」：
    门禁认的是 lint-imports 打印的 `Contracts: 4 kept, 0 broken` 那句原话
    （README 立的规矩：只认打印文字，exit code 不算证据；也绝不能用
    `-m importlinter.cli lint`，那是静默空跑的陷阱）。
    真跑 lint 由门禁/CI 做，本测试钉的是 pyproject 里的条数——漂移在这里先红。
    """
    assert len(_pyproject_contracts()) == 4, "契约条数变了：门禁认的 4 kept 要连带改写"
