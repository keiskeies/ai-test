"""性能测试对齐 MeterSphere 的核心逻辑单测（0129，纯单元：不碰数据库/网络）。

覆盖：负载配置/高级配置校验、RunPlan 翻译、执行映射（模式/限额/CSV 选项/域名绑定/
自定义响应码/超时/粒度/串行/自动停止）、JMX 导出回读、用例快照与高级配置执行参数。
全部用 httpx.MockTransport 真走执行核 —— 指标来自响应与耗时，不是替身返回值。
"""
from __future__ import annotations

import asyncio
import time

import httpx
import pytest
from pydantic import ValidationError

from app.modules.performance import executor_map as em
from app.modules.performance import jmx
from app.modules.performance import services as svc
from app.modules.performance.models import PerfCase
from app.modules.performance.schemas import AdvancedConfigIn, LoadConfigIn, LoadGroupIn


def _ok_transport(seen: list | None = None, status: int = 200, text: str = "ok"):
    async def handler(request: httpx.Request) -> httpx.Response:
        if seen is not None:
            seen.append((str(request.url), request.headers.get("host")))
        return httpx.Response(status, text=text, headers={"content-type": "text/plain"})
    return httpx.MockTransport(handler)


# ── 1. schemas 校验 ──────────────────────────────────────────────────────────

def test_ITERATION模式必须填迭代次数_爬坡不能超时长() -> None:
    with pytest.raises(ValidationError):
        LoadGroupIn(mode="ITERATION")
    with pytest.raises(ValidationError):
        LoadGroupIn(mode="DURATION", duration_seconds=2, ramp_seconds=3)
    with pytest.raises(ValidationError):
        LoadGroupIn(rps_limit_enable=True)
    ok = LoadGroupIn(mode="ITERATION", iterations=3, threads=2)
    assert ok.iterations == 3


def test_高级配置_粒度白名单_响应码范围_重名拒绝() -> None:
    with pytest.raises(ValidationError):
        AdvancedConfigIn(granularity=7)  # 不在 MS 9 档里
    assert AdvancedConfigIn(granularity=60).granularity == 60
    with pytest.raises(ValidationError):
        AdvancedConfigIn(custom_http_codes=[99])
    with pytest.raises(ValidationError):
        AdvancedConfigIn(custom_http_codes=[200, 200])
    with pytest.raises(ValidationError):
        AdvancedConfigIn(domain_bind=[
            {"domain": "a.test", "ip": "1.1.1.1"}, {"domain": "a.test", "ip": "2.2.2.2"}])
    with pytest.raises(ValidationError):
        AdvancedConfigIn(monitors=[
            {"name": "m", "ip": "1.1.1.1", "port": 9100},
            {"name": "m", "ip": "1.1.1.2", "port": 9101}])
    ok = AdvancedConfigIn(params=[{"name": "k", "value": "v"}])
    assert ok.params[0].enable is True


def test_负载配置_默认值与三档策略() -> None:
    lc = LoadConfigIn()
    assert lc.serialize_threadgroups is False
    assert lc.autostop_threadgroups is False
    assert lc.reaches_duration == 1
    assert lc.resource_strategy == "auto"
    with pytest.raises(ValidationError):
        LoadConfigIn(resource_strategy="whatever")  # type: ignore[arg-type]


# ── 2. 翻译层 ────────────────────────────────────────────────────────────────

def _tg(**over):
    g = {"name": "G", "threads": 2, "ramp_seconds": 0, "duration_seconds": 2,
         "samplers": [{"name": "S", "method": "GET", "url": "http://x.test/a"}]}
    g.update(over)
    return g


def test_老快照无负载配置_翻译默认与既有一致() -> None:
    p = em.build_run_plan([_tg()], []).pools[0]
    assert (p.mode, p.iterations, p.step_seconds, p.rps_limit, p.on_sample_error) == (
        "DURATION", None, 0, None, "continue")


def test_load_config按组名覆盖_模式迭代RPS阶梯() -> None:
    lc = {"serialize_threadgroups": True, "autostop_threadgroups": True, "reaches_duration": 3,
          "groups": [{"name": "G", "threads": 7, "mode": "ITERATION", "iterations": 4,
                      "duration_seconds": 5, "ramp_seconds": 1, "step_seconds": 0.5,
                      "rps_limit_enable": True, "rps_limit": 12,
                      "on_sample_error": "stopthread"}]}
    plan = em.build_run_plan([_tg()], [], load_config=lc)
    p = plan.pools[0]
    assert (p.threads, p.mode, p.iterations, p.step_seconds, p.rps_limit,
            p.on_sample_error) == (7, "ITERATION", 4, 0.5, 12.0, "stopthread")
    assert plan.serialize_threadgroups is True
    assert plan.autostop_threadgroups is True
    assert plan.reaches_duration == 3.0
    # RPS 开关关闭时即便有数字也不限速
    plan2 = em.build_run_plan([_tg()], [], load_config={"groups": [
        {"name": "G", "rps_limit_enable": False, "rps_limit": 9}]})
    assert plan2.pools[0].rps_limit is None


