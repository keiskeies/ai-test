"""D363 判据刀：计划域把「取消过」做成独立计数轴（§177.4 / §181 / §182 判据 A）。

口径本体（一句话）：**取消过 ≠ 从没跑过，但也不等于跑过**。
落到读数上只有三条，全部可反证：

1. 多一格：实时态、批量摘要、报告头与报告详情各多一个 `cancelled` 计数。它**不是**第四个
   结论值——`LINK_RESULTS` 四值由 test_d183_plan_status.py:154 与 web runVocab.test.ts:174
   两头钉死，加第五值要连结论词表一起裁，不是本刀范围。
2. 恒等式**不变**：`total = passed + failed + fake_error + not_executed`（§177.5.2 已裁：
   `cancelled` 是独立观测格，不是恒等式里新的一项）。它也因此**不是 `not_executed` 的子集**——
   一条先取消后重跑成功的关联既进 `executed` 又进 `cancelled`。第 4 用例用「同一条关联
   取消两次 + 另一条取消后重跑成 failed」把这个重叠摆成具体读数（cancelled=3），
   「按关联条数」与「只数未执行」两种错法都会得 2。
3. 两个率**逐字不动**：`executed` 不含 cancelled ⇒ 取消过的关联仍算未执行 ⇒ execute_rate
   不会因「取消了一条」往上涨（§177.4 业主点名要的那件事）。

**为什么明细行 links[] 不加格**：一格的有无要能改变某个结论才值得存，而 cancelled 在
(executed, executing, result) 三问里一律答「否/否/none」——它在明细里说不出任何新话，
只在头部有信息量。反面清单因此继续钉「link 键恰好八键」（复用 D183 那条，本刀另加一条
正向：新格不出现在 link 键集里）。

**为什么不扩 `_link_result` 的签名**：它答的是单链接三问，cancelled 三问全答原值；加一个
进不了输出的形参 = D368 那族「加了形参没落库」的反面教材（看着接了，其实没用）。
取消计数走 `_link_results` 的第 5 个条件计数 → 头部折叠，这条链由第 4/5/6/7 用例逐腿钉。
"""
from __future__ import annotations

import ast
from pathlib import Path

from app.modules.api_test.models import ApiCase
from app.modules.execution.models import RunRecord
from app.modules.testplan.models import PlanCaseLink
from app.modules.testplan.schemas import PlanStatusSummaryOut
from app.modules.testplan.services import (
    CANCELLED_STATUSES,
    FAILING_STATUSES,
    INFLIGHT_STATUSES,
    TERMINAL_STATUSES,
    UNCOUNTED_STATUSES,
)

_BASE = "/api/v1"
_MODULE_DIR = Path(__file__).resolve().parents[1] / "app" / "modules" / "testplan"
_SERVICES = _MODULE_DIR / "services.py"

# 实时态头部的计数格（身份列、两个率、links 之外）——恒等式与「多一格」共用。
_HEAD_COUNTS = ("total", "passed", "failed", "fake_error", "cancelled", "executed",
                "executing", "not_executed")
