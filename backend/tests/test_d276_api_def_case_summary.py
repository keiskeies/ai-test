"""D276 接口列表的用例规模批量投影：一页一次算「用例数/执行结果/通过率」。

钉五条：
① 聚合口径：有失败用例 → failed（历史失败不被后一次通过抹掉）；全过 → passed；
   部分执行且全过 → partial；无用例/未执行 → none；
② 回收站的用例不算规模（case_count 只数正常用例）；
③ 只回仍存在的接口（页面上被删的行画「—」，不回编造的 0）；
④ 出参补上 created_at（列表「创建时间」列的真相）；
⑤ D325：误报自成一种聚合态 fake_error——既不冒充通过/失败，也不把跑过的回落成 none、
   不把跑全的谎报成 partial（`_TERMINAL` widening 时我自己造出来的洞）。
"""
from __future__ import annotations

from app.modules.api_test.models import ApiCase
from app.modules.execution.models import RunRecord

_BASE = "/api/v1"


async def _setup(client, make_user, tag: str):
    _, h = await make_user("apib" + tag)
    pid = (await client.post(_BASE + "/projects", json={"name": "pi" + tag},
                             headers=h)).json()["id"]

    async def mk_def(name: str) -> str:
        r = await client.post(_BASE + "/api-definitions", json={
            "project_id": pid, "name": name, "method": "GET", "path": "/" + name,
        }, headers=h)
        assert r.status_code == 201, r.text
        return r.json()["id"]

    return h, pid, mk_def


async def _case(session, pid: str, def_id: str, name: str, status: str = "normal") -> str:
    case = ApiCase(id="c-" + name, project_id=pid, definition_id=def_id, name=name,
                   status=status)
    session.add(case)
    await session.commit()
    return case.id


async def _run(session, pid: str, case_id: str, status: str) -> None:
    session.add(RunRecord(project_id=pid, subject_type="api_case", subject_id=case_id,
                          subject_name="r", trigger="manual", status=status))
    await session.commit()


async def _batch(client, h, pid: str, ids: list[str]):
    return await client.post(_BASE + "/api-def-case-summary-batch",
                             json={"project_id": pid, "definition_ids": ids}, headers=h)


async def test_registry_and_created_at_out(client, make_user) -> None:
    from app.core.registry import REGISTRY

    spec = REGISTRY.get("api_def_case_summary_batch")
    assert spec is not None and spec.perm == "api:def:read"

    h, pid, mk = await _setup(client, make_user, "A")
    did = await mk("创建时间")
    rows = (await client.get(_BASE + "/api-definitions?project_id=" + pid + "&size=50",
                             headers=h)).json()["items"]
    row = next(x for x in rows if x["id"] == did)
    assert row["created_at"]  # D276 新出参：不是 null


async def test_aggregate_result_and_rate(client, make_user, session) -> None:
    h, pid, mk = await _setup(client, make_user, "B")
    d1 = await mk("多用例")
    d2 = await mk("空接口")
    d3 = await mk("全过")
    c1 = await _case(session, pid, d1, "c1")
    c2 = await _case(session, pid, d1, "c2")
    c3 = await _case(session, pid, d3, "c3")
    await _case(session, pid, d1, "回收的", status="recycled")
    await _run(session, pid, c1, "passed")
    await _run(session, pid, c2, "failed")
    await _run(session, pid, c2, "passed")  # 历史失败不被后一次通过抹掉
    await _run(session, pid, c3, "passed")

    r = await _batch(client, h, pid, [d1, d2, d3, "no-such-def"])
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["total"] == 3  # 不存在的 id 不回摘要
    got = {x["definition_id"]: x for x in body["items"]}

    assert got[d1]["case_count"] == 2  # 回收用例不算
    assert got[d1]["executed"] == 2 and got[d1]["passed"] == 1 and got[d1]["failed"] == 1
    assert got[d1]["result"] == "failed"
    assert got[d1]["case_pass_rate"] == 0.5
    assert got[d2]["case_count"] == 0 and got[d2]["result"] == "none"
    assert got[d2]["case_pass_rate"] == 0.0
    assert got[d3]["result"] == "passed" and got[d3]["case_pass_rate"] == 1.0


async def test_partial_and_running(client, make_user, session) -> None:
    h, pid, mk = await _setup(client, make_user, "C")
    d = await mk("部分")
    c1 = await _case(session, pid, d, "p1")
    await _case(session, pid, d, "p2")
    await _run(session, pid, c1, "passed")
    got = {x["definition_id"]: x for x in (await _batch(client, h, pid, [d])).json()["items"]}
    assert got[d]["result"] == "partial" and got[d]["case_pass_rate"] == 0.5

    await _run(session, pid, c1, "running")
    got = {x["definition_id"]: x for x in (await _batch(client, h, pid, [d])).json()["items"]}
    # 有执行中且无失败 → running（即便有历史通过，也不谎报 passed）
    assert got[d]["result"] == "running" and got[d]["executed"] == 1


