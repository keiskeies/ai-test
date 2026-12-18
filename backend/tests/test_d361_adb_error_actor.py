"""D361：ADB 前置 error 腿的 actor 归属链（`_finish_error` → 回填桥 → 功能用例状态）。

缺陷形状（台账 §177.9 定死，收盘四十五实现）：
`adb_test/debug_services.py` 的 `_finish_error` 连 `actor` 形参都没有，尾部
`sync_automation_case_status(db, run=rec, status="error")` 不传 actor。

后果比 §177.9 记的更靠前（本轮取证更正）：`core/automation_sync.py` 造的 ServiceCtx 只塞
entry/user_id/db/perms，`is_system_admin` 用 dataclass 默认 False（service.py:47）。于是丢
actor ⇒ user_id="" ⇒ handler 第一行 `ensure_project_access`（functional/services.py:1781）
走非管理员分支 ⇒ `perms_for_user(db, "", False, pid)` 查不到 ProjectMember ⇒ None ⇒
抛 403（core/service.py:397）⇒ 被桥自身的 except 吞掉（automation_sync.py:56——这条吞本身
是对的纪律：下游副作用不许拖垮 run 终态）。净效果 = **整段回填压根没跑**：功能用例
`case_status` 停在 prepare，连 `updated_by` 都到不了写的地方。同文件的成功腿（
debug_services.py:572）与 ui_test 双胞胎（ui_test/debug_services.py:361）都传 actor=actor
⇒ 同一件事（前置 error）在 UI 域回填、在 ADB 域静默不回填——这才是「两侧漂移」的准确说法。

腿的分层（收盘四十四教训：纯 AST 表达不出调用形状 ⇒ AST 只钉它真能钉的字面 kwarg，
症状交给 async 运行期腿，且落盘前至少跑一条真执行腿）：
- ① 防复发门：全仓每一处 `sync_automation_case_status(...)` 调用必须带 `actor=`，
  并钉死调用面分母（4 个执行域文件 / 6 处）。只断言「没漏」时 0 处与 6 处全对同绿。
- ② `_finish_error` 必须有 keyword-only 的 `actor` 形参。①单独会假绿（形参不存在时调用点
  写 actor=actor 是运行期 TypeError）；②单独也会假绿（签名有了但调用点不传）。
- ③ 运行期症状腿（核心）：trigger=manual 的 run 走「入队后资产变坏」的 `_finish_error`
  路径落 error，计划开 automatic_status_update 且功能用例挂了 adb_case 关联
  ⇒ case_status 必须推进到 underway 且 updated_by 是触发人。功能用例的 updated_by 动手前
  预置成第三人哨兵：建案即写 `updated_by=ctx.user_id`（functional/services.py:567），
  「创建人自己触发」时基线值已等于 boss.id，白送一个绿。
- ④ 对照腿：同一条链的成功腿（本来就传 actor）必须**今天就绿**——它把「我链路/字段读错」
  与「产品有洞」分开；它若红，③ 的红不算证据。
"""
from __future__ import annotations

import ast
import asyncio
import time
from pathlib import Path

import pytest

_ROOT = Path(__file__).resolve().parents[2]
APP = _ROOT / "backend" / "app"

# 调用面分母：grep -rn "sync_automation_case_status(" app 于本轮实测
# = 定义 1（core/automation_sync.py）+ 调用 10（adb 3 / api 1 / scenario 2 / ui 4）
# adb 的第 3 处是 D373 领取点兜底新增的（下方 seen 里有逐处理由）。
# scenario 的第 2 处是 D359 单步重跑补调回填桥（engine/runner.py:901，传 actor）。
# ui 从 2 涨到 4：场景运行新增（426/915 = 不可执行 error 腿，508/991 = 正常终态腿），全部传 actor。
_CALLERS = [
    "core/automation_sync.py",
    "modules/adb_test/debug_services.py",
    "modules/api_test/case_services.py",
    "modules/scenario/orchestration.py",
    "modules/scenario/engine/runner.py",
    "modules/ui_test/debug_services.py",
]
SENTINEL = "d361-sentinel-not-a-user"


