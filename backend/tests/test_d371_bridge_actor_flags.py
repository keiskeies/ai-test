"""D371：回填桥丢掉 `is_system_admin` ⇒ 非项目成员的系统管理员触发跑完，回填静默不发生。

与 D361 的区别（不是同一条洞的第二条腿）：
D361 是「调用点没把 actor 递给桥」；这里 actor **递到了**，但桥自己造 ctx 时只搬了
`user_id`（`core/automation_sync.py:47-52` 四个键：entry / user_id / db / perms），
`is_system_admin` 与 `user_name` 被丢掉 ⇒ 走 dataclass 默认 False（`core/service.py:47`）。

可达性取证（不是理论洞，四条都在盘上读过）：
1. `perms_for_user`（`iam/project_services.py:351-362`）对 `is_system_admin` 直接返回
   `{"*"}`，否则要求 `ProjectMember` 行存在，无行 ⇒ None；
2. `ensure_project_access`（`core/service.py:391-398`）先 `if ctx.is_system_admin: return`，
   否则拿上面的 None ⇒ 403；
3. 触发侧对「系统管理员但非成员」是**放行**的：`adb_case_run`（`:748`）的
   `ensure_project_access` 之后还有 `assert_row_visible`（`shared/visibility.py:13-18`），
   两者都先看 `is_system_admin` 就通过；
4. `_clean_actor`（`:731-737`）逐键复制 actor ⇒ `is_system_admin` 能穿过 celery 跳
   （`worker.run_adb_case_task` 原样转给 `amain_adb_run`）⇒ 修桥对两种 exec_mode 都有效。
⇒ 系统管理员不加入项目也能把 run 跑完，而回填在桥里被自己造的 403 挡掉、再被
   `except Exception`（`:54`）吞成一条 warning 日志。账面：run 绿，功能用例一动不动。

修法口径：把 actor 自带的 `is_system_admin` / `user_name` 搬进桥的 ctx——这是**如实转达**。
与 D361 那条「不许伪造管理员身份」不冲突：伪造＝actor 没说管理员却塞 True（那会绕掉 D292
权限门），这里 actor 说什么就传什么。`perms={spec.perm}` 不动：管理员分支下
`ensure_project_access` 提前 return 不覆写 perms，随后 `ctx.require(spec.perm)` 正好通过。

腿的分层（两条运行期腿只差一个输入＝管理员身份，构成一张两格表）：
- ① 静态：桥里那**一处** `ServiceCtx(...)` 必须带 `is_system_admin` 与 `user_name`，
  并钉住「本文件 ServiceCtx 恰好 1 处」的分母（ctx 构造被拆进 helper 时这条要红而不是哑）。
  只钉 `user_id` 会假绿——`user_id` 一直是对的。
- ② 症状（修好前应红）：actor = 系统管理员且**非**该项目成员 ⇒ 回填必须落到 completed
  且 `updated_by` 是那位管理员。`updated_by` 起点预置哨兵（收盘四十五：建案即写
  `updated_by=ctx.user_id`，创建人自己触发时基线白送绿）。
- ③ 对照（今天就该绿）：actor = 项目成员且**非**系统管理员 ⇒ 回填照常。它把「我的链路
  搭错」与「产品对管理员有洞」分开；③ 若红，② 的红不算证据。

run 用 `new_run` 直建（run 行盖 plan_id）+ 再直接 `await amain_adb_run(...)`：
若改成 HTTP 触发再补关联，回填读关联的时机与 run 完成时机是竞态（桥的第一条口径就是
「run 行的 plan_id 为空 ⇒ 直接返回」），会把「洞」伪装成 flaky。
"""
from __future__ import annotations

import ast
import asyncio
import time
from pathlib import Path

import pytest

_ROOT = Path(__file__).resolve().parents[2]
APP = _ROOT / "backend" / "app"
BRIDGE = "core/automation_sync.py"
SERIAL = "192.168.1.50:5555"
SENTINEL = "d371-sentinel-not-a-user"


def _src(rel: str) -> str:
    return (APP / rel).read_text(encoding="utf-8-sig")