async def test_other_project_is_scoped(client, make_user) -> None:
    h, pid, mk = await _setup(client, make_user, "D")
    d = await mk("本项")
    other = (await client.post(_BASE + "/projects", json={"name": "pD2"},
                                headers=h)).json()["id"]
    body = (await _batch(client, h, other, [d])).json()
    assert body["items"] == [] and body["total"] == 0


async def test_d325_fake_error_is_its_own_result(client, make_user, session) -> None:
    """D325：误报既不是失败也不是通过，聚合态要说得出「跑过且全是已知问题」。

    这条腿钉的是我加 `_TERMINAL += fake_error` 时自己造出来的洞：fake_error 进了
    terminal 但不进 _FAILING、也不计 passed，于是 executed=1 却 passed=failed=0。
    原来的 if-else 链会一路掉到 `else: "none"` —— 跑过的用例在列表上变回「未执行」。
    """
    h, pid, mk = await _setup(client, make_user, "E")
    d = await mk("全误报")
    c1 = await _case(session, pid, d, "e1")
    await _run(session, pid, c1, "fake_error")

    got = {x["definition_id"]: x for x in (await _batch(client, h, pid, [d])).json()["items"]}
    assert got[d]["executed"] == 1
    assert got[d]["passed"] == 0 and got[d]["failed"] == 0  # 误报不冒充通过，也不冒充失败
    assert got[d]["case_pass_rate"] == 0.0  # 分子里没有误报
    assert got[d]["result"] == "fake_error"  # 不是 none（跑过）、不是 partial（没跑全）

    # 真失败永远压过误报：加一条 failed 后聚合回到 failed，误报不给真实故障免单
    await _run(session, pid, c1, "failed")
    got = {x["definition_id"]: x for x in (await _batch(client, h, pid, [d])).json()["items"]}
    assert got[d]["result"] == "failed" and got[d]["failed"] == 1


async def test_d325_fake_error_does_not_suppress_a_real_pass(
    client, make_user, session,
) -> None:
    """D325 反向腿：误报也不该把真通过拽成 fake_error。

    钉的是「passed 这条腿怎么算」。我在 `_TERMINAL` 里加 fake_error 时顺手把
    `not (sts & _FAILING)` 改成过 `"passed" in sts`——那会让「先失败后通过」的用例
    同时进 failed 和 passed（test_aggregate_result_and_rate 当场抓红）。这里的
    passed+误报 组合钉住另一半：有真通过且没真失败，就还是 passed。
    """
    h, pid, mk = await _setup(client, make_user, "G")
    d = await mk("一过一误报同用例")
    c1 = await _case(session, pid, d, "h1")
    await _run(session, pid, c1, "fake_error")
    await _run(session, pid, c1, "passed")

    got = {x["definition_id"]: x for x in (await _batch(client, h, pid, [d])).json()["items"]}
    assert got[d]["executed"] == 1 and got[d]["passed"] == 1 and got[d]["failed"] == 0
    assert got[d]["case_pass_rate"] == 1.0
    assert got[d]["result"] == "passed"


async def test_d325_partial_requires_unexecuted_not_fake_error(
    client, make_user, session,
) -> None:
    """D325：跑完了但有误报 ≠ 「部分执行」——那条文案说的是「还有一条没跑」。

    同一个 fixture 里先取 partial 的正对照（留一条真没跑），再补上最后一条的误报把
    executed 推满：此时「部分」不再成立，也不该谎报 passed，只能是 fake_error。
    两段共用 fixture，保证 partial 那条腿不是恒绿的死分支。
    """
    h, pid, mk = await _setup(client, make_user, "F")
    d = await mk("一过一误报一未跑")
    c1 = await _case(session, pid, d, "g1")
    c2 = await _case(session, pid, d, "g2")
    c3 = await _case(session, pid, d, "g3")
    await _run(session, pid, c1, "passed")
    await _run(session, pid, c2, "fake_error")

    got = {x["definition_id"]: x for x in (await _batch(client, h, pid, [d])).json()["items"]}
    assert got[d]["case_count"] == 3 and got[d]["executed"] == 2
    assert got[d]["passed"] == 1 and got[d]["failed"] == 0
    assert got[d]["case_pass_rate"] == 1 / 3  # 误报不进分子，分母仍是全部用例
    assert got[d]["result"] == "partial"  # 正对照：真有一条没跑 → 才配叫「部分执行」

    await _run(session, pid, c3, "fake_error")
    got = {x["definition_id"]: x for x in (await _batch(client, h, pid, [d])).json()["items"]}
    assert got[d]["executed"] == 3  # executed == case_count ⇒ 没有「部分」可言
    assert got[d]["passed"] == 1  # 但也不是全过
    assert got[d]["result"] == "fake_error"