# 除 cancelled 外全部读数必须逐字相等的键（§177.4 判别用例的分母）
_IDENTICAL_KEYS = ("total", "passed", "failed", "fake_error", "executed", "executing",
                   "not_executed", "pass_rate", "execute_rate", "status")


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _create_plan(client, h, pid: str, name: str) -> dict:
    r = await client.post(_BASE + "/plans", json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


async def _status(client, h, pid: str, plan_id: str):
    return await client.get(_BASE + f"/plans/{plan_id}/status",
                            params={"project_id": pid}, headers=h)


async def _batch_status(client, h, pid: str, plan_ids: list[str]):
    return await client.post(_BASE + "/plan-status-batch",
                             json={"project_id": pid, "plan_ids": plan_ids}, headers=h)


async def _seed_subject(session, pid: str, *, row_id: str) -> None:
    session.add(ApiCase(id=row_id, project_id=pid, definition_id="seed-def", name="用例"))
    await session.commit()


async def _seed_link(session, pid: str, plan_id: str, *, row_id: str, subject_id: str) -> None:
    session.add(PlanCaseLink(id=row_id, project_id=pid, plan_id=plan_id, subject_type="api_case",
                             subject_id=subject_id, subject_name="名" + subject_id))
    await session.commit()


async def _seed_run(session, pid: str, subject_id: str, status: str) -> None:
    session.add(RunRecord(project_id=pid, subject_type="api_case", subject_id=subject_id,
                          subject_name="r", trigger="manual", status=status))
    await session.commit()


async def _gen_report(client, h, pid: str, plan_id: str):
    return await client.post(_BASE + f"/plans/{plan_id}/reports",
                             json={"project_id": pid}, headers=h)


async def _get_report(client, h, pid: str, report_id: str):
    return await client.get(_BASE + f"/plan-reports/{report_id}",
                            params={"project_id": pid}, headers=h)


def _func_source(name: str) -> str:
    """从 services.py 抠出一个函数的源码（含签名行）。

    为什么不用「起点 + 固定字符窗」：实测 plan_status_batch 函数体 3038 字符，
    3000 的窗口会把收尾的折叠行切在窗外 ⇒ 门会红在正确代码上。
    """
    src = _SERVICES.read_text(encoding="utf-8-sig")
    for n in ast.parse(src).body:
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name == name:
            seg = ast.get_source_segment(src, n)
            assert seg, "抠不到函数 " + name
            return seg
    raise AssertionError("services.py 里没有函数 " + name + "（站点改名会让本用例覆盖面归零）")


# ══════════════ 1. 词表：非计数是一等桶，不是 else: 0（§182 判据 A） ══════════════

def test_cancelled_is_an_uncounted_bucket_not_a_terminal() -> None:
    """cancelled 落在「既不算已执行也不算执行中」那一桶，且那桶是显式建的。

    反面形状有三种，都必须红：
    - 塞进 TERMINAL ⇒ 它进 executed，取消过被算成跑过（execute_rate 虚高）；
    - 塞进 FAILING ⇒ 取消被算成失败，缺陷链会因此开单；
    - 哪都不放（旧写法）⇒ 隐式 else 让它静默等于 0，§177.4 要区分的那件事没人签字。

    这里刻意**不**再写 `owned == {"queued", ...}` 那种硬编码词表相等：收盘四十五的变异
    m1/m2/m4 给出 GUARD_KILL —— services.py 模块层的 `_status_coverage_guard()` 在 import 期
    就炸，这段永远拿不到读数；而它的 `auth` 是权威词表的第三份手抄本，执行域加第八个值时它会
    以「词表漂移」这个**错理由**变红（§181.2 点名的正是这种错法）。权威轴归守卫 +
    `test_status_coverage_guard_is_called_and_agrees_with_authority`，本腿只管语义归属：
    其中 FAILING 这一维守卫看不见（它的互斥循环只扫 TERMINAL/INFLIGHT/UNCOUNTED 三桶）。
    """
    assert "cancelled" in UNCOUNTED_STATUSES, (
        "取消没进「不计」桶 ⇒ 它走的是隐式 else，静默等于 0 且没人签字（§177.4）")
    assert "cancelled" not in TERMINAL_STATUSES, "进终态 = 进 executed = 谎报「这条跑过了」"
    assert "cancelled" not in FAILING_STATUSES, "取消不是失败（缺陷链会因此开单）"
    assert "cancelled" not in INFLIGHT_STATUSES, "取消是终局，不算执行中"


def test_cancelled_bucket_is_the_report_cell_predicate() -> None:
    """`CANCELLED_STATUSES` 与 `UNCOUNTED_STATUSES` 当前同集合，但必须是两份独立定义。

    同集合是今天的巧合，不是不变式：下一个进 UNCOUNTED 的值（比如 D370 之后可能出现的
    「跳过」）不该自动获得一格报表格子。别名（`A = B`）会让分叉在结构上不可能发生，
    所以这条门还要看源码里它到底是不是字面量。
    """
    assert CANCELLED_STATUSES == UNCOUNTED_STATUSES, (
        "两桶分叉了：要么新增了不计状态却没人决定它要不要格子，要么格子谓词被改窄")
    assert "cancelled" in CANCELLED_STATUSES, "格子谓词里没有 cancelled：这一格数不到任何人"
    assert not set(CANCELLED_STATUSES) & set(FAILING_STATUSES), (
        "取消被算成失败：缺陷链会为一次取消开单")
    assert not set(CANCELLED_STATUSES) & {"fake_error"}, (
        "取消与误报共用一格：两个口径同时成立，报表数不出是谁")
    # 定义形状：两份都必须是字面量元组（别名 = 相等断言恒真 = 本用例作废）
    src = _SERVICES.read_text(encoding="utf-8-sig")
    for nm in ("UNCOUNTED_STATUSES", "CANCELLED_STATUSES"):
        node = next((n for n in ast.parse(src).body
                     if isinstance(n, (ast.Assign, ast.AnnAssign))
                     and any(getattr(t, "id", None) == nm
                             for t in ([n.target] if isinstance(n, ast.AnnAssign) else n.targets))),
                    None)
        assert node is not None, nm + " 不在 services.py 模块层"
        val = node.value
        assert isinstance(getattr(val, "elts", None), list) and all(
            isinstance(e, ast.Constant) for e in val.elts), \
            nm + " 不是字面量元组（别名/推导式会让上面的相等断言恒真）"


# ══════════════ 2. 读面形状：三处投影各多一格，明细行不加 ══════════════

async def test_status_payload_has_cancelled_and_stays_honest(client, session, make_user) -> None:
    """`/status` 恰好十六键（cancelled 是第十六键），link 仍恰好八键，空计划 0 不是 null。

    键集用相等而不是 ⊇：⊇ 让「顺手再塞个 derived 字段」静默通过（D325 同款口径）。
    link 八键是**反面清单**——本刀刻意不给明细行加格（见模块 docstring）。
    """
    boss, hb = await make_user("d363shape", admin=True)
    pid = await _proj(client, hb, "D363形状")
    pl = await _create_plan(client, hb, pid, "空空如也")
    b = (await _status(client, hb, pid, pl["id"])).json()
    assert set(b) == {"plan_id", "project_id", "name", "archived", "status", "total", "passed",
                      "failed", "fake_error", "cancelled", "executed", "executing",
                      "not_executed", "pass_rate", "execute_rate", "links"}, \
        "状态 payload 键恰好这十六个：" + str(sorted(b))
    assert b["cancelled"] == 0, "空计划的取消数是 0（不是 null：0 是那段历史的真值）"
    assert b["total"] == 0 and b["not_executed"] == 0 and b["links"] == []

    await _seed_subject(session, pid, row_id="d363-sh1")
    await _seed_link(session, pid, pl["id"], row_id="d363-shl1", subject_id="d363-sh1")
    b2 = (await _status(client, hb, pid, pl["id"])).json()
    assert set(b2["links"][0]) == {"link_id", "subject_type", "subject_id", "subject_name",
                                   "env_id", "executed", "executing", "result"}, \
        "link 键恰好八键（取消只在头部有信息量）：" + str(sorted(b2["links"][0]))
    assert b2["cancelled"] == 0 and b2["not_executed"] == 1


def test_batch_summary_projection_has_cancelled() -> None:
    """批量摘要的投影（PlanStatusSummaryOut）必须同步多一格——静态腿，不连库。

    为什么这条走模型而不是 HTTP：批量入口的 cancelled 是不是**算对**由第 5 用例负责，
    这里只防「投影类忘了加字段」这一种形状（Pydantic 会把服务算好的值直接丢掉，
    HTTP 侧读到的就是没有这一键——一条 HTTP 用例分不清是算错还是没投影）。
    """
    assert "cancelled" in PlanStatusSummaryOut.model_fields, \
        "PlanStatusSummaryOut 没有 cancelled 字段（工作台那一格永远是 undefined）"
    f = PlanStatusSummaryOut.model_fields["cancelled"]
    assert f.is_required(), "cancelled 不许可选：可选 = 前端要写 `?? 0` = 分不清 0 和缺"


# ══════════════ 3. §177.4 判据：取消过 ≠ 从没跑过（唯一差别就是那一格） ══════════════

async def test_cancelled_run_differs_from_no_run_only_in_cancelled(
    client, session, make_user
) -> None:
    """两个计划各挂一条关联：A 只有一条 cancelled run，B 什么 run 都没有。

    除 `cancelled`（1 vs 0）外**每个读数逐字相等**。这条是 §177.4 的直接化身：
    业主说「取消过的不能当成没跑过」，但取消同样不该被当成跑过。
    两种错法各打一半——折进 executed 会让 A 的 executed=1、execute_rate=1.0；
    折进 passed/failed 会让 A 的结论格凭空出现结论。
    """
    boss, hb = await make_user("d363disc", admin=True)
    pid = await _proj(client, hb, "D363判别")

    pa = await _create_plan(client, hb, pid, "取消过")
    await _seed_subject(session, pid, row_id="d363-a")
    await _seed_link(session, pid, pa["id"], row_id="d363-la", subject_id="d363-a")
    await _seed_run(session, pid, "d363-a", "cancelled")

    pb = await _create_plan(client, hb, pid, "从没跑过")
    await _seed_subject(session, pid, row_id="d363-b")
    await _seed_link(session, pid, pb["id"], row_id="d363-lb", subject_id="d363-b")

    a = (await _status(client, hb, pid, pa["id"])).json()
    b = (await _status(client, hb, pid, pb["id"])).json()
    assert a["cancelled"] == 1 and b["cancelled"] == 0, "取消那一格就是本刀的全部信息量"
    for k in _IDENTICAL_KEYS:
        assert a[k] == b[k], f"取消过的计划在第 {k} 格上被当成跑过/没跑过：a={a[k]!r} b={b[k]!r}"
    assert a["executed"] == 0 and a["not_executed"] == 1, "取消算未执行（execute_rate 不许抬升）"
    assert a["links"][0]["result"] == b["links"][0]["result"] == "none", "取消不产生结论值"
    assert a["links"][0]["executed"] is False and a["links"][0]["executing"] is False


# ══════════════ 4. 恒等式与两个率：混播五种状态 ══════════════

async def test_identity_holds_and_rates_ignore_cancelled(client, session, make_user) -> None:
    """四条关联混播（passed / 取消×2 / 取消后重跑 failed / 无 run）→ 恒等式 + 两率精确值。

    选这个形状的理由：
    - 关联 2 同 subject 取消两次 ⇒ 钉「按 run 计」而不是「按关联计」；
    - 关联 3 同 subject 先 cancelled 后 failed ⇒ 取消既进 cancelled 格、结论又取 failed
      （取消不洗白真失败，保守方向与 D183 判断 2 同话），这一格同时把 cancelled 与
      executed 的**重叠**摆出来 ⇒ 「cancelled ⊆ not_executed」那种写法当场红；
    - 关联 4 没 run ⇒ not_executed 的兜底项；
    - total=4、executed=2 ⇒ execute_rate 恰 0.5：任何把 cancelled 记进 executed 的实现
      都会让它变 1.0（0.5 是指纹）。恒等式仍四项（cancelled 不在里面，§177.5.2）。
    """
    boss, hb = await make_user("d363ident", admin=True)
    pid = await _proj(client, hb, "D363恒等")
    pl = await _create_plan(client, hb, pid, "混播")
    for i in ("1", "2", "3", "4"):
        await _seed_subject(session, pid, row_id="d363-s" + i)
        await _seed_link(session, pid, pl["id"], row_id="d363-l" + i, subject_id="d363-s" + i)
    await _seed_run(session, pid, "d363-s1", "passed")
    await _seed_run(session, pid, "d363-s2", "cancelled")
    await _seed_run(session, pid, "d363-s2", "cancelled")
    await _seed_run(session, pid, "d363-s3", "cancelled")
    await _seed_run(session, pid, "d363-s3", "failed")

    b = (await _status(client, hb, pid, pl["id"])).json()
    assert b["total"] == 4
    # 恒等式**不含** cancelled（§177.5.2）：多算一项会当场红（4+2≠4），漏算 cancelled 也会红
    assert b["total"] == sum(b[k] for k in ("passed", "failed", "fake_error",
                                            "not_executed")), \
        "恒等式破了：" + str({k: b[k] for k in _HEAD_COUNTS})
    # cancelled=3 是本刀唯一的分形指纹：s2 取消两次（同一条关联两条 run）、s3 取消过一次
    # 但后来重跑成 failed。三种错法各打一枪：
    #   按「有取消的关联条数」数 ⇒ 2（s2/s3 各一条）；
    #   只数「未执行关联」上的取消 ⇒ 2（漏掉 s3 那条，正是 §177.5.2「不是 not_executed
    #     的再拆分」在数据上的可见形式）；
    #   把 cancelled 并进 executed ⇒ execute_rate 从 0.5 变 1.0（下面那条指纹兜住）。
    assert b["cancelled"] == 3, "取消按 run 计且与 executed 正交：按关联数得 2、只数未执行也得 2"
    assert b["passed"] == 1 and b["failed"] == 1 and b["fake_error"] == 0
    assert b["executed"] == 2 and b["executing"] == 0 and b["not_executed"] == 2
    assert b["execute_rate"] == 0.5 and b["pass_rate"] == 0.25, "两率指纹：" + str(
        (b["execute_rate"], b["pass_rate"]))
    by_id = {lk["link_id"]: lk for lk in b["links"]}
    assert by_id["d363-l3"]["result"] == "failed", "取消洗白了真失败"
    assert by_id["d363-l2"]["result"] == "none" and by_id["d363-l2"]["executed"] is False


async def test_cancelled_only_plan_is_not_started(client, session, make_user) -> None:
    """全计划只有 cancelled run ⇒ 展示态 not_started（一条都没验证过，不是 in_progress）。

    与第 3 用例不重复：那条比两个计划的**差**，这条钉「别把只有取消的计划画成进行中」
    这个单独会错的地方（工作台口径分家见 D362）。
    """
    boss, hb = await make_user("d363ns", admin=True)
    pid = await _proj(client, hb, "D363只取消")
    pl = await _create_plan(client, hb, pid, "只有取消")
    await _seed_subject(session, pid, row_id="d363-n1")
    await _seed_link(session, pid, pl["id"], row_id="d363-nl1", subject_id="d363-n1")
    await _seed_run(session, pid, "d363-n1", "cancelled")
    b = (await _status(client, hb, pid, pl["id"])).json()
    assert b["status"] == "not_started" and b["executed"] == 0 and b["cancelled"] == 1


# ══════════════ 5. 批量读面同源：plan_status_batch 折叠同一格 ══════════════

async def test_batch_status_reports_cancelled_from_the_same_sql(client, session, make_user) -> None:
    """批量接口的 cancelled 与单计划读面同值（三处折叠漏一处是本刀的靶）。

    折叠在 plan_status / plan_status_batch / plan_report_create 各写一遍，漏掉哪一处都让
    那个入口恒 0——恒 0 比报错更难发现，因为它是合法值。
    """
    boss, hb = await make_user("d363batch", admin=True)
    pid = await _proj(client, hb, "D363批量")
    pl = await _create_plan(client, hb, pid, "批量件")
    await _seed_subject(session, pid, row_id="d363-b1")
    await _seed_link(session, pid, pl["id"], row_id="d363-bl1", subject_id="d363-b1")
    await _seed_run(session, pid, "d363-b1", "cancelled")
    one = (await _status(client, hb, pid, pl["id"])).json()
    r = await _batch_status(client, hb, pid, [pl["id"]])
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["total"] == 1 and len(body["items"]) == 1
    assert body["items"][0]["cancelled"] == one["cancelled"] == 1, \
        "批量入口的取消格恒 0（折叠漏写）：" + str(body["items"][0])


# ══════════════ 6. 报告：cancelled 是存列，读路径零现算（D368 那一族病） ══════════════

async def test_report_stores_cancelled_and_never_recomputes_it(
    client, session, make_user, conn
) -> None:
    """生成报告 ⇒ plan_report.cancelled 落库为 1；之后删光 run ⇒ 报告读数一字节都不动。

    两条腿各拦一种病：
    - **列腿**（查列 + 直读该列）：拦「schemas 加了字段、服务接了形参、构造点没落库」——
      库里恒 0 时出参照样能算对（读时现算的假绿），D368 第一版就是这么半落地的。
    - **快照腿**（删 run 后逐字段比 payload）：拦「读取路径顺手现算」——一旦现算，
      删 run 后 cancelled 会掉回 0。
    """
    from sqlalchemy import inspect, text

    boss, hb = await make_user("d363snap", admin=True)
    pid = await _proj(client, hb, "D363快照")
    pl = await _create_plan(client, hb, pid, "要定格的")
    await _seed_subject(session, pid, row_id="d363-r1")
    await _seed_link(session, pid, pl["id"], row_id="d363-rl1", subject_id="d363-r1")
    await _seed_run(session, pid, "d363-r1", "cancelled")

    def _cols(sync_conn) -> set[str]:
        return {c["name"] for c in inspect(sync_conn).get_columns("plan_report")}

    cols = await conn.run_sync(_cols)
    assert "cancelled" in cols, "plan_report 没有 cancelled 列（迁移没跟上）：" + str(sorted(cols))

    gen = await _gen_report(client, hb, pid, pl["id"])
    assert gen.status_code == 201, gen.text
    rid = gen.json()["id"]
    assert gen.json()["cancelled"] == 1

    stored = int((await conn.execute(
        text("SELECT cancelled FROM plan_report WHERE id = :i"), {"i": rid})).scalar_one())
    assert stored == 1, f"出参算对了但库里没落（构造点漏写）：stored={stored!r}"

    before = (await _get_report(client, hb, pid, rid)).json()
    assert before["cancelled"] == 1 and before["executed"] == 0
    # 恒等式仍是四项（§177.5.2）：报告头与实时态共用同一份口径，这里加一项就是两处不同话
    assert before["total"] == sum(before[k] for k in ("passed", "failed", "fake_error",
                                                      "not_executed"))

    await conn.execute(text("DELETE FROM run_record WHERE project_id = :p"), {"p": pid})
    await conn.commit()
    after = (await _get_report(client, hb, pid, rid)).json()
    assert after == before, "读取路径现算了（快照被后续事件改写）"
    # 证人列：after == before 靠的就是 updated_at 没跳（D183 步 4 的读侧证法）
    assert after["updated_at"] == before["updated_at"]

    lst = await client.get(_BASE + f"/plans/{pl['id']}/reports",
                           params={"project_id": pid}, headers=hb)
    assert lst.status_code == 200, lst.text
    assert lst.json()["items"][0]["cancelled"] == 1, "列表行少格 = 列表页画 undefined"


async def test_report_cancelled_is_written_by_create_not_by_a_later_path(
    client, session, make_user, conn
) -> None:
    """反面对照：报告生成**之后**才出现的 cancelled run 不许追认进旧报告。

    与上一条互补——那条删 run 证「不会变小」，这条加 run 证「不会变大」。两向都堵才排除
    第三种形状：某个更新服务补写了旧报告行。
    """
    from sqlalchemy import text

    boss, hb = await make_user("d363later", admin=True)
    pid = await _proj(client, hb, "D363追认")
    pl = await _create_plan(client, hb, pid, "先出报告")
    await _seed_subject(session, pid, row_id="d363-q1")
    await _seed_link(session, pid, pl["id"], row_id="d363-ql1", subject_id="d363-q1")
    gen = await _gen_report(client, hb, pid, pl["id"])
    rid = gen.json()["id"]
    assert gen.json()["cancelled"] == 0, "生成时确实没有取消（后面的对照才有意义）"

    await _seed_run(session, pid, "d363-q1", "cancelled")
    assert (await _status(client, hb, pid, pl["id"])).json()["cancelled"] == 1, \
        "实时态必须立刻看见新取消（否则对照不成立）"
    after = (await _get_report(client, hb, pid, rid)).json()
    assert after["cancelled"] == 0, "旧报告被追认了后来的取消（快照语义破了）"
    stored = int((await conn.execute(
        text("SELECT cancelled FROM plan_report WHERE id = :i"), {"i": rid})).scalar_one())
    assert stored == 0


# ══════════════ 7. 静态扫描：三处折叠 + 两式不被污染 ══════════════

def test_three_fold_sites_all_add_cancelled() -> None:
    """plan_status / plan_status_batch / plan_report_create 三处都累加 cancelled。

    用源码扫描而不是调用三个入口：入口要连库造计划，而这里要防的是「某处累加行根本没写」；
    且调用面分不清「恒 0 是没折叠还是真没取消」（第 5 用例管那个方向，这条管分母）。
    """
    for fn in ("plan_status", "plan_status_batch", "plan_report_create"):
        body = _func_source(fn)
        assert "cancelled += int(" in body, fn + " 没累加 cancelled（该入口恒 0）"
    # 反面：_link_results 的条件计数必须真的问 cancelled（否则三处折叠读的是恒 0 的第 5 列）
    assert "CANCELLED_STATUSES" in _func_source("_link_results"), \
        "_link_results 没有取消的条件计数（折叠点在加一个不存在的量）"


def _fold_cancel_name() -> str:
    """折叠行 `cancelled += <那个名字>` 里右边读的是哪个量（本轮实测：`cancel`）。

    反面针尖必须拿这个动态名字去拼。写死 `cancelled` 的那版在真实代码上是**恒真**的——
    循环变量叫 `cancel`，`executed += int(cancel)` 这种「把取消算成跑过」的写法根本不会被
    `executed+=int(cancelled` 命中（收盘四十四的 m12 变异 APPLIED_GREEN 就是这个原因，
    不是覆盖面够，是针尖够不到）。
    """
    names: set[str] = set()
    for fn in ("plan_status", "plan_status_batch", "plan_report_create"):
        seg = _func_source(fn)
        ast.parse(seg)          # 正对照：抠出来的函数段本身得是合法 Python，否则下面白扫
        for st in ast.walk(ast.parse(seg)):
            if (isinstance(st, ast.AugAssign) and isinstance(st.target, ast.Name)
                    and st.target.id == "cancelled" and isinstance(st.value, ast.Call)):
                names |= {a.id for a in st.value.args if isinstance(a, ast.Name)}
    assert names, "三处折叠里没有 `cancelled += int(<名字>)` 的形状（针尖将无名字可用）"
    return names.pop() if len(names) == 1 else "/".join(sorted(names))


def test_executed_and_not_executed_formulas_stay_clean() -> None:
    """反面扫描：`not_executed` 仍是 total − executed，`executed` 不吞取消量。

    为什么扫源码而不出反例用例：正向用例钉了 0.5 那个指纹（第 4 用例），但「executed 加上
    cancelled」在没有取消数据的环境里测不出来；这条在空库上也能拦住改法本身。
    差式用 AST 精确串比较，前缀匹配会被 `total - executed - cancelled` 骗过去
    （控制矩阵 b10 实测过这个骗法）。
    """
    src = _SERVICES.read_text(encoding="utf-8-sig")
    forms: list[str] = []
    for n in ast.walk(ast.parse(src)):
        if isinstance(n, ast.keyword) and n.arg == "not_executed":
            forms.append(ast.unparse(n.value))
            assert "cancel" not in forms[-1].lower(), "not_executed 被改成多减一项：" + forms[-1]
    exact = [f for f in forms if f in ("total - executed", "r.total - r.executed")]
    assert len(exact) == 4, f"not_executed 精确差式应 4 处，实测 {len(exact)}：{forms}"
    cancel = _fold_cancel_name()
    for fn in ("plan_status", "plan_status_batch", "plan_report_create"):
        seg = _func_source(fn)
        tree = ast.parse(seg)   # 语法坏了也必须在这里红，而不是静默扫不出东西
        # ① 取消量不许并进 executed 的累加（针尖名字来自 _fold_cancel_name）
        # ② executed 也不许直接被读成取消列（`executed = cancelled` 那种整体改写）
        hits: list[str] = []
        for st in ast.walk(tree):
            if isinstance(st, ast.AugAssign) and isinstance(st.target, ast.Name) and st.target.id == "executed":
                if cancel in {n.id for n in ast.walk(st.value) if isinstance(n, ast.Name)}:
                    hits.append("executed += ..." + cancel)
            elif isinstance(st, ast.Assign):
                for t in st.targets:
                    if isinstance(t, ast.Name) and t.id == "executed":
                        if {n.id for n in ast.walk(st.value) if isinstance(n, ast.Name)} == {cancel}:
                            hits.append("executed = " + cancel)
        assert not hits, f"{fn} 的 executed 吞掉了取消量：{hits}"


def test_migration_adds_the_column_with_zero_default() -> None:
    """迁移必须**真的**给 plan_report 加一个非空、默认 0 的 cancelled 列。

    旧写法只要某个迁移文件里同时出现 `add_column` / `plan_report` / `cancelled` 三个子串就算过——
    那等于没判：去掉 `server_default`（历史行拿不到 0）与把表名写错（加到不存在的表上）两种改法
    都照样绿（收盘四十四的 m13/m14 两条 APPLIED_GREEN）。这一版在 AST 上逐参数判：
    调用点必须在 `upgrade()` 里、表名与列名精确、`nullable=False`、`server_default="0"`。
    """
    versions = Path(__file__).resolve().parents[1] / "migrations" / "versions"
    want = ("op.add_column('plan_report', sa.Column('cancelled', sa.Integer(), "
            "nullable=False, server_default='0'))")
    hits: list[tuple[str, str]] = []
    for p in sorted(versions.glob("*.py")):
        tree = ast.parse(p.read_text(encoding="utf-8-sig"))
        up = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "upgrade"]
        if not up:
            continue            # versions/__init__.py 没有 upgrade()，跳过并如实计数
        for n in ast.walk(up[0]):
            if isinstance(n, ast.Call):
                s = ast.unparse(n)
                if "cancelled" in s and "plan_report" in s:
                    hits.append((p.name, s))
    assert hits, ("没有任何迁移在 upgrade() 里给 plan_report 加 cancelled（宽扫三子串的旧写法"
                  "会放过去掉 server_default / 表名写错这两种）")
    matched = [h for h in hits if h[1] == want]
    assert matched, (f"取消列的形状不是「非空 + server_default='0'」：实测 {hits}；"
                     f"期望逐参数等于 {want}")
    assert len(matched) == 1, f"同一件事被写了两遍（{[h[0] for h in matched]}）：两份迁移会撞 down 链"

