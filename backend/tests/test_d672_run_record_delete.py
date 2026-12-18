"""D672 判据刀：删一条执行记录（`run_record` 的一行）。

台账 §4 把三条约束写在开工前，本文件逐条钉住它们 —— 钉的不是「删掉了没有」，
而是**删除的副作用**。删除本身很容易写对，错的是它悄悄改掉了别的东西：

- 腿 A（约束 3）：执行中的记录不许删，409。
- 腿 B（约束 1）：删完容器计数必须被重算，不能停在错的旧数上。
- 腿 C（约束 2）：`plan_case_link.last_report_id` 不许被顺手清掉。
- 腿 D：没有容器的 run（`report_id` 为 NULL）能删，且不该炸 —— 那是正常形状。

**手法**：直调 `run_record_delete(payload, ctx)`，不绕 HTTP。理由照
`test_r1_t3_plan_report_container.py` 模块 docstring 那条：绕过去的话「报告没动」的
三种成因（本来就不该动 / 函数压根没跑到 / 抛穿被吞掉）在断言里长得一模一样，
直调让抛穿变成响亮的红。而本刀要验的恰恰是「计数有没有被重算」。

run 行直插 ORM：`run_record` 不是被验代码的写入方（被验的是删除的副作用），
直插才造得出「三条 run 两条 passed 一条 failed」这种等不到 worker 的状态。
库里读回一律另开连接（`_db_all`），理由同 T3 那份。

变异自检（把实现改错，本文件必须红）：
M1 摘掉执行中那道 `if row.status in INFLIGHT_STATUSES` ⇒ 腿 A 红；
M2 摘掉 `_finalize_report` 那次调用 ⇒ 腿 B 红；
M3 顺手加一句把 `last_report_id` 清空 ⇒ 腿 C 红；
M4 把 `if report_id:` 改成无条件调 `_report` ⇒ 腿 D 红。
"""
from __future__ import annotations

import pathlib

from sqlalchemy import text

_BASE = "/api/v1"
_ROOT = pathlib.Path(__file__).resolve().parents[2]
APP = _ROOT / "backend" / "app"


def _src(rel: str) -> str:
    return (APP / rel).read_text(encoding="utf-8-sig")


async def _db_all(sql: str, **params) -> list[tuple]:
    """从**另一条连接**读已提交状态（尺子逐字照 T3 那份：共用连接上的悬挂只读事务
    会把「已 commit 的写」与「还停在事务里的写」混成一团）。
    """
    # 另开连接而不是复用 conftest 那条：共用连接时 HTTP 侧留下的悬挂只读事务会把
    # 这里的读卷进同一份快照，「已 commit 的写」与「还停在事务里的写」就分不开了。
    # 真名是 get_engine()（db.py:71）—— engine 这个名字不存在，导入即炸。
    from app.core.db import get_engine

    async with get_engine().connect() as conn:
        res = await conn.execute(text(sql), params)
        return [tuple(r) for r in res.all()]


async def _db_one(sql: str, **params) -> tuple:
    rows = await _db_all(sql, **params)
    assert len(rows) == 1, f"这条 SQL 应恰好一行（实测 {len(rows)}）：{sql} {params}"
    return rows[0]