def test_bridge_ctx_carries_the_admin_flag() -> None:
    """① 桥造 ctx 必须转达 actor 的 `is_system_admin`/`user_name`（含分母）。"""
    calls = [n for n in ast.walk(ast.parse(_src(BRIDGE)))
             if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)
             and n.func.id == "ServiceCtx"]
    assert len(calls) == 1, (
        f"{BRIDGE} 里有 {len(calls)} 处 ServiceCtx（分母 1）——ctx 构造被拆分或挪进 helper 时"
        "本门会失去覆盖面，要跟着改而不是让它哑着")
    kw = {k.arg for k in calls[0].keywords}
    assert {"is_system_admin", "user_name"} <= kw, (
        f"桥的 ServiceCtx 只带 {sorted(kw)} ⇒ 管理员身份与姓名在桥这一环蒸发：非成员系统管理员"
        "触发的 run，回填被桥自己造的 403 挡掉再被 except 吞（D371 本体形状）")


@pytest.fixture()
def fake_adb(monkeypatch):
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


async def _actor_of(user, pid: str) -> dict:
    """触发人身份快照：`is_system_admin` 与 `perms` 都从库里解析，一个都不手写。

    原来这里写死 `is_system_admin: admin` / `perms: {"*" if admin else set()}`，两条腿各错一处：
    ② 的 True 是我替 root 编的（不是 IAM 行里那个 True），走的是 `ensure_project_access`
    的管理员快路径——它恰恰是「桥丢了标志」唯一读不出来的那条路；③ 的空 `perms` 让我自己
    把对照腿搞红（桥今天**会**搬 perms，空集 ⇒ `ctx.require` 403 ⇒ 被吞 ⇒ 没回填），
    按 ③ 自己的口径这还意味着 ② 的红不算证据。两条腿的差别只能是「谁触发」，
    那已经是数据库里真实存在的差别，不需要我再编一份身份。
    """
    from app.core.db import get_sessionmaker
    from app.core.service import resolve_project_perms

    async with get_sessionmaker()() as s:
        perms = await resolve_project_perms(s, user.id, bool(user.is_system_admin), pid)
    assert perms is not None, (
        f"{user.id} 在项目 {pid} 解析不出权限 ⇒ 触发人身份前提塌了，本腿作废")
    return {"user_id": user.id, "user_name": user.name,
            "is_system_admin": bool(user.is_system_admin), "perms": perms, "entry": "http"}


async def _chain(client, h, session, pid: str, tag: str) -> tuple[str, str, str, str]:
    """设备 + adb 用例 + 开自动更新的计划 + 功能用例 + 关联；返回 (case_id,name,plan,fid)。"""
    from sqlalchemy import select

    from app.modules.functional.models import FunctionalCase, FunctionalCaseAutomationLink

    r = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "机" + str(time.time_ns() % 10 ** 6),
        "serial": SERIAL}, headers=h)
    assert r.status_code == 201, r.text

    r = await client.post("/api/v1/adb-cases", json={
        "project_id": pid, "name": "d371" + tag, "steps": _steps(),
        "default_device": SERIAL}, headers=h)
    assert r.status_code == 201, r.text
    case = r.json()

    r = await client.post("/api/v1/plans", json={
        "project_id": pid, "name": "D371计划" + str(time.time_ns() % 10 ** 6),
        "automatic_status_update": True}, headers=h)
    assert r.status_code == 201, r.text
    plan_id = r.json()["id"]

    r = await client.post("/api/v1/functional-cases",
                          json={"project_id": pid, "name": "被拖着走的用例"}, headers=h)
    assert r.status_code == 201, r.text
    fid = r.json()["id"]
    session.add(FunctionalCaseAutomationLink(
        project_id=pid, case_id=fid, subject_type="adb_case",
        subject_id=case["id"], created_by="sys"))
    fc = (await session.execute(
        select(FunctionalCase).where(FunctionalCase.id == fid))).scalar_one()
    assert fc.case_status == "prepare", "起点必须钉在 prepare，否则 completed 的判定读不出回填"
    assert fc.created_by != SENTINEL, "哨兵必须与任何真实用户不同"
    fc.updated_by = SENTINEL  # 建案写的是创建人，不挪开就白送一个绿
    await session.commit()
    return case["id"], case["name"], plan_id, fid