# 追加锚点（必须是文件最后一行，且这行本身不许加字）：land_d363_part2.py 第 7 节用下面这个
# 哨兵替换自己，从而把「覆盖守卫调用点 + HTML 卡」两节接在后面。刻意不锚最后一句 assert——
# 那句会随判据加强而变，锚在它上面等于每改一次尾部就要同步一次落地脚本（收盘四十五的彩排红）。
# ══════════════ 8. 覆盖守卫的调用点 + HTML 卡（收盘四十三补，见下方两条 docstring） ══════════════

def test_status_coverage_guard_is_called_and_agrees_with_authority() -> None:
    """`_status_coverage_guard()` 必须**有调用点**，且这里的调用确实能拦住漂移。

    为什么还要单独一条：D363 删掉了 import 期那句硬编码的六值 assert，换成一个函数——
    没有调用点的守卫等于把「当场炸」换成「没人跑」。这条既是调用点（它一跑守卫就跑），
    又是变异靶：把守卫里的 `owned == auth` 改成 `>=`，这里红。

    反面清单：不许再用 `assert set(TERMINAL_STATUSES) == {...}` 这种硬编码字面量集合
    （门 S13 扫的是形状，这条扫的是接线）。
    """
    src = _SERVICES.read_text(encoding="utf-8-sig")
    tree = ast.parse(src)
    defined = any(
        isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
        and n.name == "_status_coverage_guard" for n in tree.body)
    assert defined, "_status_coverage_guard 不在 services.py 模块层（词表守卫没了定义）"
    calls = [n for n in ast.walk(tree)
             if isinstance(n, ast.Call)
             and getattr(n.func, "id", None) == "_status_coverage_guard"]
    assert calls, "守卫定义了却没人调用 = 词表漂移不再有任何人签字"
    # 真跑一次：守卫与 execution 侧权威词表（RUN_STATUS_PATTERN）当场比集合
    from app.modules.testplan.services import _status_coverage_guard

    _status_coverage_guard()


