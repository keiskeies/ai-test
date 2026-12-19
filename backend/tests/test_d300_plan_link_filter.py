"""D300 判据刀：plan_link_list 的 subject_type 过滤（计划详情分类型页签的**前提**）。

业主定调「左侧菜单用自有布局，其余页面对齐 MS」→ MS 的计划详情把用例按类型分页签
（功能/接口/UI/性能，场景挂在接口下）。本仓的关联用例是一张混排表、**服务端分页**，
所以「按类型看」必须先让后端能按类型过滤——否则前端只能拿一页 50 条本地分组，
分页分母立刻不对（页码会跳、total 会骗人）。

钉的契约：

1. **过滤生效且分母跟着变**：词表六类各挂一条 → 不带参数 total=6；按类型过滤 total=1
   且只回该类型。分页脚读的是同一条 stmt，不许出现「items 过滤了、total 还是全集」。
2. **词表外的值 422**（不是静默回空表）：空表会被界面读成「这一类还没挂用例」，
   那是另一句话；details.subject_type 回原值，调用方能自己核对。
3. **排序口径不因过滤而改**：sort_order → seq → id 三段序在过滤后的子集里逐位成立
   （过滤只缩分母，不重排）。
4. **过滤与分页可叠加**：size=1 时第 2 页仍是过滤后的第 2 条，total 恒为过滤后的全集；
   越界页空 items + 真 total。
5. **先判计划再判词表**：跨项目的 plan_id + 假 subject_type → 404（不借 422 泄露
   「这个 plan_id 其实存在」）。

**为什么部分行直插 ORM**：被挂的五个 subject 不是本刀的写入方（写入方是 plan_link_create，
本刀只动读侧），且 sort_order 只能整批重排——要造「过滤后仍能验序」的事实，直插最省。
每用例 conftest 已 TRUNCATE 全表。
"""

from __future__ import annotations

from sqlalchemy import text

from app.modules.adb_test.models import AdbCase
from app.modules.api_test.models import ApiCase
from app.modules.functional.models import FunctionalCase
from app.modules.performance.models import PerfCase
from app.modules.scenario.models import Scenario
from app.modules.testplan.schemas import PLAN_LINK_SUBJECT_TYPES
from app.modules.ui_test.models import UiCase, UiScenario

_BASE = "/api/v1"


async def _admin(make_user, account: str) -> dict:
    """本刀只动读侧，不测权限位——统一用系统管理员头（权限矩阵归 test_d183 的 gates 刀）。"""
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
    """直插一行被挂对象（五种类型各自的最小合法形状）。"""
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
        s = PerfCase(id=row_id, project_id=pid, name=name, url="https://d300.example/perf")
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


async def _links(client, h, pid: str, plan_id: str, **params):
    return await client.get(_BASE + f"/plans/{plan_id}/case-links",
                            params=[("project_id", pid)]
                            + [(k, str(v)) for k, v in params.items()],
                            headers=h)


async def _seed_five(client, h, session, pid: str, plan_id: str) -> None:
    """词表六类各挂一条（挂入顺序 = 词表顺序）。"""
    for i, st in enumerate(PLAN_LINK_SUBJECT_TYPES, start=1):
        await _seed_subject(session, st, pid, row_id=f"d300-{st}", name=f"{st}-用例{i}", num=i)
        await _link(client, h, pid, plan_id, st, f"d300-{st}")


async def test_filter_narrows_items_and_total_together(client, session, make_user) -> None:
    h = await _admin(make_user, "d30001")
    """按类型过滤：items 只剩该类型，**total 同步缩到该类型的条数**（不是全集）。"""
    pid = await _proj(client, h, "D300 过滤")
    plan = await _plan(client, h, pid, "计划A")
    await _seed_five(client, h, session, pid, plan["id"])

    allp = await _links(client, h, pid, plan["id"])
    assert allp.status_code == 200, allp.text
    body = allp.json()
    assert body["total"] == len(PLAN_LINK_SUBJECT_TYPES), "不带过滤时分母必须是全计划的关联数"
    assert {i["subject_type"] for i in body["items"]} == set(PLAN_LINK_SUBJECT_TYPES)
    assert len(body["items"]) == len(PLAN_LINK_SUBJECT_TYPES)

    for st in PLAN_LINK_SUBJECT_TYPES:
        r = await _links(client, h, pid, plan["id"], subject_type=st)
        assert r.status_code == 200, r.text
        one = r.json()
        assert one["total"] == 1, f"{st} 的 total 应同步缩到 1（否则分页脚按全集算页数）"
        assert [i["subject_type"] for i in one["items"]] == [st]


async def test_subject_name_still_snapshot_under_filter(client, session, make_user) -> None:
    h = await _admin(make_user, "d30002")
    """过滤不回退快照口径：行里的 subject_name 仍是挂入时抄下的名字（不去各域现查）。"""
    pid = await _proj(client, h, "D300 快照")
    plan = await _plan(client, h, pid, "计划B")
    await _seed_subject(session, "scenario", pid, row_id="d300-s", name="下单主流程")
    await _link(client, h, pid, plan["id"], "scenario", "d300-s")
    # 挂完之后改名：列表读的是快照，不该跟着变成新名字
    await session.execute(text("UPDATE scenario SET name = '改名了' WHERE id = 'd300-s'"))
    await session.commit()

    r = await _links(client, h, pid, plan["id"], subject_type="scenario")
    assert r.status_code == 200, r.text
    assert r.json()["items"][0]["subject_name"] == "下单主流程"


