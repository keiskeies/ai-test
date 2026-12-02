"""D359：单步重跑补调回填桥 + 新 run 抄源 plan_id（#35 / 审计 A9，台账 §210.55）。

机制（D374/D376 之后）：单步重跑（`run_single_step`）产生的新 run 行 `plan_id = 源 run.plan_id`
（源非计划 run 时源本就是 NULL ⇒ 新 run 也 NULL，如实；不是插已退役的 run→计划关联行），
新 run 落终态后补调 `sync_automation_case_status`，让「被计划自动更新」的功能用例跟着重跑
结果翻状态（回填 handler 读 run 行 plan_id join 计划开关，同 orchestration.py:289 形状）。

四条腿（对盘判据，修前 ② 必红）：
- ① 新 run 行 `plan_id == 源 run.plan_id`（源是计划 run 时＝计划 id）。
- ② 症状：源功能用例开自动更新＋有 scenario 自动化关联；重跑 passed ⇒ completed、
  重跑 failed ⇒ underway（补桥前功能用例一动不动 ⇒ 修前红）。
- ③ 对照：源非计划 run（plan_id None）重跑 ⇒ 新 run 也 None、不触发计划自动更新（没有计划
  可 join，如实）。
- ④ 批处理腿（run_rerun_failed）复用单步腿内部同一终态格：静态钉 `run_single_step` 在
  scenario/services.py 里被 `run_rerun_step`/`run_rerun_failed` 两个调用点共用。
"""
from __future__ import annotations

import pytest
from fakeredis import FakeAsyncRedis
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from httpx import ASGITransport
from sqlalchemy import select

from app.core.eventbus import EventBus
from app.modules.execution.models import RunRecord
from app.modules.functional.models import FunctionalCase, FunctionalCaseAutomationLink
from app.modules.scenario.engine.events import write_step
from app.modules.scenario.engine.runner import run_single_step
from app.modules.testplan.models import PlanRecord

target = FastAPI()


@target.get("/login")
async def login():
    return JSONResponse({"uid": 42, "code": "0"})


TR = ASGITransport(app=target)
BASE = "http://tp-target"


@pytest.fixture(autouse=True)
def _boot_registry():
    from app.main import create_app

    create_app()


@pytest.fixture()
def bus():
    return EventBus(FakeAsyncRedis(decode_responses=True))


def _actor_admin():
    """合成系统管理员：重跑路径（_env_layers → env_resolve 的 ctx.require("env:config:read")）
    需要过权限位，perms 用通配 "*"（同 test_rerun_step T8 的 _actor_admin）；桥造 ctx 时
    perms 被它自己的 spec.perm 覆写、只从 actor 读 user_id/user_name/is_system_admin，故
    "*" 不影响回填身份（ensure_project_access 走 is_system_admin 快路径，core/service.py:396）。"""
    return {"user_id": "d359-sys", "user_name": "d359-sys", "is_system_admin": True,
            "perms": {"*"}, "entry": "web"}


def _node(cfg: dict) -> dict:
    return {"key": "lg", "kind": "http_direct", "name": "lg", "ref": None,
            "config": cfg, "children": []}


async def _seed_chain(session, pid: str, rid: str, plan_id: str | None,
                      auto: bool | None, *, subject_id: str = "sc-d359",
                      common_assertions: list | None = None,
                      case_status: str = "prepare") -> tuple[str, str]:
    """种一整套重跑源：源 run（盖 plan_id、summary_graph）＋该步 RunStepResult（detail.response
    ＋vars_snapshot base）＋开/关自动更新的计划＋功能用例＋scenario 自动化关联。返回 (plan_id, case_id)。"""
    cfg = {"url": BASE + "/login", "method": "GET"}
    detail: dict = {"request": None,
                    "response": {"status": 200, "headers": {}, "body": '{"uid": 42}',
                                 "elapsed_ms": 5, "body_size": 12, "truncated": False},
                    "assertions": [], "logs": []}
    if common_assertions is not None:
        detail["common_assertions"] = common_assertions
    session.add(RunRecord(id=rid, project_id=pid, subject_type="scenario",
                          subject_id=subject_id, subject_name="D359重跑源",
                          trigger="manual", status="passed", plan_id=plan_id,
                          summary_graph={"version": 1, "nodes": [_node(cfg)]}))
    await write_step(session, rid, "lg", status="pass", kind="http_direct",
                     detail=detail, vars_snapshot={"base": BASE})

    if plan_id is not None:
        session.add(PlanRecord(id=plan_id, project_id=pid, name="D359计划",
                              automatic_status_update=bool(auto)))
        cid = "fc-d359-" + rid
        session.add(FunctionalCase(id=cid, project_id=pid, num=1, template_id="tpl-d359",
                                   name="被重跑拖着走的场景用例", case_status=case_status))
        session.add(FunctionalCaseAutomationLink(
            project_id=pid, case_id=cid, subject_type="scenario", subject_id=subject_id,
            created_by="sys"))
        await session.commit()
        return plan_id, cid
    await session.commit()
    return plan_id, ""


