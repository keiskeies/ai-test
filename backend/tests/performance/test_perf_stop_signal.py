"""stop_signal 外部停止桥（D590 运行中停止）——run_load 与 execute_plan 同口径钉死。

被测路径：run_load（单请求形态）收 stop_signal 回调；ExternalStopWatcher 后台任务按
EXTERNAL_STOP_POLL_S（0.5s）轮询，为真则置位引擎内部 stop_all——worker 既有检查点收敛，
在途请求照常记录（优雅停，stop_now 保持 False，记录闸不动）。

钉的口径：
1. 信号为真 → 提前收口（actual_seconds 远小于 duration），且秒桶仍按 duration 铺满、
   后段是真实的 0（空桶 = 确实没流量，不是假数据）。
2. 在途请求照常进报表（优雅停，与 stoptest 同语义；区别于 stoptestnow 的记录闸）。
3. 信号源异常 = 不停：取消通道抖动不该误杀正跑着的压测。
4. 不给 stop_signal（None）= 历史行为：跑满窗口。

**事件循环饥饿（实测发现，写进测试设计）**：watcher 是后台任务，靠事件循环调度。一个
think=0、ramp=0 的 worker 会把循环占满（实测 3s 打 4.9 万枪），watcher 一次都轮不上——
停止信号永远到不了。所以本文件的负载用例都带 think_time（真实压测必有 think；生产里
零 think 的极限压测本来就不该期待"点停止立刻生效"）。EXTERNAL_STOP_POLL_S 的 0.5s 粒度
假设循环会呼吸，这条在测试里用 think 兑现。

handler 全是 httpx.MockTransport，零真网络。轮询粒度 0.5s 意味着"信号为真后最多多跑
0.5s 才收口"——断言用"远小于 duration"而不是精确秒数，避免与调度抖动对赌。
"""
from __future__ import annotations

import asyncio
from collections import Counter
from dataclasses import dataclass, field
from typing import Any

import httpx

from app.modules.performance.executor_map import build_run_plan, execute_plan
from app.modules.performance.services import run_load

DUR = 30  # 窗口兜底：外部停语义正确时远先于它收口
THINK = 0.01  # 让出事件循环给 watcher（见模块 docstring 的饥饿说明）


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
    think_time_seconds: float = THINK
    timeout_ms: int = 5000


def _case(**over: Any) -> FakeCase:
    return FakeCase(**over)


def _ok_handler(calls: dict):
    """全 200（即时），带 n / per_task 记账——外部停后"还发没发新枪"靠它数。"""
    calls["n"] = 0
    calls["per_task"] = Counter()

    async def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        calls["per_task"][id(asyncio.current_task())] += 1
        return httpx.Response(200, json={"ok": True})

    return httpx.MockTransport(handler)


class Signal:
    """可手动置真的外部停止信号；after_calls 条请求后置真（模拟"点停止"的时刻）。"""

    def __init__(self, calls: dict | None = None, after_calls: int = 3) -> None:
        self._calls = calls
        self._after = after_calls
        self.fired = False
        self.polls = 0

    async def __call__(self) -> bool:
        self.polls += 1
        if self._calls is not None and self._calls["n"] >= self._after:
            self.fired = True
        return self.fired


# ── run_load：信号为真 → 优雅提前收口 ────────────────────────────────────────

async def test_run_load_外部停信号置真_提前收口且指标诚实() -> None:
    calls: dict = {}
    transport = _ok_handler(calls)
    sig = Signal(calls, after_calls=2)
    # concurrency=1 单 worker 连发；信号在第 2 枪后置真 → 最多多跑 0.5s 收口。
    out = await asyncio.wait_for(
        run_load(_case(concurrency=1, duration_seconds=DUR), transport=transport,
                 stop_signal=sig), timeout=15)
    # 收口口径：actual_seconds 远小于 DUR（信号置真后最多多跑一个轮询粒度 0.5s）。
    # 不用 calls["n"] < DUR：DUR 是秒数不是枪数，两者没有直接关系。
    assert out["actual_seconds"] < 5, f"收口太慢：actual_seconds={out['actual_seconds']}"
    # 诚实指标：秒桶按 duration 铺满，后段是真实的 0；total = 实际发出的枪数。
    assert out["total_requests"] == calls["n"]
    assert len(out["samples"]) == DUR, f"秒桶没按 duration 铺满：{len(out['samples'])}"
    tail = out["samples"][int(out["actual_seconds"]) + 1:]
    assert all(s["requests"] == 0 for s in tail), "收口后仍有非空秒桶（假数据）"
    assert out["error"] == 0 and out["status"] == "passed"


