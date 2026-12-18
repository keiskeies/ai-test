"""D362：调试期的 run 不算计划的「已执行」（取证与裁定见台账 §174.17）。

钉的契约（一条判断一条用例）：

1. **debug 单独存在 ⇒ 计划纹丝不动**（not_started）：调试腿落的
   `subject_type`/`subject_id` 与真执行**同一对键**，所以少了 trigger 谓词时，
   一次调试点击就让 `terminal > 0` 成立 ⇒ 用例在计划里显示「已执行」。
2. **manual 照常算数**（阳性对照）：证明那条谓词不是把整张表滤空——
   只有第 1 条时「全滤掉」与「滤对了」两种实现都绿（规则 49）。
3. **debug 的失败也进不了结论**：谓词在 WHERE 上、不在某个 `case()` 里，
   所以四个计数器（terminal/failing/inflight/fake）一起不受 debug 影响。
   只给 `executed` 加谓词的实现会在这一条红。
4. **两个读面对同一行给出不同答案**（规则 53 的判据形状）：同一枚 debug run，
   工作台 `runs_7d` 计它（活跃度视角），计划不计它（结论视角）。
   这条同时钉住「工作台侧不许被顺手改成排除 debug」——把它改成排除就会红。
5. **计划域只有一条 run 读腿，且它带谓词**（静态半边）：行为用例照不出
   「后来有人新开了第二条 run_record 读腿却忘了谓词」，只能扫（步 3 判据 9 同法）。

**为什么不加 `include_debug` 开关**：报告页那个开关（`execution/report_services.py`）
是给「我想看过程」的显式动作用的；计划状态只有「结论」一种读法，加开关等于给一条
没有第二读法的事实开第二条路。误伤面已核：计划自身的 run 经 `core/service.py`
`trigger_from_entry` 只会落 `manual`/`schedule`/`agent`，永不为 debug。
"""
from __future__ import annotations

import ast
from pathlib import Path

from app.modules.api_test.models import ApiCase
from app.modules.execution.models import RunRecord
from app.modules.testplan.models import PlanCaseLink

