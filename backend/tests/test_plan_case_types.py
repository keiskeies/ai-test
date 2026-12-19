"""Phase 1.1 判据刀：GET /plans/{plan_id}/cases —— MS 五类型页签的后端读面。

业主对齐口径（parity 计划 Phase 1.1）：「5 个 Tab 均能翻页、筛选、显示计数；无数据时是
『当前筛选下没有 X』，不是 0。」本刀钉后端半边：翻页/筛选/计数三个能力 + 词表外 type
422（「这个类型根本不在页签词表里」与「这一类还没挂用例」必须能分开——后者才轮到空表）。

D3 的复用纪律在这里是可测的：这条端点与 /case-links 读**同一张 plan_case_link**——
同一条关联在两个读面里是同一行（同 id、同字段），不存在第二张关联表。

钉的契约：
1. **五个 MS type 各自折到正确的 subject_type**：词表六类各挂一条 → type=functional/api/
   api_scenario/ui/performance 各 total=1 且只回映射后的 subject_type；adb_case 挂得进
   计划、但五个 type 里没有它（它只能从 /case-links 看见——映射缺失是事实，不是 bug）。
2. **计数 = 过滤后的全集**（items 缩、total 同步缩；越界页空 items + 真 total）。
3. **翻页**：size=1 逐页走出过滤后的全集，页与页不重不漏。
4. **keyword 过滤**：打在关联行名字快照上，LIKE 元字符（% _）按字面匹配；
   keyword 与 type 可叠加（同一筛选下翻页，分页脚读同一条 stmt）。
5. **词表外 type 422**：message 说出五值词表**并且**点破 adb_case 无对应页签（诚实口径，
   不许把 adb 悄悄吞成「不存在」也不许假装它有自己的页签）；details.type 回原值。
6. **计划门先于词表**：跨项目 plan_id + 假 type → 404（不借 422 泄露 plan 存在性，
   D300 同纪律）。
7. **排序与 /case-links 逐字同口径**：sort_order → seq → id，过滤不夹带重排。

种子形状复用 test_d300_plan_link_filter 的直插法（被挂对象不是本刀的写入方；
conftest 每用例 TRUNCATE 全表）。
"""

from __future__ import annotations

from sqlalchemy import text

from app.modules.adb_test.models import AdbCase
from app.modules.api_test.models import ApiCase
from app.modules.functional.models import FunctionalCase
from app.modules.performance.models import PerfCase
from app.modules.scenario.models import Scenario
from app.modules.testplan.schemas import PLAN_CASE_TYPE_TABS, PLAN_LINK_SUBJECT_TYPES
from app.modules.ui_test.models import UiCase, UiScenario

_BASE = "/api/v1"

# MS 五页签 type → 本仓 subject_type（读 schemas 的同一份映射断言，测试与实现不分叉）。
MS_TABS = ("functional", "api", "api_scenario", "ui", "performance")


