"""Celery worker（T9 / D5 兑现点）：L2 执行进程。

起法（Windows 必须 --pool=solo，prefork 不支持，前置取证 §1）：
    celery -A app.worker:celery_app worker --pool=solo -l info

两条铁律（1A 已用血换过）：
① 任务体第一步必须 create_app()：REGISTRY 在 create_app() 之前是空的（"toolbox total: 0"），
   set_perms_resolver / set_audit_writer / env_resolve / api_case_resolve 全在里面装配；
② worker 内用 asyncio.run 桥接现有 async 代码，不引入第二套同步版 DB/总线。

本模块**模块级不 import scenario**：web 侧经 send_task 按名字投递（R42），worker 侧才
需要引擎——引擎 import 全在任务体内。test_execution_worker 扫源码钉这条。
"""
from __future__ import annotations

import asyncio

from celery import Celery

from app.core.config import get_settings

_settings = get_settings()

celery_app = Celery("testpilot", broker=_settings.redis_url, backend=_settings.redis_url)
celery_app.conf.update(
    task_serializer="json",
    result_serializer="json",
    accept_content=["json"],
    # 一个 worker 一次只预取一条：solo 池本来就串行，预取多了等于把排队的 run 攥在
    # 一个可能死掉的进程手里（broker 重启后别的 worker 领不到）。
    worker_prefetch_multiplier=1,
    worker_send_task_events=False,
    timezone="UTC",
)

_booted = False


def _boot() -> None:
    """幂等装配：REGISTRY / perms resolver / audit writer / event bus。"""
    global _booted
    if _booted:
        return
    from app.core.eventbus import init_bus
    from app.main import create_app

    create_app()
    init_bus()
    _booted = True


@celery_app.task(name="scenario.run", acks_late=False)
def run_scenario_task(run_id: str, actor: dict | None = None) -> str:
    """领取并执行一个场景 run。返回值只是投递回执；真相永远以库里 run 行为准。"""
    _boot()

    async def _go() -> None:
        # bus 必须每个循环重新 init：redis-asyncio 的连接池绑死首次使用的 loop，
        # 而 solo 池每个任务一个 asyncio.run——复用全局旧 bus 会在第二个任务上炸
        # "attached to a different loop"。计划原文把 init_bus 放 _boot()，落地实测
        # 后挪进协程体内（_boot 里的 init_bus 保留：给同进程的非任务路径兜底）。
        from app.core.eventbus import init_bus
        from app.modules.scenario.orchestration import _amain

        init_bus()
        await _amain(run_id, actor=actor)

    asyncio.run(_go())
    return run_id
