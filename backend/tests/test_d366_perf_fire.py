"""D366 perf_case 进定时 —— 派发行为腿（spy fire，同 test_schedule_service._SpyCelery 形状）。

静态五端门（test_d366_perf_schedule.py 的 S1-S4）只钉「perf_case 这个词在 5 端齐」，不钉
「fire_task 的 perf 分支体投的是谁」。把分支体写成 send_task("scenario.run") 或把参数序抄成
scenario 的 [run_id, actor]（perf 参数是 [project_id, case_id, actor, run_id]）时，
静态腿**全绿**——只有这条 spy 行为腿会红。这就是第八道「能力存在→能力被派发」的可观察形状。

口径（DECISION.md 的 pytest 行为腿）：`TP_EXEC_MODE=inline` 下 fire 是**投递**不是执行，
故断言「回执 + spy 捕获的 send_task」。异步化后 perf 与 scenario/ui_case 腿同款——fire **预建
一条 queued perf_run 行**（worker 的 amain_perf_case 按 run_id 认领），故回执带 run_id+case_id，
投递参数第 4 位是预建的 run_id。本腿断言「预建行已落库 + 投递参数序」，不断言 worker 真消费。
"""
from __future__ import annotations

from sqlalchemy import select

from app.modules.performance.models import PerfRun
from app.modules.schedule import service as svc


class _SpyCelery:
    def __init__(self, fail: bool = False) -> None:
        self.sent: list = []
        self.fail = fail

    def send_task(self, name, args=None, **kw):
        if self.fail:
            raise OSError("broker down (spy)")
        self.sent.append((name, args, kw))


async def _mk_project(client, h, name: str) -> str:
    r = await client.post("/api/v1/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _seed_perf_case(session, pid: str, name: str = "首页压测") -> str:
    """直接模型插入（同 test_schedule_service._seed_scenario）：perf 分支的 brief 检要读
    perf_case 行的 name/status，status 默认 normal，故插入即可被 fire 认作可投递。"""
    from app.modules.performance.models import PerfCase

    c = PerfCase(project_id=pid, name=name, url="http://perf.test/ping")
    session.add(c)
    await session.commit()
    return c.id


async def _create(client, h, pid, **kw):
    body = {"project_id": pid, "name": "夜跑压测", "subject_type": "perf_case",
            "subject_id": "c_dummy", "cron": "0 2 * * *", **kw}
    return await client.post("/api/v1/schedule-tasks", json=body, headers=h)


async def test_perf_fire_dispatches_perf_run_with_correct_arg_order(
        client, session, make_user, monkeypatch, app) -> None:
    """fire perf_case：预建 queued run 行、投 perf_case.run、参数序 [project_id, case_id, actor,
    run_id]，回执 ok=True 且带 run_id+case_id、审计 entry=schedule / user_id NULL / ok=True。"""
    from app.modules.audit.models import AuditLog

    admin, h = await make_user("perf_sch_admin", admin=True)
    spy = _SpyCelery()
    monkeypatch.setattr(svc, "_celery_client", lambda: spy)

    pid = await _mk_project(client, h, "perf_sch")
    cid = await _seed_perf_case(session, pid)
    r = await _create(client, h, pid, subject_id=cid)
    assert r.status_code == 201, r.text
    task = r.json()

    receipt = await svc.fire_task(task["id"])
    assert receipt["ok"] is True, receipt
    # 异步化：perf 与 scenario/ui_case 腿同款——预建 queued run 行，回执带 run_id+case_id
    assert receipt.get("case_id") == cid
    run_id = receipt.get("run_id")
    assert run_id, "异步化后回执必须带预建的 run_id"

    # 预建的 run 行确实落库且为 queued（worker 认领的锚点）
    await session.rollback()
    run = (await session.execute(
        select(PerfRun).where(PerfRun.id == run_id))).scalar_one_or_none()
    assert run is not None, "fire 应预建 perf_run 行（worker 认领锚点）"
    assert run.status == "queued" and run.project_id == pid and run.case_id == cid

    # fire 用独立 NullPool 会话提交审计；本会话先查会开 RR 快照看不见它 ⇒ 必须在 fire 之后查
    audits = (await session.execute(
        select(AuditLog).where(AuditLog.action == "schedule_task.run"))).scalars().all()
    assert len(audits) == 1, "多/少条审计 = fire 分支走了非预期路径"
    a = audits[0]
    assert a.entry == "schedule" and a.user_id is None, "R144：机器触发审计 entry=schedule / user_id NULL"
    assert a.ok is True and a.target == pid
    assert a.diff["run_id"] == run_id, "审计 diff 应带预建的 run_id（与 scenario/ui_case 腿同款）"

    # 投递：任务名 + 参数序 + queue + actor 快照
    from app.core.config import get_settings

    assert len(spy.sent) == 1, "perf 分支应恰好投一次"
    name, args, kw = spy.sent[0]
    assert name == "perf_case.run", "投错任务名：worker 无对应任务认领，回执 ok 而 run 永不跑"
    assert args[0] == pid and args[1] == cid, (
        "参数序必须是 [project_id, case_id, actor, run_id]——抄成 scenario 的 [run_id, actor] 会静默绿，"
        "worker 拿 case_id 当 run_id 去查 execution 表查不到")
    assert args[3] == run_id, "第 4 参必须是预建的 run_id（worker 认领锚点）"
    actor = args[2]
    assert kw["queue"] == get_settings().task_queue
    assert actor is not None and actor["user_id"] == admin.id, "actor 应是任务创建者快照（R144）"
    assert actor["entry"] == "schedule"


async def test_perf_fire_recycled_case_says_plainly(client, session, make_user, monkeypatch, app) -> None:
    """正对照：perf 用例在回收站 ⇒ 回执说清「在回收站」而非演成「不存在」——与 scenario 腿
    brief[1] != normal 的两态区分同款（回收态既存在也没删，不能并入 absence 让用户去找回收站）。"""
    from app.modules.performance.models import PerfCase

    admin, h = await make_user("perf_sch_admin2", admin=True)
    spy = _SpyCelery()
    monkeypatch.setattr(svc, "_celery_client", lambda: spy)

    pid = await _mk_project(client, h, "perf_sch_rec")
    cid = await _seed_perf_case(session, pid)
    c = (await session.execute(select(PerfCase).where(PerfCase.id == cid))).scalar_one()
    c.status = "recycled"
    await session.commit()

    r = await _create(client, h, pid, subject_id=cid)
    assert r.status_code == 201, r.text
    receipt = await svc.fire_task(r.json()["id"])
    assert receipt["ok"] is False
    assert "回收站" in receipt["reason"] and "不存在" not in receipt["reason"], (
        "回收态要说清「在回收站，未投递」，不能并入「不存在」把用户支去查回收站之外的地方")
    assert len(spy.sent) == 0, "回收态不投递"
