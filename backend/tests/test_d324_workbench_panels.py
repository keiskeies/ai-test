"""工作台面板清单（D324）服务端测试（端点是 /workbench-panels）。

钉死的口径：
  传参：project_id 必需；days 1~90（默认 7）；plan_id 可选（计划概览是单计划面板）。
  ① 空项目 → 五段全部有数、且全是诚实空值：覆盖率 null（画「—」不是 0%）、
     变更/处理人/概览空集、人员概览只有创建者一行且两轴恒 0；每段 ok=true。
  ② 人员概览是两个轴（created / owned），成员是轴；覆盖类型按「有 created_by 列」/
     「有 owner_id 列」分别点名；`created_unavailable_types` 把 api_definition 等
     无创建者列的类型列出来，不许合成一个「产出数」。
  ③ 回收站不进数（与 stats 同一把尺）：回收的功能用例/缺陷/场景不贡献任何轴。
  ④ 接口覆盖率 = 有（用例或场景步骤）数的定义数／接口总数；无接口 → None 不是 0。
     场景那半步走 scenario_case_refs：无 scenario:read 时引用数照报、scenario_ref_hidden=True。
  ⑤ 缺陷处理人：按 (handle_user_id × status) 分组；未指派组名为「未指派」；
     回收缺陷不进；open 数 = status ∉ DEFECT_END_STATUSES。
  ⑥ 计划概览：进度来自 plan_status_batch（不在本端点重算）；按执行人分组。
     该计划不存在 → ok=false(reason=not_found) 而不是一堆 0。
  ⑦ 逐段降级：自定义角色只给 api:def:read → 覆盖率/变更照常、缺陷/计划两段 ok=false；
     只给 workbench:read 的角色五段全 ok=false（进门位有了、内容位全无）。
  ⑧ 非项目成员 403；READONLY 可读进门位（workbench:read 由 *:read 罩住）。
  ⑨ days 越界 422；项目隔离：B 项目的资产不进 A 的面板。
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

from app.core.db import new_id
from app.modules.api_test.models import ApiCase, ApiDefinition
from app.modules.defect.models import DEFECT_STATUSES, Defect
from app.modules.functional.models import FunctionalCase
from app.modules.scenario.models import Scenario
from app.modules.testplan.models import PlanCaseLink, PlanRecord

_BASE = "/api/v1"
_P = {"project_id": "{project}"}


# ---------- 夹具 ----------


async def _proj(client, headers, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, h, pid: str, uid: str, role: str) -> None:
    r = await client.put(_BASE + f"/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _panels(client, headers, pid: str, **params) -> dict:
    r = await client.get(_BASE + "/workbench-panels", params={"project_id": pid, **params},
                         headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


async def _def(session, pid: str, *, id: str | None = None, name: str = "接口X",
               method: str = "GET", path: str = "/x", user: str | None = None,
               status: str = "draft", at: datetime | None = None) -> str:
    d = ApiDefinition(id=id or new_id(), project_id=pid, name=name, method=method,
                      path=path, owner_id=user, status=status)
    if at is not None:
        d.updated_at = at
    session.add(d)
    await session.flush()
    return d.id


async def _case(session, pid: str, def_id: str, *, id: str | None = None, name: str = "用例A",
                user: str | None = None, status: str = "normal") -> str:
    c = ApiCase(id=id or new_id(), project_id=pid, definition_id=def_id, name=name,
                owner_id=user, status=status)
    session.add(c)
    await session.flush()
    return c.id


async def _scenario(session, pid: str, *, id: str | None = None, name: str = "S",
                    refs: list[tuple[str, str]] | None = None,  # [(kind, ref)]
                    user: str | None = None, created_by: str | None = None,
                    status: str | None = None) -> str:
    nodes = [{"id": f"n{i}", "kind": kind, "ref": ref, "key": f"k{i}", "type": "step"}
             for i, (kind, ref) in enumerate(refs or [])]
    s = Scenario(id=id or new_id(), project_id=pid, name=name,
                 step_graph={"version": 1, "nodes": nodes},
                 owner_id=user, created_by=created_by or user)
    if status is not None:
        s.status = status
    session.add(s)
    await session.flush()
    return s.id


async def _fc(session, pid: str, *, id: str | None = None, name: str = "功能用例",
              owner: str | None = None, created_by: str | None = None,
              status: str | None = None) -> str:
    c = FunctionalCase(id=id or new_id(), project_id=pid, num=1_000_001,
                       template_id="tpl-d324", name=name, owner_id=owner,
                       created_by=created_by or owner)
    if status is not None:
        c.status = status
    session.add(c)
    await session.flush()
    return c.id


async def _defect(session, pid: str, *, handle_user_id: str | None = None,
                  created_by: str | None = None, status: str = "new",
                  recycled: bool = False, num: int = 0) -> str:
    d = Defect(id=new_id(), project_id=pid, num=num, template_id="tpl-d324",
               title="缺陷", status=status, created_by=created_by,
               handle_user_id=handle_user_id, recycled=recycled)
    session.add(d)
    await session.flush()
    return d.id


async def _plan(session, pid: str, *, name: str = "计划P") -> str:
    p = PlanRecord(id=new_id(), project_id=pid, name=name)
    session.add(p)
    await session.flush()
    return p.id


async def _link(session, pid: str, plan_id: str, subject_type: str, subject_id: str,
                *, executor_id: str | None = None) -> str:
    lk = PlanCaseLink(id=new_id(), project_id=pid, plan_id=plan_id,
                      subject_type=subject_type, subject_id=subject_id,
                      subject_name="x", executor_id=executor_id)
    session.add(lk)
    await session.flush()
    return lk.id


# ---------- ① 空项目 ----------


async def test_empty_project_honest_zeros(client, session, make_user) -> None:
    u, h = await make_user("d324e0")
    pid = await _proj(client, h, "面板空项目")
    body = await _panels(client, h, pid)

    assert body["project_id"] == pid
    assert set(body["window"]) >= {"days", "since", "until"} and body["window"]["days"] == 7

    st = body["staff_overview"]
    assert st["state"]["ok"] is True
    assert st["member_total"] == 1, "创建者即 PROJECT_ADMIN 在成员表"
    assert len(st["rows"]) == 1 and st["rows"][0]["user_id"] == u.id
    assert st["rows"][0]["created_total"] == 0 and st["rows"][0]["owned_total"] == 0
    assert "functional_case" in st["created_types"] and "defect" in st["created_types"]
    assert "api_definition" in st["created_unavailable_types"], "无 created_by 列的类型点名，不假装有"
    assert st["state"]["ok"] is True

    cov = body["api_coverage"]
    assert cov["state"]["ok"] is True
    assert cov["definition_total"] == 0
    assert cov["coverage_rate"] is None, "没有接口 → null（画「—」），不许 0%"

    hd = body["defect_handlers"]
    assert hd["state"]["ok"] is True and hd["rows"] == [] and hd["total_defects"] == 0
    assert list(hd["statuses"]) == list(DEFECT_STATUSES), "词表固定列出，空项目也在"

    pl = body["plan_overview"]
    assert not pl["state"]["ok"] and pl["state"]["reason"] == "no_plan", "没给 plan_id 不猜"

    ac = body["api_changes"]
    assert ac["state"]["ok"] is True and ac["items"] == [] and ac["total"] == 0
    assert ac["has_editor_column"] is False, "api_definition 无 updated_by——没有「谁改的」这一维"


# ---------- ⑨ days 校验 ----------


async def test_days_validation(client, session, make_user) -> None:
    u, h = await make_user("d324days")
    pid = await _proj(client, h, "面板days")
    r = await client.get(_BASE + "/workbench-panels",
                         params={"project_id": pid, "days": 0}, headers=h)
    assert r.status_code == 422
    r2 = await client.get(_BASE + "/workbench-panels",
                          params={"project_id": pid, "days": 91}, headers=h)
    assert r2.status_code == 422
    ok = await client.get(_BASE + "/workbench-panels",
                          params={"project_id": pid, "days": 30}, headers=h)
    assert ok.status_code == 200 and ok.json()["window"]["days"] == 30


# ---------- ② 人员概览：两轴 + 覆盖面点名 ----------


async def test_staff_overview_two_axes(client, session, make_user) -> None:
    owner, ho = await make_user("d324st1")
    pid = await _proj(client, ho, "面板人员")
    mem, hm = await make_user("d324st2")
    await _member(client, ho, pid, mem.id, "MEMBER")

    did = await _def(session, pid, user=owner.id)            # owned 轴：api_definition（无 created_by）
    await _case(session, pid, did, user=owner.id)            # owned 轴：api_case
    await _fc(session, pid, owner=owner.id, created_by=owner.id)  # 两轴都吃
    await _defect(session, pid, handle_user_id=mem.id, created_by=owner.id,
                  status="in_process", num=1)               # created 轴（缺陷无 owner_id）
    # mem 什么都没有（他是成员，但没有资产）——柱子必须在场且为 0
    await session.commit()

    body = await _panels(client, ho, pid)
    st = body["staff_overview"]
    by_id = {r["user_id"]: r for r in st["rows"]}
    assert set(by_id) >= {owner.id, mem.id}, "成员是轴，零产出也在场"

    ow = by_id[owner.id]
    assert ow["created"]["functional_case"] == 1
    assert ow["created"]["defect"] == 1
    assert "api_definition" not in ow["created"], "无 created_by 列 → created 里恒缺席"
    assert ow["owned"]["api_definition"] == 1 and ow["owned"]["api_case"] == 1
    assert ow["owned"]["functional_case"] == 1
    assert "defect" not in ow["owned"], "缺陷无 owner_id（承办人是 handle_user_id，另轴）"

    assert mem.id in by_id and by_id[mem.id]["created_total"] == 0 and \
        by_id[mem.id]["owned_total"] == 0, "零产出成员也在场，不许被裁掉"

    assert set(st["created_unavailable_types"]) >= {"api_definition", "api_case", "ui_case", "adb_case"}
    assert "functional_case" in st["created_types"] and "api_definition" in st["owned_types"]
    # 排序：总量降序，同量按 user_id。owner 总量 > mem 总量 → owner 在前
    assert st["rows"][0]["user_id"] == owner.id


# ---------- ③ 回收站不进数 ----------


async def test_recycled_excluded_from_staff(client, session, make_user) -> None:
    u, h = await make_user("d324rec")
    pid = await _proj(client, h, "面板回收")
    did = await _def(session, pid, user=u.id)
    await _case(session, pid, did, user=u.id)
    await _fc(session, pid, owner=u.id, created_by=u.id, status="recycled")
    await _defect(session, pid, handle_user_id=u.id, created_by=u.id, recycled=True,
                  status="closed", num=1)
    await _scenario(session, pid, user=u.id, status="recycled")
    await session.commit()

    body = await _panels(client, h, pid)
    row = body["staff_overview"]["rows"][0]
    assert row["owned"]["api_definition"] == 1
    assert "functional_case" not in row["created"] and "functional_case" not in row["owned"]
    assert "defect" not in row["created"], "已回收缺陷不进 created"
    assert "scenario" not in row["created"] and "scenario" not in row["owned"]
    cov = body["api_coverage"]
    assert cov["covered"] == 1 and cov["definition_total"] == 1  # did 有非回收用例 → 覆盖；回收的 fc/defect/scenario 与接口无关


# ---------- ④ 接口覆盖率：用例 + 场景引用的并集 ----------


async def test_coverage_union_of_cases_and_scenario_refs(client, session, make_user) -> None:
    u, h = await make_user("d324cov")
    pid = await _proj(client, h, "面板覆盖")
    # d1: 有用例（无引用）→ 覆盖
    d1 = await _def(session, pid, name="接口1", path="/1", user=u.id)
    c1 = await _case(session, pid, d1, name="接口1的用例", user=u.id)
    # d2: 有用例且被场景引用 → 覆盖（in_scenario 也计）
    d2 = await _def(session, pid, name="接口2", path="/2", user=u.id)
    c2 = await _case(session, pid, d2, name="接口2的用例", user=u.id)
    # d3: 有场景引用但其用例被回收 → 不算（回收的用例不算「有用例」，也不贡献引用数）
    d3 = await _def(session, pid, name="接口3", path="/3", user=u.id)
    c3 = await _case(session, pid, d3, name="接口3回收用例", user=u.id, status="recycled")
    # d4: 什么都没有 → 不算
    await _def(session, pid, name="接口4", path="/4", user=u.id)
    await _scenario(session, pid, name="引用场景", refs=[("api_case", c1), ("api_case", c2),
                                                         ("api_case", c3)])
    await session.commit()

    body = await _panels(client, h, pid)
    cov = body["api_coverage"]
    assert cov["definition_total"] == 4
    assert cov["with_cases"] == 2, "d1/d2 有非回收用例；d3 回收不算、d4 没有"
    assert cov["in_scenario"] == 2, "c1/c2 被正常场景引用；c3 回收不被数"
    assert cov["covered"] == 2
    assert cov["coverage_rate"] == 0.5
    assert cov["scenario_ref_hidden"] is False, "admin 有 scenario:read"
    # 项目隔离：B 项目引用不计入
    pid_b = await _proj(client, h, "面板覆盖B")
    d_b = await _def(session, pid_b, name="B接口", path="/b", user=u.id)
    c_b = await _case(session, pid_b, d_b, name="B用例", user=u.id)
    await _scenario(session, pid_b, name="B场景", refs=[("api_case", c_b)])
    await session.commit()
    b = await _panels(client, h, pid_b)
    assert b["api_coverage"]["covered"] == 1 and b["api_coverage"]["definition_total"] == 1
    assert body["api_coverage"]["covered"] == 2, "B 的引用不许冒进 A"


async def test_coverage_none_when_no_definition(client, session, make_user) -> None:
    u, h = await make_user("d324covnone")
    pid = await _proj(client, h, "面板覆盖空")
    body = await _panels(client, h, pid)
    assert body["api_coverage"]["definition_total"] == 0
    assert body["api_coverage"]["coverage_rate"] is None


# ---------- ⑦ 逐段降级（缺内容位只让它自己 ok=false） ----------


async def test_segment_degrade_on_lacking_content_perms(client, session, make_user) -> None:
    """自定义角色只给 workbench:read + api:def:read —— 覆盖率/变更照常、其余段降级。"""
    boss, hb = await make_user("d324dg", admin=True)
    pid = await _proj(client, hb, "面板降级")
    plan = await _plan(session, pid, name="降级计划")
    await session.commit()
    rr = await client.post(_BASE + "/custom-roles",
                           json={"project_id": pid, "name": "只读API", "template_code": "READONLY"},
                           headers=hb)
    assert rr.status_code in (200, 201), rr.text
    code = rr.json()["code"]
    pr = await client.patch(_BASE + "/custom-roles/" + code,
                            json={"project_id": pid, "perms": ["api:def:read", "workbench:read"]},
                            headers=hb)
    assert pr.status_code == 200, pr.text
    cu, hc = await make_user("d324dgcu")
    await _member(client, hb, pid, cu.id, code)

    body = await _panels(client, hc, pid, plan_id=plan)
    assert body["api_coverage"]["state"]["ok"] is True, "有 api:def:read，覆盖率给数"
    assert body["api_changes"]["state"]["ok"] is True
    assert body["defect_handlers"]["state"]["ok"] is False
    assert body["defect_handlers"]["state"]["reason"] == "no_perm"
    assert "defect:defect:read" in body["defect_handlers"]["state"]["detail"]
    # 给了 plan_id 也要走到内容位：缺 testplan:plan:read → no_perm（不是 not_found）
    pl = body["plan_overview"]
    assert pl["state"]["ok"] is False and pl["state"]["reason"] == "no_perm"
    # 人员概览：只开了 api:def:read → 只有 api_definition 的 owned 轴一个格；created 空
    st = body["staff_overview"]
    assert st["state"]["ok"] is True
    assert st["member_total"] >= 1
    assert st["owned_types"] == ["api_definition"], "只开了 api:def:read"
    assert st["created_types"] == [], "没开任何有 created_by 列的类型位"
    # 未开位的类型也进不了 created_unavailable_types（它列的是「本来就没有列」，不是权限裁剪）
    assert "functional_case" not in st["created_types"]


# ---------- ⑧ 非成员 403 / READONLY 可读 ----------


async def test_non_member_forbidden_readonly_reads(client, session, make_user) -> None:
    boss, hb = await make_user("d324pm", admin=True)
    pid = await _proj(client, hb, "面板权限")
    outsider, ho = await make_user("d324outsider")
    r = await client.get(_BASE + "/workbench-panels", params={"project_id": pid}, headers=ho)
    assert r.status_code == 403, "非成员连进门都不给"
    ro, hr = await make_user("d324ro")
    await _member(client, hb, pid, ro.id, "READONLY")
    r2 = await _panels(client, hr, pid)
    assert r2["project_id"] == pid, "READONLY 的 *:read 罩得住 workbench:read"


# ---------- ⑤ 缺陷处理人 ----------


async def test_defect_handlers_grouped_by_status(client, session, make_user) -> None:
    u, h = await make_user("d324h1")
    other, _ = await make_user("d324h2")
    pid = await _proj(client, h, "面板处理人")
    await _defect(session, pid, handle_user_id=u.id, created_by=u.id, status="new", num=1)
    await _defect(session, pid, handle_user_id=u.id, created_by=u.id, status="in_process", num=2)
    await _defect(session, pid, handle_user_id=u.id, created_by=u.id, status="closed", num=3)
    # 未指派
    await _defect(session, pid, handle_user_id=None, created_by=u.id, status="new", num=4)
    # 回收的不进
    await _defect(session, pid, handle_user_id=other.id, created_by=u.id, status="new",
                  recycled=True, num=5)
    await session.commit()

    body = await _panels(client, h, pid)
    hd = body["defect_handlers"]
    assert hd["state"]["ok"] is True
    by_id = {r["user_id"]: r for r in hd["rows"]}
    assert set(by_id) >= {u.id, ""}, "有未指派组"
    mine = by_id[u.id]
    assert mine["total"] == 3 and mine["open"] == 2, "closed 是终态 → open 计 2"
    assert mine["by_status"] == {"new": 1, "in_process": 1, "closed": 1}
    unassigned = by_id[""]
    assert unassigned["user_name"] == "未指派" and unassigned["total"] == 1
    assert hd["total_defects"] == 4, "回收那条不进"


async def test_defect_handlers_status_vocab_and_truncate(client, session, make_user) -> None:
    u, h = await make_user("d324h3")
    pid = await _proj(client, h, "面板处理人截断")
    # 16 个不同处理人 → 截断到 HANDLER_LIMIT=12
    for i in range(16):
        others, _ = await make_user(f"d324h3u{i}")
        await _defect(session, pid, handle_user_id=others.id, created_by=u.id,
                      status="custom_new" if i == 0 else "new", num=i + 1)
    await session.commit()
    body = await _panels(client, h, pid)
    hd = body["defect_handlers"]
    assert hd["truncated"] is True and len(hd["rows"]) == 12
    assert hd["total_defects"] == 16
    assert "custom_new" in hd["statuses"], "词表外实见值另起，不许丢"


# ---------- ⑥ 计划概览 ----------


async def test_plan_overview_uses_plan_status_and_executor_breakdown(client, session,
                                                                    make_user) -> None:
    u, h = await make_user("d324pl1")
    other, _ = await make_user("d324pl2")
    pid = await _proj(client, h, "面板计划")
    pid2 = await _proj(client, h, "面板计划B")
    plan = await _plan(session, pid, name="我的计划")
    # 功能用例 + 场景两类各一条，分别指派给 u / 未指派
    fc = await _fc(session, pid, owner=u.id, created_by=u.id)
    sc = await _scenario(session, pid, user=u.id)
    await _link(session, pid, plan, "functional_case", fc, executor_id=u.id)
    await _link(session, pid, plan, "scenario", sc, executor_id=None)  # 未指派
    # 另一计划在 B 项目（有自己的场景）→ 它的执行人不许混进 A
    sc_b = await _scenario(session, pid2, user=other.id)
    aplan = await _plan(session, pid2, name="B计划")
    await _link(session, pid2, aplan, "scenario", sc_b, executor_id=other.id)
    await session.commit()

    body = await _panels(client, h, pid, plan_id=plan)
    pl = body["plan_overview"]
    assert pl["state"]["ok"] is True
    assert pl["plan_id"] == plan and pl["plan_name"] == "我的计划"
    assert pl["total"] == 2
    # 未执行 → not_started；pass_rate=0.0（plan_status_batch 的 _rates：空执行 → 0，不是 null）
    assert pl["pass_rate"] == 0.0 and pl["execute_rate"] == 0.0
    assert pl["counts"]["functional_case"] == 1 and pl["counts"]["scenario"] == 1
    ex = {r["user_id"]: r for r in pl["by_executor"]}
    assert ex[u.id]["total"] == 1 and ex[u.id]["user_name"] == u.name
    assert ex[""]["user_name"] == "未指派" and ex[""]["total"] == 1
    assert pl["by_executor"][0]["user_id"] == u.id, "有指派的排在被指派的人之前？见排序"

    # 另一个项目的人不该出现在 A 的 by_executor 里
    assert other.id not in ex, "B 项目的执行人不许冒进 A"


async def test_plan_overview_not_found_is_honest(client, session, make_user) -> None:
    u, h = await make_user("d324pl2")
    pid = await _proj(client, h, "面板计划没了")
    body = await _panels(client, h, pid, plan_id="no-such-plan")
    pl = body["plan_overview"]
    assert not pl["state"]["ok"] and pl["state"]["reason"] == "not_found"
    assert pl["total"] == 0 and pl["pass_rate"] is None, "不存在 → 不画成 0 进度"


# ---------- 接口变更 ----------


async def test_api_changes_window_and_total_limiting(client, session, make_user) -> None:
    u, h = await make_user("d324ac1")
    pid = await _proj(client, h, "面板变更")
    base = datetime.now(UTC).replace(tzinfo=None)
    # 最近一条 updated_at 用区别于 created_at 的字段
    recent = await _def(session, pid, name="新的", path="/now", user=u.id,
                        at=base + timedelta(minutes=1))
    await _def(session, pid, name="旧的", path="/old", user=u.id,
                     at=base - timedelta(days=30))  # 窗口外 → 不出 total
    await _def(session, pid, name="回收的", path="/r", user=u.id,
                         at=base + timedelta(minutes=2), status="recycled")
    # B 项目的变化不许混进来
    pid_b = await _proj(client, h, "面板变更B")
    b_recent = await _def(session, pid_b, name="B新", path="/b", user=u.id,
                          at=base + timedelta(minutes=1))
    await session.commit()

    body = await _panels(client, h, pid)
    ac = body["api_changes"]
    assert ac["state"]["ok"] is True
    assert ac["total"] == 1, "只有 recent 在窗口内；old 出窗、回收的不算"
    assert [i["id"] for i in ac["items"]] == [recent]
    assert ac["items"][0]["updated_at"] and ac["items"][0]["case_count"] == 0
    assert ac["limit"] == 10
    # B
    b = await _panels(client, h, pid_b)
    assert b["api_changes"]["total"] == 1 and b["api_changes"]["items"][0]["id"] == b_recent
