"""R-1 T2：`ctx.report_id` → run 行的 `report_id` —— 管道通、且只有管道通。

T1（0104 / `57433c9`）交付的是列本身：`run_record.report_id`（String(36)、可空、
`ix_run_record_report_id`），并且明写「本刀零生产写入方」。T2 是它的**第一个写入方**，
但只写入「透传」这一层：ServiceCtx 多一个 `report_id`，每个建 run 的点把它如实带进出生点。
「谁给它赋值」不在 T2 —— 那是 T3（plan_execute 投递前先建 plan_report，再逐条盖 ctx）。

形状完全照 D374（`ctx.plan_id` 那一刀，`test_d374_plan_id_at_birth.py`）：同一根管道、
同一套「出生盖章、非计划入口 NULL、绝不从入参进来」的纪律，只是答案从「为谁跑的」换成
「属于哪一次投递」（两列的分工见 `execution/models.py` 的注释）。

六条腿（①–⑤ 各有一条运行期和/或一条静态判据，文件里共 9 个测试函数）：

① 运行期（判据主体）：一个真 HTTP ctx（`build_ctx` → 真 resolver，不自造 perms）上把
   `report_id` 盖成哨兵，经 **REGISTRY 上的真 handler**（不是桩）投四类主体
   （scenario / ui_case / adb_case / api_case）⇒ 四行 run 的 `report_id` 全等于哨兵。
   哨兵值是 T3 将来填的东西，这里只验「传到手的一路不丢」。
② 静态（防「加了列没人写」，D374 腿②同款）分两半，各自说清盖到谁：
   ②a 出生点：`app/` 下每一处 `new_run` / `save_run` / `enqueue` / `run_single_step`
      **调用点**都必须带 `report_id=`，且两个构造函数把它写进 `RunRecord(...)` 并引用同名入参。
      裸调用与限定调用（`mod.new_run(...)`）**都算**——只认 ast.Name 的话限定形式会悄悄
      逃出枚举（修复轮 1 的 I-2；今天 app/ 下限定形式是 0 处，所以那是条潜伏洞）。
      计划原文说「6 个调用点」，磁盘上是 **16 处**（差集见报告），漏改第 17 处 ⇒ 红。
   ②b 注入面：`ServiceCtx` 有这一格，而**执行入口的入参模型**不许声明 `report_id`。
      范围 = 出生点文件（自动推）**∪** api_test / scenario / ui_test 三个 schemas.py，
      并按类名点名核对 `_RUN_INPUT_MODELS`（13 个）真的在范围内。
      **盖不到**的也写明：testplan / analysis 那 6 个按报告 id 取行/删报告的 `*In` 是
      刻意排除的（report_id 是它们的正主）——「加宽到全仓」会假红，见 `_IN_MODEL_FILES` 注释。
③ 对照（§二.3 的裁定本身）：四条真 HTTP 直跑路（不经计划）⇒ `report_id IS NULL`。
   非计划入口的 NULL 是列语义，不是漏写；测试必须钉住它，否则「管道」会变成「到处有值」。
④ T2 不越界：`plan_execute` 跑完后 `run_record.report_id` 仍是 NULL，而同一批的
   `plan_id` 有值（D374 的既有行为不许被我改动），且**没有多出一行 plan_report**。
   这条是给 T3 的边界桩：T3 落地时**必须**改这条的期望（它就是把 NULL 变成报告 id 的那刀），
   改不动或者不改 = T3 没接上。
⑤ 单步重跑（我这一刀唯一的行为选择，所以必须钉）：新 run 的 `report_id` 取**当场 ctx**，
   不抄源 run；`plan_id` 仍从源 run 继承（既有行为）。两者在这一格刻意分道，理由写在
   `runner.py` 的注释里——报告是对过去的定格，后来的重跑不该被塞回那份已定稿的账。
⑥ §二.4 的响应形状红线：`GET /runs` 的出参一个字都不许多（静态查 `RunOut`/`RunDetailOut`
   字段名，零 DB）。列里有值之后「顺手带出去」是最容易犯的契约变更，那条门得先站在这儿。

变异自检（每条各红自己的腿；下面括号里是**实跑结果**，不是推测——M6 那条第一版写错了，
照抄这份的人会把「② 拦得住构造函数吞值」当成已验证的事实，其实拦不住，见 M6 那行）：
M1 `ServiceCtx` 摘掉 `report_id` ⇒ 5 红：①③④⑤ + ② 的注入面腿。**① 的调试/批量腿仍绿**：
   普通 dataclass 允许给未声明的属性赋值，那条腿只验「透传」不验「字段声明在」，
   这是它的覆盖面边界（声明那一半由 ② 的注入面腿管，那条是红的）。
M2 某一家 handler 不透传（漏一行）⇒ 2 红：① 少一类 + ② 点名那一处；
M3 非计划入口硬造一个值（如 `report_id=plan_id`）⇒ 2 红：① + ③；
M4 plan_execute 不盖 ctx.report_id（T3 漏了那一行赋值）⇒ 预期 1 红：只有 ④。
   ⚠ 本条与 M4b 在 R-1 T3 翻转 ④ 的极性时**未重跑**（翻转理由写在 ④ 的 docstring）：
   上面 M1–M6 是 T2 那次的实跑，这两条是翻转后的预期，别照抄成已验证的事实
   —— 本文件表头 M6 那行记的就是「把没验的当已验」这种病，别在这里犯第二次。
   重跑方法（leader，单车道空闲时）：把 services.py `plan_execute` 里
   `ctx.report_id = report_id` 改成 `ctx.report_id = None` ⇒ 应只见 ④ 红；
   再改成 `ctx.report_id = new_id()` ⇒ 应仍只见 ④ 红（验的是与响应体的**同一性**，
   不是「有没有值」，所以这一变体能分出一类 M4 分不出的回归）。
M5 `run_single_step` 改成继承 `src.report_id` ⇒ 1 红：**只有** ⑤ 的运行期腿
   （⑤ 的静态腿按形状查「传的是 ctx.report_id」，改成传 src 的字段名它就绿，这是设计如此）；
M6 构造函数 `RunRecord(report_id=None)`（参数收了就丢）⇒ 3 红：①×2 + ② 的 ctor 腿。
   ② 那条腿**必须**查 `report_id=` 右侧引用的名字、不能只查关键字在不在，否则 M6 只红 ①，
   而 ① 是运行期判据：一旦有人把出生点收进共用体，① 的覆盖面会变，这条红线就跟着漂。
"""
from __future__ import annotations

