"""D373：执行体没有 except ⇒ 「进 running 之前抛」把 run 永久留在排队中。

取证（收盘四十九，台账 §198.2）：`_execute_adb_run`（`adb_test/debug_services.py:455`）
只有 `try:`，收尾是 `finally:`（`:576`），中间**没有任何 except**；`amain_adb_run`
同样只有 `try/finally`（`finally` 只 dispose 引擎）。⇒ 在 `rec.status = "running"` 落库
之前抛出的异常，既没有 run_end，也没有终态：库里那行永远停在 `queued`，异常则原样抛给
调用方。兜底也不存在：`settle_dead_run`（`execution/services.py:123`）第一行是
`if rec.status != "running": return False`——从未进 running 的行根本不在它的定义域里
（这个名字容易让人以为它管所有死 run）。

可达面（不是理论洞）：三个执行入口只要求 `adb:case:run`，而执行体必走的
`_resolve_parts` → `_env_via_registry` → `env_resolve` 要 `env:config:read`。内置四枚角色
都满足，所以触发面是**自定义角色**：「能跑用例、但不让看环境变量」是一个说得通的授权意图
（`["*", "-env:*"]`），修法落地前它的后果是 run 卡在排队中而不是得到一个结论。

修法口径（§198.4，已落地）：在**领取点**兜——异常时重读库里的 status，仍是 `queued`
才落 `error` + `run_end`（授权类透传 `ApiError.message` 原文，其余折成「执行启动失败：」）；
不在执行体内部 catch（那里 catch 会把「running 之后抛」也一并吞掉，抢走租约/中断口径），
也不改 `_resolve_parts`/`env_resolve` 的鉴权（403 是对的，缺的是结论）。

腿的分层：
- ① 静态：领取点必须有 except，且「仍是 queued ⇒ error + run_end」这条守卫写在兜底内部
  （不是放在 running 分支上）；同时钉执行体最外层 try 仍无 handler（catch 的位置也是判据）。
  彩排见 `.tmp/mut_d373_leg1.py`：M1 完整修法转绿、M2/M3/M4 各只红自己那一维、M5 红位置。
- ② 症状：自定义角色 `["*", "-env:*"]` 的项目成员触发 ⇒ 入口不许抛，且那行必须是
  `error` + `run_end` + 「缺少权限：env:config:read」。
- ③ 对照：同一形状但角色持 `env:config:read` ⇒ 跑通 passed。③ 红说明链路搭错，② 的红不算证据。
- ④ 机制腿：monkeypatch 执行体抛一个与权限无关的异常 ⇒ 同样得到 error 结论、异常不外抛。
  它钉的是「兜底管的是整个排队期窗口，不是权限专有的」；修法落地前这条的期望是反的
  （status 停 queued + 异常外抛），红在那儿＝洞还在。
- ⑤ 守卫必要性：monkeypatch `adb_core.run_adb`（执行体在 running 提交 :497 之后才调它）
  ⇒ 领取点**不许**改写，status 必须仍是 running 且随后 `settle_dead_run` 真能接手。
  它给 ① 的「按 status 分流」提供运行期可判别输入：少了它，那一句守卫只有静态针尖、
  没有任何输入能证明它在挡什么（改写 running 会把「执行进程中断」伪造成「启动失败」）。
- ⑥ 反面对照：running 中的 run 丢了租约键 ⇒ `settle_dead_run` 仍判「执行进程中断」，
  且同一批次里的 queued 行一个字不动。它是定义域边界证明：新兜底不许把这个字符串搬到
  queued 期，也不许把这条取代掉。

覆盖面自述（结论覆盖面 ＝ 取证覆盖面）：① 只判 `amain_adb_run` 这一处领取点与执行体最外层
try 的形状；②③④⑤ 都走 `amain_adb_run` 这一条入口（worker/inline 档）。`adb_case_debug`
直接调 `_execute_adb_run`、不经过领取点，本文件**不覆盖**它——那是有意的：debug 在自己端点
上带自己的 ctx 先鉴权（拿不到 run 行就已被 403），不存在「queued 期无人收尾」那一格。
"""
from __future__ import annotations

import ast
import time
from pathlib import Path

import pytest

_ROOT = Path(__file__).resolve().parents[2]
EXEC_SRC = _ROOT / "backend" / "app" / "modules" / "adb_test" / "debug_services.py"
SERIAL = "192.168.1.50:5555"
DENY_ENV = ["*", "-env:*"]
ALLOW_ENV = ["*", "env:config:read"]


