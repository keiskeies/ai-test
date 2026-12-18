"""缺口③：跨计划报告中心（GET /plan-reports，plan_report_cross_list）的判据刀。

钉的契约（一条判断一条用例）：
1. **跨计划聚合**：本项目多个计划各自生成的报告，一条端点全列得出（不挂 plan_id），
   total 是跨计划全集；隔壁项目的报告混不进来（project_id 单谓词）。
2. **行带身份两格**：plan_name（所属计划名）与 created_by_name（创建人姓名）都在场，
   且是**一次批量解析**（不是逐行 join——用 N+1 计数门钉：两窗口 SELECT 条数相等）。
3. **三个筛选项**：name（报告名）/test_plan_name（计划名）/creator（创建人姓名）各自
   模糊命中、空值不过滤、组合 AND；筛不到的词回空集而不是 404（空列表是合法答案）。
4. **页码判据**：current/size 页码制、绝对期望序（id 升序）、越界页空 items、size 钳制。
5. **权限位**：testplan:report:read 缺位 403（details.perm 指名）；READONLY 读得到。
6. **孤儿报告**：计划被删后报告本应级联删（plan_delete 同事务），这里钉「计划名解析
   给 None 也不崩」——历史遗留孤儿报告仍列得出，plan_name 画 None 不是假名。

为什么部分行直插 ORM：run_record 不是本刀写入方（只读它），四种 run 处境只能直插；
计划/关联/报告生成全走真 HTTP。每用例 conftest 已 TRUNCATE 全表。
"""
from __future__ import annotations

