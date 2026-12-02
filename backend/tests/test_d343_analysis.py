"""D343（审计 A2）：分析域四条只读端点 + 存档 CRUD 的 DB 腿。

钉的契约（每条都能在 `analysis/services.py` 指到实现）：

1. **case-trend**：created（当天新建）与 changed（当天最后改动过、**非改动次数**）分两条；
   纯新建（created_at==updated_at）只进 created 不进 changed；回收站不进数。
2. **case-count**：交叉表按某维分组（module/priority/case_status），模块维 module_id 为
   空归「未分类」、名字查模块树；不假装是趋势。
3. **plan-trend**：按 plan_report 不可变快照自旧到新出序列，pass_rate＝passed/total
   （与 testplan._rates 逐字同），not_executed＝total−executed；标注「我方扩展」。
4. **saved-reports**：只存查询+展示配置（两份 JSON），不存数据；删存档不碰领域数据；
   幂等删除。
5. **权限**：进门位 analysis:read（READONLY 的 `*:read` 覆盖）；非成员 403；跨项目隔离。
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

from app.modules.functional.models import FunctionalCase, FunctionalModule
from app.modules.testplan.models import PlanReport

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, h, pid: str, uid: str, role: str) -> None:
    r = await client.put(_BASE + f"/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _seed_case(session, pid: str, *, cid: str, num: int, name: str, module_id: str | None,
                     priority: str, case_status: str, created_at: datetime,
                     updated_at: datetime, status: str = "normal") -> None:
    session.add(FunctionalCase(
        id=cid, project_id=pid, num=num, name=name,
        module_id=module_id, template_id="tpl-d343", priority=priority,
        case_status=case_status, status=status,
        created_at=created_at, updated_at=updated_at,
    ))


async def _seed_module(session, pid: str, mid: str, name: str) -> None:
    session.add(FunctionalModule(id=mid, project_id=pid, name=name))


async def _seed_report(session, pid: str, *, rid: str, plan_id: str, name: str,
                       total: int, passed: int, failed: int, executed: int,
                       created_at: datetime) -> None:
    session.add(PlanReport(
        id=rid, project_id=pid, plan_id=plan_id, name=name, status="completed",
        total=total, passed=passed, failed=failed, executed=executed,
        created_at=created_at,
    ))


async def _get(client, h, pid: str, path: str, **params):
    q = {"project_id": pid}
    q.update(params)
    return await client.get(_BASE + f"/analysis/{path}", params=q, headers=h)


# ═══════════ ① case-trend：created/changed 分两条，回收站不进 ═══════════
async def test_case_trend_created_vs_changed(client, session, make_user) -> None:
    boss, h = await make_user("d343a", admin=True)
    pid = await _proj(client, h, "D343趋势")
    now = datetime.now(UTC)
    t0 = now
    t2d = now - timedelta(days=2)
    # 纯新建（created==updated）：只进 created
    await _seed_case(session, pid, cid="fc-t1", num=1, name="纯新建", module_id=None,
                     priority="P1", case_status="prepare", created_at=t0, updated_at=t0)
    # 今天改动过（updated_at>created_at）：created + changed 各算一次
    await _seed_case(session, pid, cid="fc-t2", num=2, name="今天改", module_id=None,
                     priority="P2", case_status="underway",
                     created_at=t0, updated_at=t0 + timedelta(minutes=1))
    # 两天前纯新建（不在 changed）
    await _seed_case(session, pid, cid="fc-t3", num=3, name="两天前", module_id=None,
                     priority="P3", case_status="completed", created_at=t2d, updated_at=t2d)
    # 两天前建、今天改：changed 算今天，created 算两天前
    await _seed_case(session, pid, cid="fc-t4", num=4, name="两天前建今天改", module_id=None,
                     priority="P2", case_status="prepare",
                     created_at=t2d, updated_at=t0 + timedelta(seconds=30))
    # 回收站：created 今天但 status=recycled ⇒ 整条不进
    await _seed_case(session, pid, cid="fc-t5", num=5, name="回收的", module_id=None,
                     priority="P1", case_status="prepare",
                     created_at=t0, updated_at=t0 + timedelta(seconds=5), status="recycled")
    await session.commit()

    body = (await _get(client, h, pid, "case-trend", days=7)).json()
    assert body["total_created"] == 4, body  # 5 条里回收的那条不算
    assert body["total_changed"] == 2, body  # num=2、num=4（created==updated 的两条不算）
    assert len(body["points"]) == 7
    # 「变更」口径标注必须在回执里（前端要把它画在图上）
    assert "非改动次数" in body["note"]


# ═══════════ ② case-count：三维交叉表 ═══════════════════════════════
async def test_case_count_cross_tables(client, session, make_user) -> None:
    _, h = await make_user("d343b", admin=True)
    pid = await _proj(client, h, "D343交叉")
    now = datetime.now(UTC)
    await _seed_module(session, pid, "mod-login", "登录")
    await _seed_case(session, pid, cid="fc-c1", num=1, name="a", module_id="mod-login",
                     priority="P1", case_status="prepare", created_at=now, updated_at=now)
    await _seed_case(session, pid, cid="fc-c2", num=2, name="b", module_id="mod-login",
                     priority="P1", case_status="completed", created_at=now, updated_at=now)
    await _seed_case(session, pid, cid="fc-c3", num=3, name="c", module_id=None,
                     priority="P2", case_status="underway", created_at=now, updated_at=now)
    await session.commit()

    # 模块维：登录×2、未分类×1
    b = (await _get(client, h, pid, "case-count", dim="module")).json()
    assert b["total"] == 3, b
    labels = {bk["label"]: bk["count"] for bk in b["buckets"]}
    assert labels["登录"] == 2, b
    assert labels["未分类"] == 1, b

    # 优先级维：P1×2、P2×1
    b2 = (await _get(client, h, pid, "case-count", dim="priority")).json()
    pr = {bk["key"]: bk["count"] for bk in b2["buckets"]}
    assert pr["P1"] == 2 and pr["P2"] == 1, b2

    # case_status 维：三格各 1
    b3 = (await _get(client, h, pid, "case-count", dim="case_status")).json()
    cs = {bk["key"]: bk["count"] for bk in b3["buckets"]}
    assert cs == {"prepare": 1, "underway": 1, "completed": 1}, b3


# ═══════════ ③ plan-trend：自旧到新 + 通过率口径 ═══════════════════
async def test_plan_trend_sequence_and_rate(client, session, make_user) -> None:
    _, h = await make_user("d343c", admin=True)
    pid = await _proj(client, h, "D343计划趋势")
    now = datetime.now(UTC)
    # 旧的先建（早 3 天）
    await _seed_report(session, pid, rid="rp-old", plan_id="pl1", name="冒烟-v1",
                       total=10, passed=5, failed=3, executed=8,
                       created_at=now - timedelta(days=3))
    # 新的后建
    await _seed_report(session, pid, rid="rp-new", plan_id="pl2", name="冒烟-v2",
                       total=20, passed=10, failed=5, executed=15,
                       created_at=now)
    # total=0 的报告：pass_rate 必须 None（画「—」不是 0%）
    await _seed_report(session, pid, rid="rp-empty", plan_id="pl3", name="空计划",
                       total=0, passed=0, failed=0, executed=0,
                       created_at=now - timedelta(days=1))
    await session.commit()

    b = (await _get(client, h, pid, "plan-trend", limit=10)).json()
    assert b["is_extension"] is True, b  # 「我方扩展」标注必须在
    ids = [p["report_id"] for p in b["points"]]
    assert ids == ["rp-old", "rp-empty", "rp-new"], ids  # 自旧到新（按 created_at）
    by_id = {p["report_id"]: p for p in b["points"]}
    assert by_id["rp-old"]["pass_rate"] == 0.5        # 5/10
    assert by_id["rp-new"]["pass_rate"] == 0.5        # 10/20
    assert by_id["rp-empty"]["pass_rate"] is None      # 0/0
    assert by_id["rp-old"]["not_executed"] == 10 - 8   # 2
    assert by_id["rp-new"]["not_executed"] == 20 - 15  # 5
    # limit 生效：只取最近 2 份（rp-empty, rp-new）
    b2 = (await _get(client, h, pid, "plan-trend", limit=2)).json()
    assert [p["report_id"] for p in b2["points"]] == ["rp-empty", "rp-new"]


# ═══════════ ④ saved-reports CRUD：只存配置不存数据 ═════════════════
async def test_saved_reports_crud_flow(client, session, make_user) -> None:
    boss, h = await make_user("d343d", admin=True)
    pid = await _proj(client, h, "D343存档")

    # 存一份：只存 select/display 配置
    r = await client.post(_BASE + "/analysis/saved-reports", json={
        "project_id": pid, "name": "近30天用例趋势",
        "select_option": {"chart": "case-trend", "days": 30},
        "display_option": {"showChanged": True},
    }, headers=h)
    assert r.status_code == 201, r.text
    rep = r.json()
    assert rep["select_option"] == {"chart": "case-trend", "days": 30}, rep
    assert rep["created_by"] == boss.id

    # 列表：能看到刚存的
    lst = (await _get(client, h, pid, "saved-reports")).json()
    assert [i["id"] for i in lst["items"]] == [rep["id"]]
    assert lst["items"][0]["name"] == "近30天用例趋势"

    # 删：只删配置行，幂等
    rd = await client.post(f"{_BASE}/analysis/saved-reports/{rep['id']}/delete",
                           json={"project_id": pid, "report_id": rep["id"]}, headers=h)
    assert rd.status_code == 200, rd.text
    lst2 = (await _get(client, h, pid, "saved-reports")).json()
    assert lst2["items"] == []
    # 再删一个不存在的 → 404
    r404 = await client.post(f"{_BASE}/analysis/saved-reports/{rep['id']}/delete",
                             json={"project_id": pid, "report_id": rep["id"]}, headers=h)
    assert r404.status_code == 404


# ═══════════ 5 权限：READONLY 可读、非成员 403、跨项目隔离 ═════════
async def test_permissions_and_isolation(client, session, make_user) -> None:
    boss, h = await make_user("d343e", admin=True)
    p1 = await _proj(client, h, "D343甲")
    p2 = await _proj(client, h, "D343乙")
    now = datetime.now(UTC)
    await _seed_case(session, p1, cid="fc-p1", num=1, name="甲的用例", module_id=None,
                     priority="P1", case_status="prepare", created_at=now, updated_at=now)
    await _seed_case(session, p2, cid="fc-p2", num=1, name="乙的用例", module_id=None,
                     priority="P1", case_status="prepare", created_at=now, updated_at=now)
    await session.commit()

    # 甲的 case-count 只数甲的
    b1 = (await _get(client, h, p1, "case-count", dim="priority")).json()
    b2 = (await _get(client, h, p2, "case-count", dim="priority")).json()
    assert b1["total"] == 1 and b2["total"] == 1

    # READONLY（`*:read`）能读分析页
    ro, ro_h = await make_user("d343e_ro")
    await _member(client, h, p1, ro.id, "READONLY")
    rr = await _get(client, ro_h, p1, "case-count", dim="priority")
    assert rr.status_code == 200, rr.text
    assert rr.json()["total"] == 1

    # 非成员 403（没进任何项目）
    _, out_h = await make_user("d343e_out")
    r403 = await _get(client, out_h, p1, "case-count", dim="priority")
    assert r403.status_code == 403