def _steps() -> list[dict]:
    # 假设备 dump XML 里有「登录」（fake_adb 状态机内置页面）——断言能真判绿
    return [{"id": "s1", "type": "home"},
            {"id": "s2", "type": "assert_text", "config": {"text": "登录"}}]


def test_claim_site_converts_a_queued_failure_into_a_terminal_run() -> None:
    """① 领取点必须 catch 并把仍是 queued 的行落成 error + run_end（含分母回执）。"""
    tree = ast.parse(EXEC_SRC.read_text(encoding="utf-8-sig"))
    fns = {n.name: n for n in ast.walk(tree)
           if isinstance(n, ast.AsyncFunctionDef) and n.name in ("amain_adb_run",
                                                                 "_execute_adb_run")}
    assert len(fns) == 2, f"两个函数应各找到 1 处，实测 {sorted(fns)} ⇒ 入口被改名/拆分，本门要跟着改"
    claims = [n for n in ast.walk(fns["amain_adb_run"]) if isinstance(n, ast.Try) and n.handlers]
    assert claims, (
        "amain_adb_run 里没有带 handler 的 try ⇒ 执行体在进 running 前抛的任何异常"
        "原样抛给调用方，run 永久停在 queued（D373 本体形状）")
    # 针尖只落在 handler 正文里：领取点的 try 正文本来就有 `rec.status != "queued"`
    # （幂等判断），拿整个 try 的 dump 找 "queued" 会在什么都没兜住的情况下读到绿。
    bodies = [ast.dump(h) for t in claims for h in t.handlers]
    assert any("queued" in b for b in bodies), (
        f"{len(bodies)} 个 handler 里没有一处按 status 分流：无条件改写会把已终态/"
        "cancelled 的行覆盖掉")
    for needle in ("error", "run_end"):
        assert any(needle in b for b in bodies), (
            f"handler 正文里没有 {needle}：只落终态不发 run_end（或反之）都是半个结论")
    # 兜底必须接得住**任何**抛出物：接窄类型（`except ValueError`）等于洞只对其它类型复发，
    # 而 queued/error/run_end 三根针尖全都还在——没有这根针，变异 A1（换窄类型）能骗过整条 ①。
    assert any("Exception" in ast.dump(h.type) if h.type is not None else True
               for t in claims for h in t.handlers), (
        f"{len(bodies)} 个 handler 没有一个接住 Exception/BaseException ⇒ 兜底只对某类异常生效，"
        "其余照旧外抛（D373 的洞按类型复发）")
    print(f"① 领取点 handler {len(bodies)} 个，逐个 dump 长度={[len(b) for b in bodies]}")
    # 口径另一面：catch 只能在领取点。执行体的最外层 try（包住整个执行体）必须保持
    # 无 handler——running 之后抛的东西要让租约/中断那条口径读到，不能在体内被抹平。
    outer = [n for n in fns["_execute_adb_run"].body if isinstance(n, ast.Try)]
    assert len(outer) == 1, f"执行体最外层应有 1 个 try，实测 {len(outer)} ⇒ 形状变了，重新核对口径"
    assert outer[0].handlers == [], (
        "_execute_adb_run 的最外层 try 加了 except ⇒ 兜底挪进了执行体：running 之后的异常"
        "会被一并吞掉，抢走 settle_dead_run 的中断口径（§198.4 明确不要这种修法）")
    assert outer[0].finalbody, "执行体最外层 try 的 finally 没了 ⇒ 设备锁/租约释放的前提塌了"
    # 分母回执：本文件的控制流清单（打印给人对比覆盖面前后变化；不拿手数的常数当门——
    # 本机实测 14 处，我第一版凭印象写 >=20，那是一条会自己造红的死尺子）
    lines = EXEC_SRC.read_text(encoding="utf-8-sig").splitlines()
    shape = [(i + 1, ln.strip()[:14]) for i, ln in enumerate(lines)
             if ln.strip().startswith(("try:", "except", "finally:"))]
    print(f"debug_services.py try/except/finally 共 {len(shape)} 处：{shape}")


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