async def _case_status(session, pid: str, case_id: str) -> str:
    row = (await session.execute(
        select(FunctionalCase).where(FunctionalCase.id == case_id))).scalar_one()
    return row.case_status


# —— ① ＋ ②：源是计划 run ⇒ 新 run 抄 plan_id，重跑 passed ⇒ 功能用例翻 completed ——
async def test_rerun_copies_plan_id_and_flips_case(session, conn, bus) -> None:
    pid, rid = "p-d359-pass", "src-d359-pass"
    await _seed_chain(session, pid, rid, "plan-d359-pass", auto=True,
                      subject_id="sc-d359-pass")
    new_id = await run_single_step(session, project_id=pid, source_run_id=rid,
                                   step_key="lg", transport=TR, bus=bus,
                                   actor=_actor_admin())
    new = await session.get(RunRecord, new_id)
    assert new.status == "passed", (new.status, new.error, new.stats)
    # ① 新 run 抄源 plan_id（源是计划 run ⇒ 计划 id）
    assert new.plan_id == "plan-d359-pass", f"新 run 应抄源 plan_id，实际 {new.plan_id!r}"
    # ② 症状：补桥后重跑 passed ⇒ 功能用例翻 completed（修前不动 ⇒ 修前红）
    assert await _case_status(session, pid, "fc-d359-" + rid) == "completed"


# —— ② 的另一格：重跑 failed ⇒ 功能用例翻 underway（D322 口径：跑挂要接着处理） ——
async def test_rerun_failed_flips_case_to_underway(session, conn, bus) -> None:
    """common_assertion 期望 500、实际 200 ⇒ 该步 fail ⇒ 新 run failed ⇒ 回填 underway。
    公共断言落在源步 detail（runner:731 重跑时重放），不靠断言步骤本身。"""
    pid, rid = "p-d359-fail", "src-d359-fail"
    await _seed_chain(session, pid, rid, "plan-d359-fail", auto=True,
                      subject_id="sc-d359-fail",
                      common_assertions=[{"type": "status_code", "expected": 500}])
    new_id = await run_single_step(session, project_id=pid, source_run_id=rid,
                                   step_key="lg", transport=TR, bus=bus,
                                   actor=_actor_admin())
    new = await session.get(RunRecord, new_id)
    assert new.status == "failed", (new.status, new.error, new.stats)
    assert new.plan_id == "plan-d359-fail"
    # ② 跑挂 ⇒ underway（不是 completed）
    assert await _case_status(session, pid, "fc-d359-" + rid) == "underway"


# —— ③ 对照：源非计划 run（plan_id None）⇒ 新 run 也 None，不触发计划自动更新 ——
async def test_rerun_nonplan_source_does_not_flip(session, conn, bus) -> None:
    pid, rid = "p-d359-np", "src-d359-np"
    # 源 plan_id=None：不种计划/用例/关联（没有计划可 join），只种源 run + 步明细
    await _seed_chain(session, pid, rid, None, auto=None, subject_id="sc-d359-np")
    new_id = await run_single_step(session, project_id=pid, source_run_id=rid,
                                   step_key="lg", transport=TR, bus=bus,
                                   actor=_actor_admin())
    new = await session.get(RunRecord, new_id)
    assert new.status == "passed", (new.status, new.error, new.stats)
    # ③ 非计划源：新 run plan_id 也 None（如实，不编计划）
    assert new.plan_id is None, f"非计划源重跑不该认领计划，实际 {new.plan_id!r}"


# —— ④ 批处理腿：run_rerun_step / run_rerun_failed 都调 run_single_step（一处终态格覆盖两腿） ——
def test_batch_leg_shares_the_terminal_block() -> None:
    import ast
    from pathlib import Path

    svc = (Path(__file__).resolve().parents[1]
           / "app" / "modules" / "scenario" / "services.py")
    src = svc.read_text(encoding="utf-8-sig")
    calls = [n for n in ast.walk(ast.parse(src))
             if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)
             and n.func.id == "run_single_step"]
    assert len(calls) == 2, (
        f"run_single_step 调用点应为 2（run_rerun_step 单步 + run_rerun_failed 批处理），"
        f"实际 {len(calls)} ⇒ 批处理腿不再复用单步腿内部终态格，D359 的两腿合一假设破了")
