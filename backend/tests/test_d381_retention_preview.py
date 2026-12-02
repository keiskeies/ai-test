"""D381 首刀判据刀：报告保留期 dry-run（只读预览「将清理多少」，不删任何东西）。

蓝图 §8.8 承诺「终态 run 超保留期（默认 90 天，kv_setting）→ 明细转冷表 run_archive、
明细删」，但代码里 `run_archive` / `retention` 零命中（第八道「文案承诺→兑现」，承诺写在
自家蓝图不是代码注释）。本刀只兑现**读侧**：一个保留期预览端点，报「按当前窗口有多少
终态 run / 明细 / 制品将进冷表」，把删除动作留给第二刀（需二次确认）。

钉的契约（一条判断一条用例）：
① 「终态」用 taskcenter 的权威 `TERMINAL` 桶（D386 单一权威），queued/running **永不**进
   保留期——它们没有 finished_at，就算 created 很老也不算「将清理」（假失败形态：把一条
   还在跑的 run 报成待删＝谎报）。
② 「将清理」= 终态且 finished_at 早过 cutoff（cutoff = now − 保留期天）。finished_at 是朴素
   UTC（execution/services.py:145 `now(UTC).replace(tzinfo=None)`），本刀 now 也取朴素 UTC。
③ 明细/制品两条腿按「将清理的 run 集合」计数（蓝图删除面＝明细转冷表＋制品随保留期任务清），
   run 行、明细、制品三数各报各的，不是笼统一个 N。
④ 保留期可传（预览那个窗口），缺省 90 天；空项目全 0 不报错。
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from app.modules.execution.models import RunArtifact, RunRecord, RunStepResult

_BASE = "/api/v1"


@pytest.fixture()
def fake_bus():
    from fakeredis import FakeAsyncRedis

    from app.core.eventbus import init_bus
    return init_bus(client=FakeAsyncRedis(decode_responses=True))


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _run(session, pid: str, rid: str, *, status: str, finished: datetime | None) -> RunRecord:
    r = RunRecord(id=rid, project_id=pid, subject_type="scenario", subject_id="s1",
                  subject_name="场景-" + rid, trigger="manual", status=status,
                  finished_at=finished)
    session.add(r)
    return r


def _preview(client, h, pid: str, **params):
    qs = {"project_id": pid}
    qs.update(params)
    return client.get(_BASE + "/task-center/retention-preview", params=qs, headers=h)


async def test_terminal_within_window_not_archived(client, session, make_user, fake_bus) -> None:
    """近 90 天内的终态 run 不算「将清理」（cutoff 之后），但计入 terminal_total。"""
    boss, h = await make_user("d381a", admin=True)
    pid = await _proj(client, h, "D381 近")
    now = datetime.now(UTC).replace(tzinfo=None)
    # 三条：一条 10 天前（窗口内）、一条 200 天前（窗口外）、一条刚结束（窗口内）
    _run(session, pid, "r-recent", status="passed", finished=now - timedelta(days=10))
    _run(session, pid, "r-old", status="failed", finished=now - timedelta(days=200))
    _run(session, pid, "r-now", status="error", finished=now - timedelta(hours=1))
    await session.commit()

    r = await _preview(client, h, pid)
    assert r.status_code == 200, r.text
    b = r.json()
    assert b["retention_days"] == 90, "缺省保留期必须是蓝图 §8.8 的 90 天"
    assert b["terminal_total"] == 3, "三条都是终态，terminal_total 数全终态不分窗口"
    assert b["would_archive"] == 1, "只有 200 天前的 r-old 早过 90 天 cutoff"
    # 明细/制品腿：空（没种），各 0
    assert b["would_archive_steps"] == 0 and b["would_archive_artifacts"] == 0
    assert "dry-run" in b["note"], "回执必须自带「这是 dry-run、不删除」的口径，不靠前端记"


async def test_active_runs_never_archived(client, session, make_user, fake_bus) -> None:
    """queued/running 没有 finished_at ⇒ 永不进保留期，哪怕 created 很久以前（假失败形态）。"""
    boss, h = await make_user("d381b", admin=True)
    pid = await _proj(client, h, "D381 活")
    # 一条 queued（无 finished_at）+ 一条 running（无 finished_at）：绝不能被算成待删
    _run(session, pid, "r-q", status="queued", finished=None)
    _run(session, pid, "r-r", status="running", finished=None)
    await session.commit()

    r = await _preview(client, h, pid)
    assert r.status_code == 200, r.text
    b = r.json()
    assert b["terminal_total"] == 0, "queued 不是终态，terminal_total 不数它"
    assert b["would_archive"] == 0, "活任务永远不算待清理（谎报删除＝假失败）"


async def test_steps_and_artifacts_counted_only_for_archive_set(client, session, make_user, fake_bus) -> None:
    """明细/制品两条腿只数「将清理 run 集合」里的，窗口内的 run 的明细不算。"""
    boss, h = await make_user("d381c", admin=True)
    pid = await _proj(client, h, "D381 明细")
    now = datetime.now(UTC).replace(tzinfo=None)
    old = now - timedelta(days=365)
    recent = now - timedelta(days=1)
    _run(session, pid, "r-old", status="failed", finished=old)
    _run(session, pid, "r-recent", status="passed", finished=recent)
    session.add_all([
        RunStepResult(run_id="r-old", step_key="k1", row_no=0, kind="scenario_step", status="fail"),
        RunStepResult(run_id="r-old", step_key="k2", row_no=0, kind="scenario_step", status="pass"),
        RunStepResult(run_id="r-recent", step_key="k3", row_no=0, kind="scenario_step", status="pass"),
        RunArtifact(run_id="r-old", kind="RESPONSE", ref="r-old/a1.json", bytes=10),
        RunArtifact(run_id="r-recent", kind="LOG", ref="r-recent/a2.txt", bytes=5),
    ])
    await session.commit()

    r = await _preview(client, h, pid)
    assert r.status_code == 200, r.text
    b = r.json()
    assert b["would_archive"] == 1, "只有 r-old 早过 cutoff"
    assert b["would_archive_steps"] == 2, "只数 r-old 的 2 条明细，r-recent 的 1 条不算"
    assert b["would_archive_artifacts"] == 1, "只数 r-old 的 1 个制品，r-recent 的不算"


async def test_explicit_retention_days_moves_cutoff(client, session, make_user, fake_bus) -> None:
    """传 retention_days 走那个窗口：同样两条 run，宽窗/窄窗「将清理」数不同。

    「将清理」＝finished_at 早过 cutoff（cutoff = now − 保留期天）。保留期越长 cutoff 越往
    过去推、能收进的越老 ⇒ 同样两条，365 天窗收 0 条、90 天窗只收 100 天那条。
    """
    boss, h = await make_user("d381d", admin=True)
    pid = await _proj(client, h, "D381 窗")
    now = datetime.now(UTC).replace(tzinfo=None)
    _run(session, pid, "r-100", status="passed", finished=now - timedelta(days=100))
    _run(session, pid, "r-30", status="failed", finished=now - timedelta(days=30))
    await session.commit()

    wide = await _preview(client, h, pid, retention_days=365)
    assert wide.status_code == 200, wide.text
    wb = wide.json()
    assert wb["retention_days"] == 365
    assert wb["would_archive"] == 0, "365 天窗：cutoff 推到 365 天前，100/30 天两条都没那么老"

    narrow = await _preview(client, h, pid, retention_days=90)
    nb = narrow.json()
    assert nb["retention_days"] == 90
    assert nb["would_archive"] == 1, "90 天窗：100 天那条早过 90 天 cutoff，30 天那条在窗内"


async def test_narrower_window_cleans_more(client, session, make_user, fake_bus) -> None:
    """同一批数据、保留期越短 ⇒ cutoff 越靠近 now ⇒「将清理」单调不减（窄窗必含宽窗收进的）。

    「将清理」＝finished_at 比 (now − 保留期) 更老。保留期 90 天收「90 天前的」，365 天收
    「365 天前的」。用 400 天（两个窗都收）与 200 天（只 90 天窗收、365 天窗不收）两条，
    窄窗 2、宽窗 1，单调性当场可判。
    """
    boss, h = await make_user("d381g", admin=True)
    pid = await _proj(client, h, "D381 单调")
    now = datetime.now(UTC).replace(tzinfo=None)
    _run(session, pid, "r-400", status="passed", finished=now - timedelta(days=400))
    _run(session, pid, "r-200", status="error", finished=now - timedelta(days=200))
    await session.commit()
    wide = (await _preview(client, h, pid, retention_days=365)).json()
    narrow = (await _preview(client, h, pid, retention_days=90)).json()
    assert narrow["would_archive"] >= wide["would_archive"], "保留期越短收进的只会更多"
    assert narrow["would_archive"] == 2 and wide["would_archive"] == 1, \
        "90 天窗两条（400/200 天）都早过；365 天窗只有 400 天那条早过（200 天在窗内）"


async def test_empty_project_all_zero(client, session, make_user, fake_bus) -> None:
    """空项目（无 run）全 0，不报错；cutoff 仍如实算出。"""
    boss, h = await make_user("d381e", admin=True)
    pid = await _proj(client, h, "D381 空")
    await session.commit()
    r = await _preview(client, h, pid)
    assert r.status_code == 200, r.text
    b = r.json()
    assert b["terminal_total"] == 0 and b["would_archive"] == 0
    assert b["would_archive_steps"] == 0 and b["would_archive_artifacts"] == 0
    assert b["retention_days"] == 90 and b["cutoff"] is not None


async def test_permissions(client, session, make_user, fake_bus) -> None:
    """保留期预览走 task:center:read 门（与 summary/list 同一读桶），只读成员能看。"""
    boss, hb = await make_user("d381f", admin=True)
    ro, hr = await make_user("d381f2")
    pid = await _proj(client, hb, "D381 权限")
    r = await client.put(_BASE + f"/projects/{pid}/members/{ro.id}", json={"role_code": "READONLY"}, headers=hb)
    assert r.status_code == 200, r.text
    rr = await _preview(client, hr, pid)
    assert rr.status_code == 200, rr.text
    assert rr.json()["note"].startswith("dry-run")
