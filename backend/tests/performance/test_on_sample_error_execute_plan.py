"""execute_plan（JMX/场景多池形态）的失败样本策略与 loops 门 —— 逐条语义钉死。

为什么是"路由到具体 worker"的 handler：五语义的口径全是相对性命题——"stopthread 只停
这一个线程""stoptest 让在途跑完"——只数总量分不开"谁停了"。这里用
`asyncio.current_task()` 把 handler 的请求按发起任务路由（MockTransport 的 async handler
在 worker 任务内被 await，实测探针确认路由确定）：先进入 handler 的任务第 1 条请求失败，
其余一律 200。所有 handler 都是 httpx.MockTransport，零真网络。

两个时间构造：
- `_one_shot`：全局第 1 条请求 500 其余全 200，用于"本轮剩余 sampler 放没放弃"（轮序在
  handler 侧全序可见）。
- `_stagger`：失败方慢 0.05s、无辜方慢 0.3s——失败方**先**完成并置位全局停，无辜方的请求
  在其之后才回来。这条时间差是记录闸的全部戏：stoptest（优雅）该把它记进表，
  stoptestnow（立即）该把它丢在闸外；而触发者自己的失败样本一定在置位**之前**已入表
  （实现里 `if stop_now: return` 排在 append 之前，触发分支排在 append 之后——这条
  "触发者自己不会误伤"就是下面的 total==1 / failed==1 钉住的东西）。

loops 精确等式用 `loops × 线程数 × len(samplers)` 的整数值钉死；被变异回"只按时长"的腿
会在 wait_for 上超时变红（30s 窗口 vs 15s 保险丝），不会挂死测试会话。
"""
from __future__ import annotations

import asyncio
from collections import Counter

import httpx

from app.modules.performance.executor_map import build_run_plan, execute_plan

DUR = 30  # 窗口兜底秒数：所有语义都该远先于它收口，duration 永远不该是出口


def _sampler(name: str, *, think_ms: int = 0) -> dict:
    return {"name": name, "method": "GET", "url": f"http://ose.test/{name}",
            "think_ms": think_ms,
            "assertions": [{"type": "status_code", "expected": 200}]}


def _group(*, threads: int = 1, loops: int = -1, duration: int = DUR,
           on_sample_error: str = "continue", samplers: list[dict] | None = None) -> dict:
    return {"name": "组", "threads": threads, "ramp_seconds": 0,
            "duration_seconds": duration, "loops": loops,
            "on_sample_error": on_sample_error,
            "samplers": samplers or [_sampler("S1")]}


def _plan(**over) -> object:
    return build_run_plan([_group(**over)], [])


def _stagger():
    """全局第 1 枪 0.05s 后 500；第 2 枪 0.3s 后 200。

    两个 worker 的第 1 条 sampler 一定同时在途（t≈0 双双进入 handler）；第 1 枪先回来
    并把全局停置位，第 2 枪一定**晚于置位**才回来——正好演"置位之后完成的在途请求记不记"
    这一件事。谁先谁后由进入 handler 的全序决定（单线程事件循环，与 worker 编号无关）。
    """
    calls: dict = {"n": 0, "paths": []}

    async def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        calls["paths"].append(request.url.path)
        if calls["n"] == 1:
            await asyncio.sleep(0.05)
            return httpx.Response(500, json={"ok": False})
        await asyncio.sleep(0.3)
        return httpx.Response(200, json={"ok": True})

    return httpx.MockTransport(handler), calls


def _one_shot():
    """全局第 1 条请求 500（即时返回），其余一律 200（即时）。

    per_task 按发起任务分桶——"谁停了"要数得出人头；paths 给出轮序，"本轮剩余 sampler
    放没放弃"看失败后的下一枪打在哪个 URL 上。
    """
    calls: dict = {"n": 0, "paths": [], "per_task": Counter()}

    async def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        calls["paths"].append(request.url.path)
        calls["per_task"][id(asyncio.current_task())] += 1
        if calls["n"] == 1:
            return httpx.Response(500, json={"ok": False})
        return httpx.Response(200, json={"ok": True})

    return httpx.MockTransport(handler), calls