async def _actor_of(user, pid: str) -> dict:
    """触发人身份快照：`perms` 从 resolver 解析，一个字节都不手写（D372 口径）。"""
    from app.core.db import get_sessionmaker
    from app.core.service import resolve_project_perms

    async with get_sessionmaker()() as s:
        perms = await resolve_project_perms(s, user.id, bool(user.is_system_admin), pid)
    assert perms is not None, f"{user.id} 在项目 {pid} 解析不出权限 ⇒ 本腿前提塌了"
    return {"user_id": user.id, "user_name": user.name,
            "is_system_admin": bool(user.is_system_admin), "perms": perms, "entry": "http"}


async def _assert_role_shape(pid: str, user_id: str, code: str) -> set[str]:
    """成员行真挂着那个角色、且角色位真能从库里解析出来——前提塌了腿要作废而不是假绿。"""
    from sqlalchemy import select

    from app.core.db import get_sessionmaker
    from app.core.service import resolve_project_perms
    from app.modules.iam.models import ProjectMember

    async with get_sessionmaker()() as s:
        m = (await s.execute(select(ProjectMember).where(
            ProjectMember.project_id == pid, ProjectMember.user_id == user_id)
        )).scalar_one_or_none()
        assert m is not None and m.role_code == code, (
            f"成员行应为角色 {code}，实测 {m and m.role_code!r} ⇒ 身份前提塌了，本腿作废")
        perms = await resolve_project_perms(s, user_id, False, pid)
    assert perms is not None, "resolver 解析不出该成员的权限位 ⇒ 本腿作废"
    print(f"角色 {code} 解析出 {len(perms)} 个权限位：{sorted(perms)}")
    return perms


async def _member_with_role(client, make_user, h_boss, pid: str, tag: str,
                            perms: list[str]) -> tuple[object, str]:
    """真自定义角色 + 真成员（走 role_create / set_member，不自造 perms）。"""
    r = await client.post("/api/v1/custom-roles", json={
        "project_id": pid, "name": "D373角色" + tag, "template_code": "READONLY",
        "perms": perms}, headers=h_boss)
    assert r.status_code == 201, r.text
    code = r.json()["code"]
    u, _h = await make_user("d373u" + tag)
    r = await client.put(f"/api/v1/projects/{pid}/members/{u.id}",
                         json={"role_code": code}, headers=h_boss)
    assert r.status_code == 200, r.text
    return u, code


def _maker():
    from app.core.db import get_sessionmaker

    return get_sessionmaker()


async def _queued_run(client, h, pid: str, tag: str, actor_id: str) -> str:
    """真设备 + 真 adb 用例（两步都过各自门）+ 只造 queued 的 run 行，不触发执行。"""
    r = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "机" + str(time.time_ns() % 10 ** 6),
        "serial": SERIAL}, headers=h)
    assert r.status_code == 201, r.text

    r = await client.post("/api/v1/adb-cases", json={
        "project_id": pid, "name": "d373" + tag, "steps": _steps(),
        "default_device": SERIAL}, headers=h)
    assert r.status_code == 201, r.text
    case = r.json()

    from app.modules.execution.services import new_run

    async with _maker()() as s:
        rec = await new_run(s, project_id=pid, subject_type="adb_case",
                            subject_id=case["id"], subject_name=case["name"],
                            env_id=None, env_name=None, trigger="manual",
                            created_by=actor_id, max_runtime_ms=300_000)
        rid = rec.id
        await s.commit()
    return rid


async def _read(run_id: str) -> tuple[str, str | None, list[str]]:
    from sqlalchemy import select

    from app.modules.execution.models import RunEvent, RunRecord

    async with _maker()() as s:
        rec = (await s.execute(select(RunRecord).where(RunRecord.id == run_id))).scalar_one()
        evs = (await s.execute(
            select(RunEvent).where(RunEvent.run_id == run_id))).scalars().all()
        return rec.status, rec.error, [e.type for e in evs]


async def _amain(rid: str, actor: dict) -> Exception | None:
    """跑一次执行入口，把异常原样带回来（修法落地前的形状就是「异常外抛 + 行不动」）。"""
    from app.modules.adb_test.debug_services import amain_adb_run

    try:
        await amain_adb_run(rid, actor=actor)
    except Exception as exc:  # noqa: BLE001 症状腿要读异常，而不是让它掀掉断言
        return exc
    return None


async def _setup(client, make_user, tag: str):
    boss, hb = await make_user("d373boss" + tag)
    r = await client.post("/api/v1/projects", json={"name": "d373p" + tag}, headers=hb)
    assert r.status_code == 201, r.text
    return boss, hb, r.json()["id"]


