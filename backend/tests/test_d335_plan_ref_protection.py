"""D335 判据刀：计划轴对象反查 + 六域删除保护 + UI purge 双轴硬拦（台账 §210.42）。

钉的契约（一条判断一条用例，命名即判据）：

1. **桥的两个分支**（`plan_blocked`，纯函数零 DB）：有明细时 409 文案**点名**计划名＋动作
   （回收/彻底删除）；明细被隐瞒时同码 409 但 details.reason=missing_plan_read、文案提示
   缺 testplan:plan:read——「数得清但说不出是哪个」要说出口，不许退化成「没挂着」。
2. **折叠口径**（`_plan_ref_groups`，纯函数）：count **永远**照报（拦不拦由数据定，不由查看
   权限定，否则没计划权限的人反而能绕开保护直接删）；may_see=False 时 plans 置空、
   details_hidden=True；may_see=True 时 plans 带出、details_hidden=False。
3. **读侧经桥出数**（`plan_refs`，DB）：非归档计划挂着对象 → 对象进桶、count 对、非归档名带出、
   hidden=False；**归档计划不进桶**（归档=终态不执行，不构成悬空引用）；词表外 subject_type 422
   （空桶会被删除保护读成「没挂着，放行」，比 422 危险得多）。
4. **六域删除口各拦一格**（HTTP 派发点，参数化）：非归档计划挂着用例 → delete 409 点名计划；
   解绑（plan_link_delete）后同一 delete 放行 200。六域同走 `plan_refs` 桥，任一域的 guard 被摘、
   或桥本身被摘，对应参数整组红。
5. **UI purge 双轴硬拦**（sub-gap ②）：回收态的 UI 用例被未归档计划挂着 → purge 409 referenced_by_plan；
   被未回收场景引用 → purge 409 referenced_by_scenario（回收≠解绑，物理删掉=场景那步永久悬空）。
   两轴码不同，判别各自独立。

为什么部分行直插 ORM：被挂对象与计划/关联不是本刀的写入方（本刀写的是 `plan_case_refs`
读侧服务与六域的 guard），页码绝对序不需要，直接插最小合法行即可；本刀真正的写入方
（六域 delete + 计划 link CRUD）全部走真 HTTP，派发点在 HTTP 上验证。每用例 conftest 已
TRUNCATE 全表。
"""
from __future__ import annotations

import pytest

from app.core.errors import ApiError
from app.core.service import ServiceCtx
from app.modules.adb_test.models import AdbCase
from app.modules.api_test.models import ApiCase, ApiDefinition
from app.modules.functional.models import FunctionalCase
from app.modules.performance.models import PerfCase
from app.modules.scenario.models import Scenario
from app.modules.testplan.models import PlanCaseLink, PlanRecord
from app.modules.testplan.services import _plan_ref_groups
from app.modules.ui_test.models import UiCase
from app.shared.plan_refs import plan_blocked, plan_refs

_BASE = "/api/v1"


# ── 最小合法对象种子（各域 delete 抓取的前置；它们不是本刀写入方） ─────────────
async def _seed_object(session, subject_type: str, pid: str, *, oid: str, name: str,
                       status: str = "normal") -> None:
    if subject_type == "api_case":
        session.add(ApiDefinition(id="def-" + oid, project_id=pid, name=name + "-def",
                                  method="GET", path="/p"))
        session.add(ApiCase(id=oid, project_id=pid, definition_id="def-" + oid, name=name,
                            status=status))
    elif subject_type == "scenario":
        session.add(Scenario(id=oid, project_id=pid, name=name,
                             step_graph={"version": 1, "nodes": []}, status=status))
    elif subject_type == "ui_case":
        session.add(UiCase(id=oid, project_id=pid, name=name, steps=[], status=status))
    elif subject_type == "adb_case":
        session.add(AdbCase(id=oid, project_id=pid, name=name, steps=[], status=status))
    elif subject_type == "functional_case":
        session.add(FunctionalCase(id=oid, project_id=pid, num=1, name=name,
                                    template_id="tpl-seed", status=status))
    elif subject_type == "perf_case":
        session.add(PerfCase(id=oid, project_id=pid, name=name, url="http://perf.test/ping",
                             status=status))
    else:
        raise ValueError(subject_type)
    await session.commit()


async def _seed_plan_link(session, pid: str, *, plan_id: str, plan_name: str, subject_type: str,
                          oid: str, oname: str, archived: bool = False, link_id: str = "lnk-1") -> PlanCaseLink:
    plan = PlanRecord(id=plan_id, project_id=pid, name=plan_name, archived=archived)
    link = PlanCaseLink(id=link_id, plan_id=plan_id, project_id=pid, subject_type=subject_type,
                        subject_id=oid, subject_name=oname, seq=0)
    session.add_all([plan, link])
    await session.commit()
    return link