_BASE = "/api/v1"
_TESTPLAN_DIR = Path(__file__).resolve().parents[1] / "app" / "modules" / "testplan"


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _plan(client, h, pid: str, name: str) -> dict:
    r = await client.post(_BASE + "/plans", json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _status(client, h, pid: str, plan_id: str) -> dict:
    r = await client.get(_BASE + f"/plans/{plan_id}/status",
                         params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _wb(client, h, pid: str) -> dict:
    r = await client.get(_BASE + "/workbench-stats", params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _seed_linked_case(session, pid: str, plan_id: str, *, row_id: str,
                            subject_id: str) -> None:
    session.add(ApiCase(id=row_id, project_id=pid, definition_id="seed-def", name="用例" + subject_id))
    session.add(PlanCaseLink(id=row_id + "-lk", project_id=pid, plan_id=plan_id,
                             subject_type="api_case", subject_id=subject_id,
                             subject_name="名" + subject_id))
    await session.commit()


async def _seed_run(session, pid: str, subject_id: str, *, trigger: str,
                    status: str = "passed") -> None:
    """直插 run_record：本刀只读它。trigger 是要钉的那个变量，其余列取真执行的最小形状。"""
    session.add(RunRecord(project_id=pid, subject_type="api_case", subject_id=subject_id,
                          subject_name="r", trigger=trigger, status=status))
    await session.commit()


# ══════════ 1. debug 不算已执行（本体）+ manual 阳性对照 ══════════


async def test_debug_run_alone_leaves_the_plan_not_started(client, session, make_user) -> None:
    """只有 debug run → executed 0、execute_rate 0.0、status not_started。

    谓词被摘掉时这里会是 executed=1 / execute_rate=1.0 / status completed：
    用户在计划上看不到任何一次真执行，却读到「都跑完了」。
    """
    _, hb = await make_user("d362a", admin=True)
    pid = await _proj(client, hb, "D362只调试")
    pl = await _plan(client, hb, pid, "没真跑")
    await _seed_linked_case(session, pid, pl["id"], row_id="d362a-c1", subject_id="d362a-s1")
    await _seed_run(session, pid, "d362a-s1", trigger="debug")
    b = await _status(client, hb, pid, pl["id"])
    assert (b["executed"], b["not_executed"], b["execute_rate"], b["status"]) == \
        (0, 1, 0.0, "not_started"), \
        "一次调试点击被算成计划已执行（`trigger != \"debug\"` 被摘）：" + str(b)


async def test_manual_run_still_counts_after_the_predicate(client, session, make_user) -> None:
    """阳性对照：同一形状换成 manual → executed 1、execute_rate 1.0、status completed。

    缺了这条，「WHERE 写成 trigger == 'debug'」这种全滤掉的实现能骗过上一条。
    """
    _, hb = await make_user("d362b", admin=True)
    pid = await _proj(client, hb, "D362真执行")
    pl = await _plan(client, hb, pid, "真跑了")
    await _seed_linked_case(session, pid, pl["id"], row_id="d362b-c1", subject_id="d362b-s1")
    await _seed_run(session, pid, "d362b-s1", trigger="manual")
    b = await _status(client, hb, pid, pl["id"])
    assert (b["executed"], b["not_executed"], b["execute_rate"], b["status"]) == \
        (1, 0, 1.0, "completed"), "谓词把真执行也滤掉了：" + str(b)


async def test_debug_failure_never_reaches_the_plan_conclusion(client, session, make_user) -> None:
    """debug 的 **failed** 也不许进结论：谓词在 WHERE，四个计数器一起免打扰。

    形状：同一 subject 先一条 debug failed，再一条 manual passed。若谓词只挂在
    「executed」那一个条件计数上，这条 debug failed 会把结论拖成 failed（保守口径把
    非 passed 的终态一律记失败），而它从未作为计划结论跑过。
    """
    _, hb = await make_user("d362c", admin=True)
    pid = await _proj(client, hb, "D362调试失败")
    pl = await _plan(client, hb, pid, "调试红了不算红")
    await _seed_linked_case(session, pid, pl["id"], row_id="d362c-c1", subject_id="d362c-s1")
    await _seed_run(session, pid, "d362c-s1", trigger="debug", status="failed")
    b1 = await _status(client, hb, pid, pl["id"])
    assert (b1["failed"], b1["executed"], b1["status"]) == (0, 0, "not_started"), \
        "debug 的 failed 进了计划结论：" + str(b1)
    await _seed_run(session, pid, "d362c-s1", trigger="manual", status="passed")
    b2 = await _status(client, hb, pid, pl["id"])
    assert (b2["passed"], b2["failed"], b2["pass_rate"]) == (1, 0, 1.0), \
        "同一条 debug failed 在 manual 之后又把结论拖红了：" + str(b2)


# ══════════ 4. 同一行、两个读面、两个答案（口径差分的本体） ══════════


async def test_two_surfaces_read_the_same_debug_run_differently(
    client, session, make_user
) -> None:
    """一枚 debug run：工作台计它（活跃度），计划不计它（结论）。

    这是「同一事实两种读法」的**差分**断言——两侧各自的绝对断言（上面那两条 + 工作台
    既有用例）在任何一侧被单方面改掉时都可能仍全绿，只有「同一份种子给出不同读数」这句
    能同时钉住两个口径。工作台侧将来若被「顺手修成排除 debug」，本例红。
    """
    _, hb = await make_user("d362d", admin=True)
    pid = await _proj(client, hb, "D362两面读")
    pl = await _plan(client, hb, pid, "差分")
    await _seed_linked_case(session, pid, pl["id"], row_id="d362d-c1", subject_id="d362d-s1")
    await _seed_run(session, pid, "d362d-s1", trigger="debug", status="passed")

    plan_body = await _status(client, hb, pid, pl["id"])
    wb_body = await _wb(client, hb, pid)
    assert plan_body["executed"] == 0, "计划侧把 debug 算成已执行了：" + str(plan_body)
    assert wb_body["runs_7d"] == 1, "工作台不再计 debug＝口径被单方面改掉（D362 裁定维持活跃度视角）"
    assert [(r["trigger"], r["status"]) for r in wb_body["recent_runs"]] == [("debug", "passed")]
    # 阳性对照：加一条 manual 后两面读数各自 +1（差分不是「工作台永远多一条」的巧合）
    await _seed_run(session, pid, "d362d-s1", trigger="manual", status="passed")
    assert (await _status(client, hb, pid, pl["id"]))["executed"] == 1
    assert (await _wb(client, hb, pid))["runs_7d"] == 2


# ══════════ 5. 静态半边：一条读腿 + 谓词在场 ══════════


def test_plan_module_has_one_run_read_site_and_it_filters_debug() -> None:
    """扫 AST：计划域只有一条 run_record 读腿，且那条查询的 **WHERE** 里带 debug 谓词。

    为什么不能只靠行为用例：谓词写在唯一那条查询里，将来有人为「最近一次执行」新开
    第二条 run_record 读腿时，新腿不会带上它——行为用例只测老腿，照不出这个洞
    （步 3 判据 9「用了假秩序但碰巧这次对」同族，只能扫）。

    为什么门必须落在 **`.where(...)` 的实参**上而不是「函数体里出现过这串字面量」：
    字面量出现在 `case()` 里时，它只保护挂上的那几个计数器——MUT-2 实测「摘掉 WHERE +
    只挂 terminal」这种写法下 `executed` 依旧正确，只有 `failing` 被 debug 污染。
    字符串包含门对这种写法完全无感，且无法证明四个计数器都被挂上；落 WHERE 是一次管四个。
    """
    files = sorted(_TESTPLAN_DIR.glob("*.py"))
    assert files, "扫描目录错了：" + str(_TESTPLAN_DIR)
    users: dict[str, int] = {}
    for f in files:
        tree = ast.parse(f.read_text(encoding="utf-8-sig"))
        n = 0
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            fname = node.func.id if isinstance(node.func, ast.Name) else None
            if fname != "select":
                continue
            if any(isinstance(x, ast.Name) and x.id == "RUN_RECORD" for x in ast.walk(node)):
                n += 1
        if n:
            users[f.name] = n
    # 计划域读腿分母 5：结论腿 1（_link_results，带 debug 谓词）+ 报告容器腿 4
    # （report_id 域读，debug 从不产 report_id，无需谓词）。select_from(RUN_RECORD) 不计。
    assert users == {"services.py": 5}, \
        "计划域的 run_record 读腿数量变了：" + str(users) + \
        "——新开的那条也必须带 `trigger != \"debug\"`（D362），带不上就别新开。"

    src = (_TESTPLAN_DIR / "services.py").read_text(encoding="utf-8-sig")
    tree = ast.parse(src)
    fn = next((n for n in tree.body
               if isinstance(n, ast.AsyncFunctionDef) and n.name == "_link_results"), None)
    assert fn is not None, "_link_results 不在了：本门要钉的谓词落点必须与实现同名"

    def _is_trigger_not_debug(node: ast.AST) -> bool:
        if not isinstance(node, ast.Compare) or not any(isinstance(o, ast.NotEq) for o in node.ops):
            return False
        path, cur = [], node.left
        while isinstance(cur, ast.Attribute):
            path.append(cur.attr)
            cur = cur.value
        # 期望的左值是 RUN_RECORD.c.trigger（属性链倒过来读）
        return path[:2] == ["trigger", "c"] and isinstance(cur, ast.Name) \
            and cur.id == "RUN_RECORD" \
            and len(node.comparators) == 1 and isinstance(node.comparators[0], ast.Constant) \
            and node.comparators[0].value == "debug"

    wheres = [n for n in ast.walk(fn)
              if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)
              and n.func.attr == "where"]
    assert wheres, "_link_results 里没有 .where(...)：本门没有可钉的对象"
    hits = [a for w in wheres for a in list(w.args) + [kw.value for kw in w.keywords]
            if _is_trigger_not_debug(a)]
    assert hits, (
        "debug 谓词不在 `.where(...)` 的实参里（写进 `case()` 里不算——那样 failing/"
        "inflight/fake 三个计数器仍会被 debug 污染，MUT-2 实测）。D362。"
    )


def test_reflected_run_record_exposes_trigger() -> None:
    """反射表必须带 trigger 列——不带就没有谓词，且对真库的核验（步 3 判据 10）会漏掉它。"""
    from app.modules.testplan.services import RUN_RECORD

    assert "trigger" in {c.name for c in RUN_RECORD.columns}
    # 反向仍成立：时间列一个都不许进反射（判断 1 走 (b) 路，步 3 判据 10 同源）
    assert not ({"started_at", "finished_at"} & {c.name for c in RUN_RECORD.columns})