import ast
from pathlib import Path

import pytest
import pytest_asyncio
from fakeredis import FakeAsyncRedis
from sqlalchemy import select, text

from app.core.eventbus import init_bus
from app.core.service import build_ctx

_ROOT = Path(__file__).resolve().parents[2]
APP = _ROOT / "backend" / "app"

_BASE = "/api/v1"
# 哨兵长得像 plan_report.id（String(36)），但它**不是**任何真实报告行：本文件一行
# plan_report 都不建（§二.2 禁止 T2 造报告），① 只验这一格被如实搬运，不验外键语义
# （本来也没有外键 —— 0101 起「边的两端不建 FK」是既有判断）。
SENTINEL = "r1t2-sentinel-report-id"
# ⑤ 用它当「源 run 已有的报告」，与 SENTINEL 不同值才判别得出来抄的是哪一边。
SOURCE_REPORT = "r1t2-source-report-id"


@pytest.fixture(autouse=True)
def _boot_registry():
    """REGISTRY 在 create_app() 之前是空的 —— ①④ 直接按名字取 handler，先装配。

    和 `test_d336_run_rerun_failed.py` 同一个 autouse 桩：不装的话 REGISTRY.get 返回
    None，失败信息会是「未注册」而不是本文件想说的话，白查一轮。
    """
    from app.main import create_app

    create_app()


@pytest_asyncio.fixture()
def fake_bus():
    """⑤ 真跑 run_graph 要有 bus（发布 run 事件用），fakeredis 内存档，不碰本机 Redis。"""
    return init_bus(client=FakeAsyncRedis(decode_responses=True))


class _SendSpy:
    """假 Celery 客户端：只记 send_task，不碰 broker（照抄 test_queue_split 同名桩）。"""

    def __init__(self) -> None:
        self.calls: list[tuple[str, tuple, str | None]] = []

    def send_task(self, name, args=None, queue=None, **kw):
        self.calls.append((name, tuple(args or ()), queue))
        return object()


@pytest.fixture()
def celery_delivery(monkeypatch):
    """把三条「投 worker」的路（scenario / ui / adb）切到 celery 档 + 假客户端。

    为什么用 celery 档而不是默认的 inline：inline 会 `asyncio.create_task(amain_*_run)`
    真去执行（Playwright / adb / 引擎），而本文件测的是 **run 行出生那一刻带不带 report_id**
    —— 出生发生在投递之前，执行与它无关。celery 档 + spy 让「行已落库、执行没开始」
    成为一个稳定可断言的状态：既省掉真执行的靶子，也不会有人把「跑完了」误当成前提。
    三处 `_celery_client` / `_broker_alive` 是三个文件里的六行代码（契约 1 互不 import），
    所以三个模块各打一次桩 —— 少打一处就会在那个模块走真 broker 探针。
    """
    from app.core.config import get_settings
    from app.modules.adb_test import debug_services as adb_dbg
    from app.modules.scenario import orchestration as orch
    from app.modules.ui_test import debug_services as ui_dbg

    monkeypatch.setattr(get_settings(), "exec_mode", "celery", raising=False)

    async def _alive() -> bool:
        return True

    spies = {}
    for mod in (orch, ui_dbg, adb_dbg):
        spy = _SendSpy()
        spies[mod.__name__] = spy
        monkeypatch.setattr(mod, "_celery_client", lambda s=spy: s)
        monkeypatch.setattr(mod, "_broker_alive", _alive)
    return spies


# —————————————————————————————— 造对象（形状照 d374 / d336，不另起一把尺子）

