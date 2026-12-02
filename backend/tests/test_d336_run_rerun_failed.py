"""D336 判据刀（审计 A7′）：只重跑失败步骤 = 单步重跑的批处理腿。

钉的六件事，每件都对应一条「只有这段会怎样」：

① **取集口径**：只有 fold 后是 fail/error 的**顶层**步骤进重跑集。skip（fail_fast 挡下的）
   只报数不重跑、fake_error（D325 裁的「这次不追究」）与 cancelled 都不重跑。
   这条是整份服务的全部新语义——写错就是「该重的没重、不该重的重了」，而两种都不会报错。
② **与报告面同源**：同一个 run，report_get 给某个节点什么状态，本服务就必须按同一个状态
   决定重不重跑。两处口径分叉的表现是「报告页明明显示通过，点重跑却把它拖进来」，
   这是最难查的矛盾（§131 记的裁定②）。所以有一条拿 report_get 当参照的对表。
③ **重建失败的步骤不静默丢条**：run_single_step 在建 run 之前就挡（T9 不留孤儿 run），
   所以响应必须能表达「这一步没出生」，且库里 RunRecord 条数一字不动。
④ **非场景报告如实 422**：ui/adb 的 summary_graph 是各域手写的单节点、没有 ref，
   引擎重建不出来。422 而不是先建一个注定 error 的子 run——「这条路不存在」≠「这条路跑挂了」。
⑤ **原报告一字不动**：这是与 MS 最实的分歧（MS 在原报告里删旧结果再 merge）。执行记录是
   审计事实（§14），同一份报告两次内容不同等于把结论变成可覆写的草稿。
⑥ **词表不许手抄分叉**：白名单必须是引擎 STATUS 的子集。上游加一种步骤状态时，
   本服务的白名单会静默漏掉它（新状态既不重跑也不报数＝静默吞掉失败步骤）。

「整报告重跑」不在这里，是有意的：`task_rerun`（taskcenter/services.py:249）早已按
subject_type 分派三条真执行路，那才是整跑的唯一出口。本文件因此**不测**整跑，
并在 §131 写下这条裁定。
"""
from __future__ import annotations

from types import SimpleNamespace

import pytest
import pytest_asyncio
from fakeredis import FakeAsyncRedis
from sqlalchemy import func, select

from app.core.eventbus import init_bus
from app.modules.execution.models import RunRecord, RunStepResult

_BASE = "/api/v1"


@pytest_asyncio.fixture()
def fake_bus():
    return init_bus(client=FakeAsyncRedis(decode_responses=True))


@pytest.fixture(autouse=True)
def _boot_registry():
    from app.main import create_app

    create_app()


def _node(key: str, kind: str = "set_var", **extra) -> dict:
    n = {"key": key, "kind": kind, "name": key, "ref": None,
         "config": {"vars": {"k": key}}, "children": []}
    n.update(extra)
    return n


def _sg(*keys: str) -> dict:
    return {"version": 1, "nodes": [_node(k) for k in keys]}


async def _mk_report(session, pid: str, rid: str, *, subject_type: str = "scenario",
                     graph: dict | None = None, status: str = "failed",
                     steps: list[tuple[str, int, str, dict | None]] | None = None,
                     **kw) -> str:
    """造一份「报告」：summary_graph + 步骤明细行，形状与 run_graph 落库的一致。

    步骤四元组是 (step_key, row_no, status, vars_snapshot)。直造而不真跑：这一轮要钉的是
    **取集口径**，真跑一次只能给出一种状态组合，而口径要的是六种状态同时在场。
    vars_snapshot 给 {} 是「有快照且为空」＝合法，只有 None 才是「没写过」（snapshot_missing）。
    """
    rec = RunRecord(id=rid, project_id=pid, subject_type=subject_type,
                    subject_id="sc-d336", subject_name="D336来源报告", trigger="manual",
                    status=status, summary_graph=graph if graph is not None else _sg(), **kw)
    session.add(rec)
    await session.flush()
    for key, row_no, st, snap in steps or []:
        session.add(RunStepResult(run_id=rid, step_key=key, row_no=row_no,
                                  kind="set_var", status=st, vars_snapshot=snap))
    await session.commit()
    return rid


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _rerun_failed(client, h, pid: str, rid: str):
    return await client.post(f"{_BASE}/runs/{rid}/rerun-failed",
                             json={"project_id": pid}, headers=h)


# —— ① + ③(正向) + ⑤：六种状态同时在场，只有 fail/error 被重跑 ——————————