async def _db_count(sql: str, **params) -> int:
    # ⚠ 参数是「表名 + WHERE」而不是整条 SELECT：本函数自己拼
    # "SELECT COUNT(*) FROM " 前缀（尺子同 T3 那份）。传整条 SELECT 会得到
    # "SELECT COUNT(*) FROM SELECT ..." 这种 1064 语法错，实测踩过。
    # 括号是必须的：`await f()[0]` 会被读成 `await (f()[0])` ⇒ 下标作用在协程上。
    return int((await _db_one("SELECT COUNT(*) FROM " + sql, **params))[0])


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _plan_create(client, h, pid: str, name: str) -> str:
    r = await client.post(_BASE + "/plans", json={"project_id": pid, "name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _seed_link(session, pid: str, plan_id: str, *, link_id: str, subject_type: str,
                     subject_id: str, last_report_id: str | None = None) -> None:
    """关联行直插：HTTP 建关联会去对应域查 subject，直插的关联行不是被验方的写入方。
    """
    from app.modules.testplan.models import PlanCaseLink

    session.add(PlanCaseLink(id=link_id, project_id=pid, plan_id=plan_id,
                             subject_type=subject_type, subject_id=subject_id,
                             subject_name="登录场景", sort_order=0, seq=0,
                             last_report_id=last_report_id, last_status="passed"))
    await session.commit()


async def _seed_run(session, pid: str, *, run_id: str, subject_id: str,
                    status: str = "passed", report_id: str | None = None) -> None:
    """run 行直插。字段与 execution/models.py 的 RunRecord 现核过：
    subject_name / trigger / status 都是 nullable=False，不给就插不进去。
    """
    from app.modules.execution.models import RunRecord

    session.add(RunRecord(id=run_id, project_id=pid, subject_type="scenario",
                         subject_id=subject_id, subject_name="登录场景", trigger="manual",
                         status=status, report_id=report_id))
    await session.commit()


async def _report_by_plan(session, pid: str, plan_id: str, *, report_id: str) -> None:
    """执行容器头直插。计数先写成「三条都跑过」的样子，好让腿 B 能看出重算有没有发生。
    """
    from app.modules.testplan.models import PlanReport

    session.add(PlanReport(id=report_id, project_id=pid, plan_id=plan_id,
                        name="第一份报告", status="done", total=3, passed=3, failed=0,
                        fake_error=0, cancelled=0, executed=3, executing=0,
                        summary="{}", run_info="{}", components="{}"))
    await session.commit()


async def _ctx(session, pid: str, user_id: str):
    """造一个够用的 ServiceCtx。权限位给全：本刀验的不是鉴权，鉴权有自己的门。
    """
    # 用真 ServiceCtx 而不是 SimpleNamespace：入口那段要读 ctx.is_system_admin 与
    # ctx.perms，SimpleNamespace 缺字段会在鉴权处炸出 AttributeError —— 那测的就不是
    # 本刀而是我桩的完整性。is_system_admin=True 让权限段直接放行。
    from app.core.service import ServiceCtx

    # entry 是 Literal["http","agent","schedule"]（service.py:23），不是类 ——
    # 它写进审计表、前端按它上色。本刀从 HTTP 语义来，就写 "http"。
    return ServiceCtx(
        entry="http",
        user_id=user_id,
        db=session,
        user_name="测试用户",
        is_system_admin=True,
        perms={"testplan:report:delete"},
    )


async def _delete_one(session, pid: str, user_id: str, run_id: str):
    from app.modules.testplan import schemas
    from app.modules.testplan.services import run_record_delete

    await run_record_delete(
        schemas.PlanRunDeleteIn(project_id=pid, run_id=run_id),
        await _ctx(session, pid, user_id),
    )


# ───────────────── 腿 A：执行中不许删（约束 3）─────────────────

async def test_a1_inflight_run_is_refused(client, session, make_user):
    """正在跑的记录删不掉，409，且**行还在**。

    这条守的是「一次真实执行静默消失」那件事：worker 还在跑，行没了 ⇒ 它跑完
    回来写结果时无处可写，用户看到的是「我明明跑了，报告里没有」。所以断言两件事：
    抛 409，以及那次调用**没有**把行带走 —— 只断言抛错不够，「抛了错但前面已经
    删了」在事务里是可能发生的形状，守卫一旦被人挪动就得有人红。
    """
    import pytest

    from app.core.errors import ApiError

    # 建用户与鉴权头：make_user 是工厂夹具，返回 (user_id, headers)
    uid, h = await make_user("d672a1", admin=True)

    pid = await _proj(client, h, "D672-A1")
    await _seed_run(session, pid, run_id="run-a1", subject_id="sc-a1", status="running")

    with pytest.raises(ApiError) as ei:
        await _delete_one(session, pid, uid, "run-a1")
    assert ei.value.code == "conflict", ei.value.code
    # 真名是 http_status（errors.py:30），不是 status。
    assert ei.value.http_status == 409
    assert "正在执行中" in ei.value.message

    # 行必须还在：这是本腿真正的判据。
    assert await _db_count("run_record WHERE id = :r", r="run-a1") == 1


# ───────────────── 腿 B：删完必须重算容器（约束 1）──────────────────

async def test_b1_deleting_run_recomputes_report_counts(client, session, make_user):
    """删掉一条 run，容器计数必须跟着变 —— 不能停在出生时那份旧数上。

    这是本刀最危险的一条：`_link_results` 没有 report_id 过滤，所以删 run 的效果是
    「这些关联行没跑过」。实现里若漏掉 `_finalize_report` 那次调用，**删除照样成功、
    接口照样 200、界面上看不出任何异常**，只有报告上的数字在说谎。

    所以断言方式是「先把它写成错的，再看重算有没有纠正」：容器出生时 passed=3，
    而实际只有两条 run ⇒ 删完那条 failed 之后现算值是 passed=2。旧数 ≠ 新数 ⇒
    重算发生与否是可分辨的。若重算没发生，这条断言拿到的是 3。
    """

    # 建用户与鉴权头：make_user 是工厂夹具，返回 (user_id, headers)
    uid, h = await make_user("d672b1", admin=True)

    pid = await _proj(client, h, "D672-B1")
    plan_id = await _plan_create(client, h, pid, "计划B")
    await _seed_link(session, pid, plan_id, link_id="lk-b1",
                     subject_type="scenario", subject_id="sc-b1", last_report_id="rep-b1")
    await _report_by_plan(session, pid, plan_id, report_id="rep-b1")
    # 三条 run 同 (subject_type, subject_id) 配对 —— 正是 _link_results 的谓词形状。
    await _seed_run(session, pid, run_id="run-b1a", subject_id="sc-b1",
                     status="passed", report_id="rep-b1")
    await _seed_run(session, pid, run_id="run-b1b", subject_id="sc-b1",
                     status="passed", report_id="rep-b1")
    await _seed_run(session, pid, run_id="run-b1c", subject_id="sc-b1",
                     status="failed", report_id="rep-b1")

    await _delete_one(session, pid, uid, "run-b1c")

    assert await _db_count("run_record WHERE id = :r", r="run-b1c") == 0

    got = await _db_one(
        "SELECT total, passed, failed, executed FROM plan_report WHERE id = :r", r="rep-b1")
    # 聚合是**按关联行折叠**的（_aggregate_links 一条关联一个结论，不是按 run 条数），
    # 所以三条 run 同一个 (subject_type, subject_id) 只算一条关联 ⇒ total 必为 1。
    # 第二道断言问的是「重算到底发生没有」：出生值是 passed=3 failed=0，只要重算
    # 真发生了就不会两个都还是它。不钉死 passed 具体是几 —— 那个数由共用折叠决定，
    # 它自己的门在 test_d183_plan_status.py 钉着，在这里复刻第二份就是埋分叉。
    assert int(got[0]) == 1, f"三条 run 应折叠成 1 条关联行，实测 {got[0]}"
    assert (int(got[1]), int(got[2])) != (3, 0), \
        f"计数停在出生值没被重算：passed={got[1]} failed={got[2]}"


# ───────────────── 腿 C：last_report_id 不许被清（约束 2）──────────

async def test_c1_link_last_report_id_survives_run_delete(client, session, make_user):
    """删 run 不该改写关联行的 last_report_id —— 那是一份已经发生过的历史事实。

    全仓那个键零读侧消费（本轮复验：只有 models 声明 + 一处写入，前端零引用），
    所以清空它换不来任何正确性，只会销毁事实。本腿守的就是「别顺手清」那句话。
    """

    # 建用户与鉴权头：make_user 是工厂夹具，返回 (user_id, headers)
    uid, h = await make_user("d672c1", admin=True)

    pid = await _proj(client, h, "D672-C1")
    plan_id = await _plan_create(client, h, pid, "计划C")
    await _seed_link(session, pid, plan_id, link_id="lk-c1",
                     subject_type="scenario", subject_id="sc-c1", last_report_id="rep-c1")
    await _report_by_plan(session, pid, plan_id, report_id="rep-c1")
    await _seed_run(session, pid, run_id="run-c1", subject_id="sc-c1", report_id="rep-c1")

    await _delete_one(session, pid, uid, "run-c1")

    got = await _db_one(
        "SELECT last_report_id, last_status FROM plan_case_link WHERE id = :i", i="lk-c1")
    assert got[0] == "rep-c1", f"last_report_id 被改动了：{got[0]}"
    assert got[1] == "passed", f"last_status 被改动了：{got[1]}"


# ───────────────── 腿 D：没容器的 run 能删（正常形状）──────────────

async def test_d1_run_without_report_deletes_cleanly(client, session, make_user):
    """report_id 为 NULL 的 run 能删，且不该炸。

    「未纳入执行容器」是正常数据形状，不是异常（0092「老行不知道自己是哪一等、
    不回填」同款纪律）。实现里那句 `if report_id:` 就是把这两种情况分开的那道门 ——
    改成无条件查容器，这条会 404 炸掉。
    """

    # 建用户与鉴权头：make_user 是工厂夹具，返回 (user_id, headers)
    uid, h = await make_user("d672d1", admin=True)

    pid = await _proj(client, h, "D672-D1")
    await _seed_run(session, pid, run_id="run-d1", subject_id="sc-d1", report_id=None)

    await _delete_one(session, pid, uid, "run-d1")

    assert await _db_count("run_record WHERE id = :r", r="run-d1") == 0


# ───────────────── 腿 E：源码形状门（零依赖也能红）──────────────────

def test_e1_delete_goes_through_inflight_guard_and_finalize():
    """源码形状门：执行中判据与重算调用都必须在函数体里。

    与腿 A / 腿 B 的分工：那两条要真库，证明**行为**对；本条零依赖，证明**改动
    没被悄悄摘掉**。T3 那份文件用同一手法（`_src` + 定位子串）钉契约边界，
    这里照抄它的判据形态。
    """

    src = _src("modules/testplan/services.py")
    start = src.index("async def run_record_delete(")
    body = src[start:start + 7000]

    # 执行中判据必须用那份共用词表，不许自己写一套字面量：两套判据迟早分叉，
    # 分叉的表现是「界面说在执行、删除说可以删」。
    assert "INFLIGHT_STATUSES" in body, "执行中判据没走共用词表"
    assert '("queued", "running")' not in body, "别另立第二套执行中词表"

    # 重算必须发生，且必须在 commit 之前（commit 之后重算就落不进这次事务）。
    assert "_finalize_report(" in body, "删完没有重算容器收尾"
    assert body.index("_finalize_report(") < body.index("await db.commit()"), \
        "重算发生在 commit 之后 ⇒ 落不进这次事务"

    # 不许 import execution 的模型（契约 1）：删除走的是那张反射表。
    assert "from app.modules.execution.models import" not in body, \
        "testplan 不许 import execution 的 ORM 模型（import-linter 契约 1）"


def test_e2_reflection_table_has_the_columns_we_query():
    """反射表必须带齐本函数 select/where 用到的列。

    `table()` 是运行时解析的：少一列**不会**在导入时炸，会在第一次执行 SQL 时炸 ——
    那是最晚的失败时机。这条门把它提到零依赖就能发现。
    """

    src = _src("modules/testplan/services.py")
    start = src.index('RUN_RECORD = table(')
    block = src[start:start + 600]
    for col in ("id", "project_id", "subject_type", "subject_id", "status", "report_id"):
        needle = 'column("' + col + '")'
        assert needle in block, f"反射表少了 {col} 列"