"""run_load（单请求形态）的失败样本策略 —— 与 execute_plan 侧同口径钉死。

这个形态的关键事实（生产 docstring 自己也写明）：worker 每轮只发一条请求，
`startnextloop` 与 `continue` **行为完全等价**（无"本轮剩余 sampler"可放弃）。这条等价
本身就是口径：能钉的是"startnextloop 失败后下一轮照开、什么都不停"，钉不了"它与
continue 有差别"——真有差别反而是错。五值里的其余四值在本形态都有可观测差别，逐条钉。

handler 全是 httpx.MockTransport，零真网络；路由口径与 execute_plan 侧测试同构：
`_one_shot` 全局首枪 500、`_stagger` 首枪 0.05s 失败 + 第二枪 0.3s 才回来（演记录闸）、
`_fail_second` 让赢者先成功去睡 think、输者后失败置全局停（演 think 检查点）。
"""
from __future__ import annotations

import asyncio
from collections import Counter
from dataclasses import dataclass, field
from typing import Any

import httpx

from app.modules.performance.services import run_load

DUR = 30  # 窗口兜底：语义正确时远先于它收口


@dataclass
class FakeCase:
    """run_load 只从 c 上读这些属性——不 import ORM 构造，避免把 DB 会话拖进纯执行测试。"""
    method: str = "GET"
    url: str = "http://ose.test/one"
    headers: list = field(default_factory=list)
    body: dict = field(default_factory=lambda: {"type": "none", "content": None})
    assertions: list = field(default_factory=lambda: [
        {"type": "status_code", "expected": 200}])
    concurrency: int = 1
    duration_seconds: int = DUR
    ramp_up_seconds: float = 0.0
    think_time_seconds: float = 0.0
    timeout_ms: int = 5000


def _case(**over: Any) -> FakeCase:
    return FakeCase(**over)


def _one_shot():
    calls: dict = {"n": 0, "per_task": Counter()}

    async def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        calls["per_task"][id(asyncio.current_task())] += 1
        if calls["n"] == 1:
            return httpx.Response(500, json={"ok": False})
        return httpx.Response(200, json={"ok": True})

    return httpx.MockTransport(handler), calls


def _stagger():
    calls: dict = {"n": 0}

    async def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        if calls["n"] == 1:
            await asyncio.sleep(0.05)
            return httpx.Response(500, json={"ok": False})
        await asyncio.sleep(0.3)
        return httpx.Response(200, json={"ok": True})

    return httpx.MockTransport(handler), calls


def _fail_second():
    calls: dict = {"n": 0}

    async def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        if calls["n"] == 1:
            await asyncio.sleep(0.01)
            return httpx.Response(200, json={"ok": True})
        await asyncio.sleep(0.05)
        return httpx.Response(500, json={"ok": False})

    return httpx.MockTransport(handler), calls


async def _run(case: FakeCase, transport, policy: str) -> dict:
    return await asyncio.wait_for(
        run_load(case, transport=transport, on_sample_error=policy), timeout=15)


# ── continue（含词表外兜底）：失败从不中断整场 ───────────────────────────────

async def test_run_load_continue_失败只记一笔_两个worker与全场都不受打扰() -> None:
    transport, calls = _one_shot()
    out = await _run(_case(concurrency=2, duration_seconds=1, think_time_seconds=0.05),
                     transport, "continue")
    per = sorted(calls["per_task"].values())
    assert out["failed"] == 1 and out["error"] == 0
    assert per[0] >= 5 and per[1] >= 5, f"有 worker 被误停：每 worker 请求数 {per}"
    assert out["total_requests"] == calls["n"] == sum(per)
    assert out["status"] == "failed"


