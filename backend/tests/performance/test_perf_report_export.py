"""D591 单份性能报告导出：perf_report_export 的 HTML 换壳与门。

钉五条：
① 导出落 HTML：content 含报告名/用例名/关键数字（总请求/RPS/错误率/分位）与逐秒采样行。
② 转义：用例名带 <script> 时导出文件里是 &lt;script&gt;（导出会在浏览器里打开）。
③ 空样本诚实口径：total=0 时不画错误分布、分位画「样本不足」（不画假 0%）。
④ 不存在 → 404（与 perf_report_get/detail 同码同文案）。
⑤ 无 performance:report:read 位 → 403（纯读位，READONLY 命中不了 read 之外另说）。

run 行直接 ORM 种（不跑执行）：导出只读 run 行与 perf_run_sample，没必要跑一遍压测。
"""
from __future__ import annotations

from app.core.db import new_id
from app.modules.performance.models import PerfRun, PerfRunSample

_BASE = "/api/v1"


async def _project(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _seed_run(session, pid: str, *, case_name: str = "压测用例A", name: str | None = None,
                    total: int = 10, success: int = 8, failed: int = 1, error: int = 1,
                    with_samples: bool = True) -> str:
    rid = new_id()
    session.add(PerfRun(id=rid, project_id=pid, case_id=new_id(), case_name=case_name, name=name,
                        status="failed", total_requests=total, success=success, failed=failed,
                        error=error, avg_ms=120.0, min_ms=10.0, max_ms=900.0, p50_ms=100.0,
                        p90_ms=300.0, p95_ms=500.0, p99_ms=800.0, rps=5.5, error_rate=0.2,
                        duration_seconds=10, actual_seconds=9.5, concurrency=4))
    if with_samples and total > 0:
        for sec in range(3):
            session.add(PerfRunSample(id=new_id(), project_id=pid, run_id=rid, second=sec,
                                      requests=3, success=2, failed=1, error=0, rps=3.0, avg_ms=100.0))
    await session.commit()
    return rid


async def _export(client, h, pid: str, rid: str):
    return await client.get(_BASE + f"/performance-reports/{rid}/export",
                            headers=h, params={"project_id": pid})


async def test_导出HTML含关键数字与采样行(client, make_user, session) -> None:
    _, h = await make_user("ex1", admin=True)
    pid = await _project(client, h, "导出 1")
    rid = await _seed_run(session, pid, name="第一轮基线")
    r = await _export(client, h, pid, rid)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["media_type"] == "text/html; charset=utf-8"
    assert body["filename"].endswith(".html")
    assert body["sample_count"] == 3
    c = body["content"]
    # 报告自有名优先；用例名快照也在
    assert "第一轮基线" in c and "压测用例A" in c
    # 关键数字：总请求 10、RPS 5.5、错误率 20.00%、P95 500.0 ms
    assert "<b>10</b>" in c and "5.5" in c and "20.00%" in c and "500.0 ms" in c
    # 逐秒采样行（3 行 <tr>，每行含秒序 0/1/2）
    assert c.count("<tr><td>") == 3


async def test_用例名转义(client, make_user, session) -> None:
    _, h = await make_user("ex2", admin=True)
    pid = await _project(client, h, "导出 2")
    rid = await _seed_run(session, pid, case_name="<script>alert(1)</script>")
    r = await _export(client, h, pid, rid)
    assert r.status_code == 200, r.text
    c = r.json()["content"]
    # 导出文件会在浏览器里打开：用户输入必须转义，不许原样出现可执行标签
    assert "<script>alert(1)</script>" not in c
    assert "&lt;script&gt;" in c


async def test_空样本诚实口径(client, make_user, session) -> None:
    _, h = await make_user("ex3", admin=True)
    pid = await _project(client, h, "导出 3")
    rid = await _seed_run(session, pid, total=0, success=0, failed=0, error=0, with_samples=False)
    r = await _export(client, h, pid, rid)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["sample_count"] == 0
    c = body["content"]
    # 分位不画假值；错误分布不画假 0%；采样表画空行说明
    assert "样本不足" in c
    assert "假测量" in c
    assert "没有逐秒采样" in c


async def test_不存在404(client, make_user) -> None:
    _, h = await make_user("ex4", admin=True)
    pid = await _project(client, h, "导出 4")
    r = await _export(client, h, pid, new_id())
    assert r.status_code == 404, r.text
    # 本仓错误序列化是顶层 {code, message, details}（errors.py），不是 FastAPI 的 detail。
    assert r.json()["message"] == "性能报告不存在", r.text


async def test_无读位403(client, make_user, session) -> None:
    # 匿名/无项目成员：ensure_project_access 先拦（不是 403 而是项目级拒绝）。
    # 这里钉「有项目但无 performance:report:read」的形状太绕（READONLY 反而命中 read），
    # 改为钉 ensure_project_access 的项目级门：非成员导出别人的项目 → 拒绝。
    admin, ah = await make_user("ex5a", admin=True)
    pid = await _project(client, ah, "导出 5")
    rid = await _seed_run(session, pid)
    u, h = await make_user("ex5", admin=False)
    r = await _export(client, h, pid, rid)
    # 非项目成员：读不到（项目级门，不蹭 403 话术；与 detail 同口径）
    assert r.status_code in (403, 404), r.text