def _src(rel: str) -> str:
    return (APP / rel).read_text(encoding="utf-8-sig")


def _calls_named(rel: str, name: str) -> list[ast.Call]:
    out: list[ast.Call] = []
    for n in ast.walk(ast.parse(_src(rel))):
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) \
                and n.func.id == name:
            out.append(n)
    return out


def test_every_sync_bridge_call_site_passes_actor() -> None:
    """① 归属链两环的每个调用点必须带 actor=（防复发门 + 分母）。

    两环 = `sync_automation_case_status(...)`（桥本身）与 `_finish_error(...)`（error 腿
    里唯一能把 actor 递给桥的入口）。只数前者时，「签名有 actor 但调用点漏传」这个形状
    两条 AST 腿都看不见（彩排 M2 实测：修好签名 + 一处漏传 ⇒ 2/2 GREEN）——它只能靠
    async 腿兜，而 async 腿是每条回归都要付的运行成本，静态门就该在这里拦住。
    """
    seen: dict[str, int] = {}
    for rel in _CALLERS:
        assert (APP / rel).is_file(), f"清单里的文件不在盘上：{rel}（调用面变了要同步改 _CALLERS）"
        if rel == "core/automation_sync.py":
            continue  # 定义侧不是调用方
        calls = _calls_named(rel, "sync_automation_case_status")
        seen[rel] = len(calls)  # 键必须是完整路径：两个文件都叫 debug_services.py，
        # 按 basename 折键会让「adb 少一处 + ui 多一处」对消成同一个读数
        for c in calls:
            assert "actor" in {k.arg for k in c.keywords}, (
                f"{rel}:{c.lineno} 调 sync_automation_case_status 不带 actor ⇒ 回填整段被"
                "权限门挡掉（桥的 ctx 不是管理员）：D361 本体形状")
    assert seen == {
        # adb 第三处＝D373 领取点兜底（`amain_adb_run` 的 except）：它也是「写终态 ⇒ 该回填」
        # 的出生点，不带 actor 的话桥那边同样只剩 user_id=''——与另外两处同一个理由。
        "modules/adb_test/debug_services.py": 3,
        "modules/api_test/case_services.py": 1,
        "modules/scenario/orchestration.py": 1,
        # D359：单步重跑的新 run 落终态后补调回填桥（runner.py:901），传 actor。
        "modules/scenario/engine/runner.py": 1,
        # ui 4 处：426/915 = 场景运行不可执行 error 腿，508/991 = 正常终态腿，全部传 actor。
        "modules/ui_test/debug_services.py": 4,
    }, f"调用面与本门分母不一致（新增执行域？补 _CALLERS 并逐处传 actor）：{seen}"
    fe_rel = "modules/adb_test/debug_services.py"
    fe = _calls_named(fe_rel, "_finish_error")
    # 分母 2：problems 腿（505）+ 设备 problem 腿（523）——全部传 actor（360 是定义行）。
    assert len(fe) == 2, (
        f"_finish_error 调用点是 {len(fe)} 处（分母 2：problems 腿 + 设备 problem 腿）"
        f"——调用面变了要同步改本门与 async 腿：{fe_rel}")
    for c in fe:
        assert "actor" in {k.arg for k in c.keywords}, (
            f"{fe_rel}:{c.lineno} 调 _finish_error 不带 actor ⇒ error 腿拿不到触发人，"
            "桥那边只剩 user_id='' ⇒ 整段回填被吞掉的 403 挡死：D361 上游这一环")