async def test_run_load_词表外策略落回continue_跑满窗口而不是炸场() -> None:
    # 列上直写/手改库可能给出词表外的值（API 层 pydantic 挡不住存量数据）。
    # 口径：执行层不猜词表外语义，兜底 continue——场子照常跑完。
    transport, calls = _one_shot()
    out = await _run(_case(concurrency=2, duration_seconds=1, think_time_seconds=0.05),
                     transport, "halt_everything")
    assert out["failed"] == 1
    assert out["total_requests"] == calls["n"] >= 10
    assert out["status"] == "failed"


# ── startnextloop：本形态与 continue 等价，钉"什么都不停" ────────────────────

async def test_run_load_startnextloop_失败后下一轮照开_与continue无差别() -> None:
    # 本形态一轮就一条请求，"跳过本轮剩余"无剩余可跳。可观测口径 = 与 continue 同样
    # 什么都不中断。变异把它接成 stopthread/stoptest → 只有出错 worker 或全场停 → 先红。
    transport, calls = _one_shot()
    out = await _run(_case(concurrency=2, duration_seconds=1, think_time_seconds=0.05),
                     transport, "startnextloop")
    per = sorted(calls["per_task"].values())
    assert per[0] >= 5 and per[1] >= 5, f"startnextloop 误停了 worker：{per}"
    assert out["failed"] == 1 and out["total_requests"] == calls["n"]


# ── stopthread：只结束出错 worker，别人跑满窗口 ──────────────────────────────

async def test_run_load_stopthread_只结束出错worker_无辜者跑满窗口() -> None:
    transport, calls = _one_shot()
    out = await _run(_case(concurrency=2, duration_seconds=1, think_time_seconds=0.05),
                     transport, "stopthread")
    per = sorted(calls["per_task"].values())
    assert len(per) == 2 and per[0] == 1, f"出错 worker 没被单独结束：{per}"
    assert per[1] >= 5, f"无辜 worker 被误停：{per}"
    assert out["total_requests"] == calls["n"] == sum(per)
    assert out["failed"] == 1 and out["error"] == 0 and out["status"] == "failed"


# ── stoptest vs stoptestnow：唯一分野 = 置位后才回来的在途结果进不进报表 ─────

async def test_run_load_stoptest_优雅收口_在途无辜样本照常进报表() -> None:
    transport, calls = _stagger()
    out = await _run(_case(concurrency=2), transport, "stoptest")
    assert calls["n"] == 2  # 置位后无第三枪
    assert out["total_requests"] == 2 and out["failed"] == 1 and out["success"] == 1
    assert out["error"] == 0 and out["status"] == "failed"
    assert 0.2 < out["actual_seconds"] < 5  # 等完在途 0.3s，绝不拖到 30s 窗口


async def test_run_load_stoptestnow_在途无辜样本丢闸外_触发者仍留表() -> None:
    # 记录闸口径（与 execute_plan 侧同一件事）：发了 2 枪、报表只 1 条 → 无辜者被闸掉；
    # 那 1 条是 failed → 触发者没被自己置的闸误伤。
    transport, calls = _stagger()
    out = await _run(_case(concurrency=2), transport, "stoptestnow")
    assert calls["n"] == 2
    assert out["total_requests"] == 1 and out["failed"] == 1
    assert out["error"] == 0 and out["status"] == "error"  # success==0 → 整体 error
    assert out["actual_seconds"] < 5


# ── think 检查点：全局停叫醒 5 秒 think，不睡满 ──────────────────────────────

async def test_run_load_think等待被全局停叫醒_两种停法都不留睡岗的() -> None:
    for policy in ("stoptest", "stoptestnow"):
        transport, calls = _fail_second()
        out = await _run(_case(concurrency=2, think_time_seconds=5.0), transport, policy)
        assert calls["n"] == 2, f"{policy}：停之后还发了第三枪"
        assert out["total_requests"] == 2 and out["failed"] == 1 and out["success"] == 1
        assert out["status"] == "failed"
        assert out["actual_seconds"] < 5, f"{policy}：think 睡满了 5 秒没被叫醒"
