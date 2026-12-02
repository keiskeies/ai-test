"""D370：接口定义摘要把「取消过」从「从没跑过」里分出来。

§177.5 第 5 条裁定：cancelled 不许并进 `_TERMINAL`（那样全取消的用例会掉进结论链的
`elif executed → fake_error`，把「没跑成」谎报成「误报」）。所以本刀给它**单独一格**：
计数出参 `cancelled` + 结论链新值 `cancelled`，与 `fake_error` 并列而不复用它；
`executed`/`passed`/`case_pass_rate` 一律不动（cancelled 不算已执行）。

钉四条：
① 全取消（无终态、无执行中）⇒ `result == "cancelled"`（不是 none，更**不是** fake_error），
   `executed == 0`、`cancelled == n`、`case_pass_rate == 0`；
② 取消 + 一条真过 ⇒ `result == "passed"`（通过压过取消），`cancelled` 格照实数 1；
③ 取消 + 一条真失败 ⇒ `result == "failed"`（真故障永远压过取消）；
④ 从没跑过 ⇒ `result == "none"`、`cancelled == 0`（回归：none 仍可达，取消格不误报）。
"""
from __future__ import annotations

from app.modules.api_test.models import ApiCase
from app.modules.execution.models import RunRecord

_BASE = "/api/v1"


async def _setup(client, make_user, tag: str):
    _, h = await make_user("apic" + tag)
    pid = (await client.post(_BASE + "/projects", json={"name": "pc" + tag},
                             headers=h)).json()["id"]

    async def mk_def(name: str) -> str:
        r = await client.post(_BASE + "/api-definitions", json={
            "project_id": pid, "name": name, "method": "GET", "path": "/" + name,
        }, headers=h)
        assert r.status_code == 201, r.text
        return r.json()["id"]

    return h, pid, mk_def


async def _case(session, pid: str, def_id: str, name: str) -> str:
    case = ApiCase(id="c-" + name, project_id=pid, definition_id=def_id, name=name)
    session.add(case)
    await session.commit()
    return case.id


async def _run(session, pid: str, case_id: str, status: str) -> None:
    session.add(RunRecord(project_id=pid, subject_type="api_case", subject_id=case_id,
                          subject_name="r", trigger="manual", status=status))
    await session.commit()


async def _summary(client, h, pid: str, did: str) -> dict:
    r = await client.post(_BASE + "/api-def-case-summary-batch",
                          json={"project_id": pid, "definition_ids": [did]}, headers=h)
    assert r.status_code == 200, r.text
    return {x["definition_id"]: x for x in r.json()["items"]}[did]


async def test_cancelled_only_is_its_own_result_not_fake_error(
    client, make_user, session,
) -> None:
    """① 全取消：结论链落在新值 cancelled，而不是 fake_error / none。

    这是本刀的核心判别：若把 cancelled 误并进 `_TERMINAL`，`executed` 会变成 1、
    结论一路掉到 `elif executed → fake_error`。这里钉 executed 恒 0、result == "cancelled"。
    """
    h, pid, mk = await _setup(client, make_user, "1")
    d = await mk("全取消")
    c1 = await _case(session, pid, d, "x1")
    c2 = await _case(session, pid, d, "x2")
    await _run(session, pid, c1, "cancelled")
    await _run(session, pid, c2, "cancelled")

    got = await _summary(client, h, pid, d)
    assert got["case_count"] == 2
    assert got["cancelled"] == 2
    assert got["executed"] == 0, "cancelled 不进 _TERMINAL ⇒ 不算已执行"
    assert got["passed"] == 0 and got["failed"] == 0
    assert got["case_pass_rate"] == 0.0
    assert got["result"] == "cancelled", (
        f"全取消必须是 cancelled 格（既非 none 也非 fake_error），实际 {got['result']}"
    )


async def test_cancelled_does_not_suppress_a_real_pass(
    client, make_user, session,
) -> None:
    """② 取消 + 真过：通过照算、取消格如实数 1，结论不被 cancelled 拖成 fake_error。

    1 条过 + 1 条取消（case_count=2、executed=1）⇒ 既有 D276 口径判 partial
    （部分执行且已执行的全过）。cancelled 只多一格计数，不能把 partial 演成
    fake_error / none——那条真过仍在 passed 里（case_pass_rate=0.5）。
    """
    h, pid, mk = await _setup(client, make_user, "2")
    d = await mk("一过一取消")
    c1 = await _case(session, pid, d, "p1")
    c2 = await _case(session, pid, d, "p2")
    await _run(session, pid, c1, "passed")
    await _run(session, pid, c2, "cancelled")

    got = await _summary(client, h, pid, d)
    assert got["cancelled"] == 1
    assert got["executed"] == 1  # 只有那条 passed 计入已执行
    assert got["passed"] == 1
    assert got["result"] == "partial", "有一条真过 ⇒ 仍是 partial，不被取消拖成 fake_error/none"
    assert got["case_pass_rate"] == 0.5


async def test_real_failure_wins_over_cancelled(client, make_user, session) -> None:
    """③ 取消 + 真失败：真实故障永远压过取消。"""
    h, pid, mk = await _setup(client, make_user, "3")
    d = await mk("一败一取消")
    c1 = await _case(session, pid, d, "f1")
    c2 = await _case(session, pid, d, "f2")
    await _run(session, pid, c1, "failed")
    await _run(session, pid, c2, "cancelled")

    got = await _summary(client, h, pid, d)
    assert got["cancelled"] == 1
    assert got["failed"] == 1
    assert got["result"] == "failed"


async def test_never_run_stays_none_not_cancelled(client, make_user, session) -> None:
    """④ 从没跑过：none 仍可达，取消格为 0（回归，取消不吞掉 none）。"""
    h, pid, mk = await _setup(client, make_user, "4")
    d = await mk("没跑")
    await _case(session, pid, d, "n1")  # 不写任何 run
    got = await _summary(client, h, pid, d)
    assert got["case_count"] == 1
    assert got["cancelled"] == 0
    assert got["executed"] == 0
    assert got["result"] == "none"