async def test_reruns_only_fail_and_error_top_level_steps(
    session, client, make_user, fake_bus
) -> None:
    u, h = await make_user("d336a", admin=True)
    pid = await _proj(client, h, "D336批处理")
    keys = ["ok", "bad", "boom", "skipme", "fake", "gone"]
    rid = await _mk_report(
        session, pid, "d336-src", graph=_sg(*keys),
        steps=[("ok", 0, "pass", {}), ("bad", 0, "fail", {}), ("boom", 0, "error", {}),
               ("skipme", 0, "skip", {}), ("fake", 0, "fake_error", {}),
               ("gone", 0, "cancelled", {})],
        stats={"total": 6, "pass": 1, "fail": 1, "error": 1, "skip": 1,
               "cancelled": 1, "fake_error": 1})
    src_rows_before = await session.scalar(
        select(func.count()).select_from(RunStepResult).where(RunStepResult.run_id == rid))
    runs_before = await session.scalar(select(func.count()).select_from(RunRecord))

    r = await _rerun_failed(client, h, pid, rid)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["rerun_of"] == rid
    # 顺序＝图的执行顺序（不排序不分组）：拿两份报告逐步对的时候这个顺序就是可用性
    assert [c["step_key"] for c in body["runs"]] == ["bad", "boom"], body["runs"]
    assert all(c["run_id"] and c["status"] == "passed" for c in body["runs"]), body["runs"]
    assert body["status"] == "passed", body
    # skip 只报数不重跑（裁定③）；fake_error/cancelled 连数都不报——它们是「有结论」不是「没跑」
    assert body["not_rerun_skipped"] == 1, body
    for c in body["runs"]:
        child = await session.get(RunRecord, c["run_id"])
        assert child is not None
        assert child.stats["rerun_of"] == rid and child.stats["rerun_step"] == c["step_key"]
        assert child.summary_graph["rerun_of"] == rid
        assert child.subject_type == "scenario"

    # ⑤ 原报告一字不动：状态、stats、明细条数、且绝不被写上 rerun_of
    src = await session.get(RunRecord, rid)
    await session.refresh(src)
    assert src.status == "failed", src.status
    assert "rerun_of" not in (src.stats or {}), src.stats
    assert src.stats["total"] == 6
    after_rows = await session.scalar(
        select(func.count()).select_from(RunStepResult).where(RunStepResult.run_id == rid))
    assert after_rows == src_rows_before
    # 只有两条子 run 出生（skip/fake_error/cancelled 三步一条都不许多）
    runs_after = await session.scalar(select(func.count()).select_from(RunRecord))
    assert runs_after == runs_before + 2, (runs_before, runs_after)


# —— ① 的反面：没有失败步就没什么可重跑 ——————————————————


async def test_nothing_to_rerun_when_no_step_failed(
    session, client, make_user, fake_bus
) -> None:
    u, h = await make_user("d336b", admin=True)
    pid = await _proj(client, h, "D336无可重跑")
    # 全 pass + 一条 skip + 一条 fake_error：一份「已经没什么可追」的报告
    rid = await _mk_report(
        session, pid, "d336-clean", graph=_sg("a", "b", "c"), status="fake_error",
        steps=[("a", 0, "pass", {}), ("b", 0, "skip", {}), ("c", 0, "fake_error", {})])
    before = await session.scalar(select(func.count()).select_from(RunRecord))
    r = await _rerun_failed(client, h, pid, rid)
    assert r.status_code == 409 and r.json()["code"] == "nothing_to_rerun", r.text
    assert r.json()["details"] == {"run_id": rid}
    # 409 而不是 200+空数组：空数组会被前端念成「重跑成功」
    assert await session.scalar(
        select(func.count()).select_from(RunRecord)) == before


# —— ②：折叠口径与 report_get 对表（两处口径分叉＝最难查的矛盾） ——————


def _row(key: str, row_no: int, status: str) -> SimpleNamespace:
    return SimpleNamespace(step_key=key, row_no=row_no, status=status)


