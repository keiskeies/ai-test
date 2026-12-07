"""D420：任务中心回执的 executed 真身 + 保留期界值的 422 硬门。

口径（与前端 numfmt.ts / numfmt.contract.test.ts 对表）：
· executed 是 services.task_summary 里的**权威变量本体**
  （services.py L162-165：passed + failed + error + fake_error，口径同 MS executedCount，
  **不含 cancelled**——误报计「跑过了」不进分子，取消既不进分子也不进分母）；
  pass_rate 与它共用同一分母。前端只摆不加减，所以后端必须自己站住这两条。
· 保留期界值 1..36500 写死在 schemas 的 Field(ge/le)（web 契约门只保证两处**逐字相等**，
  界值本身有没有 enforcement 归这里量）：GET query 的越界值过不了 service.py L562 的
  model_validate、PUT body 的越界值过不了 L522 的 model_validate——两处 pydantic
  ValidationError 都由 errors.py 的处理器收成 422 validation_failed 信封
  （GET 的可选标量在路由投影里没包 Query()，FastAPI 层不核 ge/le，门在 pydantic 这一层）。
"""
from __future__ import annotations

import pytest_asyncio

from app.modules.execution.models import RunRecord
from app.modules.taskcenter import schemas

_BASE = "/api/v1"


@pytest_asyncio.fixture()
async def fake_bus():
    from fakeredis import FakeAsyncRedis

    from app.core.eventbus import init_bus

    return init_bus(client=FakeAsyncRedis(decode_responses=True))


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _run(session, pid: str, uid: str, *, rid: str, status: str) -> RunRecord:
    r = RunRecord(id=rid, project_id=pid, subject_type="scenario", subject_id="s1",
                  subject_name="场景-" + rid, trigger="manual", status=status,
                  elapsed_ms=1000 if status in schemas.TERMINAL else None,
                  created_by=uid)
    session.add(r)
    return r


async def _summary(client, h, pid: str) -> dict:
    s = await client.get(_BASE + "/task-center/summary", params={"project_id": pid}, headers=h)
    assert s.status_code == 200, s.text
    return s.json()


async def test_summary_executed_is_authoritative_denom(client, session, make_user, fake_bus) -> None:
    """executed ＝ passed+failed+error+fake_error（cancelled 不入），pass_rate 同分母。"""
    boss, h = await make_user("d420a", admin=True)
    pid = await _proj(client, h, "D420分母")
    _run(session, pid, boss.id, rid="x-pass", status="passed")
    _run(session, pid, boss.id, rid="x-pass2", status="passed")
    _run(session, pid, boss.id, rid="x-pass3", status="passed")
    _run(session, pid, boss.id, rid="x-pass4", status="passed")
    _run(session, pid, boss.id, rid="x-pass5", status="passed")
    _run(session, pid, boss.id, rid="x-fail", status="failed")
    _run(session, pid, boss.id, rid="x-err", status="error")
    _run(session, pid, boss.id, rid="x-fake", status="fake_error")
    # 不进分母的对照桶：取消 1 条 + 活跃 2 条。executed 若把它们算进去，25.0 ≠ 62.5 当场红。
    _run(session, pid, boss.id, rid="x-cancel", status="cancelled")
    _run(session, pid, boss.id, rid="x-queue", status="queued")
    _run(session, pid, boss.id, rid="x-run", status="running")
    await session.commit()

    body = await _summary(client, h, pid)
    assert "executed" in body, "回执必须自带分母字段，前端不许自己拼桶"
    # 权威和逐字断言（不是把实现公式抄一遍：5+1+1+1=8 是人算出来的期望值）
    assert body["executed"] == 8
    assert body["executed"] == body["passed"] + body["failed"] + body["error"] + body["fake_error"]
    assert body["cancelled"] == 1 and body["active"] == 2  # 对照桶在场（executed≠含它们的和由 8≠11 保证）
    # pass_rate 与 executed 同分母：5/8 = 62.5（分母含 fake_error；若含 cancelled 会是 55.56）
    assert body["pass_rate"] == round(body["passed"] * 100.0 / body["executed"], 2) == 62.5


async def test_summary_executed_zero_is_legal_reading(client, session, make_user, fake_bus) -> None:
    """executed=0 是合法读数（没有已执行的终态）：字段在场、不是 null，pass_rate 无分母记 0。"""
    boss, h = await make_user("d420b", admin=True)
    pid = await _proj(client, h, "D420零分母")
    _run(session, pid, boss.id, rid="z-queue", status="queued")
    await session.commit()

    body = await _summary(client, h, pid)
    assert body["executed"] == 0 and body["pass_rate"] == 0
    assert body["avg_elapsed_ms"] is None  # 无终态耗时：缺数据是 null，不是 0


async def test_retention_preview_query_bounds_422(client, make_user, fake_bus) -> None:
    """GET query 越界（0 与 36501）→ 422 validation_failed 信封，一条预览都不许跑。"""
    boss, h = await make_user("d420c", admin=True)
    pid = await _proj(client, h, "D420界值")
    for bad in (0, 36501, -5):
        r = await client.get(_BASE + "/task-center/retention-preview",
                             params={"project_id": pid, "retention_days": bad}, headers=h)
        assert r.status_code == 422, (bad, r.text)
        assert r.json()["code"] == "validation_failed", r.text
    # 界内的两侧端点必须放行（防「门修太紧把合法值也拦了」的反向假绿）
    ok = await client.get(_BASE + "/task-center/retention-preview",
                          params={"project_id": pid, "retention_days": 36500}, headers=h)
    assert ok.status_code == 200, ok.text
    assert ok.json()["retention_days"] == 36500  # 显式窗口原样生效（resolver 用请求值）


async def test_retention_set_body_bounds_422(client, make_user, fake_bus) -> None:
    """PUT body 越界 → 同信封 422；界内写进 kv_setting。"""
    boss, h = await make_user("d420d", admin=True)
    for bad in (0, 36501):
        r = await client.put(_BASE + "/task-center/retention",
                             json={"retention_days": bad}, headers=h)
        assert r.status_code == 422, (bad, r.text)
        assert r.json()["code"] == "validation_failed", r.text
    ok = await client.put(_BASE + "/task-center/retention",
                          json={"retention_days": 1}, headers=h)
    assert ok.status_code == 200, ok.text
    assert ok.json()["retention_days"] == 1
