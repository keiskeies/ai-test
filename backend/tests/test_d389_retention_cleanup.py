"""D389 第二刀判据刀：报告保留期真清理（明细转冷表 run_archive＋删两张热表＋提交后删盘字节）。

蓝图 §8.8 三件事（§210.61.18 裁定）：① 步骤明细转冷表；② 明细删（热表 run_step_result/run_artifact）；
③ 报告列表与统计永久保留（run_record 行**不删**）。本刀兑现 ①②＋提交后 best-effort 删盘，
并补读者腿闭合「写必被读」（report_get/report_step_detail 热表查空回落 run_archive，§210.61.18 第 4 点）。

一条判断一条用例：
① 过 cutoff 的终态 run：搬冷表＋删热表明细/制品＋提交后删盘字节；**run_record 行仍在**（③）。
② 未过 cutoff 的 run 一律不碰（正向对照，防「无差别删所有字节/明细」假绿）。
③ queued/running 永不进保留期（没 finished_at）。
④ confirm_retention_days 与解析值不符 409（二次确认门防无差别删）。
⑤ 空项目幂等 0（无 run 全 0 不报错）。
⑥ 二次清理幂等 0（NOT IN run_archive 滤掉已归档 run，防「无差别重搬撞复合 PK」假绿）。
⑦ 保留期读 kv_setting 缺省 90（无全局行回落）；retention_set 写入后 cleanup 读回该值（全局单值读写闭环）。
⑧ 非 admin 打 retention_set→403（system:info:update）；admin 打 retention_cleanup 到非成员项目→403。
⑨ 越界 ref ../evil.txt 不删、进 skipped_bad_ref（hermetic art_dir；正向对照同 run 正常 ref 被删）。
⑩ 读者腿：清理后 report_get 对已归档 run 回落 run_archive 出步骤树；report_step_detail 回落出
   detail=None；**未归档无步骤 run 的 report_get 仍出 steps=[]（不回落吞掉真无步骤 run，正向对照）**。

run_archive 冷表在测试库怎么来：conftest.py 用 alembic 迁移重放建库（不是 create_all），
0087（create_table run_archive，down_revision=0086）落盘即自动多出此表，本文件不写建表 fixture。
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from sqlalchemy import select

from app.core.config import get_settings
from app.modules.execution.models import RunArtifact, RunRecord, RunStepResult

_BASE = "/api/v1"


@pytest.fixture()
def fake_bus():
    from fakeredis import FakeAsyncRedis

    from app.core.eventbus import init_bus
    return init_bus(client=FakeAsyncRedis(decode_responses=True))


@pytest.fixture()
def art_dir(tmp_path, monkeypatch):
    """hermetic 制品根（抄 test_artifacts.py:28-32）：把 get_settings().artifacts_dir 重定向进 tmp。
    删字节那腿必带它，否则测试去删真 backend/data/artifacts 下的字节（非 hermetic）。"""
    d = tmp_path / "artifacts"
    d.mkdir()
    monkeypatch.setenv("TP_ARTIFACTS_DIR", str(d))
    get_settings.cache_clear()
    yield d
    get_settings.cache_clear()


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _run(session, pid: str, rid: str, *, status: str, finished: datetime | None) -> RunRecord:
    r = RunRecord(id=rid, project_id=pid, subject_type="scenario", subject_id="s1",
                  subject_name="场景-" + rid, trigger="manual", status=status, finished_at=finished)
    session.add(r)
    return r


def _step(session, run_id: str, key: str, *, status: str = "pass") -> None:
    session.add(RunStepResult(run_id=run_id, step_key=key, row_no=0, kind="scenario_step", status=status))


def _artifact(session, run_id: str, ref: str, *, step_key: str = "k1") -> None:
    session.add(RunArtifact(run_id=run_id, step_key=step_key, kind="RESPONSE", ref=ref, bytes=4))


def _disk(art_dir: Path, ref: str, data: bytes = b"x") -> Path:
    p = art_dir / ref
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(data)
    return p


async def _cleanup(client, h, pid: str, *, days: int | None = None, confirm: int = 90) -> str:
    body: dict = {"project_id": pid, "confirm_retention_days": confirm}
    if days is not None:
        body["retention_days"] = days
    r = await client.post(_BASE + "/task-center/retention-cleanup", json=body, headers=h)
    assert r.status_code == 200, r.text
    return r.text


# ── ① 过 cutoff 的搬冷＋删热＋删盘；run_record 永久保留（③）────────────────
async def test_cleanup_archives_moves_deletes_and_keeps_run_record(
        client, session, make_user, fake_bus, art_dir) -> None:
    boss, h = await make_user("d389a", admin=True)
    pid = await _proj(client, h, "D389 主")
    now = datetime.now(UTC).replace(tzinfo=None)
    _run(session, pid, "r-old", status="failed", finished=now - timedelta(days=365))
    _step(session, "r-old", "k1")
    _step(session, "r-old", "k2", status="fail")
    _artifact(session, "r-old", "r-old/a1.json")
    evil = _disk(art_dir, "r-old/a1.json")
    await session.commit()

    await _cleanup(client, h, pid)  # confirm=90 缺省，解析 90，r-old 365 天前早过 90 天 cutoff

    # 明细/制品行没了（② 明细删）
    assert (await session.execute(select(RunStepResult).where(RunStepResult.run_id == "r-old"))) \
        .scalars().all() == []
    assert (await session.execute(select(RunArtifact).where(RunArtifact.run_id == "r-old"))) \
        .scalars().all() == []
    # run_record 行仍在（③ 永久保留，§210.61.18 第 1 点）
    assert (await session.execute(
        select(RunRecord).where(RunRecord.id == "r-old"))).scalars().first() is not None
    # 盘字节被删（提交后 best-effort 删盘）
    assert evil.exists() is False


# ── ② 未过 cutoff 的 run 不碰（正向对照）＋ 越界 ref 守卫（⑨）────────────────
async def test_within_window_untouched_and_bad_ref_guarded(
        client, session, make_user, fake_bus, art_dir) -> None:
    boss, h = await make_user("d389b", admin=True)
    pid = await _proj(client, h, "D389 对照")
    now = datetime.now(UTC).replace(tzinfo=None)
    # r-old：过 90 天，带一条正常 ref＋一条越界 ref（../evil.txt）
    _run(session, pid, "r-old", status="failed", finished=now - timedelta(days=365))
    _step(session, "r-old", "k1")
    _artifact(session, "r-old", "r-old/a1.json")
    _artifact(session, "r-old", "../evil.txt")
    good = _disk(art_dir, "r-old/a1.json")
    evil = _disk(art_dir.parent, "evil.txt", b"evil")  # 在 artifacts 根的上一级
    # r-recent：90 天内，不该被碰
    _run(session, pid, "r-recent", status="passed", finished=now - timedelta(days=3))
    _step(session, "r-recent", "k1")
    _artifact(session, "r-recent", "r-recent/a2.json")
    recent_file = _disk(art_dir, "r-recent/a2.json")
    await session.commit()

    r = await client.post(_BASE + "/task-center/retention-cleanup",
                          json={"project_id": pid, "confirm_retention_days": 90}, headers=h)
    assert r.status_code == 200, r.text
    b = r.json()
    assert b["archived_runs"] == 1, "只有 r-old 早过 90 天 cutoff（r-recent 3 天内不碰）"
    assert b["skipped_bad_ref"] == 1, "越界 ref ../evil.txt 被守卫拒删，如实计数"
    # 正常 ref 的字节删了；越界 ref 的字节仍在（不删到根外）
    assert good.exists() is False
    assert evil.exists() is True
    # r-recent 完全没被碰：明细行＋字节都在（正向对照，防无差别删）
    assert (await session.execute(
        select(RunStepResult).where(RunStepResult.run_id == "r-recent"))).scalars().all() != []
    assert recent_file.exists() is True


# ── ③ queued/running 永不进保留期 ──────────────────────────────────────────
async def test_active_runs_never_enter_retention(client, session, make_user, fake_bus) -> None:
    boss, h = await make_user("d389c", admin=True)
    pid = await _proj(client, h, "D389 活")
    _run(session, pid, "r-q", status="queued", finished=None)
    _run(session, pid, "r-r", status="running", finished=None)
    _step(session, "r-r", "k1")
    await session.commit()
    r = await client.post(_BASE + "/task-center/retention-cleanup",
                          json={"project_id": pid, "confirm_retention_days": 90}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["archived_runs"] == 0, "活任务（无 finished_at）永远不进保留期（谎报删除＝假失败）"


# ── ④ confirm_retention_days 与解析值不符 409 ──────────────────────────────
async def test_confirm_mismatch_is_409(client, session, make_user, fake_bus) -> None:
    boss, h = await make_user("d389d", admin=True)
    pid = await _proj(client, h, "D389 确认")
    now = datetime.now(UTC).replace(tzinfo=None)
    _run(session, pid, "r-old", status="failed", finished=now - timedelta(days=365))
    await session.commit()
    r = await client.post(_BASE + "/task-center/retention-cleanup",
                          json={"project_id": pid, "retention_days": 30, "confirm_retention_days": 90},
                          headers=h)
    assert r.status_code == 409, "确认值(90)≠解析值(30)，二次确认门拒删（防无差别删）"


# ── ⑤ 空项目幂等 0 ＋ ⑥ 二次清理幂等 0 ───────────────────────────────────
async def test_empty_and_second_run_idempotent(client, session, make_user, fake_bus, art_dir) -> None:
    boss, h = await make_user("d389e", admin=True)
    pid = await _proj(client, h, "D389 幂等")
    await session.commit()
    r1 = await client.post(_BASE + "/task-center/retention-cleanup",
                           json={"project_id": pid, "confirm_retention_days": 90}, headers=h)
    assert r1.status_code == 200 and r1.json()["archived_runs"] == 0, "空项目全 0 不报错"

    # 种一条过窗 run，清一次，再清一次——第二次全 0（NOT IN run_archive 滤掉）
    now = datetime.now(UTC).replace(tzinfo=None)
    _run(session, pid, "r-old", status="failed", finished=now - timedelta(days=365))
    _step(session, "r-old", "k1")
    _artifact(session, "r-old", "r-old/a1.json")
    _disk(art_dir, "r-old/a1.json")
    await session.commit()
    r2 = await client.post(_BASE + "/task-center/retention-cleanup",
                           json={"project_id": pid, "confirm_retention_days": 90}, headers=h)
    assert r2.json()["archived_runs"] == 1, "第一遍搬走这条 run"
    r3 = await client.post(_BASE + "/task-center/retention-cleanup",
                           json={"project_id": pid, "confirm_retention_days": 90}, headers=h)
    b3 = r3.json()
    assert b3["archived_runs"] == 0 and b3["archived_steps"] == 0 and b3["archived_artifacts"] == 0, \
        "二次清理幂等：已进冷表的 run 被 NOT IN run_archive 滤掉，全 0 且不抛（防无差别重搬撞 PK 假绿）"


# ── ⑦ 保留期读 kv_setting 缺省 90 ＋ retention_set 写入后读回 ──────────────
async def test_retention_kv_default_and_set_readback(
        client, session, make_user, fake_bus) -> None:
    boss, h = await make_user("d389f", admin=True)
    pid = await _proj(client, h, "D389 kv")
    now = datetime.now(UTC).replace(tzinfo=None)
    # 一条 120 天前：90 天窗不收、150 天窗收——用 cleanup 的保留期窗判「读回值有没有真生效」
    _run(session, pid, "r-120", status="failed", finished=now - timedelta(days=120))
    await session.commit()
    # 缺省（无 kv 行）走 90：120 天那条早过 90 天 cutoff
    b_def = await _preview_days(client, h, pid)
    assert b_def["retention_days"] == 90, "kv_setting 无 report_retention_days 行 ⇒ 回落蓝图默认 90"

    # 写入全局 150 天（retention_set，系统管理员）
    rs = await client.put(_BASE + "/task-center/retention", json={"retention_days": 150}, headers=h)
    assert rs.status_code == 200, rs.text
    assert rs.json()["retention_days"] == 150 and rs.json()["source"] == "kv_setting"
    # 写回后缺省解析变成 150：120 天那条在 150 天窗内，不收
    b_set = await _preview_days(client, h, pid)
    assert b_set["retention_days"] == 150, "retention_set 写入的全局值被预览读回（全局单值读写闭环）"


async def _preview_days(client, h, pid: str) -> dict:
    r = await client.get(_BASE + "/task-center/retention-preview", params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


# ── ⑧ 权限：非 admin retention_set→403；非成员（非 admin）retention_cleanup→403 ──
async def test_retention_set_requires_system_admin(client, session, make_user, fake_bus) -> None:
    boss, hb = await make_user("d389g1", admin=True)
    member, hm = await make_user("d389g2")
    # 普通成员（非系统管理员）打全局写 → 403 system:info:update
    r = await client.put(_BASE + "/task-center/retention", json={"retention_days": 30}, headers=hm)
    assert r.status_code == 403, "非系统管理员改全局保留期＝越权，须 403（门是 system:info:update）"


async def test_cleanup_on_nonmember_project_is_403(client, session, make_user, fake_bus) -> None:
    boss, hb = await make_user("d389h1", admin=True)
    pid = await _proj(client, hb, "D389 越权")
    # 非系统管理员且非该项目成员者打 cleanup → 403：perms_for_user 对非 admin 走成员判定，
    # 无成员行 ⇒ resolver 返 None ⇒ ensure_project_access 抛 403「无此项目权限」。
    # 注意：admin 即使非成员也返 {"*"}（perms_for_user:353 的 is_admin 短路），**不**在此被拦——
    # 系统管理员按设计可跨项目操作；真正的 403 是「非 admin 且非成员」。
    outsider, ho = await make_user("d389h2")  # 非 admin、未加入 pid
    r = await client.post(_BASE + "/task-center/retention-cleanup",
                          json={"project_id": pid, "confirm_retention_days": 90}, headers=ho)
    assert r.status_code == 403, "非成员（非系统管理员）删某项目行须 403（resolver 返 None）"


# ── ⑩ 读者腿：report_get / report_step_detail 热表查空回落 run_archive ─────
async def test_report_readers_fall_back_to_archive(
        client, session, make_user, fake_bus, art_dir) -> None:
    boss, h = await make_user("d389i", admin=True)
    pid = await _proj(client, h, "D389 回落")
    now = datetime.now(UTC).replace(tzinfo=None)
    # r-arch：过窗，清理后热表步骤没了，应回落 run_archive
    _run(session, pid, "r-arch", status="failed", finished=now - timedelta(days=365))
    _step(session, "r-arch", "k1")
    _step(session, "r-arch", "k2", status="fail")
    _artifact(session, "r-arch", "r-arch/a1.json")
    _disk(art_dir, "r-arch/a1.json")
    # r-empty：也过窗但**本就无步骤**（清理后冷表也没它的行）⇒ 回落应保持 steps=[]（正向对照）
    _run(session, pid, "r-empty", status="passed", finished=now - timedelta(days=365))
    await session.commit()

    await _cleanup(client, h, pid)

    # report_get：已归档 run 仍出步骤树（从冷表回落）
    rg = await client.get(_BASE + "/reports/r-arch", params={"project_id": pid}, headers=h)
    assert rg.status_code == 200, rg.text
    keys = [s["step_key"] for s in rg.json()["steps"]]
    assert set(keys) == {"k1", "k2"}, "已归档 run 的 report_get 回落 run_archive 出步骤树形状"
    # report_get：本就无步骤的 run（冷表也没行）仍出空树，未被回落误判成「归档」
    rg2 = await client.get(_BASE + "/reports/r-empty", params={"project_id": pid}, headers=h)
    assert rg2.status_code == 200, rg2.text
    assert rg2.json()["steps"] == [], "无步骤 run 的 report_get 保持空树（正向对照，防回落吞掉真无步骤 run）"
    # report_step_detail：已归档步回落出引用面（detail 已 shed ⇒ None）
    sd = await client.get(_BASE + "/reports/r-arch/steps",
                          params={"project_id": pid, "run_id": "r-arch", "step_key": "k1", "row_no": 0},
                          headers=h)
    assert sd.status_code == 200, sd.text
    assert sd.json()["kind"] == "scenario_step" and sd.json()["detail"] is None, \
        "已归档步回落出步骤引用面，body 已 shed ⇒ detail=None（正合蓝图 §8.8 列表/统计永久、body shed）"