def test_finish_error_signature_takes_actor() -> None:
    """② `_finish_error` 必须有 keyword-only 的 actor 形参（grep 会被改名/挪位糊过去）。"""
    tree = ast.parse(_src("modules/adb_test/debug_services.py"))
    fn = next((n for n in tree.body
               if isinstance(n, ast.AsyncFunctionDef) and n.name == "_finish_error"), None)
    assert fn is not None, "_finish_error 不在模块层了（改名/挪类——同步改这条腿）"
    kw_names = [a.arg for a in fn.args.kwonlyargs]
    assert "actor" in kw_names, (
        f"_finish_error 的 keyword-only 形参是 {kw_names}，没有 actor ⇒ error 腿的"
        "归属链从签名这一环就断了（D361）")
    assert "actor" not in [a.arg for a in fn.args.args], (
        "actor 放成位置参：调用点 (db, bus, rec, reason, steps) 的顺序契约会被静默插队")
    # 必须无默认值 = 「强制传」形状：给了默认 None 时，新调用点忘记传 actor
    # 依旧是合法语法且与今天的缺陷逐字节同读数（腿①只数现有关键字，看不见未来的调用点）
    idx = next(i for i, a in enumerate(fn.args.kwonlyargs) if a.arg == "actor")
    assert fn.args.kw_defaults[idx] is None, (
        "actor 带默认值 ⇒ 未来新增调用点漏传是合法语法，缺陷会以同样的形状复发；"
        "必须是必填 keyword-only")


# ══════════════════════ 运行期腿：症状本体 ══════════════════════

SERIAL = "192.168.1.50:5555"


@pytest.fixture()
def fake_adb(monkeypatch):
    """假 WiFi 设备 + 全新 fakeredis 总线（与 test_adb_run.py 同款，锁键不串台）。"""
    from app.core.config import get_settings
    from scripts.fake_device import FakeDeviceManager

    mgr = FakeDeviceManager()
    mgr.with_device(serial=SERIAL)
    monkeypatch.setattr(get_settings(), "adb_path", mgr.adb())
    monkeypatch.setenv("FAKE_ADB_STATE", str(mgr.state_path))
    from app.modules.execution import adb_u2

    monkeypatch.setattr(adb_u2, "connect_session", lambda addr, **kw: None)
    import fakeredis
    import fakeredis.aioredis as fa

    from app.core.eventbus import init_bus

    init_bus(client=fa.FakeRedis(server=fakeredis.FakeServer(), decode_responses=True))
    return mgr


def _steps() -> list[dict]:
    return [{"id": "s1", "type": "home"},
            {"id": "s2", "type": "assert_text", "config": {"text": "登录"}}]


async def _actor_of(boss, pid: str) -> dict:
    """worker/inline 的身份快照（`amain_adb_run` 的 actor 入参形状）。

    `is_system_admin` / `perms` 一律从 `resolve_project_perms` 解析，不手写：
    `tests/test_adb_run.py:127` 那份写死了 `True`/`{"*"}`，我照抄了一份，于是这两条腿
    修好后走的是 `ensure_project_access` 的管理员快路径（`core/service.py:393-394` 直接
    return），压根不查成员行、也不需要真的权限位——**它验证的是我编的身份，不是产品的链路**。
    boss 是项目创建者 = `PROJECT_ADMIN` 成员、非系统管理员，这份事实数据库里就有，
    照实读即可：修好后 error 腿必须靠「成员 + 真实权限位」把回填跑通才算数。
    """
    from app.core.db import get_sessionmaker
    from app.core.service import resolve_project_perms

    async with get_sessionmaker()() as s:
        perms = await resolve_project_perms(s, boss.id, bool(boss.is_system_admin), pid)
    assert perms is not None, f"boss 在项目 {pid} 解析不出权限 ⇒ 前提塌了，本腿作废"
    assert not bool(boss.is_system_admin), (
        "boss 必须是**非**系统管理员：否则 error 腿走管理员快路径，D361 的 403 链永远探不到")
    return {"user_id": boss.id, "user_name": boss.name,
            "is_system_admin": bool(boss.is_system_admin), "perms": perms, "entry": "http"}