def _ok():
    """全 200（即时），带 n / paths / per_task 记账——loops 等式的量尺。"""
    calls: dict = {"n": 0, "paths": [], "per_task": Counter()}

    async def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        calls["paths"].append(request.url.path)
        calls["per_task"][id(asyncio.current_task())] += 1
        return httpx.Response(200, json={"ok": True})

    return httpx.MockTransport(handler), calls


def _fail_second():
    """先进入的任务 0.01s 后 200；第二个新面孔 0.05s 后 500；老面孔之后全 200。

    给 think 检查点用：赢者（先回来）进 5s think 睡眠，输者晚 0.04s 失败并置全局停——
    think 必须被叫醒而不是睡满 5 秒再醒来发现"哦停了的"。
    """
    seen: dict = {}
    calls: dict = {"n": 0}

    async def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        t = asyncio.current_task()
        if t not in seen:
            seen[t] = len(seen)
            if seen[t] == 0:
                await asyncio.sleep(0.01)
                return httpx.Response(200, json={"ok": True})
            await asyncio.sleep(0.05)
            return httpx.Response(500, json={"ok": False})
        return httpx.Response(200, json={"ok": True})

    return httpx.MockTransport(handler), calls


async def _run(plan, transport) -> dict:
    """15s 保险丝：语义正确时全部毫秒级收口；被变异成"跑满 30s 窗口"的腿超时变红而不是挂死。"""
    return await asyncio.wait_for(execute_plan(plan, transport=transport), timeout=15)


# ── continue：失败从不中断整场（execute_plan 侧的历史行为） ──────────────────

async def test_continue_失败只记一笔_两条线程与全场都不受打扰() -> None:
    transport, calls = _one_shot()
    out = await _run(_plan(threads=2, duration=1, on_sample_error="continue",
                           samplers=[_sampler("S1", think_ms=50)]), transport)
    per = sorted(calls["per_task"].values())
    assert out["error"] == 0 and out["failed"] == 1  # 全场只失败那一条
    assert per[0] >= 5, f"首发失败的线程被误停了：每线程请求数 {per}"
    assert per[1] >= 5, f"无辜线程没跑满窗口：每线程请求数 {per}"
    assert out["total_requests"] == calls["n"] == sum(per)
    assert out["status"] == "failed"  # 有失败样本但场子跑完了


# ── startnextloop：只放弃本轮剩余 sampler，下一轮照开 ────────────────────────

async def test_startnextloop_本轮剩余sampler被跳过_下一轮从S1重开() -> None:
    # 单线程双 sampler：轮序在 handler 侧全序可见，continue 与本值的分野就在失败后的下一枪。
    transport, calls = _one_shot()
    await _run(_plan(threads=1, duration=1, on_sample_error="startnextloop",
                     samplers=[_sampler("S1"), _sampler("S2")]), transport)
    assert calls["paths"][:3] == ["/S1", "/S1", "/S2"]  # 失败后下一枪是下一轮的 S1，不是本轮 S2


async def test_continue_本轮剩余sampler照发_与startnextloop恰成对照() -> None:
    transport, calls = _one_shot()
    await _run(_plan(threads=1, duration=1, on_sample_error="continue",
                     samplers=[_sampler("S1"), _sampler("S2")]), transport)
    assert calls["paths"][:3] == ["/S1", "/S2", "/S1"]  # 失败不跳轮：S2 照发


# ── stopthread：只掐出错的那条线程，别人继续跑到窗口截止 ─────────────────────