async def test_run_load_外部停在途请求照常进报表_优雅停语义() -> None:
    # 优雅停（= stoptest）：置位 stop_all 但 stop_now 保持 False，记录闸不动——
    # 在途请求跑完后结果照常进表。用慢 handler 演"信号置真时还有一枪在途"。
    calls: dict = {"n": 0, "per_task": Counter()}

    async def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        calls["per_task"][id(asyncio.current_task())] += 1
        if calls["n"] == 1:
            await asyncio.sleep(0.3)  # 在途 0.3s：信号在它完成前置真，它必须被记录
            return httpx.Response(200, json={"ok": True})
        return httpx.Response(200, json={"ok": True})

    transport = httpx.MockTransport(handler)
    sig = Signal(calls, after_calls=1)  # 第 1 枪发出后即置真（第 1 枪仍在途）
    # think=0.5s：第 1 枪完成后 worker 进入 think 等待，watcher 在 0.5s 轮询时置真，
    # worker 从 think 醒来后检查 stop_all 收口——不会在 watcher 醒来前发第 2 枪。
    out = await asyncio.wait_for(
        run_load(_case(concurrency=1, duration_seconds=DUR, think_time_seconds=0.5),
                 transport=transport, stop_signal=sig), timeout=15)
    assert calls["n"] == 1, f"置真后还发了新枪：{calls['n']}"
    assert out["total_requests"] == 1, f"在途请求没进报表（记录闸被误动）：{out}"
    assert out["success"] == 1 and out["error"] == 0
    assert out["actual_seconds"] < 5


async def test_run_load_信号源异常_不停照常跑满窗口() -> None:
    # 取消通道（Redis）抖动不该误杀正跑着的压测：信号抛异常 = 当作"没停"。
    calls: dict = {}
    transport = _ok_handler(calls)

    async def flaky() -> bool:
        raise ConnectionError("redis 抖动")

    out = await asyncio.wait_for(
        run_load(_case(concurrency=1, duration_seconds=1), transport=transport,
                 stop_signal=flaky), timeout=15)
    assert calls["n"] >= 5, f"信号异常被误当成停止：只跑了 {calls['n']} 枪"
    assert out["actual_seconds"] >= 0.9  # 跑满 1s 窗口


async def test_run_load_不给信号_跑满窗口历史行为不变() -> None:
    calls: dict = {}
    transport = _ok_handler(calls)
    out = await asyncio.wait_for(
        run_load(_case(concurrency=1, duration_seconds=1), transport=transport), timeout=15)
    assert calls["n"] >= 5
    assert out["actual_seconds"] >= 0.9
    assert len(out["samples"]) == 1


# ── execute_plan：同一套 stop_signal 口径 ─────────────────────────────────────

def _plan(**over) -> object:
    group = {"name": "组", "threads": 1, "ramp_seconds": 0,
             "duration_seconds": DUR, "loops": -1, "on_sample_error": "continue",
             "samplers": [{"name": "S1", "method": "GET", "url": "http://ose.test/S1",
                           "think_ms": int(THINK * 1000),
                           "assertions": [{"type": "status_code", "expected": 200}]}]}
    group.update(over)
    return build_run_plan([group], [])


async def test_execute_plan_外部停信号置真_提前收口且指标诚实() -> None:
    calls: dict = {}
    transport = _ok_handler(calls)
    sig = Signal(calls, after_calls=2)
    out = await asyncio.wait_for(
        execute_plan(_plan(), transport=transport, stop_signal=sig), timeout=15)
    assert out["actual_seconds"] < 5
    assert out["total_requests"] == calls["n"]
    assert len(out["samples"]) == DUR
    assert out["error"] == 0 and out["status"] == "passed"


async def test_execute_plan_不给信号_跑满窗口历史行为不变() -> None:
    calls: dict = {}
    transport = _ok_handler(calls)
    out = await asyncio.wait_for(
        execute_plan(_plan(duration_seconds=1), transport=transport), timeout=15)
    assert calls["n"] >= 5
    assert out["actual_seconds"] >= 0.9


# ── ExternalStopWatcher 本体：轮询粒度与取消清理 ──────────────────────────────────

async def test_watcher_轮询粒度与取消清理() -> None:
    from app.modules.performance.executor_map import ExternalStopWatcher

    polls = {"n": 0}

    async def sig() -> bool:
        polls["n"] += 1
        return polls["n"] >= 2  # 第二次轮询置真

    stop_all = asyncio.Event()
    w = ExternalStopWatcher(sig, stop_all)
    w.start()
    t0 = asyncio.get_running_loop().time()
    # 等到置位（最多 15s 保险丝；正常 ~1s：两次轮询各隔 EXTERNAL_STOP_POLL_S）。
    while not stop_all.is_set():
        assert asyncio.get_running_loop().time() - t0 < 15, "watcher 没在有限轮询内置位"
        await asyncio.sleep(0.05)
    assert stop_all.is_set()
    await w.stop()
    # stop() 后任务必须已收：重复 stop 不再抛（幂等）。
    await w.stop()
    assert w._task is None