async def _setup(client, make_user, tag: str):
    boss, hb = await make_user("d361u" + tag)
    r = await client.post("/api/v1/projects", json={"name": "d361p" + tag}, headers=hb)
    assert r.status_code == 201, r.text
    return boss, hb, r.json()["id"]


async def _mk_device(client, h, pid) -> dict:
    r = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "机" + str(time.time_ns() % 10 ** 6), "serial": SERIAL},
        headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _mk_case(client, h, pid: str, name: str, **kw) -> dict:
    body = {"project_id": pid, "name": name, "steps": _steps()}
    body.update(kw)
    r = await client.post("/api/v1/adb-cases", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _wait_terminal(run_id: str, timeout: float = 40.0) -> dict:
    """终态 + run_end 双条件（同 test_adb_run._wait_terminal，每轮新会话读库）。"""
    from sqlalchemy import select

    from app.core.db import get_sessionmaker
    from app.modules.execution.models import RunEvent, RunRecord

    deadline = time.time() + timeout
    snap: dict = {}
    while time.time() < deadline:
        async with get_sessionmaker()() as s:
            rec = (await s.execute(
                select(RunRecord).where(RunRecord.id == run_id))).scalar_one()
            evs = (await s.execute(select(RunEvent).where(
                RunEvent.run_id == run_id).order_by(RunEvent.seq))).scalars().all()
            snap = {"record": {"status": rec.status},
                    "events": [{"type": e.type} for e in evs]}
        if snap["record"]["status"] in ("passed", "failed", "error", "cancelled") \
                and any(e["type"] == "run_end" for e in snap["events"]):
            return snap
        await asyncio.sleep(0.1)
    raise AssertionError("run " + run_id + " 没到终态+run_end：" + str(snap))


async def _mk_plan(client, h, pid: str, auto: bool) -> str:
    r = await client.post("/api/v1/plans", json={
        "project_id": pid, "name": "D361计划" + str(time.time_ns() % 10 ** 6),
        "automatic_status_update": auto}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _wire_backfill_chain(client, h, session, pid: str, adb_case_id: str,
                               run_id: str, plan_id: str) -> str:
    """回填桥的四个前提一次搭齐，并把 updated_by 预置成哨兵。返回功能用例 id。

    D374：计划行由调用方先造（_mk_plan），run 行盖的是 plan_id——handler 读 run_record
    上的 plan_id，旧的 run→计划关联表 D376 已退役，不再种关联行。"""
    from sqlalchemy import select

    from app.modules.functional.models import FunctionalCase, FunctionalCaseAutomationLink

    r = await client.post("/api/v1/functional-cases",
                          json={"project_id": pid, "name": "被自动化拖着走的用例"}, headers=h)
    assert r.status_code == 201, r.text
    fid = r.json()["id"]

    session.add(FunctionalCaseAutomationLink(
        project_id=pid, case_id=fid, subject_type="adb_case",
        subject_id=adb_case_id, created_by="sys"))
    fc = (await session.execute(
        select(FunctionalCase).where(FunctionalCase.id == fid))).scalar_one()
    assert fc.case_status == "prepare", "起点必须是 prepare，否则 underway 的判定读不出回填"
    assert fc.created_by != SENTINEL, "哨兵必须与任何真实用户不同，否则归属判定是空的"
    fc.updated_by = SENTINEL  # 建案时写的是创建人（=触发人），会白送一个绿
    await session.commit()
    return fid


async def _fc_row(case_id: str):
    from sqlalchemy import select

    from app.core.db import get_sessionmaker
    from app.modules.functional.models import FunctionalCase

    async with get_sessionmaker()() as s:
        return (await s.execute(
            select(FunctionalCase).where(FunctionalCase.id == case_id))).scalar_one()


async def _new_manual_run(pid: str, c: dict, boss, *, max_runtime_ms: int,
                          plan_id: str | None = None) -> str:
    from app.core.db import get_sessionmaker
    from app.modules.execution.services import new_run

    async with get_sessionmaker()() as s:
        rec = await new_run(s, project_id=pid, subject_type="adb_case", subject_id=c["id"],
                            subject_name=c["name"], env_id=None, env_name=None,
                            trigger="manual", created_by=boss.id,
                            max_runtime_ms=max_runtime_ms, plan_id=plan_id)
        rid = rec.id
        await s.commit()
    return rid


async def test_error_leg_backfills_the_functional_case(
    client, session, make_user, fake_adb
) -> None:
    """③ 前置 error 与成功腿一样是结论：回填必须落到位（状态 + 归属人）。

    路径与 test_adb_run.test_asset_rot_after_enqueue_becomes_error_run 同一条
    （queued 后设备停用 ⇒ resolve problems ⇒ `_finish_error`），差别只在链路上多挂了
    回填的四个前提。基线读数：回填整段被权限门挡掉 ⇒ case_status 停在 prepare、
    updated_by 停在哨兵（本腿在修好前应当红）。
    """
    from sqlalchemy import select

    from app.core.db import get_sessionmaker
    from app.modules.adb_test.debug_services import amain_adb_run
    from app.modules.adb_test.models import AdbDevice

    boss, h, pid = await _setup(client, make_user, "361")
    dev = await _mk_device(client, h, pid)
    c = await _mk_case(client, h, pid, "机没了", default_device=SERIAL)
    plan_id = await _mk_plan(client, h, pid, auto=True)
    rid = await _new_manual_run(pid, c, boss, max_runtime_ms=60_000, plan_id=plan_id)
    fid = await _wire_backfill_chain(client, h, session, pid, c["id"], rid, plan_id)

    async with get_sessionmaker()() as s:
        d = (await s.execute(select(AdbDevice).where(AdbDevice.id == dev["id"]))).scalar_one()
        d.enabled = 0
        await s.commit()

    await amain_adb_run(rid, actor=await _actor_of(boss, pid))
    snap = await _wait_terminal(rid)
    assert snap["record"]["status"] == "error", "这条腿测的就是 error 腿"

    fc = await _fc_row(fid)
    assert fc.case_status == "underway", (
        f"error 跑完功能用例还是 {fc.case_status!r}：回填整段没跑（丢 actor ⇒ 桥的 ctx "
        "user_id 为空 ⇒ ensure_project_access 抛 403 被桥吞掉），D361 的本体症状")
    assert fc.updated_by == boss.id, (
        f"回填跑了但 updated_by={fc.updated_by!r}（哨兵 {SENTINEL!r} 没被换掉 ⇒ 没写；"
        f"等于 boss ⇒ 白送）：归属人写不出=通知侧解不出主语")


async def test_success_leg_backfills_today(client, session, make_user, fake_adb) -> None:
    """④ 对照腿：成功腿（本来就传 actor）现在就应绿——红了说明尺子坏，别去改产品。"""
    from app.modules.adb_test.debug_services import amain_adb_run

    boss, h, pid = await _setup(client, make_user, "361ok")
    await _mk_device(client, h, pid)
    c = await _mk_case(client, h, pid, "跑得通的")
    plan_id = await _mk_plan(client, h, pid, auto=True)
    rid = await _new_manual_run(pid, c, boss, max_runtime_ms=300_000, plan_id=plan_id)
    fid = await _wire_backfill_chain(client, h, session, pid, c["id"], rid, plan_id)

    await amain_adb_run(rid, actor=await _actor_of(boss, pid))
    snap = await _wait_terminal(rid)
    assert snap["record"]["status"] == "passed", str(snap)
    fc = await _fc_row(fid)
    assert fc.case_status == "completed", f"passed ⇒ completed（D322 口径），实测 {fc.case_status!r}"
    assert fc.updated_by == boss.id, f"成功腿也写不出人？updated_by={fc.updated_by!r}"