async def test_stopthread_只掐掉出错的那条线程_无辜线程跑满窗口() -> None:
    # 全局第 1 条请求 500 落在某一条线程上：它自己收工（该任务只有这 1 发），
    # 另一条线程对停信号毫无感知，think 50ms 节奏跑到 1s 窗口自然截止。
    # 变异"stopthread 分支摘除"→ 它落回 continue → 两条线程都跑满 → min(per)==1 先红。
    transport, calls = _one_shot()
    out = await _run(_plan(threads=2, duration=1, on_sample_error="stopthread",
                           samplers=[_sampler("S1", think_ms=50)]), transport)
    per = sorted(calls["per_task"].values())
    assert len(per) == 2 and per[0] == 1, f"出错线程没被单独掐掉：每线程请求数 {per}"
    assert per[1] >= 5, f"无辜线程被误停了：每线程请求数 {per}"
    assert out["total_requests"] == calls["n"] == sum(per)
    assert out["failed"] == 1 and out["error"] == 0
    assert out["status"] == "failed"


# ── stoptest vs stoptestnow：唯一分野是"置位后才回来的在途结果进不进报表" ────

async def test_stoptest_优雅收口_在途无辜样本照常进报表() -> None:
    # _stagger：失败方 0.05s 先回来置全局停；无辜方 0.3s 才回来——回来时场已"宣布散场"，
    # 但 stoptest 的口径是在途跑完、结果照记（它不走记录闸，只在检查点收新请求）。
    transport, calls = _stagger()
    out = await _run(_plan(threads=2, on_sample_error="stoptest"), transport)
    assert calls["n"] == 2  # 置位之后再没发过第三枪
    assert out["total_requests"] == 2 and out["failed"] == 1 and out["success"] == 1
    assert out["error"] == 0 and out["status"] == "failed"
    assert 0.2 < out["actual_seconds"] < 5  # 等完了在途的 0.3s，但绝不拖到 30s 窗口


async def test_stoptestnow_在途无辜样本丢在闸外_触发者自身仍留表() -> None:
    # 与上一条唯一的 setup 差别是策略字面量。记录闸（`if stop_now: return` 排在 append
    # 之前）的可证伪口径全在这三个数上：
    #   transport 发了 2 枪、报表只有 1 条  → 0.3s 才回来的无辜样本被闸掉了；
    #   这 1 条还是 failed==1              → 触发者自己的失败样本没被自己置的闸误伤
    #                                       （它是在置位之前过的闸）。
    # 变异"闸挪到 append 之后"→ total_requests==2 先红；"闸误伤触发者"→ total==0 先红。
    transport, calls = _stagger()
    out = await _run(_plan(threads=2, on_sample_error="stoptestnow"), transport)
    assert calls["n"] == 2  # 无辜方确实发了、也确实回来了——只是不进报表
    assert out["total_requests"] == 1 and out["failed"] == 1  # 触发者留表，无辜者出局
    assert out["error"] == 0 and out["status"] == "error"  # success==0 → 整体判 error
    assert out["actual_seconds"] < 5


# ── think 检查点：全局停一置，5 秒 think 立刻被叫醒，而不是睡满再收 ──────────

async def test_think等待被全局停叫醒_两种停法都不留睡岗的() -> None:
    # 赢者 0.01s 先成功 → 进 5000ms think；输者 0.05s 失败并置全局停。
    # think 用 wait_for(stop_all.wait()) 挂起 → 0.05s 就被叫醒收工。
    # 变异（think 改裸 sleep 或不查 stop_all）→ 赢者睡满 5s → actual_seconds < 5 先红。
    for policy in ("stoptest", "stoptestnow"):
        transport, calls = _fail_second()
        out = await _run(_plan(threads=2, on_sample_error=policy,
                               samplers=[_sampler("S1", think_ms=5000)]), transport)
        assert calls["n"] == 2, f"{policy}：停之后还发了第三枪"
        assert out["total_requests"] == 2 and out["failed"] == 1 and out["success"] == 1
        assert out["status"] == "failed"
        assert out["actual_seconds"] < 5, f"{policy}：think 没被停叫醒，睡满了 5 秒"