def test_fold_matches_the_report_face() -> None:
    """`_rerun_failed_targets` 的节点状态必须与 report_get 的折叠逐节点一致。

    三种形状都要覆盖：有 row_no=0 基行（基行赢）、只有展开行（全 pass→pass，否则首个非 pass）、
    图上有节点但零明细（没执行过＝既不重跑也不报 skip）。第三种是 report_get 走
    `row_statuses[0]` 兜底、我这里返回 None 的那一处——它的后果是「不重跑」，两边同向。
    """
    from app.modules.scenario.services import _rerun_failed_targets

    sg = _sg("base", "expanded", "empty")
    rows = [_row("base", 0, "pass"), _row("base", 1, "fail"),        # 基行赢 → pass
            _row("expanded", 1, "pass"), _row("expanded", 2, "fail"),  # 无基行 → fail
            _row("expanded", 3, "skip")]
    targets, skipped = _rerun_failed_targets(sg, rows)
    assert targets == ["expanded"], targets
    assert skipped == 0, skipped

    # 展开行里首个非 pass 是 fail（不是 skip）——顺序变了判定就变，所以喂表顺序也要与报告面一致
    targets2, _ = _rerun_failed_targets(sg, [_row("expanded", 1, "fail"),
                                             _row("expanded", 2, "pass")])
    assert targets2 == ["expanded"]
    # 全展开行 pass → 节点 pass（数据集 3/3 的那种），不重跑
    targets3, _ = _rerun_failed_targets(sg, [_row("expanded", 1, "pass"),
                                             _row("expanded", 2, "pass")])
    assert targets3 == []
    # 容器子步不单独进集：iter_nodes 给子节点的 parent_key 非空
    child_sg = {"version": 1, "nodes": [dict(_node("lp"), kind="loop", children=[
        _node("inner")])]}
    assert _rerun_failed_targets(child_sg, [_row("lp", 0, "fail"),
                                            _row("inner", 0, "fail")])[0] == ["lp"]
    # 空图/畸形图不炸（summary_graph 为 NULL 的老 run）
    assert _rerun_failed_targets(None, rows) == ([], 0)


async def test_target_set_agrees_with_report_get_endpoint(
    session, client, make_user, fake_bus
) -> None:
    """同一个 run 过两道门：report_get 标 fail/error 的节点集合 == 本服务的重跑集。

    这道对表是跨面门（读面 vs 写面），所以它要一条「正对照」：如果报告面根本没解析出节点，
    两边都是空集，断言就会永绿。故先断言报告面确实交出了预期的节点状态表。

    第二版改动（变异 B2 逼出来的）：服务侧改走 **HTTP 出口**，不再自己 copy 一条查询去调纯函数。
    先前那种写法只证了「纯函数 + 我这条查询」的口径，`run_rerun_failed` 里那句
    `.order_by(step_key, row_no)` 从头到尾没被任何断言喂过——把它删掉全绿（变异实测）。
    而顺序不是摆设：节点 d 只有展开行 row1=skip / row2=fail，「取首个非 pass」按升序得 skip
    （不重跑），按插入序得 fail（重跑）。所以喂给规则的**那张表的顺序**也在承诺里，
    这枚节点就是专门用来让顺序变化现形的（row 2 先插、row 1 后插，插入序与升序刻意相反）。
    """
    u, h = await make_user("d336c", admin=True)
    pid = await _proj(client, h, "D336口径对表")
    keys = ["p", "f", "s", "e", "x", "d"]
    rid = await _mk_report(
        session, pid, "d336-parity", graph=_sg(*keys),
        steps=[("p", 0, "pass", {}), ("f", 0, "fail", {}), ("s", 0, "skip", {}),
               ("e", 0, "error", {}), ("x", 1, "pass", {}), ("x", 2, "pass", {}),
               ("d", 2, "fail", {}), ("d", 1, "skip", {})])  # d 故意倒序入库

    rep = await client.get(f"{_BASE}/reports/{rid}", params={"project_id": pid}, headers=h)
    assert rep.status_code == 200, rep.text
    by_key = {s["step_key"]: s["status"] for s in rep.json()["steps"]}
    assert by_key == {"p": "pass", "f": "fail", "s": "skip", "e": "error",
                      "x": "pass", "d": "skip"}, by_key  # 正对照：报告面逐节点给出预期状态
    # d 的正对照本身：折叠按 row_no 升序取首个非 pass ⇒ 是 skip 而不是 fail
    assert by_key["d"] == "skip", "报告面这条不成立，下面那句对表就是在比两个错答案"

    r = await _rerun_failed(client, h, pid, rid)
    assert r.status_code == 200, r.text
    body = r.json()
    should_rerun = [k for k in keys if by_key[k] in ("fail", "error")]
    assert [c["step_key"] for c in body["runs"]] == should_rerun, (body["runs"], should_rerun)
    # skip 的计数同样两边对表：s 是显式 skip，d 是「展开行折叠出来」的 skip
    assert body["not_rerun_skipped"] == sum(1 for k in keys if by_key[k] == "skip"), body


# —— ③：重建不出来的步骤——占位但不静默，且不生孤儿 run ——————


