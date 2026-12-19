"""E2（4.4 / G29 报告详情增强读面）：/performance-reports/{run_id}/detail 的行为腿。

钉的契约（每条都能在 `report_services.py` 指到实现）：
① 「与列表汇总一致」——detail 的汇总字段逐字段等于 /performance-runs 列表同一行的同名字段
   （同一行 perf_run、同一次 SELECT，不是第二套算式）。
② 「空数据不画 0」（计划 D10）——total_requests=0 的场次：samples_enough=False（前端据此画
   「样本不足」而不是分位 0.0），error_distribution 是**空列表**（不是两根 0% 的假柱）。
③ 错误分布数学：failed/error 两桶只在 count>0 时出现，share = count / total_requests。
④ 环境三态：bound（表名 SQL 解析到名字）/ none（没绑）/ missing（绑过但环境已删，不猜名字）。
⑤ 资源池：本仓无数据源，恒 not_collected + note（画「0 台/空闲」才是撒谎）。
⑥ 404 口径与 perf_report_get 一致（「性能报告不存在」，不蹭权限话术）；进门位缺位 403；
   非成员 403（ensure_project_access）。

服务模块不需要本文件接线：`performance.report_services` 早在 main.py 的 _SERVICE_MODULES
里（173 行，HEAD 即如此），conftest 的 create_app() 会把路由投影出来——所以这里不 import
它，只从 HTTP 腿打，免得留一条"看着像在触发注册、其实注册与它无关"的误导性 import。
"""
from __future__ import annotations

from app.core.db import new_id
from app.modules.env.models import Environment
from app.modules.performance.models import PerfCase, PerfRun, PerfRunSample

_BASE = "/api/v1"

# detail 与列表行必须逐字段同值的汇总键（两边出参里同名的那一批）。
_SUMMARY_KEYS = (
    "id", "project_id", "case_id", "case_name", "status", "total_requests", "success",
    "failed", "error", "avg_ms", "min_ms", "max_ms", "p50_ms", "p90_ms", "p95_ms",
    "p99_ms", "rps", "error_rate", "duration_seconds", "actual_seconds", "concurrency",
    "env_id", "error_message", "created_by", "created_at",
)


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _case(session, pid: str, name: str = "首页压测") -> str:
    c = PerfCase(id=new_id(), project_id=pid, name=name, url="http://perf.test/ping")
    session.add(c)
    await session.flush()
    return c.id


async def _run(session, pid: str, case_id: str, **over) -> PerfRun:
    r = PerfRun(project_id=pid, case_id=case_id, case_name="名" + case_id, **over)
    session.add(r)
    await session.flush()
    return r


async def _samples(session, pid: str, run_id: str, buckets: list[dict]) -> None:
    for b in buckets:
        session.add(PerfRunSample(run_id=run_id, project_id=pid, **b))
    await session.flush()


async def test_detail_summary_is_the_same_row_as_the_list(client, session, make_user) -> None:
    """验收口径①「与列表汇总一致」：detail 汇总 == 列表同一行同名字段，逐键比对。"""
    _, h = await make_user("e2sum", admin=True)
    pid = await _proj(client, h, "E2 同源")
    cid = await _case(session, pid)
    r = await _run(session, pid, cid,
                   status="failed", total_requests=1200, success=1180, failed=12, error=8,
                   avg_ms=42.5, min_ms=3.0, max_ms=910.0,
                   p50_ms=38.0, p90_ms=75.0, p95_ms=120.0, p99_ms=180.0,
                   rps=12.3, error_rate=20 / 1200, duration_seconds=100,
                   actual_seconds=97.56, concurrency=8,
                   error_message="20 条未过", created_by="u-who")
    await _samples(session, pid, r.id, [
        dict(second=0, requests=10, success=10, failed=0, error=0, rps=10.0, avg_ms=30.0),
        dict(second=1, requests=0, success=0, failed=0, error=0, rps=0.0, avg_ms=0.0),  # 空桶也要在轴上
        dict(second=2, requests=10, success=8, failed=2, error=0, rps=10.0, avg_ms=55.0),
    ])
    await session.commit()

    lst = (await client.get(_BASE + "/performance-runs", params={"project_id": pid},
                            headers=h)).json()
    row = next(x for x in lst["items"] if x["id"] == r.id)
    d = (await client.get(_BASE + f"/performance-reports/{r.id}/detail",
                          params={"project_id": pid}, headers=h))
    assert d.status_code == 200, d.text
    body = d.json()
    for k in _SUMMARY_KEYS:
        assert body[k] == row[k], f"字段 {k} 分叉：detail={body[k]!r} 列表行={row[k]!r}"
    # 口径自述也在（前端 note 区直接展示，不靠人背）
    assert "同一行 perf_run" in body["summary_note"], body["summary_note"]
    # 时间序列 = perf_run_sample 原行按 second 升序，含空桶
    assert [p["second"] for p in body["time_series"]] == [0, 1, 2], body["time_series"]
    assert body["time_series"][1] == {"second": 1, "requests": 0, "success": 0, "rps": 0.0,
                                      "avg_ms": 0.0, "failed": 0, "error": 0,
                                      "p90_ms": None, "response_bytes": None,
                                      "active_threads": None}
    # 错误分布：两桶都有数，share 是对总请求的占比
    dist = {x["kind"]: x for x in body["error_distribution"]}
    assert set(dist) == {"failed", "error"}, body["error_distribution"]
    assert dist["failed"]["count"] == 12 and abs(dist["failed"]["share"] - 12 / 1200) < 1e-12
    assert dist["error"]["count"] == 8 and abs(dist["error"]["share"] - 8 / 1200) < 1e-12
    assert body["samples_enough"] is True