def _admin_ctx(session, boss, uname: str) -> ServiceCtx:
    # 系统管理员：ensure_project_access / assert_row_visible 全短路，match_perm 命中 *。
    # is_system_admin 照行读（D372 门：不替库里真人编管理员位；make_user(admin=True) 已在
    # conftest:159 把该位设到真行上）；perms 仍取 *——本刀只验计划轴 409 桥，不验权限链。
    return ServiceCtx(entry="http", user_id=boss.id, db=session, user_name=uname,
                      is_system_admin=boss.is_system_admin, perms={"*"})


# ═══════════ 1. 桥的两个分支（纯函数） ═══════════
def test_plan_blocked_visible_names_plans() -> None:
    ref = {"count": 2, "plans": [{"plan_id": "p1", "plan_name": "甲计划"},
                                  {"plan_id": "p2", "plan_name": "乙计划"}], "hidden": False}
    err = plan_blocked(ref, action="回收", subject_id="o1")
    assert err.code == "referenced_by_plan" and err.http_status == 409
    assert "「甲计划」" in err.message and "「乙计划」" in err.message
    assert "回收" in err.message  # 动作词进文案（删/彻底删除要能读出来）
    assert err.details["count"] == 2 and err.details["plans"] == ref["plans"]
    assert "reason" not in err.details


def test_plan_blocked_hidden_reports_count_not_names() -> None:
    ref = {"count": 1, "plans": [], "hidden": True}
    err = plan_blocked(ref, action="彻底删除", subject_id="o1")
    assert err.code == "referenced_by_plan" and err.http_status == 409
    assert err.details["reason"] == "missing_plan_read"
    assert "testplan:plan:read" in err.message
    assert err.details["count"] == 1 and err.details["plans"] == []


# ═══════════ 2. 折叠口径（纯函数） ═══════════
def test_plan_ref_groups_folds_by_perm() -> None:
    found = {"o1": {"p1": "甲计划", "p2": "乙计划"}}
    seen = _plan_ref_groups(found, may_see=True)
    assert seen.details_hidden is False
    assert [g.subject_id for g in seen.groups] == ["o1"]
    assert seen.groups[0].count == 2
    assert {p.plan_name for p in seen.groups[0].plans} == {"甲计划", "乙计划"}
    hidden = _plan_ref_groups(found, may_see=False)
    assert hidden.details_hidden is True
    assert hidden.groups[0].count == 2 and hidden.groups[0].plans == []


# ═══════════ 3. 读侧经桥出数（DB） ═══════════
async def test_plan_refs_reader_counts_nonarchived_excludes_archived(client, session, make_user) -> None:
    boss, _ = await make_user("d335r1", admin=True)
    ctx = _admin_ctx(session, boss, "d335r1")
    await _seed_object(session, "api_case", "p1", oid="o-live", name="活着的")
    await _seed_plan_link(session, "p1", plan_id="pl-live", plan_name="活计划",
                          subject_type="api_case", oid="o-live", oname="活着的", link_id="lnk-live")
    await _seed_object(session, "api_case", "p1", oid="o-arch", name="归档的")
    await _seed_plan_link(session, "p1", plan_id="pl-arch", plan_name="归档计划",
                          subject_type="api_case", oid="o-arch", oname="归档的",
                          archived=True, link_id="lnk-arch")

    got = await plan_refs(ctx, "p1", "api_case", ["o-live", "o-arch"])
    assert got["o-live"]["count"] == 1 and got["o-live"]["hidden"] is False
    assert got["o-live"]["plans"] == [{"plan_id": "pl-live", "plan_name": "活计划"}]
    assert "o-arch" not in got, "归档计划不执行，不得进删除保护桶"

    with pytest.raises(ApiError) as ex:
        await plan_refs(ctx, "p1", "nonsense", ["o-live"])
    assert ex.value.http_status == 422 and ex.value.code == "validation_failed"