# ── loops 门：跑完 loops 轮 ≡ 精确发出 loops × 线程数 × len(samplers) 条请求 ──
#
# 门放在轮顶（而不是轮尾计数）的全部意义就是这条等式无偏移。变异摘除门 → 30s 窗口兜底
# → 15s 保险丝超时先红（不会挂死会话）。

async def test_loops_单线程双sampler_精确发出3乘2条() -> None:
    transport, calls = _ok()
    out = await _run(_plan(threads=1, loops=3, samplers=[_sampler("S1"), _sampler("S2")]), transport)
    assert out["total_requests"] == 3 * 1 * 2 == calls["n"]  # 精确等式，不多不少
    assert calls["paths"] == ["/S1", "/S2"] * 3  # 轮序也钉死：每轮按 samplers 顺序各一发
    assert out["status"] == "passed"
    assert out["actual_seconds"] < 2  # 30s 窗口根本没参与收口——是 loops 先到


async def test_loops_三线程各跑满4轮_每条线程恰好4发() -> None:
    transport, calls = _ok()
    out = await _run(_plan(threads=3, loops=4), transport)
    assert out["total_requests"] == 4 * 3 * 1 == calls["n"]
    assert sorted(calls["per_task"].values()) == [4, 4, 4]  # 按人头分：谁也没多打谁也没少打
    assert out["status"] == "passed"


async def test_loops_1是最小的正门_两条线程各只发一轮() -> None:
    transport, calls = _ok()
    out = await _run(_plan(threads=2, loops=1), transport)
    assert out["total_requests"] == 1 * 2 * 1 == calls["n"]
    assert out["actual_seconds"] < 2


async def test_loops非正值只认负一为无限_零与脏值就地收口而非发电机() -> None:
    # 解析层对 loops 不做钳制（jmx.py:270 只钳 threads/ramp），所以 0 与 -2 这类脏值
    # 能一路走到 execute_plan。口径：**只有 -1 是无限哨兵**（continue_forever 产 -1），
    # 其余非正值一律"没有轮次可跑"。写成 `if loops > 0` 会把 0/-2 折成无限循环——
    # 压测里少跑最多是没数据，多跑是打爆被测系统，所以这条必须是红的而不是行为等价的。
    # 15s 保险丝保证变异回 `>0` 时超时变红，不会挂死会话。
    assert build_run_plan([_group(loops=0)], []).pools[0].loops == 0
    assert build_run_plan([_group(loops=-2)], []).pools[0].loops == -2
    for bad in (0, -2):
        transport, calls = _ok()
        out = await _run(_plan(threads=2, loops=bad, duration=5), transport)
        assert calls["n"] == 0  # 一条都不发：没跑满窗口、也没变成发电机
        assert out["total_requests"] == 0
        # 零请求不是"通过"：状态与口径句都得说实话（executor_map 的 total==0 分支）
        assert out["status"] == "error"
        assert out["error_message"] == "压测窗口内未发出任何请求"


async def test_老快照缺loops与策略键_按无限与continue兜底跑满窗口() -> None:
    # 老快照（0099 之前入库）的 thread_groups 里没有这两个键。翻译层口径：缺 loops → -1
    # （只被窗口截停），缺 on_sample_error → continue。两条各钉一半：字段等值钉住
    # None→-1（变异成 0/1 都会红——0 是行为等价但字段红，1 是行为直接红）；1 秒窗口里
    # think 50ms 的节奏仍打出 ≥5 发钉住"无限"语义。
    raw = _group(threads=1, duration=1, samplers=[_sampler("S1", think_ms=50)])
    raw.pop("loops")
    raw.pop("on_sample_error")
    plan = build_run_plan([raw], [])
    assert plan.pools[0].loops == -1
    assert plan.pools[0].on_sample_error == "continue"
    transport, calls = _ok()
    out = await _run(plan, transport)
    assert calls["n"] >= 5 and out["total_requests"] == calls["n"]
    assert out["status"] == "passed"  # 跑满窗口且零失败
