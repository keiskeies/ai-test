"""1C 的工具面 / 权限面 / 契约回归 + 种子幂等（计划 T3 起骨架，T20 加种子段，T21 补全六项）。

契约登记那一段是 T3 的全部内容；工具面、PLAN 门、perm 同步、只读双层留给 T21。
T20 先立的是 **seed 幂等段**：UI 演示模块 / 4 元素 / 1 条 UI 用例跑两遍不重复
（照 test_tool_surface_1b.py:166-202 的「跑两遍」形状）。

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


# ══════════════════════════ T20 种子段（照 test_tool_surface_1b.py:166-202）══════════


def _load_seed():
    import importlib.util
    from pathlib import Path

    p = Path(__file__).resolve().parents[1] / "scripts" / "seed_demo.py"
    spec = importlib.util.spec_from_file_location("seed_demo_t20", p)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_seed_demo_ui_steps_pass_protocol_gate() -> None:
    """演示 UI 用例的命令序列必须先过 §7.2 协议门（纯函数、无 DB）。

    种子走公开服务时 `_gate` 会跑同一份 validate_commands——协议上有问题在用例
    落库之前就该在这里红，而不是到 seed 实跑才撞 422。
    """
    from app.modules.ui_test.commands import validate_commands

    mod = _load_seed()
    eids = {name: "el-" + name for name, _, _ in mod.DEMO_UI_ELEMENTS}
    steps = mod.demo_ui_steps(eids)
    assert validate_commands(steps) == [], "演示命令必须零 issue：" + str(validate_commands(steps))
    types = [s["type"] for s in steps]
    # 打开 → 输入 → 输入 → 点击 → 断言文本「工作台」→ wait_element 演示慢元素
    assert types == ["open", "input", "input", "click", "assert_text", "wait_element"], types


async def _asset_counts(session) -> dict:
    """全资产计数快照：跑第二遍前后必须逐键相等（1b:189-198 的断言形状，扩到全表）。"""
    from sqlalchemy import func, select

    from app.modules.api_test.models import ApiCase, ApiDefinition, ApiModule, DataSet
    from app.modules.env.models import Environment, GlobalConfig
    from app.modules.iam.models import Project, ProjectMember, User
    from app.modules.model_cfg.models import ModelConfig
    from app.modules.scenario.models import Scenario
    from app.modules.ui_test.models import UiCase, UiElement, UiModule

    out = {}
    for label, model in (("project", Project), ("user", User), ("member", ProjectMember),
                         ("global_cfg", GlobalConfig), ("env", Environment),
                         ("api_module", ApiModule), ("api_def", ApiDefinition),
                         ("api_case", ApiCase), ("dataset", DataSet), ("scenario", Scenario),
                         ("model_cfg", ModelConfig),
                         ("ui_module", UiModule), ("ui_element", UiElement), ("ui_case", UiCase)):
        out[label] = await session.scalar(select(func.count()).select_from(model))
    return out


async def test_seed_demo_ui_idempotent(client, make_user, session) -> None:
    """T20 种子幂等：UI 演示模块 + 恰好 4 元素 + 恰好 1 条 UI 用例，跑两遍不多不少，
    **其他任何资产计数不变**。

    跑在测试库（conftest 已把 TP_DB_URL 指到本轮 schema；seed 用全局 maker）。
    第二遍读计数前先 rollback——REPEATABLE-READ 下不结束事务，读到的是旧快照，
    「没重复建」会被假证明（这条比 1b 原型的读法更严）。
    """
    from sqlalchemy import select

    from app.modules.iam.models import Project
    from app.modules.ui_test.commands import validate_commands
    from app.modules.ui_test.models import UiCase, UiElement, UiModule

    mod = _load_seed()

    assert await mod.main() == 0
    proj = (await session.execute(select(Project).where(Project.name == mod.DEMO_PROJECT))).scalar_one()
    pid = proj.id  # 标量先取：rollback 过期 ORM 实例后再碰属性就是 MissingGreenlet
    mods = (await session.execute(select(UiModule).where(
        UiModule.project_id == pid, UiModule.name == mod.UI_MODULE_DEMO))).scalars().all()
    assert len(mods) == 1, "第一遍应建且仅建一个 UI 演示模块"
    assert mods[0].parent_id is None, "「UI 演示」必须挂在元素库树根下"
    els = (await session.execute(select(UiElement).where(
        UiElement.project_id == pid))).scalars().all()
    assert len(els) == 4, "演示元素恰好 4 个，实际 " + str(len(els))
    assert {e.name for e in els} == {n for n, _, _ in mod.DEMO_UI_ELEMENTS}
    cases = (await session.execute(select(UiCase).where(
        UiCase.project_id == pid, UiCase.name == mod.DEMO_UI_CASE))).scalars().all()
    assert len(cases) == 1
    c = cases[0]
    c_id = c.id  # 标量先取：后面 rollback 会过期 ORM 实例，再碰属性就是 MissingGreenlet
    assert validate_commands(c.steps) == [], "落库的演示用例必须过协议门"
    assert c.step_count == 6 and c.env_id is not None
    by_name = {e.name: e.id for e in els}
    for step in c.steps:
        if "element_id" in step:
            assert step["element_id"] in set(by_name.values()), "命令引用了种下之外的元素"
    before = await _asset_counts(session)
    assert before["ui_element"] == 4 and before["ui_case"] == 1

    await session.rollback()  # 结束读事务，让第二遍的读看到新快照
    assert await mod.main() == 0
    await session.rollback()
    after = await _asset_counts(session)
    assert after == before, "第二遍不许动任何资产计数：" + str(
        {k: (before[k], after[k]) for k in before if before[k] != after[k]})
    # 只回 id 标量：同一 session 的 identity map 会把命中行返回成已过期的旧实例，
    # 碰它的属性就是 greenlet 外的惰性刷新（MissingGreenlet）
    ids = (await session.execute(select(UiCase.id).where(
        UiCase.project_id == pid, UiCase.name == mod.DEMO_UI_CASE))).scalars().all()
    assert len(ids) == 1 and ids[0] == c_id, "第二遍不许重复建用例（幂等承诺）"