def test_report_html_prints_the_cancelled_card_even_when_zero() -> None:
    """HTML 导出必须画「已取消次数」，且**零也画**（与误报卡的省略口径刻意相反）。

    为什么钉「零也画」：fake_card 走 `if r.fake_error:`（存量库里几乎全是 0，画出来是噪音），
    而 cancelled 这一格的存在本身就是这次口径的交付物——没有取消的计划恰恰需要看见
    「这一格是 0」，否则用户无法区分「没有取消」和「导出忘了加」。
    正对照（同一条里换掉 2）：数字必须来自 r.cancelled，不是 total − executed 那种差额。
    """
    from app.modules.testplan import schemas
    from app.modules.testplan.services import _report_html

    def _mk(**over: object) -> schemas.PlanReportOut:
        # 数字刻意选成 `total − executed = 3 ≠ cancelled`：差额式（m18 探的就是它）与正确写法
        # 必须在两个读数上都不同——原先 total=4/executed=2/not_executed=2 时差额恰好等于
        # cancelled=2，「零也画」那条照样绿（收盘四十四 m18 APPLIED_GREEN 的第二个原因）。
        base: dict = dict(
            id="r1", project_id="p1", plan_id="p2", name="取消计数报告",
            status="in_progress", total=5, passed=1, failed=1, fake_error=0, cancelled=0,
            executed=2, executing=0, not_executed=3, pass_rate=0.25, execute_rate=0.5,
            created_by=None, created_at="2026-11-29T00:00:00+00:00", updated_at=None, items=[])
        base.update(over)
        return schemas.PlanReportOut(**base)  # type: ignore[arg-type]

    zero = _report_html(_mk())
    assert zero.count("已取消次数") == 1, "取消卡没画或被画了两次：" + str(zero.count("已取消次数"))
    assert "<b>0</b><span>已取消次数</span>" in zero, "零存量被省略了（新格子必须恒画）"
    assert "误报" not in zero, "误报卡仍是零存量不画（两格口径不同是本刀的刻意对照）"

    two = _report_html(_mk(cancelled=2))
    assert "<b>2</b><span>已取消次数</span>" in two, "卡里的数不是 r.cancelled（差额式会给 2 之外的值）"


