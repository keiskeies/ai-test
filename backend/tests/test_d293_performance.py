"""D293 性能测试契约：用例 CRUD / 真发请求写真实指标 / 报告读真表。

transport 注入 httpx.MockTransport：不是假门——执行服务仍真发请求、真并发、真统计，
只是字节不出进程；断言全部针对落库的 perf_run / perf_run_sample 与执行回执。
顶层 import 只为拿 set_transport（注入 mock transport）——`performance.services` 本身
早就在 main.py 的 _SERVICE_MODULES 里（171 行），注册由 conftest 的 create_app() 完成，
与这条 import 无关。
"""
from __future__ import annotations

import asyncio
import time

import httpx
import pytest
from sqlalchemy import select

from app.modules.performance.models import PerfRun, PerfRunSample
from app.modules.performance.services import set_transport  # 正文用它注入 mock transport

_BASE = "/api/v1"


@pytest.fixture(autouse=True)
def _mock_http():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, json={"ok": True, "path": request.url.path},
            headers={"content-type": "application/json", "x-perf": "1"},
        )

    set_transport(httpx.MockTransport(handler))
    yield
    set_transport(None)


async def _project(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _case(client, h, pid: str, name: str, **over) -> dict:
    body = {
        "project_id": pid, "name": name, "method": "GET", "url": "http://perf.test/ping",
        "concurrency": 4, "duration_seconds": 1,
    }
    body.update(over)
    r = await client.post(_BASE + "/performance-cases", json=body, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _wait_perf_terminal(session, run_id, timeout=20.0):
    """异步化后轮询到终态（与 scenario 测试 _wait_terminal 同法）。

    inline 兜底任务用独立连接（_task_session/NullPool）提交终态，测试会话的 REPEATABLE READ
    快照看不见——每轮先 rollback 再 get+refresh 才读到最新落库值。perf 没有 run_end 事件，
    终态即 passed/failed/error 三选一。"""
    t0 = time.perf_counter()
    rec = None
    while True:
        await session.rollback()
        rec = await session.get(PerfRun, run_id)
        if rec is not None:
            await session.refresh(rec)
            if rec.status in ("passed", "failed", "error"):
                return rec
        if time.perf_counter() - t0 > timeout:
            raise AssertionError("perf run 未在 " + str(timeout) + "s 内进入终态："
                                 + (rec.status if rec is not None else "缺行"))
        await asyncio.sleep(0.05)


async def test_case_crud(client, make_user, session) -> None:
    _, h = await make_user("d293crud", admin=True)
    pid = await _project(client, h, "D293 CRUD")

    c = await _case(
        client, h, pid, "压测首页", method="POST", url="http://perf.test/api",
        headers=[["Authorization", "Bearer t"]], body={"type": "json", "content": '{"a":1}'},
        assertions=[{"type": "status_code", "expected": 200}],
        concurrency=12, duration_seconds=3, ramp_up_seconds=1, think_time_seconds=0.05,
        timeout_ms=5000, env_id="env-1", tags=["冒烟", "核心", "冒烟"], description="desc",
    )
    assert c["method"] == "POST"
    assert c["concurrency"] == 12 and c["duration_seconds"] == 3
    assert c["tags"] == ["冒烟", "核心"]  # 去重保序
    assert c["created_by_name"] == "d293crud"
    cid = c["id"]

    r = await client.get(_BASE + f"/performance-cases/{cid}?project_id={pid}", headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["url"] == "http://perf.test/api"
    assert r.json()["headers"] == [["Authorization", "Bearer t"]]

    r = await client.get(_BASE + f"/performance-cases?project_id={pid}", headers=h)
    assert r.status_code == 200, r.text
    assert [x["id"] for x in r.json()["items"]] == [cid]

    r = await client.patch(_BASE + f"/performance-cases/{cid}", headers=h, json={
        "project_id": pid, "case_id": cid, "name": "压测首页-v2", "concurrency": 20,
        "tags": [], "env_id": None, "env_id_set": True, "description": "改了",
        "description_set": True, "assertions": [{"type": "body_contains", "expected": "ok"}],
    })
    assert r.status_code == 200, r.text
    up = r.json()
    assert up["name"] == "压测首页-v2" and up["concurrency"] == 20
    assert up["tags"] == [] and up["env_id"] is None and up["description"] == "改了"
    assert up["assertions"][0]["type"] == "body_contains"

    r = await client.post(_BASE + f"/performance-cases/{cid}/delete", json={
        "project_id": pid, "case_id": cid}, headers=h)
    assert r.status_code == 200, r.text
    trash = (await client.get(_BASE + f"/performance-cases?project_id={pid}&recycled=true",
                              headers=h)).json()
    assert [x["id"] for x in trash["items"]] == [cid]
    live = (await client.get(_BASE + f"/performance-cases?project_id={pid}", headers=h)).json()
    assert live["items"] == []


async def test_run_writes_real_metrics(client, make_user, session) -> None:
    _, h = await make_user("d293run", admin=True)
    pid = await _project(client, h, "D293 执行")
    c = await _case(client, h, pid, "真压测",
                    assertions=[{"type": "status_code", "expected": 200},
                                {"type": "header_exists", "path": "x-perf"}],
                    concurrency=4, duration_seconds=1)

    r = await client.post(_BASE + f"/performance-cases/{c['id']}/run",
                          json={"project_id": pid, "case_id": c["id"]}, headers=h)
    assert r.status_code == 200, r.text
    out = r.json()
    # 异步化：受理回执只有 {run_id, status="queued"}，指标要轮询到终态后读真表
    assert out["status"] == "queued"
    run_id = out["run_id"]
    run = await _wait_perf_terminal(session, run_id)
    assert run.status == "passed"
    assert run.total_requests > 0
    assert run.success == run.total_requests
    assert run.failed == 0 and run.error == 0
    assert run.rps > 0 and 0 <= run.error_rate < 1e-9
    assert run.duration_seconds == 1 and run.concurrency == 4
    assert 0 < run.avg_ms and run.min_ms <= run.avg_ms <= run.max_ms
    assert run.p50_ms <= run.p90_ms <= run.p95_ms <= run.p99_ms <= run.max_ms + 1e-6
    samples = (await session.execute(select(PerfRunSample).where(PerfRunSample.run_id == run_id)
                                     .order_by(PerfRunSample.second))).scalars().all()
    assert [s.second for s in samples] == [0]
    assert sum(s.requests for s in samples) == run.total_requests
    assert samples[0].success == run.total_requests and samples[0].rps > 0

    # 列表「最近结果」列读真 run
    await session.rollback()
    row = (await client.get(_BASE + f"/performance-cases?project_id={pid}", headers=h)).json()["items"][0]
    assert row["last_run_id"] == run_id and row["last_run_status"] == "passed"


async def test_failed_assertions_and_report(client, make_user, session) -> None:
    _, h = await make_user("d293report", admin=True)
    pid = await _project(client, h, "D293 报告")
    c = await _case(client, h, pid, "断言必败",
                    assertions=[{"type": "status_code", "expected": 500}],
                    concurrency=2, duration_seconds=1)
    out = (await client.post(_BASE + f"/performance-cases/{c['id']}/run",
                             json={"project_id": pid, "case_id": c["id"]}, headers=h)).json()
    assert out["status"] == "queued"  # 异步受理：先 queued，终态轮询后读
    run = await _wait_perf_terminal(session, out["run_id"])
    assert run.status == "error"  # 全军覆没（success==0）
    assert run.failed == run.total_requests > 0
    assert abs(run.error_rate - 1.0) < 1e-9

    # 报告详情读 perf_run + perf_run_sample，逐字段与终态 run 行对齐
    r = await client.get(_BASE + f"/performance-reports/{out['run_id']}?project_id={pid}", headers=h)
    assert r.status_code == 200, r.text
    rep = r.json()
    assert rep["case_id"] == c["id"] and rep["case_name"] == "断言必败"
    assert rep["status"] == run.status
    assert rep["total_requests"] == run.total_requests
    assert rep["failed"] == run.failed and rep["passed"] == run.success
    assert 0 < rep["avg_ms"] and rep["min_ms"] <= rep["avg_ms"] <= rep["max_ms"]
    assert rep["p50_ms"] <= rep["p95_ms"] <= rep["p99_ms"]
    assert len(rep["samples"]) == 1
    assert rep["samples"][0]["second"] == 0
    assert rep["samples"][0]["failed"] == run.total_requests
    assert rep["samples"][0]["success"] == 0


async def test_transport_errors_counted(client, make_user, session) -> None:
    _, h = await make_user("d293err", admin=True)
    pid = await _project(client, h, "D293 异常")
    c = await _case(client, h, pid, "连接失败", concurrency=2, duration_seconds=1)

    def boom(_request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("down", request=_request)

    set_transport(httpx.MockTransport(boom))
    out = (await client.post(_BASE + f"/performance-cases/{c['id']}/run",
                             json={"project_id": pid, "case_id": c["id"]}, headers=h)).json()
    assert out["status"] == "queued"  # 异步受理
    run = await _wait_perf_terminal(session, out["run_id"])
    assert run.status == "error"
    assert run.success == 0 and run.total_requests > 0
    assert run.error == run.total_requests
    assert abs(run.error_rate - 1.0) < 1e-9


@pytest.mark.parametrize("over,field", [
    ({"duration_seconds": 0}, "duration"),
    ({"duration_seconds": 61}, "duration"),
    ({"concurrency": 0}, "concurrency"),
    ({"concurrency": 201}, "concurrency"),
    ({"duration_seconds": 1, "ramp_up_seconds": 2}, "ramp"),
])
async def test_load_param_bounds(client, make_user, over, field) -> None:
    _, h = await make_user("d293v" + field, admin=True)
    pid = await _project(client, h, "D293 校验" + field)
    body = {"project_id": pid, "name": "bad", "method": "GET", "url": "http://perf.test/ping"}
    body.update(over)
    r = await client.post(_BASE + "/performance-cases", json=body, headers=h)
    assert r.status_code == 422, r.text


# ————————————— D-快捷搜索：名称/请求地址/标签三列 OR，与回收站/版本并行 AND —————————————

async def test_keyword_searches_name_url_and_tags(client, make_user) -> None:
    """一个词在名称、url、标签三列里任一命中。

    钉三件：① 不是「只搜名称」（三列各造一条正例）；② 命中只来自这三列——并发数是数字，
    拿它当关键词一个都不该中；③ % / _ 是字面量（复用 _like，不是把用户输入当通配符）。
    """
    u, h = await make_user("perfkw")
    pid = await _project(client, h, "K权限项目")
    await _case(client, h, pid, "下单压测", url="http://perf.test/order", tags=["核心", "支付"])
    await _case(client, h, pid, "登录压测", url="http://perf.test/login", tags=["冒烟"])

    async def names(q: str) -> list[str]:
        r = await client.get(_BASE + f"/performance-cases?project_id={pid}&keyword={q}", headers=h)
        assert r.status_code == 200, r.text
        return sorted(x["name"] for x in r.json()["items"])

    assert await names("下单") == ["下单压测"]          # 名称
    assert await names("order") == ["下单压测"]          # url 片段
    assert await names("冒烟") == ["登录压测"]          # 标签
    assert await names("perf.test") == ["下单压测", "登录压测"]   # 公共域名的 url 段
    assert await names("4") == []                        # 并发数不是搜索面
    assert await names("100%") == []                     # % 当字面量：没有名字含 "100%"
    assert await names("   ") == ["下单压测", "登录压测"]  # 全空白 = 不过滤