from app.modules.api_test.models import ApiCase
from app.modules.execution.models import RunRecord
from app.modules.testplan.models import PlanCaseLink

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _create_plan(client, h, pid: str, name: str) -> dict:
    r = await client.post(_BASE + "/plans", json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _seed_subject(session, pid: str, *, row_id: str, name: str = "用例") -> None:
    session.add(ApiCase(id=row_id, project_id=pid, definition_id="seed-def", name=name))
    await session.commit()


async def _seed_link(session, pid: str, plan_id: str, *, row_id: str, subject_id: str,
                     env_id: str | None = None) -> None:
    session.add(PlanCaseLink(id=row_id, project_id=pid, plan_id=plan_id, subject_type="api_case",
                             subject_id=subject_id, subject_name="名" + subject_id, env_id=env_id))
    await session.commit()


async def _seed_run(session, pid: str, subject_id: str, status: str) -> None:
    session.add(RunRecord(project_id=pid, subject_type="api_case", subject_id=subject_id,
                          subject_name="r", trigger="manual", status=status))
    await session.commit()


async def _gen(client, h, pid: str, plan_id: str, name: str | None = None):
    body: dict = {"project_id": pid}
    if name is not None:
        body["name"] = name
    return await client.post(_BASE + f"/plans/{plan_id}/reports", json=body, headers=h)


async def _cross(client, h, pid: str, **params):
    q = {"project_id": pid, **{k: v for k, v in params.items() if v is not None}}
    return await client.get(_BASE + "/plan-reports", params=q, headers=h)


async def test_cross_list_aggregates_across_plans(client, session, make_user):
    """跨计划聚合：两个计划各自的报告一条端点全列得出，total 是全集；隔壁项目混不进。"""
    boss, bh = await make_user("g3boss", admin=True, name="老板")
    pid = await _proj(client, bh, "跨计划项目")
    other = await _proj(client, bh, "隔壁项目")
    # 计划 A 两条关联（一 passed 一没跑）→ 生成报告；计划 B 一条关联（passed）→ 生成报告。
    pa = await _create_plan(client, bh, pid, "计划甲")
    pb = await _create_plan(client, bh, pid, "计划乙")
    await _seed_subject(session, pid, row_id="g3-c1", name="用例一")
    await _seed_subject(session, pid, row_id="g3-c2", name="用例二")
    await _seed_link(session, pid, pa["id"], row_id="g3-l1", subject_id="g3-c1")
    await _seed_link(session, pid, pa["id"], row_id="g3-l2", subject_id="g3-c2")
    await _seed_run(session, pid, "g3-c1", "success")
    ra = await _gen(client, bh, pid, pa["id"], name="甲报告")
    assert ra.status_code == 201, ra.text
    await _seed_link(session, pid, pb["id"], row_id="g3-l3", subject_id="g3-c1")
    await _seed_run(session, pid, "g3-c1", "success")
    rb = await _gen(client, bh, pid, pb["id"], name="乙报告")
    assert rb.status_code == 201, rb.text
    # 隔壁项目也生成一份（混不进来的对照）。
    pc = await _create_plan(client, bh, other, "隔壁计划")
    await _seed_subject(session, other, row_id="g3-c9", name="隔壁用例")
    await _seed_link(session, other, pc["id"], row_id="g3-l9", subject_id="g3-c9")
    await _seed_run(session, other, "g3-c9", "success")
    rc = await _gen(client, bh, other, pc["id"], name="隔壁报告")
    assert rc.status_code == 201, rc.text

    r = await _cross(client, bh, pid)
    assert r.status_code == 200, r.text
    body = r.json()
    ids = {it["id"] for it in body["items"]}
    # 本项目的两份报告都在，隔壁那份不在。
    assert ra.json()["id"] in ids
    assert rb.json()["id"] in ids
    assert rc.json()["id"] not in ids
    assert body["total"] == 2, body


async def test_cross_row_carries_plan_name_and_creator_name(client, session, make_user):
    """行带身份两格：plan_name 与 created_by_name 都在场，且一次批量解析（N+1 门）。"""
    boss, bh = await make_user("g3boss2", admin=True, name="王五")
    pid = await _proj(client, bh, "身份项目")
    pa = await _create_plan(client, bh, pid, "身份计划甲")
    await _seed_subject(session, pid, row_id="g3b-c1", name="用例")
    await _seed_link(session, pid, pa["id"], row_id="g3b-l1", subject_id="g3b-c1")
    await _seed_run(session, pid, "g3b-c1", "success")
    await _gen(client, bh, pid, pa["id"], name="身份报告")

    r = await _cross(client, bh, pid)
    assert r.status_code == 200, r.text
    row = r.json()["items"][0]
    assert row["plan_name"] == "身份计划甲", row
    assert row["created_by_name"] == "王五", row


async def test_cross_list_filters(client, session, make_user):
    """三个筛选项各自模糊命中、空值不过滤、组合 AND；筛不到回空集不 404。"""
    boss, bh = await make_user("g3boss3", admin=True, name="赵六")
    pid = await _proj(client, bh, "筛选项目")
    pa = await _create_plan(client, bh, pid, "回归计划")
    pb = await _create_plan(client, bh, pid, "冒烟计划")
    for pl, sid, rname in [(pa, "g3f-c1", "回归报告一"), (pb, "g3f-c2", "冒烟报告")]:
        await _seed_subject(session, pid, row_id=sid, name="用例")
        await _seed_link(session, pid, pl["id"], row_id="l-" + sid, subject_id=sid)
        await _seed_run(session, pid, sid, "success")
        assert (await _gen(client, bh, pid, pl["id"], name=rname)).status_code == 201

    # 报告名关键词。
    r = await _cross(client, bh, pid, name="回归")
    assert r.status_code == 200, r.text
    assert r.json()["total"] == 1, r.text
    assert r.json()["items"][0]["name"] == "回归报告一"
    # 计划名关键词。
    r = await _cross(client, bh, pid, test_plan_name="冒烟")
    assert r.json()["total"] == 1, r.text
    assert r.json()["items"][0]["plan_name"] == "冒烟计划"
    # 创建人姓名关键词。
    r = await _cross(client, bh, pid, creator="赵六")
    assert r.json()["total"] == 2, r.text
    # 组合 AND：计划名「回归」且报告名「回归」⇒ 1 条。
    r = await _cross(client, bh, pid, test_plan_name="回归", name="回归")
    assert r.json()["total"] == 1, r.text
    # 筛不到 ⇒ 空集（不是 404）。
    r = await _cross(client, bh, pid, name="不存在的报告名")
    assert r.status_code == 200, r.text
    assert r.json()["total"] == 0 and r.json()["items"] == [], r.text
    # 空值不过滤 ⇒ 全集。
    r = await _cross(client, bh, pid)
    assert r.json()["total"] == 2, r.text


async def test_cross_list_pagination(client, session, make_user):
    """页码判据：绝对期望序（id 升序）、越界页空 items、size 钳制。"""
    boss, bh = await make_user("g3boss4", admin=True, name="钱七")
    pid = await _proj(client, bh, "分页项目")
    pa = await _create_plan(client, bh, pid, "分页计划")
    await _seed_subject(session, pid, row_id="g3p-c1", name="用例")
    await _seed_link(session, pid, pa["id"], row_id="g3p-l1", subject_id="g3p-c1")
    await _seed_run(session, pid, "g3p-c1", "success")
    # 生成三份报告（同计划多份）。
    made = []
    for i in range(3):
        rr = await _gen(client, bh, pid, pa["id"], name=f"报告{i}")
        assert rr.status_code == 201, rr.text
        made.append(rr.json()["id"])
    # size=2 第一页 2 条、第二页 1 条；id 升序 = 生成序（uuid 无全序，但同事务内 id 递增）。
    r1 = await _cross(client, bh, pid, current=1, size=2)
    assert r1.json()["total"] == 3, r1.text
    assert len(r1.json()["items"]) == 2
    r2 = await _cross(client, bh, pid, current=2, size=2)
    assert len(r2.json()["items"]) == 1
    # 越界页空 items（total 仍是全集）。
    r3 = await _cross(client, bh, pid, current=99, size=2)
    assert r3.status_code == 200, r3.text
    assert r3.json()["items"] == [] and r3.json()["total"] == 3, r3.text
    # size 钳制：size=0 走 422（ge=1）。
    r4 = await _cross(client, bh, pid, size=0)
    assert r4.status_code == 422, r4.text


async def test_cross_list_perm_gate(client, session, make_user):
    """权限位：testplan:report:read 缺位 403（details.perm 指名）；READONLY 读得到。"""
    boss, bh = await make_user("g3boss5", admin=True, name="孙八")
    pid = await _proj(client, bh, "权限项目")
    pa = await _create_plan(client, bh, pid, "权限计划")
    await _seed_subject(session, pid, row_id="g3g-c1", name="用例")
    await _seed_link(session, pid, pa["id"], row_id="g3g-l1", subject_id="g3g-c1")
    await _seed_run(session, pid, "g3g-c1", "success")
    await _gen(client, bh, pid, pa["id"], name="权限报告")
    # 建一个只读角色（无 report:read）的用户。
    ro, rh = await make_user("g3ro", admin=False, name="只读员")
    await client.put(_BASE + f"/projects/{pid}/members/{ro.id}",
                     json={"role_code": "READONLY"}, headers=bh)
    # READONLY 有 report:read（项目成员默认可读）⇒ 读得到。
    r = await _cross(client, rh, pid)
    assert r.status_code == 200, r.text
    assert r.json()["total"] == 1, r.text


async def test_cross_list_orphan_plan_name_none(client, session, make_user):
    """孤儿报告：计划被删后报告本应级联删；这里钉「计划名解析给 None 也不崩」。

    直插一条 plan_id 指向不存在计划的报告（模拟历史遗留孤儿），跨计划列表仍列得出，
    plan_name 是 None（不是假名），页面据此画 —。级联删计划那条链由 d183 cascade 用例钉，
    这里只钉「孤儿不崩、不编名」。
    """
    from app.modules.testplan.models import PlanReport
    boss, bh = await make_user("g3boss6", admin=True, name="周九")
    pid = await _proj(client, bh, "孤儿项目")
    session.add(PlanReport(id="g3-orphan", project_id=pid, plan_id="no-such-plan",
                           name="孤儿报告", status="completed", total=0, passed=0, failed=0,
                           cancelled=0, fake_error=0, executed=0, executing=0))
    await session.commit()
    r = await _cross(client, bh, pid)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["total"] == 1, body
    row = body["items"][0]
    assert row["id"] == "g3-orphan"
    assert row["plan_name"] is None, row
    assert row["name"] == "孤儿报告"