async def test_env_perm_denied_run_must_not_stay_queued(client, make_user,
                                                        fake_adb) -> None:
    """② 症状：角色被裁掉 `env:config:read` 的成员触发 ⇒ 入口不许抛、行必须落终态。

    不用 `session` 夹具：run 行与执行体各自开 session，测试这边提前 commit 才能读到。
    """
    _boss, hb, pid = await _setup(client, make_user, "a")
    user, code = await _member_with_role(client, make_user, hb, pid, "a", DENY_ENV)
    perms = await _assert_role_shape(pid, user.id, code)
    from app.core.permissions import match_perm

    assert not match_perm(perms, "env:config:read"), "前提塌了：这个角色其实有 env:config:read"
    assert match_perm(perms, "adb:case:run"), "前提塌了：这个角色跑不了 adb 用例，②测的不是这格"

    rid = await _queued_run(client, hb, pid, "a", user.id)
    exc = await _amain(rid, await _actor_of(user, pid))
    status, err, evs = await _read(rid)
    print(f"实测（②）：raised={type(exc).__name__ if exc else None} status={status} "
          f"error={err!r} events={evs}")
    assert exc is None, (
        f"执行入口把异常抛给调用方（{type(exc).__name__}: {exc}）⇒ 无人给这行收尾（D373）")
    assert status == "error", f"应为 error 结论，实测 {status!r}（停在 queued＝永远没有结论）"
    assert "run_end" in evs, f"缺 run_end：{evs}"
    assert err is not None and "缺少权限：env:config:read" in err, (
        f"原因要说清楚是哪一块权限挡的，实测 error={err!r}")


async def test_env_perm_granted_run_passes(client, make_user, fake_adb) -> None:
    """③ 对照：同一形状但角色有 env:config:read ⇒ 正常跑通。"""
    _boss, hb, pid = await _setup(client, make_user, "b")
    user, code = await _member_with_role(client, make_user, hb, pid, "b", ALLOW_ENV)
    perms = await _assert_role_shape(pid, user.id, code)
    from app.core.permissions import match_perm

    assert match_perm(perms, "env:config:read"), "前提塌了：对照腿必须有这块权限"

    rid = await _queued_run(client, hb, pid, "b", user.id)
    exc = await _amain(rid, await _actor_of(user, pid))
    status, err, evs = await _read(rid)
    assert exc is None, f"{type(exc).__name__}: {exc}"
    assert status == "passed", f"对照腿跑不通＝链路搭错，②的红不算证据：{status} / {err!r}"
    assert "run_end" in evs, str(evs)


async def test_any_early_failure_becomes_an_error_conclusion(client, make_user,
                                                             fake_adb, monkeypatch) -> None:
    """④ 机制腿：与权限无关的异常同样得到 error 结论、不外抛（洞不是权限专有的）。

    修法落地前这条红在「status 停在 queued + 异常外抛」上——那是洞，不是回归。
    """
    import app.modules.adb_test.debug_services as dbg

    _boss, hb, pid = await _setup(client, make_user, "c")
    boss_actor = await _actor_of(_boss, pid)
    rid = await _queued_run(client, hb, pid, "c", _boss.id)

    async def boom(*args, **kwargs):
        raise RuntimeError("探针：执行体在排队期抛（模拟 broker 或 DB 抖动）")

    monkeypatch.setattr(dbg, "_execute_adb_run", boom)
    exc = await _amain(rid, boss_actor)
    status, err, evs = await _read(rid)
    print(f"实测（④）：raised={type(exc).__name__ if exc else None} status={status} "
          f"error={err!r} events={evs}")
    assert exc is None, f"排队期的异常又外抛了（{type(exc).__name__}: {exc}）⇒ 兜底失效"
    assert status == "error", f"实测 {status!r}：停在 queued＝这个形状仍没人收尾"
    assert "run_end" in evs, f"缺 run_end：{evs}"
    assert err is not None and "执行启动失败：" in err and "探针" in err, (
        f"原话要进 rec.error（账面症状要能说出真主语），实测 error={err!r}")