async def test_unreconstructible_step_yields_no_run_but_stays_listed(
    session, client, make_user, fake_bus
) -> None:
    u, h = await make_user("d336d", admin=True)
    pid = await _proj(client, h, "D336重建失败")
    # b 有快照可重建，c 的 vars_snapshot 是 NULL（旧数据/写入缺失）→ snapshot_missing
    rid = await _mk_report(
        session, pid, "d336-part", graph=_sg("b", "c"),
        steps=[("b", 0, "fail", {}), ("c", 0, "fail", None)])
    before = await session.scalar(select(func.count()).select_from(RunRecord))

    r = await _rerun_failed(client, h, pid, rid)
    assert r.status_code == 200, r.text  # 部分成功不是整批失败：200 + 逐条分账
    body = r.json()
    assert [c["step_key"] for c in body["runs"]] == ["b", "c"], body
    assert body["runs"][0]["run_id"] and body["runs"][0]["status"] == "passed"
    assert body["runs"][1]["run_id"] is None
    assert body["runs"][1]["status"] == "snapshot_missing", body["runs"][1]
    assert body["status"] == "failed", body  # 有一条没跑成就不是 passed（假绿）
    # T9 规矩：run_single_step 在建 run 之前挡，所以只多出一条（b），c 一条都不许多
    assert await session.scalar(
        select(func.count()).select_from(RunRecord)) == before + 1


# —— ③b：出生了但这次还是没过 ≠ 没出生（`ok` 那两个合取项要各自能红） ————


async def test_child_run_that_fails_again_is_not_reported_as_passed(
    session, client, make_user, fake_bus
) -> None:
    """整份结论的两句判据分开钉：`run_id is not None`（出生）与 `status == "passed"`（过了）。

    上面那条 ③ 只有「没出生」这一种坏消息，把合取里任一句删掉都还是红；但反过来，
    只留 `run_id is not None`（把「过了」那句删掉）在那条里也不红——两步都出生了。
    所以这里造第二种形状：**出生了、跑完了、结论是 error**。assert 步在没有前置响应时
    必然 error（handlers.h_assert:851），不需要 transport，也不会因环境漂移。
    于是「重跑成功」在 UI 上只会出现在每一步都真过了的时候，而不是「都跑了一遍」。
    """
    u, h = await make_user("d336h", admin=True)
    pid = await _proj(client, h, "D336重跑又败")
    graph = {"version": 1, "nodes": [
        _node("b"),
        dict(_node("a", kind="assert", config={"assertions": [
            {"type": "status_code", "expected": 200}]}), kind="assert"),
    ]}
    rid = await _mk_report(
        session, pid, "d336-again", graph=graph,
        steps=[("b", 0, "fail", {}), ("a", 0, "fail", {})])
    before = await session.scalar(select(func.count()).select_from(RunRecord))

    r = await _rerun_failed(client, h, pid, rid)
    assert r.status_code == 200, r.text
    body = r.json()
    by_key = {c["step_key"]: c for c in body["runs"]}
    assert by_key["b"]["run_id"] and by_key["b"]["status"] == "passed", by_key["b"]
    # a 这次真的出生了（有 run_id），但结论是 error：这两种"坏"必须能分开表达
    assert by_key["a"]["run_id"], by_key["a"]
    assert by_key["a"]["status"] == "error", by_key["a"]
    assert body["status"] == "failed", body
    # 两条子 run 都落了库（一条 passed 一条 error），原报告仍一字不动
    assert await session.scalar(
        select(func.count()).select_from(RunRecord)) == before + 2
    src = await session.get(RunRecord, rid)
    await session.refresh(src)
    assert src.status == "failed" and "rerun_of" not in (src.stats or {})


# —— ④：非场景报告如实 422，且挡在任何 run 出生之前 ——————


async def test_non_scenario_report_is_rejected_honestly(
    session, client, make_user, fake_bus
) -> None:
    u, h = await make_user("d336e", admin=True)
    pid = await _proj(client, h, "D336非场景")
    rid = await _mk_report(session, pid, "d336-ui", subject_type="ui_case",
                           graph={"version": 1, "edges": [], "nodes": [{
                               "key": "case", "kind": "ui_case", "name": "UI 用例",
                               "config": {}, "result": {"status": "fail", "message": "x"}}]},
                           steps=[("case", 0, "fail", {})])
    before = await session.scalar(select(func.count()).select_from(RunRecord))
    r = await _rerun_failed(client, h, pid, rid)
    assert r.status_code == 422 and r.json()["code"] == "rerun_unsupported", r.text
    assert r.json()["details"] == {"subject_type": "ui_case"}
    assert "任务中心" in r.json()["message"], "指路要写在话里，否则用户只会反复点同一个钮"
    assert await session.scalar(
        select(func.count()).select_from(RunRecord)) == before