def test_CSV高级选项_按数据集名或文件名对齐() -> None:
    entries = [{"name": "用户表", "file_id": "f1", "basename": "users.csv", "columns": ["u"]}]
    plan = em.build_run_plan(
        [_tg()], entries, {"f1": b"u\n1\n2\n"},
        advanced_config={"csv_configs": {
            "users.csv": {"csv_has_header": True, "recycle": False, "stop_thread": True,
                          "share_mode": "all", "csv_split": False}}})
    d = plan.datasets[0]
    assert (d.recycle, d.stop_thread, d.share_mode) == (False, True, "all")
    # 没配高级选项 → 默认沿用条目 recycle，其余安全默认
    plan2 = em.build_run_plan([_tg()], entries, {"f1": b"u\n1\n"}, advanced_config=None)
    d2 = plan2.datasets[0]
    assert (d2.recycle, d2.stop_thread, d2.share_mode) == (True, False, "thread")


def test_阶梯爬坡与线性爬坡() -> None:
    # 线性：4 线程 2 秒 → 0, 0.5, 1.0, 1.5
    assert [em.ramp_offset(i, 4, 2.0) for i in range(4)] == [0, 0.5, 1.0, 1.5]
    # 阶梯：4 线程 2 秒 step=1 → 批大小 ceil(4*1/2)=2 → 0,0,1,1
    assert [em.ramp_offset(i, 4, 2.0, 1.0) for i in range(4)] == [0, 0, 1, 1]
    assert em.ramp_offset(0, 4, 0) == 0


def test_域名绑定_规范化与改写() -> None:
    b = em.normalize_bindings([
        {"domain": "Example.COM", "ip": "10.0.0.1", "enable": True},
        {"domain": "off.test", "ip": "10.0.0.2", "enable": False},
        {"domain": "example.com", "ip": "10.0.0.9", "enable": True},
    ])
    assert b == [("example.com", "10.0.0.1")]
    url, host = em.apply_domain_bind("http://example.com:8080/a?x=1", b)
    assert (url, host) == ("http://10.0.0.1:8080/a?x=1", "example.com")
    assert em.apply_domain_bind("http://other.test/", b) == ("http://other.test/", None)
    assert em.apply_domain_bind("http://example.com/", []) == ("http://example.com/", None)


def test_自定义响应码与超时映射() -> None:
    assert em.custom_code_reason(200, []) is None
    assert em.custom_code_reason(200, [200, 201]) is None
    assert em.custom_code_reason(500, [200, 201]) is not None
    assert em.custom_code_reason(None, [200]) is None
    t = em._http_timeout(10000, 100, 200)
    assert (t.connect, t.read, t.write) == (0.1, 0.2, 0.2)
    t2 = em._http_timeout(3000, None, 0)
    assert t2.connect == 3.0 and t2.read == 3.0


# ── 3. 执行映射（MockTransport 真走执行核） ──────────────────────────────────

async def test_ITERATION模式按迭代数收口_粒度桶与维度字段() -> None:
    seen: list = []
    plan = em.build_run_plan([_tg(threads=2, duration_seconds=3)], [],
                             load_config={"groups": [
                                 {"name": "G", "threads": 2, "mode": "ITERATION",
                                  "iterations": 2, "duration_seconds": 3}]})
    res = await em.execute_plan(plan, transport=_ok_transport(seen), granularity=1)
    assert res["total_requests"] == 4  # 2 线程 × 2 轮 × 1 采样器
    first = res["samples"][0]
    assert first["p90_ms"] is not None
    assert first["response_bytes"] == 8  # 每条响应 "ok" 2 字节 × 4 条
    assert first["active_threads"] == 2