async def _admin(make_user, account: str) -> dict:
    """本刀只动读侧，权限矩阵归既有 gates 刀（test_d183）——统一系统管理员头。"""
    _, h = await make_user(account, admin=True)
    return h


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _plan(client, h, pid: str, name: str) -> dict:
    r = await client.post(_BASE + "/plans", json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _seed_subject(session, subject_type: str, pid: str, *, row_id: str, name: str,
                        num: int = 1) -> None:
    """直插一行被挂对象（六种类型各自的最小合法形状，test_d300 同款）。"""
    if subject_type == "api_case":
        s = ApiCase(id=row_id, project_id=pid, definition_id="seed-def", name=name)
    elif subject_type == "scenario":
        s = Scenario(id=row_id, project_id=pid, name=name, step_graph={"version": 1, "nodes": []})
    elif subject_type == "ui_case":
        s = UiCase(id=row_id, project_id=pid, name=name, steps=[])
    elif subject_type == "ui_scenario":
        s = UiScenario(id=row_id, project_id=pid, name=name, steps=[])
    elif subject_type == "adb_case":
        s = AdbCase(id=row_id, project_id=pid, name=name, steps=[])
    elif subject_type == "perf_case":
        s = PerfCase(id=row_id, project_id=pid, name=name, url="https://p11.example/perf")
    else:
        s = FunctionalCase(id=row_id, project_id=pid, num=num, name=name, template_id="tpl-seed")
    session.add(s)
    await session.commit()


async def _link(client, h, pid: str, plan_id: str, subject_type: str, subject_id: str) -> dict:
    r = await client.post(_BASE + f"/plans/{plan_id}/case-links",
                          json={"project_id": pid, "subject_type": subject_type,
                                "subject_id": subject_id}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _cases(client, h, pid: str, plan_id: str, **params):
    return await client.get(_BASE + f"/plans/{plan_id}/cases",
                            params=[("project_id", pid)]
                            + [(k, str(v)) for k, v in params.items()],
                            headers=h)


async def _seed_six(client, h, session, pid: str, plan_id: str) -> None:
    """词表六类各挂一条（挂入顺序 = 词表顺序）。"""
    for i, st in enumerate(PLAN_LINK_SUBJECT_TYPES, start=1):
        await _seed_subject(session, st, pid, row_id=f"p11-{st}", name=f"{st}-用例{i}", num=i)
        await _link(client, h, pid, plan_id, st, f"p11-{st}")


async def test_five_tabs_map_to_subject_types(client, session, make_user) -> None:
    """五个 MS type 各自折到正确 subject_type；第六类 adb_case 没有对应页签。"""
    h = await _admin(make_user, "p11001")
    pid = await _proj(client, h, "P11 映射")
    plan = await _plan(client, h, pid, "计划A")
    await _seed_six(client, h, session, pid, plan["id"])

    assert set(MS_TABS) == set(PLAN_CASE_TYPE_TABS), "测试词表与实现词表不许各起一套拼写"
    for t in MS_TABS:
        r = await _cases(client, h, pid, plan["id"], type=t)
        assert r.status_code == 200, r.text
        one = r.json()
        assert one["total"] == 1, f"type={t} 的 total 应缩到 1（本例每类只挂一条）"
        assert [i["subject_type"] for i in one["items"]] == [PLAN_CASE_TYPE_TABS[t]], \
            f"type={t} 必须折到 {PLAN_CASE_TYPE_TABS[t]}"

    # adb_case 挂得进计划，但五页签里没有它——它从任何 type 都不可见（映射缺失 = 事实）。
    for t in MS_TABS:
        r = await _cases(client, h, pid, plan["id"], type=t)
        assert all(i["subject_type"] != "adb_case" for i in r.json()["items"])
    # 它仍然在 /case-links 的六类词表里（本刀没把它从关联面上抹掉，只是 MS 没有那一页）。
    lk = await client.get(_BASE + f"/plans/{plan['id']}/case-links",
                          params={"project_id": pid, "subject_type": "adb_case"}, headers=h)
    assert lk.status_code == 200 and lk.json()["total"] == 1


async def test_same_table_same_row_as_case_links(client, session, make_user) -> None:
    """D3 可测半边：同一张关联行在两个读面是同一行（同 id 同字段），没有第二张表。"""
    h = await _admin(make_user, "p11002")
    pid = await _proj(client, h, "P11 复用")
    plan = await _plan(client, h, pid, "计划B")
    await _seed_subject(session, "api_case", pid, row_id="p11-c2", name="登录接口")
    made = await _link(client, h, pid, plan["id"], "api_case", "p11-c2")

    a = await _cases(client, h, pid, plan["id"], type="api")
    b = await client.get(_BASE + f"/plans/{plan['id']}/case-links",
                         params={"project_id": pid}, headers=h)
    assert a.status_code == 200 and b.status_code == 200
    ra = a.json()["items"][0]
    rb = b.json()["items"][0]
    assert ra["id"] == rb["id"] == made["id"], "两个读面必须读回同一条 plan_case_link 行"
    for k in ("subject_type", "subject_id", "subject_name", "env_id", "sort_order", "seq"):
        assert ra[k] == rb[k], f"复用同一行却在 {k} 上给出两份真相"


async def test_keyword_filter_and_paging_stack(client, session, make_user) -> None:
    """keyword 打名字快照 + 与 type 叠加 + size=1 逐页不重不漏，total 恒为筛选后全集。"""
    h = await _admin(make_user, "p11003")
    pid = await _proj(client, h, "P11 筛选")
    plan = await _plan(client, h, pid, "计划C")
    # 4 条接口 + 1 条 UI；接口里 2 条名字带「支付」，且名字里带 LIKE 元字符的坑位：
    # 「支付%退款」里的 % 必须按字面匹配（转义失效时它会顺手匹配到「支付x退款」）。
    for sid, nm in (("p11-q1", "支付下单"), ("p11-q2", "支付%退款"),
                    ("p11-q3", "支付x退款"), ("p11-q4", "登录")):
        await _seed_subject(session, "api_case", pid, row_id=sid, name=nm)
        await _link(client, h, pid, plan["id"], "api_case", sid)
    await _seed_subject(session, "ui_case", pid, row_id="p11-q5", name="支付页面")
    await _link(client, h, pid, plan["id"], "ui_case", "p11-q5")

    kw = await _cases(client, h, pid, plan["id"], type="api", keyword="支付%")
    assert kw.status_code == 200, kw.text
    body = kw.json()
    assert body["total"] == 1 and [i["subject_id"] for i in body["items"]] == ["p11-q2"], \
        "keyword 里的 % 必须按字面匹配（转义失效就把「支付x退款」也捞进来）"

    # keyword + type 叠加：UI 那条「支付页面」不在 api 的筛选结果里（两个条件都生效）。
    both = await _cases(client, h, pid, plan["id"], type="api", keyword="支付")
    assert both.json()["total"] == 3, "api∧支付 = q1/q2/q3（UI 的「支付页面」不算）"

    # 翻页：size=1 逐页走出筛选后的全集（3 条），不重不漏；越界页空 items + 真 total。
    got: list[str] = []
    for cur in (1, 2, 3):
        p = await _cases(client, h, pid, plan["id"], type="api", keyword="支付",
                         size=1, current=cur)
        assert p.status_code == 200 and p.json()["total"] == 3
        got += [i["subject_id"] for i in p.json()["items"]]
    assert sorted(got) == ["p11-q1", "p11-q2", "p11-q3"], f"逐页不重不漏：{got}"
    p9 = await _cases(client, h, pid, plan["id"], type="api", keyword="支付",
                      size=1, current=9)
    assert p9.json()["items"] == [] and p9.json()["total"] == 3, \
        "越界页 = 空 items + 真 total（不是 total=0；验收句的『不是 0』在后端的形状）"

    # 空匹配 ≠ 错误：真的没有匹配时是 200 + total=0（这一支才轮到空态文案，前端负责措辞）。
    none = await _cases(client, h, pid, plan["id"], type="performance", keyword="支付")
    assert none.status_code == 200 and none.json() == {"items": [], "next_cursor": None,
                                                       "total": 0}


async def test_empty_type_is_200_empty_page(client, session, make_user) -> None:
    """类型合法但计划里没挂该类 → 200 空页 + total=0（前端据此画「当前筛选下没有 X」）。"""
    h = await _admin(make_user, "p11004")
    pid = await _proj(client, h, "P11 空类")
    plan = await _plan(client, h, pid, "计划D")
    await _seed_subject(session, "api_case", pid, row_id="p11-e1", name="只挂接口")
    await _link(client, h, pid, plan["id"], "api_case", "p11-e1")

    r = await _cases(client, h, pid, plan["id"], type="ui")
    assert r.status_code == 200, r.text
    assert r.json() == {"items": [], "next_cursor": None, "total": 0}, \
        "「这一类还没挂用例」是事实（200 空页），与「你筛的类型不存在」（422）必须分得开"


async def test_unknown_type_is_422_with_honest_wordlist(client, session, make_user) -> None:
    """词表外 type → 422：说出五值词表 + 点破 adb_case 无对应页签；details.type 回原值。"""
    h = await _admin(make_user, "p11005")
    pid = await _proj(client, h, "P11 拒收")
    plan = await _plan(client, h, pid, "计划E")
    await _seed_subject(session, "adb_case", pid, row_id="p11-a1", name="ADB 冒烟")
    await _link(client, h, pid, plan["id"], "adb_case", "p11-a1")

    # adb_case 是本仓词表成员、MS 词表弃儿：它必须撞 422（而不是静默空页——空页会被
    # 界面读成「这个计划没挂 ADB」，可事实是它挂了、只是这一页不存在）。
    for bad in ("adb_case", "adb", "nonsense", "functional_case", ""):
        r = await _cases(client, h, pid, plan["id"], type=bad)
        assert r.status_code == 422, f"{bad!r} 应 422，实际 {r.status_code}: {r.text}"
        err = r.json()
        assert err["code"] == "validation_failed", err
        assert err["details"]["type"] == bad
        msg = err["message"]
        for t in MS_TABS:
            assert t in msg, f"422 要把五值词表逐字说出来（缺 {t}）：{msg}"
        assert "adb_case" in msg, f"422 必须点破 adb_case 无对应页签（诚实口径）：{msg}"
        assert "/case-links" in msg, f"422 要给出 ADB 关联的正确出口：{msg}"


async def test_plan_gate_runs_before_word_list(client, session, make_user) -> None:
    """先判计划再判词表：跨项目 plan_id + 假 type → 404（不借 422 泄露 plan 存在性）。"""
    h = await _admin(make_user, "p11006")
    pid = await _proj(client, h, "P11 甲")
    plan = await _plan(client, h, pid, "甲计划")
    other_pid = await _proj(client, h, "P11 乙")

    r = await _cases(client, h, other_pid, plan["id"], type="nonsense")
    assert r.status_code == 404, r.text
    assert r.json()["code"] == "not_found"


async def test_order_matches_case_links(client, session, make_user) -> None:
    """排序与 /case-links 逐字同口径：sort_order → seq → id，type 过滤不夹带重排。"""
    h = await _admin(make_user, "p11007")
    pid = await _proj(client, h, "P11 序")
    plan = await _plan(client, h, pid, "计划F")
    for sid in ("p11-o1", "p11-o2", "p11-o3"):
        await _seed_subject(session, "scenario", pid, row_id=sid, name="场景" + sid)
        await _link(client, h, pid, plan["id"], "scenario", sid)
    # sort_order 的正常写入方是整批重排；直插造事实（读侧才是本刀的靶）。
    for order, sid in ((30, "p11-o1"), (10, "p11-o2"), (20, "p11-o3")):
        await session.execute(
            text("UPDATE plan_case_link SET sort_order = :o WHERE subject_id = :s"),
            {"o": order, "s": sid},
        )
    await session.commit()

    a = await _cases(client, h, pid, plan["id"], type="api_scenario")
    b = await client.get(_BASE + f"/plans/{plan['id']}/case-links",
                         params={"project_id": pid, "subject_type": "scenario"}, headers=h)
    assert a.status_code == 200 and b.status_code == 200
    want = ["p11-o2", "p11-o3", "p11-o1"]  # sort_order 10/20/30（test_d300 同款期望序）
    assert [i["subject_id"] for i in a.json()["items"]] == want, \
        "type 过滤夹带了重排 = 两个读面对同一个序各说各话"
    assert [i["subject_id"] for i in b.json()["items"]] == want, "/case-links 的期望序本身变了？"