async def test_detail_empty_run_draws_no_fake_zero(client, session, make_user) -> None:
    """验收口径②「空数据不画 0」：零请求场次的分位 0.0 是占位——samples_enough=False，
    错误分布是空列表（没有分母的「0%」是假测量）。"""
    _, h = await make_user("e2zero", admin=True)
    pid = await _proj(client, h, "E2 空场")
    cid = await _case(session, pid)
    r = await _run(session, pid, cid, status="error", error_message="一条都没成功")
    await session.commit()

    d = (await client.get(_BASE + f"/performance-reports/{r.id}/detail",
                          params={"project_id": pid}, headers=h)).json()
    assert d["samples_enough"] is False, d
    assert d["error_distribution"] == [], "空场次不许出 0% 假柱"
    assert d["time_series"] == [], "没有采样桶就没有时间序列"
    # 引擎把没测的分位存成 0.0——这里只如实透传，由前端按 samples_enough 画「样本不足」
    assert d["p95_ms"] == 0.0 and d["p99_ms"] == 0.0


async def test_detail_error_distribution_only_nonzero_buckets(client, session, make_user) -> None:
    """只有断言失败（error=0）⇒ 分布只有一桶；桶里不躺 0 计数占位。"""
    _, h = await make_user("e2dist", admin=True)
    pid = await _proj(client, h, "E2 分布")
    cid = await _case(session, pid)
    r = await _run(session, pid, cid, total_requests=100, success=90, failed=10, error=0,
                   status="failed", error_rate=0.1)
    await session.commit()
    d = (await client.get(_BASE + f"/performance-reports/{r.id}/detail",
                          params={"project_id": pid}, headers=h)).json()
    dist = d["error_distribution"]
    assert [x["kind"] for x in dist] == ["failed"], dist
    assert dist[0]["label"] == "断言失败" and dist[0]["share"] == 0.1, dist


async def test_detail_environment_three_states(client, session, make_user) -> None:
    """bound / none / missing 三态各钉一条；missing 不许猜名字。"""
    _, h = await make_user("e2env", admin=True)
    pid = await _proj(client, h, "E2 环境")
    cid = await _case(session, pid)
    env = Environment(id=new_id(), project_id=pid, name="性能预发")
    session.add(env)
    r_none = await _run(session, pid, cid)
    r_bound = await _run(session, pid, cid, env_id=env.id)
    r_missing = await _run(session, pid, cid, env_id="env-gone")
    await session.commit()

    async def _detail(run_id: str) -> dict:
        return (await client.get(_BASE + f"/performance-reports/{run_id}/detail",
                                 params={"project_id": pid}, headers=h)).json()

    e1 = (await _detail(r_none.id))["environment"]
    assert e1["state"] == "none" and e1["name"] is None and "未绑定" in e1["detail"], e1
    e2 = (await _detail(r_bound.id))["environment"]
    assert e2 == {"state": "bound", "env_id": env.id, "name": "性能预发",
                  "detail": "执行时绑定的环境"}, e2
    e3 = (await _detail(r_missing.id))["environment"]
    assert e3["state"] == "missing" and e3["name"] is None, e3
    assert "已删除" in e3["detail"], e3
    # 资源池：没有数据源就直说，恒 not_collected
    pool = (await _detail(r_bound.id))["resource_pool"]
    assert pool["state"] == "not_collected" and "未采集" in pool["note"], pool


async def test_detail_404_gate_and_membership(client, session, make_user) -> None:
    """404 说「不存在」（不蹭权限话术）；缺 performance:report:read 的 403；非成员 403。"""
    boss, hb = await make_user("e2gate", admin=True)
    pid = await _proj(client, hb, "E2 门")
    cid = await _case(session, pid)
    r = await _run(session, pid, cid)
    await session.commit()

    bad = await client.get(_BASE + "/performance-reports/no-such-run/detail",
                           params={"project_id": pid}, headers=hb)
    assert bad.status_code == 404 and bad.json()["message"] == "性能报告不存在", bad.text

    # 内容位缺位：项目成员但角色没有 report:read ⇒ 进门 require 403
    rr = await client.post(_BASE + "/custom-roles", headers=hb,
                           json={"project_id": pid, "name": "E2只读用例",
                                 "template_code": "READONLY",
                                 "perms": ["performance:case:read"]})
    assert rr.status_code in (200, 201), rr.text
    code = rr.json()["code"]
    u, hu = await make_user("e2mem")
    pr = await client.put(_BASE + f"/projects/{pid}/members/{u.id}",
                          json={"role_code": code}, headers=hb)
    assert pr.status_code == 200, pr.text
    gate = await client.get(_BASE + f"/performance-reports/{r.id}/detail",
                            params={"project_id": pid}, headers=hu)
    assert gate.status_code == 403, gate.text

    # 非成员：ensure_project_access 与不存在同 403（数据权限门，不是路由门）
    _, hout = await make_user("e2out")
    out = await client.get(_BASE + f"/performance-reports/{r.id}/detail",
                           params={"project_id": pid}, headers=hout)
    assert out.status_code == 403, out.text
