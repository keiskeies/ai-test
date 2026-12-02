"""D390 定时保留期清理（MS CLEAN_UP_REPORT）：schedule 域新增第 6 类 subject_type。

到点按项目做保留期清理——经 REGISTRY 按名调 taskcenter 的 retention_preview/retention_cleanup
（schedule 不横向 import taskcenter，独立性契约 1，import-linter 保持 4 kept/0 broken）。
确认门 set-time 化：preview 读全局保留期天数 days，cleanup 把同一个 days 同时填
retention_days 与 confirm_retention_days ⇒ 门 `confirm==days` 恒过、无 TOCTOU。

本文件钉的是**调度接线**（建侧门、fire 支路、回执、幂等），不是 taskcenter 的删除机制
本身（那格归 test_d389_retention_cleanup.py，已 2917 全绿）。

五条腿：

L1 建：SYSTEM_ADMIN（持 task:center:manage）建 retention_cleanup 任务 → 201；subject_id 存
   project_id 哨兵；带 env_id → 422（维护型不读 env，_check_env_binding 裸 == 拦）。
L2 建侧门：MEMBER（过 schedule:task:create、拒 task:center:manage）建此主体 → 403
   insufficient_permission 且 details.perm=="task:center:manage"（**有牙**：断言钉在门本身，
   不是「无此项目权限」那格——故脚手架先加 ProjectMember(MEMBER)）。
L3 到点正向：seed 过窗终态 run + 步骤 → fire_task → 回执 ok=True、archived_runs==1；
   last_run 落库、冷表 run_archive 有行、热表 run_step_result 空、run_record **仍在**（§210.61.18）。
L4 到点演员缺失：created_by 指向不存在的人 → fire → 回执 ok=False、reason「创建者已删除」、
   未派发（冷表无行）。
L5 静态自证：svc.SUBJECT_TYPES 含 retention_cleanup 且 _fire_retention 在册（S1a 兜底仍
   ⊆{scenario} 由 test_d377 在 ① 全量钉，本条只钉本域前提）。
L7 幂等：同一任务 fire 两次，第二次 archived_runs==0（NOT IN run_archive）。

L6（词表绝对 pin）不在此文件＝test_d226:85 的 `allowed` 断言，已随本批 bump 到 6 值。
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select, update

from app.modules.execution.models import RunArchive, RunRecord, RunStepResult
from app.modules.iam.models import ProjectMember
from app.modules.schedule import service as svc
from app.modules.schedule.models import ScheduleTask

BASE = "/api/v1/schedule-tasks"
PROJECTS = "/api/v1/projects"


async def _mk_project(client, h, name: str) -> str:
    r = await client.post(PROJECTS, json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _mk_ret_task(client, h, pid: str, **kw) -> str:
    """建 retention_cleanup 任务（subject_id 哨兵＝pid）→ 返回 task_id。"""
    r = await client.post(BASE, json={
        "project_id": pid, "name": "D390 保留期", "subject_type": "retention_cleanup",
        "subject_id": pid, "cron": "0 3 * * *", **kw}, headers=h)
    assert r.status_code in (200, 201), r.text
    return r.json()["id"]


def _seed_over_window_run(session, pid: str, rid: str = "r-old") -> None:
    """一条 365 天前的终态 run＋一步骤（照 test_d389:63/70 形状；缺省 90 天保留期早过）。"""
    session.add(RunRecord(
        id=rid, project_id=pid, subject_type="scenario", subject_id="s1",
        subject_name="场景-" + rid, trigger="manual", status="failed",
        finished_at=datetime.now(UTC).replace(tzinfo=None) - timedelta(days=365)))
    session.add(RunStepResult(run_id=rid, step_key="k1", row_no=0,
                              kind="scenario_step", status="pass"))


@pytest.fixture()
async def admin(client, make_user, session):
    """SYSTEM_ADMIN（is_system_admin=True）→ 持 task:center:manage，L3/L4 的活创建者。"""
    u, h = await make_user("d390_admin", admin=True)
    return {"u": u, "h": h}


# ── L1 建 ─────────────────────────────────────────────────────────────────────
async def test_l1_admin_creates_retention_task_with_project_sentinel(
        client, admin, session) -> None:
    h = admin["h"]
    pid = await _mk_project(client, h, "D390 建")
    tid = await _mk_ret_task(client, h, pid)
    got = await client.get(BASE + "/" + tid, params={"project_id": pid}, headers=h)
    body = got.json()
    assert body["subject_type"] == "retention_cleanup"
    assert body["subject_id"] == pid, "哨兵＝project_id（维护型无任务级对象）"
    assert body["env_id"] is None

    # 带 env_id 建 → 422（_check_env_binding 裸 == 拦，维护型不读 env）
    bad = await client.post(BASE, json={
        "project_id": pid, "name": "D390 env", "subject_type": "retention_cleanup",
        "subject_id": pid, "cron": "0 3 * * *", "env_id": "env-x"}, headers=h)
    assert bad.status_code == 422 and bad.json()["code"] == "validation_failed", bad.text
    assert "不绑定环境" in bad.json()["message"]


# ── L2 建侧门（有牙：MEMBER 过 :create 拒 :manage）────────────────────────────
async def test_l2_member_without_manage_rejected_at_create(client, make_user, session) -> None:
    admin_u, admin_h = await make_user("d390_admin2", admin=True)
    pid = await _mk_project(client, admin_h, "D390 门")
    # MEMBER：perms ["*","-*:delete","-*:manage","-system:*","-agent:full:*"]
    #   ⇒ 过 schedule:task:create（* 命中）；拒 task:center:manage（-*:manage）
    u, mh = await make_user("d390_member", admin=False)
    session.add(ProjectMember(project_id=pid, user_id=u.id, role_code="MEMBER"))
    await session.commit()

    r = await client.post(BASE, json={
        "project_id": pid, "name": "保留期", "subject_type": "retention_cleanup",
        "subject_id": pid, "cron": "0 3 * * *", "enabled": True}, headers=mh)
    assert r.status_code == 403 and r.json()["code"] == "insufficient_permission", r.text
    # 钉在门本身：缺的正是 task:center:manage，不是「无此项目权限」（MEMBER 是成员，过了 :create）
    assert r.json()["details"]["perm"] == "task:center:manage", r.text

    # 正对照：同一 MEMBER 建**非** retention 主体（scenario）能过 :create ⇒ 403 是 D390 门的功劳
    ok = await client.post(BASE, json={
        "project_id": pid, "name": "场景任务", "subject_type": "scenario",
        "subject_id": "s-1", "cron": "0 3 * * *"}, headers=mh)
    assert ok.status_code in (200, 201), ("MEMBER 建 scenario 应过 :create；若红＝门口径跑偏", ok.text)


# ── L3 到点正向 ────────────────────────────────────────────────────────────────
async def test_l3_fire_dispatches_retention_cleanup(client, admin, session) -> None:
    h, pid = admin["h"], await _mk_project(client, admin["h"], "D390 正向")
    _seed_over_window_run(session, pid)
    await session.commit()                       # fire_task 走独立 NullPool，只认已提交行
    tid = await _mk_ret_task(client, h, pid)

    receipt = await svc.fire_task(tid)
    assert receipt["ok"] is True, receipt
    assert receipt["archived_runs"] == 1, receipt
    assert receipt["archived_steps"] >= 1, receipt

    # 冷表有行、热表步骤已删、run_record 仍在（§210.61.18 永久保留）
    assert (await session.execute(
        select(RunArchive).where(RunArchive.run_id == "r-old"))).scalars().all()
    assert (await session.execute(
        select(RunStepResult).where(RunStepResult.run_id == "r-old"))).scalars().all() == []
    assert (await session.execute(
        select(RunRecord).where(RunRecord.id == "r-old"))).scalars().first() is not None

    # last_run 落库（_out 透传，最近结果列能读）
    got = await client.get(BASE + "/" + tid, params={"project_id": pid}, headers=h)
    assert got.json()["last_run"]["ok"] is True
    assert got.json()["last_run"]["archived_runs"] == 1


# ── L4 到点演员缺失（负向）────────────────────────────────────────────────────
async def test_l4_fire_with_missing_creator_returns_honest_receipt(
        client, admin, session) -> None:
    h = admin["h"]
    pid = await _mk_project(client, h, "D390 负向")
    _seed_over_window_run(session, pid)
    await session.commit()
    tid = await _mk_ret_task(client, h, pid)
    # 把创建者指到库里不存在的人（照 test_d226:228 的 .values(created_by=...) 惯法）
    await session.execute(update(ScheduleTask).where(ScheduleTask.id == tid)
                          .values(created_by="ghost-user-d390"))
    await session.commit()

    receipt = await svc.fire_task(tid)
    assert receipt["ok"] is False, receipt
    assert "创建者已删除" in receipt["reason"], receipt
    # 未派发 ⇒ 冷表无行（热表步骤仍在）
    assert (await session.execute(
        select(RunArchive).where(RunArchive.run_id == "r-old"))).scalars().all() == []
    assert (await session.execute(
        select(RunStepResult).where(RunStepResult.run_id == "r-old"))).scalars().all()


# ── L5 静态自证（本域前提；S1a 兜底 ⊆{scenario} 由 test_d377 在 ① 钉）──────
def test_l5_vocab_and_fire_branch_present() -> None:
    assert "retention_cleanup" in svc.SUBJECT_TYPES
    assert svc.SUBJECT_LABELS.get("retention_cleanup") == "保留期清理"
    assert svc.RETENTION_CLEANUP_SERVICE == "retention_cleanup"
    assert svc.RETENTION_PREVIEW_SERVICE == "retention_preview"
    assert callable(getattr(svc, "_fire_retention", None))


# ── L7 幂等 ────────────────────────────────────────────────────────────────────
async def test_l7_second_fire_is_idempotent(client, admin, session) -> None:
    h = admin["h"]
    pid = await _mk_project(client, h, "D390 幂等")
    _seed_over_window_run(session, pid)
    await session.commit()
    tid = await _mk_ret_task(client, h, pid)

    first = await svc.fire_task(tid)
    assert first["ok"] is True and first["archived_runs"] == 1, first
    second = await svc.fire_task(tid)
    assert second["ok"] is True, second
    assert second["archived_runs"] == 0, ("二次清理 NOT IN run_archive 应滤掉已归档 run，实得 "
                                          + str(second["archived_runs"]))