async def test_统计粒度合成桶_秒序按粒度步进() -> None:
    plan = em.build_run_plan([_tg(threads=1, duration_seconds=2)], [])
    line = [{"name": "S", "method": "GET", "url": "http://x.test/a"}]

    async def slow(request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(0.05)
        return httpx.Response(200, text="abc")

    plan.pools[0].samplers = [em.PlanSampler.model_validate(line[0])]
    res = await em.execute_plan(plan, transport=httpx.MockTransport(slow), granularity=1)
    assert [s["second"] for s in res["samples"]] == [0, 1]
    # 5 秒粒度：2 秒窗口 → 1 个桶，second=0，rps=总数/5
    plan2 = em.build_run_plan([_tg(threads=1, duration_seconds=2)], [])
    res2 = await em.execute_plan(plan2, transport=_ok_transport(), granularity=5)
    assert [s["second"] for s in res2["samples"]] == [0]
    assert res2["samples"][0]["rps"] == pytest.approx(res2["total_requests"] / 5, abs=0.02)


async def test_自定义响应码判失败_错误样本带响应摘要与状态分布() -> None:
    plan = em.build_run_plan([_tg(threads=1, duration_seconds=1, loops=1)], [])
    res = await em.execute_plan(plan, transport=_ok_transport(text="boom-body"),
                                custom_http_codes=[201])
    assert res["failed"] == 1 and res["success"] == 0
    # 既有状态口径：一条成功都没有 → error（failed 计数照实为 1）
    assert res["status"] == "error"
    sample = res["error_log"]["samples"][0]
    assert sample["response"]["status"] == 200
    assert sample["response"]["excerpt"] == "boom-body"
    assert sample["request"]["method"] == "GET"
    stats = res["request_stats"][0]
    assert stats["status_counts"] == {"200": 1}
    plan2 = em.build_run_plan([_tg(threads=1, duration_seconds=1, loops=1)], [])
    res2 = await em.execute_plan(plan2, transport=_ok_transport())
    assert res2["status"] == "passed"  # 没配自定义响应码表 → 既有行为


async def test_域名绑定执行改写主机并带Host头() -> None:
    seen: list = []
    plan = em.build_run_plan([_tg(threads=1, duration_seconds=1, loops=1)], [])
    # sampler 指向可绑定域名
    plan.pools[0].samplers[0].url = "http://bind.test/hit"
    res = await em.execute_plan(
        plan, transport=_ok_transport(seen),
        domain_bind=[{"domain": "bind.test", "ip": "127.0.0.1", "enable": True}])
    assert res["total_requests"] == 1
    assert seen[0] == ("http://127.0.0.1/hit", "bind.test")


async def test_组级RPS限额() -> None:
    plan = em.build_run_plan([_tg(threads=4, duration_seconds=2, rps_limit_enable=True,
                                  rps_limit=5)], [])
    res = await em.execute_plan(plan, transport=_ok_transport())
    # 5 req/s × 2s = 10；首批允许同时起跑，断言不超过 11（给 1 个边界余量）
    assert 1 <= res["total_requests"] <= 11


async def test_CSV共享模式all与stop_thread() -> None:
    entries = [{"name": "d", "file_id": "f", "columns": ["u"], "basename": "d.csv"}]
    data = {"f": b"u\na\nb\nc\n"}
    # all：跨 worker 共享游标，3 行读尽且 stop_thread=true → 只发 3 条（loops=10 也不多跑）
    plan = em.build_run_plan(
        [_tg(threads=2, duration_seconds=3, loops=10,
             samplers=[{"name": "S", "method": "GET", "url": "http://x.test/${u}"}])],
        entries, data,
        advanced_config={"csv_configs": {"d": {"share_mode": "all", "recycle": False,
                                                "stop_thread": True}}})
    seen: list = []
    res = await em.execute_plan(plan, transport=_ok_transport(seen))
    assert res["total_requests"] == 3
    # thread 模式 + stop_thread=false：既有语义「读尽保持末行」→ 跑满 loops
    plan2 = em.build_run_plan(
        [_tg(threads=1, duration_seconds=3, loops=4,
             samplers=[{"name": "S", "method": "GET", "url": "http://x.test/${u}"}])],
        entries, data,
        advanced_config={"csv_configs": {"d": {"share_mode": "thread", "recycle": False,
                                                "stop_thread": False}}})
    res2 = await em.execute_plan(plan2, transport=_ok_transport())
    assert res2["total_requests"] == 4


async def test_线程组串行_按组顺序跑() -> None:
    seen: list = []

    async def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        return httpx.Response(200, text="ok")

    groups = [
        {"name": "A", "threads": 1, "ramp_seconds": 0, "duration_seconds": 1, "loops": 1,
         "samplers": [{"name": "SA", "method": "GET", "url": "http://x.test/a"}]},
        {"name": "B", "threads": 1, "ramp_seconds": 0, "duration_seconds": 1, "loops": 1,
         "samplers": [{"name": "SB", "method": "GET", "url": "http://x.test/b"}]},
    ]
    plan = em.build_run_plan(groups, [], load_config={"serialize_threadgroups": True})
    res = await em.execute_plan(plan, transport=httpx.MockTransport(handler))
    assert res["total_requests"] == 2
    assert seen == ["http://x.test/a", "http://x.test/b"]


async def test_线程组自动停止_首组结束后收停其余组() -> None:
    groups = [
        {"name": "A", "threads": 1, "ramp_seconds": 0, "duration_seconds": 3, "loops": 1,
         "samplers": [{"name": "SA", "method": "GET", "url": "http://x.test/a"}]},
        {"name": "B", "threads": 2, "ramp_seconds": 0, "duration_seconds": 5, "loops": -1,
         "samplers": [{"name": "SB", "method": "GET", "url": "http://x.test/b"}]},
    ]
    plan = em.build_run_plan(groups, [], load_config={
        "autostop_threadgroups": True, "reaches_duration": 1})
    t0 = time.monotonic()
    res = await em.execute_plan(plan, transport=_ok_transport())
    elapsed = time.monotonic() - t0
    # B 计划跑 5s，但 A 1s 跑完 + 1s 延迟 → 总耗时应明显短于 5s
    assert elapsed < 4.5
    assert res["total_requests"] >= 2


# ── 4. JMX 导出回读 ──────────────────────────────────────────────────────────

def test_JMX导出可被本仓解析器回读_请求头体断言参数() -> None:
    case = {
        "name": "登录压测", "method": "POST", "url": "http://a.test/login?x=1",
        "headers": [["Content-Type", "application/json"], ["X-Token", "abc"]],
        "body": {"type": "json", "content": '{"u":"${user}"}'},
        "assertions": [{"type": "status_code", "expected": 200},
                       {"type": "body_contains", "expected": "ok"},
                       {"type": "response_time_lt", "expected": 800}],
        "think_time_seconds": 0.5, "concurrency": 3, "duration_seconds": 5,
        "ramp_up_seconds": 1, "source": "request", "thread_groups": [], "csv_files": [],
        "load_config": {"groups": [{"name": "G1", "threads": 3, "mode": "DURATION",
                                    "duration_seconds": 5, "ramp_seconds": 1}]},
        "advanced_config": {"params": [{"name": "user", "value": "u1", "enable": True}],
                            "csv_configs": {}},
    }
    pv = jmx.parse_jmx(jmx.export_jmx(case).encode("utf-8"))
    assert pv.counts["rejected"] == 0
    g = pv.thread_groups[0]
    assert (g.name, g.threads, g.ramp_seconds, g.duration_seconds) == ("G1", 3, 1.0, 5)
    s = g.samplers[0]
    assert (s.method, s.url, s.think_ms) == ("POST", "http://a.test/login?x=1", 500)
    assert s.headers == [["Content-Type", "application/json"], ["X-Token", "abc"]]
    assert s.body == {"type": "json", "content": '{"u":"${user}"}'}
    types = [a.type for a in s.assertions]
    assert types == ["status_code", "body_contains", "response_time_lt"]
    assert s.variables == ["user"]


# ── 5. services 侧纯函数（不连库） ───────────────────────────────────────────

def test_用例快照包含配置且不含运行派生字段() -> None:
    c = PerfCase(id="c1", project_id="p1", name="n", method="GET", url="http://x.test/",
                 load_config={"groups": []}, advanced_config={"params": []})
    snap = svc._case_snapshot(c)
    assert snap["load_config"] == {"groups": []}
    assert snap["advanced_config"] == {"params": []}
    for forbidden in ("run_count", "last_run_id", "followed", "status"):
        assert forbidden not in snap


def test_高级配置执行参数_过滤禁用参数_粒度缺省为1() -> None:
    c = PerfCase(id="c1", project_id="p1", name="n", method="GET", url="http://x.test/",
                 advanced_config={"params": [
                     {"name": "a", "value": "1", "enable": True},
                     {"name": "b", "value": "2", "enable": False}],
                     "granularity": None})
    adv = svc._advanced_runtime(c)
    assert adv["params"] == {"a": "1"}
    assert adv["granularity"] == 1
    assert adv["custom_http_codes"] == []
    # 没有 advanced_config 的存量用例（None）同样安全默认
    c2 = PerfCase(id="c2", project_id="p1", name="n", method="GET", url="http://x.test/")
    assert svc._advanced_runtime(c2)["params"] == {}
