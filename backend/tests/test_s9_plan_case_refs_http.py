"""S-9 判据刀：`plan_case_refs` 的 HTTP 门面（POST /plan-case-refs）——只开面，不改内部口径。

钉的契约（计划 §4.4 S-9 验收逐条对号）：

1. **有 testplan:plan:read 的 POST** 回「这些对象被哪些**未归档**计划挂着」：count + 计划名明细，
   details_hidden=false。
2. **缺该位的项目成员**：HTTP 仍是 200（dynamic_perm 把静态 403 门换成了体内 match_perm），
   count 照报、plans=[]、details_hidden=true——「数得清但说不出是哪个」要说出口。
   这条同时钉 dynamic_perm 的必要性：若有人把 dynamic_perm 摘掉，路由层静态
   ctx.require("testplan:plan:read") 会把这位成员整请求 403，本例当场红。
3. **归档计划不进桶**（归档=终态不执行）：只挂归档计划的对象在 groups 里根本没有行
   ——空组不是「没挂着」的假安慰，groups 缺席就是真没挂着（删除保护放行是对的）。
4. **词表外 subject_type → HTTP 422**，绝不静默回空桶：空桶会被删除保护读成「没挂着，放行」，
   那是比 422 危险得多的静默漏拦。
5. **空 subject_ids ≠ 删除保护通过**：空集合回空 groups 是**事实**（没有任何对象被查询），
   与「查了且没人挂」同一个形状——删除保护的调用方传空集本就无物可拦；本例钉 HTTP 面
   不把空集谎报成任何 groups。
6. **内部调用方零变化**：shared/plan_refs.py 的桥（REGISTRY.get → spec.handler 直调）
   不经 HTTP 层，开面前后同尺——用一个走真删除口的回归断言钉（d335 已铺六域全表，
   本刀只补 api_case 一格：HTTP 门面落地后删除保护仍 409）。

非成员（连 count 都不该有）也钉一条：403「无此项目权限」由 ensure_project_access 出。

种子直插 ORM 的理由与 test_d335 相同：被挂对象/计划/关联不是本刀写入方；本刀验的是
HTTP 派发 + 权限分层，全部走真 HTTP。每用例 conftest 已 TRUNCATE 全表。
"""
from __future__ import annotations

import pytest

from app.modules.api_test.models import ApiCase, ApiDefinition
from app.modules.testplan.models import PlanCaseLink, PlanRecord

_BASE = "/api/v1"
_REFS = _BASE + "/plan-case-refs"


async def _seed_case(session, pid: str, *, oid: str, name: str) -> None:
    session.add(ApiDefinition(id="def-" + oid, project_id=pid, name=name + "-def",
                              method="GET", path="/p"))
    session.add(ApiCase(id=oid, project_id=pid, definition_id="def-" + oid, name=name,
                        status="normal"))
    await session.commit()


async def _seed_plan_link(session, pid: str, *, plan_id: str, plan_name: str,
                          oid: str, archived: bool = False) -> None:
    session.add(PlanRecord(id=plan_id, project_id=pid, name=plan_name, archived=archived))
    session.add(PlanCaseLink(id="lnk-" + plan_id, plan_id=plan_id, project_id=pid,
                             subject_type="api_case", subject_id=oid, subject_name=oid, seq=0))
    await session.commit()