async def _fire(pid: str, case_id: str, case_name: str, actor: dict, session,
                plan_id: str) -> str:
    """queued run 盖 plan_id（D374 后回填读 run 行；旧关联表 D376 已退役，不再种 link）。"""
    from app.core.db import get_sessionmaker
    from app.modules.execution.services import new_run

    async with get_sessionmaker()() as s:
        rec = await new_run(s, project_id=pid, subject_type="adb_case", subject_id=case_id,
                           subject_name=case_name, env_id=None, env_name=None,
                           trigger="manual", created_by=actor["user_id"],
                           max_runtime_ms=300_000, plan_id=plan_id)
        rid = rec.id
        await s.commit()

    from app.modules.adb_test.debug_services import amain_adb_run

    await amain_adb_run(rid, actor=actor)
    return rid


async def _wait_terminal(run_id: str, timeout: float = 40.0) -> dict:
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
            snap = {"status": rec.status, "events": [e.type for e in evs]}
        if snap["status"] in ("passed", "failed", "error", "cancelled") \
                and "run_end" in snap["events"]:
            return snap
        await asyncio.sleep(0.1)
    raise AssertionError("run 没到终态+run_end：" + str(snap))


async def _fc_row(case_id: str):
    from sqlalchemy import select

    from app.core.db import get_sessionmaker
    from app.modules.functional.models import FunctionalCase

    async with get_sessionmaker()() as s:
        return (await s.execute(
            select(FunctionalCase).where(FunctionalCase.id == case_id))).scalar_one()


async def _setup(client, make_user, tag: str):
    """建项目的是 boss（成员）；root 只拿系统管理员身份，**不加成员行**。"""
    boss, hb = await make_user("d371boss" + tag)
    r = await client.post("/api/v1/projects", json={"name": "d371p" + tag}, headers=hb)
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    root, _hr = await make_user("d371root" + tag, admin=True)
    # 两个前提各钉一次：root 真管理员 / boss 真非管理员——塌了的话 ②③ 读的是同一格
    # 用真值判断而非 is True：列是 Boolean，但 MySQL 侧可能以 int 物化，身份比较会假红
    assert bool(root.is_system_admin) and not bool(boss.is_system_admin), (
        f"身份前提塌了：root={root.is_system_admin} boss={boss.is_system_admin}"
        " ⇒ ② 测不到 D371、③ 也不再是「成员且非管理员」那一格")
    assert boss.id != root.id
    return boss, hb, pid, root


async def test_nonmember_admin_run_backfills(client, session, make_user, fake_adb) -> None:
    """② 症状：系统管理员且非项目成员触发 ⇒ 回填必须照样发生（修好前应当红）。"""
    boss, hb, pid, root = await _setup(client, make_user, "a")
    case_id, case_name, plan_id, fid = await _chain(client, hb, session, pid, "a")

    rid = await _fire(pid, case_id, case_name, await _actor_of(root, pid), session, plan_id)
    snap = await _wait_terminal(rid)
    assert snap["status"] == "passed", f"先确认 run 本身跑通了：{snap}"

    fc = await _fc_row(fid)
    assert fc.case_status == "completed", (
        f"root（系统管理员、非成员）跑通后功能用例仍是 {fc.case_status!r}：桥没搬这个标志 ⇒"
        " ctx 被当非成员 ⇒ ensure_project_access 抛 403 ⇒ 被 except 吞 ⇒ 整段回填没跑（D371）")
    assert fc.updated_by == root.id, (
        f"归属人应为触发者 root（{root.id}），实测 {fc.updated_by!r}；哨兵={SENTINEL!r} 没换掉"
        "＝没写，等于 boss＝说明触发链跑错了人")


async def test_member_nonadmin_run_backfills_today(client, session, make_user,
                                                   fake_adb) -> None:
    """③ 对照：成员且非系统管理员触发，今天就该绿。红了＝链路搭错，② 的红不算证据。"""
    boss, hb, pid, _root = await _setup(client, make_user, "b")
    case_id, case_name, plan_id, fid = await _chain(client, hb, session, pid, "b")

    rid = await _fire(pid, case_id, case_name, await _actor_of(boss, pid), session, plan_id)
    snap = await _wait_terminal(rid)
    assert snap["status"] == "passed", str(snap)
    fc = await _fc_row(fid)
    assert fc.case_status == "completed", f"passed ⇒ completed（D322 口径），实测 {fc.case_status!r}"
    assert fc.updated_by == boss.id, f"updated_by={fc.updated_by!r}"