# ═══════════ 4. 六域删除口各拦一格（HTTP 派发点） ═══════════
@pytest.mark.parametrize("subject_type,route", [
    ("api_case", "api-cases"),
    ("scenario", "scenarios"),
    ("ui_case", "ui-cases"),
    ("adb_case", "adb-cases"),
    ("functional_case", "functional-cases"),
    ("perf_case", "performance-cases"),
])
async def test_delete_blocked_by_plan_then_unlink_allows(client, session, make_user,
                                                         subject_type: str, route: str) -> None:
    boss, hb = await make_user("d335del" + subject_type[:4], admin=True)
    r = await client.post(_BASE + "/projects", json={"name": "d335-" + subject_type}, headers=hb)
    assert r.status_code == 201, r.text
    pid = r.json()["id"]

    oid = "o-" + subject_type[:4]
    await _seed_object(session, subject_type, pid, oid=oid, name="被挂用例")
    await _seed_plan_link(session, pid, plan_id="pl-" + subject_type[:4], plan_name="挂用例计划",
                           subject_type=subject_type, oid=oid, oname="被挂用例", link_id="lnk-" + subject_type[:4])

    # 未解绑 → 计划轴拦下（回收动作，码 referenced_by_plan，details 点名计划）
    d = await client.post(f"{_BASE}/{route}/{oid}/delete", json={"project_id": pid}, headers=hb)
    assert d.status_code == 409, subject_type + " 删除未被计划轴拦：" + d.text
    body = d.json()
    assert body["code"] == "referenced_by_plan"
    assert body["details"]["count"] == 1
    assert body["details"]["plans"] == [{"plan_id": "pl-" + subject_type[:4], "plan_name": "挂用例计划"}]
    assert "reason" not in body["details"]  # 有明细的分支不塞 reason

    # 解绑（plan_link_delete 真路径）→ 同一删除放行
    ul = await client.request("DELETE", _BASE + f"/plans/pl-{subject_type[:4]}/case-links/lnk-{subject_type[:4]}",
                              json={"project_id": pid}, headers=hb)
    assert ul.status_code == 200, "解绑未放行：" + ul.text
    d2 = await client.post(f"{_BASE}/{route}/{oid}/delete", json={"project_id": pid}, headers=hb)
    assert d2.status_code == 200, subject_type + " 解绑后应放行：" + d2.text


# ═══════════ 5. UI purge 双轴硬拦（sub-gap ②） ═══════════
async def test_ui_case_purge_blocked_by_plan_and_scenario(client, session, make_user) -> None:
    boss, hb = await make_user("d335purge", admin=True)
    r = await client.post(_BASE + "/projects", json={"name": "d335-purge"}, headers=hb)
    pid = r.json()["id"]

    # 计划轴：回收态 UI 用例被未归档计划挂着 → purge 拦
    await _seed_object(session, "ui_case", pid, oid="ui-plan", name="计划挂着", status="recycled")
    await _seed_plan_link(session, pid, plan_id="pl-uip", plan_name="UI挂计划",
                          subject_type="ui_case", oid="ui-plan", oname="计划挂着", link_id="lnk-uip")
    p1 = await client.post(f"{_BASE}/ui-cases/ui-plan/purge",
                           json={"project_id": pid, "confirm_name": "计划挂着"}, headers=hb)
    assert p1.status_code == 409 and p1.json()["code"] == "referenced_by_plan", \
        "UI purge 计划轴未拦：" + p1.text

    # 场景轴：回收态 UI 用例被未回收场景当一步 → purge 拦（码不同，判别独立）
    oid2 = "ui-scen"
    await _seed_object(session, "ui_case", pid, oid=oid2, name="场景挂着", status="recycled")
    session.add(Scenario(id="sc-ref", project_id=pid, name="引用UI的场景",
                         step_graph={"version": 1, "nodes": [
                             {"id": "n1", "kind": "ui_case", "ref": oid2}]}))
    await session.commit()
    p2 = await client.post(f"{_BASE}/ui-cases/{oid2}/purge",
                           json={"project_id": pid, "confirm_name": "场景挂着"}, headers=hb)
    assert p2.status_code == 409 and p2.json()["code"] == "referenced_by_scenario", \
        "UI purge 场景轴未拦：" + p2.text


# ═══════════ 静态腿：六域 guard 必须真的在树上（防等价摘除） ═══════════
def test_six_domains_wire_the_plan_guard() -> None:
    from pathlib import Path

    here = Path(__file__).resolve().parents[1]
    sites = {
        "api_case": (here / "app/modules/api_test/case_services.py", "api_case", 2),
        "scenario": (here / "app/modules/scenario/services.py", "scenario", 2),
        "ui_case": (here / "app/modules/ui_test/case_services.py", "ui_case", 2),
        "adb_case": (here / "app/modules/adb_test/case_services.py", "adb_case", 2),
        "functional_case": (here / "app/modules/functional/services.py", "functional_case", 2),
        "perf_case": (here / "app/modules/performance/services.py", "perf_case", 1),
    }
    for st, (path, sub, times) in sites.items():
        t = path.read_text(encoding="utf-8")
        assert f'plan_refs(ctx, payload.project_id, "{sub}"' in t, st + " 缺计划轴 guard"
        assert t.count(f'plan_refs(ctx, payload.project_id, "{sub}"') >= times, \
            st + " guard 数量不对（perf 只有 delete 一格，其余域 delete+purge 两格）"
        assert "plan_blocked" in t, st + " 未接 plan_blocked"