async def test_running_period_raise_is_left_to_the_lease_verdict(
        client, make_user, fake_adb, monkeypatch) -> None:
    """⑤ 守卫的必要性：running 之后抛 ⇒ 领取点**不许**改写，让位给租约判据。

    没有这条，① 的「按 status 分流」只是一句静态针尖，运行期没有任何输入能证明它在挡什么。
    可判别输入是存在的：执行体在 `rec.status = "running"` 提交（:497）之后才调 run_adb
    （:513），所以「patch run_adb 抛」正好落在提交之后。此刻这一行的归属已经是
    settle_dead_run（running + 租约键消失＝执行进程中断）；领取点若不看 status 就改写，
    会把「中断」伪造成「启动失败」——那是 §198.4 反对在执行体里 catch 的同一条理由。
    所以本腿期望 status **仍是 running**，并且随后 settle_dead_run 能真接手（交接成立）。
    """
    from sqlalchemy import select

    import app.modules.execution.adb_core as adb_core
    from app.core.db import get_sessionmaker
    from app.modules.execution.models import RunRecord
    from app.modules.execution.services import settle_dead_run

    _boss, hb, pid = await _setup(client, make_user, "d")
    boss_actor = await _actor_of(_boss, pid)
    rid = await _queued_run(client, hb, pid, "d", _boss.id)

    async def boom(*args, **kwargs):
        raise RuntimeError("探针：run_adb 在 running 提交之后抛")

    monkeypatch.setattr(adb_core, "run_adb", boom)
    exc = await _amain(rid, boss_actor)
    async with get_sessionmaker()() as s:
        rec = (await s.execute(
            select(RunRecord).where(RunRecord.id == rid))).scalar_one()
        status, err = rec.status, rec.error
    print(f"实测（⑤）：raised={type(exc).__name__ if exc else None} status={status} error={err!r}")
    assert exc is None, f"异常仍外抛（{type(exc).__name__}: {exc}）⇒ 兜底没接住，本腿前提变了"
    assert status == "running", (
        f"领取点把 running 改写成了 {status}（error={err!r}）⇒ 「执行进程中断」这一格被伪造掉，"
        "租约/强制释放那条口径再也读不到（queued 守卫失效）")
    assert err is None, f"running 期却被写了 error={err!r}：同上"
    # 交接必须真的成立：执行体的 finally 已放掉租约 ⇒ settle_dead_run 现在能判中断
    async with get_sessionmaker()() as s:
        rec2 = (await s.execute(
            select(RunRecord).where(RunRecord.id == rid))).scalar_one()
        assert await settle_dead_run(s, rec2) is True, (
            "running 期抛出后连 settle_dead_run 也不接手 ⇒ 这一行才是真的没人收尾")
        rec3 = (await s.execute(
            select(RunRecord).where(RunRecord.id == rid))).scalar_one()
        assert rec3.status == "error" and rec3.error == "执行进程中断", (
            f"交棒后结论不对：{rec3.status} / {rec3.error!r}")


async def test_dead_running_run_still_says_interrupted(session, fake_adb) -> None:
    """⑥ 反面对照：running 且租约键消失 ⇒ 仍是「执行进程中断」，且 queued 行不受碰。

    `settle_dead_run` 的定义域是 running。D373 的兜底加在领取点，不许把这个字符串搬到
    queued 期，也不许把这条取代掉。租约键不存在是这条的判据前提，用假总线把它钉住
    （真 Redis 上键名撞车会读到 alive）。
    """
    from sqlalchemy import select

    from app.core.eventbus import get_bus
    from app.modules.execution.models import RunRecord
    from app.modules.execution.services import LEASE_KEY_PREFIX, settle_dead_run

    rec = RunRecord(project_id="d373p-x", subject_type="adb_case", subject_id="d373-x",
                    subject_name="D373中断靶", trigger="manual", status="running",
                    lease_owner="d373-gone")
    other = RunRecord(project_id="d373p-x", subject_type="adb_case", subject_id="d373-y",
                      subject_name="D373排队靶", trigger="manual", status="queued")
    session.add_all([rec, other])
    await session.commit()
    rid, other_id = rec.id, other.id

    assert await get_bus().exists_key(LEASE_KEY_PREFIX + rid) is False, (
        "前提塌了：租约键在 ⇒ settle_dead_run 按口径就不该判中断，本腿作废")
    assert await settle_dead_run(session, rec) is True, "running + 租约键不在 ⇒ 必须判中断"
    changed = (await session.execute(
        select(RunRecord).where(RunRecord.id == rid))).scalar_one()
    assert changed.status == "error" and changed.error == "执行进程中断", (
        f"status={changed.status} error={changed.error!r}")
    untouched = (await session.execute(
        select(RunRecord).where(RunRecord.id == other_id))).scalar_one()
    assert untouched.status == "queued", (
        f"queued 行被改了（{untouched.status}）⇒ 中断兜底越过了自己的定义域")