async def test_unknown_subject_type_is_422_not_empty_page(client, session, make_user) -> None:
    h = await _admin(make_user, "d30003")
    """词表外的值 422（带原值与词表说明），**不是**一张 200 的空表。

    空表在界面上是「这一类还没挂用例」；调用方拼错一个词就得到同一屏，等于把错误
    伪装成事实。details.subject_type 回原值，便于调用方自证拼错。
    """
    pid = await _proj(client, h, "D300 拒收")
    plan = await _plan(client, h, pid, "计划C")
    await _seed_five(client, h, session, pid, plan["id"])

    for bad in ("nonsense", "inline", "api_definition", ""):
        r = await _links(client, h, pid, plan["id"], subject_type=bad)
        assert r.status_code == 422, f"{bad!r} 应 422，实际 {r.status_code}: {r.text}"
        err = r.json()
        assert err["code"] == "validation_failed", err
        assert err["details"]["subject_type"] == bad
        assert "functional_case" in err["message"], "422 要把可用词表说出来（调用方不必翻文档）"


async def test_order_is_unchanged_by_filter(client, session, make_user) -> None:
    h = await _admin(make_user, "d30004")
    """过滤只缩分母，不改排序：sort_order → seq → id 三段序在子集里逐位成立。

    造法：三条 scenario 的 sort_order 故意倒着给（30/10/20），过滤后必须按 10/20/30 出，
    而不是插入序（o1/o2/o3）或 id 序。
    """
    pid = await _proj(client, h, "D300 序")
    plan = await _plan(client, h, pid, "计划D")
    for sid in ("d300-o1", "d300-o2", "d300-o3"):
        await _seed_subject(session, "scenario", pid, row_id=sid, name="场景" + sid)
        await _link(client, h, pid, plan["id"], "scenario", sid)
    # sort_order 的正常写入方是「整批重排」，这里直插造事实（读侧才是本刀的靶）。
    for order, sid in ((30, "d300-o1"), (10, "d300-o2"), (20, "d300-o3")):
        await session.execute(
            text("UPDATE plan_case_link SET sort_order = :o WHERE subject_id = :s"),
            {"o": order, "s": sid},
        )
    await session.commit()

    r = await _links(client, h, pid, plan["id"], subject_type="scenario")
    assert r.status_code == 200, r.text
    body = r.json()
    assert [i["subject_id"] for i in body["items"]] == ["d300-o2", "d300-o3", "d300-o1"], \
        "过滤后的顺序变了 = 过滤夹带了重排（分页脚与拖拽序会各说各话）"
    assert body["total"] == 3


async def test_filter_stacks_with_paging(client, session, make_user) -> None:
    h = await _admin(make_user, "d30005")
    """过滤 + 分页叠加：size=1 时第 2 页是过滤后的第 2 条，total 恒为过滤后的全集。"""
    pid = await _proj(client, h, "D300 分页")
    plan = await _plan(client, h, pid, "计划E")
    for i, sid in enumerate(("d300-p1", "d300-p2", "d300-p3"), start=1):
        await _seed_subject(session, "api_case", pid, row_id=sid, name=f"接口{i}", num=i)
        await _link(client, h, pid, plan["id"], "api_case", sid)
    # 再挂一条别的类型，确保过滤真的在缩分母
    await _seed_subject(session, "ui_case", pid, row_id="d300-p4", name="UI1", num=4)
    await _link(client, h, pid, plan["id"], "ui_case", "d300-p4")

    p1 = await _links(client, h, pid, plan["id"], subject_type="api_case", size=1, current=1)
    p2 = await _links(client, h, pid, plan["id"], subject_type="api_case", size=1, current=2)
    assert p1.status_code == 200 and p2.status_code == 200
    assert p1.json()["total"] == 3, "total 必须是过滤后的全集（3 条接口），不是 4"
    assert p2.json()["total"] == 3
    assert p1.json()["items"][0]["subject_id"] != p2.json()["items"][0]["subject_id"]
    assert {p1.json()["items"][0]["subject_type"],
            p2.json()["items"][0]["subject_type"]} == {"api_case"}

    # 越界页：空 items + 真 total（D47-b 口径在过滤下同样成立）
    p9 = await _links(client, h, pid, plan["id"], subject_type="api_case", size=1, current=9)
    assert p9.json()["items"] == [] and p9.json()["total"] == 3


async def test_plan_gate_runs_before_word_list(client, session, make_user) -> None:
    h = await _admin(make_user, "d30006")
    """先判计划再判词表：跨项目的 plan_id + 假 subject_type → 404（不借 422 泄露存在性）。"""
    pid = await _proj(client, h, "D300 甲")
    plan = await _plan(client, h, pid, "甲计划")
    other_pid = await _proj(client, h, "D300 乙")

    r = await _links(client, h, other_pid, plan["id"], subject_type="nonsense")
    assert r.status_code == 404, r.text
    assert r.json()["code"] == "not_found"