_GRAPH = {"version": 1, "nodes": [
    {"key": "s1", "kind": "set_var", "name": "s1", "ref": None,
     "config": {"vars": {"a": "1"}}, "children": []}]}


async def _project(client, h, tag: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": "t2" + tag}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _seed_four(session, pid: str, owner_id: str) -> None:
    """一个项目里种全四类可运行对象（`test_d374` 的 `_seed_subjects` 同款 id 约定）。"""
    from app.modules.adb_test.models import AdbCase
    from app.modules.api_test.models import ApiCase, ApiDefinition
    from app.modules.scenario.models import Scenario
    from app.modules.ui_test.models import UiCase

    session.add_all([
        Scenario(id="sc-t2", project_id=pid, name="登录场景", status="normal",
                 step_graph=_GRAPH, fail_fast=1, version=1,
                 project_public=True, owner_id=owner_id),
        UiCase(id="ui-t2", project_id=pid, name="登录界面", status="normal",
               steps=[{"id": "u1", "type": "open", "input": "http://x.test"}], enabled=1,
               project_public=True, owner_id=owner_id),
        AdbCase(id="ad-t2", project_id=pid, name="登录真机", status="normal",
                steps=[{"id": "a1", "type": "home"}], enabled=1,
                project_public=True, owner_id=owner_id),
        # 接口用例的可达性跟着定义走（assert_def_alive）：没有 ApiDefinition 就跑不到
        # save_run（404），带 url 的 request 是 merge_request 不返回 None 的前提（d374 腿④）。
        ApiDefinition(id="def-t2", project_id=pid, name="登录", method="GET", path="/login",
                      request={"url": "http://127.0.0.1:1/login"}),
        ApiCase(id="ap-t2", project_id=pid, definition_id="def-t2", name="登录接口",
                priority="P2", project_public=True, status="normal", owner_id=owner_id),
    ])
    await session.commit()


async def _report_row(session, run_id: str):
    from app.modules.execution.models import RunRecord

    return (await session.execute(
        select(RunRecord).where(RunRecord.id == run_id))).scalar_one()


async def _run_via_registry(ctx, svc_name: str, body: dict):
    """按名字取真 handler 并调用 —— 与 `plan_execute` 派发消息的**同一形状**（含模型校验）。

    这里刻意不 stub handler：① 要测的就是「出生点有没有把值写进 run 行」，
    桩只能证明 ctx 传到了，证不了落库。
    """
    from app.core.registry import REGISTRY

    spec = REGISTRY.get(svc_name)
    assert spec is not None, f"{svc_name} 未注册（create_app 没跑？）"
    return await spec.handler(spec.model.model_validate(body), ctx)


# —————————————————————————————————— ① 运行期：四类主体盖同一个值


async def test_ctx_report_id_lands_on_every_subject_type(client, session, make_user,
                                                         celery_delivery) -> None:
    """① 哨兵进 ctx ⇒ 四类 run 的 report_id 全等于它（真实出生点，非桩）。"""
    boss, h = await make_user("t2sym", admin=True)
    pid = await _project(client, h, "sym")
    await _seed_four(session, pid, boss.id)

    # 真 HTTP ctx：build_ctx → resolve_project_perms，与请求路径同一个 resolver。
    # 不自造 ctx.perms —— 那样「这一格能不能穿过权限门」就不在测试视野里了。
    ctx = await build_ctx(session, boss, {"project_id": pid}, entry="http")
    assert ctx.report_id is None, "build_ctx 就该给 None（§二 注入面：值只能由服务端盖）"
    ctx.report_id = SENTINEL  # T3 将来在这一行之前建报告，本刀只验搬运

    bodies = {
        "scenario_run": {"project_id": pid, "scenario_id": "sc-t2"},
        "ui_case_run": {"project_id": pid, "case_id": "ui-t2"},
        "adb_case_run": {"project_id": pid, "case_id": "ad-t2"},
        "api_case_run": {"project_id": pid, "case_id": "ap-t2"},
    }
    got: dict[str, str] = {}
    for svc, body in bodies.items():
        out = await _run_via_registry(ctx, svc, body)
        got[svc] = str(out.run_id)

    assert len(set(got.values())) == 4, f"四条路应各建一行 run：{got}"
    seen_types: set[str] = set()
    for svc, run_id in got.items():
        row = await _report_row(session, run_id)
        seen_types.add(row.subject_type)
        assert row.report_id == SENTINEL, (
            f"{svc} 建的 run {run_id}（subject_type={row.subject_type}）report_id="
            f"{row.report_id!r}，应为 {SENTINEL!r} ⇒ 这一家的出生点没把 ctx 的值透传到 new_run/save_run")
        # 出生盖章不许顺手污染邻居列：plan_id 只有 plan_execute 才盖（这里是手工 ctx）。
        assert row.plan_id is None, (
            f"{svc} 的 run 把 report_id 认成了 plan_id（plan_id={row.plan_id!r}）："
            "两列答的是两个问题，别互相兜底")
    assert seen_types == {"scenario", "ui_case", "adb_case", "api_case"}, (
        f"四类主体应各出一行，实测 {sorted(seen_types)}（判据要求三种以上，参数表加一类就多一条断言）")


async def test_debug_and_batch_legs_carry_it_too(client, session, make_user,
                                                celery_delivery) -> None:
    """① 的加宽：调试腿与批量腿吃同一个 ctx，也必须盖同一个值。

    `scenario_debug` 与 `scenario_batch_run` 是另外两条真建 run 的路（各自一行 new_run/
    enqueue 实参），只测单跑口的话，「漏掉调试腿」这种错在今天完全没有症状。
    """
    boss, h = await make_user("t2dbg", admin=True)
    pid = await _project(client, h, "dbg")
    await _seed_four(session, pid, boss.id)

    ctx = await build_ctx(session, boss, {"project_id": pid}, entry="http")
    ctx.report_id = SENTINEL

    dbg = await _run_via_registry(ctx, "scenario_debug", {
        "project_id": pid, "scenario_id": "sc-t2", "graph": _GRAPH})
    batch = await _run_via_registry(ctx, "scenario_batch_run", {
        "project_id": pid, "scenario_ids": ["sc-t2"]})
    assert not batch.failed, f"批量腿应投成功，实测 {batch.failed}"

    for label, run_id in (("scenario_debug", str(dbg.run_id)),
                          ("scenario_batch_run", str(batch.run_ids[0]))):
        row = await _report_row(session, run_id)
        assert row.report_id == SENTINEL, (
            f"{label} 的 run {run_id} report_id={row.report_id!r}：漏了调试/批量腿")


# ———————————————————————— ② 静态：每个出生点都带 report_id（防「第 17 处漏改」）


# 这四个名字是「建 run」的四个入口：前两个直接构造 RunRecord，后两个把值转给 new_run。
_CTOR_FWD = ("new_run", "save_run", "enqueue", "run_single_step")


def _app_py_files() -> list[Path]:
    return [p for p in APP.rglob("*.py") if "__pycache__" not in p.parts]


def _parse(p: Path) -> ast.Module:
    return ast.parse(p.read_text(encoding="utf-8-sig"))


def _call_name(func: ast.expr) -> str | None:
    """调用点的「名字」：`new_run(...)` 与 `exec_services.new_run(...)` 都要算。

    只认 ast.Name 的话，限定调用（`mod.new_run(...)`，tests/test_queue_split.py:121 就是
    这个写法）永远不会进枚举 —— 「漏改第 17 处会红」那句对限定调用不成立。今天 app/ 下
    限定形式是 0 处（实测），所以这是一条**潜伏**洞；补上，别等第一个改用限定调用的人。
    """
    if isinstance(func, ast.Name):
        return func.id
    if isinstance(func, ast.Attribute):
        return func.attr
    return None


def _birth_call(node: ast.Call) -> str | None:
    """这个 Call 是不是四个建 run 入口之一的调用点（含限定形式），是则返回入口名。"""
    nm = _call_name(node.func)
    return nm if nm in _CTOR_FWD else None


def _birth_sites() -> list[tuple[Path, int, str]]:
    """app/ 下每一处建 run 的调用点（文件, 行号, 入口名）—— 磁盘为准，不手抄清单。

    计划原文写「6 个调用点」，磁盘上是 16 处（new_run 8 / save_run 3 / enqueue 3 /
    run_single_step 2；差集与理由写在 t2-report.md）。这条扫描本身就是那张清单：
    以后加第 17 处，不管写成 `new_run(...)` 还是 `mod.new_run(...)`，它自己会进列表。
    """
    out: list[tuple[Path, int, str]] = []
    for p in _app_py_files():
        for node in ast.walk(_parse(p)):
            if isinstance(node, ast.Call):
                nm = _birth_call(node)
                if nm is not None:
                    # 定义本身（`async def new_run(...)`）不是调用点，ast.Call 已排除；
                    # execution/services.py 里的 RunRecord(...) 构造由下面 ctor 腿单独管。
                    out.append((p, node.lineno, nm))
    return out


def test_every_run_birth_site_forwards_report_id() -> None:
    """② 每个建 run 的调用点都带 `report_id=`，且 new_run/save_run 把它写进 RunRecord(...)。

    门读源码文本（本仓形状门的常规做法），零 DB。它拦的是**未来**：契约 1 让「建 run」散在
    八个文件里（最多的一家是 scenario/services.py 的 5 处），加第 17 处出生点时漏一行不会有
    任何报错，只会让某些 run 静默没有报告。
    """
    sites = _birth_sites()
    assert len(sites) >= 16, (
        f"只扫到 {len(sites)} 处建 run 的调用点（T2 落地时是 16 处：new_run 8 / save_run 3 / "
        "enqueue 3 / run_single_step 2）⇒ 有人把出生点收敛进某个共用体了。收敛本身可以，"
        "但 ① 的四类主体腿是按「每一家各一次」搭的，覆盖面得重新核对，"
        "别让四类腿悄悄退化成两类；核对完再把这里的数字改小")
    # 阳性对照（内存里，不落文件）：限定调用必须进枚举。今天 app/ 下限定形式是 0 处，
    # 所以 ② 对这条**没有任何现成样本** —— 不加这个对照，「只认 ast.Name」那种退化
    # （修复轮 1 的 I-2）会重新绿回去，而洞还在。
    probe = ast.parse(
        "async def f(db):\n"
        "    await exec_services.new_run(db, project_id='p')\n"   # 限定形式：必须算
        "    await new_run(db, project_id='p')\n"                 # 裸调用：必须算
        "    await orch.enqueue(db, project_id='p')\n"            # 限定形式：必须算
        "    await notifier.publish(db)\n")                       # 不相干名字：不许算
    hits = sorted(n for n in (_birth_call(c) for c in ast.walk(probe)
                              if isinstance(c, ast.Call)) if n)
    assert hits == ["enqueue", "new_run", "new_run"], (
        f"尺子的阳性对照失手，实测抓到 {hits}（应为 ['enqueue', 'new_run', 'new_run']）："
        "限定调用（`mod.new_run(...)`）漏了就把 ② 变成假门；"
        "多了不相干的名字则是把同名方法全拽进来")
    offenders = [f"{p.relative_to(APP)}:{line} {name}()"
                 for p, line, name in sites
                 if "report_id" not in _keyword_names(p, line)]
    assert not offenders, (
        f"{len(offenders)} 处建 run 的调用点没传 report_id：{offenders}。"
        "R-1 T2 的口径是**每个**出生点都透传 ctx.report_id（无 ctx 的点显式写 None 并写明理由，"
        "见 schedule 的场景直跑腿）")

    # 构造函数自己那一腿（D374 腿②同款「加了参数没人写」）：RunRecord(...) 里要有这一格，
    # 且右边的值必须引用**它自己的同名入参**。D374 那版只查「关键字在不在」，判别力不够：
    # `report_id=None`（参数收了就丢）关键字齐摆在源码里，扫关键字的门照样绿。
    tree = _parse(APP / "modules" / "execution" / "services.py")
    writes: dict[str, set[str]] = {}   # 构造函数 -> RunRecord(...) 中 report_id= 右侧引到的名字
    for fn in ast.walk(tree):
        if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        for node in ast.walk(fn):
            if isinstance(node, ast.Call) and _call_name(node.func) == "RunRecord":
                for kw in node.keywords:
                    if kw.arg == "report_id":
                        writes.setdefault(fn.name, set()).update(
                            n.id for n in ast.walk(kw.value) if isinstance(n, ast.Name))
    for ctor in ("new_run", "save_run"):
        cited = writes.get(ctor, set())
        assert "report_id" in cited, (
            f"{ctor} 写进 RunRecord(...) 的 report_id 没引用同名入参（右侧扫到的名字 {sorted(cited)}）"
            "—— 关键字摆着但值是常量（None 之类）或别人的字段，参数收了就丢，列永远是 NULL")

def _keyword_names(p: Path, lineno: int) -> set[str]:
    """按行号找回那一个 Call 的实参名（与 `_birth_sites` 同一把尺子，含限定调用形式）。"""
    for node in ast.walk(_parse(p)):
        if isinstance(node, ast.Call) and node.lineno == lineno and _birth_call(node) is not None:
            return {k.arg for k in node.keywords}
    return set()


# 注入面门（下面那条）的范围 = 出生点文件（由 `_birth_sites()` 自动推）**并上**这份手抄清单。
# 为什么必须并：近一半的执行入参**不住在出生点文件里**，而是在各域的 schemas.py
# （api_test / scenario / ui_test 三家，共 9 个，例：ApiCaseRunIn、ScenarioRunIn、UiSuiteRunIn）——
# 只按「哪些文件建 run」自动推范围的话那 9 个一个都不在门上（修复轮 1 的 I-1；D374 腿① 的
# 手抄 _IN_SCOPE 反倒覆盖了那两个 schemas.py）。到底谁在门上由下面的 `_RUN_INPUT_MODELS`
# 按类名逐一点名核对，本注释不数数（数错一次就会长期误导，这次就错过一次）。
# 反过来**不**并 testplan / analysis 的 schemas.py：那 6 个 *In（PlanReportGetIn /
# PlanReportItemListIn / PlanReportDeleteIn / PlanReportRenameIn / PlanReportSummaryUpdateIn /
# AnalysisReportDeleteIn）本来就按报告 id 取行或删报告，report_id 是它们的正主，扫进来是假红。
_IN_MODEL_FILES = (
    "modules/api_test/schemas.py",
    "modules/scenario/schemas.py",
    "modules/ui_test/schemas.py",
)

# 「本门声称管着谁」的清单：上面那个并集是**文件**级的，模型一旦被搬走就会悄悄脱离覆盖，
# 所以这里按**类名**再钉一次 —— 少了谁宁可红，也不要留着一条声称管着它却管不到的门。
_RUN_INPUT_MODELS = (
    "ApiCaseBatchRunIn", "ApiCaseRunIn", "ApiDebugIn",
    "RerunFailedIn", "RerunStepIn", "ScenarioBatchRunIn", "ScenarioDebugIn", "ScenarioRunIn",
    "UiCaseDebugIn", "UiCaseRunIn", "UiSuiteRunIn",
    "AdbCaseDebugIn", "AdbCaseRunIn",
)


def test_run_accepting_in_models_do_not_declare_report_id() -> None:
    """② 的另一半：ServiceCtx 有这一格，且**执行入口的入参**不许从 HTTP 收 report_id。

    范围 = 建 run 的出生点文件（自动推）∪ `_IN_MODEL_FILES`（手抄的入参模型文件），
    两半各管一段：自动那半保证「新建一家建 run 的服务，它的入参模型同场被扫」，
    手抄那半保证「住在 schemas.py 里的 13 个执行入参在门上」（清单见 `_RUN_INPUT_MODELS`，
    本条会逐个点名核对）。**管不到**的也说清：testplan / analysis 里那 6 个按报告 id
    取行/删报告的 *In 是刻意排除的（report_id 是它们的正主，见 `_IN_MODEL_FILES` 注释）。
    """
    ctx_names: set[str] = set()
    for node in ast.walk(_parse(APP / "core" / "service.py")):
        if isinstance(node, ast.ClassDef) and node.name == "ServiceCtx":
            for sub in node.body:
                if isinstance(sub, ast.AnnAssign) and isinstance(sub.target, ast.Name):
                    ctx_names.add(sub.target.id)
    assert "report_id" in ctx_names, f"ServiceCtx 缺 report_id（实测 {sorted(ctx_names)}）"

    scope = {p for p, _line, _name in _birth_sites()}
    scope_missing = []
    for rel in _IN_MODEL_FILES:
        p = APP / rel
        if not p.exists():
            scope_missing.append(rel)
        else:
            scope.add(p)
    assert not scope_missing, f"注入面范围里的文件不在了：{scope_missing}（搬走了就同步这份清单）"

    in_fields: set[str] = set()
    seen_models: set[str] = set()
    saw_project_id = False
    for p in sorted(scope):
        for node in ast.walk(_parse(p)):
            if isinstance(node, ast.ClassDef) and node.name.endswith("In"):
                seen_models.add(node.name)
                for sub in ast.walk(node):
                    if isinstance(sub, ast.AnnAssign) and isinstance(sub.target, ast.Name):
                        in_fields.add(sub.target.id)
                        if sub.target.id == "project_id":
                            saw_project_id = True
    assert saw_project_id, (
        f"阳性对照失手：{sorted(str(p.name) for p in scope)} 里一个带 project_id 的 *In "
        "模型都没扫到 —— 尺子是死的，本条的绿不算证据")
    # 覆盖核对（放在 report_id 断言之前）：范围自己缩了的话，先报这个，
    # 别让「report_id 不在范围内」被误读成「没人加这一格」。
    lost = sorted(set(_RUN_INPUT_MODELS) - seen_models)
    assert not lost, (
        f"执行入口的入参模型脱离了这个门的范围：{lost}。它们被搬去别的文件了的话，"
        "把新文件加进 _IN_MODEL_FILES —— 别把名字从 _RUN_INPUT_MODELS 里删掉，那是降级覆盖")
    assert "report_id" not in in_fields, (
        f"report_id 泄进了执行入口的入参模型（范围 {sorted(p.name for p in scope)}）："
        "这一格只能由服务端（T3 的投递现场）盖，从 HTTP 入参进来就是让用户自己指定"
        "「这次运行属于哪份报告」的注入面")


# —————————————————————————— ③ 对照：非计划直跑 ⇒ NULL（§二.3 的裁定）


async def test_direct_execution_leaves_report_id_null(client, session, make_user,
                                                     celery_delivery) -> None:
    """③ 四条真 HTTP 直跑路（不经计划）⇒ report_id 必须是 NULL。

    没有这条，① 那种「哪里都有值」的实现也算绿 —— 而列语义（NULL = 未纳入执行容器）
    正是 T1 花一整段注释买下来的东西。api_case 走真同步执行（打到 :1 端口连接失败也没关系，
    run-and-record 端点照样落行，D374 腿④ 同款）。
    """
    boss, h = await make_user("t2ctrl", admin=True)
    pid = await _project(client, h, "ctrl")
    await _seed_four(session, pid, boss.id)

    paths = {
        "scenario": "/scenarios/sc-t2/run",
        "ui_case": "/ui-cases/ui-t2/run",
        "adb_case": "/adb-cases/ad-t2/run",
        "api_case": "/api-cases/ap-t2/run",
    }
    run_ids: dict[str, str] = {}
    for st, path in paths.items():
        r = await client.post(_BASE + path, json={"project_id": pid}, headers=h)
        assert r.status_code == 200, f"{st} 直跑应 200（成败都落行），实测 {r.status_code}：{r.text}"
        run_ids[st] = r.json()["run_id"]

    for st, run_id in run_ids.items():
        row = await _report_row(session, run_id)
        assert row.report_id is None, (
            f"直跑（非计划）的 {st} run {run_id} 带了 report_id={row.report_id!r}："
            "非计划入口的 NULL 是列语义本身，不许拿 plan_id / 别的 id 冒充一个报告")


# ————————————————————————— ④ T3 的边界：plan_execute 现在必须盖 report_id


async def test_plan_execute_fills_report_id_at_dispatch(client, session, make_user,
                                                        monkeypatch) -> None:
    """④ 计划投递：plan_id 照旧盖（D374 不许被动），report_id 这一格**必须**是当场那份容器。

    这一条是 T2 留的「别越界」判据的**翻转版**，翻转本身写在案：T2 那版叫
    `test_plan_execute_does_not_yet_fill_report_id`，期望 `ctx.report_id is None` 且
    `plan_report` 行数不变，docstring 末句明写「T3 落地时这条的期望必须翻转 ——
    那时它才是接上的证据，现在它是『别越界』的证据」。R-1 T3 已在工作区落地，所以
    这里改钉两件真事：

    1. 派发那一刻 `ctx.report_id` == 响应体里的 `report_id`（管道接上了，不是各编一个 id）；
    2. `plan_report` 恰好多出**一份**（一次投递 = 一份容器，不是每条关联一份、也不是零份）。

    与 T2 那版一样用桩 handler（照 `test_d374` 腿③）：这条钉的是「plan_execute 有没有在建
    容器之后把它盖进 ctx」，与四家怎么落行无关（落行由 ① 负责），而桩能直接读到派发那一刻的 ctx。
    """
    from types import SimpleNamespace

    from app.core.registry import REGISTRY

    boss, h = await make_user("t3edge", admin=True)
    pid = await _project(client, h, "edge")
    await _seed_four(session, pid, boss.id)
    r = await client.post(_BASE + "/plans", json={"project_id": pid, "name": "t3edge",
                                                  "automatic_status_update": False}, headers=h)
    assert r.status_code == 201, r.text
    plan_id = r.json()["id"]
    for st, sid in (("scenario", "sc-t2"), ("ui_case", "ui-t2"),
                    ("adb_case", "ad-t2"), ("api_case", "ap-t2")):
        r = await client.post(_BASE + "/plans/" + plan_id + "/case-links", json={
            "project_id": pid, "plan_id": plan_id, "subject_type": st, "subject_id": sid},
            headers=h)
        assert r.status_code == 201, r.text

    before = (await session.execute(text("SELECT COUNT(*) FROM plan_report"))).scalar_one()

    seen: dict[str, tuple[object, object]] = {}

    def rec(svc_name: str):
        async def handler(payload, ctx):
            seen[svc_name] = (getattr(ctx, "plan_id", "MISSING"),
                              getattr(ctx, "report_id", "MISSING"))
            return SimpleNamespace(run_id="run-t3-" + svc_name)
        return handler

    from app.modules.testplan.services import _PLAN_RUN_SERVICES

    for svc in _PLAN_RUN_SERVICES.values():
        spec = REGISTRY.get(svc)
        assert spec is not None, f"{svc} 未注册"
        monkeypatch.setattr(spec, "handler", rec(svc))

    r = await client.post(_BASE + f"/plans/{plan_id}/execute",
                          json={"project_id": pid, "plan_id": plan_id}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["submitted"] == 4, f"四条应全投，实测 {r.json()}"
    assert len(seen) == 4, f"四条派发都应到桩，实测 {sorted(seen)}"

    body_report = r.json()["report_id"]
    assert body_report, f"响应体没带 report_id（实测 {r.json()!r}）：前端要靠它跳进度页"

    for svc, (got_plan, got_report) in seen.items():
        assert got_plan == plan_id, (
            f"{svc} 派发时 ctx.plan_id={got_plan!r}：D374 的既有行为不许被 T3 改动")
        assert got_report == body_report, (
            f"{svc} 派发时 ctx.report_id={got_report!r}，而响应的 report_id={body_report!r}："
            "run 行的 report_id 由各域 handler 从 ctx.report_id 透传（T2 铺的管道），"
            "两处不同值 ⇒ run 会挂到一份响应里查不到的报告上（进度页与 run 行各说一套）")

    after = (await session.execute(text("SELECT COUNT(*) FROM plan_report"))).scalar_one()
    assert after == before + 1, (
        f"一次 plan_execute 之后 plan_report 从 {before} 涨到 {after}（应 +1）："
        "零份 = 「点下去没有 id 可跳」，四份 = 「一次投递四份账」（裁决 3.1 的粒度）")


# —————————————————————————— ⑤ 单步重跑：取当场 ctx，不抄源 run


async def test_rerun_step_takes_ctx_not_source_report(client, session, make_user,
                                                      fake_bus) -> None:
    """⑤ 重跑出的新 run：report_id 来自当场 ctx，plan_id 仍从源 run 继承。

    这一格是我在 T2 里唯一自己拍的行为（`runner.py` 注释里写了理由：报告是对过去的定格，
    后来的重跑不该被塞回那份已定稿的账），所以它必须有一条能红的判据 —— 反过来
    （继承 `src.report_id`）写出来一样自洽，只有把两边喂成不同值才分得开。
    """
    boss, h = await make_user("t2rerun", admin=True)
    pid = await _project(client, h, "rerun")
    # 源报告：一条失败步骤 + 可重建的单节点图（形状照 test_d336 的 _mk_report）。
    from app.modules.execution.models import RunRecord, RunStepResult

    session.add(RunRecord(id="run-t2-src", project_id=pid, subject_type="scenario",
                          subject_id="sc-t2-src", subject_name="源报告", trigger="manual",
                          status="failed", plan_id="plan-t2-src", report_id=SOURCE_REPORT,
                          summary_graph={"version": 1, "nodes": [
                              {"key": "s1", "kind": "set_var", "name": "s1", "ref": None,
                               "config": {"vars": {"k": "s1"}}, "children": []}]},
                          max_runtime_ms=60000))
    session.add(RunStepResult(run_id="run-t2-src", step_key="s1", row_no=0, kind="set_var",
                              status="fail", vars_snapshot={}))
    await session.commit()

    r = await client.post(_BASE + "/runs/run-t2-src/rerun-step",
                          json={"project_id": pid, "step_key": "s1"}, headers=h)
    assert r.status_code == 200, f"单步重跑应 200（同步等终态），实测 {r.status_code}：{r.text}"
    new = await _report_row(session, r.json()["run_id"])

    # 这个 ctx 是 HTTP 直连（任务中心之外没有投递现场），report_id 恒 None ⇒ 新行也是 None，
    # 而**不是** SOURCE_REPORT：这一句就是「没抄源 run」。
    assert new.report_id is None, (
        f"重跑出的 run 把源报告的 {SOURCE_REPORT!r} 抄成了自己的 {new.report_id!r}："
        "已定格的报告不该多出迟到成员（ctx 有值时应取 ctx 的，见 runner.py 注释）")
    assert new.plan_id == "plan-t2-src", (
        f"重跑丢了源 run 的计划归属（plan_id={new.plan_id!r}）：计划是活对象，"
        "继承 plan_id 是 D374 的既有行为，T2 不许顺手改掉")


def test_run_list_response_shape_gained_no_field() -> None:
    """§二.4 的硬要求：`GET /runs` 的出参**一个字都不许多出来**，report_id 归 T4 裁定。

    静态腿（出参模型的字段名，不查库）：① 之后列里有值了，很容易顺手「给列表带上吧」，
    而那是一次契约变更（20+ 个消费方、前端 `in` 判分页的写法都在它射程里）。
    这条会在 T4 决定带出这一格时红 —— 那时**必须**改它，改不动或没改 = 契约悄悄变了。
    """
    from app.modules.execution.services import RunDetailOut, RunOut

    for model in (RunOut, RunDetailOut):
        assert "report_id" not in model.model_fields, (
            f"{model.__name__} 多出了 report_id：T2 不动响应形状（§二.4），"
            "report_id 进不进列表出参是 T4 的契约决定")
        assert "plan_id" not in model.model_fields, (
            f"{model.__name__} 多出了 plan_id —— 那不是本计划的改动，D374 也没带出过它")


def test_rerun_step_passes_ctx_report_id_to_engine() -> None:
    """⑤ 的另一半：调用点确实把 ctx 的值喂给了 `run_single_step`（⑤ 的运行期断言看不到非 None 那半）。

    直连 HTTP 的 ctx 恒 None，所以 ⑤ 只能证明「不抄源 run」；「ctx 有值就带上」那一半
    在这一刀没有任何输入能触发（T3 才有投递现场），只能按形状钉 —— 漏了它，T3 落地时
    那一半会静默停在 None，而 ⑤ 依然全绿。
    """
    src = (APP / "modules" / "scenario" / "services.py").read_text(encoding="utf-8-sig")
    tree = ast.parse(src)
    # 与 _birth_sites 同一把尺子（限定调用也算），别让「改成 engine.run_single_step(...)」
    # 这种写法悄悄退出本条的覆盖面。
    calls = [n for n in ast.walk(tree) if isinstance(n, ast.Call)
             and _call_name(n.func) == "run_single_step"]
    assert len(calls) == 2, f"应有 2 处 run_single_step 调用（单步 + 批处理腿），实测 {len(calls)}"
    for node in calls:
        kw = {k.arg: k.value for k in node.keywords}
        assert "report_id" in kw, f"第 {node.lineno} 行没传 report_id"
        got = kw["report_id"]
        # 右边**必须**是字面的 ctx.report_id：这条不许放宽成「引用了某个 report_id」，
        # 否则 `report_id=src.report_id`（抄源 run，M5 那个错）也能算过。
        assert (isinstance(got, ast.Attribute) and isinstance(got.value, ast.Name)
                and got.value.id == "ctx" and got.attr == "report_id"), (
            f"第 {node.lineno} 行传的不是 ctx.report_id（实测 {ast.dump(got)[:80]}）："
            "重跑的归属由调用现场决定，不许在这里写死 None 或抄源 run")