# ══════════════════════ 9. 五列桶 → 四问判定的接线（apply 轮补刀） ══════════════════════

def test_bucket_five_columns_split_before_the_result_body() -> None:
    """五列桶喂进 `_link_result` 的只有前四列，取消列原样进折叠的第四格。

    这条是收盘四十四 **首次 --apply 实际落地形状** 的教训：那一版写
    `_link_result(*五列桶) + (0,)`——
    - 5 个位置参数进 4 参签名 ⇒ 运行期 TypeError，而 8 条静态腿**全绿**（彩排给真实树的
      假绿：静态腿只数站点，没有一条看接线），死在 pytest 运行期腿上；
    - 就算签名配合了，尾巴 `+ (0,)` 也把每条关联的取消数钉死成 0 ⇒ cancelled 恒 0。
    所以这里钉三件事：接线串逐字出现且每函数恰一处、缺键默认是五元组、判定本体签名
    仍是四问（宽到第五参＝取消列悄悄进结论，向量表就没人在看了）。
    """
    wiring = "_link_result(*b5[:4]) + (b5[4],)"
    for fn in ("_aggregate_links", "plan_status_batch"):
        seg = _func_source(fn)
        got = seg.count(wiring)
        assert got == 1, f"{fn} 里桶接线 {got} 处（期望恰 1）：形状回到 *桶 就是 arity/恒 0 两种错"
        assert seg.count("(0, 0, 0, 0, 0)") == 1, fn + " 的缺键默认不再是五元组 ⇒ b5[4] 或 arity 必炸"
    sig = ast.parse(_func_source("_link_result"))
    args = [n for n in ast.walk(sig) if isinstance(n, ast.arguments)][0]
    assert len(args.args) == 4, (
        f"_link_result 收 {len(args.args)} 参（期望 4）：判定本体被加宽＝取消列进了结论轴，"
        "test_d183_plan_status.py 的向量表将不再覆盖它")