# —— 跨项目 / 不存在 ——————————————————————————


async def test_cross_project_and_missing_run_are_404(
    session, client, make_user, fake_bus
) -> None:
    u, h = await make_user("d336f", admin=True)
    pid_a = await _proj(client, h, "D336A")
    pid_b = await _proj(client, h, "D336B")
    rid = await _mk_report(session, pid_a, "d336-cross", graph=_sg("b"),
                           steps=[("b", 0, "fail", {})])
    # 拿着 B 的项目 id 问 A 的 run：与「不存在」同响应，不泄露存在性
    r = await _rerun_failed(client, h, pid_b, rid)
    assert r.status_code == 404 and r.json()["code"] == "not_found", r.text
    assert (await _rerun_failed(client, h, pid_a, "no-such-run")).status_code == 404


# —— ⑥：白名单不许与引擎词表分叉 ——————————————————


def test_rerun_whitelist_stays_a_subset_of_the_engine_vocabulary() -> None:
    """fail/error 是白名单（不是黑名单），所以上游加状态时它会静默漏。

    引擎词表 STATUS 加第 7 种步骤状态时，本服务的白名单既不重跑也不报数＝吞掉失败步骤。
    这条门把「漏了哪一种」变成必答：白名单 ∪ 不算失败的 ∪ cancelled 必须正好铺满词表。
    """
    from app.modules.scenario.engine.handlers import STATUS
    from app.modules.scenario.services import _RERUN_RERUNNABLE
    from app.shared.fake_error import STEP_NOT_FAILING

    assert set(_RERUN_RERUNNABLE) <= set(STATUS), _RERUN_RERUNNABLE
    accounted = set(_RERUN_RERUNNABLE) | set(STEP_NOT_FAILING) | {"cancelled"}
    assert accounted == set(STATUS), (
        "步骤词表长了/少了，而重跑白名单没跟上：差集 "
        + str(sorted(accounted ^ set(STATUS))) + "。加状态时必须裁定它算不算「该重跑」。")
    # skip/fake_error 不在白名单：D325 的裁定与 fail_fast 的语义都靠这一句兜住
    assert set(STEP_NOT_FAILING) & set(_RERUN_RERUNNABLE) == set()


# —— 权限门：与单步重跑同一把钥匙 ——————————————————


async def test_same_key_as_the_single_step_leg(
    session, client, make_user, fake_bus
) -> None:
    """READONLY 无 scenario:run → 403 且指名这把钥匙。

    批处理腿若比单步腿松（比如改成 scenario:read），这里先红：同一条 run 的两种写操作
    不能一个要执行位、一个只要读位。完整四角色对表在 test_permission_matrix 的
    run_rerun_failed 行，这里只钉「钥匙是 scenario:run」这一句。
    """
    boss, hb = await make_user("d336g", admin=True)
    ro, hr = await make_user("d336g2")
    pid = await _proj(client, hb, "D336权限")
    r = await client.put(f"{_BASE}/projects/{pid}/members/{ro.id}",
                         json={"role_code": "READONLY"}, headers=hb)
    assert r.status_code == 200, r.text
    rid = await _mk_report(session, pid, "d336-perm", graph=_sg("b"),
                           steps=[("b", 0, "fail", {})])
    before = await session.scalar(select(func.count()).select_from(RunRecord))
    deny = await _rerun_failed(client, hr, pid, rid)
    assert deny.status_code == 403, deny.text
    assert deny.json()["details"] == {"perm": "scenario:run"}, deny.json()
    assert await session.scalar(
        select(func.count()).select_from(RunRecord)) == before


# —— 服务登记事实：整跑不在这里 ——————————————————


def test_whole_run_rerun_still_lives_only_in_task_center() -> None:
    """scenario 域不许长出第二条整跑出口（裁定见 §131）。

    钉的是注册表里**有没有**这条服务，不是源码里有没有某个词（记忆第 25 条：能被解释性
    注释正当引入的 token 不许用「不许出现」来钉）。task_rerun 那条腿另有
    test_d196_taskcenter 覆盖，这里只保证不会出现第二个入口。
    """
    from app.core.registry import REGISTRY

    assert REGISTRY.get("run_rerun_failed") is not None
    assert REGISTRY.get("task_rerun") is not None, "整跑出口不在了——那条腿才是整跑的家"
    for name in ("run_rerun", "run_rerun_all", "scenario_rerun"):
        assert REGISTRY.get(name) is None, "scenario 域长出了整跑出口：" + name
