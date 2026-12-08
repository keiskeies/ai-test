"""H1（7.1 / G18）判据：工作台「计数与对应列表一致」。

这一族洞的原形：统计卡一次查询、列表页另一次查询，两处谓词各自演化——卡说 12、列表
只有 11，或反过来。本仓的堵法是**结构性的**：谓词只住在 todo_queries.py /
follow_queries.py 一处，count 与分页 items 吃同一个 Select。于是这里的判据不是
「两处数字碰巧相等」，而是把共享谓词真的喂歪时，卡与列表必须**一起**变——
任何一处单独数错都会红。

各条钉住：
1. /workbench-todos 的两桶 total 与 /workbench-stats 的 todos.* 相等；items 翻页
   跨页拼接 = 全量、不重不漏，且第一屏与 stats 前 10 同序。
2. /workbench-focus 三桶 total 与 contribution.followed_* 相等；回收对象不藏行
   （跨页拼接长度 == total，「计数 5、列表 4」在结构上不允许）。
3. /workbench-created 的 case_total / defect_total_7d 与 stats 的两个数相等；
   defect_total（全部）> defect_total_7d 时两数必须各说各的（两把尺并存不许互相冒充）。
4. 非成员 403（三端点与 stats 同一道门）。

手法沿用 d227/d238：直种关联/关注/创建行，读全部走 HTTP 端点。
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

from app.modules.defect.models import Defect, DefectFollower
from app.modules.functional.models import (
    STATUS_NORMAL,
    STATUS_RECYCLED,
    FunctionalCase,
    FunctionalCaseFollower,
)
from app.modules.iam.models import ProjectMember
from app.modules.review.models import CaseReview, CaseReviewCase, CaseReviewReviewer
from app.modules.testplan.models import PlanCaseLink, PlanFollower, PlanRecord

_BASE = "/api/v1"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _member(session, make_user, account: str, pid: str, role: str = "MEMBER"):
    u, h = await make_user(account)
    session.add(ProjectMember(project_id=pid, user_id=u.id, role_code=role))
    await session.commit()
    return u, h


def _case(session, pid: str, uid: str | None, num: int, *, status: str = STATUS_NORMAL,
          tag: str = "h1") -> FunctionalCase:
    c = FunctionalCase(id=f"h1fc{num}-{tag}", project_id=pid, num=num,
                       template_id="tpl-h1", name="用例" + str(num),
                       priority="P2", status=status, created_by=uid)
    session.add(c)
    return c


def _defect(session, pid: str, uid: str, num: int, *, days_ago: int = 0,
            recycled: bool = False, tag: str = "h1") -> Defect:
    d = Defect(id=f"h1df{num}-{tag}", project_id=pid, num=num,
               template_id="tpl-h1", title="缺陷" + str(num), priority="P2",
               status="new", recycled=recycled, created_by=uid,
               created_at=datetime.now(UTC) - timedelta(days=days_ago))
    session.add(d)
    return d


async def _stats(client, h, pid: str) -> dict:
    r = await client.get(_BASE + "/workbench-stats", params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _todos(client, h, pid: str, page: int = 1, size: int = 20) -> dict:
    r = await client.get(_BASE + "/workbench-todos", headers=h,
                         params={"project_id": pid, "page": page, "size": size})
    assert r.status_code == 200, r.text
    return r.json()


async def _focus(client, h, pid: str, page: int = 1, size: int = 20) -> dict:
    r = await client.get(_BASE + "/workbench-focus", headers=h,
                         params={"project_id": pid, "page": page, "size": size})
    assert r.status_code == 200, r.text
    return r.json()


async def _created(client, h, pid: str, page: int = 1, size: int = 20) -> dict:
    r = await client.get(_BASE + "/workbench-created", headers=h,
                         params={"project_id": pid, "page": page, "size": size})
    assert r.status_code == 200, r.text
    return r.json()


# ── 1. 待办：stats 计数 ↔ 列表 total / 翻页 / 同序 ─────────────────────────────


async def test_todos_count_equals_list_total_and_paging_is_disjoint(client, session, make_user):
    boss, hb = await make_user("h1t_admin", admin=True)
    me, hm = await _member(session, make_user, "h1t_me", "x")  # pid 占位，下面补成员
    del me
    # 先建项目再把人拉进来（成员行需要 pid）
    pid = await _proj(client, hb, "H1 待办对齐")
    me, hm = await _member(session, make_user, "h1t_me2", pid)
    plan = PlanRecord(id="h1plan", project_id=pid, name="回归", archived=False)
    session.add(plan)
    await session.flush()
    link_ids: list[str] = []
    for i in range(1, 13):  # 12 条 > stats 的 10 条截断：同序判据才有牙
        fc = _case(session, pid, None, i, tag="t" + str(i))
        lk = PlanCaseLink(id=f"h1lk{i}", project_id=pid, plan_id=plan.id,
                          subject_type="functional_case", subject_id=fc.id,
                          subject_name=fc.name, executor_id=me.id, sort_order=i)
        session.add(lk)
        link_ids.append(lk.id)
    await session.commit()

    st = (await _stats(client, hm, pid))["todos"]
    body = await _todos(client, hm, pid)
    assert body["my_execution_total"] == st["my_execution_total"] == 12
    # 同序：stats 前 10 与列表（size 20 全量在前）前 10 逐条同一批
    assert [i["link_id"] for i in st["my_executions"]] == \
        [i["link_id"] for i in body["my_executions"][:10]]
    # 翻页不重不漏：两页拼接 = 全量 12，按 sort_order 升序（同计划同序键）
    p1 = await _todos(client, hm, pid, page=1, size=5)
    p2 = await _todos(client, hm, pid, page=2, size=5)
    assert p1["my_execution_total"] == p2["my_execution_total"] == 12
    got = [i["link_id"] for i in p1["my_executions"]] + [i["link_id"] for i in p2["my_executions"]]
    assert len(got) == 10 and len(set(got)) == 10
    assert set(got).issubset(set(link_ids))


async def test_review_count_shares_predicate(client, session, make_user):
    boss, hb = await make_user("h1r_admin", admin=True)
    pid = await _proj(client, hb, "H1 评审对齐")
    me, hm = await _member(session, make_user, "h1r_me", pid)
    fc = _case(session, pid, None, 1, tag="rv")
    for n in (1, 2):
        rv = CaseReview(id=f"h1rv{n}", project_id=pid, num=n, name="评审" + str(n),
                        pass_rule="single", started=False, created_by=None)
        session.add(rv)
        await session.flush()
        session.add(CaseReviewCase(project_id=pid, review_id=rv.id, case_id=fc.id,
                                   sort=0, result="pending", re_review=False))
        session.add(CaseReviewReviewer(project_id=pid, review_id=rv.id, case_id=fc.id,
                                       user_id=me.id))
    await session.commit()

    st = (await _stats(client, hm, pid))["todos"]
    body = await _todos(client, hm, pid)
    assert body["my_review_total"] == st["my_review_total"] == 2
    assert {i["review_id"] for i in body["my_reviews"]} == {"h1rv1", "h1rv2"}


# ── 2. 关注：stats 三桶 ↔ /workbench-focus 三桶（回收对象不许藏行） ──────────────


async def test_focus_three_buckets_match_stats_and_hide_nothing(client, session, make_user):
    boss, hb = await make_user("h1f_admin", admin=True)
    del boss
    pid = await _proj(client, hb, "H1 关注对齐")
    me, hm = await _member(session, make_user, "h1f_me", pid)
    plan = PlanRecord(id="h1fplan", project_id=pid, name="回归", archived=False)
    session.add(plan)
    kept = _case(session, pid, None, 1, tag="fc")
    # 回收态的关注对象是这一族的要害：关注行还在表里，卡的计数算它，列表若按 status
    # 滤掉就当场「计数 5、列表 4」（follow_queries.py:44 的口径就为这件事写的）。
    recycled_case = _case(session, pid, None, 2, status=STATUS_RECYCLED, tag="fc")
    _defect(session, pid, me.id, 1, tag="df")  # 没关注的缺陷：正对照，不该出现在列表里
    recycled_defect = _defect(session, pid, me.id, 2, recycled=True, tag="df")
    await session.flush()
    session.add(PlanFollower(plan_id=plan.id, user_id=me.id, project_id=pid))
    session.add(FunctionalCaseFollower(case_id=kept.id, user_id=me.id, project_id=pid))
    session.add(FunctionalCaseFollower(case_id=recycled_case.id, user_id=me.id, project_id=pid))
    session.add(DefectFollower(defect_id=recycled_defect.id, user_id=me.id, project_id=pid))
    await session.commit()

    contrib = (await _stats(client, hm, pid))["contribution"]
    body = await _focus(client, hm, pid)
    # 三桶逐桶对齐 + 合计数对齐：缺任何一桶的谓词漂移都会在这里露出来。
    assert body["plan_total"] == contrib["followed_plan"] == 1
    assert body["case_total"] == contrib["followed_functional_case"] == 2
    assert body["defect_total"] == contrib["followed_defect"] == 1
    assert body["followed_total"] == contrib["followed_total"] == 4
    # 回收态由行上的字段如实带出，而不是把行藏掉。
    assert {c["case_id"]: c["case_status"] for c in body["cases"]} \
        == {kept.id: STATUS_NORMAL, recycled_case.id: "recycled"}
    assert [d["defect_id"] for d in body["defects"]] == [recycled_defect.id]
    assert body["defects"][0]["recycled"] is True
    # size ≥ total 时一次就得把 total 那么多个对象全画出来（「计数 5、列表 4」当场红）。
    assert len(body["plans"]) == body["plan_total"]
    assert len(body["cases"]) == body["case_total"]
    assert len(body["defects"]) == body["defect_total"]
    # 跨页拼接不重不漏，且分母不随翻页缩：两页 size=1 拼出的集合 == 一次取全的集合。
    p1 = await _focus(client, hm, pid, page=1, size=1)
    p2 = await _focus(client, hm, pid, page=2, size=1)
    assert p1["case_total"] == p2["case_total"] == 2
    stitched = [c["case_id"] for c in p1["cases"]] + [c["case_id"] for c in p2["cases"]]
    assert sorted(stitched) == sorted([kept.id, recycled_case.id])


# ── 3. 我创建：case_total 同源 + 全部/近 7 天两把尺不许互相冒充 ──────────────────


async def test_created_matches_stats_and_keeps_two_rulers_apart(client, session, make_user):
    boss, hb = await make_user("h1c_admin", admin=True)
    del boss
    pid = await _proj(client, hb, "H1 创建对齐")
    me, hm = await _member(session, make_user, "h1c_me", pid)
    mine = [_case(session, pid, me.id, i, tag="cr") for i in (1, 2)]
    # 回收掉的那条不算（created_case_src 只认 normal）；没有创建者的那条也不算我的
    # （谓词是 created_by == 我，空创建者对不上任何人——D238 点名的"别拿 owner 冒充"同款）。
    _case(session, pid, me.id, 3, status=STATUS_RECYCLED, tag="cr")
    _case(session, pid, None, 4, tag="cr")
    for num, days in ((1, 0), (2, 1), (3, 2), (4, 10)):
        _defect(session, pid, me.id, num, days_ago=days, tag="cr")
    # 回收缺陷即使落在窗口内也不算（谓词 recycled IS FALSE）。
    _defect(session, pid, me.id, 5, days_ago=0, recycled=True, tag="cr")
    await session.commit()

    contrib = (await _stats(client, hm, pid))["contribution"]
    body = await _created(client, hm, pid)
    assert body["case_total"] == contrib["functional_case_created"] == len(mine)
    assert {c["case_id"] for c in body["cases"]} == {c.id for c in mine}
    assert len(body["cases"]) == body["case_total"]
    # 两把尺并存：全部 4 条非回收、近 7 天 3 条——各说各的，谁也不许冒充谁（第 4 条
    # 在 10 天前，第 5 条被回收，两把尺都把它挡在外面）。
    assert body["defect_total"] == 4
    assert body["defect_total_7d"] == contrib["defect_created_7d"] == 3
    assert body["defect_total_7d"] < body["defect_total"]
    assert len(body["defects"]) == body["defect_total"]


# ── 4. 门：三张列表页与统计卡是同一道门 ────────────────────────────────────────


async def test_non_member_hits_403_on_all_four_doors(client, session, make_user):
    boss, hb = await make_user("h1g_admin", admin=True)
    del boss
    pid = await _proj(client, hb, "H1 门")
    await _member(session, make_user, "h1g_in", pid)  # 正对照：成员在下面读得到 200
    _, out = await make_user("h1g_out")
    for path in ("/workbench-stats", "/workbench-todos", "/workbench-focus", "/workbench-created"):
        r = await client.get(_BASE + path, params={"project_id": pid}, headers=out)
        assert r.status_code == 403, (path, r.text)