async def _project(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(client, h, pid: str, uid: str, role: str = "MEMBER") -> None:
    r = await client.put(f"{_BASE}/projects/{pid}/members/{uid}",
                         json={"role_code": role}, headers=h)
    assert r.status_code == 200, r.text


async def _no_plan_read_role(client, h, pid: str) -> str:
    """自定义角色：MEMBER 的 `*` 换成 `*:read` 再显式挖掉 testplan 读位。

    为什么不用内置角色：内置四枚里 MEMBER 有 `*`（testplan:plan:read 在内），
    READONLY 是 `*:read`（同样命中）——「项目成员但没有计划读位」这一格只能自定义。
    `-testplan:*` 的否决由 match_perm 的第一循环执行（先拒后允），矩阵语义原样吃。
    """
    r = await client.post(_BASE + "/custom-roles", json={
        "project_id": pid, "name": "无计划读位", "template_code": "READONLY",
        "perms": ["*:read", "-testplan:*"]}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["code"]


@pytest.mark.anyio
async def test_refs_http_returns_holder_details_for_reader(client, session, make_user) -> None:
    boss, hb = await make_user("s9boss", admin=True)
    pid = await _project(client, hb, "s9-甲项目")
    reader, hr = await make_user("s9reader")
    await _member(client, hb, pid, reader.id)
    await _seed_case(session, pid, oid="c1", name="登录用例")
    await _seed_plan_link(session, pid, plan_id="pl1", plan_name="回归计划", oid="c1")

    r = await client.post(_REFS, json={"project_id": pid, "subject_type": "api_case",
                                       "subject_ids": ["c1"]}, headers=hr)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["details_hidden"] is False
    assert [g["subject_id"] for g in body["groups"]] == ["c1"]
    assert body["groups"][0]["count"] == 1
    assert body["groups"][0]["plans"] == [{"plan_id": "pl1", "plan_name": "回归计划"}]


@pytest.mark.anyio
async def test_refs_http_member_without_perm_counts_but_hides(client, session, make_user) -> None:
    """缺 testplan:plan:read：200 + count 照报 + plans 空 + details_hidden=true。

    dynamic_perm 的必要性全在这条：静态门（`dynamic_perm=False`）会让路由层先
    ctx.require 出 403，count 都到不了调用方；删除保护侧则从「有引用但说不出」
    变形为「查询被拒」，409 的 reason=missing_plan_read 口径整体失效。
    """
    boss, hb = await make_user("s9boss2", admin=True)
    pid = await _project(client, hb, "s9-乙项目")
    code = await _no_plan_read_role(client, hb, pid)
    mate, hm = await make_user("s9mate")
    await _member(client, hb, pid, mate.id, code)
    await _seed_case(session, pid, oid="c1", name="登录用例")
    await _seed_plan_link(session, pid, plan_id="pl1", plan_name="回归计划", oid="c1")

    r = await client.post(_REFS, json={"project_id": pid, "subject_type": "api_case",
                                       "subject_ids": ["c1"]}, headers=hm)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["details_hidden"] is True
    assert body["groups"] == [{"subject_id": "c1", "count": 1, "plans": []}]


@pytest.mark.anyio
async def test_refs_http_excludes_archived_plans(client, session, make_user) -> None:
    boss, hb = await make_user("s9boss3", admin=True)
    pid = await _project(client, hb, "s9-丙项目")
    await _seed_case(session, pid, oid="c1", name="登录用例")
    await _seed_plan_link(session, pid, plan_id="plA", plan_name="归档计划",
                          oid="c1", archived=True)

    r = await client.post(_REFS, json={"project_id": pid, "subject_type": "api_case",
                                       "subject_ids": ["c1"]}, headers=hb)
    assert r.status_code == 200, r.text
    # 只挂归档计划 → groups 里**没有这个对象**（不是 count=0 的行）：
    # 删除保护见「不在桶里」放行是对的，归档计划不执行、不构成悬空引用。
    assert r.json()["groups"] == []
    assert r.json()["details_hidden"] is False


@pytest.mark.anyio
async def test_refs_http_rejects_off_vocabulary_subject_type(client, session, make_user) -> None:
    """词表外 subject_type 必 422，且回包里没有任何 groups 可被误读成「没挂着」。"""
    boss, hb = await make_user("s9boss4", admin=True)
    pid = await _project(client, hb, "s9-丁项目")
    r = await client.post(_REFS, json={"project_id": pid, "subject_type": "not_a_type",
                                       "subject_ids": ["c1"]}, headers=hb)
    assert r.status_code == 422, r.text
    assert "api_case" in r.json()["message"]  # 词表要点名，别让调用方猜


@pytest.mark.anyio
async def test_refs_http_empty_ids_reports_nothing_not_protection(client, session, make_user) -> None:
    """空 subject_ids：200 + 空 groups——「没查东西」不得伪装成「查过且安全」。

    删除保护的口径是**逐对象**判：没进查询的对象本来就没有裁决，调用方不许拿
    这一张空回包当「全局放行」凭证。
    """
    boss, hb = await make_user("s9boss5", admin=True)
    pid = await _project(client, hb, "s9-戊项目")
    await _seed_case(session, pid, oid="c1", name="登录用例")
    await _seed_plan_link(session, pid, plan_id="pl1", plan_name="回归计划", oid="c1")
    r = await client.post(_REFS, json={"project_id": pid, "subject_type": "api_case",
                                       "subject_ids": []}, headers=hb)
    assert r.status_code == 200, r.text
    assert r.json()["groups"] == []
    # 正对照：同一请求带上 c1 就有桶——空回包来自空入参，不是查询坏了。
    r2 = await client.post(_REFS, json={"project_id": pid, "subject_type": "api_case",
                                        "subject_ids": ["c1"]}, headers=hb)
    assert r2.json()["groups"][0]["count"] == 1


@pytest.mark.anyio
async def test_refs_http_nonmember_403(client, session, make_user) -> None:
    boss, hb = await make_user("s9boss6", admin=True)
    pid = await _project(client, hb, "s9-己项目")
    stranger, hs = await make_user("s9stranger")
    r = await client.post(_REFS, json={"project_id": pid, "subject_type": "api_case",
                                       "subject_ids": ["c1"]}, headers=hs)
    assert r.status_code == 403, r.text
    assert r.json()["message"] == "无此项目权限"


@pytest.mark.anyio
async def test_delete_protection_still_blocks_after_http_opened(client, session, make_user) -> None:
    """门面开出后，内部删除保护腿（REGISTRY 直调 spec.handler）语义不变：仍 409 点名计划。

    d335 已把六域全表参数化钉死；本例只补一格（api_case），钉的是「加了 http= 与
    dynamic_perm=True 之后，shared/plan_refs.py 桥 + guard 这条内部路没被顺手改坏」——
    桥不经 HTTP 层，perm 判定在体内 match_perm，门面开与不开与它无关。
    """
    boss, hb = await make_user("s9boss7", admin=True)
    pid = await _project(client, hb, "s9-庚项目")
    await _seed_case(session, pid, oid="c1", name="登录用例")
    await _seed_plan_link(session, pid, plan_id="pl1", plan_name="回归计划", oid="c1")

    # 删除入口是 POST /{id}/delete（回收），与 d335:167 同一路由形状
    d = await client.post(f"{_BASE}/api-cases/c1/delete", json={"project_id": pid}, headers=hb)
    assert d.status_code == 409, d.text
    assert d.json()["code"] == "referenced_by_plan"
    assert "回归计划" in d.json()["message"]
